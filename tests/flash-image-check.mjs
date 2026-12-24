#!/usr/bin/env node
// =============================================================================
// flash-image-check.mjs - tools/flash-image.mjs against the boot it is for
// =============================================================================
//
// The image's program must be where rtl/spiboot.sv reads it - its OFFSET,
// which crt/include/fructus/chooser.h's layout also says - and icemulti's
// header must send power-on and slot 0 to the bitstream that follows it and
// slots 1 - 3 to 8 KB into sections 4, 5 and 1, after their descriptors, the same
// with --slot 2 as without.  A made-up bitstream and program are enough: what is checked is
// where their bytes land.  tests/boot-check.mjs boots the system from such
// a flash.
//
// Needs icemulti; skips without it.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

try { execFileSync('sh', ['-c', 'command -v icemulti'], { stdio: 'ignore' }); }
catch { console.log('skip  tests/flash-image-check.mjs: icemulti not installed'); process.exit(0); }

const fail = (msg) => { console.log(`FAIL  tools/flash-image.mjs: ${msg}`); process.exit(1); };
const offset = parseInt(/OFFSET\s*=\s*24'h([0-9a-f]+)/i.exec(readFileSync('rtl/spiboot.sv', 'utf8'))[1], 16);
if (!readFileSync('crt/include/fructus/chooser.h', 'utf8').includes(`0x${(offset & 0xff0000).toString(16).padStart(6, '0')}  the chooser\n`))
  fail(`rtl/spiboot.sv reads at 0x${offset.toString(16)}, which chooser.h's layout does not say`);

// A bitstream as icepack starts one - its preamble - and the rest anything.
mkdirSync('build', { recursive: true });
const bit = Buffer.alloc(104090, 0x5a);
Buffer.from([0xff, 0x00, 0x00, 0xff, 0x7e, 0xaa, 0x99, 0x7e]).copy(bit);
const prog = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7 + 3) & 0xff));
writeFileSync('build/fi-bit.bin', bit);
writeFileSync('build/fi-prog.bin', prog);
let header;
const SECTIONS = [0, 4, 5, 1];
for (const full of [false, true]) {
  execFileSync('node', ['tools/flash-image.mjs', 'build/fi-bit.bin', 'build/fi-prog.bin', '-o', 'build/fi-flash.bin',
                        ...(full ? ['--full'] : [])], { stdio: 'ignore' });
  const f = readFileSync('build/fi-flash.bin');
  if (f.length !== (full ? 0x400000 : offset + 0x10000)) fail(`${f.length} bytes${full ? ' with --full' : ''}`);
  if (!f.subarray(offset, offset + prog.length).equals(prog)) fail(`the program is not at 0x${offset.toString(16)}`);
  if (f.subarray(offset + prog.length, offset + 0x10000).some((b) => b !== 0)) fail('the program is not padded with zeros');
  header = Buffer.from(f.subarray(0, 0xa0));
  // icemulti's five headers, power-on and slots 0 - 3, each 32 bytes: the
  // address is the 24 bits after the 0x44 0x03 of the jump's command.
  const at = [...Array(5).keys()].map((k) => f.readUIntBE(32 * k + 9, 3));
  if (at[1] !== at[0] || [1, 2, 3].some((n) => at[n + 1] !== SECTIONS[n] * 0x20000 + 0x2000)) fail(`the slots point at ${at.map((a) => a.toString(16))}`);
  if (!f.subarray(at[0], at[0] + bit.length).equals(bit)) fail(`the bitstream is not at 0x${at[0].toString(16)}`);
  if (f.subarray(at[0] + bit.length, offset).some((b) => b !== 0xff)) fail('the gap to the program is not erased flash');
}
// --slot 2: a second bitstream, and slots 1 and 3 erased.
const bit2 = Buffer.from(bit).fill(0xa5, 8);
writeFileSync('build/fi-bit2.bin', bit2);
execFileSync('node', ['tools/flash-image.mjs', 'build/fi-bit.bin', 'build/fi-prog.bin', '-o', 'build/fi-flash.bin',
                      '--slot', '2', 'test:7:build/fi-bit2.bin'], { stdio: 'ignore' });
{
  const f = readFileSync('build/fi-flash.bin');
  const at = [...Array(5).keys()].map((k) => f.readUIntBE(32 * k + 9, 3));
  const holds = (a, b) => f.subarray(a, a + b.length).equals(b);
  if (!f.subarray(0, 0xa0).equals(header)) fail('with --slot 2, the header is not what it is without');
  if (!holds(at[0], bit)) fail(`with --slot 2, bitstream 0 is not at 0x${at[0].toString(16)}`);
  for (const n of [1, 3]) if (f.subarray(SECTIONS[n] * 0x20000, (SECTIONS[n] + 1) * 0x20000).some((b) => b !== 0xff)) fail(`with --slot 2, slot ${n} is not erased`);
  if (!holds(at[3], bit2) || at[3] !== 0xa2000) fail(`with --slot 2, slot 2 at 0x${at[3].toString(16)} is not the second bitstream`);
  if (f.toString('latin1', 0xa0000, 0xa0008) !== 'FRUCTUS\x1a' || f[0xa0011] !== 3 || f.toString('latin1', 0xa0014, 0xa001e) !== 'test'.padEnd(10, '\0')
      || f.readUInt16LE(0xa001e) !== 7) fail('with --slot 2, its descriptor does not say test 7');
  if (!f.subarray(offset, offset + prog.length).equals(prog)) fail('with --slot 2, the program moved');
}
console.log(`ok    tools/flash-image.mjs: the bitstream behind icemulti's header at 0x${0xa0.toString(16)}, `
          + `the program at 0x${offset.toString(16)}, spiboot's offset, padded to 64 KB; --slot 2's bitstream in slot 2`);
