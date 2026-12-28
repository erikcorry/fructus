#!/usr/bin/env node
// =============================================================================
// speed.mjs - how fast rtl/ runs on an iCE40 UP5K
// =============================================================================
//
//   node tools/speed.mjs [seeds] [--floorplan | --boot | --system [--uart] [--usb] [--spi] [--hdmi [--vga]] [--audio]]
//                        [--static-bp | --micro] [--jobs N]
//                                   (or: just speed, just speed-system)
//
// Synthesises rtl/ with tools/fpga-top.sv - the processor behind one real
// SPRAM, read a word at a time - places it once per seed, and reports the
// median maximum frequency.  --floorplan places it with tools/fpga-top.py,
// whose region CPU_FP in the environment overrides.  --boot gives it all 64 KB
// and rtl/spiboot.sv, which fills them from the flash at power-up.
//
// --system measures tools/fpga-system.sv instead: the processor built with
// FRUCTUS_BLIT, its 64 KB, the display and its frame buffers, floorplanned by
// tools/fpga-system.py.  Its floor is the pixel clock, 25.175 MHz, which is
// also the processor's clock in that system.  --uart builds it with
// FRUCTUS_UART as well: rtl/uart.sv, its serial line; --usb with FRUCTUS_USB,
// rtl/usb.sv, its low-speed USB host port; --spi with FRUCTUS_SPI, rtl/spi.sv,
// its SPI port on the flash's pins.  --hdmi with FRUCTUS_HDMI: the
// display on rtl/video/tmds.sv, the pins in tools/fpga-hdmi.pcf and the serial
// clock held to 126 MHz; --vga with it, FRUCTUS_VGA, the DACs' pins as
// well.  Then the median is of the pixel clock, the processor's, and the
// serial clock is reported beside it: it must pass 126.
//
// --static-bp builds the processor with FRUCTUS_STATIC_BP: branches guessed
// backward taken, and no predictor table.
//
// --micro measures the microcoded processor, rtl/micro/cpu.sv, in rtl/cpu.sv's
// place, alone or in the system.
//
// --jobs N places N seeds at a time, rather than one a core.  A placement of
// the system takes the better part of a gigabyte, so one a core fits only
// while /tmp, a RAM filesystem, isn't holding big leftovers.
//
// WHY SIXTEEN SEEDS AND A MEDIAN.  nextpnr's placer is randomised, and a single
// placement of this design wanders by two or three MHz - enough to reverse the
// verdict on a change worth one.  The newer figures in rtl/cpu.sv's header are
// medians of sixteen, the older ones of eight, and a comparison is only
// meaningful against a median taken the same way over the same number.
//
// WHAT TO READ.  The median is the number; the spread says how much to trust a
// difference; the critical path's endpoints say where the time goes, which is
// usually more useful than the number.  A change that moves the median by less
// than the spread has not been shown to do anything.
// =============================================================================

import { cpus } from 'node:os';
import { have, pinFile, place, synthesize } from './fpga.mjs';

const args = process.argv.slice(2);
const SYSTEM = args.includes('--system');
const o = {
  system: SYSTEM,
  boot: !SYSTEM && args.includes('--boot'),
  uart: SYSTEM && args.includes('--uart'),
  usb: SYSTEM && args.includes('--usb'),
  spi: SYSTEM && args.includes('--spi'),
  hdmi: SYSTEM && args.includes('--hdmi'),
  audio: SYSTEM && args.includes('--audio'),
  vga: SYSTEM && args.includes('--vga'),
  staticBp: args.includes('--static-bp'),
  micro: args.includes('--micro'),
  floorplan: args.includes('--floorplan'),
};
const HDMI = o.hdmi;
const JOBS = args.includes('--jobs') ? Number(args[args.indexOf('--jobs') + 1]) : Infinity;
const SEEDS = Number(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--jobs') ?? 16);
const OUT = (SYSTEM && (o.uart || o.usb || o.spi || o.hdmi || o.audio)
  ? `build/speed${o.uart ? '-uart' : ''}${o.usb ? '-usb' : ''}${o.spi ? '-spi' : ''}${o.hdmi ? '-hdmi' : ''}${o.hdmi && o.vga ? '-vga' : ''}${o.audio ? '-audio' : ''}`
  : SYSTEM ? 'build/speed-system' : o.boot ? 'build/speed-boot' : 'build/speed') + (o.staticBp ? '-static' : '') + (o.micro ? '-micro' : '');

for (const tool of ['yosys', 'nextpnr-ice40'])
  if (!await have(tool)) {
    console.log(`skip  tools/speed.mjs: ${tool} is not installed`);
    process.exit(0);
  }

// tools/fpga.mjs has the synthesis script and why it is spelled out.
process.stdout.write('synthesising ... ');
const count = await synthesize(o, OUT);
pinFile(o, OUT);
console.log(`${count('SB_LUT4')} LUT4, ${count('SB_RAM40_4K')} block RAMs`);

// --- place once per seed, as many at a time as there are cores -----------------
const limit = Math.max(1, Math.min(cpus().length, SEEDS, JOBS));
const seeds = [...Array(SEEDS).keys()].map((i) => i + 1);
const results = [];
for (let i = 0; i < seeds.length; i += limit)
  results.push(...await Promise.all(seeds.slice(i, i + limit).map((seed) => place(o, OUT, seed))));

// --- report --------------------------------------------------------------------
const mhz = results.map((r) => r.mhz).sort((a, b) => a - b);
const median = (mhz[(mhz.length - 1) >> 1] + mhz[mhz.length >> 1]) / 2;
const short = (s) => s.replace(/_SB_.*$/, '').replace(/^u\./, '');

console.log();
for (const r of results)
  console.log(`  seed ${String(r.seed).padStart(2)}  ${r.mhz.toFixed(2).padStart(6)} MHz  `
            + (HDMI ? `ser ${r.ser.toFixed(2).padStart(6)}  ` : '')
            + `${String(r.depth).padStart(2)} cells  ${short(r.from).slice(0, 22).padEnd(22)}`
            + ` -> ${short(r.to).slice(0, 26)}`);
console.log();
console.log(`  ${results[0].lc} logic cells, ${count('SB_RAM40_4K')} block RAMs`);
console.log(`  MEDIAN ${median.toFixed(2)} MHz   spread ${mhz[0].toFixed(1)} .. `
          + `${mhz[mhz.length - 1].toFixed(1)}   over ${SEEDS} seeds`);
if (HDMI) {
  const ser = results.map((r) => r.ser).sort((a, b) => a - b);
  console.log(`  serial clock: median ${((ser[(ser.length - 1) >> 1] + ser[ser.length >> 1]) / 2).toFixed(2)} MHz   spread `
            + `${ser[0].toFixed(1)} .. ${ser[ser.length - 1].toFixed(1)}   `
            + `${ser.filter((m) => m >= 126).length} of ${SEEDS} pass 126`);
}
