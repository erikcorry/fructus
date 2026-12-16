#!/usr/bin/env node
// =============================================================================
// gen-font5.mjs - the dense terminal's 5x8 font, from Tommy Thorn's Spleentt
// =============================================================================
//
//   node terminal/gen-font5.mjs [SpleenttMedium-8.bdf [5x8.pcf.gz]] > terminal/font5.cc
//
// The font defaults to ~/github/spleentt-5x8-font/SpleenttMedium-8.bdf
// (github.com/tommythorn/spleentt-5x8-font, BSD 2-clause, from Frederic
// Cambus's Spleen).  Every glyph is 5x8, BBX 5 8 0 0, the descender on the
// bottom row.  Its Latin-1 is there but empty, so 0xa0-0xff are made from
// X11's 5x8, xfonts-base's misc-fixed, public domain: by default
// /usr/share/fonts/X11/misc/5x8.pcf.gz.
//
// THE FONT is 256 codes, Latin-1's: 0x20-0x7e are Spleentt's, 0x7f is
// FALLBACK, an empty box, for what the font lacks, and 0x01-0x0f are box
// drawing, light, a code its arms: up 1, down 2, left 4, right 8.  Each arm
// runs from the cell's edge to the middle, column 2, line 3, as Spleentt's
// own 11 do; the four half lines ╴╵╶╷ it lacks are made the same way.
// From 0x80 are font5.h's SYMBOLS, in its order: ⎿ ✓ ✗ and the ellipsis, which
// is where Windows-1252 has it, are drawn here, and the rest X11's, ← → ↔ a
// row up so that their shafts meet ─.  The other codes are blank.  One font row a line, 256 bytes
// each, so the line table's font_line for line L is 4 L.  A row's five pixels are its
// byte's low five bits, bit 0 leftmost, as the display's 5-pixel cells take
// them (docs/vga.md, "Mode word"); BDF has them in the top five, bit 7
// leftmost, so the rows are drawn that way and reversed on the way out.
//
// LATIN-1'S SMALL LETTERS are Spleentt's, 5 rows tall where X11's are 4, with
// the accent in the two rows above, as X11 draws it: ACCENTS, and I_ACCENTS
// over the i, whose stem is a column further left.  They touch the letter,
// but for the dots of ä, which have a row between.  æ ø þ µ are drawn here at
// Spleentt's height, after X11's.  The capitals, which are the same height in
// both, ß, ð and the symbols are X11's as they are; a soft hyphen shows.
//
// BOX is each of U+2500-U+257F's code, from box-arms.mjs: one weight, so
// heavy, double, mixed, dashed and rounded are the light with the same arms.
// The diagonals ╱ ╲ ╳ have none, 0, and terminal.cc makes them / \ X.
// =============================================================================

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { ARMS, DASHES, MIXED } from './box-arms.mjs';
import { readPcf } from './pcf.mjs';

const file = process.argv[2] ?? `${homedir()}/github/spleentt-5x8-font/SpleenttMedium-8.bdf`;
const x11 = readPcf(process.argv[3] ?? '/usr/share/fonts/X11/misc/5x8.pcf.gz');
const LINES = 8, CODES = 256, FALLBACK = 0x7f;

const glyphs = new Map();
for (const g of readFileSync(file, 'latin1').split('STARTCHAR').slice(1)) {
  const code = +g.match(/^ENCODING (-?\d+)/m)[1];
  const bbx = g.match(/^BBX (.*)/m)[1];
  if (bbx !== '5 8 0 0') throw new Error(`glyph ${code}: BBX ${bbx}, not 5 8 0 0`);
  glyphs.set(code, g.split('BITMAP\n')[1].split('\n').slice(0, LINES).map((h) => parseInt(h, 16)));
}

const font = Array.from({ length: CODES }, () => new Array(LINES).fill(0));
for (let c = 0x20; c < 0x7f; c++) {
  if (!glyphs.has(c)) throw new Error(`no glyph for ${c}`);
  font[c] = glyphs.get(c);
}
font[FALLBACK] = [0x00, 0xf0, 0x90, 0x90, 0x90, 0x90, 0xf0, 0x00];

