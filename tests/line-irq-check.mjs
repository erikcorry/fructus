#!/usr/bin/env node
// =============================================================================
// line-irq-check.mjs - the display's line interrupt, in the RTL and tools/gpu.js
// =============================================================================
//
//   node tests/line-irq-check.mjs
//
// One program, run on the whole system, tools/fpga-system.sv, and on
// tools/sim.js with tools/gpu.js, at the standard 525-line timing.  It turns
// the line interrupt on, and its handler logs the status word on each entry
// and writes 0x0486 again, which clears the flag and keeps it on.  What is
// checked, on both:
//
//   - the handler is entered once every eighth line, those of 8n: the
//     status's signed line is 488 in the front porch, then -32, -24, -16, -8
//     in the back porch - the sync's two lines, 490 and 491, and the back
//     porch's first, -33, are not of 8n - then 0, 8, 16 ... - with the blank
//     bit set before 0 and the pending flag, bit 14, set at every entry;
//   - with 0x0486's bit 0 clear and interrupts on, a line's flag rises in the
//     status but the handler is not entered.
//
// The RTL needs iverilog and yosys's ice40 cell models, and skips with a
// message when either is absent; the simulator's half runs regardless.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { assemble } from './harness.mjs';
import { loadSpec } from '../tools/isa.js';
import { Machine } from '../tools/sim.js';
import { Gpu } from '../tools/gpu.js';
import { CORE, CORE_DEFS, MICRO } from './core.mjs';

const have = (cmd) => {
  try { execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }); return true; }
  catch { return false; }
};
const CELLS = (() => {
  try {
    const dir = execFileSync('yosys-config', ['--datdir'], { encoding: 'utf8' }).trim();
    return `${dir}/ice40/cells_sim.v`;
  } catch { return '/usr/share/yosys/ice40/cells_sim.v'; }
})();
mkdirSync('build', { recursive: true });

const spec = loadSpec(), io = spec.cpu.io;
const WORDS = 16384;
const RESULT = 0x6000;       // the count, then the log, a word an entry
const ENTRIES = 12;
const OFF = RESULT + 2 * (ENTRIES + 2);   // the second half's two words

const src = `
        mov  sp, #0x7000
        mov  r0, #0x7800
        mov  r1, #${io.shadow_isp}
        st   r0, [r1]              ; the interrupt stack
        mov  r1, #0x480
        mov  r0, #8
        st   r0, [r1]              ; the late bit, on throughout
        mov  r4, #${RESULT}
        mov  r0, #1
        st   r0, [r1, #6]          ; the line interrupt on, its flag cleared
        mov  r5, #1
        sei
        mov  r2, #${ENTRIES}
wait:   ld   r0, [r4, #0]
        br   ne, r0, r2, wait
        cli
        mov  r0, #0
        st   r0, [r1, #6]          ; off, and the flag cleared
        sei
        mov  r3, #2500             ; some 10,000 cycles, over eight lines
dly:    add  r3, r3, #-1
        br   ne, r3, #0, dly
        cli
        ld   r0, [r4, #0]
        st   r0, [r4, #${OFF - RESULT}]       ; still ${ENTRIES}: not entered
        ld   r0, [r1, #4]
        st   r0, [r4, #${OFF - RESULT + 2}]   ; the flag up all the same
        halt

handler:
        push r0, r2
        ld   r0, [r1, #4]          ; the status, flag and line
        mov  r2, #1
        st   r2, [r1, #6]          ; clear the flag, and stay on
        ld   r2, [r4, #0]
        add  r2, r2, #1
        st   r2, [r4, #0]
        add  r2, r2, r2
        add  r2, r2, r4
        st   r0, [r2, #0]          ; log[count]
        pop  r2, r0
        rti
`;
writeFileSync('build/lirq-prog.s', src.split('\n').map((l) => l.trim()).join('\n') + '\n');
const { code, syms } = assemble('build/lirq-prog.s');
rmSync('build/lirq-prog.s', { force: true });
const VECTOR = spec.cpu.vectors.irq0 + 4 * spec.cpu.irq.line;
writeFileSync('build/lirq-vec.s', `jmp 0x${syms.get('handler').toString(16)}\n`);
const vec = [...assemble('build/lirq-vec.s').code];
rmSync('build/lirq-vec.s', { force: true });

// What the log must say: the lines of 8n after the one the program started
// in, 480.
const status = (line) => (line < 0 || line >= 480 ? 0x8000 : 0) | 0x4000 | (line & 0x3ff);
const want = [];
for (let l = 481; want.length < ENTRIES; l = l === 491 ? -33 : l + 1) if ((l & 7) === 0) want.push(status(l));
const hex4 = (v) => v.toString(16).padStart(4, '0');
const DISPLAY_LINE = (s) => ((s & 0x3ff) ^ 0x200) - 0x200;

let bad = 0;
const check = (what, ok, why = '') => {
  if (!ok) { bad++; console.log(`FAIL  ${what}${why ? `: ${why}` : ''}`); }
};
function judge(who, word, halted) {
  check(`${who}: the program halts`, halted);
  const log = Array.from({ length: ENTRIES }, (_, k) => word(RESULT + 2 + 2 * k));
  const first = log.findIndex((v, k) => v !== want[k]);
  check(`${who}: one entry each line of 8n, 488 on, through the blank`, first < 0,
        first < 0 ? '' : `entry ${first} is ${hex4(log[first])}, want ${hex4(want[first])}`);
  check(`${who}: not entered with the enable clear`, word(OFF) === ENTRIES, `${word(OFF)} entries`);
  check(`${who}: the flag still rises with the enable clear`, (word(OFF + 2) & 0x4000) !== 0,
        hex4(word(OFF + 2)));
}

