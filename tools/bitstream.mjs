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
// same script - and places it at seeds 1 to N, 8 by default, and keeps THE
// SEED WITH THE MOST MARGIN: of the clocks the build runs at - the
// processor's, and HDMI's serial clock - the one nearest its target decides,
// as the fraction it is over.  The first seed of b-game to pass had its
// serial clock 0.5% over 126 MHz, and its third 8%; nextpnr's timing model
// calls both a pass, but a real board's voltage and temperature are kinder
// to the second.  It is packed into build/bitstreams/NAME.bin, beside
// NAME.txt, which says what it is: the commit, the seed, the clocks reached
// and the cells used.  No seed meets every clock, and there is no bitstream.
//
// A BUILD WITH NO DISPLAY, `raise` in tools/builds.mjs, has a floor and not
// a fixed clock: it runs at the fastest of the PLL's steps from 12 MHz -
// 30, 30.375, 30.75 ... 33, then 33.75, 34.5 ... - that the best seed clears
// by 3%, and at the floor when it clears only that.  No seed clears the floor, and there is no
// bitstream.
//
// nextpnr places the same netlist at the same seed the same way, so the same
// commit and tools always give the same bitstream.  The release's are built
// here, with the yosys the figures were taken with, and uploaded: README.md,
// "Builds".
// =============================================================================

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { BUILDS } from './builds.mjs';
import { clockFor, have, pinFile, place, pll, run, synthesize } from './fpga.mjs';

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
  // A build without a fixed clock is synthesised first at its floor's PLL.
  const b = BUILDS[name].raise ? { ...BUILDS[name], fpga: { ...BUILDS[name].fpga, pll: pll(BUILDS[name].mhz) } }
                               : BUILDS[name];
  const out = `build/bitstream-${name}`;
  rmSync(out, { recursive: true, force: true });
  process.stdout.write(`${name}: synthesising ... `);
  const count = await synthesize(b.fpga, out);
  pinFile(b.fpga, out);
  console.log(`${count('SB_LUT4')} LUT4, ${count('SB_RAM40_4K')} block RAMs`);
  // A seed's margins are its clocks', each as the fraction over its target,
  // tightest first: it passes when the first is 0 or more.  Seeds are
  // compared on the tightest and then the next, so that where HDMI's serial
  // clock tops out at the same speed on most seeds the processor's decides;
  // the lowest seed wins a full tie.
  const margins = (r, mhz = b.mhz) =>
    [r.mhz / mhz - 1, ...(b.serial ? [r.ser / b.serial - 1] : [])].sort((x, y) => x - y);
  const better = (x, y) => {
    const a = margins(x), c = margins(y);
    for (let i = 0; i < a.length; i++) if (a[i] !== c[i]) return a[i] > c[i];
    return false;
  };
  let pass = null;
  for (let s = 1; s <= SEEDS; s += JOBS) {
    const batch = [...Array(Math.min(JOBS, SEEDS - s + 1)).keys()].map((i) => s + i);
    const rs = await Promise.all(batch.map((seed) =>
      place(b.fpga, out, seed, { freq: b.mhz, asc: `${out}/s${seed}.asc` })));
    for (const r of rs) {
      const m = margins(r)[0];
      console.log(`  seed ${String(r.seed).padStart(2)}  ${r.mhz.toFixed(2)} MHz`
                + (b.serial ? `  serial ${r.ser.toFixed(2)}` : '') + `  ${r.lc} cells  `
                + `${m >= 0 ? 'passes' : 'misses'} by ${(100 * Math.abs(m)).toFixed(1)}%`);
      if (m >= 0 && (!pass || better(r, pass))) pass = r;
    }
  }
  if (!pass) {
    console.log(`FAIL  ${name}: no seed of ${SEEDS} meets ${b.mhz} MHz${b.serial ? ` and ${b.serial}` : ''}`);
    failed++;
    continue;
  }
  // A BUILD WITH NO DISPLAY GOES FASTER when the seed allows: its clock is the
  // fastest the PLL makes exactly that the seed clears by HEADROOM, and
  // b.mhz, the floor, when none is - which the seed need only clear.  The
  // PLL's settings are synthesised in, so the netlist is made again at the
  // new clock and placed at the same seed, which must still clear it.
  let mhz = b.mhz, ascAt = `${out}/s${pass.seed}.asc`;
  if (b.raise) {
    mhz = clockFor(pass.mhz, b.mhz);
    if (mhz !== b.mhz) {
      console.log(`  seed ${pass.seed} clears ${mhz} MHz by ${(100 * (pass.mhz / mhz - 1)).toFixed(1)}%: `
                + `synthesising again with the PLL at ${mhz}`);
      const fpga = { ...b.fpga, pll: pll(mhz) };
      const again = `${out}/at${mhz}`;
      await synthesize(fpga, again);
      pinFile(fpga, again);
      const r = await place(fpga, again, pass.seed, { freq: mhz, asc: `${again}/s${pass.seed}.asc` });
      if (r.mhz < mhz) {
        console.log(`FAIL  ${name}: seed ${pass.seed} at ${mhz} MHz's PLL reaches ${r.mhz.toFixed(2)}`);
        failed++;
        continue;
      }
      pass = r; ascAt = `${again}/s${pass.seed}.asc`;
    }
  }
  const margin = margins(pass, mhz)[0];
  mkdirSync('build/bitstreams', { recursive: true });
  await run('icepack', [ascAt, `build/bitstreams/${name}.bin`]);
  const bytes = readFileSync(`build/bitstreams/${name}.bin`).length;
  writeFileSync(`build/bitstreams/${name}.txt`,
    `${name}: ${b.summary}\n`
    + `for ${b.board}\n`
    + `commit ${commit}, seed ${pass.seed} of ${SEEDS}, the most margin: ${(100 * margin).toFixed(1)}%\n`
    + `${pass.mhz.toFixed(2)} MHz against ${mhz}` + (b.raise ? `, clocked at ${mhz} (the floor ${b.mhz})` : '') + (b.serial ? `, serial ${pass.ser.toFixed(2)} against ${b.serial}` : '') + '\n'
    + `${pass.lc} logic cells of 5280, ${count('SB_RAM40_4K')} block RAMs of 30\n`);
  console.log(`ok    build/bitstreams/${name}.bin: ${bytes} bytes, seed ${pass.seed}, `
            + `${mhz} MHz, ${(100 * margin).toFixed(1)}% margin`);
}
process.exit(failed ? 1 : 0);
