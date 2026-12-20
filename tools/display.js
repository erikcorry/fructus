// =============================================================================
// display.js - what the display shows, a pixel at a time
// =============================================================================
//
// The reference for rtl/video/: docs/vga.md, written as functions of the
// frame buffer, the palette, the font register and the sprites.  Two users:
//
//   - tests/video-check.mjs compares the RTL's pins with pins() for every
//     cycle of a frame, so this file is checked against the hardware;
//   - tools/gpu.js renders whole frames with frame() for the simulator, so
//     what a program shows in the simulator is what the hardware shows.
//
// IT IS NOT CYCLE BY CYCLE.  Each line is drawn from the state the caller
// gives it: a change the hardware would show from the middle of a line - a
// palette write, a sprite attribute after its slot - is either all on the
// line or all off it, as the caller decides.
//
// THE STATE, `st`:
//
//     word(i)     the frame buffer's 16-bit word i, 0 .. 0x3fff
//     font        the font register; its bit 15 is ignored
//     palette     512 bytes in the 8-bit pixel format, the palette's block
//                 RAM: 0-215 the direct colours, as themselves; 216-255
//                 the entries pixel bytes reach; 256 + c sprite colour c;
//                 256 + 4 s + p the colour font's set s, pixel p
//     sprites     for line n: sprites(n), sixteen of { x, y, dh, p, c }, as
//                 decodeSprites() makes them; or null for none
//     patterns    1024 words, sixteen patterns of 64
// =============================================================================

// Background depth codes: bits per pixel and the palette prefix they OR into.
export const DEPTH = [[1, 0xf8], [1, 0xfa], [2, 0xf0], [2, 0xf4], [3, 0xd8], [4, 0xe0], [8, 0], [8, 0]];

// The palette's block RAM at power-up: the direct colours as themselves, the
// rest 0.  A write below 216 is dropped.
export const newPalette = () => Uint8Array.from({ length: 512 }, (_, k) => (k < 216 ? k : 0));

const byteOf = (st, a) => (st.word((a & 0x7fff) >> 1) >> ((a & 1) * 8)) & 0xff;

// Line n's four table entries: the top 4 KB of the buffer, word arrays of
// 512 entries at 0x7000 (character codes), 0x7400 (foreground colours),
// 0x7800 (background pixels) and 0x7c00 (the mode word).
export const lineTable = (st, n) => ({
  ch: st.word((0x3800 + n) & 0x3fff), co: st.word((0x3a00 + n) & 0x3fff),
  bg: st.word((0x3c00 + n) & 0x3fff), mode: st.word((0x3e00 + n) & 0x3fff),
});

// The background byte at column x: a low depth's pixel ORed into its palette
// prefix, or 8 bpp's byte itself.  docs/vga.md, "Background" and "Unpacking".
export const bgPixel = (st, t, x) => {
  const [bpp, base] = DEPTH[(t.mode >> 8) & 7];
  const p = Math.floor(x / (((t.mode >> 11) & 7) + 1));
  let v;
  if (bpp === 3) {
    const w = st.word(((t.bg & 0x7ffe) >> 1) + Math.floor(p / 5) & 0x3fff);
    v = (w >> ((p % 5) * 3)) & 7;
  } else {
    const bit = (t.bg & 0x7ffe) * 8 + p * bpp;
    v = (st.word((bit >> 4) & 0x3fff) >> (bit & 15)) & ((1 << bpp) - 1);
  }
  return bpp === 8 ? v : base | v;
};

// The text generator at column x: whether the glyph shows, and the palette
// RAM's address for it.  docs/vga.md, "Fonts" and "Text generator".  The mode
// word's bits 15-14: 00 8-column cells, 01 16, 10 5 - the 8-column font's low
// five bits - and 11 the colour font, 8 columns from a word a row, pixel n
// {bit 8 + n, bit n}: 0 transparent and p entry p of the set the cell's
// colour's low six bits name, 256 + 4 set + p.  A 1-bit font's is the cell's
// colour byte.  The background pointer's bit 0 turns the text off.
export const fgPixel = (st, t, x) => {
  const m = t.mode >> 14, word = m & 1, w = [8, 16, 5, 8][m];
  const cell = Math.floor(x / w);
  const bit = x % w;
  const base = st.font + ((t.mode & 0xff) << (word ? 7 : 6)), code = byteOf(st, t.ch + cell);
  const row = word ? byteOf(st, base + 2 * code) | byteOf(st, base + 2 * code + 1) << 8
                   : byteOf(st, base + code);
  const p = (row >> bit) & 1 | (m === 3 ? (row >> (bit + 8)) & 1 : 0) << 1;
  const c = byteOf(st, t.co + cell);
  return { on: !(t.bg & 1) && p !== 0, at: m === 3 ? 256 | (c & 63) << 2 | p : c };
};

