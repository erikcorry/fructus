#!/usr/bin/env node
// =============================================================================
// gen-audio.js - rtl/audio.sv's program and tables
// =============================================================================
//
//   node tools/gen-audio.js      writes rtl/audio-step.hex, rtl/audio-regs.hex,
//                                rtl/audio-state-{hi,lo}.hex, rtl/audio-sine.hex
//
// THE PROGRAM IS WRITTEN AS SLOTS: what each step does in the cycle its words
// arrive, with the words it reads.  `emit' spreads a slot over three rows of
// the ROM - its addresses a row before, its write a row after - and the
// checks below catch the mistakes this is easy to make: a W built from more
// than one source, an operand read in the cycle it is written, a gate on the
// wrong voice's control word.
// =============================================================================

import { writeFileSync } from 'node:fs';

const N = 128;                       // steps a sample

// --- addresses ----------------------------------------------------------------
// State: 64 words of 32 bits.  The first few are constants.
const S = { ZERO: 0, ONEB: 1, KF: 2, OFFSET: 3 };
const SV = (v) => {
  const b = 8 + 8 * v;
  return { phase: b, u: b + 1, pp: b + 2, p: b + 3, level: b + 4, dtmp: b + 5, noise: b + 6, ptmp: b + 7 };
};
const SF = { low: 32, band: 33, high: 34, in: 35, dry: 36, out: 37 };
// Regs: 0 - 31 constants, 32 - 63 the processor's, 0x0440 + 2 * (n - 32).
const R = { ZERO: 0, HALF: 1, NHALF: 2 };
const RV = (v) => {
  const b = 32 + 8 * v;
  return { rates: b, rateA: b, rateD: b + 1, rateR: b + 2, sus: b + 3, freq: b + 4, pw: b + 5, ctl: b + 6 };
};
const RF = { f: 56, q3: 57, dg: 58, lg: 59, bg: 60, hg: 61, pcm: 62 };
const GATE = { saw: 1, tri: 2, pulse: 3, noise: 4, sine: 5, ring: 6, noring: 7, route: 8, noroute: 9,
               A: 10, D: 11, notA: 12 };

// --- slots --------------------------------------------------------------------
const slots = [...Array(N)].map(() => ({}));
const set = (e, f) => {
  const s = slots[e];
  for (const [k, x] of Object.entries(f)) {
    if (k in s && s[k] !== x) throw new Error(`slot ${e}: ${k} is ${s[k]}, and ${x}`);
    s[k] = x;
  }
};
// An operation: acc +/- W * state port 2, with the W it expects.
const op = (e, s2, w, extra = {}) => set(e, { mac: extra.sub ? 'sub' : 'add', s2, wexp: w, ...extra });
const load = (e, s1, extra = {}) => set(e, { mac: 'load', s1, ...extra });
// W from one source: r, s1 (as is), tri (s1 as a triangle), sine (the phase s1
// held in the slot before), noise.
const wl = (e, src, name, at = {}) => set(e, { wl: src, wname: name, ...at });

