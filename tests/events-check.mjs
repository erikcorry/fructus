#!/usr/bin/env node
// =============================================================================
// events-check.mjs - crt/events.c, fructus/events.h's queue, on tools/fcc-run.mjs
// =============================================================================
//
//   node tests/events-check.mjs
//
// Builds tests/events.c on ld/fructus-writethru.ld, with the C library's
// vectors, crt/vectors.s, whose UART and display line vectors jump to the
// drivers' handlers, and runs it
// on 600 bytes paced at 230400 baud with the display's line interrupt on.
// The program checks the ring against a model itself (its exit status);
// this checks what it prints:
//
//   - every byte echoed, in order, and none lost, to overrun or to the ring;
//   - fewer EVENT_RX than bytes: coalesced behind the one the program held;
//   - the line events walk -32 96 304 488 three times round, two words
//     rewritten as their lines come;
//
// and reports the line interrupt's cost, a frame's counting loop with it on
// and making no events against with it off.  Skips without the compiler.
// =============================================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';

if (!existsSync('build/gcc/gcc/xgcc') || !existsSync('build/cross-bin/fructus-elf-as')) {
  console.log('skip  tests/events-check.mjs: the compiler is not built');
  process.exit(0);
}
mkdirSync('build', { recursive: true });
execFileSync('tools/fcc', ['-Os', '-T', 'ld/fructus-writethru.ld', 'tests/events.c',
  '-o', 'build/_events'], { stdio: 'inherit' });

// Printable bytes and no newline, so that the echo is easy to find.
let seed = 1;
const input = Buffer.from(Array.from({ length: 600 }, () => {
  seed = (seed * 1103515245 + 12345) >>> 0;
  return 0x21 + ((seed >>> 16) % 94);
}));
writeFileSync('build/_events.in', input);
const run = spawnSync('node', ['tools/fcc-run.mjs', 'build/_events.bin', '--input', 'build/_events.in', '--paced'],
  { encoding: 'latin1' });
for (const f of ['_events', '_events.bin', '_events.in']) rmSync(`build/${f}`, { force: true });

let bad = 0;
const check = (what, ok, why = '') => {
  if (!ok) { bad++; console.log(`FAIL  ${what}${why ? `: ${why}` : ''}`); }
};
const out = run.stdout;
check('the program\'s own checks', run.status === 0, `exit ${run.status} ${run.stderr.trim()}`);
check('every byte echoed, in order', out.startsWith(input.toString('latin1') + '\n'));
check('nothing lost to overrun', !/lost to overrun/.test(run.stderr), run.stderr.trim());
const rx = /^rx events (\d+) bytes (\d+) lost (\d+)$/m.exec(out);
check('every byte in an EVENT_RX, none lost to a full ring',
      rx && +rx[2] === input.length && rx[3] === '0', rx?.[0]);
check('bytes coalesced behind the event held', rx && +rx[1] < input.length, rx?.[0]);
// From -32 or from 96, the two lines asked for first, whichever the beam was
// before when the program got there.
const walks = [0, 1].map((from) => Array.from({ length: 12 }, (_, k) => [-32, 96, 304, 488][(from + k) % 4]).join(' '));
const lines = /^lines (.*)$/m.exec(out)?.[1];
check('the line events walked round four lines on two words', walks.includes(lines), lines);
const cost = /^cost (\d+)\/1000$/m.exec(out);
check('the cost printed', cost);

if (bad) { console.log(`FAIL  tests/events-check.mjs: ${bad} wrong`); process.exit(1); }
console.log(`ok    tests/events-check.mjs: ${input.length} bytes in ${rx[1]} EVENT_RX, 12 line events, `
            + `the line interrupt ${(cost[1] / 10).toFixed(1)}% of the processor`);
