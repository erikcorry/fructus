#!/usr/bin/env node
// =============================================================================
// reboot-check.mjs - tools/fpga-system.sv booted from states a program left
// =============================================================================
//
//   node tests/reboot-check.mjs [case ...]
//
// tests/boot-check.mjs boots from power-up, and again from a program that has
// touched nothing, with a flash that is awake.  This boots from the rest:
//
//   asleep        power-up with the flash in deep power-down, where the FPGA's
//                 own configuration leaves it (icepack's -s says otherwise):
//                 it answers nothing until a 0xab, and then only 3 us later
//   soft-N        a soft boot, a store to [cpu.io] spi_boot, by a program that
//                 had set the display's mode to N
//   button-N      the boot button, bouncing, pressed in mode N, and pressed
//                 again while the image is being read
//
// What is checked, for each:
//
//   - the last read command was 0x03 and the page wanted;
//   - all 64 KB of the image are in the processor's two SPRAMs.  What was
//     there before is in no image, so a word not written shows;
//   - the mode's flops are as at power-up, all 0: the program booted did not
//     choose the last one's, and may load from above 0x8000 at once;
//   - the program at 0 runs, and sums 256 bytes from each half of the image.
//
// THE FIRST BOOT IS CUT SHORT but for `asleep': spiboot's count is put at its
// end, past the wake, and the memory preloaded, since tests/boot-check.mjs has that boot, and
// the time is this check's.  The cases are one compiled bench, run in parallel.
//
// Needs iverilog and yosys's ice40 cell models.  Skips with a message when
// either is absent.
// =============================================================================

import { execFileSync, execFile } from 'node:child_process';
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
  console.log('skip  tests/reboot-check.mjs: iverilog or the ice40 cell models not installed');
  process.exit(0);
}
mkdirSync('build', { recursive: true });

const HOME = 0x08, PAGE = 0x0c;       // spiboot's own image, and the soft boot's
// Every use of the buffer not shown - BLIT, WRITETHRU, COPY - with B shown and
// with A, and the late bit alone.  0 is the control.
const CASES = [
  { name: 'asleep', page: HOME, args: ['+asleep'] },
  ...[0, 3, 5, 6, 8].map((mode) => ({ name: `soft-${mode}`, mode, page: PAGE, args: ['+soft', `+mode=${mode}`] })),
  ...[0, 7].map((mode) => ({ name: `button-${mode}`, mode, page: HOME, args: ['+button', `+mode=${mode}`] })),
];
const asked = process.argv.slice(2);
for (const a of asked) if (!CASES.some((c) => c.name === a)) {
  console.log(`FAIL  tests/reboot-check.mjs: no case ${a}; there are ${CASES.map((c) => c.name).join(', ')}`);
  process.exit(1);
}
const cases = CASES.filter((c) => !asked.length || asked.includes(c.name));

// --- the images ----------------------------------------------------------------
// One program in both.  What it does after its sum is the image's words at
// ACT, which the test bench sets: 0 halts, 1 sets the mode at ACT + 2 and
// soft-boots, 2 sets the mode and spins, for the button.
const LOW = 0x2000, HIGH = 0x9000, RESULT = 0x0600, ACT = 0x0604;
const src = `
        mov  r0, #0
        mov  r1, #${LOW}
        mov  r2, #${LOW + 256}
low:    ld8  r3, [r1, #0]
        add  r0, r0, r3
        add  r1, r1, #1
        br   lo, r1, r2, low
        mov  r1, #${HIGH}
        mov  r2, #${HIGH + 256}
high:   ld8  r3, [r1, #0]
        add  r0, r0, r3
        add  r1, r1, #1
        br   lo, r1, r2, high
        mov  r4, #${RESULT}
        st   r0, [r4, #0]
        mov  r4, #${ACT}
        ld   r3, [r4, #0]
        ld   r0, [r4, #2]
        br   eq, r3, #0, done
        mov  r4, #0x480
        st   r0, [r4, #0]
        nop
        nop
        nop
        br   eq, r3, #2, spin
        mov  r4, #0x43e
        mov  r0, #${PAGE}
        st   r0, [r4, #0]
spin:   jmp  spin
done:   halt
`;
const tag = `build/reboot-${process.pid}`;
writeFileSync(`${tag}.s`, src.split('\n').map((l) => l.trim()).join('\n') + '\n');
const { code } = assemble(`${tag}.s`);
rmSync(`${tag}.s`, { force: true });

