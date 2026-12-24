#!/usr/bin/env node
// =============================================================================
// boot-check.mjs - tools/fpga-system.sv from power-up, with a flash behind it
// =============================================================================
//
//   node tests/boot-check.mjs [--spi]
//
// With --spi the system is built with FRUCTUS_SPI, whose port, rtl/spi.sv,
// shares the flash's pins with spiboot: tests/spi-check.mjs runs it so.
//
// The whole system, with yosys's models of the SPRAMs and of the SB_IO that
// makes the flash's clock, comes up with its memory empty, as a UP5K's does,
// and a model of a SPI flash on its pins.  rtl/spiboot.sv reads the image out
// of it, rtl/cpu.sv's boot loop stores it, and the processor is reset and
// runs it.  What is checked:
//
//   - the flash was selected twice, for the 0xab that wakes it and for one
//     read command, 0x03 and the image's offset;
//   - the processor's two SPRAMs hold all 64 KB of the image, byte for byte,
//     once the processor is out of its boot loop - so not a byte was skipped,
//     doubled or shifted, and the last did not wrap round onto the first;
//   - the image's bytes in the I/O page, which would turn blit mode and copy
//     on, set no mode, so the top half went to ram_hi as the image says;
//   - and the program at 0 runs: it sums 256 bytes of the image and halts,
//     which also shows that the guards the loop wrote through did not leave a
//     trap pending.
//
// With --spi, A SOFT BOOT as well: the first image's program, having summed,
// stores page 0x0c to [cpu.io] spi_boot, the chooser's way to start an
// entry.  The flash is then woken and read again, at 0x0c2000; the
// second image, different bytes, is all in place, with the first's I/O-page
// bytes again setting no mode; and its program sums, stores 0x0121 to
// spi_boot - a warm boot into bitstream 1 at page 0x21 - and halts.
// SB_WARMBOOT's BOOT is then high with S1:S0 = 01, and the flash saw no
// third read: the warm boot leaves spiboot alone.
//
//   node tests/boot-check.mjs --warm [--bad]
//
// A BITSTREAM STARTED BY SB_WARMBOOT, built with FRUCTUS_WARMBOOT: the
// processor's SPRAM comes up holding the chooser's record at word 0,
// {~0x0c, 0x0c}, and spiboot's one read command is page 0x0c's image, which
// is all in place and runs.  With --bad the word is no record, and BOOT
// rises with S1:S0 = 00: back to bitstream 0.
//
// The flash's output changes a few time units after its clock falls, as a
// real part's does.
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
  console.log('skip  tests/boot-check.mjs: iverilog or the ice40 cell models not installed');
  process.exit(0);
}
mkdirSync('build', { recursive: true });

const WARM = process.argv.includes('--warm'), BADREC = process.argv.includes('--bad');
// --jumpers: FRUCTUS_JUMPERS, with J11's pins 1-2 fitted and 3-4 open; the
// program reads [cpu.io] jumpers through the late window into RESULT + 2,
// where 1 is the slot 0 jumper alone, and the image's own random byte there
// is what a read of memory would give.
const JUMPERS = process.argv.includes('--jumpers');
const JUMPERS_AT = 0x0436;        // [cpu.io] jumpers
const SPI = process.argv.includes('--spi') || WARM;
const OFFSET = 0x082000;          // rtl/spiboot.sv's default
const PAGE2 = 0x0c;               // the soft boot's: the chooser's first entry
const SPI_BOOT = 0x043e;          // [cpu.io] spi_boot
const TABLE = 0x2000, RESULT = 0x0600;
const prog = (then) => {
  const src = `
        mov  r1, #${TABLE}
        mov  r2, #${TABLE + 256}
        mov  r0, #0
loop:
        ld8  r3, [r1, #0]
        add  r0, r0, r3
        add  r1, r1, #1
        br   lo, r1, r2, loop
        mov  r4, #${RESULT}
        st   r0, [r4, #0]
${then}
`;
  writeFileSync('build/boot-prog.s', src.split('\n').map((l) => l.trim()).join('\n') + '\n');
  const { code } = assemble('build/boot-prog.s');
  rmSync('build/boot-prog.s', { force: true });
  return code;
};

