#!/usr/bin/env node
// =============================================================================
// flash-image.mjs - a bitstream and a program, as an image of the board's flash
// =============================================================================
//
//   node tools/flash-image.mjs BUILD prog.bin -o flash.bin [--full]
//
// BUILD is one of tools/builds.mjs's, whose bitstream tools/bitstream.mjs
// has put in build/bitstreams/BUILD.bin, or the path of a bitstream.
// prog.bin is the flat image tools/fcc writes beside its ELF, C or C++.
//
// THE IMAGE IS THE POWER-ON ONE of crt/include/fructus/chooser.h's layout:
//
//     0x000000  icemulti's header, every slot the one bitstream, which follows it
//     0x100000  the program's 64 KB, which rtl/spiboot.sv reads into memory at
//               power-up and whenever the soft boot button is held
//
// with 0xff, erased flash, between them, and the program padded to its 64 KB
// with zeros, as the simulator's memory starts.  It ends there, so that a
// programmer writes 1.06 MB and not 4: iceprog, through Model A's FT2232H.
// --full pads it to the flash's 4 MB, for a programmer that wants the whole
// chip, as flashrom does through Model B's SOIC clip.
//
// The chooser's entries, 0x110000 on, are not written yet: with one program
// there is nothing to choose, and with no chooser nothing to choose with.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILDS } from './builds.mjs';

const FLASH = 0x400000, MEMORY = 0x100000, IMAGE = 0x10000;

const args = process.argv.slice(2);
const full = args.includes('--full');
const o = args.indexOf('-o');
const out = o >= 0 ? args[o + 1] : null;
const [build, prog] = args.filter((a, i) => !a.startsWith('-') && i !== o + 1);
const fail = (msg) => { console.error(`flash-image.mjs: ${msg}`); process.exit(1); };
if (!build || !prog || !out) {
  console.error('usage: node tools/flash-image.mjs BUILD prog.bin -o flash.bin [--full]');
  console.error(`  BUILD: ${Object.keys(BUILDS).join(', ')}, or a bitstream's path`);
  process.exit(2);
}

const bitstream = BUILDS[build] ? `build/bitstreams/${build}.bin` : build;
if (BUILDS[build] && !BUILDS[build].ready) fail(`${build} is not ready yet: tools/bitstream.mjs --list`);
if (!existsSync(bitstream))
  fail(BUILDS[build] ? `no ${bitstream}: \`just bitstream ${build}\` makes it` : `no bitstream ${bitstream}`);

const code = readFileSync(prog);
if (code.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])))
  fail(`${prog} is an ELF: give the flat image tools/fcc writes beside it, ${prog}.bin`);
if (code.length > IMAGE) fail(`${prog} is ${code.length} bytes, more than the memory's ${IMAGE}`);

// icemulti's header, with the one image in every slot, from a scratch
// directory of its own.
const dir = mkdtempSync(join(tmpdir(), 'flash-image-'));
let multi;
try {
  execFileSync('icemulti', ['-p0', '-a17', '-o', join(dir, 'multi.bin'), bitstream]);
  multi = readFileSync(join(dir, 'multi.bin'));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
if (multi.length > MEMORY) fail(`the bitstream and its header are ${multi.length} bytes, past ${MEMORY.toString(16)}`);

const flash = Buffer.alloc(full ? FLASH : MEMORY + IMAGE, 0xff);
multi.copy(flash, 0);
flash.fill(0, MEMORY, MEMORY + IMAGE);
code.copy(flash, MEMORY);
writeFileSync(out, flash);
console.log(`${out}: ${bitstream} at 0, ${prog} (${code.length} bytes) at 0x${MEMORY.toString(16)}, `
          + `${flash.length} bytes`);