// The sixteen sprites' attribute words, 4 per sprite, as objects.
export const decodeSprites = (attrs) => Array.from({ length: 16 }, (_, s) => {
  const w0 = attrs[4 * s], w2 = attrs[4 * s + 2];
  return { x: w0 & 0x3ff, dh: (w0 >> 10) & 1, p: (w0 >> 11) & 15, y: attrs[4 * s + 1] & 0x3ff,
           c: [w2 & 15, (w2 >> 4) & 15, (w2 >> 8) & 15] };
});

// The sprite colour at (x, n), 1-15 for palette entry 256 + c: the
// lowest-numbered sprite with a colour that is not 0 there, or 0.  Positions wrap round the 1024-pixel line
// buffer.  docs/vga.md, "Sprites".
export const spritePixel = (st, set, n, x) => {
  for (const a of set) {
    const dy = n + 42 - a.y;
    if (dy < 0 || dy >= (a.dh ? 42 : 21)) continue;
    const row = a.dh ? dy >> 1 : dy;
    const dx = (x + 48 - a.x) & 1023;
    if (dx >= 24) continue;
    const v = (st.patterns[a.p * 64 + row * 3 + (dx >> 3)] >> ((dx & 7) * 2)) & 3;
    if (v && a.c[v - 1]) return a.c[v - 1];
  }
  return 0;
};

// A line's fine scroll, 0-7: the inverse of bit 15 of its background,
// character and colour pointers, bits 0, 1 and 2, or 0 with the text off.
// docs/vga.md, "Fine scroll".
export const scrollOf = (t) => t.bg & 1 ? 0
  : (~t.bg >> 15 & 1) | (~t.ch >> 15 & 1) << 1 | (~t.co >> 15 & 1) << 2;

// The byte in the 8-bit pixel format that reaches the decoder at (x, n), after
// the palette: sprite, then glyph, then background.  The text and background
// at x are their column x + the line's scroll; a sprite's x is the screen's.
export const pixel = (st, t, set, n, x) => {
  const cp = set ? spritePixel(st, set, n, x) : 0;
  if (cp) return st.palette[256 | cp];
  const gx = x + scrollOf(t);
  const fg = fgPixel(st, t, gx);
  return st.palette[fg.on ? fg.at : bgPixel(st, t, gx)];
};

// A pixel byte's red, green and blue levels, 0-5 each, or null for 216-255,
// which show black: 8k + {r0, g0, b0}, k = 9 q_red + 3 q_green + q_blue,
// each level 2q + its low bit.
export const levels = (px) => {
  if (px >= 216) return null;
  const k = px >> 3;
  return [2 * Math.floor(k / 9) + (px >> 2 & 1), 2 * (Math.floor(k / 3) % 3) + (px >> 1 & 1),
          2 * (k % 3) + (px & 1)];
};

// The nine DAC pins, red [8:6], green [5:3], blue [2:0], as the RTL drives
// them: each a 2-2-1 ladder.  docs/vga.md, "Pin encodings".
const L = [0b000, 0b001, 0b010, 0b011, 0b110, 0b111];
export const pins = (px) => {
  const l = levels(px);
  return l ? L[l[0]] << 6 | L[l[1]] << 3 | L[l[2]] : 0;
};

// The DAC levels are evenly spaced up to 0.7 V, which a monitor shows as an
// sRGB code in proportion.
const RGB = Array.from({ length: 256 }, (_, px) => {
  const l = levels(px);
  return l ? l.map((v) => v * 51) : [0, 0, 0];
});

// A whole frame, `width` x `height`, as packed RGB bytes, from the first
// visible line.  `sprites(n)` may be a constant function.
export const frame = (st, width, height) => {
  const rgb = new Uint8Array(width * height * 3);
  for (let n = 0; n < height; n++) {
    const t = lineTable(st, n), set = st.sprites ? st.sprites(n) : null;
    for (let x = 0, o = n * width * 3; x < width; x++, o += 3) {
      const c = RGB[pixel(st, t, set, n, x)];
      rgb[o] = c[0]; rgb[o + 1] = c[1]; rgb[o + 2] = c[2];
    }
  }
  return { width, height, rgb };
};
