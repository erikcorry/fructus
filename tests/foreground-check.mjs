#!/usr/bin/env node
// =============================================================================
// foreground-check.mjs - rtl/video/foreground.sv against docs/vga.md
// =============================================================================
//
//   node tests/foreground-check.mjs
//
// The reference computes every column's glyph bit and foreground colour
// straight from the documented layout - a cell's code at char_ptr + cell, its
// glyph row at font + (font_line << 6) + code - a byte, bit 0 leftmost, of
// which 5-column cells show the low five - or in the wide mode and the colour
// font font + (font_line << 7) + 2 code - a little-endian word, bit 0
// leftmost, the colour font's pixel n {bit 8 + n, bit n} - its colour at
// color_ptr + cell - for the colour font's pixel p the set's entry, the
// colour's low six bits and p, with fg_set - all little-endian bytes of
// 16-bit words - and not from anything the circuit does.
//
// WHAT IS SWEPT.  8-, 16- and 5-column cells and the colour font, over random
// memory with random pointers of either parity - and a random bit 15, which
// the generator must ignore, so that a pointer can be the processor's own
// address of the buffer above 0x8000 - a random font_line, and a random text
// off, the background pointer's bit 0: 24 lines of each, 48 of 5 columns.
// Lines are 633 to 647 columns, so most end partway through a cell, as fine
// scroll makes them: the cell must still be shown up to the line's end.  The
// testbench counts x from column 0 and fails a
// read on an odd x, which belongs to the background generator - or at 5
// columns, a read at x mod 5 = 0 or 2, x mod 10 = 0, 2, 5 or 7.  Run at
// LATENCY 8, the least, and 10.
//
// Needs iverilog.  Skips with a message rather than failing when it is absent.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';

const have = (cmd) => {
  try { execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }); return true; }
  catch { return false; }
};
if (!have('iverilog')) {
  console.log('skip  tests/foreground-check.mjs: iverilog not installed');
  process.exit(0);
}

// A fixed seed: a failure reproduces.
let seed = 0x0f0e0d0c;
const rand = (n) => {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed % n;
};

const WORDS = 16384;
const mem = Array.from({ length: WORDS }, () => rand(0x10000));
const byte = (a) => (mem[(a & 0x7fff) >> 1] >> ((a & 1) * 8)) & 0xff;
// The font register, the font's address, at random but even, as a 16-pixel
// font's must be; the address wraps at fifteen bits.  A glyph row, leftmost
// pixel in bit 0: a byte-wide row in the low half, a wide one a whole word.
const FONT = rand(16384) * 2;
const rowAt = (fl, code, wide) => {
  const base = FONT + (fl << (wide ? 7 : 6));
  return wide ? byte(base + 2 * code) | byte(base + 2 * code + 1) << 8 : byte(base + code);
};

// --- the reference ----------------------------------------------------------
// m is the mode word's bits 15-14: 0 8 columns, 1 16, 2 5, 3 the colour
// font.  With the text off the colours still come out.
const expected = ({ cp, kp, fl, m, off, len }) => {
  const out = [];
  const word = m & 1, w = [8, 16, 5, 8][m];
  for (let x = 0; x < len; x++) {
    const cell = Math.floor(x / w);
    const bit  = x % w;
    const row = rowAt(fl, byte(cp + cell), word);
    const p = (row >> bit) & 1 | (m === 3 ? (row >> (bit + 8)) & 1 : 0) << 1;
    const on = !off && p !== 0;
    const c = byte(kp + cell);
    out.push((on ? 1 : 0) << 9 | (m === 3 ? 1 << 8 | (c & 63) << 2 | p : c));
  }
  return out;
};

// --- the lines --------------------------------------------------------------
const lines = [];
for (const m of [0, 1, 2, 2, 3])
  for (let n = 0; n < 24; n++)
    lines.push({ cp: rand(32768 - 128), kp: rand(32768 - 128), fl: rand(256),
                 cp15: rand(2), kp15: rand(2), m, off: rand(4) === 0, gap: 4 + rand(157),
                 len: 633 + rand(15) });

const dir = 'build/foreground-check';
mkdirSync(dir, { recursive: true });
const hex = (v, n) => v.toString(16).padStart(n, '0');
writeFileSync(`${dir}/mem.hex`, mem.map((w) => hex(w, 4)).join('\n') + '\n');
// Bits: 59-56 the line's length - 633, 55-48 gap, 44 text off, 43 color_ptr's bit 15, 42 char_ptr's, 41-40
// the mode word's bits 15-14, 37-30 font_line, 29-15 color_ptr, 14-0
// char_ptr.
const pack = (l) => BigInt(l.len - 633) << 56n | BigInt(l.gap) << 48n | BigInt(l.off ? 1 : 0) << 44n |
                    BigInt(l.kp15) << 43n | BigInt(l.cp15) << 42n |
                    BigInt(l.m) << 40n |
                    BigInt(l.fl) << 30n | BigInt(l.kp) << 15n | BigInt(l.cp);
