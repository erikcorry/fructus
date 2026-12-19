#!/usr/bin/env node
// =============================================================================
// bitstream.mjs - one of tools/builds.mjs's builds, as a bitstream for the board
// =============================================================================
//
//   node tools/bitstream.mjs NAME [--seeds N] [--jobs N]     (just bitstream NAME)
//   node tools/bitstream.mjs --all                           (just bitstreams)
//   node tools/bitstream.mjs --list
//
// Synthesises the build as tools/speed.mjs measures it - tools/fpga.mjs, the
// same script - and places it at seeds 1, 2, 3 ... until one meets every
// clock the build runs at: the processor's, and HDMI's serial clock.  The
// first that does is packed into build/bitstreams/NAME.bin, beside NAME.txt,
// which says what it is: the commit, the seed, the clocks reached and the
// cells used.  No seed of N, 8 by default, and there is no bitstream.
//
// The seed is the first that passes, not the fastest: a bitstream either
// meets its clock or it doesn't, and the same commit always gives the same
// one.  The release's are built here, with the yosys the figures were taken
// with, and uploaded: README.md, "Builds".
// =============================================================================

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { BUILDS } from './builds.mjs';
import { have, pinFile, place, run, synthesize } from './fpga.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => args.includes(name) ? Number(args[args.indexOf(name) + 1]) : dflt;
const SEEDS = opt('--seeds', 8);
const JOBS = opt('--jobs', Math.min(4, cpus().length));

if (args.includes('--list') || args.length === 0) {
  for (const [name, b] of Object.entries(BUILDS)) {
    console.log(`${name.padEnd(11)} ${b.ready ? 'ready  ' : 'not yet'}  ${b.board}: ${b.summary}`);
    for (const m of b.missing ?? []) console.log(`${''.padEnd(22)}- ${m}`);
  }
  process.exit(args.length === 0 ? 2 : 0);
}

const names = args.includes('--all')
  ? Object.keys(BUILDS).filter((n) => BUILDS[n].ready)
  : args.filter((a, i) => !a.startsWith('--') && !['--seeds', '--jobs'].includes(args[i - 1]));
for (const name of names) {
  const b = BUILDS[name];
  if (!b) { console.error(`bitstream.mjs: no build ${name}; --list has them`); process.exit(2); }
  if (!b.ready) {
    console.error(`bitstream.mjs: ${name} is not ready yet:`);
    for (const m of b.missing) console.error(`  - ${m}`);
    process.exit(1);
  }
}
for (const tool of ['yosys', 'nextpnr-ice40', 'icepack'])
  if (!await have(tool)) { console.error(`bitstream.mjs: ${tool} is not installed`); process.exit(1); }

const commit = (await run('git', ['log', '-1', '--format=%h %cs'])).stdout.trim()
  + ((await run('git', ['status', '--porcelain', '--untracked-files=no'])).stdout.trim() ? ' (modified)' : '');
let failed = 0;
for (const name of names) {
  const b = BUILDS[name];
  const out = `build/bitstream-${name}`;
  rmSync(out, { recursive: true, force: true });
  process.stdout.write(`${name}: synthesising ... `);
  const count = await synthesize(b.fpga, out);
  pinFile(b.fpga, out);
  console.log(`${count('SB_LUT4')} LUT4, ${count('SB_RAM40_4K')} block RAMs`);
  // A seed passes when every clock is met.
  const passes = (r) => r.mhz >= b.mhz && (!b.serial || r.ser >= b.serial);
  let pass = null;
  for (let s = 1; s <= SEEDS && !pass; s += JOBS) {
    const batch = [...Array(Math.min(JOBS, SEEDS - s + 1)).keys()].map((i) => s + i);
    const rs = await Promise.all(batch.map((seed) =>
      place(b.fpga, out, seed, { freq: b.mhz, asc: `${out}/s${seed}.asc` })));
    for (const r of rs)
      console.log(`  seed ${String(r.seed).padStart(2)}  ${r.mhz.toFixed(2)} MHz`
                + (b.serial ? `  serial ${r.ser.toFixed(2)}` : '') + `  ${r.lc} cells  ${passes(r) ? 'passes' : 'misses'}`);
    pass = rs.find(passes) ?? null;
  }
  if (!pass) {
    console.log(`FAIL  ${name}: no seed of ${SEEDS} meets ${b.mhz} MHz${b.serial ? ` and ${b.serial}` : ''}`);
    failed++;
    continue;
  }
  mkdirSync('build/bitstreams', { recursive: true });
  await run('icepack', [`${out}/s${pass.seed}.asc`, `build/bitstreams/${name}.bin`]);
  const bytes = readFileSync(`build/bitstreams/${name}.bin`).length;
  writeFileSync(`build/bitstreams/${name}.txt`,
    `${name}: ${b.summary}\n`
    + `for ${b.board}\n`
    + `commit ${commit}, seed ${pass.seed}\n`
    + `${pass.mhz.toFixed(2)} MHz against ${b.mhz}` + (b.serial ? `, serial ${pass.ser.toFixed(2)} against ${b.serial}` : '') + '\n'
    + `${pass.lc} logic cells of 5280, ${count('SB_RAM40_4K')} block RAMs of 30\n`);
  console.log(`ok    build/bitstreams/${name}.bin: ${bytes} bytes, seed ${pass.seed}`);
}
process.exit(failed ? 1 : 0);
