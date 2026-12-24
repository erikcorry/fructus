#!/usr/bin/env node
// =============================================================================
// usbdev-sim-check.mjs - a program on the simulator's USB device port
// =============================================================================
//
//   node tests/usbdev-sim-check.mjs
//
// tests/usbdev.c, through crt/include/fructus/usbdev.h, on tools/fcc-run.mjs
// --usb-host, with tests/usbdev-session.mjs for the PC: enumerated twice, data
// of all sizes there and back, a STALL, a transfer left half done; at -Os and
// -O2, and with noise.  Then that the run fails when it should: a program that
// never attaches, one that attaches and does nothing, and a session that throws.
// tests/usbdev-check.mjs holds the port to the RTL.
// =============================================================================

import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';

const DIR = 'build/usbdev-sim-check';
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
const sh = promisify(execFile);
const fcc = (src, out, opt) => sh('tools/fcc', [opt, src, '-o', `${DIR}/${out}`]);
const run = async (prog, session, ...args) => {
  try { return { status: 0, ...await sh('node', ['tools/fcc-run.mjs', `${DIR}/${prog}.bin`, '--usb-host', session, '--stats', ...args]) }; }
  catch (e) { return { status: e.code, stderr: e.stderr }; }
};
writeFileSync(`${DIR}/idle.c`, 'int main (void) { for (;;) __asm__ volatile (""); }\n');
writeFileSync(`${DIR}/deaf.c`, '#include <fructus/usbdev.h>\nint main (void) { fructus_usbdev_settings (FRUCTUS_USBDEV_ATTACH, 0); for (;;) fructus_usb_status (); }\n');
writeFileSync(`${DIR}/throws.mjs`, "export default function* (host) { yield* host.enumerate(); throw new Error('on purpose'); }\n");
await Promise.all([fcc('tests/usbdev.c', 'os', '-Os'), fcc('tests/usbdev.c', 'o2', '-O2'),
                   fcc(`${DIR}/idle.c`, 'idle', '-Os'), fcc(`${DIR}/deaf.c`, 'deaf', '-Os')]);

const SESSION = 'tests/usbdev-session.mjs', GOOD = /the USB host is done: 16 sizes there and back; (\d+) transactions, (\d+) NAKs/;
const cases = [
  ['at -Os', ['os', SESSION, '--max', '3e7'], 0, GOOD],
  ['at -O2', ['o2', SESSION, '--max', '3e7'], 0, GOOD],
  ...[6, 7, 8, 9, 11, 13].flatMap((n) => ['os', 'o2'].map((o) =>
    [`noise 1 in ${n}, ${o}`, [o, SESSION, '--usb-noise', String(n), '--max', '6e7'], 0, GOOD])),
  ['never attached', ['idle', SESSION, '--max', '3e6'], 125, /the USB host was not done/],
  ['attached and deaf', ['deaf', SESSION, '--max', '1e8'], 1, /the USB host: request 6 \(0x80\)'s data/],
  ['a session that throws', ['os', `${DIR}/throws.mjs`, '--max', '3e7'], 1, /the USB host: Error: on purpose/],
];
let bad = 0, said = '';
const results = await Promise.all(cases.map(([, args]) => run(...args)));
cases.forEach(([what, , status, words], k) => {
  const r = results[k];
  if (r.status !== status || !words.test(r.stderr)) {
    bad++;
    console.log(`FAIL  tests/usbdev-sim-check.mjs: ${what}: exit ${r.status}, not ${status}, or not ${words}:\n${r.stderr}`);
  }
  if (k === 0) said = GOOD.exec(r.stderr)?.slice(1) ?? '';
});
if (bad) process.exit(1);
rmSync(DIR, { recursive: true, force: true });
console.log(`ok    tests/usbdev-sim-check.mjs: tests/usbdev.c enumerated and 16 sizes there and back in ${said[0]} transactions, ${said[1]} of them NAKed; with noise; and what fails, fails`);
