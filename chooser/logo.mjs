#!/usr/bin/env node
// =============================================================================
// logo.mjs - the Fructus logo: a 3 x 5 pixel font, slanted, in 8 x 8 glyphs
// =============================================================================
//
//   node chooser/logo.mjs [--header chooser/logo.h] [--png FILE [--scale N] [--grid]]
//
// THE LETTERS ARE A 3 x 5 FONT whose pixels are whole 8 x 8 character cells,
// drawn upright below, and then slanted: each row of cells is half a cell
// to the right of the one below it.  So every edge of a letter becomes a
// diagonal that crosses half a cell in a row of cells, and any one cell holds
// at most two such halves.  Each half is empty, full, a stroke's start (the
// fill to the right of the diagonal) or a stroke's end (the fill to the
// left).  For strokes at least a cell wide, and gaps of at least half a
// cell, the cells that occur are the seven of ideas/diagonal-font.txt:
//
//     "  "  empty          "XX"  full
//     "/X"  start, full    "X/"  full, end
//     " /"  empty, start   "/ "  end, empty
//     "//"  end, start: one stroke ends and the next starts, half a cell apart
//
// The letters are half a cell apart, which is where "//" comes in.
//
// Prints the logo in those two-character names, a row of cells a line, and
// with --png draws it, white on black, each pixel N x N (default 4), with
// --grid the cells' edges in grey.
// =============================================================================

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { png } from '../tools/png.js';

// The letters, upright, five cells high, in half cells: each character is
// half a cell, 4 pixels, `#' full.  Most are three cells wide, strokes a
// cell; r and t are two and a half, their arm and crossbar a cell and a
// half.  Lower case is three high, in the bottom three rows; t reaches one
// row higher.  `cuts' are lines drawn in transparent across a letter,
// upright, in its own pixels - [x0, x1, y0, y1) - which is how s is a 3 x 3
// block and still an s: a slit under its top row open to the right, and one
// under its middle row open to the left.
export const LETTERS = {
  F: { rows: ['######', '##....', '####..', '##....', '##....'] },
  r: { rows: ['.....', '.....', '#####', '##...', '##...'] },
  u: { rows: ['......', '......', '##..##', '##..##', '######'] },
  c: { rows: ['......', '......', '######', '##....', '######'] },
  t: { rows: ['.....', '##...', '#####', '##...', '#####'] },
  s: { rows: ['......', '......', '######', '######', '######'], cuts: [[8, 24, 23, 24], [0, 16, 31, 32]] },
};
const widthOf = (l) => 4 * l.rows[0].length;
export const WORD = 'Fructus';
const ROWS = 5, GAP = 4;                       // the gap between letters, in pixels: half a cell
// Pairs set closer, in pixels: F's lower rows are two cells wide at most, so
// r tucks under its top bar, half a cell from its middle one.
export const KERN = { Fr: -8 };

// THE SLANT, a line at a time: line y of a row of cells, 0 at its top, is
// 4 - ceil(y / 2) pixels right of the row's bottom line, which is half a cell
// right of the next row's bottom line.  So a cell's diagonal climbs a pixel
// every two lines - ideas/diagonal-font.txt's glyphs.
const slant = (row, y) => 4 * (ROWS - 1 - row) + 4 - Math.ceil(y / 2);

// The upright word, a pixel at a time: rows of 8 lines, cells 8 wide.
function upright(word) {
  const letters = [...word].map((ch) => {
    const l = LETTERS[ch];
    if (!l) throw new Error(`logo.mjs: no letter ${ch}`);
    return l;
  });
  const at = [0];
  for (let i = 1; i < letters.length; i++) at.push(at[i - 1] + widthOf(letters[i - 1]) + GAP + (KERN[word[i - 1] + word[i]] ?? 0));
  const width = at.at(-1) + widthOf(letters.at(-1));
  const px = Array.from({ length: 8 * ROWS }, () => new Array(width).fill(false));
  letters.forEach((l, i) => {
    const x0 = at[i];
    for (let y = 0; y < 8 * ROWS; y++)
      for (let x = 0; x < widthOf(l); x++) {
        let on = l.rows[y >> 3][x >> 2] === '#';
        for (const [a, b, c, d] of l.cuts ?? []) if (x >= a && x < b && y >= c && y < d) on = false;
        if (on) px[y][x0 + x] = true;          // kerned letters overlap: never erase
      }
  });
  return px;
}

// The logo slanted, as pixels: 8 * ROWS lines.
export function pixels(word = WORD) {
  const up = upright(word);
  const width = up[0].length + 4 * ROWS;
  return up.map((line, y) => {
    const s = slant(y >> 3, y & 7);
    return Array.from({ length: width }, (_, x) => x - s >= 0 && x - s < line.length && line[x - s]);
  });
}

