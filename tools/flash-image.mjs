#!/usr/bin/env node
// =============================================================================
// flash-image.mjs - a bitstream and a program, as an image of the board's flash
// =============================================================================
//
//   node tools/flash-image.mjs BUILD prog.bin -o flash.bin [--entry entry.json ...]
//                              [--updater entry.json] [--slot N BUILD ...] [--full]
//
// BUILD is one of tools/builds.mjs's, whose bitstream tools/bitstream.mjs
// has put in build/bitstreams/BUILD.bin, or the path of a bitstream, or
// `none' to leave the bitstreams' sections erased: for tools/fcc-run.mjs --flash,
// which needs no bitstream.  prog.bin is the flat image tools/fcc writes
// beside its ELF, C or C++.
//
// THE IMAGE IS crt/include/fructus/chooser.h's layout:
//
//     0x000000  icemulti's header and BUILD's bitstream, 0, which the FPGA
//               loads at power-up.  The header has the addresses of all four,
//               there or not, so that adding one later leaves it alone
//     0x020000  with --slot 3, the updater's bitstream; with --slot 1 and 2
//               those are at 0x080000 and 0x0a0000.  SB_WARMBOOT loads them,
//               each 8 KB into its section after a descriptor with its name
//               and version
//     0x042000  the program's 64 KB, which rtl/spiboot.sv reads into memory at
//               power-up and whenever the soft boot button is held: in section
//               2, of the flash's 32 of 128 KB, after its descriptor's 8 KB
//     0x060000  with --updater, the updater's section
//     0x0c0000  with --entry, a section for each in the order given, from 6
//               on: its descriptor, tools/chooser-entry.mjs's, its JSON's
//               "program", 64 KB, and its "data".  Or a package of data.
//
// with 0xff, erased flash, between them, and each program padded to its 64
// KB with zeros, as the simulator's memory starts.  With entries section 2
// has a descriptor of its own, a package of data's, to say it is taken.  The image
// ends after the last section used, so that a programmer writes 328 KB and
// not 4 MB when there are no
// entries: iceprog, through Model A's FT2232H.  --full pads it to the
// flash's 4 MB, for a programmer that wants the whole chip, as flashrom
// does through Model B's SOIC clip.
//
// With entries, prog.bin is the chooser, and the BUILD a-chooser or
// b-chooser.  An entry that names a bitstream wants a --slot with one of
// that name, and its version or a later one: without it the chooser won't
// start it, which is said.  A slot's build is one of tools/builds.mjs's
// `warmboot' ones, which take their page from the chooser's record, and have
// their name and version there, `provides'; bitstream 0's is not.  Or it is
// NAME:VERSION:PATH, any bitstream.  With BUILD `none' the slots have
// descriptors alone, for the names the entries want: the simulator's warm
// boot needs no more.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILDS } from './builds.mjs';
import { makeEntry, plainEntry, ENTRY, PACKAGE_TAG } from './chooser-entry.mjs';

// fructus/chooser.h's.
const FLASH = 0x400000, SECTION = 0x20000, IMAGE = 0x10000;
const HOME = 2, UPDATER = 3, FIRST = 6, MEMORY = HOME * SECTION + ENTRY.SIZE;
const STORAGE = SECTION - ENTRY.SIZE - IMAGE, DATA = SECTION - ENTRY.SIZE;
const sectionOf = (n) => [0, 4, 5, 1][n];      // CHOOSER_BITSTREAM_SECTION
const PREAMBLE = Buffer.from([0xff, 0x00, 0x00, 0xff, 0x7e, 0xaa, 0x99, 0x7e]);   // icepack's files' first

const args = process.argv.slice(2);
const full = args.includes('--full');
const o = args.indexOf('-o');
const out = o >= 0 ? args[o + 1] : null;
let next = FIRST;
const entries = args.flatMap((a, i) => (a === '--entry' ? [{ json: args[i + 1], section: next++ }]
                                      : a === '--updater' ? [{ json: args[i + 1], section: UPDATER }] : []));
