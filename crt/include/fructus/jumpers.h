/* fructus/jumpers.h - Model B's J11, two jumpers for software.

   An option of the system's, built with FRUCTUS_JUMPERS: FPGA pins 2 and 3,
   each pulled up on the board and wired to ground through a jumper
   (board-b/gen-schematic.py, 'Jumpers').  Only Model B's builds have it:
   on Model A the same pins are the sound's.  [cpu.io] jumpers in
   isa/fructus.toml is the word, read-only.

   A BIT IS 1 FOR A JUMPER FITTED, so a build without the option, or the
   simulator, where the word reads 0, sees none: nothing fitted is what a
   board does with no jumpers at all.  Nothing in the hardware acts on them;
   they are what the software makes of them.  */
#ifndef _FRUCTUS_JUMPERS_H
#define _FRUCTUS_JUMPERS_H

#include <stdint.h>
#include <fructus/io.h>

#ifdef __cplusplus
extern "C" {
#endif

extern volatile uint16_t __jumpers;

/* Pins 1-2: the updater may write what starting it takes, the chooser's and
   its own bitstreams and programs, sections 0, 3, 4 and 5.  Without the
   jumper it refuses, so a lost jumper leaves the board safe.  */
#define FRUCTUS_JUMPER_SLOT0     0x0001
/* Pins 3-4: the chooser starts the updater at once, CHOOSER_UPDATER in
   fructus/chooser.h, before it draws anything.  The check is the chooser
   program's own, so it is no way back from a broken one.  */
#define FRUCTUS_JUMPER_UPDATER   0x0002

/* The jumpers fitted, read through fructus/io.h's window.  */
static inline uint16_t
fructus_jumpers (void)
{
  return fructus_io_load (&__jumpers);
}

#ifdef __cplusplus
}
#endif

#endif /* _FRUCTUS_JUMPERS_H */