// --- the simulator ---------------------------------------------------------------
{
  const m = new Machine(spec, { io: true, micro: MICRO });
  m.load(code);
  vec.forEach((b, k) => { m.mem[VECTOR + k] = b; });
  const gpu = new Gpu(m);
  m.irq = () => (gpu.irq() ? spec.cpu.irq.line : -1);
  m.pc = 0;
  const why = m.run({ max: 200000 });
  judge('tools/gpu.js', (a) => m.mem[a] | m.mem[a + 1] << 8, why === 'halted');
}

// --- the RTL ---------------------------------------------------------------------
if (!have('iverilog') || !existsSync(CELLS)) {
  console.log('skip  the RTL half of tests/line-irq-check.mjs: iverilog or the ice40 cell models not installed');
} else {
  const prog = Array.from({ length: WORDS }, (_, w) => (code[2 * w] ?? 0) | ((code[2 * w + 1] ?? 0) << 8));
  const hiWords = new Array(WORDS).fill(0);
  vec.forEach((b, k) => {
    const w = ((VECTOR + k) & 0x7fff) >> 1, hi = (VECTOR + k) & 1;
    hiWords[w] = hi ? (hiWords[w] & 0x00ff) | (b << 8) : (hiWords[w] & 0xff00) | b;
  });
  const hex = (a) => a.map(hex4).join('\n') + '\n';
  writeFileSync('build/lirq-lo.hex', hex(prog));
  writeFileSync('build/lirq-hi.hex', hex(hiWords));
  const N = ENTRIES + 4;
  writeFileSync('build/lirq-tb.sv', `module tb;
    logic clk = 0, din = 1;
    wire hsync_n, vsync_n; wire [2:0] red, green, blue;
    top #(.BOOT(0)) dut (.clk, .din, .irq(1'b1), .hsync_n, .vsync_n, .red, .green, .blue,
                         .flash_sck(), .flash_cs_n(), .flash_mosi(), .flash_miso(1'b0));
    integer cyc, k;
    initial begin
        $readmemh("build/lirq-lo.hex", dut.ram_lo.mem);
        $readmemh("build/lirq-hi.hex", dut.ram_hi.mem);
        repeat (4) begin #1 clk = 1; #1 clk = 0; end
        din = 0;
        for (cyc = 0; cyc < 200000 && !dut.halted && !dut.trapped; cyc = cyc + 1) begin
            #1 clk = 1; #1 clk = 0;
        end
        repeat (2) begin #1 clk = 1; #1 clk = 0; end
        $display("END %0d %0d %0d", dut.halted, dut.trapped, cyc);
        for (k = 0; k < ${N}; k = k + 1) $display("R %0d %h", k, dut.ram_lo.mem[${RESULT >> 1} + k]);
        // A reset turns the line interrupt and the irq pin off, whatever
        // the program before it left on.
        force dut.line_ie = 1'b1; force dut.pin_ie = 1'b1;
        #1 clk = 1; #1 clk = 0;
        release dut.line_ie; release dut.pin_ie;
        $display("ON %0d %0d", dut.line_ie, dut.pin_ie);
        din = 1;
        repeat (4) begin #1 clk = 1; #1 clk = 0; end
        $display("RESET %0d %0d", dut.line_ie, dut.pin_ie);
        $finish;
    end
endmodule
`);
  const DIR = process.env.FRUCTUS_RTL ?? 'rtl';
  const RTL = [...CORE, 'spiboot']
    .map((m) => `${DIR}/${m}.sv`);
  const VIDEO = ['video', 'timing', 'background', 'foreground', 'sprites'].map((m) => `${DIR}/video/${m}.sv`);
  execFileSync('iverilog', ['-g2012', '-DFRUCTUS_BLIT', ...CORE_DEFS, '-DNO_ICE40_DEFAULT_ASSIGNMENTS',
    '-o', 'build/lirq-tb.vvp', ...RTL, ...VIDEO, CELLS, 'tools/fpga-system.sv', 'build/lirq-tb.sv'],
    { stdio: ['ignore', 'ignore', 'ignore'] });
  const out = execFileSync('vvp', ['-n', 'build/lirq-tb.vvp'], { encoding: 'utf8' });
  for (const f of ['lirq-lo.hex', 'lirq-hi.hex', 'lirq-tb.sv', 'lirq-tb.vvp']) rmSync(`build/${f}`, { force: true });
  const R = new Map([...out.matchAll(/^R (\d+) ([0-9a-fx]+)$/gm)].map((m) => [+m[1], parseInt(m[2], 16)]));
  const end = /^END (\d) (\d) (\d+)$/m.exec(out);
  judge('tools/fpga-system.sv', (a) => R.get((a - RESULT) >> 1), end && end[1] === '1' && end[2] === '0');
  check('tools/fpga-system.sv: a reset turns the line interrupt and the irq pin off',
        /^ON 1 1$/m.test(out) && /^RESET 0 0$/m.test(out), out.split('\n').filter((l) => /^(ON|RESET)/.test(l)).join(', '));
}

if (bad) { console.log(`FAIL  tests/line-irq-check.mjs: ${bad} wrong`); process.exit(1); }
console.log(`ok    tests/line-irq-check.mjs: ${ENTRIES} line interrupts, lines of 8n from 488 through the blank to ${
  DISPLAY_LINE(want[ENTRIES - 1])}, in the RTL and tools/gpu.js`);