const slotArgs = args.flatMap((a, i) => (a === '--slot' ? [[args[i + 1], args[i + 2]]] : []));
const taken = new Set([o + 1, ...args.flatMap((a, i) => (a === '--entry' || a === '--updater' ? [i + 1] : a === '--slot' ? [i + 1, i + 2] : []))]);
const [build, prog] = args.filter((a, i) => !a.startsWith('-') && !taken.has(i));
const fail = (msg) => { console.error(`flash-image.mjs: ${msg}`); process.exit(1); };
if (!build || !prog || !out) {
  console.error('usage: node tools/flash-image.mjs BUILD prog.bin -o flash.bin [--entry entry.json ...] '
              + '[--updater entry.json] [--slot N BUILD ...] [--full]');
  console.error(`  BUILD: ${Object.keys(BUILDS).join(', ')}, a bitstream's path, or none; in a slot, a path is NAME:VERSION:PATH`);
  process.exit(2);
}

const none = build === 'none';
// A build's bitstream, or a path's; `warm' says which kind a slot wants.
const bitstreamOf = (name, warm) => {
  const b = BUILDS[name];
  const file = b ? `build/bitstreams/${name}.bin` : name;
  if (b && !b.ready) fail(`${name} is not ready yet: tools/bitstream.mjs --list`);
  if (b && !!b.fpga.warmboot !== warm)
    fail(warm ? `${name} is not a warmboot build: started from the chooser it would load the chooser's page`
              : `${name} is a warmboot build: as bitstream 0 it finds no record and reconfigures itself for ever`);
  if (!existsSync(file)) fail(b ? `no ${file}: \`just bitstream ${name}\` makes it` : `no bitstream ${file}`);
  return file;
};
const bitstream = none ? null : bitstreamOf(build, false);
// Each slot's { name, version, file }, or null.
const slots = [null, null, null, null];
for (const [n, name] of slotArgs) {
  if (!['1', '2', '3'].includes(n) || !name) fail(`--slot ${n} ${name ?? ''}: N is 1, 2 or 3, then a build`);
  if (none) fail('--slot with BUILD none: there is no bitstream 0 for icemulti\'s header');
  const own = /^([^:]+):(\d+):(.+)$/.exec(name);
  if (!own && !BUILDS[name]) fail(`--slot ${n} ${name}: not a build, and not NAME:VERSION:PATH`);
  const [kind, version] = own ? [own[1], +own[2]] : BUILDS[name].provides;
  if (kind === 'updater' && n !== '3') fail(`--slot ${n} ${name}: the updater is bitstream 3`);
  slots[+n] = { name: kind, version, file: bitstreamOf(own ? own[3] : name, true) };
}
if (next > FLASH / SECTION) fail(`${next - FIRST} entries, more than the ${FLASH / SECTION - FIRST} sections`);
if (entries.filter((e) => e.section === UPDATER).length > 1) fail('more than one --updater');

const program = (file) => {
  if (!existsSync(file)) fail(`no program ${file}`);
  const code = readFileSync(file);
  if (code.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])))
    fail(`${file} is an ELF: give the flat image tools/fcc writes beside it, ${file}.bin`);
  if (code.length > IMAGE) fail(`${file} is ${code.length} bytes, more than the memory's ${IMAGE}`);
  return code;
};
const code = program(prog);
const made = entries.map(({ json, section }) => {
  try {
    const m = makeEntry(json);
    if (!m.program && !m.data) fail(`${json} names no "program" and no "data"`);
    if (m.data && !existsSync(m.data)) fail(`${json}: no data ${m.data}`);
    const data = m.data ? readFileSync(m.data) : Buffer.alloc(0), room = m.program ? STORAGE : DATA;
    if (data.length > room) fail(`${m.data} is ${data.length} bytes, more than ${room}`);
    return { json, section, ...m, code: m.program ? program(m.program) : null, data };
  } catch (err) { return fail(`${json}: ${err.message}`); }
});
const wanted = made.filter((m) => m.bitstream).map((m) => ({ json: m.json, ...m.bitstream }));
const will = (w) => slots.some((s) => s && s.name === w.name && s.version >= w.version);
if (none) for (const w of wanted.sort((a, b) => b.version - a.version)) {
  if (will(w)) continue;
  const n = w.name === 'updater' ? 3 : [1, 2, 3].find((k) => !slots[k] && (k < 3 || !wanted.some((x) => x.name === 'updater')));
  if (!n) fail(`${w.json} needs bitstream ${w.name} ${w.version}, and the slots are full`);
  slots[n] = { name: w.name, version: w.version, file: null };
}
for (const w of wanted) if (!will(w))
  console.error(`flash-image.mjs: warning: ${w.json} needs bitstream ${w.name} ${w.version}, and no --slot has it: `
              + 'the chooser will not start it');