// An image: the program, and random bytes everywhere else - but for the
// mode register, 0x0480, where a byte that would set blit mode and COPY.
let s = 2654435761;
const rnd = () => (s ^= s << 13, s ^= s >>> 17, s ^= s << 5, s >>> 0);
const makeImage = (code) => {
  const image = Array.from({ length: 65536 }, () => rnd() & 0xff);
  code.forEach((b, k) => { image[k] = b; });
  image[0x0480] = 0x06;           // want A, COPY
  image[0x0481] = 0x00;
  return image;
};
const sumOf = (image) => image.slice(TABLE, TABLE + 256).reduce((a, b) => a + b, 0) & 0xffff;
// Without --spi one image that halts; with it, the first boots the second,
// which warm-boots; with --warm the record picks the second, which halts.
const store = (v) => `mov r4, #${SPI_BOOT}\nmov r0, #${v}\nst r0, [r4, #0]`;
// fructus/io.h's fructus_io_load, instruction for instruction: the mode
// from its copy, the late bit set, three nops, the load, the mode put back.
const lateLoad = `mov r1, #${JUMPERS_AT}\nmov r4, #0x480\nld r5, [r4, #0]\nor r0, r5, #8\nst r0, [r4, #0]
nop\nnop\nnop\nld r0, [r1, #0]\nst r5, [r4, #0]\nmov r4, #${RESULT + 2}\nst r0, [r4, #0]\nhalt`;
const image = makeImage(prog(SPI && !WARM ? `${store(PAGE2)}\nspin:\njmp spin` : JUMPERS ? lateLoad : 'halt'));
const image2 = SPI ? makeImage(prog(WARM ? 'halt' : `${store(0x0121)}\nhalt`)) : [];
const sum = sumOf(image), sum2 = SPI ? sumOf(image2) : 0;
writeFileSync('build/boot-flash.hex', [...image, ...image2].map((b) => b.toString(16).padStart(2, '0')).join('\n') + '\n');

writeFileSync('build/boot-tb.sv', `module tb;
    logic clk = 0, din = 0;
    wire hsync_n, vsync_n; wire [2:0] red, green, blue;
    wire flash_sck, flash_cs_n, flash_mosi;
    logic flash_miso = 0;
    wire irq; pullup (irq);             // as the board has it
\`ifdef JUMPERS
    wire jmp_slot0_n = 1'b0, jmp_updater_n = 1'b1;     // 1-2 fitted, 3-4 open
    top dut (.clk, .din, .irq, .hsync_n, .vsync_n, .red, .green, .blue,
             .flash_sck, .flash_cs_n, .flash_mosi, .flash_miso, .jmp_slot0_n, .jmp_updater_n);
\`else
    top dut (.clk, .din, .irq, .hsync_n, .vsync_n, .red, .green, .blue,
             .flash_sck, .flash_cs_n, .flash_mosi, .flash_miso);
\`endif

    // THE FLASH: a command's 32 bits in on the rising clock, then its bytes
    // out on the falling one, most significant bit first, until deselected.
    logic [7:0] flash [0:131071];
    logic [31:0] cmd = 0;
    integer bits = 0, cmds = 0, b;
    always @(posedge flash_cs_n) bits = 0;
    always @(negedge flash_cs_n) cmds = cmds + 1;
    always @(posedge flash_sck) if (flash_cs_n === 1'b0) begin
        if (bits < 32) cmd = {cmd[30:0], flash_mosi};
        bits = bits + 1;
    end
    always @(negedge flash_sck) if (flash_cs_n === 1'b0 && bits >= 32) begin
        b = bits - 32;
        // Past the image, a byte the image does not end with, so that a lap
        // too many - mar wraps - would show at address 0.
        flash_miso <= #3 (b / 8 < 65536 ? flash[(cmd[23:16] == 8'h${PAGE2.toString(16)} ? 65536 : 0)
                                                + cmd[15:0] - 16'h2000 + b / 8] : ~flash[0])
                         >> (7 - b % 8);
    end

    integer cyc, k, bad;
    logic [15:0] want;
    // The processor's two SPRAMs against the image at base in the flash.
    task check(input integer base);
        bad = 0;
        for (k = 0; k < 32768; k = k + 1) begin
            want = {flash[base + 2 * k + 1], flash[base + 2 * k]};
            if ((k < 16384 ? dut.ram_lo.mem[k] : dut.ram_hi.mem[k - 16384]) !== want) begin
                if (bad < 8) $display("WORD %h %h %h", 16'(2 * k), k < 16384 ? dut.ram_lo.mem[k] : dut.ram_hi.mem[k - 16384], want);
                bad = bad + 1;
            end
        end
    endtask
    always #10 clk = ~clk;
    initial begin
        $readmemh("build/boot-flash.hex", flash);
        // The SPRAMs come up with nothing in them.
        for (k = 0; k < 16384; k = k + 1) begin dut.ram_lo.mem[k] = 16'hxxxx; dut.ram_hi.mem[k] = 16'hxxxx; end
\`ifdef WARM_BOOT
        // What the chooser left, or with +bad a word that is no record.
        dut.ram_lo.mem[0] = $test$plusargs("bad") ? 16'h1234 : {~8'h${PAGE2.toString(16)}, 8'h${PAGE2.toString(16)}};
        repeat (40) @(posedge clk);
        $display("HOME %b %b %b", dut.g_boot.wb.BOOT, dut.g_boot.wb.S1, dut.g_boot.wb.S0);
        if ($test$plusargs("bad")) $finish;
\`endif
        // THE MICROCODE ROM'S OUTPUT holds some word, which the simulator
        // leaves unknown, and with it the ROM's address, all through reset:
        // the flops that would settle it come out of reset unknown first.
        // Reset reaches the boot loop's word 1 from any word within three
        // cycles; this one, with D set, takes the longest.  Given a few
        // cycles into the 40 of reset, once those flops have been reset.
        repeat (4) @(posedge clk);
        #1 dut.u.u.word = 32'h00000008;
        cyc = 4;
        while (dut.boot !== 1'b0 && cyc < 600000) begin @(posedge clk); cyc = cyc + 1; end
        repeat (2) @(posedge clk);
        $display("BOOTED %0d %0d %h", cyc, cmds, cmd);
        check(\`FIRST_BASE);
        $display("BAD %0d", bad);
        $display("MODE %b %b %b %b", dut.want_a, dut.copy, dut.blit, dut.fb_st);
\`ifdef SOFT_BOOT
        // The first program's store to spi_boot: a second boot, from PAGE2.
        cyc = 0;
        while (dut.boot !== 1'b1 && cyc < 20000) begin @(posedge clk); cyc = cyc + 1; end
        $display("FIRST %0d %h", cyc, dut.ram_lo.mem[${RESULT >> 1}]);
        cyc = 0;
        while (dut.boot !== 1'b0 && cyc < 600000) begin @(posedge clk); cyc = cyc + 1; end
        repeat (2) @(posedge clk);
        $display("REBOOTED %0d %0d %h", cyc, cmds, cmd);
        check(65536);
        $display("BAD2 %0d", bad);
        $display("MODE2 %b %b %b %b", dut.want_a, dut.copy, dut.blit, dut.fb_st);
\`endif
        cyc = 0;
        while (!dut.halted && !dut.trapped && cyc < 20000) begin @(posedge clk); cyc = cyc + 1; end
        repeat (2) @(posedge clk);
        $display("END %0d %0d %0d %h", dut.halted, dut.trapped, cyc, dut.ram_lo.mem[${RESULT >> 1}]);
        $display("JUMPERS %h", dut.ram_lo.mem[${(RESULT + 2) >> 1}]);
\`ifdef SOFT_BOOT
        $display("WARM %b %b %b %0d %b", dut.g_boot.wb.BOOT, dut.g_boot.wb.S1, dut.g_boot.wb.S0, cmds, dut.boot);
\`endif
        $finish;
    end
endmodule
`);