// Rows as drawn, # for ink, in BDF's bits: the leftmost column is bit 7.
const rows = (...r) => r.map((s) => [...s].reduce((v, ch, x) => v | (ch === '#' ? 0x80 >> x : 0), 0));
const ACCENTS = {
  '\u0300': rows('.#...', '..#..'), '\u0301': rows('..#..', '.#...'), '\u0302': rows('.##..', '#..#.'),
  '\u0303': rows('.#.#.', '#.#..'), '\u0308': rows('#..#.', '.....'), '\u030a': rows('.##..', '#..#.'),
};
const I_ACCENTS = {
  '\u0300': rows('#....', '.#...'), '\u0301': rows('..#..', '.#...'), '\u0302': rows('.#...', '#.#..'),
  '\u0308': rows('#.#..', '.....'),
};
const CEDILLA = rows('.#...');
const DRAWN = {
  'æ': rows('.....', '.....', '##.#.', '..#.#', '.####', '#.#..', '.#.##', '.....'),
  'ø': rows('.....', '.....', '.###.', '#.##.', '#.##.', '##.#.', '###..', '.....'),
  'þ': rows('#....', '#....', '###..', '#..#.', '#..#.', '#..#.', '###..', '#....'),
  'µ': rows('.....', '.....', '#..#.', '#..#.', '#..#.', '#..#.', '###..', '#....'),
};
const fromX11 = (c) => {
  const g = x11.glyph(c);
  if (!g || g.width !== 5 || g.ascent !== 7 || g.descent !== 1) throw new Error(`X11's 5x8 has no 5x8 glyph ${c}`);
  return g.rows.map((r) => r << 3);
};
for (let c = 0xa0; c < 0x100; c++) {
  const ch = String.fromCharCode(c), [base, accent] = ch.normalize('NFD');
  if (DRAWN[ch]) {
    font[c] = DRAWN[ch];
  } else if (accent && base >= 'a') {
    const g = [...font[base.charCodeAt(0)]];
    if (accent === '\u0327') g.splice(7, 1, ...CEDILLA);
    else g.splice(0, 2, ...(base === 'i' ? I_ACCENTS : ACCENTS)[accent]);
    font[c] = g;
  } else {
    font[c] = fromX11(c);
  }
}

const SYMBOLS = readFileSync(new URL('font5.h', import.meta.url), 'utf8').match(/SYMBOLS\[\] = u"(.*)"/)[1];
const SYMBOLS_DRAWN = {
  '…': rows('.....', '.....', '.....', '.....', '.....', '.....', '#.#.#', '.....'),
  '⎿': rows('.....', '.#...', '.#...', '.#...', '.#...', '.#...', '.####', '.....'),
  '✓': rows('.....', '.....', '....#', '...#.', '#..#.', '#.#..', '.#...', '.....'),
  '✗': rows('.....', '.....', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '.....'),
};
[...SYMBOLS].forEach((ch, i) => {
  if (0x80 + i >= 0xa0) throw new Error(`no code for ${ch}`);
  const g = SYMBOLS_DRAWN[ch] ?? fromX11(ch.codePointAt(0));
  font[0x80 + i] = '←→↔'.includes(ch) ? [...g.slice(1), 0] : g;
});

const UP = 1, DOWN = 2, LEFT = 4, RIGHT = 8, MIDDLE = 3;
for (let code = 1; code < 16; code++) {
  font[code] = Array.from({ length: LINES }, (_, l) =>
    ((code & UP && l <= MIDDLE) || (code & DOWN && l >= MIDDLE) ? 0x20 : 0) |
    (l === MIDDLE ? (code & LEFT ? 0xe0 : 0) | (code & RIGHT ? 0x38 : 0) : 0));
}

const box = new Array(128).fill(null);
const code = ([up, down, left, right]) => (up && UP) | (down && DOWN) | (left && LEFT) | (right && RIGHT);
for (const [ch, arms] of [...Object.entries(ARMS), ...Object.entries(MIXED)]) box[ch.codePointAt(0) - 0x2500] = code(arms);
for (const [ch, [, vertical]] of Object.entries(DASHES)) box[ch.codePointAt(0) - 0x2500] = vertical ? UP | DOWN : LEFT | RIGHT;
for (const [ch, arms] of Object.entries({ '╭': DOWN | RIGHT, '╮': DOWN | LEFT, '╯': UP | LEFT, '╰': UP | RIGHT }))
  box[ch.codePointAt(0) - 0x2500] = arms;
for (const ch of '╱╲╳') box[ch.codePointAt(0) - 0x2500] = 0;
if (box.includes(null)) throw new Error(`no arms for U+${(0x2500 + box.indexOf(null)).toString(16)}`);
for (let i = 0; i < 128; i++) {
  const g = glyphs.get(0x2500 + i);
  if (g && box[i] && g.join() !== font[box[i]].join())
    throw new Error(`U+${(0x2500 + i).toString(16)} is not Spleentt's`);
}

const reversed = (b) => [...Array(8)].reduce((v, _, x) => v | ((b >> x) & 1) << (7 - x), 0);
let out = `// Generated by terminal/gen-font5.mjs from Spleentt 5x8 and X11's 5x8; do not edit.
#include "font5.h"

namespace terminal {

__attribute__((section(".font"))) const uint8_t FONT[LINES * 256] = {
`;
for (let l = 0; l < LINES; l++) {
  out += `  /* line ${l} */\n`;
  for (let c = 0; c < CODES; c += 16)
    out += '  ' + font.slice(c, c + 16).map((g) => '0x' + reversed(g[l]).toString(16).padStart(2, '0')).join(', ') + ',\n';
}
out += '};\n\nconst uint8_t BOX[128] = {\n';
for (let i = 0; i < 128; i += 16) out += '  ' + box.slice(i, i + 16).join(', ') + ',\n';
out += '};\n\n}  // namespace terminal\n';
process.stdout.write(out);
