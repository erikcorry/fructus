#!/usr/bin/env node
// =============================================================================
// sim.js - the fructus simulator
// =============================================================================
//
// Executes the `semantics` expressions in isa/fructus.toml against the decoder
// in decode.js.  Nothing about the machine is written here: the register width,
// the endianness, which register is sp, and what every instruction does are all
// read from the spec.  What IS written here is the meaning of the twenty-odd
// operators and builtins the semantics are written in.
//
// WHY THE SEMANTICS ARE A LANGUAGE AND NOT JAVASCRIPT.  Eval-ing them as JS
// would have cost nothing and worked immediately.  The reason not to is that
// the spec is meant to drive a hardware description too, and a semantics field
// full of JS is a semantics field that only ever drives JavaScript.  The
// language below is deliberately small enough to re-target: expressions over
// 16-bit values, a register file, two memory widths, no loops, no locals, no
// control flow but a single `if`.  Everything in it has an obvious translation
// to C and a fairly obvious one to Verilog.
//
// Usage:
//     node tools/sim.js <binary> [--pc N] [--sp N] [--trace] [--max N]
// =============================================================================

import { readFileSync } from 'node:fs';
import { loadSpec, nameIndex } from './isa.js';
import { buildDecoder, decode, render } from './decode.js';
import { microprogram } from './micro.js';

// =============================================================================
// The semantics language
// =============================================================================

const PUNCT = ['<<', '>>', '<=', '>=', '==', '!=', '&&', '||',
               '+', '-', '*', '/', '%', '&', '|', '^', '~', '!',
               '<', '>', '=', '(', ')', '[', ']', ',', ';', '?', ':', '.'];

function lex(src) {
  const ts = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c)) {
      const m = /^(0x[0-9a-fA-F]+|[0-9]+)/.exec(src.slice(i));
      ts.push({ t: 'num', v: Number(m[1]) }); i += m[1].length; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^\w+/.exec(src.slice(i));
      ts.push({ t: 'id', v: m[0] }); i += m[0].length; continue;
    }
    const p = PUNCT.find((q) => src.startsWith(q, i));
    if (!p) throw new Error(`semantics: unexpected character '${c}' in ${JSON.stringify(src)}`);
    ts.push({ t: p }); i += p.length;
  }
  ts.push({ t: 'end' });
  return ts;
}

// Recursive descent.  The precedence ladder is C's, minus the parts the
// semantics do not use.
function parse(src) {
  const ts = lex(src);
  let p = 0;
  const peek = () => ts[p];
  const at   = (t) => ts[p].t === t;
  const eat  = (t) => { if (!at(t)) throw new Error(`semantics: expected ${t}, got ${ts[p].t} in ${JSON.stringify(src)}`); return ts[p++]; };
  const opt  = (t) => at(t) ? (p++, true) : false;

  const binary = (next, ops) => () => {
    let l = next();
    for (;;) {
      const o = ops.find((x) => at(x));
      if (!o) return l;
      p++;
      l = { n: 'bin', op: o, l, r: next() };
    }
  };

  function primary() {
    if (opt('(')) { const e = expr(); eat(')'); return e; }
    if (at('-'))  { p++; return { n: 'un', op: '-', e: primary() }; }
    if (at('~'))  { p++; return { n: 'un', op: '~', e: primary() }; }
    if (at('!'))  { p++; return { n: 'un', op: '!', e: primary() }; }
    if (at('num')) return { n: 'num', v: ts[p++].v };
    if (at('id')) {
      const name = ts[p++].v;
      if (opt('[')) { const e = expr(); eat(']'); return { n: 'mem', space: name, addr: e }; }
      if (opt('(')) {
        const args = [];
        if (!at(')')) do { args.push(expr()); } while (opt(','));
        eat(')');
        return { n: 'call', fn: name, args };
      }
      if (opt('.')) return { n: 'part', name, part: eat('id').v };
      return { n: 'var', name };
    }
    throw new Error(`semantics: unexpected ${ts[p].t} in ${JSON.stringify(src)}`);
  }

  const mul   = binary(primary, ['*', '/', '%']);
  const add   = binary(mul,   ['+', '-']);
  const shift = binary(add,   ['<<', '>>']);
  const rel   = binary(shift, ['<=', '>=', '<', '>']);
  const eqty  = binary(rel,   ['==', '!=']);
  const band  = binary(eqty,  ['&']);
  const bxor  = binary(band,  ['^']);
  const bor   = binary(bxor,  ['|']);
  const land  = binary(bor,   ['&&']);
  const lor   = binary(land,  ['||']);

  function expr() {
    const c = lor();
    if (opt('?')) { const a = expr(); eat(':'); return { n: 'cond', c, a, b: expr() }; }
    return c;
  }

  function stmt() {
    if (at('id') && peek().v === 'if') {
      p++; eat('('); const c = expr(); eat(')');
      return { n: 'if', c, body: stmt() };
    }
    const target = primary();
    eat('=');
    return { n: 'set', target, value: expr() };
  }

  const body = [];
  for (;;) {
    while (opt(';')) {}
    if (at('end')) break;
    body.push(stmt());
  }
  eat('end');
  return body;
}

// Does this statement assign pc from an expression that mentions pc?  That is
// the whole test for "relative branch", and it reads the spec rather than
// repeating it - see the cost model under [cpu] in isa/fructus.toml.
const PC = 'pc';
function mentionsPc(n) {
  if (!n || typeof n !== 'object') return false;
  if (n.n === 'var') return n.name === PC;
  for (const k of ['l', 'r', 'e', 'c', 'a', 'b', 'addr', 'value', 'body', 'target'])
    if (mentionsPc(n[k])) return true;
  return (n.args ?? []).some(mentionsPc);
}
function isRelativeBranch(st) {
  if (st.n === 'if') return isRelativeBranch(st.body);
  return st.n === 'set' && st.target && st.target.n === 'var' && st.target.name === PC
      && mentionsPc(st.value);
}

// THE SEMANTICS ARE COMPILED, not walked: each instruction becomes a
// JavaScript function of the machine and its operands, made the first time
// it runs.  Walking the tree at every step was over a third of the
// simulator's time.  A number operand is read from `o', the decoded
// instruction's operands by slot - see slotOf - and a string one, a branch's
// condition, is put in as a constant, so there is a function for each
// condition; one for each set of operands was thousands of functions, each
// too cold for V8 to compile well.  The language stays
// what it was; this is only its JavaScript reading, and it has to read every
// construct exactly as walking it did:
//
//   - a name is, in order, pc, halted, ie, vector, a shadow, a register or
//     its alias, an operand, or a scratch value an earlier statement set;
//   - an assignment evaluates its value before its address, and && and ||
//     evaluate both sides - a memory read counts bus cycles and places a
//     guard's access, so the order of reads is visible;
//   - values are unbounded until they are stored: a register, the pc, a
//     shadow and a scratch value keep the low sixteen bits.
const SPECIAL = new Set(['pc', 'halted', 'ie', 'vector', 'shadow_sp', 'shadow_isp', 'shadow_lr']);
const lit = (v) => typeof v === 'number' ? `(${v})` : JSON.stringify(v);