const DIR = process.env.FRUCTUS_RTL ?? 'rtl';
const RTL = ['cpu', 'classify', 'alu', 'ucode', 'lhs', 'dest', 'immgen', 'cond', 'compare', 'spiboot',
  ...(SPI ? ['spi'] : [])].map((m) => `${DIR}/${m}.sv`);
const VIDEO = ['video', 'timing', 'background', 'foreground', 'sprites'].map((m) => `${DIR}/video/${m}.sv`);
execFileSync('iverilog', ['-g2012', '-DFRUCTUS_BLIT', ...(SPI ? ['-DFRUCTUS_SPI'] : []),
  ...(JUMPERS ? ['-DFRUCTUS_JUMPERS', '-DJUMPERS'] : []),
  ...(WARM ? ['-DFRUCTUS_WARMBOOT', '-DWARM_BOOT', '-DFIRST_BASE=65536'] : SPI ? ['-DSOFT_BOOT', '-DFIRST_BASE=0'] : ['-DFIRST_BASE=0']),
  '-DNO_ICE40_DEFAULT_ASSIGNMENTS', '-o', 'build/boot-tb.vvp',
  ...RTL, ...VIDEO, CELLS, 'tools/fpga-system.sv', 'build/boot-tb.sv'], { stdio: ['ignore', 'ignore', 'inherit'] });
const out = execFileSync('vvp', ['-n', 'build/boot-tb.vvp', ...(BADREC ? ['+bad'] : [])], { encoding: 'utf8' });
for (const f of ['build/boot-tb.vvp', 'build/boot-tb.sv', 'build/boot-flash.hex']) rmSync(f, { force: true });

