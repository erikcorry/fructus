#!/usr/bin/env node
// =============================================================================
// game-check.mjs - tools/fpga-system.sv as tools/builds.mjs's a-game
// =============================================================================
//
//   node tests/game-check.mjs
//
// The whole system with a-game's own options and modules, from tools/fpga.mjs,
// so what runs here is what the bitstream is made of, but for its boot, which
// is tests/boot-check.mjs --warm's.  The PLL's model has nothing in it: the
// test bench drives its output, and the pixel clock comes from tmds.sv.
//
// A program turns the amplifier on, every gain off, and stores samples to the
// sound engine's pcm register.  What is checked:
//
//   - audio_out's density follows the sample: a half for 0, a quarter up or
//     down for full scale either way;
//   - the engine keeps HDMI's pace, four samples in 525 clocks, so a program
//     plays at b-game's pitch;
//   - amp_sd_n low from reset until the program sets it;
//   - VGA's hsync every 800 clocks, and HDMI's clock lane 1111100000 with
//     each n pin its p pin's opposite.
//
// Needs iverilog and yosys's ice40 cell models.  Skips with a message when
// either is absent.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { assemble } from './harness.mjs';
import { BUILDS } from '../tools/builds.mjs';
import { defines, modules } from '../tools/fpga.mjs';
import { MICRO } from './core.mjs';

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
if (!have('iverilog') || !existsSync(CELLS)) {
  console.log('skip  tests/game-check.mjs: iverilog or the ice40 cell models not installed');
  process.exit(0);
}
mkdirSync('build', { recursive: true });

