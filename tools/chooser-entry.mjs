#!/usr/bin/env node
// =============================================================================
// chooser-entry.mjs - an entry of the chooser's, from JSON and two pictures
// =============================================================================
//
//   node tools/chooser-entry.mjs entry.json -o entry.bin
//   import { makeEntry } from './chooser-entry.mjs';
//
// The 8 KB struct chooser_entry of crt/include/fructus/chooser.h, which the
// chooser reads from the flash; tools/flash-image.mjs --entry puts one in its
// slot, with the program it starts.  entry.json:
//
//   {
//     "name":        ["Teletext", "viewer"],     two lines of up to 9
//     "version":     "1.2",                      up to 9
//     "author":      ["Erik", "Corry"],          up to three lines of 9
//     "description": ["Up to ten lines", ...],   of up to 40, or one string,
//                                                wrapped at 40
//     "url":         "https://...",              up to 53 bytes, for its QR code and shown under it
//     "icon":        "icon.ppm",                 52 x 39
//     "looks":       "looks.ppm",                24 x 21 looks side by side
//     "timeline":    [[look, x, y, frames], ...],
//     "bitstream":   0,                          0 - 3; 0 is the chooser's
//     "program":     "../build/teletext.bin"     for tools/flash-image.mjs
//   }
//
// Everything but the name may be left out: no icon is black, no looks or
// timeline is no sprite, no url is no QR code.  Paths are from the JSON's
// directory.  The timeline loops; its steps are as struct chooser_step
// has them, and it is ended with CHOOSER_RESTART here.  A step whose frames
// is 0 holds for ever, so a still sprite is [[0, x, y, 0]].
//
// PICTURES ARE PPM, P6 or P3, as any paint program writes them and nothing
// needs a library to read.  Each pixel becomes the nearest of the 216
// direct colours, as DISPLAY_RGB888 in fructus/display.h rounds.  In a look,
// magenta, 255 0 255, is transparent and white is pixel value 3, the colour
// every sprite shares; the look's other colours, at most two, are values 1
// and 2 in the order they first appear, top row first.  A look of only
// white and transparent pixels keeps colour 1 and 2 black.
// =============================================================================

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { qr } from './qr.mjs';

// The layout, crt/include/fructus/chooser.h's: checked against it by
// tests/chooser-entry-check.mjs.
export const ENTRY = {
  SIZE: 0x2000, MAGIC: 'FRCH', VERSION: 1,
  ICON_W: 52, ICON_H: 39, LOOKS: 16, STEPS: 128, FIELD: 9, LINE: 40, LINES: 10, QR_MAX: 32, URL: 64,
  RESTART: 255,
  at: { magic: 0, version: 4, bitstream: 5, qr_size: 6, name: 16, version_text: 34, author: 43,
        qr: 128, description: 256, url: 656, timeline: 1024, looks: 2048, icon: 4096 },
};

// A PPM's width, height and r, g, b bytes; any maxval, scaled to 255.
export function readPpm(file) {
  const b = readFileSync(file);
  let i = 0;
  const token = () => {
    for (;;) {
      while (i < b.length && /\s/.test(String.fromCharCode(b[i]))) i++;
      if (b[i] === 0x23) { while (i < b.length && b[i] !== 0x0a) i++; continue; }
      break;
    }
    const s = i;
    while (i < b.length && !/\s/.test(String.fromCharCode(b[i]))) i++;
    return b.toString('latin1', s, i);
  };
  const magic = token();
  if (magic !== 'P6' && magic !== 'P3') throw new Error(`${file}: not a PPM (P6 or P3)`);
  const w = +token(), h = +token(), max = +token();
  if (!(w > 0 && h > 0 && max > 0 && max < 65536)) throw new Error(`${file}: a bad PPM header`);
  const rgb = new Uint8Array(w * h * 3);
  if (magic === 'P6') {
    i++;                                // the one whitespace byte after maxval
    const wide = max > 255;
    for (let k = 0; k < rgb.length; k++) {
      const v = wide ? b[i + 2 * k] << 8 | b[i + 2 * k + 1] : b[i + k];
      if (v === undefined || Number.isNaN(v)) throw new Error(`${file}: short of pixels`);
      rgb[k] = Math.round(v * 255 / max);
    }
  } else {
    for (let k = 0; k < rgb.length; k++) {
      const t = token();
      if (t === '') throw new Error(`${file}: short of pixels`);
      rgb[k] = Math.round(+t * 255 / max);
    }
  }
  return { w, h, rgb };
}

