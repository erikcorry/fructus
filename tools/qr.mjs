// =============================================================================
// qr.mjs - a QR code's modules from a string of bytes, versions 1 to 3
// =============================================================================
//
//   import { qr } from './qr.mjs';
//   const { size, dark, version, level, mask } = qr('https://example.com/');
//   dark[y][x]   true for a dark module, no quiet zone
//
// FOR THE CHOOSER'S ENTRIES, crt/include/fructus/chooser.h: the chooser shows
// a code's modules and has no encoder, so tools/chooser-entry.mjs makes them
// here.  An entry has room for 32 modules a side, and version 3 is 29, so
// these three versions are all it can hold: up to 53 bytes at level L.
//
// BYTE MODE ONLY, one segment, which is what a URL needs.  The smallest
// version that holds the bytes at level M is used, or at level L if none
// does; at both levels, for these three versions, the code is one
// Reed-Solomon block, so there is no interleaving.  The mask is the one of
// eight with the lowest penalty, ISO/IEC 18004's four rules, ties to the
// lower mask, with the quiet zone light for rule 3's finder-like runs.
// Every mask decodes the same; the penalty only steers away from patterns a
// reader finds hard.
//
// CHECKED against the Python `qrcode' package, every version and level here
// at every forced mask, module for module (2026-12-19).  That package picks
// a different mask now and then, as its rule 3 does not count the quiet zone.
// =============================================================================

// Data and error-correction codewords for versions 1 - 3, by level.
const BLOCKS = {
  L: [null, [19, 7], [34, 10], [55, 15]],
  M: [null, [16, 10], [28, 16], [44, 26]],
};
const FORMAT_LEVEL = { L: 1, M: 0 };    // the two bits the format word starts with
const ALIGN = [null, null, 18, 22];      // the one alignment pattern's centre, x and y

// GF(256) with the QR polynomial, x^8 + x^4 + x^3 + x^2 + 1.
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x; LOG[x] = i;
  x <<= 1; if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

// The error-correction codewords of `data': the remainder of data(x) x^n
// over the generator (x - a^0)(x - a^1) ... (x - a^(n-1)).
function ecc(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((g, j) => { next[j] ^= g; next[j + 1] ^= mul(g, EXP[i]); });
    gen = next;
  }
  const rem = new Array(n).fill(0);
  for (const d of data) {
    const f = d ^ rem.shift();
    rem.push(0);
    for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], f);
  }
  return rem;
}

// The data codewords: mode 0100, an 8-bit count, the bytes, a terminator of
// up to four zeros, zeros to a byte, then 0xec 0x11 ... to the capacity.
function codewords(bytes, capacity) {
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(4, 4); put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => a << 1 | b, 0));
  for (let pad = 0xec; out.length < capacity; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

// The 15-bit format word: level and mask, BCH(15, 5), XOR 0x5412.
function formatBits(level, mask) {
  const d = FORMAT_LEVEL[level] << 3 | mask;
  let r = d << 10;
  for (let i = 14; i >= 10; i--) if (r >> i & 1) r ^= 0x537 << (i - 10);
  return (d << 10 | r) ^ 0x5412;
}

function build(version, level, data, mask) {
  const size = 17 + 4 * version;
  const dark = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, v) => { dark[y][x] = v; fixed[y][x] = true; };

  // Finders with their separators, the timing lines, the alignment pattern.
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
      }
  for (let i = 8; i < size - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  if (ALIGN[version])
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++)
        set(ALIGN[version] + dx, ALIGN[version] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);

  // The format word, twice, and the dark module; bit 0 is the word's lowest.
  const f = formatBits(level, mask);
  for (let i = 0; i < 15; i++) {
    const b = (f >> i & 1) === 1;
    // Around the top-left finder.
    if (i < 6) set(8, i, b); else if (i < 8) set(8, i + 1, b); else if (i === 8) set(7, 8, b); else set(14 - i, 8, b);
    // Split between the other two.
    if (i < 8) set(size - 1 - i, 8, b); else set(8, size - 15 + i, b);
  }
  set(8, size - 8, true);

  // The codewords, most significant bit first, up and down two columns at a
  // time from the right, skipping the vertical timing line; masked.
  const bits = [];
  for (const c of data) for (let i = 7; i >= 0; i--) bits.push((c >> i) & 1);
  let k = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let n = 0; n < size; n++) {
      const y = up ? size - 1 - n : n;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (fixed[y][x]) continue;
        const b = k < bits.length ? bits[k++] === 1 : false;
        dark[y][x] = b !== MASKS[mask](x, y);
      }
    }
  }
  return dark;
}

// ISO/IEC 18004's four penalty rules.
function penalty(dark) {
  const size = dark.length;
  let p = 0;
  const lines = [];
  for (let i = 0; i < size; i++) { lines.push(dark[i]); lines.push(dark.map((row) => row[i])); }
  for (const line of lines) {
    // Rule 1: runs of five or more of one colour, 3 + (run - 5).
    for (let i = 0; i < size;) {
      let j = i; while (j < size && line[j] === line[i]) j++;
      if (j - i >= 5) p += 3 + (j - i - 5);
      i = j;
    }
    // Rule 3: 1:1:3:1:1 with four light on either side, 40 each.
    const pat = [true, false, true, true, true, false, true];
    for (let i = 0; i + 7 <= size; i++) {
      if (!pat.every((v, j) => line[i + j] === v)) continue;
      const light = (a, b) => { for (let j = a; j < b; j++) if (j >= 0 && j < size && line[j]) return false; return true; };
      if (light(i - 4, i)) p += 40;
      if (light(i + 7, i + 11)) p += 40;
    }
  }
  // Rule 2: each 2x2 block of one colour, 3.
  for (let y = 0; y + 1 < size; y++)
    for (let x = 0; x + 1 < size; x++) {
      const c = dark[y][x];
      if (dark[y][x + 1] === c && dark[y + 1][x] === c && dark[y + 1][x + 1] === c) p += 3;
    }
  // Rule 4: 10 for each whole 5% the dark proportion is from half.
  const n = dark.flat().filter(Boolean).length;
  p += 10 * Math.floor(Math.abs(n * 20 - size * size * 10) / (size * size));
  return p;
}

// `options.version', `level' and `mask' force those, for tests.
export function qr(text, options = {}) {
  const bytes = typeof text === 'string' ? [...Buffer.from(text, 'utf8')] : [...text];
  let version = options.version, level = options.level;
  if (version === undefined || level === undefined) {
    found: for (const l of level ? [level] : ['M', 'L'])
      for (let v = version ?? 1; v <= (version ?? 3); v++)
        if (BLOCKS[l][v][0] - 2 >= bytes.length) { version = v; level = l; break found; }
    if (version === undefined || level === undefined || BLOCKS[level][version][0] - 2 < bytes.length)
      throw new Error(`qr: ${bytes.length} bytes is more than version 3 holds, 53 at level L`);
  }
  const [nData, nEcc] = BLOCKS[level][version];
  if (nData - 2 < bytes.length) throw new Error(`qr: ${bytes.length} bytes do not fit version ${version}-${level}`);
  const data = codewords(bytes, nData);
  const all = [...data, ...ecc(data, nEcc)];
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    if (options.mask !== undefined && mask !== options.mask) continue;
    const dark = build(version, level, all, mask), p = penalty(dark);
    if (!best || p < best.p) best = { dark, p, mask };
  }
  return { size: 17 + 4 * version, dark: best.dark, version, level, mask: best.mask };
}
