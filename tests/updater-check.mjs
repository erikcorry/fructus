#!/usr/bin/env node
// =============================================================================
// updater-check.mjs - tools/fpga-system.sv as tools/builds.mjs's b-updater
// =============================================================================
//
//   node tests/updater-check.mjs
//
// The whole system with b-updater's own options and modules, its clocks at
// their real periods, and a host on the USB-C's pins; tests/usbdev-check.mjs
// has the protocol, this the wiring: the pads' DDR registers, the pull-up on
// pin 10, and the three words as a program sees them, read in the late window.
// The program attaches, waits for a SETUP, and stores the status and the first
// word it read; the host wants a NAK to an IN before that, and an ACK to the
// SETUP.  The boot is tests/boot-check.mjs --warm's.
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

const CELLS = (() => {
  try { return `${execFileSync('yosys-config', ['--datdir'], { encoding: 'utf8' }).trim()}/ice40/cells_sim.v`; }
  catch { return '/usr/share/yosys/ice40/cells_sim.v'; }
})();
try { execFileSync('sh', ['-c', 'command -v iverilog'], { stdio: 'ignore' }); if (!existsSync(CELLS)) throw 0; }
catch {
  console.log('skip  tests/updater-check.mjs: iverilog or the ice40 cell models not installed');
  process.exit(0);
}
mkdirSync('build', { recursive: true });

const load = (at) => `mov r0, #8
st r0, [r4, #0]
nop
nop
nop
ld r2, [r1, #${at}]
mov r0, #0
st r0, [r4, #0]`;
writeFileSync('build/updater-prog.s', `mov r4, #0x480
mov r1, #0x430
mov r0, #8
st r0, [r1, #4]
wait:
${load(2)}
and r0, r2, #4
br eq, r0, #0, wait
mov r3, #0x600
st r2, [r3, #0]
${load(0)}
st r2, [r3, #2]
halt
`);
const { code } = assemble('build/updater-prog.s');
rmSync('build/updater-prog.s', { force: true });
writeFileSync('build/updater-lo.hex', Array.from({ length: 16384 }, (_, w) =>
  ((code[2 * w] ?? 0) | (code[2 * w + 1] ?? 0) << 8).toString(16).padStart(4, '0')).join('\n') + '\n');

// The host's packets as levels, a character a bit: J, K, 0 for SE0.
const packet = (bytes) => {
  let out = '', l = 1, ones = 0;
  const bit = (b) => { if (!b) l ^= 1; out += l ? 'J' : 'K'; ones = b ? ones + 1 : 0; if (ones === 6) { l ^= 1; ones = 0; out += l ? 'J' : 'K'; } };
  for (const b of [0x80, ...bytes]) for (let k = 0; k < 8; k++) bit(b >> k & 1);
  return `${out}00J`;
};
const crc5 = (v) => { let c = 0x1f; for (let k = 0; k < 11; k++) c = c >> 1 ^ ((c ^ v >> k) & 1 ? 0x14 : 0); return ~c & 0x1f; };
const crc16 = (d) => { let c = 0xffff; for (const b of d) for (let k = 0; k < 8; k++) c = c >> 1 ^ ((c ^ b >> k) & 1 ? 0xa001 : 0); return ~c & 0xffff; };
const token = (pid) => { const w = crc5(0) << 11; return packet([pid, w & 0xff, w >> 8]); };
const GET = [0x80, 6, 0, 1, 0, 0, 64, 0], c = crc16(GET);
const IN = token(0x69), SETUP = `${token(0x2d)}JJ${packet([0xc3, ...GET, c & 0xff, c >> 8])}`;
const answer = (pid) => packet([pid]).slice(0, -1);