// THE SAME, ANTIALIASED, for the colour font's two bits a pixel: each
// pixel's cover of the slanted shape, from four samples across it at its
// line's middle, where the true edge is - x = 3.5 - y / 2 in a row, of which
// the one-bit glyphs above are the stairs.  The edges cross a pixel only at
// its middle, so the cover is 0, 1/2 or 1: values 0, 2 and 3.  0 is
// transparent; 1 - 3 are the cell's colour + 0 - 2, three palette entries
// from dark to white.
const SAMPLES = [0.125, 0.375, 0.625, 0.875];
export function shades(word = WORD) {
  const up = upright(word);
  const width = up[0].length + 4 * ROWS;
  return up.map((line, y) => {
    const s = 4 * (ROWS - 1 - (y >> 3)) + 3.5 - (y & 7) / 2;
    return Array.from({ length: width }, (_, x) => {
      const n = SAMPLES.filter((d) => { const u = Math.floor(x + d - s); return u >= 0 && u < line.length && line[u]; }).length;
      return n === 0 ? 0 : n === 4 ? 3 : n >= 2 ? 2 : 1;
    });
  });
}

// The two-bit logo as cells of the colour font: `glyphs' the distinct ones,
// each eight 16-bit words - pixel n of a row is {bit 8 + n, bit n} - with the
// empty one first, and `cells[r][c]' an index into them.
export function colourLogo(word = WORD) {
  const px = shades(word);
  let cols = Math.ceil(px[0].length / 8);
  const glyphs = [Array(8).fill(0)];
  const known = new Map([[glyphs[0].join(','), 0]]);
  const cells = Array.from({ length: ROWS }, (_, r) => Array.from({ length: cols }, (_, c) => {
    const words = Array.from({ length: 8 }, (_, y) => {
      let w = 0;
      for (let x = 0; x < 8; x++) {
        const v = px[8 * r + y][8 * c + x] ?? 0;
        w |= (v & 1) << x | (v >> 1) << (8 + x);
      }
      return w;
    });
    const k = words.join(',');
    if (!known.has(k)) { known.set(k, glyphs.length); glyphs.push(words); }
    return known.get(k);
  }));
  while (cells.every((row) => row.at(-1) === 0)) { for (const row of cells) row.pop(); cols--; }
  return { cells, glyphs, pixels: px };
}

// THE CHOOSER'S TITLE: the antialiased logo in the colour font.  "Model A"
// goes on a line of its own below it, in the chooser's 5-pixel text.
// The logo's colours, DAC levels 0 - 5, for pixel values 1 - 3: palette
// entries 36 - 38.  An antialiased edge is value 2.
export const ORANGE = [[3, 1, 0], [4, 2, 0], [5, 3, 0]];

export function title(word = WORD) {
  const px = shades(word);
  let width = 0;
  for (const line of px) line.forEach((v, x) => { if (v) width = Math.max(width, x + 1); });
  const cols = Math.ceil(width / 8);
  const glyphs = [Array(8).fill(0)];
  const known = new Map([[glyphs[0].join(','), 0]]);
  const cells = Array.from({ length: ROWS }, (_, r) => Array.from({ length: cols }, (_, c) => {
    const words = Array.from({ length: 8 }, (_, y) => {
      let w = 0;
      for (let x = 0; x < 8; x++) {
        const v = px[8 * r + y][8 * c + x] ?? 0;
        w |= (v & 1) << x | (v >> 1) << (8 + x);
      }
      return w;
    });
    const k = words.join(',');
    if (!known.has(k)) { known.set(k, glyphs.length); glyphs.push(words); }
    return known.get(k);
  }));
  let foot = 0;                                 // where the bottom line ends
  px.at(-1).forEach((v, x) => { if (v) foot = x + 1; });
  const preview = px.map((line) => line.slice(0, 8 * cols));
  return { cells, glyphs, width, foot, preview };
}

// The title as C++, for chooser/chooser.cc.
export function header(t = title()) {
  const hex = (v, n) => `0x${v.toString(16).padStart(n, '0')}`;
  const cols = t.cells[0].length;
  return `// Generated by chooser/logo.mjs; do not edit.
//
// The chooser's title: the Fructus logo, antialiased, in the colour font -
// ${t.glyphs.length} glyphs of eight 16-bit rows, pixel n of a row {bit 8 + n,
// bit n} - as ${ROWS} rows of ${cols} cells, ${t.width} pixels wide.
#ifndef CHOOSER_LOGO_H
#define CHOOSER_LOGO_H

#include <stdint.h>

constexpr int TITLE_ROWS = ${ROWS}, TITLE_COLS = ${cols}, TITLE_GLYPHS = ${t.glyphs.length};
constexpr int TITLE_WIDTH = ${t.width}, TITLE_FOOT = ${t.foot};  // its bottom line's end

const uint16_t TITLE_GLYPH[TITLE_GLYPHS][8] = {
${t.glyphs.map((g) => `  { ${g.map((w) => hex(w, 4)).join(', ')} },`).join('\n')}
};

const uint8_t TITLE_CODES[TITLE_ROWS][TITLE_COLS] = {
${t.cells.map((row) => `  { ${row.join(', ')} },`).join('\n')}
};

#endif
`;
}