let s = 2654435761;
const rnd = () => (s ^= s << 13, s ^= s >>> 17, s ^= s << 5, s >>> 0);
const makeImage = () => {
  const image = Array.from({ length: 65536 }, () => rnd() & 0xff);
  code.forEach((b, k) => { image[k] = b; });
  image.fill(0, ACT, ACT + 4);
  image[0x0480] = 0x06;               // a byte that would set a mode
  image[0x0481] = 0x00;
  return image;
};
const images = { [HOME]: makeImage(), [PAGE]: makeImage() };
const sumOf = (m) => [LOW, HIGH].reduce((n, t) => n + m.slice(t, t + 256).reduce((a, b) => a + b, 0), 0) & 0xffff;
writeFileSync(`${tag}.hex`, [...images[HOME], ...images[PAGE]].map((b) => b.toString(16).padStart(2, '0')).join('\n') + '\n');

writeFileSync(`${tag}.sv`, `module tb;
    logic clk = 0, din = 0;
    wire hsync_n, vsync_n; wire [2:0] red, green, blue;
    wire flash_sck, flash_cs_n, flash_mosi;
    logic flash_miso = 1;
    wire irq; pullup (irq);
    top dut (.clk, .din, .irq, .hsync_n, .vsync_n, .red, .green, .blue,
             .flash_sck, .flash_cs_n, .flash_mosi, .flash_miso, .spi_cs0_n(), .spi_cs1_n());
    always #10 clk = ~clk;              // 40 ns a cycle, so 2 ns a unit

    // THE FLASH: 0x03 and 0xab.  Page ${HOME} and ${PAGE} hold the images.  Asleep, or
    // within tRES1 of its 0xab, 3 us, it takes no command and drives nothing,
    // and the line floats high.
    logic [7:0] flash [0:131071];
    logic [31:0] cmd = 0, last = 0;
    logic asleep = 0, deaf = 1;
    time ready = 0;
    integer bits = 0, reads = 0, b, a;
    always @(negedge flash_cs_n) begin bits = 0; deaf = $time < ready; end
    always @(posedge flash_cs_n) begin
        // Released as it is deselected, whatever followed the command's byte.
        if (asleep && !deaf && bits >= 8 && 8'(cmd >> ((bits > 32 ? 32 : bits) - 8)) == 8'hab) begin
            asleep = 0; ready = $time + 1500;
        end
        bits = 0;
        flash_miso <= #3 1'b1;
    end
    always @(posedge flash_sck) if (flash_cs_n === 1'b0) begin
        if (bits < 32) cmd = {cmd[30:0], flash_mosi};
        bits = bits + 1;
        if (bits == 32 && !deaf && !asleep && cmd[31:24] == 8'h03) begin reads = reads + 1; last = cmd; end
    end
    always @(negedge flash_sck)
        if (flash_cs_n === 1'b0 && bits >= 32 && !deaf && !asleep && cmd[31:24] == 8'h03) begin
            b = bits - 32;
            a = cmd[15:0] - 16'h2000 + b / 8;
            flash_miso <= #3 (a > 65535 ? 8'hff : cmd[23:16] == 8'd${HOME} ? flash[a]
                              : cmd[23:16] == 8'd${PAGE} ? flash[65536 + a] : 8'hff) >> (7 - b % 8);
        end

    integer cyc, k, bad, base, mode = 0;
    logic [15:0] want, got;
    task press(input integer held);     // the button, its contacts bouncing
        begin
            for (k = 1; k < 6; k = k + 1) begin
                din = 1; repeat (k) @(posedge clk);
                din = 0; repeat (7 - k) @(posedge clk);
            end
            din = 1; repeat (held) @(posedge clk);
            din = 0; repeat (3) @(posedge clk);
            din = 1; repeat (2) @(posedge clk);
            din = 0;
        end
    endtask
    initial begin
        $readmemh("${tag}.hex", flash);
        for (k = 0; k < 16384; k = k + 1) begin dut.ram_lo.mem[k] = 16'hxxxx; dut.ram_hi.mem[k] = 16'hxxxx; end
        base = 0;
        if ($test$plusargs("asleep")) asleep = 1;
        // tests/boot-check.mjs says why: the microcode ROM's unknown output.
        repeat (4) @(posedge clk);
        #1 dut.u.u.word = 32'h00000008;
        if (!$test$plusargs("asleep")) begin
            void'($value$plusargs("mode=%d", mode));
            flash[${ACT}] = $test$plusargs("soft") ? 8'd1 : 8'd2;
            flash[${ACT + 2}] = 8'(mode);
            for (k = 0; k < 16384; k = k + 1) begin
                dut.ram_lo.mem[k] = {flash[2 * k + 1], flash[2 * k]};
                dut.ram_hi.mem[k] = {flash[32769 + 2 * k], flash[32768 + 2 * k]};
            end
            repeat (20) @(posedge clk);
            #1 dut.g_boot.sb.n = dut.g_boot.sb.END - 1; dut.g_boot.sb.wake = 0;
            cyc = 0;
            // The mode's flops when the boot begins, kept from before it.
            if ($test$plusargs("soft")) begin
                base = 65536;
                while (dut.go !== 1'b1 && cyc < 20000) begin @(negedge clk); cyc = cyc + 1; end
            end else begin
                repeat (12000) @(negedge clk);
                flash[${ACT}] = 8'd0;   // the image's program is to halt this time
            end
            $display("LEFT %b%b%b%b%b %0d %h", dut.want_a, dut.copy, dut.blit, dut.fb_st, dut.late_m,
                     cyc, dut.ram_lo.mem[${RESULT >> 1}]);
            // Nothing of what is there now is any image's.
            for (k = 0; k < 16384; k = k + 1) begin
                dut.ram_hi.mem[k] = ~{flash[base + 32769 + 2 * k], flash[base + 32768 + 2 * k]};
                if (k >= ${LOW >> 1}) dut.ram_lo.mem[k] = ~{flash[base + 2 * k + 1], flash[base + 2 * k]};
            end
            if ($test$plusargs("button")) begin
                press(200);
                repeat (30000) @(posedge clk);
                press(50);
            end else while (dut.boot !== 1'b1) @(posedge clk);
        end
        cyc = 0;
        while (dut.boot !== 1'b0 && cyc < 600000) begin @(posedge clk); cyc = cyc + 1; end
        repeat (2) @(posedge clk);
        #1;
        $display("BOOTED %b %0d %0d %h", dut.boot, cyc, reads, last);
        bad = 0;
        for (k = 0; k < 32768; k = k + 1) begin
            want = {flash[base + 2 * k + 1], flash[base + 2 * k]};
            got = k < 16384 ? dut.ram_lo.mem[k] : dut.ram_hi.mem[k - 16384];
            if (got !== want) begin
                if (bad == 0) $display("WORD %h %h %h", 16'(2 * k), got, want);
                bad = bad + 1;
            end
        end
        $display("BAD %0d", bad);
        $display("MODE %b%b%b%b%b", dut.want_a, dut.copy, dut.blit, dut.fb_st, dut.late_m);
        cyc = 0;
        while (!dut.halted && !dut.trapped && cyc < 20000) begin @(posedge clk); cyc = cyc + 1; end
        repeat (2) @(posedge clk);
        $display("END %b %b %0d %h", dut.halted, dut.trapped, cyc, dut.ram_lo.mem[${RESULT >> 1}]);
        $finish;
    end
endmodule
`);