function compileSemantics(body, ops, named, nregs, builtin, slotOf) {
  const scratch = new Set();
  const operand = (v, n) => typeof v === 'number' ? `o[${slotOf(n)}]` : lit(v);
  const name = (n) => {
    if (SPECIAL.has(n)) return n === 'halted' || n === 'ie' ? `(m.${n} ? 1 : 0)` : `m.${n}`;
    if (n in named) return `R[${named[n]}]`;
    if (n in ops)   return operand(ops[n], n);
    if (scratch.has(n)) return `t_${n}`;
    throw new Error(`semantics: unknown name '${n}'`);
  };
  const e = (x) => {
    switch (x.n) {
      case 'num':  return lit(x.v);
      case 'var':  return name(x.name);
      case 'part': return operand(ops[x.name][x.part], `${x.name}.${x.part}`);
      case 'mem':
        if (x.space === 'R')   return `R[${e(x.addr)} & ${nregs - 1}]`;
        if (x.space === 'M8')  return `m.rd8(${e(x.addr)})`;
        if (x.space === 'M16') return `m.rd16(${e(x.addr)})`;
        throw new Error(`semantics: unknown space ${x.space}`);
      case 'call': {
        if (!builtin[x.fn]) throw new Error(`semantics: unknown builtin ${x.fn}`);
        // A branch's test, its condition and width known: one comparison.
        const c = x.fn === 'test' && x.args[3].n === 'num' && x.args[3].v === 16
          ? (x.args[0].n === 'part' ? ops[x.args[0].name][x.args[0].part] : ops[x.args[0].name]) : undefined;
        if (typeof c === 'string' && c in TEST16) return `L.${c}(${e(x.args[1])}, ${e(x.args[2])})`;
        return `B.${x.fn}(${x.args.map(e).join(', ')})`;
      }
      case 'un':
        return x.op === '!' ? `(${e(x.e)} ? 0 : 1)` : `(${x.op}${e(x.e)})`;
      case 'cond': return `(${e(x.c)} ? ${e(x.a)} : ${e(x.b)})`;
      case 'bin': {
        const a = e(x.l), b = e(x.r);
        switch (x.op) {
          case '+': case '-': case '*': case '&': case '|': case '^': case '<<': case '>>': case '%':
            return `(${a} ${x.op} ${b})`;
          case '/':  return `((${a} / ${b}) | 0)`;
          case '<': case '<=': case '>': case '>=':
            return `(${a} ${x.op} ${b} ? 1 : 0)`;
          case '==': return `(${a} === ${b} ? 1 : 0)`;
          case '!=': return `(${a} !== ${b} ? 1 : 0)`;
          case '&&': return `L.and(${a}, ${b})`;
          case '||': return `L.or(${a}, ${b})`;
        }
        throw new Error(`semantics: unknown operator ${x.op}`);
      }
    }
    throw new Error(`semantics: unknown node ${x.n}`);
  };
  const s = (x) => {
    if (x.n === 'if') return `if (${e(x.c)}) { ${s(x.body)} }`;
    const t = x.target, v = e(x.value);
    if (t.n === 'mem') {
      if (t.space === 'R')   return `{ const v = ${v}; R[${e(t.addr)} & ${nregs - 1}] = v; }`;
      if (t.space === 'M8')  return `{ const v = ${v}; m.wr8(${e(t.addr)}, v); }`;
      if (t.space === 'M16') return `{ const v = ${v}; m.wr16(${e(t.addr)}, v); }`;
      throw new Error(`semantics: cannot assign to ${t.space}`);
    }
    if (t.n !== 'var') throw new Error(`semantics: cannot assign to ${JSON.stringify(t)}`);
    const n = t.name;
    if (n === 'pc')     return `m.pc = ${v} & 0xffff; m.wrotePc = true;`;
    if (n === 'halted' || n === 'ie') return `m.${n} = !!${v};`;
    // THESE MUST BE TESTED BEFORE THE SCRATCH FALLBACK BELOW.  An unknown
    // name becomes a per-instruction temporary, so a misspelling here would
    // not fail - `brk` would assign its shadow to a value that is discarded
    // at the end of the instruction and the interrupt would silently lose
    // the interrupted code's sp.  `vector` is deliberately absent: it is a
    // chip constant and nothing may assign to it.
    if (n.startsWith('shadow_') && SPECIAL.has(n)) return `m.${n} = ${v} & 0xffff;`;
    if (n in named) return `R[${named[n]}] = ${v};`;
    // ANY OTHER NAME IS A SCRATCH VALUE that lives for this instruction only.
    // push, pop, stm and ldm use one to hold the pointer they were entered
    // with, so that every address they compute is an offset from it and the
    // pointer's own update can come last - which is what the hardware does
    // and what makes `pop sp` mean something definite.  See isa/fructus.toml.
    scratch.add(n);
    return `t_${n} = ${v} & 0xffff;`;
  };
  const code = body.map(s).join('\n');
  const decl = [...scratch].map((n) => `let t_${n};`).join(' ');
  return new Function('B', 'L', `return function (m, o) { const R = m.R; ${decl}\n${code} };`)(builtin, LOGIC);
}

// What compileSemantics() calls besides the builtins: && and || with both
// sides evaluated, and test() at width 16 by condition, as test() reads it.
const sx16 = (v) => ((v & 0xffff) ^ 0x8000) - 0x8000;
const ovf16 = (x, y) => { const d = sx16(x) - sx16(y); return d < -0x8000 || d >= 0x8000; };
const TEST16 = {
  eq: (x, y) => ((x & 0xffff) === (y & 0xffff) ? 1 : 0),
  ne: (x, y) => ((x & 0xffff) !== (y & 0xffff) ? 1 : 0),
  lt: (x, y) => (sx16(x) <  sx16(y) ? 1 : 0),
  le: (x, y) => (sx16(x) <= sx16(y) ? 1 : 0),
  gt: (x, y) => (sx16(x) >  sx16(y) ? 1 : 0),
  ge: (x, y) => (sx16(x) >= sx16(y) ? 1 : 0),
  lo: (x, y) => ((x & 0xffff) <  (y & 0xffff) ? 1 : 0),
  ls: (x, y) => ((x & 0xffff) <= (y & 0xffff) ? 1 : 0),
  hi: (x, y) => ((x & 0xffff) >  (y & 0xffff) ? 1 : 0),
  hs: (x, y) => ((x & 0xffff) >= (y & 0xffff) ? 1 : 0),
  vs: (x, y) => (ovf16(x, y) ? 1 : 0),
  vc: (x, y) => (ovf16(x, y) ? 0 : 1),
};
const LOGIC = { ...TEST16, and: (a, b) => ((a && b) ? 1 : 0), or: (a, b) => ((a || b) ? 1 : 0) };