// --- one voice ----------------------------------------------------------------
const voice = (v, b) => {
  const s = SV(v), r = RV(v), prev = SV((v + 2) % 3);
  const ctl = { cv: v };
  // The wave, u: the sum of the waves selected, each at its full size.
  load(b, S.ZERO);                          set(b, { r: r.ctl, ctl: v });
  wl(b + 1, 's1', 'saw', { s1: s.phase, sine: 1 });
  op(b + 2, S.ONEB, 'saw', { gate: 'saw', ...ctl });      wl(b + 2, 'sine', 'sine');
  op(b + 3, S.ONEB, 'sine', { gate: 'sine', ...ctl });    wl(b + 3, 'tri', 'tri', { s1: s.phase });
  op(b + 4, S.ONEB, 'tri', { gate: 'tri', ...ctl });      wl(b + 4, 's1', 'noise', { s1: s.noise });
  op(b + 5, S.ONEB, 'noise', { gate: 'noise', ...ctl });  wl(b + 5, 's1', 'saw+pw', { s1: s.ptmp });
  // Pulse: saw(phase) - saw(phase + width), a pulse whose DC moves with its
  // width, as the SID's does.
  op(b + 6, S.ONEB, 'saw+pw', { gate: 'pulse', sub: 1, ...ctl });  wl(b + 6, 's1', 'saw', { s1: s.phase });
  op(b + 7, S.ONEB, 'saw', { gate: 'pulse', wa: s.u, ...ctl });   wl(b + 7, 'r', 'freq', { r: r.freq });
  // The phase: + freq * KF.  Sync resets it, through the accumulator's reset.
  load(b + 8, s.phase, { pload: 1, syncrst: 1 });
  op(b + 9, S.KF, 'freq', { wa: s.phase, pwr: 1 });
  // Noise: on this voice's noise clock, the shared register into its word.
  load(b + 10, S.ZERO);                     wl(b + 10, 'noise', 'lfsr');
  op(b + 11, S.ONEB, 'lfsr');
  op(b + 12, S.ONEB, 'lfsr', { wa: s.noise, wcond: 1 });    wl(b + 12, 'r', 'pw', { r: r.pw });
  // The phase plus the pulse width, for the next sample's pulse.
  load(b + 13, s.phase);
  op(b + 14, S.ONEB, 'pw');
  op(b + 15, S.ONEB, 'pw', { wa: s.ptmp });                 wl(b + 15, 's1', 'u', { s1: s.u });
  // pp = u * level, with the level as it was.
  load(b + 16, S.ZERO);
  op(b + 17, s.level, 'u', { wa: s.pp });                   wl(b + 17, 'r', 'sus', { r: r.sus });
  // The envelope: attack adds its rate; decay and release take rate *
  // (level - target), the target the sustain or 0.  Written on a tick only.
  load(b + 18, s.level);
  op(b + 19, S.ONEB, 'sus', { gate: 'D', sub: 1, wa: s.dtmp, ...ctl });
  wl(b + 19, 'r', 'rate', { r: r.rates, env: 1 });
  load(b + 20, s.level);
  op(b + 21, S.ONEB, 'rate', { gate: 'A', ...ctl });
  op(b + 22, s.dtmp, 'rate', { gate: 'notA', sub: 1, wa: s.level, wcond: 2, eupd: 1, ...ctl });
  wl(b + 22, 's1', 'uprev', { s1: prev.u });
  // p: pp, or with true ring, pp * the voice before's wave.
  load(b + 23, S.ZERO);
  op(b + 24, s.pp, 'uprev', { gate: 'ring', ...ctl });
  op(b + 25, s.pp, 'uprev', { gate: 'ring', ...ctl });      wl(b + 25, 'r', 'nhalf', { r: R.NHALF });
  op(b + 26, s.pp, 'nhalf', { gate: 'noring', sub: 1, ...ctl });
  op(b + 27, s.pp, 'nhalf', { gate: 'noring', sub: 1, wa: s.p, ...ctl });
  return b + 28;
};

let e = 0;
for (let v = 0; v < 3; v++) e = voice(v, e);

// --- the mix: what goes through the filter, and what doesn't -------------------
const sum = (b, gate, wa) => {
  load(b, S.ZERO);
  for (let v = 0; v < 3; v++) {
    set(b + 2 * v, { r: RV(v).ctl, ctl: v });
    op(b + 2 * v + 1, SV(v).p, 'nhalf', { gate, sub: 1, cv: v });
    op(b + 2 * v + 2, SV(v).p, 'nhalf', { gate, sub: 1, cv: v, ...(v === 2 ? { wa } : {}) });
  }
  return b + 7;
};
e = sum(e, 'route', SF.in);
e = sum(e, 'noroute', SF.dry);

// --- the filter: Chamberlin's state-variable -------------------------------------
//   low += f * band;  high = in - low - q * band;  band += f * high
wl(e - 1, 'r', 'f', { r: RF.f });
load(e, SF.low);
op(e + 1, SF.band, 'f', { wa: SF.low });                  wl(e + 1, 'r', 'q3', { r: RF.q3 });
load(e + 2, SF.in);
op(e + 3, SF.band, 'q3', { sub: 1 });
op(e + 4, SF.band, 'q3', { sub: 1 });
op(e + 5, SF.band, 'q3', { sub: 1 });                     wl(e + 5, 'r', 'nhalf', { r: R.NHALF });
op(e + 6, SF.low, 'nhalf');
op(e + 7, SF.low, 'nhalf', { wa: SF.high });              wl(e + 7, 'r', 'f', { r: RF.f });
load(e + 8, SF.band);
op(e + 10, SF.high, 'f', { wa: SF.band });                wl(e + 10, 'r', 'dg', { r: RF.dg });
e += 11;

