// =============================================================================
// condimm5.js - the packed branch's conditions, as the compare logic tests them
// =============================================================================
//
// For tools/gen-cond.js, the pipelined processor's, and tools/gen-micro.js,
// the microcoded one's.  Both compute rhs - lhs and test its flags by a cond3
// index and a negate bit; tools/gen-cond.js's header says why an entry of the
// table has to be turned round for that.
// =============================================================================

import { test } from './sim.js';

export function condimm5(spec) {
const NAMES = spec.optype.cond3.names;
const idx = (n) => {
  const i = NAMES.indexOf(n);
  if (i < 0) throw new Error(`cond3 has no ${n}`);
  return i;
};

// --- the compare unit's reading of (cond3 index, negate) ----------------------
// On the flags of x - y, where x is rhs and y is lhs.  This is rtl/compare.sv's
// formula, restated; tests/rtl-check.mjs checks the circuit itself.
const STRUCT = ['lt', 'lo', 'le', 'ls', 'eq', 'ne', 'vs', 'vc'];
if (STRUCT.some((n, i) => NAMES[i] !== n))
  throw new Error(`cond3 is ${NAMES.join(' ')}; rtl/compare.sv's condition logic assumes ${STRUCT.join(' ')}`);
const hw = (c, neg, x, y) => {
  x &= 0xffff; y &= 0xffff;
  const r = (x - y) & 0xffff;
  const z = r === 0, n = (r & 0x8000) !== 0, carry = x >= y;
  const v = ((x ^ y) & (x ^ r) & 0x8000) !== 0;
  const ord = (c & 1) ? !carry : n !== v;
  const base = (c & 4) ? ((c & 2) ? v : z) : (ord || ((c & 2) !== 0 && z));
  const inv = (c & 4) !== 0 && (c & 1) !== 0;
  return (base !== inv) !== (neg !== 0);
};

// --- the packed table: mirrored, then negated where cond3 cannot say it ------
const MIRROR = { eq: 'eq', ne: 'ne', lt: 'gt', le: 'ge', gt: 'lt', ge: 'le',
                 lo: 'hi', ls: 'hs', hi: 'lo', hs: 'ls' };
const EXPRESS = { lt: ['lt', 0], le: ['le', 0], lo: ['lo', 0], ls: ['ls', 0], eq: ['eq', 0], ne: ['ne', 0],
                  gt: ['le', 1], ge: ['lt', 1], hi: ['ls', 1], hs: ['lo', 1] };
const table = spec.optype.condimm5.values.map(([C, k], i) => {
  if (!(C in MIRROR)) throw new Error(`condimm5[${i}]: ${C} has no mirror; overflow is not symmetric`);
  const [name, neg] = EXPRESS[MIRROR[C]];
  const c = idx(name);
  for (let x = 0; x < 65536; x++)
    if (hw(c, neg, k, x) !== test(C, x, k, 16))
      throw new Error(`condimm5[${i}] ${C} #${k}: ${neg ? 'not ' : ''}${name} on imm - R[a] is wrong at R[a] = ${x}`);
  return { i, C, k, name, neg, c };
});
const cases = table.map((e) =>
  `        5'd${e.i}: tab = 4'b${e.neg}_${e.c.toString(2).padStart(3, '0')};    // ${e.C} #${e.k}`).join('\n')
  + (table.length < 32 ? `\n        default: tab = 4'bx_xxx;    // free: no instruction encodes it` : '');

return { NAMES, idx, hw, table, cases };
}
