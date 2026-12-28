#!/usr/bin/env node
// =============================================================================
// gen-micro.js - the microcoded core's ROMs, from isa/fructus.toml
// =============================================================================
//
//   node tools/gen-micro.js > rtl/micro/rom.sv
//   node tools/gen-micro.js --list         the microprogram, a word a line
//   node tools/gen-micro.js --bits         its bits, for tools/micro-columns.cc
//
// Three modules: `ucode', the microprogram; `condtab', the condition of a
// branch on a register and a condimm5 pair; and `bfile', the block RAM behind
// the right-hand operand, which holds the registers' third copy, every
// immediate table and the microcode's constants.  tools/micro.js has both.
//
// NOT EVERY BIT OF THE WORD IS IN THE ROM.  Bits that never disagree, because
// where one matters the other does not, are one column; and a bit that is a
// function of up to four others, or of the word's address, is a LUT behind
// the ROM.  tools/micro-columns.txt says which, found by
// tools/micro-columns.cc.  It is followed here in its order and every word is
// checked: what it has wrong or has never heard of, after a change to the
// microprogram, gets a column of its own, and a line on stderr says to run
// the search again if that has cost a block RAM.
// =============================================================================

import { readFileSync } from 'node:fs';
import { loadSpec } from './isa.js';
import { microprogram } from './micro.js';
import { condimm5 } from './condimm5.js';

const spec = loadSpec();
const { FIELDS, rom, note, at, bram, breg, ROW } = microprogram(spec);
const words = rom.filter(Boolean).length;

// --- the bits, and the columns they are in --------------------------------------
const bits = new Map();                   // 'next.0' -> a value a word, -1 where it does not matter
for (const [name, [w]] of Object.entries(FIELDS))
  for (let b = w - 1; b >= 0; b--)
    bits.set(`${name}.${b}`, Int8Array.from(rom, (f) => f && f[name] !== undefined ? (f[name] >> b) & 1 : -1));
if (process.argv.includes('--bits')) {
  for (const [n, v] of bits) console.log(n, [...v].map((x) => x < 0 ? 'x' : x).join(''));
  process.exit(0);
}
const kept = [], made = [], home = new Map();       // columns { v }, LUTs { in, table }; bit -> either
const agree = (x, y) => x.every((v, i) => v < 0 || y[i] < 0 || v === y[i]);
const column = (names) => {
  let c = null;
  for (const n of names) {
    if (!bits.has(n) || home.has(n)) continue;
    if (!c || !agree(c.v, bits.get(n))) kept.push(c = { v: new Int8Array(512).fill(-1) });
    bits.get(n).forEach((v, i) => { if (v >= 0) c.v[i] = v; });
    home.set(n, c);
  }
};
for (let b = 0; b < 9; b++) home.set(`addr.${b}`, { addr: b, v: Int8Array.from({ length: 512 }, (_, i) => i >> b & 1) });
// A column as a function of others: the words whose inputs are all known
// settle the table, and then the rest, in order, are given inputs that suit it.
const lut = (names, from) => {
  names = names.filter((n) => bits.has(n) && !home.has(n));
  const ins = from.map((n) => home.get(n)), v = new Int8Array(512).fill(-1);
  if (!names.length || ins.some((c) => !c?.v)) return false;
  for (const n of names) { if (!agree(v, bits.get(n))) return false; bits.get(n).forEach((x, i) => { if (x >= 0) v[i] = x; }); }
  const table = new Array(1 << ins.length).fill(-1), later = [], fill = [];
  for (let i = 0; i < 512; i++) {
    if (v[i] < 0) continue;
    if (ins.some((c) => c.v[i] < 0)) { later.push(i); continue; }
    const p = ins.reduce((s, c, j) => s | c.v[i] << j, 0);
    if (table[p] >= 0 && table[p] !== v[i]) return false;
    table[p] = v[i];
  }
  for (const i of later) {
    const known = ins.reduce((s, c, j) => s | (c.v[i] > 0 ? 1 << j : 0), 0), open = ins.reduce((s, c, j) => s | (c.v[i] < 0 ? 1 << j : 0), 0);
    let p = -1, empty = -1;
    for (let s = open; ; s = (s - 1) & open) {
      if (table[known | s] === v[i]) { p = known | s; break; }
      if (table[known | s] < 0 && empty < 0) empty = known | s;
      if (!s) break;
    }
    if (p < 0) p = empty;
    if (p < 0) return false;
    table[p] = v[i];
    fill.push([i, p]);
  }
  for (const [i, p] of fill) ins.forEach((c, j) => { if (c.v[i] < 0) c.v[i] = p >> j & 1; });
  const f = { in: ins, table, names };
  made.push(f);
  for (const n of names) home.set(n, f);
  return true;
};
{
  const recipe = readFileSync(new URL('micro-columns.txt', import.meta.url), 'utf8').split('\n').filter((l) => /^(rom|lut) /.test(l));
  let stale = 0;
  for (const l of recipe) {
    const [names, from] = l.slice(4).split(' <- ').map((s) => s.split(' '));
    if (l.startsWith('rom')) column(names);
    else if (!lut(names, from)) { stale++; column(names); }
  }
  for (const n of bits.keys()) if (!home.has(n)) { stale++; column([n]); }
  if (stale) console.error(`gen-micro.js: ${stale} lines of tools/micro-columns.txt no longer fit: ${kept.length} columns, ${Math.ceil(kept.length / 8)} block RAMs`);
}
// EVERY BIT OF EVERY WORD, as the hardware will have it.
const valueOf = (c, i) => c.table ? c.table[c.in.reduce((s, x, j) => s | x.v[i] << j, 0)] : c.v[i];
for (const [n, v] of bits) v.forEach((x, i) => {
  const c = home.get(n);
  if (x >= 0 && ((c.table && c.in.some((y) => y.v[i] < 0)) || valueOf(c, i) !== x)) throw new Error(`word ${i}: ${n} would be wrong`);
});
const W = kept.length;
kept.forEach((c, k) => { c.sv = `word[${W - 1 - k}]`; });
made.forEach((c, k) => { c.sv = `lut${k}`; });
for (let b = 0; b < 9; b++) home.get(`addr.${b}`).sv = `at[${b}]`;

