#!/usr/bin/env node
// =============================================================================
// package-check.mjs - tools/package.mjs's files, sent to the updater
// =============================================================================
//
//   node tests/package-check.mjs
//
// The DFU suffix: its CRC by a known value, its fields, its ids the updater's own, and by the real
// dfu-suffix, if there is one on the PATH or as $DFU_SUFFIX.  Then a flash made
// two ways, which must be the same: tools/flash-image.mjs's, and an erased one
// that updater/updater.c wrote on tools/fcc-run.mjs from tools/package.mjs's
// files, the suffix taken off as dfu-util does.  And what the tool refuses: a
// build's bitstream from before the boot address moved, Model A's chooser, a
// file that is no bitstream.
// =============================================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { bitstreamPackage, dfuCrc, USB_ID } from '../tools/package.mjs';
import { UPDATER } from './dfu-session.mjs';

const DIR = 'build/package-check', SECTION = 0x20000;
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
let checks = 0, bad = 0;
const check = (what, ok, more = '') => { checks++; if (!ok) { bad++; console.log(`FAIL  tests/package-check.mjs: ${what} ${more}`); } };
const node = (...args) => spawnSync('node', args, { encoding: 'utf8' });
const pkg = (name, ...args) => {
  const r = node('tools/package.mjs', ...args, '-o', `${DIR}/${name}.pkg`);
  check(name, r.status === 0, r.stderr);
  return `${DIR}/${name}.pkg`;
};

// Programs, data, bitstreams.
const bytes = (n, seed) => Buffer.from(Array.from({ length: n }, (_, k) => (k * 13 + (k >> 8) * 5 + seed) & 0xff));
const bits = (seed) => { const b = bytes(104090, seed); Buffer.from('ff0000ff7eaa997e', 'hex').copy(b); return b; };
const write = (name, b) => writeFileSync(`${DIR}/${name}`, b);
write('chooser.bin', bytes(30000, 1)); write('game.bin', bytes(20000, 2)); write('levels.bin', bytes(9001, 3));
write('sounds.bin', bytes(100000, 4)); write('updater.bin', bytes(40000, 5));
write('game-bits.bin', bits(6)); write('updater-bits.bin', bits(7)); write('none.bin', bytes(104090, 8));
const id = '0123456789abcdef';
write('game.json', JSON.stringify({ name: ['A', 'game'], id, bitstream: 'game', program: 'game.bin', data: 'levels.bin' }));
write('plain.json', JSON.stringify({ name: 'Plain', id, program: 'game.bin' }));
write('sounds.json', JSON.stringify({ name: 'Sounds', id, data: 'sounds.bin' }));
write('updater.json', JSON.stringify({ name: 'Updater', id, bitstream: 'updater', program: 'updater.bin' }));

// A section each, as flash-image gives them out.
const files = [
  [6, pkg('game', `${DIR}/game.json`)], [7, pkg('plain', `${DIR}/plain.json`)], [8, pkg('sounds', `${DIR}/sounds.json`)],
  [4, pkg('game-bits', '--bitstream', `game:1:${DIR}/game-bits.bin`)],
  [1, pkg('updater-bits', '--bitstream', `updater:1:${DIR}/updater-bits.bin`)],
  [2, pkg('chooser', '--chooser', `${DIR}/chooser.bin`)], [3, pkg('updater', `${DIR}/updater.json`)],
  [9, pkg('empty', '--empty')],
];
check('the CRC of "123456789"', dfuCrc(Buffer.from('123456789')) === 0x340bc6d9);
let real = process.env.DFU_SUFFIX ?? 'dfu-suffix';
if (spawnSync(real, ['-V']).error) real = null;
for (const [, f] of files) {
  const b = readFileSync(f), s = b.subarray(-16);
  check(`${f}: the suffix`, s.toString('latin1', 8, 11) === 'UFD' && s[11] === 16 && s.readUInt16LE(2) === USB_ID.product && s.readUInt16LE(4) === USB_ID.vendor && s.readUInt32LE(12) === dfuCrc(b.subarray(0, -4)));
  if (real) { const r = spawnSync(real, ['-c', f], { encoding: 'utf8' }); check(`${f}: dfu-suffix`, r.status === 0, r.stdout + r.stderr); }
}

