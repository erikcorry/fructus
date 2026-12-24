#!/usr/bin/env node
// =============================================================================
// dfu-check.mjs - updater/updater.c, with a PC that sends it packages
// =============================================================================
//
//   node tests/dfu-check.mjs
//
// The updater on tools/fcc-run.mjs, its flash tools/flash.js with the datasheet's
// times, and tests/dfu-session.mjs for the PC.  Then the flash, byte for byte:
// each package where it was sent with 0xff after it, or the old version's
// storage if it had the same name, the wiped section wiped,
// the first 512 KB and every other section as they were.  With noise too, and
// with a byte of the flash worn out, which the PC is told of.  And
// stopped at 40 moments in an install over an old package: the section
// then has the old one, whole, or no magic number, or the new one, whole.
// =============================================================================

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { ENTRY } from '../tools/chooser-entry.mjs';
import { EMPTY, PACKAGES, packageOf } from './dfu-session.mjs';

const DIR = 'build/dfu-check', SECTION = 0x20000, sh = promisify(execFile);
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
let bad = 0, checks = 0;
const check = (what, ok, more = '') => { checks++; if (!ok) { bad++; console.log(`FAIL  tests/dfu-check.mjs: ${what} ${more}`); } };

const before = Buffer.alloc(0x400000, 0xff);
before.fill(0x5a, 0, 4 * SECTION);
const old = (name, kind = ENTRY.PROGRAM) => packageOf(kind, name, 0x1e000, 77);       // storage and all
old(['Old', 'one']).copy(before, 6 * SECTION);
old(['Going']).copy(before, 7 * SECTION);
old(['Left', 'alone']).copy(before, 20 * SECTION);
for (const k of [9, 10, 15]) old(['Same', 'game']).copy(before, k * SECTION);
old(['Same', 'game'], ENTRY.DATA).copy(before, 16 * SECTION);
writeFileSync(`${DIR}/before.bin`, before);
writeFileSync(`${DIR}/one.mjs`, `import { download, PACKAGES } from '../../tests/dfu-session.mjs';
export default function* (host) { yield* host.enumerate(); return \`error \${yield* download(host, 6, PACKAGES[8])}\`; }\n`);
await Promise.all(['-Os', '-O2'].map((opt) => sh('tools/fcc', [opt, '-Wall', 'updater/updater.c', '-o', `${DIR}/updater${opt}`])));

let runs = 0;
const run = async (opt, session, ...args) => {
  const save = `${DIR}/after${runs++}.bin`;
  let r;
  try { r = { status: 0, ...await sh('node', ['tools/fcc-run.mjs', `${DIR}/updater${opt}.bin`, '--usb-host', session, '--stats',
                                              '--flash', `${DIR}/before.bin`, '--flash-save', save, ...args]) }; }
  catch (e) { r = { status: e.code, stderr: e.stderr }; }
  const flash = existsSync(save) ? readFileSync(save) : before;
  rmSync(save, { force: true });
  return { ...r, flash };
};
const sectionOf = (flash, k) => flash.subarray(k * SECTION, (k + 1) * SECTION);
const filled = (p) => Buffer.concat([p, Buffer.alloc(SECTION - p.length, 0xff)]);

// A program over its old version: the storage past the file's last 4 KB stays.
const over = (k) => {
  const p = PACKAGES[k], from = Math.ceil(p.length / 4096) * 4096, s = filled(p);
  sectionOf(before, k).copy(s, from, from);
  return s;
};

const whole = async (what, opt, ...args) => {
  const { status, stderr, flash } = await run(opt, 'tests/dfu-session.mjs', '--max', '1e9', ...args);
  check(what, status === 0 && stderr.includes('every download as it should be'), `exit ${status}: ${stderr}`);
  if (status) return;
  check(`${what}: the guard is on, and was not run into`, !stderr.includes('refused'), stderr);
  for (let k = 0; k < 32; k++) {
    const has = sectionOf(flash, k);
    if (k === 13 || k === 14) check(`${what}: section ${k} is no package`, has[0] === 0xff);
    else check(`${what}: section ${k}`, has.equals([9, 10, 15].includes(k) ? over(k) : PACKAGES[k] ? filled(PACKAGES[k]) : k === 7 ? filled(EMPTY) : sectionOf(before, k)));
  }
};
await Promise.all([whole('at -Os', '-Os', '--flash-guard'), whole('at -O2', '-O2'),
                   whole('noise 1 in 40', '-Os', '--usb-noise', '40'), whole('noise 1 in 15', '-Os', '--usb-noise', '15')]);

// A byte of section 6 worn out: DFU's 5 for the magic number's, 7 elsewhere.
await Promise.all([[6 * SECTION + 3, 5], [6 * SECTION + 0x4321, 7], [7 * SECTION - 1, 7]].map(async ([worn, error]) => {
  if (error === 7) check('a byte that is not 0 anyway', PACKAGES[8][worn - 6 * SECTION] !== 0);
  const { stderr, flash } = await run('-Os', `${DIR}/one.mjs`, '--max', '1e9', '--flash-worn', String(worn));
  check(`byte 0x${worn.toString(16)} worn out`, stderr.includes(`error ${error};`) && flash.toString('latin1', 6 * SECTION, 6 * SECTION + 8) !== ENTRY.MAGIC, stderr);
}));

// Stopped on the way.
const { stderr } = await run('-Os', `${DIR}/one.mjs`, '--max', '1e9');
const cycles = +(/(\d+) cycles/.exec(stderr)?.[1] ?? 0), instructions = +(/(\d+) instructions/.exec(stderr)?.[1] ?? 0);
check('an install to stop', /error 0/.test(stderr) && instructions > 0, stderr);
const seen = { old: 0, none: 0, new: 0 }, N = 40, want = filled(PACKAGES[8]);
const stops = Array.from({ length: N }, (_, k) => Math.round(instructions * (k + 1) / N));
await Promise.all([0, 1, 2, 3].map(async (lane) => {
  for (let k = lane; k < N; k += 4) {
    const { flash } = await run('-Os', `${DIR}/one.mjs`, '--max', String(stops[k])), has = sectionOf(flash, 6);
    const is = has.equals(sectionOf(before, 6)) ? 'old' : has.equals(want) ? 'new' : has.toString('latin1', 0, 8) !== ENTRY.MAGIC ? 'none' : 'half';
    if (is === 'half') check(`stopped after ${stops[k]}`, false, 'half a package with a magic number'); else { seen[is]++; checks++; }
  }
}));
check('stops before, during and after', seen.old && seen.none && seen.new, JSON.stringify(seen));

if (bad) process.exit(1);
rmSync(DIR, { recursive: true, force: true });
console.log(`ok    tests/dfu-check.mjs: ${checks} checks - packages installed, replaced, with the storage kept or not, and wiped, what is refused, a worn byte, noise, and an install of 128 KB, ${(cycles / 25.2e6).toFixed(2)} s, stopped at ${N} moments: ${seen.old} the old package, ${seen.none} none, ${seen.new} the new`);
