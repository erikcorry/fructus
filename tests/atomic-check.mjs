#!/usr/bin/env node
// =============================================================================
// atomic-check.mjs - GCC's atomic operations, with an interrupt at every
// instruction
// =============================================================================
//
//   node tests/atomic-check.mjs
//
// The operations of tests/atomic.c, 1, 2, 4 and 8 bytes wide: the first two
// inline, vendor/gcc's fructus.md, and the others libgcc's atomic.c, with
// a 6-byte struct for its any-size routines; GCC's older __sync_ names for
// them; and fructus/atomic.h's ATOMIC_BLOCK.
//
// THE INTERRUPT IS THIS SCRIPT.  tools/sim.js calls its `irq' before each
// instruction while interrupts are enabled, and this one changes x there and
// then and asks for no trap, which is a handler that takes no time.  It is
// pending from the k'th instruction on and comes at the first that lets it,
// for every k the function has.  What the function leaves must then be what it
// would with the interrupt wholly before the operation or wholly after.
//
// So it checks what the sequence excludes, not a real entry and rti.  Each
// is run once with interrupts off as well, as in a handler, and must leave
// them off.
// Skips without the compiler.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { machine } from './harness.mjs';

if (!existsSync('build/gcc/gcc/xgcc') || !existsSync('build/cross-bin/fructus-elf-as')) {
  console.log('skip  tests/atomic-check.mjs: the compiler is not built');
  process.exit(0);
}
mkdirSync('build', { recursive: true });

let bad = 0, runs = 0, caught = 0;
const fail = (what) => { if (bad++ < 10) console.log(`FAIL  ${what}`); };

// What each operation leaves: x, and r and ok where it sets them.
const nand = (x, v) => ~(x & v);
const fetch = (f) => (x, v) => ({ x: f(x, v), r: x });
const after = (f) => (x, v) => ({ x: f(x, v), r: f(x, v) });
const add = (x, v) => x + v, sub = (x, v) => x - v, and = (x, v) => x & v;
const or = (x, v) => x | v, xor = (x, v) => x ^ v;
const cas = (x, v, e) => x === e ? { x: v, r: e, ok: 1n } : { x, r: x, ok: 0n };
const MODEL = {
  load: (x) => ({ x, r: x }), store: (x, v) => ({ x: v }), xchg: (x, v) => ({ x: v, r: x }),
  cas, casff: (x, v, e, mask) => cas(x, v, mask),
  add: fetch(add), sub: fetch(sub), and: fetch(and), or: fetch(or), xor: fetch(xor), nand: fetch(nand),
  addf: after(add), subf: after(sub), andf: after(and), orf: after(or), xorf: after(xor), nandf: after(nand),
  addv: (x, v) => ({ x: x + v }), plain: fetch(add),
  sub5: (x) => ({ x: x - 5n, r: x }), or64: (x) => ({ x: x | 64n, r: x | 64n }),
  xork: (x) => ({ x: x ^ 0x5a3cn, r: x }),
  sadd: fetch(add), ssub: fetch(sub), sand: fetch(and), sor: fetch(or), sxor: fetch(xor), snand: fetch(nand),
  saddf: after(add), ssubf: after(sub), sandf: after(and), sorf: after(or), sxorf: after(xor), snandf: after(nand),
  scas: (x, v, e) => ({ x: x === e ? v : x, r: x, ok: x === e ? 1n : 0n }),
  sbool: (x, v, e) => ({ x: x === e ? v : x, ok: x === e ? 1n : 0n }),
  stas: (x, v) => ({ x: v, r: x }), srel: () => ({ x: 0n }),
  block: fetch(add), blockret: fetch(add), blockin: fetch(add), blockon: fetch(add),
  blockbrk: (x, v, e) => ({ x: x === e ? x : x + v, r: x }),
};
const seenOps = new Set();
const STOP = 0xfe00, R4 = 0xe4e4, SP = 0x1400;

