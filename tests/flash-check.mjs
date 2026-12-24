#!/usr/bin/env node
// =============================================================================
// flash-check.mjs - the flash model's protection and times
// =============================================================================
//
//   node tests/flash-check.mjs
//
// tools/flash.js against the W25Q32JV datasheet's tables 7.1.11 and 7.1.12, a
// row each of what its protect bits cover; erases and programs at the edge of
// a guard; the status registers saved, volatile and reset; busy; a power
// cut.  Then tests/flash-guard.c, crt/include/fructus/spi.h's guard, on
// tools/fcc-run.mjs.  tests/spi-check.mjs holds the commands to the RTL.
// =============================================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Flash, protectedRange } from '../tools/flash.js';

let checks = 0, bad = 0;
const check = (what, ok, more = '') => { checks++; if (!ok) { bad++; console.log(`FAIL  tests/flash-check.mjs: ${what} ${more}`); } };
const hex = (a) => a.map((x) => x.toString(16)).join(' - ');

// SEC TB BP2-0, then the bytes covered with CMP 0 and with CMP 1.
const M = 0x400000;
for (const [bits, plain, complement] of [
  ['00000', [0, 0], [0, M]], ['00001', [0x3f0000, M], [0, 0x3f0000]], ['00010', [0x3e0000, M], [0, 0x3e0000]],
  ['00011', [0x3c0000, M], [0, 0x3c0000]], ['00100', [0x380000, M], [0, 0x380000]], ['00101', [0x300000, M], [0, 0x300000]],
  ['00110', [0x200000, M], [0, 0x200000]], ['01001', [0, 0x10000], [0x10000, M]], ['01010', [0, 0x20000], [0x20000, M]],
  ['01011', [0, 0x40000], [0x40000, M]], ['01100', [0, 0x80000], [0x80000, M]], ['01101', [0, 0x100000], [0x100000, M]],
  ['01110', [0, 0x200000], [0x200000, M]], ['00111', [0, M], [0, 0]], ['11111', [0, M], [0, 0]],
  ['10001', [0x3ff000, M], [0, 0x3ff000]], ['10010', [0x3fe000, M], [0, 0x3fe000]], ['10011', [0x3fc000, M], [0, 0x3fc000]],
  ['10100', [0x3f8000, M], [0, 0x3f8000]], ['10101', [0x3f8000, M], [0, 0x3f8000]], ['11001', [0, 0x1000], [0x1000, M]],
  ['11010', [0, 0x2000], [0x2000, M]], ['11011', [0, 0x4000], [0x4000, M]], ['11100', [0, 0x8000], [0x8000, M]],
  ['11101', [0, 0x8000], [0x8000, M]]])
  for (const [cmp, want] of [[0, plain], [0x40, complement]]) {
    const got = protectedRange(parseInt(bits, 2) << 2, cmp), none = (r) => r[0] === r[1];
    check(`SEC TB BP ${bits}, CMP ${cmp ? 1 : 0}`, none(want) ? none(got) : got.join() === want.join(), `covers ${hex(got)}, not ${hex(want)}`);
  }

let cycles = 0;
const flash = new Flash(new Uint8Array(M).fill(0x5a), undefined, { now: () => cycles });
const cmd = (...bytes) => { flash.select(); const r = bytes.map((b) => flash.xfer(b)); flash.deselect(); return r; };
const addr = (a) => [a >> 16, a >> 8 & 0xff, a & 0xff];
const settle = () => { cycles += 25.2e6; };
const status = () => cmd(0x05, 0)[1];
const erase = (a, how = 0x20) => { cmd(0x06); cmd(how, ...addr(a)); settle(); };

cmd(0x01, 0x30); check('a status write with no enable does nothing', status() === 0);
cmd(0x06); cmd(0x01, 0x30); check('busy while it is saved', status() === 0x31, status().toString(16)); settle();
check('saved', status() === 0x30 && flash.saved[0] === 0x30);
erase(0x7f000); erase(0x70000, 0xd8); erase(0, 0xc7);
check('guarded: a sector, a block and the chip', flash.refused === 3 && flash.mem.every((b) => b === 0x5a));
erase(0x80000); check('the first sector past the guard', flash.mem[0x80000] === 0xff && flash.mem[0x7ffff] === 0x5a && flash.mem[0x81000] === 0x5a);
cmd(0x50); cmd(0x01, 0); check('lifted, not saved, not busy', status() === 0 && flash.saved[0] === 0x30);
erase(0x7f000); check('and the sector erased', flash.mem[0x7f000] === 0xff);
cmd(0x66); cmd(0x99); check('a reset brings it back', status() === 0x30);
cmd(0x50); cmd(0x01, 0); cmd(0x03, 0, 0, 0); cmd(0x01, 0x30); check('0x50 is for the next command alone', status() === 0);

cmd(0x06); cmd(0x20, ...addr(0x90000));
check('busy: a read has nothing', cmd(0x03, ...addr(0), 0)[4] === 0xff);
cmd(0x06); cmd(0x20, ...addr(0x91000)); check('busy: another erase is ignored', flash.mem[0x91000] === 0x5a);
flash.powerCut();
check('a power cut leaves half an erase', flash.mem[0x907ff] === 0xff && flash.mem[0x90800] === 0x5a);
check('and the guard as saved', status() === 0x30);

mkdirSync('build', { recursive: true });
writeFileSync('build/_guard-flash.bin', new Uint8Array(M).fill(0x5a));
execFileSync('tools/fcc', ['-Os', '-Wall', 'tests/flash-guard.c', '-o', 'build/_guard']);
const r = spawnSync('node', ['tools/fcc-run.mjs', 'build/_guard.bin', '--flash', 'build/_guard-flash.bin', '--flash-guard', '--max', '4e7'], { encoding: 'utf8' });
check('tests/flash-guard.c', r.status === 0, `exit ${r.status} ${r.stderr}`);
check('its refusals counted', /refused 6 erases and programs/.test(r.stderr), r.stderr);

if (bad) process.exit(1);
console.log(`ok    tests/flash-check.mjs: ${checks} checks - 25 rows of the datasheet's protect bits, the 512 KB guard saved, lifted and back after a reset and a power cut, busy times, and fructus/spi.h's guard on the simulator`);