// --- the output: offset binary for the DAC -------------------------------------
load(e, S.OFFSET);
for (let i = 1; i <= 4; i++) op(e + i, SF.dry, 'dg');
wl(e + 4, 'r', 'lg', { r: RF.lg });
op(e + 5, SF.low, 'lg'); op(e + 6, SF.low, 'lg');         wl(e + 6, 'r', 'bg', { r: RF.bg });
op(e + 7, SF.band, 'bg'); op(e + 8, SF.band, 'bg');       wl(e + 8, 'r', 'hg', { r: RF.hg });
op(e + 9, SF.high, 'hg'); op(e + 10, SF.high, 'hg');      wl(e + 10, 'r', 'pcm', { r: RF.pcm });
op(e + 11, S.ONEB, 'pcm', { wa: SF.out });
set(e + 14, { s1: SF.out, dac: 1 });
e += 15;
set(N - 1, { frame: 1 });
const used = e;

// --- checks -------------------------------------------------------------------
const consts = new Set(Object.values(S));
let w = null, cv = null;
const ctlAt = [];                     // the voice whose control word is latched, by slot
for (let i = 0; i < N; i++) {
  const s = slots[i];
  ctlAt[i] = cv;
  if (s.wexp !== undefined && s.wexp !== w)
    throw new Error(`slot ${i}: the operation wants W = ${s.wexp}, and W is ${w}`);
  if (s.cv !== undefined && s.cv !== cv)
    throw new Error(`slot ${i}: gated on voice ${s.cv}'s control, and voice ${cv}'s is latched`);
  if (s.env && ctlAt[i - 1] !== cv) throw new Error(`slot ${i}: env address before the control word`);
  if (s.wl) {
    const r = s.r ?? R.ZERO, s1 = s.s1 ?? S.ZERO, sine = slots[(i + N - 1) % N].sine;
    const want = (x) => s.wl === x;
    if (!want('r') && r !== R.ZERO) throw new Error(`slot ${i}: W takes regs ${r} too`);
    if (!want('s1') && !want('tri') && s1 !== S.ZERO) throw new Error(`slot ${i}: W takes state ${s1} too`);
    if (!want('sine') && sine) throw new Error(`slot ${i}: W takes the sine too`);
    w = s.wname;
  }
  if (s.ctl !== undefined) cv = s.ctl;
  if (s.wa !== undefined && consts.has(s.wa)) throw new Error(`slot ${i}: writes constant ${s.wa}`);
}
// A write lands at the end of the slot after its operation; a read issued in
// that same cycle - two slots after the operation - is the one to avoid.
for (let i = 0; i < N; i++) {
  const wa = slots[i].wa;
  if (wa === undefined) continue;
  const j = (i + 2) % N, s = slots[j];
  if ((s.s1 ?? -1) === wa || (s.s2 ?? -1) === wa)
    throw new Error(`slot ${j}: reads ${wa} in the cycle slot ${i} writes it`);
}

// --- rows -----------------------------------------------------------------------
const rows = [...Array(N)].map(() => 0n);
const put = (row, lsb, width, x) => {
  const k = ((row % N) + N) % N;
  const mask = ((1n << BigInt(width)) - 1n) << BigInt(lsb);
  if (rows[k] & mask) throw new Error(`row ${k}: bits ${lsb}+${width} twice`);
  rows[k] |= (BigInt(x) << BigInt(lsb)) & mask;
};
for (let i = 0; i < N; i++) {
  const s = slots[i];
  // a row before: the addresses
  put(i - 1, 0, 6, s.r ?? R.ZERO); put(i - 1, 6, 6, s.s1 ?? S.ZERO); put(i - 1, 12, 6, s.s2 ?? S.ZERO);
  if (s.env) put(i - 1, 18, 1, 1);
  if (s.syncrst) put(i - 1, 19, 1, 1);
  // the slot's own row: the operation
  put(i, 20, 1, s.mac === 'load' ? 1 : 0);
  put(i, 21, 1, s.mac === 'sub' ? 1 : 0);
  put(i, 22, 1, s.mac ? 0 : 1);                    // hold when there is nothing to do
  put(i, 23, 4, s.gate ? GATE[s.gate] : 0);
  put(i, 27, 1, s.wl ? 1 : 0); put(i, 28, 1, s.wl === 'tri' ? 1 : 0);
  put(i, 29, 1, s.wl === 'noise' ? 1 : 0); put(i, 30, 1, s.sine ? 1 : 0);
  if (s.ctl !== undefined) { put(i, 31, 1, 1); put(i, 32, 2, s.ctl); }
  if (s.pload) put(i, 34, 1, 1);
  if (s.dac) put(i, 35, 1, 1);
  if (s.frame) put(i, 47, 1, 1);
  // a row after: the write
  if (s.wa !== undefined) { put(i + 1, 36, 6, s.wa); put(i + 1, 42, 1, 1); put(i + 1, 43, 2, s.wcond ?? 0); }
  if (s.pwr) put(i + 1, 45, 1, 1);
  if (s.eupd) put(i + 1, 46, 1, 1);
}

