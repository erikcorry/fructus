// dfu-session.mjs - what tests/dfu-check.mjs has a PC do to updater/updater.c,
// for tools/fcc-run.mjs --usb-host: downloads as dfu-util does them, those that
// should work and those that should not.  The files are PACKAGES, by section.
import { UsbError } from '../tools/usb-host.js';
import { ENTRY, plainEntry } from '../tools/chooser-entry.mjs';

// What tools/fcc is to make the updater of; the justfile's `packages' too.
export const UPDATER = ['-T', 'ld/fructus-writethru.ld', 'updater/updater.c', 'updater/screen.cc', 'terminal/font.cc'];

const must = (ok, what) => { if (!ok) throw new Error(what); };
const BLOCK = 4096, IDLE = 2, DNLOAD_IDLE = 5, MANIFEST = 7, ERROR = 10;

const PREAMBLE = [0xff, 0x00, 0x00, 0xff, 0x7e, 0xaa, 0x99, 0x7e];
export const packageOf = (kind, name, bytes, seed, bitstream = kind === ENTRY.BITSTREAM ? 'game' : null) => {
  const body = Buffer.from(Array.from({ length: bytes }, (_, k) => (k * 31 + (k >> 8) * 7 + seed) & 0xff));
  if (kind === ENTRY.BITSTREAM) body.set(PREAMBLE);
  return Buffer.concat([plainEntry(kind, name, bitstream && { name: bitstream, version: 3 }), body]);
};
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
// Those of the first four sections, which take J11's pins 1-2.
export const CRITICAL = [
  packageOf(ENTRY.BITSTREAM, ['Bitstream', 'b-chooser'], 104090, 11, 'b-chooser'),
  packageOf(ENTRY.BITSTREAM, ['Bitstream', 'updater'], 104090, 12, 'updater'),
  packageOf(ENTRY.DATA, ['Chooser'], 0x10000, 13),
  packageOf(ENTRY.PROGRAM, ['Updater'], 0x10000, 14, 'updater'),
];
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
  while ((yield* status(host)).state === MANIFEST) yield* host.sleep(20);     // still at the last one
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

const install = function* (host, k, file, want = 0) {
  const got = yield* sure(host, () => download(host, k, file));
  must(got === want, `section ${k}: error ${got}, not ${want}`);
};

// With pins 1-2.
export const critical = function* (host) {
  yield* host.enumerate();
  const [chooserBits, updaterBits, chooser, updater] = CRITICAL;
  // The wrong ones first, and nothing is to come of them.
  yield* install(host, 0, updaterBits, 1);
  yield* install(host, 0, PACKAGES[5], 1);
  yield* install(host, 1, chooserBits, 1);
  yield* install(host, 2, updater, 1);
  yield* install(host, 2, PACKAGES[8], 1);
  yield* install(host, 3, chooser, 1);
  yield* install(host, 3, PACKAGES[6], 1);
  yield* install(host, 2, EMPTY, 3);
  yield* install(host, 0, chooserBits.subarray(0, -1), 9);
  yield* install(host, 0, Buffer.concat([chooserBits, Buffer.alloc(1)]), 8);
  yield* install(host, 2, chooser.subarray(0, -BLOCK), 9);
  const spoilt = Buffer.from(updaterBits);
  spoilt[ENTRY.SIZE + 4] ^= 1;
  yield* install(host, 1, spoilt, 2);
  return 'refused';
};
export const criticalGood = function* (host) {
  yield* critical(host);
  for (const k of [0, 1, 3]) yield* install(host, k, CRITICAL[k]);
  // The PC gone in the middle of the copy, and back, and in the way.
  yield* sure(host, function* () {
    const file = CRITICAL[2];
    yield* download(host, 2, file, file.length / BLOCK);
    yield* host.controlOut(0x21, 1, file.length / BLOCK, 0);
    while ((yield* status(host)).ms !== 5) yield* host.sleep(1);
  });
  yield* host.sleep(250);                      // in the copy's erases
  yield* host.enumerate(9);
  yield* sure(host, function* () {
    must((yield* status(host)).state === MANIFEST, 'the copy was over too soon to test');
    yield* host.controlOut(0x21, 6, 0, 0);
    yield* host.controlOut(0x21, 4, 0, 0);
    yield* host.controlOut(0x01, 11, 6, 0);
    yield* stalls(host.controlOut(0x21, 1, 0, 0, PACKAGES[6].subarray(0, BLOCK)), 'a download in the copy');
    must((yield* settled(host, [IDLE])).error === 0, 'the copy');
  });
  return 'replaced';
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
  yield* named(0, "0: Chooser's bitstream");
  yield* named(6, '6: Old one');
  yield* named(7, '7: Going');
  yield* named(31, '31: empty');

  for (const [k, p] of Object.entries(PACKAGES)) if (+k !== 11 && +k !== 15) yield* install(host, +k, p);
  yield* install(host, 7, EMPTY);
  yield* named(5, '5: Bitstream game');
  yield* named(6, '6: New one');
  yield* named(7, '7: empty');
  yield* named(8, '8: Full');

  // Refused, and nothing touched.
  const { 5: bits, 6: small } = PACKAGES;
  for (const k of [0, 1, 2, 3]) { yield* install(host, k, small, 3); yield* install(host, k, EMPTY, 3); }
  yield* install(host, 12, Buffer.alloc(9000, 0x42), 2);
  yield* install(host, 12, Buffer.concat([EMPTY, EMPTY]), 2);
  yield* install(host, 12, small.subarray(0, 100), 2);
  yield* install(host, 4, small, 1);
  yield* install(host, 12, bits, 1);
  // Refused half way, which leaves no package.
  yield* install(host, 13, Buffer.concat([PACKAGES[8], Buffer.alloc(1)]), 8);
  yield* install(host, 14, small.subarray(0, 8192), 9);
  yield* named(13, '13: empty');

  // The cable pulled, and another try.
  yield* sure(host, () => download(host, 11, PACKAGES[8], 5));
  yield* host.enumerate(9);
  yield* named(11, '11: empty');
  yield* install(host, 11, PACKAGES[11]);
  yield* named(11, '11: Second try');
  yield* sure(host, () => download(host, 15, PACKAGES[15], 7));
  yield* host.enumerate(10);
  yield* named(15, '15: empty');
  yield* install(host, 15, PACKAGES[15]);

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
