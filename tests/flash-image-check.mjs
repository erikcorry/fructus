#!/usr/bin/env node
// =============================================================================
// flash-image-check.mjs - tools/flash-image.mjs against the boot it is for
// =============================================================================
//
// The image's program must be where rtl/spiboot.sv reads it - its OFFSET,
// which crt/include/fructus/chooser.h's layout also says - and icemulti's
// header must send every slot to the bitstream that follows it.  A made-up
// bitstream and program are enough: what is checked is where their bytes
// land.  tests/boot-check.mjs boots the system from such a flash.
//
// Needs icemulti; skips without it.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

try { execFileSync('sh', ['-c', 'command -v icemulti'], { stdio: 'ignore' }); }
catch { console.log('skip  tests/flash-image-check.mjs: icemulti not installed'); process.exit(0); }

const fail = (msg) => { console.log(`FAIL  tools/flash-image.mjs: ${msg}`); process.exit(1); };
const offset = parseInt(/OFFSET\s*=\s*24'h([0-9a-f]+)/i.exec(readFileSync('rtl/spiboot.sv', 'utf8'))[1], 16);
if (!readFileSync('crt/include/fructus/chooser.h', 'utf8').includes(`0x${offset.toString(16).padStart(6, '0')}  the chooser's memory image`))
  fail(`rtl/spiboot.sv reads at 0x${offset.toString(16)}, which chooser.h's layout does not say`);

// A bitstream as icepack starts one - its preamble - and the rest anything.
mkdirSync('build', { recursive: true });
const bit = Buffer.alloc(104090, 0x5a);
Buffer.from([0xff, 0x00, 0x00, 0xff, 0x7e, 0xaa, 0x99, 0x7e]).copy(bit);
const prog = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7 + 3) & 0xff));
writeFileSync('build/fi-bit.bin', bit);
writeFileSync('build/fi-prog.bin', prog);
for (const full of [false, true]) {
  execFileSync('node', ['tools/flash-image.mjs', 'build/fi-bit.bin', 'build/fi-prog.bin', '-o', 'build/fi-flash.bin',
                        ...(full ? ['--full'] : [])], { stdio: 'ignore' });
  const f = readFileSync('build/fi-flash.bin');
  if (f.length !== (full ? 0x400000 : offset + 0x10000)) fail(`${f.length} bytes${full ? ' with --full' : ''}`);
  if (!f.subarray(offset, offset + prog.length).equals(prog)) fail(`the program is not at 0x${offset.toString(16)}`);
  if (f.subarray(offset + prog.length, offset + 0x10000).some((b) => b !== 0)) fail('the program is not padded with zeros');
  // icemulti's five headers, power-on and slots 0 - 3, each 32 bytes: the
  // address is the 24 bits after the 0x44 0x03 of the jump's command.
  const at = [...Array(5).keys()].map((k) => f.readUIntBE(32 * k + 9, 3));
  if (at.some((a) => a !== at[0])) fail(`the slots point at ${at.map((a) => a.toString(16))}, not all one image`);
  if (!f.subarray(at[0], at[0] + bit.length).equals(bit)) fail(`the bitstream is not at 0x${at[0].toString(16)}`);
  if (f.subarray(at[0] + bit.length, offset).some((b) => b !== 0xff)) fail('the gap to the program is not erased flash');
}
console.log(`ok    tools/flash-image.mjs: the bitstream behind icemulti's header at 0x${0xa0.toString(16)}, `
          + `the program at 0x${offset.toString(16)}, spiboot's offset, padded to 64 KB`);