// The nearest direct colour, as DISPLAY_RGB888: a level is (v + 25) / 51.
export function direct(r, g, b) {
  const [lr, lg, lb] = [r, g, b].map((v) => Math.floor((v + 25) / 51));
  return 72 * (lr >> 1) + 24 * (lg >> 1) + 8 * (lb >> 1) + 4 * (lr & 1) + 2 * (lg & 1) + (lb & 1);
}

const WHITE = direct(255, 255, 255);
const isKey = (r, g, b) => r === 255 && g === 0 && b === 255;

function text(buf, at, s, n, what) {
  const bytes = Buffer.from(s ?? '', 'latin1');
  if (bytes.length > n) throw new Error(`${what}: "${s}" is longer than ${n}`);
  if ([...bytes].some((c) => c < 0x20 || c > 0x7e)) throw new Error(`${what}: "${s}" is not printable ASCII`);
  buf.fill(0x20, at, at + n);
  bytes.copy(buf, at);
}

// Words of up to `width', wrapped.
export function wrap(s, width) {
  const lines = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else { lines.push(line); line = word; }
    }
    lines.push(line);
  }
  return lines;
}

export function makeEntry(jsonFile) {
  const dir = dirname(resolve(jsonFile));
  const j = JSON.parse(readFileSync(jsonFile, 'utf8'));
  const E = ENTRY, at = E.at, e = Buffer.alloc(E.SIZE, 0);
  const where = (f) => resolve(dir, f);
  const lines = (v, n, what) => {
    const a = v === undefined ? [] : Array.isArray(v) ? v : [v];
    if (a.length > n) throw new Error(`${jsonFile}: ${what} has ${a.length} lines, more than ${n}`);
    return a;
  };

  e.write(E.MAGIC, at.magic, 'latin1');
  e[at.version] = E.VERSION;
  const bitstream = j.bitstream ?? 0;
  if (![0, 1, 2, 3].includes(bitstream)) throw new Error(`${jsonFile}: bitstream ${bitstream} is not 0 - 3`);
  e[at.bitstream] = bitstream;

  const name = lines(j.name, 2, 'name');
  if (!name.length || !name[0]) throw new Error(`${jsonFile}: an entry needs a name`);
  name.concat(['', '']).slice(0, 2).forEach((s, k) => text(e, at.name + k * E.FIELD, s, E.FIELD, `${jsonFile}: name`));
  text(e, at.version_text, j.version ?? '', E.FIELD, `${jsonFile}: version`);
  lines(j.author, 3, 'author').concat(['', '', '']).slice(0, 3)
    .forEach((s, k) => text(e, at.author + k * E.FIELD, s, E.FIELD, `${jsonFile}: author`));

  const desc = typeof j.description === 'string' ? wrap(j.description, E.LINE) : lines(j.description, E.LINES, 'description');
  if (desc.length > E.LINES) throw new Error(`${jsonFile}: the description wraps to ${desc.length} lines, more than ${E.LINES}`);
  desc.concat(new Array(E.LINES).fill('')).slice(0, E.LINES)
    .forEach((s, k) => text(e, at.description + k * E.LINE, s, E.LINE, `${jsonFile}: description`));

  // The QR code's modules, row r at qr[r][0 .. 3], bit 0 of the first byte
  // the leftmost.
  let code = null;
  if (j.url) {
    text(e, at.url, j.url, E.URL, `${jsonFile}: url`);
    code = qr(j.url);
    e[at.qr_size] = code.size;
    for (let y = 0; y < code.size; y++)
      for (let x = 0; x < code.size; x++)
        if (code.dark[y][x]) e[at.qr + y * (E.QR_MAX / 8) + (x >> 3)] |= 1 << (x & 7);
  }

  if (j.icon) {
    const p = readPpm(where(j.icon));
    if (p.w !== E.ICON_W || p.h !== E.ICON_H) throw new Error(`${j.icon}: ${p.w} x ${p.h}, not ${E.ICON_W} x ${E.ICON_H}`);
    for (let k = 0; k < p.w * p.h; k++) e[at.icon + k] = direct(p.rgb[3 * k], p.rgb[3 * k + 1], p.rgb[3 * k + 2]);
  } else e.fill(0, at.icon, at.icon + E.ICON_W * E.ICON_H);

  let nLooks = 0;
  if (j.looks) {
    const p = readPpm(where(j.looks));
    if (p.h !== 21 || p.w % 24) throw new Error(`${j.looks}: ${p.w} x ${p.h}; looks are 24 x 21, side by side`);
    nLooks = p.w / 24;
    if (nLooks > E.LOOKS) throw new Error(`${j.looks}: ${nLooks} looks, more than ${E.LOOKS}`);
    for (let l = 0; l < nLooks; l++) {
      const colours = [];
      const base = at.looks + 128 * l;
      for (let y = 0; y < 21; y++)
        for (let x = 0; x < 24; x++) {
          const k = 3 * (y * p.w + 24 * l + x), [r, g, b] = [p.rgb[k], p.rgb[k + 1], p.rgb[k + 2]];
          if (isKey(r, g, b)) continue;
          const c = direct(r, g, b);
          let v;
          if (c === WHITE) v = 3;
          else {
            if (!colours.includes(c)) colours.push(c);
            if (colours.length > 2)
              throw new Error(`${j.looks}: look ${l} has more than two colours besides white and magenta`);
            v = colours.indexOf(c) + 1;
          }
          const word = 3 * y + (x >> 3), bit = 2 * (x & 7);
          e.writeUInt16LE(e.readUInt16LE(base + 2 * word) | v << bit, base + 2 * word);
        }
      e[base + 126] = colours[0] ?? 0;
      e[base + 127] = colours[1] ?? 0;
    }
  }

  const steps = j.timeline ?? [];
  if (steps.length && !nLooks) throw new Error(`${jsonFile}: a timeline with no looks`);
  if (steps.length + 1 > E.STEPS) throw new Error(`${jsonFile}: ${steps.length} steps and the restart, more than ${E.STEPS}`);
  steps.forEach(([look, x, y, frames], k) => {
    if (!(look >= 0 && look < nLooks)) throw new Error(`${jsonFile}: step ${k}'s look ${look} is not one of the ${nLooks}`);
    if (!(x >= -128 && x < 128 && y >= -128 && y < 128)) throw new Error(`${jsonFile}: step ${k} is off by more than a signed byte`);
    if (!(frames >= 0 && frames < 256)) throw new Error(`${jsonFile}: step ${k}'s frames ${frames} is not 0 - 255`);
    e.writeUInt8(look, at.timeline + 4 * k);
    e.writeInt8(x, at.timeline + 4 * k + 1);
    e.writeInt8(y, at.timeline + 4 * k + 2);
    e.writeUInt8(frames, at.timeline + 4 * k + 3);
  });
  e[at.timeline + 4 * steps.length] = E.RESTART;

  return { entry: e, program: j.program ? where(j.program) : null, bitstream, qr: code };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), o = args.indexOf('-o');
  const json = args.find((a, i) => !a.startsWith('-') && i !== o + 1);
  if (!json || o < 0) {
    console.error('usage: node tools/chooser-entry.mjs entry.json -o entry.bin');
    process.exit(2);
  }
  try {
    const { entry, qr: code } = makeEntry(json);
    writeFileSync(args[o + 1], entry);
    console.log(`${args[o + 1]}: ${entry.length} bytes${code ? `, QR version ${code.version}-${code.level}` : ''}`);
  } catch (err) {
    console.error(`chooser-entry.mjs: ${err.message}`);
    process.exit(1);
  }
}
