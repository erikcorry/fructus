// dfu-session.mjs - what tests/dfu-check.mjs has a PC do to updater/updater.c,
// for tools/fcc-run.mjs --usb-host: downloads as dfu-util does them, those that
// should work and those that should not.  The files are PACKAGES, by section.
import { UsbError } from '../tools/usb-host.js';
import { ENTRY, plainEntry } from '../tools/chooser-entry.mjs';

const must = (ok, what) => { if (!ok) throw new Error(what); };
const BLOCK = 4096, IDLE = 2, DNLOAD_IDLE = 5, ERROR = 10;

export const packageOf = (kind, name, bytes, seed) => Buffer.concat([
  plainEntry(kind, name, kind === ENTRY.BITSTREAM ? { name: 'game', version: 3 } : null),
  Buffer.from(Array.from({ length: bytes }, (_, k) => (k * 31 + (k >> 8) * 7 + seed) & 0xff))]);
export const PACKAGES = {
  5: packageOf(ENTRY.BITSTREAM, ['Bitstream', 'game'], 104090, 1),
  6: packageOf(ENTRY.PROGRAM, ['New', 'one'], 5000, 2),           // over an old one
  8: packageOf(ENTRY.DATA, ['Full'], 0x1e000, 3),                 // all of the section
  9: packageOf(ENTRY.PROGRAM, ['Same', 'game'], 0x10000, 5),      // over its old version
  10: packageOf(ENTRY.PROGRAM, ['Same', 'game'], 0x10000 + 5000, 6),   // with data of its own
  11: packageOf(ENTRY.PROGRAM, ['Second', 'try'], 0x10000, 4),
  15: packageOf(ENTRY.PROGRAM, ['Same', 'game'], 0x10000, 7),     // broken off, and again
  16: packageOf(ENTRY.PROGRAM, ['Same', 'game'], 0x10000, 8),     // over data of its name
};
export const EMPTY = Buffer.alloc(BLOCK, 0xff);

const status = function* (host) {
  const d = yield* host.controlIn(0xa1, 3, 0, 0, 6);
  must(d.length === 6, 'GETSTATUS has 6 bytes');
  return { error: d[0], ms: d[1] | d[2] << 8 | d[3] << 16, state: d[4] };
};
const settled = function* (host, want) {
  for (let asked = 0; asked < 200; asked++) {
    const s = yield* status(host);
    if (s.error || want.includes(s.state)) return s;
    yield* host.sleep(Math.max(s.ms, 0.1));
  }
  throw new Error('still busy');
};
// A file into a section: 0, or DFU's number for what was wrong.  A block sent
// after the flash failed one before it is refused, and then the PC asks why.
export const download = function* (host, ...what) {
  try { return yield* sent(host, ...what); } catch (e) {
    if (!e.stall) throw e;
    const s = yield* status(host);
    must(s.state === ERROR && s.error, 'refused with no reason');
    return s.error;
  }
};
const sent = function* (host, section, file, blocks = Infinity) {
  yield* host.controlOut(0x01, 11, section, 0);
  if ((yield* status(host)).state !== IDLE) yield* host.controlOut(0x21, 4, 0, 0);
  let k = 0;
  for (; k * BLOCK < file.length && k < blocks; k++) {
    yield* host.controlOut(0x21, 1, k, 0, file.subarray(k * BLOCK, (k + 1) * BLOCK));
    const s = yield* settled(host, [DNLOAD_IDLE]);
    if (s.error) { must(s.state === ERROR, 'an error in another state'); return s.error; }
  }
  if (blocks !== Infinity) return 0;
  yield* host.controlOut(0x21, 1, k, 0);
  return (yield* settled(host, [IDLE])).error;
};
// With noise a transfer can fail, and then the PC starts afresh.
const sure = function* (host, what) {
  for (let left = 8; ; left--)
    try { return yield* what(); } catch (e) {
      if (!(e instanceof UsbError) || e.stall || !left) throw e;
      yield* host.enumerate();
    }
};
const stalls = function* (transfer, what) {
  try { yield* transfer; } catch (e) { if (e.stall) return; throw e; }
  throw new Error(`${what}: not refused`);
};

export default function* (host) {
  yield* host.enumerate();
  const alts = [];
  const c = host.config;
  for (let k = 0; k < c.length; k += c[k]) if (c[k + 1] === 4) alts.push(c[k + 8]);
  must(alts.length === 32 && c.length === (c[2] | c[3] << 8), `${alts.length} sections`);
  const name = (k) => sure(host, function* () {
    const s = yield* host.controlIn(0x80, 6, 0x300 | alts[k], 0x409, 255);
    must(s[0] === s.length && s[1] === 3, 'a string');
    return Buffer.from(s.subarray(2)).toString('utf16le');
  });
  const named = function* (k, want) { const n = yield* name(k); must(n === want, `section ${k} is "${n}", not "${want}"`); };
  const install = function* (k, file, want = 0) {
    const got = yield* sure(host, () => download(host, k, file));
    must(got === want, `section ${k}: error ${got}, not ${want}`);
  };
  yield* named(0, "0: Chooser's bitstream");
  yield* named(6, '6: Old one');
  yield* named(7, '7: Going');
  yield* named(31, '31: empty');

  for (const [k, p] of Object.entries(PACKAGES)) if (+k !== 11 && +k !== 15) yield* install(+k, p);
  yield* install(7, EMPTY);
  yield* named(5, '5: Bitstream game');
  yield* named(6, '6: New one');
  yield* named(7, '7: empty');
  yield* named(8, '8: Full');

  // Refused, and nothing touched.
  const { 5: bits, 6: small } = PACKAGES;
  for (const k of [0, 1, 2, 3]) { yield* install(k, small, 3); yield* install(k, EMPTY, 3); }
  yield* install(12, Buffer.alloc(9000, 0x42), 2);
  yield* install(12, Buffer.concat([EMPTY, EMPTY]), 2);
  yield* install(12, small.subarray(0, 100), 2);
  yield* install(4, small, 1);
  yield* install(12, bits, 1);
  // Refused half way, which leaves no package.
  yield* install(13, Buffer.concat([PACKAGES[8], Buffer.alloc(1)]), 8);
  yield* install(14, small.subarray(0, 8192), 9);
  yield* named(13, '13: empty');

  // The cable pulled, and another try.
  yield* sure(host, () => download(host, 11, PACKAGES[8], 5));
  yield* host.enumerate(9);
  yield* named(11, '11: empty');
  yield* install(11, PACKAGES[11]);
  yield* named(11, '11: Second try');
  yield* sure(host, () => download(host, 15, PACKAGES[15], 7));
  yield* host.enumerate(10);
  yield* named(15, '15: empty');
  yield* install(15, PACKAGES[15]);

  // What is no part of a download, or out of turn.
  yield* sure(host, function* () {
    yield* host.controlOut(0x21, 4, 0, 0);
    yield* stalls(host.controlOut(0x21, 1, 0, 0), 'an empty file');
    yield* host.controlOut(0x21, 4, 0, 0);
    yield* stalls(host.controlOut(0x21, 1, 1, 0, small.subarray(0, 64)), 'block 1 first');
    must((yield* status(host)).error === 15, 'and why');
    yield* host.controlOut(0x21, 4, 0, 0);
    yield* stalls(host.controlIn(0xa1, 2, 0, 0, 64), 'an upload');
    yield* stalls(host.controlOut(0x01, 11, 32, 0), 'section 32');
    must((yield* status(host)).state === IDLE, 'idle after all that');
  });
  return 'every download as it should be';
}