for (const opt of ['-O0', '-Os', '-O2']) {
  execFileSync('tools/fcc', [opt, '-Wno-sync-nand', '-Wl,--no-gc-sections', 'tests/atomic.c', '-o', 'build/_atomic'], { stdio: 'inherit' });
  const image = readFileSync('build/_atomic.bin');
  const syms = new Map(execFileSync('build/cross-bin/fructus-elf-nm', ['build/_atomic'], { encoding: 'utf8' })
    .trim().split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f.length === 3)
    .map(([a, , n]) => [n, parseInt(a, 16)]));
  const m = machine();
  m.load(image);
  const put = (a, n, v) => { for (let i = 0; i < n; i++) m.mem[a + i] = Number((v >> BigInt(8 * i)) & 0xffn); };
  const get = (a, n) => { let v = 0n; for (let i = 0; i < n; i++) v |= BigInt(m.mem[a + i]) << BigInt(8 * i); return v; };

  for (const [name, entry] of syms) {
    const t = /^t_(\w+)_(\d)$/.exec(name);
    if (!t) continue;
    seenOps.add(t[1]);
    const op = t[1], n = +t[2], bits = BigInt(8 * n), mask = (1n << bits) - 1n;
    const at = (s) => syms.get(s + n), px = at('m') + n;
    const seen = 0x1122334455667788n & mask;
    // The interrupt carries out of every byte, so that a load or store of
    // half of x either side of it shows.
    const irq = (x) => (x + (0xffffffffffffffffn & mask) - 2n) & mask;
    const cases = [[seen, 0x0f1e2d3c4b5a6978n & mask, seen], [mask, 1n, 7n], [0n, mask, irq(0n)],
                   [irq(mask), 3n, irq(irq(mask))], [3n - 2n, 0x80n, 1n]];
    for (const [x, v, e] of cases) {
      const model = (y) => {
        const o = MODEL[op](y, v, e, mask);
        return { x: o.x & mask, r: o.r === undefined ? 0n : o.r & mask, ok: o.ok ?? 0n };
      };
      const first = model(irq(x)), last = model(x), none = { ...last };
      last.x = irq(last.x);
      const same = (g, w) => g.x === w.x && g.r === w.r && g.ok === w.ok;
      // k = -1 is without one, and -2 with interrupts off throughout.
      for (let k = -2, came = true; came && k < 1000; k++) {
        put(at('m'), n, 0xa5a5a5a5a5a5a5a5n & mask); put(px, n, x); put(px + n, n, 0x5a5a5a5a5a5a5a5an & mask);
        put(at('v'), n, v); put(at('e'), n, e); put(at('r'), n, 0n); put(syms.get('ok'), 1, 0n);
        m.R.fill(0); m.R[m.named.sp] = SP; m.R[m.named.lr] = STOP; m.R[4] = R4;
        m.pc = entry; m.halted = false; m.count = 0; m.ie = k !== -2;
        came = k < 0;
        m.irq = () => {
          if (k >= 0 && !came && m.count >= k) { came = true; put(px, n, irq(get(px, n))); }
          return -1;
        };
        let why;
        try { why = m.run({ max: 5000, stopAt: STOP }); } catch (err) { why = err.message; }
        runs++;
        if (!came) break;                     // k is past the end
        const g = { x: get(px, n), r: get(at('r'), n), ok: get(syms.get('ok'), 1) };
        const show = (o) => `x ${o.x.toString(16)} r ${o.r.toString(16)} ok ${o.ok}`;
        const where = `${opt} ${name}, x ${x.toString(16)} v ${v.toString(16)} e ${e.toString(16)}, interrupt ${k}`;
        if (why !== 'stopped' || m.ie !== (k !== -2 || op === 'blockon') || m.R[m.named.sp] !== SP || m.R[4] !== R4)
          fail(`${where}: ${why}, ie ${m.ie}, sp ${m.R[m.named.sp].toString(16)}`);
        else if (get(at('m'), n) !== (0xa5a5a5a5a5a5a5a5n & mask) || get(px + n, n) !== (0x5a5a5a5a5a5a5a5an & mask))
          fail(`${where}: wrote beside x`);
        else if (k < 0 ? !same(g, none) : !same(g, first) && !same(g, last)) {
          if (op === 'plain' && k >= 0) caught++;
          else fail(`${where}: ${show(g)}, not ${k < 0 ? show(none) : `${show(first)} or ${show(last)}`}`);
        }
      }
    }
  }
}
for (const f of ['_atomic', '_atomic.bin']) rmSync(`build/${f}`, { force: true });
for (const op of Object.keys(MODEL)) if (!seenOps.has(op)) fail(`no t_${op}_ in tests/atomic.c`);
if (!caught) fail('t_plain_2, an add with no cli, was never caught out');

if (bad) { console.log(`FAIL  tests/atomic-check.mjs: ${bad} wrong of ${runs}`); process.exit(1); }
console.log(`ok    tests/atomic-check.mjs: ${seenOps.size - 1} operations of 1, 2, 4 and 8 bytes and 4 of a struct, at -O0, -Os and -O2, `
            + `${runs} runs, an interrupt at every instruction`);
