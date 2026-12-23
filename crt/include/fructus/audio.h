/* fructus/audio.h - the sound engine: three voices, envelopes, a filter.

   An option of the system's, rtl/audio.sv, built with FRUCTUS_AUDIO; A
   PROTOTYPE, not yet in [cpu.io] in isa/fructus.toml.  ideas/sid.md is the
   design and ideas/audio.md the circuit outside the FPGA.  The words are
   symbols in the linker scripts, for the reason fructus/display.h gives:
   `__audio' is 0x0440 - 0x047f, `__audio_amp' 0x043c.

   SOMETHING LIKE THE C64's SID, NOT A COPY, and not register-compatible: a
   driver for SID tunes translates.  Each voice has a phase accumulator, any
   of five waves, an envelope, sync and two kinds of ring modulation, and a
   bit to send it through the filter.  The filter is a state-variable one,
   with low, band and high pass each given its own gain.  The engine makes a
   sample every 128 clocks, 196 kHz at the system's clock, without the
   processor.

   THE REGISTERS ARE WRITE-ONLY, and take 16-bit stores: a load reads the
   word last stored, from the memory beneath, which is what was written, so
   no fructus/io.h window is needed and nothing reads back from the engine.
   A byte store at the even address writes its byte to both halves of the
   word, and one at the odd address is dropped.  Each takes effect within a
   sample.

   THEY ARE ALL 0 AT POWER-UP, which is silent, and keep their values across
   a reset: the engine's memories are block RAMs, which a boot doesn't clear.
   So a program sets every word it relies on.

   EVERY VALUE IS SIGNED to the engine, multiplied as such, so the ranges
   below stop at 0x7fff; past that a rate, a level or a gain is negative.
   The two exceptions are the pulse width, and the control word, which isn't
   a number.

   NOTHING CLIPS.  A sum past full scale, at the output or in the filter,
   wraps round to the other end: a loud click.  The macros' defaults leave
   room - one voice at full level through a gain of one is an eighth of full
   scale - but high resonance and high gains together can pass it.  */
#ifndef _FRUCTUS_AUDIO_H
#define _FRUCTUS_AUDIO_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* --- the voices -------------------------------------------------------- */

struct fructus_audio_voice
{
  uint16_t attack;    /* rates, 1 - 0x7fff: see THE ENVELOPE */
  uint16_t decay;
  uint16_t release;
  uint16_t sustain;   /* 0 - 0x7fff, the level decay falls to */
  uint16_t freq;      /* 0 - 0x7fff: FRUCTUS_AUDIO_FREQ (hz) */
  uint16_t width;     /* the pulse's, 0 - 0xffff: the fraction of a cycle high */
  uint16_t control;   /* FRUCTUS_AUDIO_GATE and the rest, below */
  uint16_t unused;
};

/* The control word.  */
#define FRUCTUS_AUDIO_GATE      0x001   /* 1 attack, decay, sustain; 0 release */
#define FRUCTUS_AUDIO_SYNC      0x002   /* restart the phase as the voice before's wraps */
#define FRUCTUS_AUDIO_SID_RING  0x004   /* fold the triangle with the voice before's top bit */
#define FRUCTUS_AUDIO_RING      0x008   /* multiply by the voice before's wave */
#define FRUCTUS_AUDIO_SAW       0x010
#define FRUCTUS_AUDIO_TRIANGLE  0x020
#define FRUCTUS_AUDIO_PULSE     0x040
#define FRUCTUS_AUDIO_NOISE     0x080
#define FRUCTUS_AUDIO_SINE      0x100
#define FRUCTUS_AUDIO_FILTER    0x200   /* through the filter, not straight out */

/* THE WAVES SELECTED ARE ADDED, each at full size, where the SID ANDs them:
   saw and sine together are a saw with a sine on it, and twice as loud.

   The voice before voice 0 is voice 2, for sync and both rings.  It needn't
   be sounding: its wave runs whether its gate is set or not.

   SID_RING is the SID's: it needs TRIANGLE, and gives the harsh, bell-like
   sound of a triangle times the other voice's square.  RING multiplies this
   voice's whole wave, every wave selected, by the voice before's, before
   either's envelope: sine times sine is the sum and difference frequencies
   alone.  A voice with RING comes out at about half the level.

   PULSE is high for `width' / 65536 of each cycle, and its average moves
   with the width, as the SID's does.

   NOISE is new each time phase bit 27 rises, 16 times a cycle, so it is
   pitched by `freq' as the SID's is.  It is one generator shared by the
   voices, each keeping the value it took, so two voices of noise draw from
   one sequence; that can't be heard.  */