// =============================================================================
// The machine
// =============================================================================

const W = 16, MASK = 0xffff, HALF = 0x8000;
const u16 = (v) => v & MASK;
const s16 = (v) => ((v & MASK) ^ HALF) - HALF;

// The branch predicates.  This is the same table check.js proves the condimm5
// entries distinct with; `vs` is signed overflow of x - k, which is what makes
// `vs #1` a "did this counter just overflow" test.
export function test(cond, x, y, w) {
  const m = (1 << w) - 1, half = 1 << (w - 1);
  const sg = (v) => ((v & m) >= half ? (v & m) - (1 << w) : (v & m));
  const xu = x & m, yu = y & m, xs = sg(x), ys = sg(y), d = xs - ys;
  switch (cond) {
    case 'eq': return xu === yu;
    case 'ne': return xu !== yu;
    case 'lt': return xs <  ys;
    case 'le': return xs <= ys;
    case 'gt': return xs >  ys;
    case 'ge': return xs >= ys;
    case 'lo': return xu <  yu;
    case 'ls': return xu <= yu;
    case 'hi': return xu >  yu;
    case 'hs': return xu >= yu;
    case 'vs': return d < -half || d >= half;
    case 'vc': return !(d < -half || d >= half);
    default: throw new Error(`unknown condition ${cond}`);
  }
}

// The unary operations, exported so tests can use the simulator's own
// implementations as their reference rather than a second transcription.
export const BUILTIN = {
  sxt8:     (x) => (((x & 0xff) ^ 0x80) - 0x80),
  shl:      (x, n) => x << n,
  lsr:      (x, n) => (x & MASK) >>> n,
  asr:      (x, n) => s16(x) >> n,
  clz:      (x) => { x &= MASK; if (!x) return W; let n = 0; while (!(x & HALF)) { x <<= 1; n++; } return n; },
  popcount: (x) => { x &= MASK; let n = 0; while (x) { n += x & 1; x >>>= 1; } return n; },
  bitrev:   (x) => { x &= MASK; let r = 0; for (let i = 0; i < W; i++) { r = (r << 1) | ((x >>> i) & 1); } return r; },
  // The high half of the product: exact in a double, whose 53 bits hold
  // any 32-bit product, where Math.imul would keep only the low half.
  mulhu:    (x, y) => Math.floor(((x & MASK) * (y & MASK)) / 0x10000),
  mulhs:    (x, y) => Math.floor((s16(x) * s16(y)) / 0x10000),
  test:     (c, x, y, w) => (test(c, x, y, w) ? 1 : 0),
};

// Operand names a machine can tell apart: see slots().
const SLOTS = 32;

// See ioByte: the cycle counter's lead over the dispatch's cycle at a load's capture.
const CYCLES_SKEW = 3;

export class Machine {
  // `io`: the machine has the I/O page, [cpu.io] - its guards trap and its
  // shadow words are the shadows.  tools/fcc-run.mjs's machine has it; the
  // tests that use memory anywhere do not.  `blit`: loads but pop take their
  // bytes a cycle late, as rtl/cpu.sv's do in blit mode - only the timing.
  // `micro`: the microcoded core's machine, rtl/micro/cpu.sv: its cycles are
  // its microprogram's words, and a guard's trap is never late.
  constructor(spec, { io = false, blit = false, staticBp = false, micro = false } = {}) {
    this.spec  = spec;
    this.dec   = buildDecoder(spec);
    this.micro = micro ? microprogram(spec) : null;
    this.mem   = new Uint8Array(1 << spec.cpu.addr_bits);
    this.R     = new Uint16Array(spec.optype.reg.names.length);
    this.pc    = 0;
    this.halted = false;

    // THE EXCEPTION STATE, which is not in the register file and is not
    // reachable from one.  `brk` and `rti` move values through these, and
    // with `io` so do loads and stores of their words in the I/O page.  They
    // live here beside `halted` rather than in `named` below - `named` is
    // built from the spec's register
    // list, and a shadow is deliberately not a register.  See isa/fructus.toml.
    //
    // ie STARTS CLEAR because the machine boots with interrupts disabled: the
    // boot stub arms shadow_isp with an `rti` on its way to user code, and an
    // interrupt arriving before that would find a stack pointer nobody set.
    this.ie         = false;
    this.shadow_sp  = 0;
    this.shadow_isp = 0;
    this.shadow_lr  = 0;
    this.vector     = spec.cpu.vectors.brk;
    this.io         = io ? spec.cpu.io : null;
    // A load or store touched a guard byte of the I/O page: `guardHit' while
    // it runs, `guardPending' until the next step enters io_guard.
    this.guardHit = this.guardPending = false;
    this.guardAt = 0;      // and the first cycle the trap may take a dispatch
    // THE INTERRUPT LINES, a function of the machine the environment gives -
    // tools/fcc-run.mjs's UART and display - or null for none.  It returns
    // the lowest line that is high, [cpu.irq], or -1 for none; while ie is
    // set and one is, the next step enters [cpu.vectors] irq0 + 4n instead.
    // It is asked before every step with ie set, so it should be cheap.
    this.irq = null;
    this.irq0 = spec.cpu.vectors.irq0;
    this.little = spec.cpu.endian === 'little';
    this.count  = 0;

    // THE COST MODEL.  See [cpu] in the spec, which is where it is defined, and
    // rtl/cpu.sv, whose dispatch cadence tests/cpu-check.mjs holds this to,
    // instruction by instruction.  The pipeline dispatches one instruction a
    // cycle; step() charges each instruction the cycles from its dispatch to
    // the next one's.
    this.cyc     = 0;      // cycles, dispatch to dispatch
    this.starve  = 0;      // of them, cycles the fetcher fell behind: see advance()
    this.bus     = 0;      // data bytes read or written
    this.width   = 1;      // the bytes of the access in progress
    this.xfer    = 0;      // data accesses: a byte, or an aligned word
    this.split   = 0;      // of them, cycles lost to words at odd addresses
    this.penalty = spec.cpu.taken_branch_penalty ?? 0;
    this.blit    = blit;
    this.fe      = null;   // the fetcher at the next dispatch: see advance()
    // THE BRANCH PREDICTOR, rtl/cpu.sv's: see predict().  Its table is not
    // reset, as the RAM is not; a reset clears the history.
    this.bpm     = new Uint16Array(256);
    // With staticBp, the core built with FRUCTUS_STATIC_BP: no table, a
    // branch guessed taken when it goes backward.
    this.staticBp = staticBp;
    // writes still to land: see bpPush()
    this.bqAt = new Float64Array(64); this.bqIx = new Uint8Array(64);
    this.bqWay = new Int8Array(64); this.bqV = new Uint8Array(64);
    this.bqHead = this.bqTail = 0;
    this.rr      = 0;      // the way the next new entry goes in
    this.gh      = 0;      // the last eleven verdicts, the newest lowest
    // gh's values, each with the edge that wrote it: see ghWrote()
    this.ghAt = new Float64Array(33); this.ghH = new Uint16Array(33); this.ghFix = new Uint8Array(33);
    this.ghClear();
    this.rpAt    = undefined;   // the cycle the last guessed ret dispatched
    // THE RETURN STACK, rtl/cpu.sv's: see guessRet().  Its block is not
    // reset; its pointer and its top are.
    this.rsm     = new Uint16Array(256);   // what is below the top, rsm[rsp - 1] the next
    this.rsp     = 0;
    this.rtq     = 0;      // the top, which a ret guesses
    // pushes and pops still to land: see rsPush()
    this.rqAt = new Float64Array(64); this.rqV = new Int32Array(64);
    this.rqHead = this.rqTail = 0;

    // WHICH INSTRUCTIONS PAY IT COMES FROM THE SEMANTICS, not from a list here
    // that would have to be kept in step.  An instruction is a relative branch
    // exactly when it assigns pc from an expression that mentions pc:
    //
    //     pc = pc + off     relative, pays when taken
    //     pc = target       absolute, latched as it is fetched, pays nothing
    //     pc = lr           absolute, straight out of the register file
    this.relative = new Map();

    // sp and lr are register ALIASES in the spec, not hardcoded numbers here.
    const reg = spec.optype.reg;
    // Both the aliases and the registers' OWN names, because an instruction
    // that walks a pointer names it outright - `stm` steps r5 and `ldm` steps
    // r1, the way push and pop step sp - and semantics have to be able to say
    // so.  Operand names are single letters, so nothing here can collide.
    this.named = {};
    reg.names.forEach((n, i) => { this.named[n] = i; });
    for (const [alias, target] of Object.entries(reg.aliases ?? {})) this.named[alias] = nameIndex(reg, target);

    this.sem = new Map();          // insn object -> parsed statement list
    this.kind = new Map();         // insn object -> its cost class, see timing()
    for (const insn of spec.insn) {
      if (insn.semantics === undefined) throw new Error(`${insn.mnemonic}: no semantics`);
      const body = parse(insn.semantics);
      this.sem.set(insn, body);
      this.relative.set(insn, body.some(isRelativeBranch));
      this.kind.set(insn, this.classify(insn));
    }

    // DECODED INSTRUCTIONS, BY ADDRESS, each with the bytes it was decoded
    // from.  A hit must find the same bytes in memory still, so code that is
    // overwritten - by a store, by load(), or by a test poking `mem' directly -
    // is decoded afresh, and nothing has to remember to invalidate it.
    this.icache = new Array(this.mem.length);
    this.fns = new Map();          // insn object -> string operands' JSON -> compiled semantics
    const slot = new Map();
    this.slotOf = (n) => {
      if (!slot.has(n)) {
        if (slot.size === SLOTS) throw new Error(`semantics: more than ${SLOTS} operand names`);
        slot.set(n, slot.size);
      }
      return slot.get(n);
    };
  }