const PHASE = 0x600;             // which sample is playing, 1 on
const LEVELS = [[0, 0.5], [0x7fff, 0.75], [0x8000, 0.25]];
const src = `
mov  r2, #0x440
mov  r0, #0
${[0x34, 0x36, 0x38, 0x3a].map((o) => `st   r0, [r2, #${o}]`).join('\n')}
mov  r1, #0x43c
mov  r0, #1
st   r0, [r1, #0]
mov  r4, #${PHASE}
${LEVELS.map(([v], i) => `mov  r0, #${v}
st   r0, [r2, #0x3c]
mov  r3, #400
gap${i}: add r3, r3, #-1
br   ne, r3, #0, gap${i}
mov  r0, #${i + 1}
st   r0, [r4, #0]
mov  r3, #3000
play${i}: add r3, r3, #-1
br   ne, r3, #0, play${i}
mov  r0, #0
st   r0, [r4, #0]`).join('\n')}
halt
`;
writeFileSync('build/game-prog.s', src);
const { code } = assemble('build/game-prog.s');
rmSync('build/game-prog.s', { force: true });
writeFileSync('build/game-lo.hex', Array.from({ length: 16384 }, (_, w) =>
  ((code[2 * w] ?? 0) | (code[2 * w + 1] ?? 0) << 8).toString(16).padStart(4, '0')).join('\n') + '\n');

writeFileSync('build/game-tb.sv', `module tb;
    logic ser = 0, clk12 = 0, din = 1;
    wire hsync_n, vsync_n, audio_out, amp_sd_n; wire [2:0] red, green, blue; wire [3:0] tp, tn;
    wire irq; pullup (irq);
    wire dp, dm, dp2, dm2; pulldown (dp); pulldown (dm); pulldown (dp2); pulldown (dm2);
    top #(.BOOT(0)) dut (.clk12, .tmds_p(tp), .tmds_n(tn), .din, .irq, .hsync_n, .vsync_n, .red, .green, .blue,
                         .flash_sck(), .flash_cs_n(), .flash_mosi(), .flash_miso(1'b0),
                         .usb_dp(dp), .usb_dm(dm), .usb_dp2(dp2), .usb_dm2(dm2),
                         .spi_cs0_n(), .spi_cs1_n(), .audio_out, .amp_sd_n);
    always #5 ser = ~ser;
    always #52 clk12 = ~clk12;          // not quite 12 MHz to the 126, nor in phase
    initial force dut.clk5 = ser;       // the PLL's

    integer cyc = 0, k, phase, n [0:3], hi [0:3], early = 0, went = 0;
    integer hlast = -1, hbad = 0, hs = 0, wes = 0, wfirst = 0, wlast = 0; reg hq = 1;
    initial for (k = 0; k < 4; k = k + 1) begin n[k] = 0; hi[k] = 0; end
    always @(negedge dut.clk) if (!din) begin
        cyc = cyc + 1;
        phase = dut.ram_lo.mem[${PHASE >> 1}];
        if (phase >= 1 && phase <= 3) begin n[phase] = n[phase] + 1; hi[phase] = hi[phase] + (audio_out === 1'b1); end
        if (amp_sd_n !== 1'b0 && !went) begin went = 1; early = cyc; end
        if (hq && hsync_n === 1'b0) begin
            if (hlast >= 0) begin hs = hs + 1; if (cyc - hlast != 800) hbad = hbad + 1; end
            hlast = cyc;
        end
        hq = hsync_n;
        if (dut.pcm_we === 1'b1) begin
            if (wes == 0) wfirst = cyc;
            wlast = cyc; wes = wes + 1;
        end
    end
    // The lanes a half cycle of the serial clock at a time.
    integer pairs = 0, unlike = 0, lane = 0, lbad = 0; reg [9:0] sh = 0;
    always @(ser) if (!din) begin
        #1 pairs = pairs + 1;
        if (lane > 20 && (tp ^ tn) !== 4'hf) unlike = unlike + 1;
        sh = {sh[8:0], tp[3]};
        lane = lane + 1;
        if (lane > 20 && sh[9:5] !== ~sh[4:0]) lbad = lbad + 1;
    end
    initial begin
        $readmemh("build/game-lo.hex", dut.ram_lo.mem);
        for (k = 0; k < 16384; k = k + 1) begin dut.fba.mem[k] = 0; dut.fbb.mem[k] = 0; end
        repeat (10) @(posedge dut.clk);
        // The sigma-delta's sample and accumulator, which nothing resets, as they
        // may start anywhere: unknown, the accumulator would stay so.
        #1 dut.snd.g_dac.dac.rA = 16'h8000; dut.snd.g_dac.dac.rQ = 16'h1234;
        $display("AMP %b", amp_sd_n);
        din = 0;
        for (k = 0; k < 120000 && !dut.halted && !dut.trapped; k = k + 1) @(posedge dut.clk);
        $display("END %b %b %0d", dut.halted, dut.trapped, cyc);
        for (k = 1; k <= 3; k = k + 1) $display("LEVEL %0d %0d", hi[k], n[k]);
        $display("ON %b %0d", amp_sd_n, early);
        $display("HSYNC %0d %0d", hs, hbad);
        $display("PACE %0d %0d", wes - 1, wlast - wfirst);
        $display("LANES %0d %0d %0d", pairs, unlike, lbad);
        $finish;
    end
endmodule
`);
const o = { ...BUILDS['a-game'].fpga, micro: MICRO };
execFileSync('iverilog', ['-g2012', ...defines(o).trim().split(/\s+/), '-DNO_ICE40_DEFAULT_ASSIGNMENTS',
  '-o', 'build/game-tb.vvp', ...modules(o).map((m) => `rtl/${m}.sv`), CELLS, 'tools/fpga-system.sv', 'build/game-tb.sv'],
  { stdio: ['ignore', 'ignore', 'inherit'] });
const out = execFileSync('vvp', ['-n', 'build/game-tb.vvp'], { encoding: 'utf8' });
for (const f of ['game-lo.hex', 'game-tb.sv', 'game-tb.vvp']) rmSync(`build/${f}`, { force: true });

let bad = 0;
const check = (what, ok, why = '') => { if (!ok) { bad++; console.log(`FAIL  tests/game-check.mjs: ${what}: ${why}`); } };
const rows = (tag) => [...out.matchAll(new RegExp(`^${tag} (.*)$`, 'gm'))].map((m) => m[1].split(' ').map(Number));
const [hs, pace, lanes, on] = ['HSYNC', 'PACE', 'LANES', 'ON'].map((t) => rows(t)[0] ?? []);
check('the program halts', /^END 1 0 /m.test(out), out);
const got = rows('LEVEL').map(([a, b]) => a / b);
LEVELS.forEach(([v, want], i) =>
  check(`the density for a sample of 0x${v.toString(16)}`, Math.abs(got[i] - want) < 0.01, `${got[i]}, not ${want}`));
check('the amplifier is off until the program sets it', /^AMP 0$/m.test(out) && on[0] === 1 && on[1] > 10, `${on}`);
check('hsync every 800 clocks', hs[0] > 10 && hs[1] === 0, `${hs}`);
check('four samples in 525 clocks', Math.abs(pace[1] / pace[0] * 4 - 525) < 1, `${pace[1]} clocks for ${pace[0]}`);
check('HDMI\'s pins are pairs, and its clock lane a clock', lanes[0] > 1000 && lanes[1] === 0 && lanes[2] === 0, `${lanes}`);
if (bad) process.exit(1);
console.log(`ok    tests/game-check.mjs: a-game as built: the jack at ${got.map((g) => g.toFixed(3)).join(', ')} for 0 and full scale either way, `
          + `at HDMI's pace, with VGA's sync and HDMI's lanes`);