const fails = [];
const line = (tag) => out.split('\n').find((l) => l.startsWith(`${tag} `))?.split(' ').slice(1);
const name = `tests/boot-check.mjs${WARM ? ` --warm${BADREC ? ' --bad' : ''}` : SPI ? ' --spi' : JUMPERS ? ' --jumpers' : ''}`;
if (WARM) {
  const home = line('HOME');
  const want = BADREC ? '100' : '000';
  if (!home || home.join('') !== want)
    fails.push(`40 cycles in, SB_WARMBOOT's BOOT S1 S0 were ${home?.join(' ')}, not ${want.split('').join(' ')}`);
  if (BADREC) {
    for (const f of fails) console.log(`FAIL  ${name}: ${f}`);
    if (fails.length) process.exit(1);
    console.log(`ok    ${name}: no record at word 0, and SB_WARMBOOT's BOOT rose for bitstream 0`);
    process.exit(0);
  }
}
const booted = line('BOOTED'), bad = line('BAD'), mode = line('MODE'), end = line('END');
if (!booted || !bad || !mode || !end) {
  console.log(`FAIL  tests/boot-check.mjs: the testbench did not finish\n${out}`);
  process.exit(1);
}
const want = (0x03000000 | (WARM ? PAGE2 << 16 | 0x2000 : OFFSET)).toString(16).padStart(8, '0');
if (booted[1] !== '2') fails.push(`the flash was selected ${booted[1]} times, not twice, to wake and to read`);
if (booted[2] !== want) fails.push(`the flash's command was ${booted[2]}, not ${want}`);
if (bad[0] !== '0') fails.push(`${bad[0]} words of the 32768 differ from the image:\n` +
  out.split('\n').filter((l) => l.startsWith('WORD ')).map((l) => `        ${l}`).join('\n'));
if (mode.join('') !== '0000') fails.push(`the image's bytes in the I/O page set a mode: want_a copy blit fb_st ${mode.join(' ')}`);
if (end[0] !== '1' || end[1] !== '0') fails.push(`the program did not halt: halted ${end[0]}, trapped ${end[1]}`);
const hex4 = (v) => v.toString(16).padStart(4, '0');
if (!SPI && parseInt(end[3], 16) !== sum) fails.push(`the program's sum was ${end[3]}, not ${hex4(sum)}`);
if (JUMPERS) {
  const got = line('JUMPERS')?.[0];
  const mem = image[JUMPERS_AT] | image[JUMPERS_AT + 1] << 8;
  if (got !== '0001') fails.push(`[cpu.io] jumpers read ${got}, not 0001 for pins 1-2 fitted alone (the memory beneath holds ${hex4(mem)})`);
}
if (WARM && parseInt(end[3], 16) !== sum2) fails.push(`the program's sum was ${end[3]}, not page 0x${PAGE2.toString(16)}'s ${hex4(sum2)}`);
if (SPI && !WARM) {
  const first = line('FIRST'), again = line('REBOOTED'), bad2 = line('BAD2'), mode2 = line('MODE2');
  const want2 = (0x03000000 | PAGE2 << 16 | 0x2000).toString(16).padStart(8, '0');
  if (!first || !again || !bad2 || !mode2) fails.push(`the soft boot's lines are missing\n${out}`);
  else {
    if (parseInt(first[1], 16) !== sum) fails.push(`the first program's sum was ${first[1]}, not ${hex4(sum)}`);
    if (+first[0] >= 20000) fails.push('the store to spi_boot started no boot');
    if (again[1] !== '4') fails.push(`the flash was selected ${again[1]} times by the second boot's end, not four`);
    if (again[2] !== want2) fails.push(`the soft boot's command was ${again[2]}, not ${want2}`);
    if (bad2[0] !== '0') fails.push(`${bad2[0]} words of the 32768 differ from the second image`);
    if (mode2.join('') !== '0000') fails.push(`the second image's bytes set a mode: ${mode2.join(' ')}`);
    if (parseInt(end[3], 16) !== sum2) fails.push(`the second program's sum was ${end[3]}, not ${hex4(sum2)}`);
  }
  const warm = line('WARM');
  if (!warm || warm.slice(0, 3).join('') !== '101' || warm[3] !== '4' || warm[4] !== '0')
    fails.push(`after the store of 0x0121, SB_WARMBOOT's BOOT S1 S0, the flash's commands and boot were `
             + `${warm?.join(' ')}, not 1 0 1 4 0`);
}

if (fails.length) {
  for (const f of fails) console.log(`FAIL  ${name}: ${f}`);
  process.exit(1);
}
console.log(`ok    ${name}: 64 KB from the flash in ${booted[0]} cycles, every byte in place, `
          + `no mode set from the I/O page, and the program at 0 ran`
          + (JUMPERS ? ', and read J11\'s pins 1-2 fitted as [cpu.io] jumpers 0001' : '')
          + (WARM ? `, from page 0x${PAGE2.toString(16)}, the record's` : '')
          + (SPI && !WARM ? `; then a store to spi_boot read page 0x${PAGE2.toString(16)}'s 64 KB, all in place, and its program ran`
                          + ', and its store of 0x0121 raised SB_WARMBOOT for bitstream 1' : '')
          + `: ${end[2]} cycles to halt`);