// ideas/diagonal-font.txt's seven glyphs, by its names: eight bytes each, bit
// 0 the leftmost pixel, as the display's fonts have them.  Its blank, "  ",
// is drawn there as full; it is empty.
const HALF = {
  ' ': ['....', '....', '....', '....', '....', '....', '....', '....'],
  X: ['####', '####', '####', '####', '####', '####', '####', '####'],
  S: ['....', '...#', '...#', '..##', '..##', '.###', '.###', '####'],
  T: ['####', '###.', '###.', '##..', '##..', '#...', '#...', '....'],
};
const byHalves = (a, b) => Array.from({ length: 8 }, (_, y) =>
  [...HALF[a][y] + HALF[b][y]].reduce((v, c, x) => v | (c === '#' ? 1 << x : 0), 0));
export const NAMED = {
  '  ': byHalves(' ', ' '), XX: byHalves('X', 'X'), '/X': byHalves('S', 'X'), 'X/': byHalves('X', 'T'),
  ' /': byHalves(' ', 'S'), '/ ': byHalves('T', ' '), '//': byHalves('T', 'S'),
};

// The logo as cells: `cells[r][c]' is the index into `glyphs' of each, and
// `glyphs' the distinct 8 x 8 pictures, ideas/diagonal-font.txt's first,
// each with its name there or a new one, "n1", "n2" ...
export function logo(word = WORD) {
  const px = pixels(word);
  const cols = Math.ceil(px[0].length / 8);
  const glyphs = Object.entries(NAMED).map(([name, rows]) => ({ name, rows }));
  const key = (rows) => rows.join(',');
  const known = new Map(glyphs.map((g, i) => [key(g.rows), i]));
  const cells = Array.from({ length: ROWS }, (_, r) => Array.from({ length: cols }, (_, c) => {
    const rows = Array.from({ length: 8 }, (_, y) => {
      let v = 0;
      for (let x = 0; x < 8; x++) if (px[8 * r + y][8 * c + x]) v |= 1 << x;
      return v;
    });
    if (!known.has(key(rows))) {
      known.set(key(rows), glyphs.length);
      glyphs.push({ name: `n${glyphs.length - 6}`, rows });
    }
    return known.get(key(rows));
  }));
  // The slant's room at the right, where nothing reaches.
  while (cells.every((row) => row.at(-1) === 0)) for (const row of cells) row.pop();
  return { cells, glyphs };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const { cells, glyphs } = logo();
  const label = (g) => (g.name.length === 2 ? g.name : g.name.padEnd(2));
  for (const row of cells) console.log(row.map((i) => label(glyphs[i])).join('|'));
  const used = new Set(cells.flat());
  console.log(`${cells[0].length} cells by ${cells.length}, ${8 * cells[0].length} x ${8 * cells.length} pixels; `
            + `${used.size} glyphs, ${glyphs.length - 7} new`);
  for (const g of glyphs.slice(7)) {
    console.log(`\n${g.name}:`);
    for (const v of g.rows) console.log(`  |${[...Array(8).keys()].map((x) => (v >> x & 1 ? '*' : ' ')).join('')}|`);
  }
  const t = title();
  console.log(`the title, antialiased: ${t.cells[0].length} cells, ${t.width} pixels, ${t.glyphs.length} glyphs, `
            + 'the empty one included');
  if (arg('--header')) { writeFileSync(arg('--header'), header(t)); console.log(`${arg('--header')} written`); }
  const file = arg('--png');
  if (file) {
    // The palette's ramp for the logo's values 1 - 3.
    const ramp = [[0, 0, 0], ...ORANGE.map((l) => l.map((v) => 51 * v))];
    const px = t.preview, scale = +(arg('--scale') ?? 4), grid = args.includes('--grid'), pad = 8;
    const w = px[0].length, h = px.length;
    const width = (w + 2 * pad) * scale, height = (h + 2 * pad) * scale;
    const rgb = Buffer.alloc(width * height * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const c = px[y][x] ? ramp[px[y][x]] : grid && (x % 8 === 0 || y % 8 === 0) ? [70, 70, 70] : ramp[0];
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++) {
            const X = (pad + x) * scale + dx, Y = (pad + y) * scale + dy;
            rgb.set(c, 3 * (Y * width + X));
          }
      }
    writeFileSync(file, png({ width, height, rgb }));
    console.log(`${file}: ${width} x ${height}`);
  }
}