  load(bytes, addr = 0) { this.mem.set(bytes, addr); return this; }

  // AN ALIGNED WORD IS ONE ACCESS, any other a byte at a time: memory is a
  // word wide, and rtl/cpu.sv takes a word whole when its address is even.
  // `access` is which of the instruction's accesses a byte is in, for the
  // guard's timing.
  rd8 (a)    { this.access = this.xfer - this.xfer0; this.bus += 1; this.xfer += 1; this.width = 1; return this.peek(a); }
  wr8 (a, v) { this.access = this.xfer - this.xfer0; this.bus += 1; this.xfer += 1; this.width = 1; this.poke(a, v); }
  rd16(a)    {
    const k = this.xfer - this.xfer0;
    this.bus += 2; this.xfer += a & 1 ? 2 : 1; this.split += a & 1; this.width = 2;
    this.access = k;
    const lo = this.peek(a);
    this.access = k + (a & 1);
    const hi = this.peek(a + 1);
    return this.little ? lo | (hi << 8) : hi | (lo << 8);
  }
  wr16(a, v) {
    const k = this.xfer - this.xfer0;
    this.bus += 2; this.xfer += a & 1 ? 2 : 1; this.split += a & 1; this.width = 2;
    const lo = v & 0xff, hi = (v >>> 8) & 0xff;
    this.access = k;
    this.poke(a,     this.little ? lo : hi);
    this.access = k + (a & 1);
    this.poke(a + 1, this.little ? hi : lo);
  }

  // One data byte, through the I/O page if the machine has one.  A word is two
  // of these, so a word half in a guard trips it and a word at a shadow's odd
  // address takes its high byte and the next word's low one, as memory would.
  peek(a) {
    a &= MASK;
    if (this.io && (a & ~0xff) === this.io.page) return this.ioByte(a);
    return this.mem[a];
  }
  poke(a, v) {
    a &= MASK;
    if (this.io && (a & ~0xff) === this.io.page) return this.ioByte(a, v);
    this.mem[a] = v & 0xff;
  }
  ioByte(a, v) {
    const io = this.io, off = a - io.page;
    // A GUARD IS MEMORY THAT TRAPS AFTERWARDS: the access is made, the
    // instruction runs out, and the next step is the trap - rtl/cpu.sv's way.
    if (off < io.guard_bytes || off >= 0x100 - io.guard_bytes) {
      // The trap takes the first dispatch from the fourth cycle after its
      // access's dispatch on, plus a cycle for each access before it: a
      // store's access goes out a cycle after a load's would, and its hit is
      // registered at once, a load's a cycle after its data.
      if (!this.guardHit && !this.guardPending) this.guardAt = (this.fe?.t ?? 0) + 4 + this.access;
      this.guardHit = true;
    }
    const name = (a & ~1) === io.shadow_sp ? 'shadow_sp'
               : (a & ~1) === io.shadow_lr ? 'shadow_lr'
               : (a & ~1) === io.shadow_isp ? 'shadow_isp' : null;
    // THE CYCLE COUNTER, read-only: what rtl/cpu.sv's holds as the access
    // captures it.  That is the cycles from reset to the instruction's
    // dispatch - the fetcher's clock, which counts the cycles before the
    // first dispatch too - plus the way from a dispatch to the first
    // capture, CYCLES_SKEW, plus one for each access the instruction made
    // before this one: the sequencer makes one a cycle.
    // A store writes the memory beneath, which no load can read.
    if ((a & ~3) === io.cycles && v === undefined) {
      const byte = this.little ? a & 3 : (a & 2) | (~a & 1);
      // The microcoded core's: the first dispatch is in cycle 1, and each byte
      // takes the carry of the one below a cycle late.
      const n = this.micro ? Math.max(0, 1 + this.cyc + this.caps[this.capAt(a)] - byte)
                           : this.fe.t + CYCLES_SKEW + this.xfer - this.xfer0 - 1;
      return (n >>> (8 * byte)) & 0xff;
    }
    if (name === null) {
      if (v === undefined) return this.mem[a];
      this.mem[a] = v & 0xff; return;
    }
    const shift = ((a & 1) === 1) === this.little ? 8 : 0;
    if (v === undefined) return (this[name] >>> shift) & 0xff;
    this[name] = (this[name] & ~(0xff << shift) | ((v & 0xff) << shift)) & 0xffff;
    // AND THE MEMORY BENEATH, as rtl/cpu.sv's store writes it too.  No load
    // can see it; tests/cpu-check.mjs compares the two machines' memories.
    this.mem[a] = v & 0xff;
  }

