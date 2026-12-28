// =============================================================================
// micro.js - the microcoded core's microprogram, from the spec
// =============================================================================
//
// microprogram(spec) assembles it: tools/gen-micro.js writes it out as
// rtl/micro/rom.sv, and tools/sim.js counts its words to time the machine
// that runs it.  rtl/micro/cpu.sv is written by hand and says how the machine
// works; this file is what it does.
//
// A WORD SETS WHAT HAPPENS IN ITS CYCLE, and the READS it asks for are there
// in the next word's: `A', `B' and `C' name what the three ports read, or
// 'hold'.  A field a word does not set is x, except the ones in IDLE, whose
// idle value matters.
//
// THE ROM IS 512 DEEP, a block RAM for every eight columns, and holds fewer
// than the word has bits: tools/gen-micro.js makes some from the others.
// =============================================================================


import { buildDecoder, decode } from './decode.js';

export function microprogram(spec) {
const dec = buildDecoder(spec), T = spec.optype, V = spec.cpu.vectors, IO = spec.cpu.io;
const reg = (n) => T.reg.names.indexOf(T.reg.aliases[n] ?? n);
const SP = reg('sp'), LR = reg('lr'), R5 = reg('r5');
// Above the eight registers, in every copy: a zero nothing writes, and two
// of the microcode's own.
const ZERO = 8, TMP = 9, CNT = 10;

// --- the right-hand operand's block RAM ---------------------------------------
// Nine address bits, {half, row[2:0], x[4:0]}.  The upper half is imm10's
// byte 2, addressed by that byte as it arrives.  In the lower, x is byte 1's
// top five bits for the tables of 32, and for a register or an imm3 byte 1's
// top two and opcode bit 0, which the entry word knows.
const ROW = { imm5: 0, immbit5: 1, immask5: 2, condimm5: 3, regs: 4, imm3: 5, k: 6, irq: 7 };
const bram = new Map();
const put = (a, v) => {
  if (bram.has(a)) throw new Error(`bfile: 0x${a.toString(16)} is taken`);
  bram.set(a, v & 0xffff);
};
const sext = (v, w) => (v & (1 << (w - 1)) ? v - (1 << w) : v);
for (let i = 0; i < 32; i++) {
  put(ROW.imm5 << 5 | i, sext(i, 5));
  put(ROW.immbit5 << 5 | i, T.immbit5.values[i]);
  put(ROW.immask5 << 5 | i, T.immask5.values[i]);
  if (T.condimm5.values[i]) put(ROW.condimm5 << 5 | i, T.condimm5.values[i][1]);
}
for (let i = 0; i < 8; i++) {
  if ((T.imm3.values[i] & 15) !== (T.shift3.values[i] & 15)) throw new Error('shift3 is not imm3 & 15');
  put(ROW.imm3 << 5 | i << 2, T.imm3.values[i]);
}
const breg = (r) => ROW.regs << 5 | (r & 7) << 2 | (r >> 3) << 1;   // rtl/micro/cpu.sv's wiring
for (let r = 0; r < 16; r++) put(breg(r), 0);
for (let b = 0; b < 256; b++) put(256 | (b & 7) << 5 | b >> 3, sext(b, 8) << 2);
// The constants, wherever: K(v) is the address of v.
let kfree = ROW.k << 5;
const kat = new Map();
const K = (v) => {
  v &= 0xffff;
  if (!kat.has(v)) {
    if (kfree === ROW.irq << 5) throw new Error('bfile: no room for a constant');
    kat.set(v, kfree);
    put(kfree++, v);
  }
  return kat.get(v);
};
// Interrupt line n's vector is at x = {n, 2'b00} of its own row.
for (let n = 0; n < 8; n++) put(ROW.irq << 5 | n << 2, V.irq0 + 4 * n);

// --- the word -------------------------------------------------------------------
// Each field, its width, its idle value or null for x, and what it does.
const FIELDS = {
  next:  [8, null, 'the next word, in the upper half of the ROM'],
  disp:  [1, 0, 'the byte on the bus is an opcode: it addresses the ROM, unless brt'],
  brt:   [1, null, '... and the flag t is set: a taken branch goes to its target first'],
  halt:  [1, 0, 'halted: an interrupt is taken here too'],
  trap:  [1, 0, 'an opcode with no instruction'],
  cj:    [3, 0, 'next[0] |= 1 t, 2 blit, 3 boot, 4 a guard\'s trap, 5 byte 1\'s bit 6, 6 its bit 7, 7 ie'],
  fetch: [1, 0, 'the byte on the bus is the instruction\'s: step the pc over it'],
  irl:   [1, 0, 'it may be byte 1: keep it.  Every entry word'],
  dl:    [1, 0, 'it is a displacement: keep it if the verdict is to branch'],
  asel:  [1, 0, 'the address is the ALU\'s sum, not the pc'],
  data:  [1, 0, 'and a data address: the pc stands still'],
  we:    [1, 0, 'store'],
  hi:    [1, null, '... the high byte of port C, else the low'],
  full:  [1, null, '... and at an even address the whole word: the low byte of a word\'s store'],
  ah:    [1, null, 'port A holds what it read last'],
  a3:    [1, null, 'port A\'s register: bit 3'],
  af:    [1, null, '... a field of byte 1, on the bus: ra if al is 7, rd if 0'],
  al:    [3, null, '... or else this one'],
  bh:    [1, null, 'port B holds what it read last'],
  b8:    [1, null, 'port B\'s address, a bit at a time: bit 8, imm10\'s half'],
  br:    [6, null, '... the row, two bits a bit: 0, 1, or 2 the bus'],
  bx:    [10, null, '... x, likewise, and 3 the interrupt line on its top three'],
  ch:    [1, null, 'port C holds what it read last'],
  cb:    [1, null, 'port C reads byte 1\'s rd field, on the bus, else the register w names'],
  w3:    [1, null, 'the register written: bit 3'],
  wk:    [6, null, '... two bits a bit: 0, 1, 2 byte 1\'s rd field, 3 its ra field'],
  w2:    [1, null, '... or byte 1\'s top two bits and the opcode\'s lowest'],
  wlo:   [1, 0, 'write its low byte'],
  whi:   [1, 0, 'write its high byte'],
  op:    [2, null, 'the ALU\'s other addend, beside B: 0 A, 1 ~A, 2 B & ~A, 3 A & ~B'],
  logic: [1, null, '... with no carries: xor, -, and, or'],
  c1:    [1, null, 'carry in'],
  ct:    [1, null, '... or t, carry in'],
  ws:    [1, null, 'write the sum, else the shifter or m'],
  sh:    [1, null, 'the shifter\'s result'],
  srev:  [1, null, '... its operand reversed on the way in'],
  sleft: [1, null, '... and its result on the way out'],
  sfill: [1, null, '... filled with the sign'],
  mlo:   [2, null, 'the low byte of m: 0, 1 the byte on the bus, 2 the pc'],
  mhi:   [2, null, 'and the high byte'],
  late:  [1, null, 'the byte on the bus is the late port\'s'],
  cc:    [2, null, 't\'s condition: 0 byte 1\'s cond3, 1 byte 1\'s condimm5, 2 ccl'],
  ccl:   [4, null, '... {neg, cond3}'],
  iel:   [1, 0, 'ie takes the sum\'s bit 0'],
  pl:    [1, null, 'the next cycle has the product of A and B: its low half'],
  pu:    [1, null, '... its high half, unsigned'],
  ps:    [1, null, '... or signed'],
};
const rom = new Array(512).fill(null), note = new Array(512).fill('');

// --- the assembler ----------------------------------------------------------------
const RD = 'rd', RA = 'ra', RB = 'rb';      // byte 1's fields
const bits = (v, n) => [...Array(n).keys()].map((i) => (v >> i) & 1);
// A port address's bits from a literal, two a bit.
const lit2 = (v, n) => bits(v, n).reduce((s, b, i) => s | b << (2 * i), 0);
const rep2 = (code, n) => [...Array(n).keys()].reduce((s, i) => s | code << (2 * i), 0);

const readA = (a) => a === 'hold' ? { ah: 1 }
  : a === RD ? { ah: 0, a3: 0, af: 1, al: 0 } : a === RA ? { ah: 0, a3: 0, af: 1, al: 7 }
  : { ah: 0, a3: a >> 3, af: 0, al: a & 7 };
// B: a table's name; [table, opcode bit 0] for those two; 'imm10', the byte
// on the bus; 'irq'; or an address, from K or breg.
const readB = (b) => {
  if (b === 'hold') return { bh: 1 };
  const at = (row, x) => ({ bh: 0, b8: 0, br: lit2(row, 3), bx: x });
  if (b === 'imm10') return { bh: 0, b8: 1, br: rep2(2, 3), bx: rep2(2, 5) };
  if (b === 'irq') return at(ROW.irq, rep2(3, 5) & ~15);
  if (Array.isArray(b)) return at(ROW[b[0]], rep2(2, 5) & ~63 | b[1] << 4);
  if (typeof b === 'string') return at(ROW[b], rep2(2, 5));
  return at(b >> 5, lit2(b & 31, 5));
};
const nameW = (w) => w === RD ? { w3: 0, wk: rep2(2, 3), w2: 0 } : w === RA ? { w3: 0, wk: rep2(3, 3), w2: 0 }
  : w === RB ? { w3: 0, wk: 0, w2: 1 }
  : { w3: w >> 3, wk: lit2(w & 7, 3), w2: 0 };
const readC = (c) => c === 'hold' ? { ch: 1 } : c === 'bus' ? { ch: 0, cb: 1 } : { ch: 0, cb: 0, ...nameW(c) };

const ALU = {
  add: { op: 0, logic: 0, c1: 0, ct: 0, ws: 1 }, rsb: { op: 1, logic: 0, c1: 1, ct: 0, ws: 1 },
  xor: { op: 0, logic: 1, ws: 1 }, and: { op: 2, logic: 1, ws: 1 }, or: { op: 3, logic: 1, ws: 1 },
  add1: { op: 0, logic: 0, c1: 1, ct: 0, ws: 1 }, addt: { op: 0, logic: 0, c1: 0, ct: 1, ws: 1 },
  shl: { ws: 0, sh: 1, srev: 1, sleft: 1, sfill: 0, mlo: 0, mhi: 0 },
  lsr: { ws: 0, sh: 1, srev: 0, sleft: 0, sfill: 0, mlo: 0, mhi: 0 },
  asr: { ws: 0, sh: 1, srev: 0, sleft: 0, sfill: 1, mlo: 0, mhi: 0 },
  rev: { ws: 0, sh: 1, srev: 1, sleft: 0, sfill: 0, mlo: 0, mhi: 0 },
  prod: { ws: 0, sh: 0, mlo: 0, mhi: 0 },
  bus: { ws: 0, sh: 0, mlo: 1, mhi: 1 }, zext: { ws: 0, sh: 0, mlo: 1, mhi: 0 }, pc: { ws: 0, sh: 0, mlo: 2, mhi: 2 },
};
const COND = { eq: 4, ne: 5, lo: 1, hs: 9 };   // hs: not lo.  B - A borrows on lo

// w(where, what, text): a word.  `what' has fields by name, and these: A, B
// and C the reads; W [register, value of ALU, lanes] a write; alu a sum with
// no write; t the condition t takes; to the next word, by name.
const at = new Map();          // name -> address
const uses = [];               // [address, name]
let free = 511;                // word 256 is reset's and 511 a taken interrupt's
const word = (addr, what, text) => {
  const { A, B, C, W, alu, t, to, ...rest } = what;
  const f = {};
  const set = (o) => { for (const [k, v] of Object.entries(o)) {
    if (!(k in FIELDS)) throw new Error(`no field ${k}`);
    if (f[k] !== undefined && f[k] !== v) throw new Error(`${text}: ${k} is ${f[k]} and ${v}`);
    f[k] = v;
  } };
  if (A !== undefined) set(readA(A));
  if (B !== undefined) set(readB(B));
  if (C !== undefined) set(readC(C));
  if (W) { set(nameW(W[0])); set(ALU[W[1]]); const l = W[2] ?? 'both'; set({ wlo: l !== 'hi' ? 1 : 0, whi: l !== 'lo' ? 1 : 0 }); }
  if (alu) { const { ws, ...o } = ALU[alu]; set(o); }
  if (t) set(t === 'field' ? { cc: 0 } : t === 'table' ? { cc: 1 } : { cc: 2, ccl: COND[t] });
  set(rest);
  if (f.we) { f.hi ??= 0; f.full ??= 0; }
  if (f.disp) f.brt ??= 0;
  if (f.wlo || f.whi) f.late ??= 0;
  if (f.fetch || f.disp) { if (f.late) throw new Error(`${text}: a late byte is no instruction's`); f.late = 0; }
  for (const [k, [, idle]] of Object.entries(FIELDS)) if (f[k] === undefined && idle !== null) f[k] = idle;
  if (rom[addr]) throw new Error(`word ${addr} is taken`);
  rom[addr] = f; note[addr] = text;
  if (to !== undefined) uses.push([addr, to]);
  else if (!f.disp || f.brt) throw new Error(`${text}: goes nowhere`);
};
// A named word, wherever; or `pair', two words, the second for next[0] set.
const place = (name) => { while (rom[free] || reserved.has(free)) free--; at.set(name, free); return free; };
const reserved = new Set([256, 511]);
const u = (name, what, text) => {
  if (at.has(name)) throw new Error(`word ${name} twice`);
  word(place(name), what, text ?? name);
};
let pairs = 258;
const pair = (name, zero, one) => {       // name is the even word, name' the odd
  at.set(name, pairs); at.set(`${name}'`, pairs + 1);
  reserved.add(pairs); reserved.add(pairs + 1);
  word(pairs, zero[0], zero[1] ?? name); word(pairs + 1, one[0], one[1] ?? `${name}'`);
  pairs += 2;
};

// --- the routines -------------------------------------------------------------------
u('D', { disp: 1 }, 'the next opcode is on the bus');

// THE ALU'S LAST WORDS.  The write and the next dispatch are one cycle.
for (const op of ['add', 'rsb', 'xor', 'or', 'and', 'shl', 'lsr', 'asr'])
  u(`x.${op}`, { W: [RD, op], disp: 1 }, `rd = ${op}(A, B)`);
// A three-byte form's second byte: imm10's table is read as it arrives.
for (const op of ['add', 'rsb', 'xor', 'or', 'and', 'shl', 'lsr', 'asr'])
  u(`i.${op}`, { fetch: 1, A: 'hold', B: 'imm10', to: `x.${op}` }, `byte 2, then ${op}`);

// THE PRODUCTS: rtl/mul.sv's registers take one half of A * B, and the next
// word writes it.  Three cycles, and four with an imm10.
u('x.mul', { W: [RD, 'prod'], disp: 1 }, 'rd = the product');
for (const [n, half] of [['mul', 'pl'], ['mulhu', 'pu'], ['mulhs', 'ps']])
  u(`f.${n}`, { pl: 0, pu: 0, ps: 0, [half]: 1, to: 'x.mul' }, `${n}: the product`);
u('i.mul', { fetch: 1, A: 'hold', B: 'imm10', to: 'f.mul' }, 'byte 2, then mul');

// iseq, isset and ishi: the flag, then the flag as a carry into 0 + 0.
u('x.t', { W: [RD, 'addt'], disp: 1 }, 'rd = t');
for (const [n, alu, t] of [['iseq', 'rsb', 'eq'], ['isset', 'and', 'ne'], ['ishi', 'rsb', 'lo']])
  u(`f.${n}`, { alu, t, A: ZERO, B: K(0), to: 'x.t' }, `t = ${n}`);
u('i.iseq', { fetch: 1, A: 'hold', B: 'imm10', to: 'f.iseq' }, 'byte 2, then iseq');

// movhi: rd's low byte is ra's, and the high byte rb's low.  Only A reaches
// the shifter, and by the time rb gets there rd may be ra: so ra goes by way
// of ra ^ rb, and rb stays in port B's flops throughout.
u('i.movhi', { fetch: 1, A: 'hold', B: 'imm10', to: 'movhi' }, 'byte 2, then movhi');
u('movhi', { W: [TMP, 'xor'], B: 'hold', to: 'movhi2' }, 'tmp = ra ^ rb');
u('movhi2', { A: TMP, B: 'hold', to: 'movhi3' });
u('movhi3', { W: [RD, 'xor', 'lo'], A: ZERO, B: 'hold', to: 'movhi4' }, 'rd.lo = tmp ^ rb');
u('movhi4', { W: [TMP, 'or'], to: 'movhi5' }, 'tmp = rb');
u('movhi5', { A: TMP, B: K(8), to: 'movhi6' });
u('movhi6', { W: [RD, 'shl', 'hi'], disp: 1 }, 'rd.hi = tmp << 8');

// The unary pairs share an opcode, and byte 1 says which.
u('un32', { cj: 5, A: 'hold', B: K(8), to: 'bitrev' }, 'bitrev or sxt8?');
pair('bitrev', [{ A: 'hold', B: K(0), to: 'x.rev' }], [{ W: [TMP, 'shl'], to: 'sxt8b' }, 'sxt8: tmp = ra << 8']);
u('x.rev', { W: [RD, 'rev'], disp: 1 }, 'rd = ra reversed');
u('sxt8b', { A: TMP, B: K(8), to: 'x.asr' });

// clz: double until a one falls out.  popcount: double until nothing is
// left, adding what falls out.  Two and three cycles a bit.
u('un33', { cj: 6, A: 'hold', B: K(0), to: 'clz' }, 'clz or popcount?');
pair('clz', [{ W: [TMP, 'add'], t: 'eq', A: ZERO, B: K(-1), to: 'clz2' }, 'clz: tmp = ra, and is it 0?'],
            [{ W: [TMP, 'add'], A: ZERO, B: K(0), to: 'pop2' }, 'popcount: tmp = ra']);
u('clz2', { W: [CNT, 'add'], cj: 1, A: TMP, B: breg(TMP), to: 'clz3' }, 'cnt = -1');
pair('clz3', [{ W: [TMP, 'add'], t: 'hs', A: CNT, B: K(1), to: 'clz4' }, 'tmp += tmp, t = its carry'],
             [{ A: ZERO, B: K(16), to: 'x.add' }, 'clz of 0 is 16']);
u('clz4', { W: [CNT, 'add'], cj: 1, A: TMP, B: breg(TMP), to: 'clz5' }, 'cnt += 1');
pair('clz5', [{ W: [TMP, 'add'], t: 'hs', A: CNT, B: K(1), to: 'clz4' }, 'tmp += tmp, t = its carry'],
             [{ A: CNT, B: K(0), to: 'x.add' }, 'a one fell out: rd = cnt']);
u('pop2', { W: [CNT, 'add'], A: TMP, B: breg(TMP), to: 'pop3' }, 'cnt = 0');
pair('pop3', [{ W: [TMP, 'add'], t: 'hs', A: CNT, B: K(0), to: 'pop4' }, 'tmp += tmp, t = its carry'],
             [{ A: CNT, B: K(0), to: 'x.add' }, 'none left: rd = cnt']);
u('pop4', { W: [CNT, 'addt'], A: TMP, B: K(0), to: 'pop5' }, 'cnt += t');
u('pop5', { alu: 'add', t: 'eq', A: TMP, B: breg(TMP), to: 'pop6' }, 'is tmp 0?');
u('pop6', { cj: 1, A: TMP, B: breg(TMP), to: 'pop3' });

// JUMPS.  A target from the instruction goes into tmp a byte at a time.
u('j.2', { fetch: 1, W: [TMP, 'bus', 'hi'], to: 'j.3' }, "the target's high byte");
u('j.3', { A: TMP, B: K(0), to: 'j.go' });
u('j.go', { alu: 'add', asel: 1, to: 'D' }, 'to A + B');
u('c.2', { fetch: 1, W: [TMP, 'bus', 'hi'], to: 'c.3' }, "the target's high byte");
u('c.3', { A: TMP, B: K(0), to: 'c.go' });
u('c.go', { W: [LR, 'pc'], ...ALU.add, ws: 0, asel: 1, to: 'D' }, 'lr = pc; to A + B');

// CONDITIONAL BRANCHES: the verdict as the displacement arrives, and then the
// next opcode is on the bus: dispatch it, or go to the target.
for (const [n, alu, t] of [['br', 'rsb', 'field'], ['bri', 'rsb', 'table'], ['brclr', 'and', 'eq'], ['brset', 'and', 'ne']])
  u(n, { fetch: 1, dl: 1, alu, t, to: 'br.go' }, `the displacement, and ${n}'s verdict`);
u('br.go', { disp: 1, brt: 1, to: 'D' }, 'dispatch, or to the target');

// LOADS: an address a cycle, A + B and then A + B + 1, and the bytes straight
// into the register.  With `late' - blit mode - they come a cycle later.
const DATA = { asel: 1, data: 1 };
const HOLD = { A: 'hold', B: 'hold' };
u('ld', { alu: 'add', ...DATA, ...HOLD, cj: 2, to: 'ld.2' }, 'the address');
pair('ld.2', [{ W: [RD, 'bus', 'lo'], ...ALU.add1, ws: 0, ...DATA, to: 'ld.3' }, 'the low byte, and the next address'],
             [{ alu: 'add1', ...DATA, to: 'ld.l3' }, 'late: the next address']);
u('ld.3', { W: [RD, 'bus', 'hi'], to: 'D' }, 'the high byte, and the pc goes out');
u('ld.l3', { late: 1, W: [RD, 'bus', 'lo'], to: 'ld.l4' }, 'late: the low byte');
u('ld.l4', { late: 1, W: [RD, 'bus', 'hi'], disp: 0, to: 'D' }, 'late: the high byte');
u('ld8', { alu: 'add', ...DATA, cj: 2, to: 'ld8.2' }, 'the address');
pair('ld8.2', [{ W: [RD, 'zext'], to: 'D' }, 'the byte'], [{ to: 'ld8.l3' }, 'late: wait for it']);
u('ld8.l3', { late: 1, W: [RD, 'zext'], to: 'D' }, 'late: the byte');
u('i.ld', { fetch: 1, A: 'hold', B: 'imm10', to: 'ld' }, 'byte 2, then ld');
u('i.ld8', { fetch: 1, A: 'hold', B: 'imm10', to: 'ld8' }, 'byte 2, then ld8');

// STORES, the byte from port C, which holds.
u('st', { alu: 'add', ...DATA, we: 1, full: 1, ...HOLD, C: 'hold', to: 'st.2' }, 'the low byte');
u('st.2', { alu: 'add1', ...DATA, we: 1, hi: 1, to: 'st.3' }, 'the high byte');
u('st.3', { to: 'D' }, 'the pc goes out');
u('st8', { alu: 'add', ...DATA, we: 1, to: 'st.3' }, 'the byte');
u('i.st', { fetch: 1, A: 'hold', C: 'hold', B: 'imm10', to: 'st' }, 'byte 2, then st');
u('i.st8', { fetch: 1, A: 'hold', C: 'hold', B: 'imm10', to: 'st8' }, 'byte 2, then st8');

// THE BLOCK MOVES.  Port A holds the pointer from the entry word on, whatever
// is written to its register, and each word's offset comes from B.  The
// registers go in the order of byte 1's fields from its low end - rd's, ra's,
// {its top two bits, opcode bit 0} - which for push is the last first.
const FIELD = [RD, RA, RB];
const chains = new Map();
const moves = (kind, n, ptr, first) => {
  const name = `mv.${kind}${n}`;
  if (chains.has(name)) return name;
  chains.set(name, true);
  const off = (i) => K(first + 2 * i), end = K(kind === 'push' ? -2 * n : 2 * n);
  const loads = kind === 'pop' || kind === 'ldm';
  const lates = kind === 'ldm';
  for (let i = 0; i < n; i++) {
    const last = i === n - 1, r = FIELD[i];
    const here = `${name}${i ? `+${i}` : ''}`, then = last ? `${name}.end` : `${name}+${i + 1}`;
    if (loads && !lates) {
      if (i === 0) u(here, { alu: 'add', ...DATA, ...HOLD, to: `${here}l` }, `${name}: the address`);
      u(`${here}l`, { W: [r, 'bus', 'lo'], ...ALU.add1, ws: 0, ...DATA, A: 'hold', B: last ? end : off(i + 1), to: `${here}h` },
        `${name}: a low byte, the next address`);
      u(`${here}h`, { W: [r, 'bus', 'hi'], A: 'hold', B: 'hold', ...(last ? {} : { ...ALU.add, ws: 0, ...DATA }), to: last ? `${name}.end` : `${then}l` },
        `${name}: a high byte`);
    } else if (!loads) {
      u(here, { alu: 'add', ...DATA, we: 1, full: 1, ...HOLD, C: 'hold', to: `${here}h` }, `${name}: a low byte`);
      u(`${here}h`, { alu: 'add1', ...DATA, we: 1, hi: 1, A: 'hold', B: last ? end : off(i + 1), ...(last ? {} : { C: FIELD[i + 1] }), to: last ? `${name}.pc` : then },
        `${name}: a high byte`);
    }
  }
  if (!loads) u(`${name}.pc`, { ...HOLD, to: `${name}.end` }, `${name}: the pc goes out`);
  if (lates) {
    // ldm has both kinds, on time and late, and parts after its first address.
    const bytes = 2 * n;
    const step = (k, late) => {           // the word in which address k is out: k 0 the first
      const cap = k - 1 - (late ? 1 : 0); // the byte it captures
      const w = { A: 'hold' };
      if (k < bytes) Object.assign(w, k & 1 ? { ...ALU.add1, ws: 0 } : { ...ALU.add, ws: 0 }, DATA);
      w.B = k >= bytes - 1 ? end : k & 1 ? off((k + 1) / 2) : 'hold';
      if (cap >= 0) { w.W = [FIELD[cap >> 1], 'bus', cap & 1 ? 'hi' : 'lo']; if (late) w.late = 1; }
      else delete w.ws;
      return [w, cap];
    };
    const total = (late) => bytes + (late ? 2 : 1);
    const nameOf = (k, late) => k === 1 ? `${name}+m${late ? "'" : ''}` : k === total(late) ? `${name}.end` : `${name}.${late ? 'l' : 'o'}${k}`;
    const text = (cap, late) => `${name}: ${late ? 'late: ' : ''}${cap < 0 ? 'the next address' : `byte ${cap}`}`;
    const [w0] = step(0, false);
    u(name, { ...w0, cj: 2, to: `${name}+m` }, `${name}: the address`);
    const one = (k, late) => { const [w, cap] = step(k, late); return [{ ...w, to: nameOf(k + 1, late) }, text(cap, late)]; };
    pair(`${name}+m`, one(1, false), one(1, true));
    for (const late of [false, true]) for (let k = 2; k < total(late); k++) u(nameOf(k, late), ...one(k, late));
  }
  u(`${name}.end`, { W: [ptr, 'add'], disp: 1 }, `${name}: the pointer`);
  return name;
};

// THE EXCEPTIONS.  The shadows are the words of memory at [cpu.io] shadow_sp
// and the rest, and nowhere else.  The vector waits in tmp.
u('exc', { W: [TMP, 'add'], to: 'exc.1' }, 'tmp = the vector');
u('exc.1', { A: ZERO, B: K(IO.shadow_sp), C: SP, to: 'exc.2' });
u('exc.2', { alu: 'add', ...DATA, we: 1, full: 1, iel: 1, ...HOLD, C: 'hold', to: 'exc.3' }, 'shadow_sp = sp; ie = 0');
u('exc.3', { alu: 'add1', ...DATA, we: 1, hi: 1, A: 'hold', B: K(IO.shadow_lr), C: LR, to: 'exc.4' });
u('exc.4', { alu: 'add', ...DATA, we: 1, full: 1, ...HOLD, C: 'hold', to: 'exc.5' }, 'shadow_lr = lr');
u('exc.5', { alu: 'add1', ...DATA, we: 1, hi: 1, A: 'hold', B: K(IO.shadow_isp), to: 'exc.6' });
u('exc.6', { W: [LR, 'pc'], ...ALU.add, ws: 0, ...DATA, ...HOLD, to: 'exc.7' }, 'lr = pc; shadow_isp\'s address');
u('exc.7', { W: [SP, 'bus', 'lo'], ...ALU.add1, ws: 0, ...DATA, A: TMP, B: K(0), to: 'exc.8' }, 'sp = shadow_isp');
u('exc.8', { W: [SP, 'bus', 'hi'], ...ALU.add, ws: 0, asel: 1, to: 'D' }, 'to the vector');
// A taken interrupt or guard trap, in place of a dispatch: ROM word 511.
word(511, { cj: 4, A: ZERO, B: 'irq', to: 'irq' }, 'an interrupt or a guard trap');
pair('irq', [{ W: [TMP, 'add'], to: 'exc.1' }, 'tmp = the line\'s vector'],
            [{ A: ZERO, B: K(V.io_guard), to: 'exc' }, 'a guard trap']);

u('rti', { W: [TMP, 'add'], to: 'rti.1' }, 'tmp = lr');
u('rti.1', { A: ZERO, B: K(IO.shadow_isp), C: SP, to: 'rti.2' });
u('rti.2', { alu: 'add', ...DATA, we: 1, full: 1, ...HOLD, C: 'hold', to: 'rti.3' }, 'shadow_isp = sp');
u('rti.3', { alu: 'add1', ...DATA, we: 1, hi: 1, A: 'hold', B: K(IO.shadow_sp), to: 'rti.4' });
u('rti.4', { alu: 'add', ...DATA, ...HOLD, to: 'rti.5' });
u('rti.5', { W: [SP, 'bus', 'lo'], ...ALU.add1, ws: 0, ...DATA, A: 'hold', B: K(IO.shadow_lr), to: 'rti.6' }, 'sp = shadow_sp');
u('rti.6', { W: [SP, 'bus', 'hi'], ...ALU.add, ws: 0, ...DATA, ...HOLD, to: 'rti.7' });
u('rti.7', { W: [LR, 'bus', 'lo'], ...ALU.add1, ws: 0, ...DATA, A: TMP, B: K(0), to: 'rti.8' }, 'lr = shadow_lr');
u('rti.8', { W: [LR, 'bus', 'hi'], ...ALU.add, ws: 0, asel: 1, A: ZERO, B: K(1), to: 'ie.d' }, 'to tmp');
u('ie.d', { alu: 'add', iel: 1, disp: 1 }, 'ie = the sum\'s bit 0');
u('cli', { alu: 'add', iel: 1, cj: 7, A: ZERO, to: 'cli.2' }, 'ie = 0, and what was it?');
pair('cli.2', [{ A: 'hold', B: K(0), to: 'x.or.5' }], [{ A: 'hold', B: K(1), to: 'x.or.5' }]);

u('halt', { halt: 1, to: 'halt' }, 'halted');
u('trap', { trap: 1, to: 'trap' }, 'an opcode with no instruction');

// RESET, word 256, runs once the reset is over; the pc is 0.  With `boot',
// store a byte every eight cycles at 0, 1, 2...: the one numbered n at the
// edge that ends cycle 8n + 5, this word's being cycle 0.  The system
// supplies the byte.
word(256, { cj: 3, to: 'rst' }, 'out of reset');
pair('rst', [{ disp: 1 }, 'the opcode at 0 is on the bus'], [{ to: 'boot2' }]);
for (let i = 2; i < 5; i++) u(`boot${i}`, { to: `boot${i + 1}` });
u('boot5', { we: 1, to: 'boot6' }, 'store a byte at the pc');
u('boot6', { fetch: 1, to: 'boot7' }, 'the next address');
u('boot7', { to: 'boot8' });
u('boot8', { to: "rst'" });

// --- the entry words ------------------------------------------------------------------
// One an opcode, from the spec's own words for what it does.  The cycle an
// entry word runs in is byte 1's, on the bus: a register it names is read off
// the bus.  A one-byte form's registers are the word's.
const ALUOF = [[/^R\[d\] = R\[a\] \+/, 'add'], [/^R\[d\] = (R\[b\]|imm) - R\[a\]/, 'rsb'], [/^R\[d\] = R\[a\] \^/, 'xor'],
  [/^R\[d\] = R\[a\] \|/, 'or'], [/^R\[d\] = R\[a\] & \(?(R|imm)/, 'and'], [/^R\[d\] = imm$/, 'or'],
  [/^R\[d\] = shl/, 'shl'], [/^R\[d\] = lsr/, 'lsr'], [/^R\[d\] = asr/, 'asr'],
  [/^R\[d\] = R\[a\] == /, 'iseq'], [/^R\[d\] = \(R\[a\] & mask\) != 0/, 'isset'], [/^R\[d\] = R\[a\] > R\[b\]/, 'ishi'],
  [/^R\[d\] = \(\(/, 'movhi'],
  [/^R\[d\] = R\[a\] \*/, 'mul'], [/^R\[d\] = mulhu/, 'mulhu'], [/^R\[d\] = mulhs/, 'mulhs']];
// Those with a word between the entry's and the last: a flag's, or a product's.
const TWO = new Set(['iseq', 'isset', 'ishi', 'mul', 'mulhu', 'mulhs']);
const tableOf = (d, op) => {
  const ty = Object.values(d.form.fields ?? {}).map((f) => f.split(':')[1].replace(/\[.*$/, '')).find((x) => x !== 'off8' && x !== 'cond3');
  if (ty === 'reg') return ['regs', op & 1];
  if (ty === 'imm3' || ty === 'shift3') return ['imm3', op & 1];
  if (ty in ROW) return ty;
  if (ty === 'imm10') return 'imm10';
  throw new Error(`${d.insn.mnemonic}/${d.form.name}: no table for ${ty}`);
};
const field1 = (d, name) => {          // where byte 1 keeps operand `name': rd's place or ra's
  const b1 = d.form.encoding.replace(/_/g, '').split(/\s+/)[1];
  if (b1.slice(5) === name.repeat(3)) return RD;
  if (b1.slice(2, 5) === name.repeat(3)) return RA;
  throw new Error(`${d.insn.mnemonic}/${d.form.name}: ${name} is not a field of byte 1`);
};
// The register operand of a one-byte form: decode gives its number.
const E = (op, what, text) => word(op, { irl: 1, ...what }, text);
const trapped = [];
for (let op = 0; op < 256; op++) {
  let d = null;
  for (let b1 = 0; b1 < 256 && !d; b1++) d = decode(dec, [op, b1, 0], 0);
  if (!d) { E(op, { to: 'trap' }, 'trap'); trapped.push(op); continue; }
  const sem = d.insn.semantics ?? '', n = d.nbytes, text = `${d.insn.mnemonic}/${d.form.name ?? ''}`;
  const f1 = n > 1 ? { fetch: 1 } : {};
  const regOf = (name) => n === 1 ? d.ops[name] : field1(d, name);
  if (sem === '') { E(op, { disp: 1 }, text); continue; }
  if (sem === 'halted = 1') { E(op, { to: 'halt' }, text); continue; }
  if (sem.startsWith('shadow_lr = lr;')) { E(op, { A: ZERO, B: K(V.brk), to: 'exc' }, text); continue; }
  if (sem.startsWith('pc = lr; lr = shadow_lr')) { E(op, { A: LR, B: K(0), to: 'rti' }, text); continue; }
  if (sem === 'ie = r5 & 1') { E(op, { A: R5, B: K(0), to: 'ie.d' }, text); continue; }
  if (sem === 'r5 = ie; ie = 0') { E(op, { A: ZERO, B: K(0), to: 'cli' }, text); continue; }
  if (sem === 'pc = target' || sem === 'lr = pc; pc = target') {
    E(op, { ...f1, W: [TMP, 'bus', 'lo'], to: sem[0] === 'p' ? 'j.2' : 'c.2' }, text); continue;
  }
  if (sem === 'pc = lr') { E(op, { A: LR, B: K(0), to: 'j.go' }, text); continue; }
  if (sem === 'pc = R[a]' || sem === 'lr = pc; pc = R[a]') {
    E(op, { ...f1, A: regOf('a'), B: K(0), to: sem[0] === 'p' ? 'j.go' : 'c.go' }, text); continue;
  }
  if (sem.startsWith('if (')) {
    const imm = /k\.imm/.test(sem), mask = /mask/.test(sem);
    // test(cond, a, b) is of b - a here with a on port B: br's fields are laid
    // out for that; a constant's cond is adjusted for it by byte 1's table.
    E(op, { ...f1, A: imm || mask ? RD : RA, B: tableOf(d, op), to: imm ? 'bri' : !mask ? 'br' : / == 0/.test(sem) ? 'brclr' : 'brset' }, text);
    continue;
  }
  const mem = /^R\[d\] = M16/.test(sem) ? 'ld' : /^R\[d\] = M8/.test(sem) ? 'ld8' : /^M16/.test(sem) ? 'st' : /^M8/.test(sem) ? 'st8' : null;
  if (mem) {
    const store = mem.startsWith('st'), data = store ? 's' : 'd';
    if (n === 1) {
      const C = store ? { C: d.ops[data] } : {};
      E(op, { A: d.ops.a, B: K(d.ops.off), ...C, to: store ? mem : `${mem}.r${d.ops.d}` }, text);
      if (!store && !at.has(`${mem}.r${d.ops.d}`)) oneLoad(mem, d.ops.d);
      continue;
    }
    if (d.form.name === 'reg_off5') {   // one register, rd's field: the base and the destination
      E(op, { ...f1, A: RD, B: tableOf(d, op), to: mem }, text);
      continue;
    }
    if (field1(d, data) !== RD || field1(d, 'a') !== RA) throw new Error(`${text}: fields`);
    const B = tableOf(d, op), C = store ? { C: 'bus' } : {};
    E(op, { ...f1, A: RA, ...(B === 'imm10' ? {} : { B }), ...C, to: B === 'imm10' ? `i.${mem}` : mem }, text);
    continue;
  }
  if (sem.startsWith('base = ')) {
    const ptr = reg(/^base = (\w+)/.exec(sem)[1]), k = d.insn.operands.length;
    const kind = /M16\[base[^\]]*\] = R/.test(sem) ? (/= base - \d/.test(sem) ? 'push' : 'stm') : ptr === SP ? 'pop' : 'ldm';
    const first = kind === 'push' ? -2 * k : 0;
    if (n === 1) {                       // one register, the word's own
      const r = d.ops.a;
      if (kind === 'push') E(op, { A: ptr, B: K(-2), C: r, to: moves('push', 1, ptr, -2) }, text);
      else { E(op, { A: ptr, B: K(0), to: `pop.r${r}` }, text); onePop(r); }
      continue;
    }
    E(op, { ...f1, A: ptr, B: K(first), ...(kind === 'push' || kind === 'stm' ? { C: 'bus' } : {}),
            to: moves(kind, k, ptr, first) }, text);
    continue;
  }
  if (/bitrev|sxt8/.test(sem)) { E(op, { ...f1, A: RA, to: 'un32' }, 'bitrev, sxt8'); continue; }
  if (/clz|popcount/.test(sem)) { E(op, { ...f1, A: RA, to: 'un33' }, 'clz, popcount'); continue; }
  if (d.form.name === 'reg_imm16') {
    const r = op & 7;
    E(op, { ...f1, W: [r, 'bus', 'lo'], to: `mov16.${r}` }, text);
    u(`mov16.${r}`, { fetch: 1, W: [r, 'bus', 'hi'], to: 'D' }, 'byte 2');
    continue;
  }
  const alu = ALUOF.find(([re]) => re.test(sem))?.[1];
  if (!alu) throw new Error(`${text}: ${sem}: nothing implements it`);
  const mov = sem === 'R[d] = imm';
  if (n === 1) {
    const r = d.ops.d, B = d.ops.b !== undefined ? breg(d.ops.b) : K(d.ops.imm);
    E(op, { A: mov ? ZERO : d.ops.a, B, to: `x.${alu}.${r}` }, text);
    if (!at.has(`x.${alu}.${r}`)) u(`x.${alu}.${r}`, { W: [r, alu], disp: 1 }, `r${r} = ${alu}(A, B)`);
    continue;
  }
  // Two-register forms with a table of 32 name one register, rd's: both.
  const B = tableOf(d, op), a = mov ? ZERO : /iiiiiddd$/.test(d.form.encoding.replace(/_/g, '')) ? RD : field1(d, 'a');
  E(op, { ...f1, A: a, ...(B === 'imm10' ? {} : { B }), to: B === 'imm10' ? `i.${alu}` : alu === 'movhi' ? 'movhi' : TWO.has(alu) ? `f.${alu}` : `x.${alu}` }, text);
}
if (!at.has('x.or.5')) u('x.or.5', { W: [R5, 'or'], disp: 1 }, 'r5 = A | B');

// Loads into a register the opcode names.
function oneLoad(mem, r) { loadInto(`${mem}.r${r}`, mem, r); }
function loadInto(name, mem, r) {
  if (mem === 'ld') {
    u(name, { alu: 'add', ...DATA, ...HOLD, cj: 2, to: `${name}2` }, `${name}: the address`);
    pair(`${name}2`, [{ W: [r, 'bus', 'lo'], ...ALU.add1, ws: 0, ...DATA, to: `${name}3` }],
                     [{ alu: 'add1', ...DATA, to: `${name}l3` }]);
    u(`${name}3`, { W: [r, 'bus', 'hi'], to: 'D' });
    u(`${name}l3`, { late: 1, W: [r, 'bus', 'lo'], to: `${name}l4` });
    u(`${name}l4`, { late: 1, W: [r, 'bus', 'hi'], to: 'D' });
  } else {
    u(name, { alu: 'add', ...DATA, cj: 2, to: `${name}2` }, `${name}: the address`);
    pair(`${name}2`, [{ W: [r, 'zext'], to: 'D' }], [{ to: `${name}l3` }]);
    u(`${name}l3`, { late: 1, W: [r, 'zext'], to: 'D' });
  }
}
function onePop(r) {
  if (at.has(`pop.r${r}`)) return;
  u(`pop.r${r}`, { alu: 'add', ...DATA, ...HOLD, to: `pop.r${r}l` }, `pop r${r}: the address`);
  u(`pop.r${r}l`, { W: [r, 'bus', 'lo'], ...ALU.add1, ws: 0, ...DATA, A: 'hold', B: K(2), to: `pop.r${r}h` });
  u(`pop.r${r}h`, { W: [r, 'bus', 'hi'], A: 'hold', B: 'hold', to: 'mv.pop1.end' });
}

for (const [a, name] of uses) {
  if (!at.has(name)) throw new Error(`${note[a]}: no word ${name}`);
  const f = rom[a];
  f.next = at.get(name) & 255;
  if (f.cj && (f.next & 1)) throw new Error(`${note[a]}: a conditional next that is odd`);
}

// NO PRODUCT BUT THE ONE ASKED FOR.  What is written is the sum, or the OR of
// everything else, the product too, so the word before one that writes, and
// not the sum, has all three halves 0.  After a dispatch that may be any
// opcode's entry word.  Everywhere else they are x, for the columns' sake.
rom.forEach((f) => {
  if (!f || f.pl !== undefined) return;
  const then = f.next === undefined ? [] : [256 | f.next, ...(f.cj ? [256 | f.next | 1] : [])];
  if (f.disp || f.halt || then.some((a) => (rom[a].wlo || rom[a].whi) && !rom[a].ws)) f.pl = f.pu = f.ps = 0;
});

// A SECOND BYTE IS A SUM WITH CARRY IN, and nothing else with a data address
// is: rtl/micro/cpu.sv tells the two apart by it.
rom.forEach((f, a) => {
  if (f?.data && (f.logic !== 0 || f.ct !== 0 || f.op !== 0 || f.c1 === undefined)) throw new Error(`${note[a]}: an address that is not A + B or A + B + 1`);
});

// --- what it costs ------------------------------------------------------------------
// THE CYCLES OF AN INSTRUCTION, from its dispatch to the next one's, are the
// words it runs.  A conditional next is decided by `when': bit c is set if
// condition c, cj's number, holds - blit mode, a branch taken, byte 1's bits
// - and clz and popcount go round their loops as t says each time, which
// `cost' works out from the operand.  `caps' is the cycles after the dispatch
// in which each byte loaded is captured, and `access' those in which a device
// sees each byte's access: a load's as it arrives, a store's as it goes out.
const walk = (from, when, ts = null) => {
  let a = from, n = 0;
  const caps = [], access = [];
  for (;;) {
    const f = rom[a];
    if (++n > 200) throw new Error(`word ${from}: does not end`);
    if ((f.wlo || f.whi) && f.mlo === 1 && !f.fetch) caps.push(n);
    if (f.data) access.push(f.we ? n : n + 1);
    const t = ts ? ts(a) : when >> 1 & 1;
    if (f.halt || f.trap || (f.disp && !(f.brt && t))) return { n, caps, access };
    a = 256 | f.next | (f.cj === 1 ? t : when >> f.cj & 1);
  }
};
const memo = new Map();
const cost = (op, b1, { blit = false, taken = false, value = 0 } = {}) => {
  const when = (blit ? 4 : 0) | (taken ? 2 : 0) | (b1 >> 6 & 1) << 5 | (b1 >> 7 & 1) << 6;
  const key = rom[op].next === (at.get('un33') & 255) ? `${when}/${value}` : op << 8 | when;
  let c = memo.get(key);
  if (!c) {
    let ts = null;
    if (typeof key === 'string') {          // the loops: tmp doubled, and what t says of it
      let v = value, t = 0;
      const out = new Map([...at].map(([name, a]) => [a, name]));
      ts = (a) => {
        const was = t, name = out.get(a) ?? '';
        if (name === 'clz') t = v === 0 ? 1 : 0;
        else if (/^(clz[35]|pop3)$/.test(name)) { t = v >> 15; v = v << 1 & 0xffff; }
        else if (name === 'pop5') t = v === 0 ? 1 : 0;
        return was;
      };
    }
    memo.set(key, c = walk(op, when, ts));
  }
  return c;
};
const trapCost = (guard) => walk(511, guard ? 16 : 0).n;

return { FIELDS, rom, note, at, bram, breg: breg(0), ROW, cost, trapCost, traps: new Set(trapped) };
}