if (process.argv.includes('--list')) {
  const nameOf = new Map([...at].map(([n, a]) => [a, n]));
  rom.forEach((f, a) => f && console.log(`${a.toString(16).padStart(3, '0')} ${(nameOf.get(a) ?? '').padEnd(12)} ${note[a].padEnd(44)} `
    + Object.entries(f).filter(([k, v]) => v !== FIELDS[k][1] && k !== 'next').map(([k, v]) => `${k}=${v}`).join(' ')
    + (f.next !== undefined ? ` -> ${nameOf.get(f.next | 256)}` : '')));
  console.log(`${words} words, ${words - 256} above the entries; ${bits.size} bits in ${W} columns and ${made.length} LUTs, ${Math.ceil(W / 8)} block RAMs`);
  process.exit(0);
}

// --- emitting ------------------------------------------------------------------------
const bin = rom.map((f, a) => f ? `        rom[${a}] = ${W}'b${kept.map((c) => c.v[a] < 0 ? 'x' : c.v[a]).join('')};   // ${note[a]}` : null).filter(Boolean).join('\n');
const outs = Object.entries(FIELDS).map(([n, [w, , t]]) => `    output logic ${(w > 1 ? `[${w - 1}:0]` : '').padEnd(6)} ${(n === 'logic' ? 'lgc' : n) + ','} // ${t}`).join('\n');
const luts = made.map((c, k) => `    localparam [${c.table.length - 1}:0] T${k} = ${c.table.length}'b${[...c.table].reverse().map((x) => x < 0 ? 'x' : x).join('')};   // ${c.names.join(' ')}
    wire lut${k} = T${k}[{${c.in.map((x) => x.sv).reverse().join(', ')}}];`).join('\n');
const assigns = Object.entries(FIELDS).map(([n]) =>
  `    assign ${n === 'logic' ? 'lgc' : n} = {${[...bits.keys()].filter((b) => b.startsWith(`${n}.`)).map((b) => home.get(b).sv).join(', ')}};`).join('\n');
process.stdout.write(`// =============================================================================
// rom.sv - the microcoded core's microprogram, and its right-hand operands
// =============================================================================
//
// GENERATED by tools/gen-micro.js from isa/fructus.toml.  Do not edit; edit the
// generator and run \`npm run rtl\`.  rtl/micro/cpu.sv says how it is used.
//
// ${words} words, ${words - 256} of them above the 256 entry words, one an opcode.  The
// word's ${bits.size} bits are ${W} columns, where bits that never disagree share one,
// and ${made.length} LUTs that make the others from those and the word's address.
// tools/gen-micro.js --list prints it in words.
// =============================================================================

module ucode (
    input  logic       clk,
    input  logic [8:0] addr,   // sampled at the edge: the word is the next cycle's
${outs}
    output logic       spare
);
    (* ram_style = "block" *)
    logic [${W - 1}:0] rom [0:511];
    initial begin
${bin}
    end
    logic [${W - 1}:0] word;
    logic [8:0] at;
    always_ff @(posedge clk) begin word <= rom[addr]; at <= addr; end
${luts}
${assigns}
    assign spare = 1'b0;
endmodule

// THE PACKED BRANCH'S CONDITION, {negate, cond3}: rtl/cond.sv's table.
module condtab (
    input  logic [4:0] k,
    output logic [3:0] tab
);
    always_comb case (k)
${condimm5(spec).cases}
    endcase
endmodule

// THE RIGHT-HAND OPERAND'S BLOCK RAM, two of them, a byte wide each: the
// registers' copy at 0x${breg.toString(16).padStart(2, '0')} + 4n, the immediate tables, the microcode's
// constants, and in the upper half imm10's second byte.
module bfile (
    input  logic        clk,
    input  logic        re,
    input  logic [8:0]  ra,
    output logic [15:0] q,
    input  logic [1:0]  we,
    input  logic [3:0]  wr,    // the register written
    input  logic [15:0] d
);
    (* ram_style = "block", no_rw_check *) logic [7:0] lo [0:511];
    (* ram_style = "block", no_rw_check *) logic [7:0] hi [0:511];
    initial begin
${[...Array(512).keys()].map((a) => bram.has(a)
    ? `        hi[${a}] = 8'h${(bram.get(a) >> 8).toString(16).padStart(2, '0')}; lo[${a}] = 8'h${(bram.get(a) & 255).toString(16).padStart(2, '0')};` : `        hi[${a}] = 8'h00; lo[${a}] = 8'h00;`).join('\n')}
    end
    wire [8:0] wa = {4'b0${ROW.regs.toString(2).padStart(3, '0')}, wr[2:0], wr[3], 1'b0};
    always_ff @(posedge clk) begin
        if (re) q <= {hi[ra], lo[ra]};
        if (we[1]) hi[wa] <= d[15:8];
        if (we[0]) lo[wa] <= d[7:0];
    end
endmodule
`);