// Bitstream 0 behind icemulti's header, whose five 32-byte records are the
// power-on image's and then 0 - 3's, each with the image's address in bytes
// 9 - 11, high first: 1 - 3's are made their sections', there or not.
let multi = Buffer.alloc(0);
if (!none) {
  const dir = mkdtempSync(join(tmpdir(), 'flash-image-'));
  try {
    execFileSync('icemulti', ['-p0', '-a17', '-o', join(dir, 'multi.bin'), bitstream]);
    multi = readFileSync(join(dir, 'multi.bin'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const n of [1, 2, 3]) multi.writeUIntBE(sectionOf(n) * SECTION + ENTRY.SIZE, 32 * (n + 1) + 9, 3);
  if (multi.length > SECTION) fail(`${bitstream} and its header are ${multi.length} bytes, more than ${SECTION}`);
}
const others = [1, 2, 3].flatMap((n) => {
  const s = slots[n];
  if (!s) return [];
  let descriptor;
  try { descriptor = plainEntry(ENTRY.BITSTREAM, ['Bitstream', s.name.slice(0, ENTRY.FIELD)], s); }
  catch (err) { fail(`--slot ${n}: ${err.message}`); }
  const code = s.file ? readFileSync(s.file) : Buffer.alloc(0);
  if (code.length > DATA) fail(`${s.file} is ${code.length} bytes, more than ${DATA}`);
  if (s.file && !code.subarray(0, 8).equals(PREAMBLE)) fail(`${s.file} does not start as icepack's bitstreams do`);
  return [{ n, code, descriptor }];
});

const last = Math.max(0, ...made.map((m) => m.section), ...others.map(({ n }) => sectionOf(n)));
const end = last > HOME || made.length ? (Math.max(last, HOME) + 1) * SECTION : MEMORY + IMAGE;
const flash = Buffer.alloc(full ? FLASH : end, 0xff);
multi.copy(flash, 0);
flash.fill(0, MEMORY, MEMORY + IMAGE);
code.copy(flash, MEMORY);
for (const { n, code: bits, descriptor } of others) {
  descriptor.copy(flash, sectionOf(n) * SECTION);
  bits.copy(flash, sectionOf(n) * SECTION + ENTRY.SIZE);
}
// The chooser's section, taken.
if (made.length) plainEntry(ENTRY.DATA, ['Chooser']).copy(flash, HOME * SECTION);
// Two of one id: a program would find the first and never the second.
for (const [k, m] of made.entries()) {
  const id = (x) => x.entry.subarray(ENTRY.at.id, ENTRY.at.id + 8);
  const twin = made.slice(0, k).find((x) => x.code && m.code && x.code.includes(PACKAGE_TAG) && id(x).equals(id(m)));
  if (twin) console.error(`flash-image.mjs: warning: ${m.json} has ${twin.json}'s id, ${id(m).toString('hex')}: `
                        + `it will find section ${twin.section} as its own`);
}
for (const m of made) {
  const base = m.section * SECTION, image = base + ENTRY.SIZE;
  m.entry.copy(flash, base);
  if (m.code) {
    flash.fill(0, image, image + IMAGE);
    m.code.copy(flash, image);
    m.data.copy(flash, image + IMAGE);
  } else m.data.copy(flash, image);
}
writeFileSync(out, flash);
console.log(`${out}: ${none ? 'no bitstream' : `${bitstream} at 0`}`
          + slots.map((s, k) => (s ? `, ${s.name} ${s.version}${s.file ? ` (${s.file})` : ', its descriptor alone,'} in slot ${k}` : '')).join('')
          + `, ${prog} (${code.length} bytes) at 0x${MEMORY.toString(16)}, `
          + (made.length ? `${made.length} entr${made.length === 1 ? 'y' : 'ies'}, ` : '')
          + `${flash.length} bytes`);
for (const m of made)
  console.log(`  section ${m.section}: ${m.json}`
            + `${m.code ? `, ${m.program} (${m.code.length} bytes)` : ''}${m.data.length ? `, ${m.data.length} bytes of data` : ''}`
            + `, id ${m.entry.toString('hex', ENTRY.at.id, ENTRY.at.id + 8)}`
            + `${m.bitstream ? `, bitstream ${m.bitstream.name} ${m.bitstream.version}` : ''}${m.qr ? `, QR ${m.qr.version}-${m.qr.level}` : ''}`);
