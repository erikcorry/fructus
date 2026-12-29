#!/usr/bin/env node
// =============================================================================
// package.mjs - the files that Model B's updater installs, for dfu-util
// =============================================================================
//
//   node tools/package.mjs entry.json -o game.pkg         a program, or data
//   node tools/package.mjs --bitstream BUILD -o game.pkg  or NAME:VERSION:PATH
//   node tools/package.mjs --chooser prog.bin -o chooser.pkg
//   node tools/package.mjs --empty -o empty.pkg           wipes a section
//
//   dfu-util -a SECTION -D game.pkg
//
// A PACKAGE is what a section of the flash holds from its start, as
// crt/include/fructus/chooser.h has it: the descriptor's 8 KB, then a
// program's 64 KB, padded with zeros, and its storage if the entry has "data";
// or the data; or the bitstream.  tools/flash-image.mjs lays out a whole flash
// from the same functions, so the two always agree.
//
// THE LAST 16 BYTES ARE A DFU SUFFIX, DFU 1.1's appendix B: a CRC of the file,
// by which dfu-util refuses one that was damaged, and the USB ids it is for, the
// updater's, so that it goes to no other device.  dfu-util doesn't send it.
//
// A BUILD'S BITSTREAM boots from the address rtl/spiboot.sv had when it was
// made.  One from before that moved would install perfectly and start
// nothing, and as bitstream 0 would take Model B's clip: so its commit, in
// build/bitstreams/NAME.txt, must have the address that there is now.  A
// bitstream given by its path is not checked.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILDS } from './builds.mjs';
import { ENTRY, makeEntry, plainEntry } from './chooser-entry.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SECTION = 0x20000, IMAGE = 0x10000;
export const STORAGE = SECTION - ENTRY.SIZE - IMAGE, DATA = SECTION - ENTRY.SIZE;
export const USB_ID = { vendor: 0x1209, product: 0xfc75 };   // updater/updater.c's, from pid.codes
const PREAMBLE = Buffer.from([0xff, 0x00, 0x00, 0xff, 0x7e, 0xaa, 0x99, 0x7e]);   // icepack's files' first

// --- the parts -------------------------------------------------------------------

// A flat image as tools/fcc writes it, to the memory's 64 KB with zeros.
export function readProgram(file) {
  if (!existsSync(file)) throw new Error(`no program ${file}`);
  const code = readFileSync(file);
  if (code.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])))
    throw new Error(`${file} is an ELF: give the flat image tools/fcc writes beside it, ${file}.bin`);
  if (code.length > IMAGE) throw new Error(`${file} is ${code.length} bytes, more than the memory's ${IMAGE}`);
  return code;
}
const padded = (code) => Buffer.concat([code, Buffer.alloc(IMAGE - code.length)]);

export function readBitstream(file) {
  const bits = readFileSync(file);
  if (bits.length > DATA) throw new Error(`${file} is ${bits.length} bytes, more than ${DATA}`);
  if (!bits.subarray(0, 8).equals(PREAMBLE)) throw new Error(`${file} does not start as icepack's bitstreams do`);
  return bits;
}

const bootAddress = (sv) => /OFFSET\s*=\s*24'h([0-9a-f]+)/i.exec(sv)?.[1];

