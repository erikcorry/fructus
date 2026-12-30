#!/usr/bin/env node
// =============================================================================
// fcc-run-check.mjs - how tools/fcc-run.mjs ends a program that never does
// =============================================================================
//
//   node tests/fcc-run-check.mjs
//
// --max-frames N writes N frames and exits 0, however many instructions they
// take, unless --max says fewer; --max alone is still exit 125; a program that
// ends first has its own status.  And a missing program or display is a line
// and exit 2, not a stack trace.
// =============================================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

if (!existsSync('build/gcc/gcc/cc1')) {
  console.log('skip  tests/fcc-run-check.mjs: no compiler, `just build-gcc\'');
  process.exit(0);
}

const DIR = 'build/fcc-run-check';
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
let checks = 0, bad = 0;
const check = (what, ok, more = '') => { checks++; if (!ok) { bad++; console.log(`FAIL  tests/fcc-run-check.mjs: ${what} ${more}`); } };

// Flips the buffer shown every frame, for ever or for COUNT frames.
writeFileSync(`${DIR}/flip.c`, `#include <fructus/display.h>
int main (void)
{
  unsigned shown = 0;
  for (long n = 0; COUNT == 0 || n < COUNT; n++) {
    shown ^= DISPLAY_SHOW_A;
    DISPLAY_MODE = shown;
    display_sync ();
  }
  return 7;
}
`);
for (const [name, count] of [['forever', 0], ['five', 5]])
  execFileSync('tools/fcc', ['-O2', `-DCOUNT=${count}`, `${DIR}/flip.c`, '-o', `${DIR}/${name}`]);

const run = (args, env = process.env) => spawnSync('node', ['tools/fcc-run.mjs', ...args], { encoding: 'utf8', env });
function frames(name, args) {
  const r = run([`${DIR}/${name}.bin`, '--frames', `${DIR}/frames`, ...args]);
  const n = readdirSync(`${DIR}/frames`).length;
  rmSync(`${DIR}/frames`, { recursive: true });
  return { status: r.status, n, err: r.stderr };
}
let r = frames('forever', ['--max-frames', '12']);
check('--max-frames 12', r.status === 0 && r.n === 12 && !r.err, JSON.stringify(r));
r = frames('forever', ['--max-frames', '1']);
check('--max-frames 1', r.status === 0 && r.n === 1, JSON.stringify(r));
r = frames('forever', ['--max-frames', '1000', '--max', '1e6']);
check('--max before --max-frames', r.status === 125 && r.n < 20, JSON.stringify(r));
r = frames('forever', ['--max', '1e6']);
check('--max alone', r.status === 125 && /ran out after 1000000 /.test(r.err), JSON.stringify(r));
r = frames('five', ['--max-frames', '1000']);
check('a program that ends has its own status', r.status === 7 && r.n >= 5 && r.n <= 6, JSON.stringify(r));

const line = (r) => r.status === 2 && r.stderr.trim().split('\n').length === 1 && r.stderr.startsWith('fcc-run: ');
r = run([`${DIR}/none.bin`]);
check('no program', line(r), r.stderr);
r = run([`${DIR}/five.bin`, '--keyboard'], { ...process.env, DISPLAY: '' });
check('no display', line(r), r.stderr);

if (bad) process.exit(1);
console.log(`ok    tests/fcc-run-check.mjs: runs that never end, and what is missing, ${checks} checks`);