const DIR = process.env.FRUCTUS_RTL ?? 'rtl';
const RTL = ['cpu', 'classify', 'alu', 'ucode', 'lhs', 'dest', 'immgen', 'cond', 'compare', 'spiboot', 'spi',
  'video/video', 'video/timing', 'video/background', 'video/foreground', 'video/sprites'].map((m) => `${DIR}/${m}.sv`);
execFileSync('iverilog', ['-g2012', '-DFRUCTUS_BLIT', '-DFRUCTUS_SPI', '-DNO_ICE40_DEFAULT_ASSIGNMENTS',
  '-o', `${tag}.vvp`, ...RTL, CELLS, 'tools/fpga-system.sv', `${tag}.sv`], { stdio: ['ignore', 'ignore', 'inherit'] });
const run = (c) => new Promise((resolve) =>
  execFile('vvp', ['-n', `${tag}.vvp`, ...c.args], (err, out) => resolve(err ? `${out}\n${err.message}` : out)));
const outs = await Promise.all(cases.map(run));
for (const e of ['vvp', 'sv', 'hex']) rmSync(`${tag}.${e}`, { force: true });

// The mode as its flops, want_a copy blit fb_st late: what the program must
// have left, so that a case tests what it says.
const flops = (m) => {
  const use = m & 3, a = m >> 2 & 1;
  return `${a}${use === 1 ? a : 0}${use === 2 ? 1 : 0}${use >> 1}${m >> 3 & 1 || use === 2 ? 1 : 0}`;
};
const hex4 = (v) => v.toString(16).padStart(4, '0');
let failed = 0;
cases.forEach((c, i) => {
  const out = outs[i], fails = [];
  const line = (t) => out.split('\n').find((l) => l.startsWith(`${t} `))?.split(' ').slice(1);
  const booted = line('BOOTED'), bad = line('BAD'), mode = line('MODE'), end = line('END'), left = line('LEFT');
  if (!booted || !bad || !mode || !end) fails.push(`the test bench did not finish\n${out}`);
  else {
    if (c.mode !== undefined && left?.[0] !== flops(c.mode))
      fails.push(`the program left the mode's flops ${left?.[0]}, not ${flops(c.mode)}: the case tests nothing`);
    const want = (0x03000000 | c.page << 16 | 0x2000).toString(16).padStart(8, '0');
    if (booted[0] !== '0') fails.push('the boot did not end');
    if (booted[2] === '0') fails.push('the flash took no read command');
    else if (booted[3] !== want) fails.push(`the flash's last read command was ${booted[3]}, not ${want}`);
    if (bad[0] !== '0') {
      const w = line('WORD');
      fails.push(`${bad[0]} words of the 32768 are not the image's, the first at 0x${w[0]}: ${w[1]}, want ${w[2]}`);
    }
    if (mode[0] !== '00000') fails.push(`the mode was not cleared: want_a copy blit fb_st late ${mode[0]}`);
    const sum = hex4(sumOf(images[c.page]));
    if (end[0] !== '1' || end[1] !== '0') fails.push(`the program booted did not halt: halted ${end[0]}, trapped ${end[1]}`);
    else if (end[3] !== sum) fails.push(`the program booted summed ${end[3]}, not ${sum}`);
  }
  for (const f of fails) console.log(`FAIL  tests/reboot-check.mjs ${c.name}: ${f}`);
  if (fails.length) failed++;
  else console.log(`ok    tests/reboot-check.mjs ${c.name}: 64 KB in place in ${booted[1]} cycles, the mode clear, and its program ran`);
});
if (failed) { console.log(`FAIL  tests/reboot-check.mjs: ${failed} of ${cases.length} cases`); process.exit(1); }
