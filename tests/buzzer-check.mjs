#!/usr/bin/env node
// =============================================================================
// buzzer-check.mjs - tools/fpga-system.sv's FRUCTUS_BUZZER, on its pins
// =============================================================================
//
//   node tests/buzzer-check.mjs
//
// A program on the whole system, built with a-terminal's devices, stores 3 to
// 0x043c, waits, stores 0, and then 3 again and halts.  What is checked:
//
//   - off, from reset and after the 0: amp_sd_n and audio_out low throughout;
//   - on: amp_sd_n high, and audio_out bursts of 16 display lines, 12,800
//     clocks, one clock in four high, and silences as long: 984 Hz, a quarter
//     of full scale;
//   - a reset, the boot button's, silences one left on.
//
// Needs iverilog and yosys's ice40 cell models.  Skips with a message when
// either is absent.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { assemble } from './harness.mjs';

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
  console.log('skip  tests/buzzer-check.mjs: iverilog or the ice40 cell models not installed');
  process.exit(0);
}
mkdirSync('build', { recursive: true });

const HALF = 16 * 800;            // 16 lines of the standard timing
const src = `
mov  r1, #0x43c
mov  r3, #300
quiet: add r3, r3, #-1
br   ne, r3, #0, quiet
mov  r0, #3
st   r0, [r1, #0]
mov  r3, #22000
wait: add r3, r3, #-1
br   ne, r3, #0, wait
mov  r0, #0
st   r0, [r1, #0]
mov  r3, #9000
rest: add r3, r3, #-1
br   ne, r3, #0, rest
mov  r0, #3
st   r0, [r1, #0]
halt
`;
writeFileSync('build/buzz-prog.s', src);
const { code } = assemble('build/buzz-prog.s');
rmSync('build/buzz-prog.s', { force: true });
writeFileSync('build/buzz-lo.hex', Array.from({ length: 16384 }, (_, w) =>
  ((code[2 * w] ?? 0) | (code[2 * w + 1] ?? 0) << 8).toString(16).padStart(4, '0')).join('\n') + '\n');

writeFileSync('build/buzz-tb.sv', `module tb;
    logic clk = 0, din = 1;
    wire hsync_n, vsync_n, audio_out, amp_sd_n; wire [2:0] red, green, blue;
    wire irq; pullup (irq);
    wire dp, dm, dp2, dm2; pulldown (dp); pulldown (dm); pulldown (dp2); pulldown (dm2);
    top #(.BOOT(0)) dut (.clk, .din, .irq, .hsync_n, .vsync_n, .red, .green, .blue,
                         .flash_sck(), .flash_cs_n(), .flash_mosi(), .flash_miso(1'b0),
                         .uart_rx(1'b1), .uart_tx(), .uart_cts_n(),
                         .usb_dp(dp), .usb_dm(dm), .usb_dp2(dp2), .usb_dm2(dm2),
                         .spi_cs0_n(), .spi_cs1_n(), .audio_out, .amp_sd_n);
    // A burst is highs no more than 8 clocks apart; \`stray' is a high with
    // the amplifier off, but for the clock its enable falls in.
    integer cyc = 0, last = -100, first = 0, highs = 0, stray = 0, odd = 0; reg amp = 0;
    always @(negedge clk) begin
        cyc = cyc + 1;
        if ((audio_out ^ audio_out) !== 1'b0 || (amp_sd_n ^ amp_sd_n) !== 1'b0) odd = odd + 1;
        if (amp_sd_n !== amp) begin $display("AMP %0d %0d", cyc, amp_sd_n); amp = amp_sd_n; end
        if (audio_out === 1'b1) begin
            if (!amp_sd_n) stray = stray + 1;
            if (cyc - last > 8) begin first = cyc; highs = 0; end
            highs = highs + 1; last = cyc;
        end else if (cyc - last == 9) $display("BURST %0d %0d %0d", first, last, highs);
    end
    integer n;
    initial begin
        $readmemh("build/buzz-lo.hex", dut.ram_lo.mem);
        repeat (4) begin #1 clk = 1; #1 clk = 0; end
        din = 0;
        for (n = 0; n < 400000 && !dut.halted && !dut.trapped; n = n + 1) begin #1 clk = 1; #1 clk = 0; end
        $display("END %b %b", dut.halted, dut.trapped);
        repeat (20) begin #1 clk = 1; #1 clk = 0; end
        $display("LEFT %b", amp_sd_n);
        din = 1; repeat (10) begin #1 clk = 1; #1 clk = 0; end
        $display("RESET %b %b", amp_sd_n, audio_out);
        $display("BAD %0d %0d", stray, odd);
        $finish;
    end
endmodule
`);
const DIR = process.env.FRUCTUS_RTL ?? 'rtl';
const RTL = ['cpu', 'classify', 'alu', 'ucode', 'lhs', 'dest', 'immgen', 'cond', 'compare', 'spiboot', 'uart', 'usb', 'spi',
  'video/video', 'video/timing', 'video/background', 'video/foreground', 'video/sprites'].map((m) => `${DIR}/${m}.sv`);