writeFileSync(`${dir}/cfg.hex`, lines.map((l) => pack(l).toString(16).padStart(15, '0')).join('\n') + '\n');

const tb = (latency) => `
module tb;
    reg clk = 0;
    always #5 clk = ~clk;

    reg         ld_bg = 0, ld_mode = 0, ld_char = 0, ld_color = 0, active = 0;
    reg  [15:0] word;
    wire        mem_rd;
    wire [13:0] mem_addr;
    reg  [15:0] mem_rdata;
    wire        fg_on, fg_set;
    wire [7:0]  fg_color;

    reg [15:0] mem [0:${WORDS - 1}];
    reg [59:0] cfg [0:${lines.length - 1}];

    foreground #(.LATENCY(${latency})) dut (
        .clk, .ld_bg, .ld_mode, .ld_char, .ld_color, .font(15'd${FONT}), .word, .active,
        .mem_rd, .mem_addr, .mem_rdata, .fg_on, .fg_set, .fg_color);

    integer x = 0;
    reg act_prev = 0;
    always @(posedge clk) begin
        x = active && !act_prev ? 0 : x + 1;
        act_prev = active;
        if (mem_rd === 1'b1 && (cfg[i][41:40] == 2'b10 ? x % 5 == 0 || x % 5 == 2
                                                       : x % 2 == 1)) begin
            $display("FAIL read on x %0d, line %0d", x, i);
            $finish;
        end
        mem_rdata <= mem_rd === 1'b1 ? mem[mem_addr] : 16'hxxxx;
    end

    reg [${latency - 1}:0] act = 0;
    always @(posedge clk) act <= {act, active};

    integer f, i;
    always @(negedge clk)
        if (act[${latency - 1}]) $fwrite(f, "%h ", {2'b00, fg_on, fg_set, fg_color});

    initial begin
        $readmemh("${dir}/mem.hex", mem);
        $readmemh("${dir}/cfg.hex", cfg);
        f = $fopen("${dir}/out.txt", "w");
        for (i = 0; i < ${lines.length}; i = i + 1) begin
            @(negedge clk);
            // background_color - a random even pointer but for the text
            // off in bit 0 - graphics_mode, character_data,
            // character_color, in the order the top level reads them.
            word = {$random} & 16'hfffe | cfg[i][44];
            ld_bg = 1;
            @(negedge clk);
            ld_bg = 0; word = {cfg[i][41], cfg[i][40], 6'b0, cfg[i][37:30]};
            ld_mode = 1;
            @(negedge clk);
            ld_mode = 0; word = {cfg[i][42], cfg[i][14:0]}; ld_char = 1;
            @(negedge clk);
            ld_char = 0; word = {cfg[i][43], cfg[i][29:15]}; ld_color = 1;
            @(negedge clk);
            ld_color = 0;
            repeat (cfg[i][55:48] - 4) @(negedge clk);
            active = 1;
            repeat (633 + cfg[i][59:56]) @(negedge clk);
            active = 0;
            repeat (${latency}) @(negedge clk);
            $fwrite(f, "\\n");
            repeat (4) @(negedge clk);
        end
        $fclose(f);
        $finish;
    end
endmodule
`;

let fail = 0;
for (const latency of [8, 10]) {
  writeFileSync(`${dir}/tb.sv`, tb(latency));
  const log = execFileSync('sh', ['-c',
    `iverilog -g2012 -o ${dir}/sim ${dir}/tb.sv rtl/video/foreground.sv && vvp -n ${dir}/sim`],
    { encoding: 'utf8' });
  if (/FAIL/.test(log)) { console.log(log.trim()); fail++; continue; }

  const got = readFileSync(`${dir}/out.txt`, 'utf8').split('\n');
  lines.forEach((l, i) => {
    const g = got[i].trim().split(/\s+/);
    const e = expected(l);
    const x = e.findIndex((v, j) => parseInt(g[j], 16) !== v);
    if (g.length !== l.len || x >= 0) {
      if (fail++ < 10)
        console.log(`FAIL latency ${latency} mode ${l.m} char 0x${hex(l.cp, 4)}` +
          ` color 0x${hex(l.kp, 4)} font_line ${l.fl}: column ${x}, got ${g[x]},` +
          ` want ${hex(e[x] ?? 0, 3)} (${g.length} columns)`);
    }
  });
}

if (fail) { console.log(`foreground-check: ${fail} failures`); process.exit(1); }
console.log(`ok    tests/foreground-check.mjs: ${lines.length} lines × 2 latencies, every column`);