// THE PAUSE.  Built with PACE, for HDMI, rtl/audio.sv holds the step at
// row PAUSE for 13 more clocks after every fourth sample, 4 x 128 + 13 = 525,
// one 48 kHz sample.  So that row must do nothing but hold: no addresses for
// the slot after it, no operation, no write for the slot before.
const PAUSE = 126;
if (rows[PAUSE] !== 1n << 22n) throw new Error(`row ${PAUSE} is not a plain hold: the pause needs it to be`);

const hex = (xs, digits) => xs.map((x) => x.toString(16).padStart(digits, '0')).join('\n') + '\n';
writeFileSync('rtl/audio-step.hex', hex(rows, 12));
const regs = [...Array(64)].fill(0); regs[R.HALF] = 0x7fff; regs[R.NHALF] = 0x8000;
writeFileSync('rtl/audio-regs.hex', hex(regs, 4));
const hi = [...Array(64)].fill(0), lo = [...Array(64)].fill(0);
hi[S.ONEB] = 0x7fff; lo[S.ONEB] = 0xffff; hi[S.KF] = 0x1000; hi[S.OFFSET] = 0x8000;
writeFileSync('rtl/audio-state-hi.hex', hex(hi, 4));
writeFileSync('rtl/audio-state-lo.hex', hex(lo, 4));
const sine = [...Array(256)].map((_, i) => Math.round(32767 * Math.sin(2 * Math.PI * i / 256)) & 0xffff);
writeFileSync('rtl/audio-sine.hex', hex(sine, 4));
console.log(`audio: ${used} of ${N} steps used`);

// --- the decimation filter, rtl/decimate.sv ------------------------------------
// 192 kHz to 48 kHz, ideas/hdmi-audio.md: clean to 16 kHz, the stopband from
// 32 kHz, since what lies between 24 and 32 folds into 16 - 24 and stays there.
// A windowed sinc, Kaiser, cut at 24 kHz, the middle of the transition.
// Q1.15, summing to exactly 32768: a gain of one at DC.
const TAPS = 45, FS = 192000, FC = 24000, PASS = 16000, STOP = 32000;
const beta = 0.1102 * (60 - 8.7);
const i0 = (x) => { let s = 1, t = 1; for (let k = 1; k < 40; k++) { t *= (x / (2 * k)) ** 2; s += t; } return s; };
const M = TAPS - 1;
const ideal = [...Array(TAPS)].map((_, n) => {
  const x = n - M / 2, f = 2 * FC / FS;
  const sinc = x === 0 ? f : Math.sin(Math.PI * f * x) / (Math.PI * x);
  return sinc * i0(beta * Math.sqrt(1 - (2 * n / M - 1) ** 2)) / i0(beta);
});
const total = ideal.reduce((a, b) => a + b);
const fir = ideal.map((h) => Math.round(h / total * 32768));
fir[M / 2] += 32768 - fir.reduce((a, b) => a + b);
const gain = (f) => {
  let re = 0, im = 0;
  fir.forEach((h, n) => { re += h * Math.cos(2 * Math.PI * f / FS * n); im -= h * Math.sin(2 * Math.PI * f / FS * n); });
  return 20 * Math.log10(Math.hypot(re, im) / 32768);
};
let ripple = 0, stop = -Infinity;
for (let f = 0; f <= PASS; f += 100) ripple = Math.max(ripple, Math.abs(gain(f)));
for (let f = STOP; f <= FS / 2; f += 100) stop = Math.max(stop, gain(f));
if (ripple > 0.1 || stop > -55) throw new Error(`filter: ripple ${ripple.toFixed(3)} dB, stopband ${stop.toFixed(1)} dB`);
// One block RAM: the history's ring at 0 - 63, the coefficients from 64.
// h[j] at 64 + {j[5:2], ~j[1:0]}, as the ring has sample j back at
// {newest - j[5:2], ~j[1:0]}: the two addresses share their low bits.
const firmem = [...Array(256)].fill(0);
fir.forEach((h, n) => { firmem[64 + (n & ~3) + (3 - (n & 3))] = h & 0xffff; });
writeFileSync('rtl/audio-fir.hex', hex(firmem, 4));
console.log(`fir: ${TAPS} taps, passband to ${PASS / 1000} kHz within ${ripple.toFixed(3)} dB, `
  + `${-stop.toFixed(1)} dB down from ${STOP / 1000} kHz`);