/* --- the whole register block --------------------------------------------- */

struct fructus_audio
{
  struct fructus_audio_voice voice[3];
  uint16_t cutoff;    /* the filter's f: FRUCTUS_AUDIO_CUTOFF (hz) */
  uint16_t q;         /* its damping: FRUCTUS_AUDIO_Q (q100) */
  uint16_t dry;       /* the gains to the output: the voices around the filter, */
  uint16_t low;       /* and its three outputs.  FRUCTUS_AUDIO_GAIN (pc) */
  uint16_t band;
  uint16_t high;
  uint16_t pcm;       /* a sample of the program's, added to the output */
  uint16_t unused;
};

extern volatile struct fructus_audio __audio;
extern volatile uint16_t __audio_amp;   /* bit 0: the speaker amplifier on */

/* --- the clock ------------------------------------------------------------ */

/* Every rate here is the system's clock over a power of two: the sample
   rate a 128th of it, the envelope's tick a 4096th.  That is the system's,
   25.125 MHz from the PLL as fructus/uart.h has it; a board clocked
   otherwise defines FRUCTUS_AUDIO_CLOCK_HZ before including this.  */
#ifndef FRUCTUS_AUDIO_CLOCK_HZ
#define FRUCTUS_AUDIO_CLOCK_HZ 25125000ULL
#endif
#define FRUCTUS_AUDIO_SAMPLE_HZ (FRUCTUS_AUDIO_CLOCK_HZ / 128)    /* 196289 */
#define FRUCTUS_AUDIO_TICK_HZ   (FRUCTUS_AUDIO_CLOCK_HZ / 4096)   /* 6134 */

#define FRUCTUS_AUDIO_CLAMP(x, lo) \
  ((uint16_t) ((x) < (lo) ? (lo) : (x) > 0x7fff ? 0x7fff : (x)))

/* --- pitch ----------------------------------------------------------------- */

/* A 32-bit phase, advanced by freq * 4096 a sample: freq * clock / 2^27 Hz,
   0.187 Hz a step, up to 6.13 kHz at 0x7fff.  Constants only: it divides in
   64 bits.  At run time a table of a semitone's values is the way.  */
#define FRUCTUS_AUDIO_FREQ(hz) \
  FRUCTUS_AUDIO_CLAMP (((unsigned long long) (hz) * (1ULL << 27) \
                        + FRUCTUS_AUDIO_CLOCK_HZ / 2) / FRUCTUS_AUDIO_CLOCK_HZ, 0)

/* --- the envelope ------------------------------------------------------------ */

/* THE LEVEL IS 0 TO FULL, changed once a tick, every 32 samples:

     attack   adds attack / 32768 of full, a straight line; at full, decay
              starts.  So attack is 32768 / attack ticks long: 5.3 s at 1, a
              single tick, 0.16 ms, at 0x7fff.
     decay    moves rate / 65536 of the way to sustain, the SID's curve:
     release  the same, to 0.  The time constant is 65536 / rate ticks, 10.7
              s at 1; the level is down 60 dB after 6.9 of them.

   sustain 0x7fff is full and 0 is silence.  Attack may pass full by one
   step before decay takes it back; at the fastest attack that is a brief
   doubling, so keep attack under about 0x2000 if that matters.

   THE GATE IS SEEN AT A TICK: a note starts up to 0.16 ms after the bit is
   set, and to start again a voice's gate must be seen clear at a tick
   first.  The gate's own change is the start of attack or of release, from
   wherever the level is, as on the SID.  */
#define FRUCTUS_AUDIO_ATTACK_MS(ms) \
  FRUCTUS_AUDIO_CLAMP (32768ULL * 1000 / ((ms) * FRUCTUS_AUDIO_TICK_HZ + 1), 1)