// A build's bitstream, which must be there and boot from where programs are.
export function builtBitstream(name) {
  const file = join(ROOT, `build/bitstreams/${name}.bin`), again = `\`just bitstream ${name}\` makes it`;
  if (!BUILDS[name].ready) throw new Error(`${name} is not ready yet: tools/bitstream.mjs --list`);
  // Installed from the .deb there is no rtl/ to have built one from.
  if (!existsSync(join(ROOT, 'rtl')))
    throw new Error(`${name} is a file of the release, ${name}.bin: download it and give its path, `
                  + `${BUILDS[name].provides ? `${BUILDS[name].provides.join(':')}:${name}.bin` : `${name}.bin`}`);
  if (!existsSync(file)) throw new Error(`no ${file}: ${again}`);
  const now = bootAddress(readFileSync(join(ROOT, 'rtl/spiboot.sv'), 'utf8'));
  let made = null, commit = null;
  try {
    commit = /^commit ([0-9a-f]+)/m.exec(readFileSync(file.replace(/bin$/, 'txt'), 'utf8'))[1];
    made = bootAddress(execFileSync('git', ['-C', ROOT, 'show', `${commit}:rtl/spiboot.sv`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch { /* said below */ }
  if (made !== now)
    throw new Error(`${file} ${made ? `is of commit ${commit}, and boots from 0x${made}, not 0x${now}` : 'does not say which commit it is of'}: ${again} anew`);
  return file;
}

// --- the packages ----------------------------------------------------------------

// An entry's: the bytes, and what makeEntry says of it.
export function entryPackage(json) {
  const m = makeEntry(json);
  if (!m.program && !m.data) throw new Error(`${json} names no "program" and no "data"`);
  if (m.data && !existsSync(m.data)) throw new Error(`${json}: no data ${m.data}`);
  const data = m.data ? readFileSync(m.data) : Buffer.alloc(0), room = m.program ? STORAGE : DATA;
  if (data.length > room) throw new Error(`${m.data} is ${data.length} bytes, more than ${room}`);
  const code = m.program ? readProgram(m.program) : null;
  return { ...m, code, data, bytes: Buffer.concat([m.entry, ...(code ? [padded(code)] : []), data]) };
}
export const bitstreamPackage = (name, version, bits) =>
  Buffer.concat([plainEntry(ENTRY.BITSTREAM, ['Bitstream', name.slice(0, ENTRY.FIELD)], { name, version }), bits]);
export const chooserPackage = (code) => Buffer.concat([plainEntry(ENTRY.DATA, ['Chooser']), padded(code)]);
export const emptyPackage = () => Buffer.alloc(4096, 0xff);

// CRC-32 as DFU wants it: zlib's, without the inversion at the end.
export function dfuCrc(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? c >>> 1 ^ 0xedb88320 : c >>> 1;
  }
  return c >>> 0;
}
export function withSuffix(bytes) {
  const s = Buffer.alloc(16);
  s.writeUInt16LE(0xffff, 0);                  // the device's version: any
  s.writeUInt16LE(USB_ID.product, 2);
  s.writeUInt16LE(USB_ID.vendor, 4);
  s.writeUInt16LE(0x0100, 6);                  // the suffix's own version
  s.write('UFD', 8, 'latin1');
  s[11] = 16;
  const all = Buffer.concat([bytes, s]);
  all.writeUInt32LE(dfuCrc(all.subarray(0, -4)), all.length - 4);
  return all;
}

// --- the command -----------------------------------------------------------------

function main(args) {
  const o = args.indexOf('-o'), out = o >= 0 ? args[o + 1] : null;
  const rest = args.filter((a, i) => o < 0 || (i !== o && i !== o + 1));
  const [what, name] = rest[0]?.startsWith('--') ? rest : ['', ...rest];
  if (!out || !{ '': 1, '--bitstream': 1, '--chooser': 1, '--empty': 1 }[what] || (what === '--empty' ? name : !name) || rest.length > 2) {
    console.error('usage: node tools/package.mjs (entry.json | --bitstream BUILD | --chooser prog.bin | --empty) -o FILE.pkg');
    console.error(`  BUILD: b-chooser, ${Object.keys(BUILDS).filter((b) => BUILDS[b].provides).join(', ')}, or NAME:VERSION:PATH`);
    process.exit(2);
  }
  let bytes, where;                            // and the sections it can go in
  if (what === '--empty') [bytes, where] = [emptyPackage(), 'the section to wipe, 4 - 31'];
  else if (what === '--chooser') [bytes, where] = [chooserPackage(readProgram(name)), '2, with J11\'s pins 1-2 fitted'];
  else if (what === '--bitstream') {
    const own = /^([^:]+):(\d+):(.+)$/.exec(name);
    if (!own && name !== 'b-chooser' && !BUILDS[name]?.provides)
      throw new Error(`${name} is no build that the updater can install: ${name === 'a-chooser' ? 'Model A\'s flash is iceprog\'s to write' : 'nor NAME:VERSION:PATH'}`);
    // Bitstream 0 has no name that programs ask for: it goes by its build's.
    const [kind, version] = own ? [own[1], +own[2]] : BUILDS[name].provides ?? [name, 1];
    bytes = bitstreamPackage(kind, version, readBitstream(own ? own[3] : builtBitstream(name)));
    where = { 'b-chooser': '0, with J11\'s pins 1-2 fitted', updater: '1, with J11\'s pins 1-2 fitted' }[kind] ?? '4 or 5';
  } else {
    const p = entryPackage(name);
    bytes = p.bytes;
    where = p.code && p.bitstream?.name === 'updater' ? '3, with J11\'s pins 1-2 fitted' : '6 - 31';
  }
  writeFileSync(out, withSuffix(bytes));
  console.log(`${out}: ${bytes.length} bytes and the suffix; dfu-util -a N -D ${out}, N being ${where}`);
}
// realpath: the .deb's /usr/bin/fructus-package is a link to this file.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (err) { console.error(`package.mjs: ${err.message}`); process.exit(1); }
}