execFileSync('iverilog', ['-g2012', '-DFRUCTUS_BLIT', '-DFRUCTUS_UART', '-DFRUCTUS_USB', '-DFRUCTUS_SPI', '-DFRUCTUS_BUZZER',
  '-DNO_ICE40_DEFAULT_ASSIGNMENTS', '-o', 'build/buzz-tb.vvp', ...RTL, CELLS, 'tools/fpga-system.sv', 'build/buzz-tb.sv'],
  { stdio: ['ignore', 'ignore', 'inherit'] });
const out = execFileSync('vvp', ['-n', 'build/buzz-tb.vvp'], { encoding: 'utf8' });
for (const f of ['buzz-lo.hex', 'buzz-tb.sv', 'buzz-tb.vvp']) rmSync(`build/${f}`, { force: true });

let bad = 0;
const check = (what, ok, why = '') => { if (!ok) { bad++; console.log(`FAIL  tests/buzzer-check.mjs: ${what}: ${why}`); } };
const rows = (tag) => [...out.matchAll(new RegExp(`^${tag} (.*)$`, 'gm'))].map((m) => m[1].split(' ').map(Number));
const amp = rows('AMP'), bursts = rows('BURST');
check('the program halts', /^END 1 0$/m.test(out), out);
check('the amplifier goes on, off and on', amp.map((a) => a[1]).join('') === '1010', amp.join(' '));
const [on, off] = [amp[0]?.[0], amp[1]?.[0]];
const inside = bursts.filter(([a, b]) => a > on + 16 && b < off - 16);
check('whole bursts while it is on', inside.length >= 2, `${inside.length}`);
for (const [a, b, n] of inside) {
  check('a burst is 16 lines', Math.abs(b - a - HALF) <= 8, `${b - a} clocks`);
  check('one clock in four is high', Math.abs(n - HALF / 4) <= 2, `${n} of ${b - a}`);
}
for (let i = 1; i < inside.length; i++)
  check('a period is 32 lines', Math.abs(inside[i][0] - inside[i - 1][0] - 2 * HALF) <= 8, `${inside[i][0] - inside[i - 1][0]} clocks`);
check('silent while it is off', /^BAD [01] 0$/m.test(out), /^BAD.*$/m.exec(out)?.[0]);
check('a reset silences it', /^LEFT 1$/m.test(out) && /^RESET 0 0$/m.test(out), /^RESET.*$/m.exec(out)?.[0]);
if (bad) process.exit(1);
console.log(`ok    tests/buzzer-check.mjs: ${inside.length} bursts of 16 lines, a quarter high, ${(25.2e6 / (2 * HALF)).toFixed(0)} Hz at 25.2 MHz; `
          + 'off, silent, and a reset stops it');