  // THE CYCLE THE ACCESS IN PROGRESS IS SEEN IN by a device, from its first
  // byte, on the counter's scale: for the models of the devices.
  accessCycle() {
    if (!this.micro) return this.fe.t + CYCLES_SKEW + this.xfer - this.xfer0 - 1;
    return 1 + this.cyc + this.seenAt[this.bus - this.bus0 - this.width];
  }

  // Which of the instruction's bytes the one at `a' is.  rd16 counts its two
  // before it reads either, so the last two bytes are told apart by which is
  // asked for first.
  capAt(a) {
    const n = this.bus - this.bus0;
    if (n === 1) return 0;
    const second = this.capLast === u16(a - 1) && this.capN === n;
    this.capLast = a; this.capN = n;
    return n - (second ? 1 : 2);
  }

  // One instruction.  `pc` is advanced BEFORE the semantics run, so `pc` inside
  // them means the address of the next instruction - which is what makes
  // `lr = pc` and `pc = pc + off` read the way the spec's summaries describe.
  step(trace = null) {
    if (this.guardPending && (this.micro || this.fe.t >= this.guardAt)) return this.guardTrap(trace);
    if (this.ie && this.irq !== null) {
      const n = this.irq(this);
      if (n >= 0) return this.trap(trace, this.irq0 + 4 * n);
    }
    const at = this.pc;
    const e = this.entry(at);
    if (!e) throw new Error(`no instruction at 0x${at.toString(16)} (first byte 0x${this.mem[at].toString(16)})`);
    const d = e.d;
    if (this.micro) return this.microStep(at, e, trace);
    this.dispatch(at);
    this.pc = u16(at + d.nbytes);
    const xfer = this.xfer0 = this.xfer;
    this.wrotePc = false;
    if (trace) trace(at, d, this);
    (e.run ??= this.compiled(d))(this, e.o);
    if (this.guardHit) { this.guardHit = false; this.guardPending = true; }
    this.timing(d, e.kind, this.xfer - xfer, at);
    this.cyc += this.advance(at, d.nbytes);
    this.count++;
    return d;
  }

  // step()'s body for the microcoded core, which has no fetcher, no predictor
  // and nothing in flight: an instruction costs the words it runs.  Its loads'
  // bytes come one at a time, and rtl/micro/cpu.sv's cycle counter can be one
  // of them, so ioByte() asks `caps' when each is on the bus.
  microStep(at, e, trace) {
    const d = e.d, op = this.mem[at], b1 = this.mem[u16(at + 1)];
    this.pc = u16(at + d.nbytes);
    if (this.micro.traps.has(op)) throw new Error(`0x${at.toString(16)}: ${d.insn.mnemonic}: the microcoded core has none: build without -mmul`);
    const value = d.insn.extra_cycles ? this.R[d.ops.a] : 0;
    ({ caps: this.caps, access: this.seenAt } = this.micro.cost(op, b1, { blit: this.blit, value }));
    this.bus0 = this.bus;
    this.wrotePc = false;
    if (trace) trace(at, d, this);
    (e.run ??= this.compiled(d))(this, e.o);
    if (this.guardHit) { this.guardHit = false; this.guardPending = true; }
    this.cyc += this.micro.cost(op, b1, { blit: this.blit, value, taken: e.kind.branch && this.wrotePc }).n;
    this.count++;
    return d;
  }

  // The decoded instruction at `at`, or null if its bytes are none.
  entry(at) {
    const mem = this.mem;
    const bytes = mem[at] | (mem[u16(at + 1)] << 8) | (mem[u16(at + 2)] << 16);
    let e = this.icache[at];
    if (e === undefined || ((bytes ^ e.bytes) & e.mask) !== 0) {
      const d = decode(this.dec, mem, at);
      if (!d) return null;
      e = { d, bytes, mask: (1 << (8 * d.nbytes)) - 1,
            body: this.sem.get(d.insn), kind: this.kind.get(d.insn), run: null, o: this.slots(d.ops) };
      this.icache[at] = e;
    }
    return e;
  }

  // The instruction's semantics as a function of the machine and its number
  // operands, shared by every copy of the instruction with the same strings.
  compiled(d) {
    let byOps = this.fns.get(d.insn);
    if (!byOps) this.fns.set(d.insn, byOps = new Map());
    const key = JSON.stringify(d.ops, (k, v) => typeof v === 'number' ? undefined : v);
    let f = byOps.get(key);
    if (!f) byOps.set(key, f = compileSemantics(this.sem.get(d.insn), d.ops, this.named, this.R.length, BUILTIN, this.slotOf));
    return f;
  }

  // The number operands by slot: `k.imm' for a part.  The slots are the
  // machine's, given out as names are first seen.
  slots(ops) {
    const o = new Int32Array(SLOTS);
    for (const [n, v] of Object.entries(ops)) {
      if (typeof v === 'number') o[this.slotOf(n)] = v;
      else if (v && typeof v === 'object')
        for (const [p, w] of Object.entries(v)) if (typeof w === 'number') o[this.slotOf(`${n}.${p}`)] = w;
    }
    return o;
  }

  // [cpu.vectors] io_guard, a step of its own after the instruction that
  // touched a guard: a brk dispatched in that instruction's successor's
  // place, as an interrupt is, so lr is the successor's address.  Six cycles.
  guardTrap(trace) {
    this.guardPending = false;
    return this.trap(trace, this.spec.cpu.vectors.io_guard);
  }

  // A brk with no bytes of its own, in place of the instruction at pc, to
  // `vector': a guard trap's, or an interrupt line's.  A line's is taken
  // at an instruction's boundary, as the guard's is, which may be a cycle or
  // so from where rtl/cpu.sv takes it.
  trap(trace, vector) {
    const at = this.pc, d = decode(this.dec, [0, 0, 0], 0);     // brk, opcode 0
    if (!this.micro) this.dispatch(at);
    if (trace) trace(at, d, this);
    const sp = this.named.sp, lr = this.named.lr;
    this.shadow_lr = this.R[lr];
    this.R[lr] = at;
    this.shadow_sp = this.R[sp];
    this.R[sp] = this.shadow_isp;
    this.ie = false;
    this.pc = vector;
    // brk's routine; it has no bytes of its own, so it moves nothing out.
    if (this.micro) this.cyc += this.micro.trapCost(vector === this.spec.cpu.vectors.io_guard);
    else {
      this.cost(6, 5);
      this.cyc += this.advance(at, 0);
    }
    this.count++;
    return d;
  }


