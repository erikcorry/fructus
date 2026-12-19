#!/usr/bin/env node
// =============================================================================
// flash-image.mjs - a bitstream and a program, as an image of the board's flash
// =============================================================================
//
//   node tools/flash-image.mjs BUILD prog.bin -o flash.bin [--entry entry.json ...] [--full]
//
// BUILD is one of tools/builds.mjs's, whose bitstream tools/bitstream.mjs
// has put in build/bitstreams/BUILD.bin, or the path of a bitstream, or
// `none' to leave the bitstreams' 1 MB erased: for tools/fcc-run.mjs --flash,
// which needs no bitstream.  prog.bin is the flat image tools/fcc writes
// beside its ELF, C or C++.
//
// THE IMAGE IS crt/include/fructus/chooser.h's layout:
//
//     0x000000  icemulti's header, every slot the one bitstream, which follows it
//     0x100000  the program's 64 KB, which rtl/spiboot.sv reads into memory at
//               power-up and whenever the soft boot button is held
//     0x110000  with --entry, the chooser's entries, 8 KB each, in the order
//               given: tools/chooser-entry.mjs makes each from its JSON
//     0x200000  and the programs they start, 64 KB each, the JSON's "program"
//
// with 0xff, erased flash, between them, and each program padded to its 64
// KB with zeros, as the simulator's memory starts.  It ends after the last
// program, so that a programmer writes 1.06 MB and not 4 when there are no
// entries: iceprog, through Model A's FT2232H.  --full pads it to the
// flash's 4 MB, for a programmer that wants the whole chip, as flashrom
// does through Model B's SOIC clip.
//
// With entries, prog.bin is the chooser, and the BUILD a-chooser.  An entry
// for another bitstream is written, but only bitstream 0's start yet.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILDS } from './builds.mjs';
import { makeEntry, ENTRY } from './chooser-entry.mjs';

const FLASH = 0x400000, MEMORY = 0x100000, IMAGE = 0x10000;
const ENTRIES = 0x110000, SLOTS = 32, PROGRAMS = 0x200000;   // fructus/chooser.h's

const args = process.argv.slice(2);
const full = args.includes('--full');
const o = args.indexOf('-o');
const out = o >= 0 ? args[o + 1] : null;
const entries = args.flatMap((a, i) => (a === '--entry' ? [args[i + 1]] : []));
const taken = new Set([o + 1, ...args.flatMap((a, i) => (a === '--entry' ? [i + 1] : []))]);
const [build, prog] = args.filter((a, i) => !a.startsWith('-') && !taken.has(i));
const fail = (msg) => { console.error(`flash-image.mjs: ${msg}`); process.exit(1); };
if (!build || !prog || !out) {
  console.error('usage: node tools/flash-image.mjs BUILD prog.bin -o flash.bin [--entry entry.json ...] [--full]');
  console.error(`  BUILD: ${Object.keys(BUILDS).join(', ')}, a bitstream's path, or none`);
  process.exit(2);
}

const none = build === 'none';
const bitstream = none ? null : BUILDS[build] ? `build/bitstreams/${build}.bin` : build;
if (BUILDS[build] && !BUILDS[build].ready) fail(`${build} is not ready yet: tools/bitstream.mjs --list`);
if (!none && !existsSync(bitstream))
  fail(BUILDS[build] ? `no ${bitstream}: \`just bitstream ${build}\` makes it` : `no bitstream ${bitstream}`);
if (entries.length > SLOTS) fail(`${entries.length} entries, more than the ${SLOTS} slots`);

const program = (file) => {
  if (!existsSync(file)) fail(`no program ${file}`);
  const code = readFileSync(file);
  if (code.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])))
    fail(`${file} is an ELF: give the flat image tools/fcc writes beside it, ${file}.bin`);
  if (code.length > IMAGE) fail(`${file} is ${code.length} bytes, more than the memory's ${IMAGE}`);
  return code;
};
const code = program(prog);
const made = entries.map((json) => {
  try {
    const m = makeEntry(json);
    if (!m.program) fail(`${json} names no "program"`);
    return { json, ...m, code: program(m.program) };
  } catch (err) { return fail(`${json}: ${err.message}`); }
});

// icemulti's header, with the one image in every slot, from a scratch
// directory of its own.
let multi = Buffer.alloc(0);
if (!none) {
  const dir = mkdtempSync(join(tmpdir(), 'flash-image-'));
  try {
    execFileSync('icemulti', ['-p0', '-a17', '-o', join(dir, 'multi.bin'), bitstream]);
    multi = readFileSync(join(dir, 'multi.bin'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (multi.length > MEMORY) fail(`the bitstream and its header are ${multi.length} bytes, past ${MEMORY.toString(16)}`);
}

const end = made.length ? PROGRAMS + made.length * IMAGE : MEMORY + IMAGE;
const flash = Buffer.alloc(full ? FLASH : end, 0xff);
multi.copy(flash, 0);
flash.fill(0, MEMORY, MEMORY + IMAGE);
code.copy(flash, MEMORY);
made.forEach((m, k) => {
  m.entry.copy(flash, ENTRIES + k * ENTRY.SIZE);
  flash.fill(0, PROGRAMS + k * IMAGE, PROGRAMS + (k + 1) * IMAGE);
  m.code.copy(flash, PROGRAMS + k * IMAGE);
});
writeFileSync(out, flash);
console.log(`${out}: ${none ? 'no bitstream' : `${bitstream} at 0`}, ${prog} (${code.length} bytes) at 0x${MEMORY.toString(16)}, `
          + (made.length ? `${made.length} entr${made.length === 1 ? 'y' : 'ies'}, ` : '')
          + `${flash.length} bytes`);
for (const [k, m] of made.entries())
  console.log(`  entry ${k}: ${m.json}, ${m.program} (${m.code.length} bytes)`
            + `${m.bitstream ? `, bitstream ${m.bitstream}` : ''}${m.qr ? `, QR ${m.qr.version}-${m.qr.level}` : ''}`);