/* For decay and release: the time to fall to 37%, 1/e, of the way.  */
#define FRUCTUS_AUDIO_TAU_MS(ms) \
  FRUCTUS_AUDIO_CLAMP (65536ULL * 1000 / ((ms) * FRUCTUS_AUDIO_TICK_HZ + 1), 1)
#define FRUCTUS_AUDIO_LEVEL(pc)  FRUCTUS_AUDIO_CLAMP ((pc) * 32767ULL / 100, 0)

/* --- the filter ---------------------------------------------------------------- */

/* Chamberlin's state-variable filter, once a sample:

       low  += f * band
       high  = in - low - q * band
       band += f * high

   with f = cutoff / 65536 and q = 3 * this q / 65536.  f is 2 sin(pi fc /
   fs), which below fs / 12, 16 kHz, is 2 pi fc / fs within 1%: the macro's.
   q is 1 / Q, the resonance's inverse: 0 rings for ever, 1.41 is
   Butterworth's flattest, and the register's top is 1.5.  Q is in
   hundredths: FRUCTUS_AUDIO_Q (71) is Butterworth's.  */
#define FRUCTUS_AUDIO_CUTOFF(hz) \
  FRUCTUS_AUDIO_CLAMP ((unsigned long long) (hz) * 52707179ULL \
                       / FRUCTUS_AUDIO_CLOCK_HZ, 0)
#define FRUCTUS_AUDIO_Q(q100)  FRUCTUS_AUDIO_CLAMP (2184533UL / (q100), 0)

/* --- the output ---------------------------------------------------------------- */

/* out = dry * 4 * voices around + (low, band, high) * 2 * each filter output
         + pcm, all over 65536 and in fractions of full scale

   So FRUCTUS_AUDIO_GAIN (100) is a gain of one everywhere: 0x4000 for dry,
   0x7fff for the filter's three, and dry's top, 0x7fff, is two.  A voice at
   full level through a gain of one is an eighth of full scale, so three
   voices at a dry gain of two are three quarters.
   pcm is the program's own sample, -0x8000 - 0x7fff for half of full scale
   either way: with every gain 0 it is a plain DAC, ideas/sid.md's stage 0.  */
#define FRUCTUS_AUDIO_GAIN_DRY(pc)  FRUCTUS_AUDIO_CLAMP ((pc) * 16384ULL / 100, 0)
#define FRUCTUS_AUDIO_GAIN(pc)      FRUCTUS_AUDIO_CLAMP ((pc) * 32767ULL / 100, 0)

/* --- the amplifier ---------------------------------------------------------------- */

/* __audio_amp bit 0 turns on the speaker's amplifier; at power-up it is off.
   The engine starts at once, and at the middle of its range, where the pin
   was held high through configuration: ideas/audio.md's board biases its
   output over two seconds, so turn the amplifier on after that for no
   thump.  The jack's own switch silences the speaker while a plug is in,
   whatever this says.  */
static inline void
fructus_audio_amp (int on)
{
  __audio_amp = on ? 1 : 0;
}

/* THE BUZZER, in a build with FRUCTUS_BUZZER and not the engine - a-terminal's
   and a-chooser's: a square wave of 984 Hz at a quarter of full scale, on
   the jack, and on the speaker, whose amplifier goes on with it.  It sounds
   until it is turned off, or the machine is reset.  */
#define FRUCTUS_BUZZER_ON 2      /* __audio_amp bit 1 */
static inline void
fructus_buzzer (int on)
{
  __audio_amp = on ? FRUCTUS_BUZZER_ON | 1 : 0;
}

/* A note: set the voice's wave and pitch, then its gate.  */
static inline void
fructus_audio_note_on (int v, uint16_t freq, uint16_t waves)
{
  __audio.voice[v].freq = freq;
  __audio.voice[v].control = waves | FRUCTUS_AUDIO_GATE;
}

/* Its release: the gate clear, the wave kept, so it fades and doesn't stop.  */
static inline void
fructus_audio_note_off (int v)
{
  __audio.voice[v].control &= (uint16_t) ~FRUCTUS_AUDIO_GATE;
}

#ifdef __cplusplus
}
#endif

#endif