// The two flashes.  The bitstream 0 is any, for its header.
const multi = spawnSync('icemulti', ['-h']).error === undefined;
if (multi) {
  const r = node('tools/flash-image.mjs', `${DIR}/game-bits.bin`, `${DIR}/chooser.bin`, '-o', `${DIR}/image.bin`, '--full',
    '--slot', '1', `game:1:${DIR}/game-bits.bin`, '--slot', '3', `updater:1:${DIR}/updater-bits.bin`, '--updater', `${DIR}/updater.json`,
    ...['game', 'plain', 'sounds'].flatMap((e) => ['--entry', `${DIR}/${e}.json`]));
  check('flash-image', r.status === 0, r.stderr);
  const image = readFileSync(`${DIR}/image.bin`);
  // The updater starts with bitstream 0 there, and section 9 to wipe.
  const start = Buffer.alloc(image.length, 0xff);
  image.copy(start, 0, 0, SECTION);
  bytes(SECTION, 9).copy(start, 9 * SECTION);
  write('start.bin', start);
  write('session.mjs', `import { readFileSync } from 'node:fs';
import { download } from '../../tests/dfu-session.mjs';
export default function* (host) {
  yield* host.enumerate();
  const d = Buffer.from(host.device), id = [d.readUInt16LE(8), d.readUInt16LE(10)].map((v) => v.toString(16)).join(':');
  if (id !== '${USB_ID.vendor.toString(16)}:${USB_ID.product.toString(16)}') throw new Error(\`the updater is \${id}, the packages for another\`);
  for (const [k, f] of ${JSON.stringify(files)}) {
    const error = yield* download(host, k, readFileSync(f).subarray(0, -16));
    if (error) throw new Error(\`\${f}: \${error}\`);
  }
  return 'installed';
}\n`);
  execFileSync('tools/fcc', ['-Os', ...UPDATER, '-o', `${DIR}/u`]);
  const run = node('tools/fcc-run.mjs', `${DIR}/u.bin`, '--flash', `${DIR}/start.bin`, '--flash-save', `${DIR}/after.bin`,
    '--jumpers', '1', '--usb-host', `${DIR}/session.mjs`, '--stats', '--max', '1e9');
  check('all installed', run.stderr.includes('done: installed'), run.stderr);
  const after = readFileSync(`${DIR}/after.bin`);
  for (let k = 0; k < 31; k++)                 // the last is where the first four sections' files waited
    check(`section ${k} as flash-image has it`, after.subarray(k * SECTION, (k + 1) * SECTION).equals(image.subarray(k * SECTION, (k + 1) * SECTION)));
}

// The rule that lets dfu-util at it, by the same ids.
const rule = readFileSync('tools/udev/60-fructus.rules', 'utf8');
check('the udev rule\'s ids', rule.includes(`ATTR{idVendor}=="${USB_ID.vendor.toString(16)}", ATTR{idProduct}=="${USB_ID.product.toString(16)}"`));

const refused = (what, words, ...args) => {
  const r = node('tools/package.mjs', ...args, '-o', `${DIR}/no.pkg`);
  check(`refused: ${what}`, r.status === 1 && words.test(r.stderr), `exit ${r.status}: ${r.stderr}`);
};
refused('no bitstream', /does not start as icepack/, '--bitstream', `game:1:${DIR}/none.bin`);
refused('Model A\'s chooser', /iceprog/, '--bitstream', 'a-chooser');
refused('an ELF', /is an ELF/, '--chooser', `${DIR}/u`);
refused('a name too long', /name/, '--bitstream', `elevenchars:1:${DIR}/game-bits.bin`);
check('a bitstream\'s length', bitstreamPackage('game', 1, bits(1)).length === 0x2000 + 104090);

if (bad) process.exit(1);
rmSync(DIR, { recursive: true, force: true });
console.log(`ok    tests/package-check.mjs: ${checks} checks - ${files.length} packages${real ? ', their suffixes by dfu-suffix' : ''}, `
          + `${multi ? 'installed by the updater as tools/flash-image.mjs lays them out, ' : ''}and what is refused`);