writeFileSync('build/updater-tb.sv', `\`timescale 1ps/1ps
module tb;
    reg ser = 0, clk12 = 0, din = 1;
    always #3968 ser = ~ser;
    initial begin #17000; forever #41667 clk12 = ~clk12; end
    wire [3:0] tp, tn; wire irq; pullup (irq);
    reg h_oe = 0, h_dp = 0, h_dm = 0;
    wire pu, dp, dm;
    pulldown (weak0) (dp); pulldown (weak0) (dm);   // the 15k
    assign (pull1, pull0) dp = pu;      // the 1.5k, over them
    assign dp = h_oe ? h_dp : 1'bz, dm = h_oe ? h_dm : 1'bz;
    top #(.BOOT(0)) dut (.clk12, .tmds_p(tp), .tmds_n(tn), .din, .irq,
                         .flash_sck(), .flash_cs_n(), .flash_mosi(), .flash_miso(1'b0),
                         .usbd_dp(dp), .usbd_dm(dm), .usbd_pu(pu), .spi_cs0_n(), .spi_cs1_n(),
                         .jmp_slot0_n(1'b1), .jmp_updater_n(1'b1));
    initial force dut.clk5 = ser;                // the PLL's
    integer k; reg [7:0] ch;
    task send(input [8*400-1:0] p, input integer n); begin
        h_oe = 1;
        for (k = n - 1; k >= 0; k = k - 1) begin
            ch = p[8*k +: 8]; h_dp = ch == "J"; h_dm = ch == "K"; #83333;
        end
        h_oe = 0;
    end endtask
    // What the device sends, a level a bit, from its first K.
    task hear(input [8*8-1:0] what); integer n; begin
        n = 0;
        while (!(dp === 0 && dm === 1) && n < 1700) begin #1000; n = n + 1; end
        $write("%0s ", what); if (n == 1700) $write("nothing"); else begin
            #41667;
            for (n = 0; n < 40 && !(n > 17 && dp === 1); n = n + 1) begin
                $write("%s", dp === 1 && dm === 0 ? "J" : dp === 0 && dm === 1 ? "K" : dp === 0 && dm === 0 ? "0" : "x"); #83333;
            end
        end
        $write("\\n"); #500000;
    end endtask
    initial begin
        $readmemh("build/updater-lo.hex", dut.ram_lo.mem);
        for (k = 0; k < 16384; k = k + 1) begin dut.fba.mem[k] = 0; dut.fbb.mem[k] = 0; end
        #1000000 $display("BEFORE %b %b", pu, dp);
        // The bit clock's state, unknown since the pads' first clocks; from any
        // value an idle line settles it in 16 steps.
        dut.port.bq = 8'h05;
        din = 0;
        for (k = 0; k < 2000 && pu !== 1'b1; k = k + 1) #10000;
        #1000000 $display("ATTACHED %b %b", pu, dp);
        send("${IN}", ${IN.length}); hear("IN");
        send("${SETUP}", ${SETUP.length}); hear("SETUP");
        for (k = 0; k < 3000 && !dut.halted && !dut.trapped; k = k + 1) #10000;
        $display("END %b %b %h %h", dut.halted, dut.trapped, dut.ram_lo.mem[${0x600 >> 1}], dut.ram_lo.mem[${0x602 >> 1}]);
        $finish;
    end
endmodule
`);
const o = { ...BUILDS['b-updater'].fpga, micro: MICRO };
execFileSync('iverilog', ['-g2012', ...defines(o).trim().split(/\s+/), '-DNO_ICE40_DEFAULT_ASSIGNMENTS',
  '-o', 'build/updater-tb.vvp', ...modules(o).map((m) => `rtl/${m}.sv`), CELLS, 'tools/fpga-system.sv', 'build/updater-tb.sv'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
const out = execFileSync('vvp', ['-n', 'build/updater-tb.vvp'], { encoding: 'utf8' });
for (const f of ['updater-lo.hex', 'updater-tb.sv', 'updater-tb.vvp']) rmSync(`build/${f}`, { force: true });

let bad = 0;
const check = (what, ok) => { if (!ok) { bad++; console.log(`FAIL  tests/updater-check.mjs: ${what}:\n${out}`); } };
check('the pull-up is let go until the program attaches', /^BEFORE z 0$/m.test(out));
check('and high then', /^ATTACHED 1 1$/m.test(out));
check('a NAK to an IN', out.includes(`IN ${answer(0x5a)}\n`));
check('an ACK to a SETUP', out.includes(`SETUP ${answer(0xd2)}\n`));
// Status: setup, and D+ high.  Data: 11 bytes, DATA0's PID first.
check('the program read them', /^END 1 0 0044 0bc3$/m.test(out));
if (bad) process.exit(1);
console.log('ok    tests/updater-check.mjs: b-updater as built: attached by pin 10, a NAK and an ACK on the USB-C, and the SETUP read by the program');