  // WHAT timing() NEEDS TO KNOW ABOUT AN INSTRUCTION, read from its semantics
  // once, when the machine is built, rather than by matching its text at
  // every step - which was an eighth of the simulator's time.  What each
  // pattern means is explained in timing(), where it is used.  `fixed` is
  // the cost of a routine that takes the same time whatever its operands:
  // brk and rti's least, as their targets can be, and sei and cli's.
  classify(insn) {
    const sem = insn.semantics ?? '';
    return {
      fixed:  /shadow_lr|shadow_sp/.test(sem) ? 7 : /\bie = /.test(sem) ? 4 : 0,
      memory: /M(8|16)\[/.test(sem),
      stores: sem.split(';').some((s) => /^\s*M(8|16)\[/.test(s.trim())),
      extra:  insn.extra_cycles ?? 0,
      branch: /^if /.test(sem) && this.relative.get(insn),
      pops:   /^base = sp; /.test(sem),
      block:  /^base = /.test(sem),
      viaReg: /\bpc = (lr|R\[[a-z]\])$/.test(sem),
      predict: /(^|; )pc = target$/.test(sem),
      calls:  /^lr = pc; /.test(sem),
      ret:    /^pc = lr$/.test(sem),
    };
  }

  // AN INSTRUCTION'S COST IS THE CYCLES FROM ITS DISPATCH TO THE NEXT ONE'S,
  // and two things set it: when the back end lets dispatch go on, and when
  // the fetcher has the next instruction's bytes.  timing() is the first, a
  // fixed fact about each instruction, counted from its dispatch:
  //
  //   hold      the first cycle the next instruction may dispatch in
  //   busy      the cycles the sequencer has the bus, so the fetcher reads nothing
  //   redirect  the cycle a jump, a taken branch, brk or rti reads its target
  //
  // and advance() is the second.  `moved` is the data accesses it made: a
  // byte, or a word at an even address.  `k` is what classify() made of it.
  timing(d, k, moved, at) {
    // brk AND rti are routines that redirect the fetch from their third step,
    // through taken_q; sei and cli release dispatch from their first.
    if (k.fixed === 7) return this.cost(6, 5);
    if (k.fixed) return this.cost(k.fixed);
    // A MEMORY INSTRUCTION STOPS DISPATCH until a step before its last
    // access, and makes an access a cycle from its ALU cycle on, two after
    // its dispatch: a word when it is aligned, a byte when not.  A load's
    // first address is the ALU's own, and the next instruction may dispatch
    // N + 2 cycles after it - in blit mode, but for pop, one more - or N + 1
    // after ld and ld8, which write as their word arrives.  A store
    // registers its address first, a cycle later, but reads each register
    // a step ahead of writing it, so the next may dispatch N + 1 cycles
    // after it: a store of one register does not stop dispatch at all, it
    // skips a cycle, or two for a word at an odd address.
    if (k.memory) {
      const from = k.stores ? 3 : 2;
      if (k.stores) return this.cost(moved + 1, -1, false, from, moved);
      // ld AND ld8 write their register as its last byte arrives, and the
      // next instruction takes it through the bypass: N + 1, as a store.
      if (!k.block && !this.blit) return this.cost(moved + 1, -1, false, from, moved);
      return this.cost(moved + 2 + (this.blit && !k.pops ? 1 : 0), -1, false, from, moved);
    }
    // mul, clz and popcount hold the ALU stage: `extra_cycles` more.
    if (k.extra) return this.cost(1 + k.extra);
    // A CONDITIONAL BRANCH FLOWS DOWN THE PIPELINE LIKE AN ALU INSTRUCTION,
    // with dispatch carrying on behind it.  TAKEN, the ALU stage decides it,
    // the instructions behind it are squashed, and its target is read the
    // cycle after: `taken_branch_penalty` cycles after its dispatch.  Taken
    // means the assignment to pc RAN, not that pc ended up somewhere else - a
    // branch to the very next instruction still pays, which
    // tests/branch-cost.s pins.
    //
    // A BRANCH PREDICTED TAKEN - see predict() - reads its target, an add
    // away, as it dispatches, as jmp does - or the cycle after, while a
    // store's last access has the bus - and goes on with its condition
    // inverted, so a wrong guess - not taken - costs what a taken branch does.
    if (k.branch) {
      const t = this.fe.t, prior = this.cbrAt;
      this.cbrAt = t;
      if (this.predict(t, prior !== t - 2 && this.rpAt !== t - 2, at)) {
        if (this.wrotePc) return this.cost(1, 0, true);
        return this.cost(1 + this.penalty, this.penalty);
      }
      if (this.wrotePc) return this.cost(1 + this.penalty, this.penalty);
    }
    // Every jump, call and return puts a bit of its own address in the
    // predictor's history: see path().
    if (this.wrotePc && !k.branch) this.path(this.fe.t, at);
    // Every call pushes where it returns to, from its ALU stage - landing,
    // what the next ret would.
    if (this.wrotePc && k.calls) {
      this.rsDrain(this.fe.t);
      this.rsPush(this.fe.t + 4, this.R[this.named.lr]);
    }
    if (this.wrotePc && k.predict) {
      // jmp AND call TO AN ABSOLUTE ADDRESS read their target's word as they
      // dispatch.  jmp moves the pc there too, so the target dispatches once
      // its word has arrived; call moves it in its ALU cycle.  While a
      // memory instruction's last access has the bus they read it a cycle on.
      return this.cost(k.calls ? 3 : 1, 0, true);
    }
    if (this.wrotePc && k.ret && this.guessRet(this.fe.t)) {
      return this.cost(1, 0, true);
    } else if (this.wrotePc) {
      // A JUMP OR CALL THROUGH A REGISTER, unguessed, stops dispatch behind
      // it, and its target, known in its ALU cycle, goes through taken_q a
      // cycle later.  `call lr` is undefined: its target would be the lr it
      // writes.
      return this.cost(4, 3);
    }
    return this.cost(1);
  }

  // timing()'s answer, kept in the machine rather than made afresh at every
  // step: `hold' and `redirect' as above, `busy' as `n' cycles from `from'
  // on, and `unpredicted' that a guess read while a store's last access has
  // the bus is no guess - hold 3, redirect 1, as a jump through a register
  // that knows its target a cycle early.
  cost(hold, redirect = -1, unpredicted = false, from = 0, n = 0) {
    this.tHold = hold; this.tRedirect = redirect; this.tUnpredicted = unpredicted;
    this.tBusy = ((1 << n) - 1) << from;
  }

  // A CONDITIONAL BRANCH'S GUESS, dispatched in cycle t: whether it is
  // predicted taken.  rtl/cpu.sv's table is 256 words of three ways, each a
  // three-bit tag and a two-bit counter, way k at bits 5k + 4 .. 5k.  The
  // history `gh` holds the last eleven verdicts: bits 10 .. 3 are the word's
  // address, read every cycle, and bits 2 .. 0 are matched against the tags.
  // THE LOOK IS LATCHED A CYCLE EARLY: the word read at the edge before
  // t - 1 is matched in t - 1 against gh as it is then, and the hit, way and
  // counter wait in flops for whatever dispatches in t.  The read at the
  // edge that puts gh right after a misprediction is at the righted
  // history, so a wrong path's bits never reach a look.  A hit's counter
  // guesses taken from 2 up; no hit, and it is guessed not taken.  None while
  // a branch or a guessed ra-jump is in the ALU stage (`free` false).
  //
  // The guess goes into gh as the branch dispatches, and a wrong one is put
  // right in the redirect, three cycles on.  The table learns a cycle after
  // the ALU stage, t + 3, which a look can see from t + 6: a hit counts its
  // counter towards the verdict, and a wrong guess without one puts the
  // pattern in way rr, the ways in turn, its counter weak - at the word and
  // tag it looked at, which the branch carries down the pipeline.
  predict(t, free, at) {
    // FRUCTUS_STATIC_BP: the displacement's sign, the branch's third byte.
    if (this.staticBp) return free && this.mem[(at + 2) & (this.mem.length - 1)] >= 0x80;
    this.bpDrain(t - 3);
    const gh = this.gh;
    const ix = this.ghRead(t - 2) >> 3, tag = this.ghIn(t - 1) & 7, word = this.bpm[ix];
    let way = -1;
    for (let w = 0; w < 3 && way < 0; w++) if ((word >> 5 * w + 2 & 7) === tag) way = w;
    const ctr = way < 0 ? 0 : word >> 5 * way & 3;
    const guess = free && way >= 0 && ctr >= 2;
    const verdict = this.wrotePc;
    if (way >= 0)
      this.bpPush(t + 3, ix, way, tag << 2 | (verdict ? Math.min(3, ctr + 1) : Math.max(0, ctr - 1)));
    else if (guess !== verdict)
      this.bpPush(t + 3, ix, -1, tag << 2 | (verdict ? 2 : 1));
    this.gh = (gh << 1 | (verdict ? 1 : 0)) & 0x7ff;
    if (guess === verdict) this.ghWrote(t, this.gh);
    else { this.ghWrote(t, (gh << 1 | (guess ? 1 : 0)) & 0x7ff); this.ghWrote(t + 3, this.gh, true); }
    return guess;
  }

  // gh's history: `at` the cycle whose closing edge wrote h, `fix` a
  // misprediction's righting, which the table's read takes at that edge.
  // The log is three arrays, oldest first, `ghN` long: when it passes 32
  // the oldest 16 go.
  ghWrote(at, h, fix = false) {
    const n = this.ghN++;
    this.ghAt[n] = at; this.ghH[n] = h; this.ghFix[n] = fix ? 1 : 0;
    if (this.ghN > 32) {
      this.ghAt.copyWithin(0, 16, this.ghN); this.ghH.copyWithin(0, 16, this.ghN);
      this.ghFix.copyWithin(0, 16, this.ghN); this.ghN -= 16;
    }
  }
  ghClear() { this.ghN = 0; this.ghWrote(-Infinity, 0); }
  // gh in cycle c, and the history the table reads at the edge closing c:
  // the latest write that had landed, the later of two at the same edge.
  //
  // THE SEARCH GOES BACKWARDS AND STOPS EARLY.  Every write is made in a
  // dispatch cycle t, for an edge from t to t + 3, and t only grows until
  // dispatch() clears the log; so a write older than one for edge `a' is for
  // an edge at most a + 3, and once that is no later than the best found, no
  // older write can be better.
  ghIn(c) { return this.ghFind(c - 1, NaN); }
  ghRead(c) { return this.ghFind(c - 1, c); }
  // The latest write for an edge up to `upTo', or a righting at `fixAt'.
  ghFind(upTo, fixAt) {
    const at = this.ghAt, fix = this.ghFix;
    let best = -1, bestAt = -Infinity, oldest = Infinity;
    for (let i = this.ghN - 1; i >= 0; i--) {
      const a = at[i];
      if (oldest + 3 <= bestAt) break;
      if (a < oldest) oldest = a;
      if (a > bestAt && (a <= upTo || (a === fixAt && fix[i]))) { best = i; bestAt = a; }
    }
    return best < 0 ? 0 : this.ghH[best];
  }

  // THE TABLE'S WRITES STILL TO LAND, a ring in the order they were made,
  // which is the order of their `at': write k lands when a look at t sees
  // at <= t.  A way of -1 is a new entry, in way rr.
  bpPush(at, ix, way, v) {
    const k = this.bqTail++ & 63;
    this.bqAt[k] = at; this.bqIx[k] = ix; this.bqWay[k] = way; this.bqV[k] = v;
  }
  bpDrain(upTo) {
    while (this.bqHead !== this.bqTail && this.bqAt[this.bqHead & 63] <= upTo) {
      const k = this.bqHead++ & 63, ix = this.bqIx[k], way = this.bqWay[k], v = this.bqV[k];
      const w = way < 0 ? this.rr : way;
      if (way < 0) this.rr = (this.rr + 1) % 3;
      this.bpm[ix] = (this.bpm[ix] & ~(31 << 5 * w)) | (v << 5 * w);
    }
  }

  // A ret's GUESS, dispatched in cycle t: the top of the return stack,
  // rtq.  None before the ret is in the buffer, or straight behind another
  // guessed ret.  The stack moves in a call's or a ret's ALU stage, two cycles after
  // its dispatch: a push puts the return address on top and the old top in
  // the block, a pop takes the top from the word below it, which the block
  // reads always.  rtq follows the top a cycle later, with its word plus one
  // beside it, and can be read from the cycle after that.  A ret dispatched
  // before then guesses what rtq held.  The pointer wraps, so a deeper stack loses
  // its oldest entries, and those rets are guessed wrong.
  guessRet(t) {
    this.rsDrain(t);
    this.rsPush(t + 4, -1);
    if (this.fe.nw < 1 || this.rpAt === t - 1) return false;
    this.rpAt = t;
    const ok = this.rtq === this.pc;
    if (!ok) this.ghWrote(t + 3, this.gh, true);
    return ok;
  }

  // Pushes and pops still to land, a ring in the order of their `at': v the
  // address a push puts on top, -1 a pop.
  rsPush(at, v) { const k = this.rqTail++ & 63; this.rqAt[k] = at; this.rqV[k] = v; }
  rsDrain(upTo) {
    while (this.rqHead !== this.rqTail && this.rqAt[this.rqHead & 63] <= upTo)
      this.rsLand(this.rqV[this.rqHead++ & 63]);
  }
  rsLand(v) {
    if (v >= 0) {
      this.rsm[this.rsp] = this.rtq;
      this.rsp = (this.rsp + 1) & 255;
      this.rtq = v;
    } else {
      this.rsp = (this.rsp - 1) & 255;
      this.rtq = this.rsm[this.rsp];
    }
  }

  // A JUMP'S BIT: the history knows where the program went as well as which
  // way its branches went.  Bits 3 and 5 of the jump's address, XORed, go
  // into gh from decode, the cycle after it dispatches; nothing is learned.
  // In an interpreter that is the bytecode just finished, and so the one now
  // running is told apart from the others that ran the same branches before.
  path(t, at) {
    this.gh = (this.gh << 1 | ((at >> 3 ^ at >> 5) & 1)) & 0x7ff;
    this.ghWrote(t + 1, this.gh);
  }

  // THE FETCHER, as rtl/cpu.sv's: a buffer of three words, whole words in,
  // so its first byte is at an even address.  `nw` is the words it holds and
  // `finq` whether a word is on its way, read last cycle.  In every cycle
  // the bus is its own it reads the next word, and keeps it if there will
  // be room - if what stays, with the word arriving, is at most two words.
  // A dispatch moves out the words the pc passes.  A redirect empties it,
  // and its own read is the target's word.  An instruction may dispatch
  // when the buffer holds all its bytes; a trap's brk needs any.
  //
  // advance() runs it from this instruction's dispatch, cycle by cycle,
  // until the next one dispatches, and returns the cycles between.
  //
  // timing() HAS SAID what this instruction holds: see cost().  The fetcher's
  // `busy' is the cycles the bus is the sequencer's, bit c for its cycle
  // fe.t + c; no instruction keeps it for long, so a word holds them.
  advance(at, len) {
    const fe = this.fe;
    let hold = this.tHold, redirect = this.tRedirect, busy = fe.busy;
    // A guess read late waits for the bus: a block store's last access may
    // be the cycle after the one it dispatched in.
    if (this.tUnpredicted && (busy & 1)) {
      hold = 3; redirect = 1;
      while (busy >>> redirect & 1) { redirect++; hold++; }
    }
    busy |= this.tBusy;
    let nw = fe.nw, finq = fe.finq;
    for (let c = 0; ; c++) {
      const t = fe.t + c;
      if (c >= hold && this.ready(nw, t)) {
        fe.busy = c < 32 ? busy >>> c : 0;
        fe.nw = nw; fe.finq = finq; fe.t = t; fe.pc = this.pc;
        // Starved: beyond the least it could cost - after a redirect, its
        // target's word arriving and dispatching at once.
        this.starve += c - Math.max(hold, redirect + 2);
        return c;
      }
      if (c === redirect) { nw = 0; finq = 1; continue; }
      const stay = nw + finq - (c === 0 ? ((at & 1) + len) >> 1 : 0);
      finq = stay <= 2 && !(c < 32 && (busy >>> c & 1)) ? 1 : 0;
      nw = stay;
    }
  }

  // Whether the instruction at pc could dispatch in cycle t from a buffer of
  // nw words - or a trap's brk, which needs any.  A guard trap waits for its
  // flop, and anything ready before it dispatches as usual.
  ready(nw, t) {
    if (this.halted) return true;
    if (this.guardPending && t >= this.guardAt) return nw >= 1;
    if (nw !== 1) return nw >= 2;
    const len = this.entry(this.pc)?.d.nbytes ?? 1;
    return (this.pc & 1) ? len === 1 : len !== 3;
  }

  // AS IF THE FETCHER HAD KEPT UP: the buffer full at the next dispatch, for
  // a test that pins an instruction's own cost.
  prime() {
    this.fe = { nw: 3, finq: 0, t: this.fe?.t ?? 0, pc: this.pc, busy: 0 };
    return this;
  }

  // THE FETCHER AT THIS DISPATCH.  advance() left it so, unless the pc was
  // set from outside - a test starting a program, or the first step - which
  // runs as the processor does from reset: an empty buffer, the first word
  // read in the first cycle.  Nothing is charged for that.
  dispatch(at) {
    if (this.fe?.pc === at) return;
    const starve = this.starve;
    this.fe = { nw: 0, finq: 0, t: 0, pc: at, busy: 0 };
    this.cbrAt = undefined;
    // As from reset: the history cleared, the table's writes landed.
    this.bpDrain(Infinity);
    this.gh = this.rr = 0;
    this.ghClear();
    this.rpAt = undefined;
    this.rsDrain(Infinity);
    this.rsp = this.rtq = 0;
    this.cost(0);
    this.advance(at, 0);
    this.starve = starve;
  }

  // Run until halted, until `stopAt` is reached, or until `max` instructions.
  run({ max = 1e7, stopAt = null, trace = null } = {}) {
    while (!this.halted && this.count < max) {
      if (stopAt !== null && this.pc === stopAt) return 'stopped';
      this.step(trace);
    }
    return this.halted ? 'halted' : 'ran out';
  }

  regs() { return Array.from(this.R); }
  // Zero the cost counters.  Tests used to open-code this, and open-coded the
  // SUM as well - which is how the taken-branch penalty went unnoticed by every
  // cycle assertion in the suite the moment it was added.  One definition.
  reset() { this.cyc = this.starve = this.bus = this.xfer = this.split = 0; return this; }
  cycles() { return this.cyc; }
}

// =============================================================================
// CLI
// =============================================================================

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = { pc: 0, sp: 0xfffe, trace: false, max: 1e6, file: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--trace') opt.trace = true;
    else if (a === '--pc')  opt.pc  = Number(args[++i]);
    else if (a === '--sp')  opt.sp  = Number(args[++i]);
    else if (a === '--max') opt.max = Number(args[++i]);
    else opt.file = a;
  }
  if (!opt.file) { console.error('usage: sim.js <binary> [--pc N] [--sp N] [--trace] [--max N]'); process.exit(2); }

  const spec = loadSpec();
  const m = new Machine(spec).load(readFileSync(opt.file));
  m.pc = opt.pc;
  m.R[m.named.sp] = opt.sp;

  const trace = opt.trace
    ? (at, d, mm) => console.log(`${at.toString(16).padStart(4, '0')}  ${render(spec, d).padEnd(30)} ` +
        mm.regs().map((v, i) => `${spec.optype.reg.names[i]}=${v.toString(16).padStart(4, '0')}`).join(' '))
    : null;

  const why = m.run({ max: opt.max, trace });
  console.log(`${why} after ${m.count} instructions`);
  console.log(m.regs().map((v, i) => `${spec.optype.reg.names[i]}=${v.toString(16).padStart(4, '0')}`).join(' '));
}
