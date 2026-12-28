// =============================================================================
// fpga.mjs - synthesis and placement for an iCE40 UP5K, shared
// =============================================================================
//
// tools/speed.mjs measures with it and tools/bitstream.mjs builds the
// release's bitstreams with it, so a figure in rtl/cpu.sv's header and a
// bitstream on the board come from the same netlist.
//
// AN OPTION SET is an object of booleans:
//
//   system     tools/fpga-system.sv, the processor with its 64 KB and the
//              display, built with FRUCTUS_BLIT; else tools/fpga-top.sv, the
//              processor behind one SPRAM
//   boot       without system: tools/fpga-top.sv with all 64 KB and
//              rtl/spiboot.sv, the least that runs on a board
//   uart usb spi hdmi audio
//              FRUCTUS_UART, _USB, _SPI, _HDMI, _AUDIO: tools/fpga-system.sv's
//              header says what each adds
//   usbfs      with usb and hdmi, FRUCTUS_USBFS: the USB host full speed too,
//              rtl/usbfs.sv in place of rtl/usb.sv
//   usbdev     with usbfs, FRUCTUS_USBDEV: a device on Model B's USB-C, and no
//              host on the USB-A sockets
//   vga        with hdmi, FRUCTUS_VGA: the DACs' pins as well
//   micro      rtl/micro/cpu.sv in place of rtl/cpu.sv, and FRUCTUS_MICRO, which
//              tells the system so: a sixth of the cells and half the speed,
//              without mul, so for programs built without -mmul
//   staticBp   FRUCTUS_STATIC_BP: branches guessed backward taken, no table
//   jumpers    FRUCTUS_JUMPERS: Model B's J11, on pins 2 and 3
//   warmboot   FRUCTUS_WARMBOOT: started by SB_WARMBOOT from bitstream 0, the
//              chooser, with the program's page at address 0; the button
//              goes back to it (rtl/spiboot.sv)
//   floorplan  tools/fpga-top.py's placement, for the processor alone
//   pll        { divf, divq }: FRUCTUS_PLL_DIVF and _DIVQ, the PLL's settings
//              for a top level whose clock is not fixed by a display: pll()
// =============================================================================

import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';

export const run = promisify(execFile);

export const have = async (cmd) => {
  try { await run('sh', ['-c', `command -v ${cmd}`]); return true; } catch { return false; }
};

// Either processor's modules, under rtl/.
export const core = (micro) => micro ? ['micro/cpu', 'micro/rom']
  : ['cpu', 'classify', 'alu', 'ucode', 'lhs', 'dest', 'immgen', 'cond', 'compare'];

export function modules(o) {
  return [...core(o.micro),
    ...(o.uart ? ['uart'] : []), ...(o.usb ? [o.usbfs ? 'usbfs' : 'usb'] : []), ...(o.spi ? ['spi'] : []), ...(o.audio ? ['audio'] : []),
    ...(o.hdmi ? ['video/tmds', 'video/tmds_rom'] : []), ...(o.hdmi && o.audio && !o.dac ? ['decimate', 'video/island'] : []),
    ...(o.boot && !o.system ? ['spiboot'] : []),
    ...(o.system ? ['spiboot', 'video/video', 'video/timing', 'video/background', 'video/foreground', 'video/sprites'] : [])];
}

export function defines(o) {
  return (o.system ? '-DFRUCTUS_BLIT ' : o.boot ? '-DFRUCTUS_BOOT ' : '') + (o.micro ? '-DFRUCTUS_MICRO ' : '') + (o.uart ? '-DFRUCTUS_UART ' : '') + (o.usb ? '-DFRUCTUS_USB ' : '') + (o.usb && o.usbfs ? '-DFRUCTUS_USBFS ' : '') + (o.usb && o.usbfs && o.usbdev ? '-DFRUCTUS_USBDEV ' : '')
    + (o.spi ? '-DFRUCTUS_SPI ' : '') + (o.hdmi ? '-DFRUCTUS_HDMI ' : '') + (o.audio ? '-DFRUCTUS_AUDIO ' : '')
    + (o.hdmi && o.vga ? '-DFRUCTUS_VGA ' : '') + (o.staticBp ? '-DFRUCTUS_STATIC_BP ' : '')
    + (o.warmboot ? '-DFRUCTUS_WARMBOOT ' : '')
    + (o.jumpers ? '-DFRUCTUS_JUMPERS ' : '')
    + (o.buzzer ? '-DFRUCTUS_BUZZER ' : '')
    + (o.dac ? '-DFRUCTUS_DAC ' : '')
    + (o.pll ? `-DFRUCTUS_PLL_DIVF=${o.pll.divf} -DFRUCTUS_PLL_DIVQ=${o.pll.divq} ` : '');
}

// THE CLOCKS THE PLL MAKES from the board's 12 MHz, in MHz, ascending, each
// with its settings.  SB_PLL40_CORE in SIMPLE feedback: 12 / (DIVR + 1) x
// (DIVF + 1) / 2^DIVQ, with the phase detector's input at least 10 MHz, so
// DIVR is 0, and the oscillator inside, 12 (DIVF + 1), from 533 to 1066 MHz.
// So from 30 to 33 MHz a step is 12 / 32 = 0.375 MHz, and above 33, where
// the oscillator must run at 16 times the clock and not 32, 0.75.
export const PLL_STEPS = (() => {
  const steps = new Map();
  for (let divq = 1; divq <= 6; divq++)
    for (let divf = 0; divf <= 127; divf++) {
      const vco = 12 * (divf + 1);
      if (vco < 533 || vco > 1066) continue;
      const mhz = vco / 2 ** divq;
      if (!steps.has(mhz)) steps.set(mhz, { divf, divq });
    }
  return [...steps].map(([mhz, s]) => ({ mhz, ...s })).sort((x, y) => x.mhz - y.mhz);
})();

// The settings for exactly mhz, or null.
export const pll = (mhz) => {
  const s = PLL_STEPS.find((p) => p.mhz === mhz);
  return s ? { divf: s.divf, divq: s.divq } : null;
};

// A BUILD'S CLOCK FROM ITS BEST SEED'S fmax: the fastest of the PLL's steps
// that the seed clears by HEADROOM, or the floor, which it need only reach.
// Below the floor, null: no bitstream.
export const HEADROOM = 0.03;
export function clockFor(fmax, floor) {
  if (fmax < floor) return null;
  let best = floor;
  for (const { mhz } of PLL_STEPS) if (mhz > floor && mhz * (1 + HEADROOM) <= fmax) best = mhz;
  return best;
}

export const floorplan = (o) => o.system ? 'tools/fpga-system.py' : o.floorplan ? 'tools/fpga-top.py' : null;

// THE PINS, for an HDMI build: tools/fpga-hdmi.pcf, and the lines of
// tools/fpga-hdmi-usb.pcf for the options built, and with vga the DACs' and
// syncs' lines of board/fructus.pcf, and with buzzer or dac the sound's two.  Without HDMI there is none
// yet, and nextpnr puts the pins anywhere: a measurement, not a bitstream.
export function pinFile(o, out) {
  if (!o.hdmi) return null;
  const file = `${out}/pins.pcf`;
  writeFileSync(file, readFileSync('tools/fpga-hdmi.pcf', 'utf8')
    + readFileSync('tools/fpga-hdmi-usb.pcf', 'utf8').split('\n')
      .filter((l) => (o.uart && l.includes(' uart_')) || (o.usb && l.includes(o.usbdev ? ' usbd_' : ' usb_'))
                  || (o.spi && l.includes(' spi_')) || (o.jumpers && l.includes(' jmp_'))).join('\n') + '\n'
    + readFileSync('board/fructus.pcf', 'utf8').split('\n')
      .filter((l) => (o.vga && /^set_io (red|green|blue|hsync_n|vsync_n)\b/.test(l))
                  || ((o.buzzer || o.dac) && /^set_io (audio_out|amp_sd_n)\b/.test(l))).join('\n') + '\n');
  return file;
}

// --- synthesise once; every seed places the same netlist -----------------------
// ABC'S CHOICES WITHOUT -f.  synth_ice40's abc9 script computes structural
// choices with `&dch -f -r`, a light synthesis of the alternatives, and on
// many netlists that misses the structure abc maps fastest: a change anywhere
// in the design moved its delay from 4941 to 5374 and the whole design a level
// deeper.  The full `&dch -r` found 4941 on every netlist tried where -f did,
// and on most where it did not; 30.80 MHz against 29.87 on the same tree,
// main's 30.62 against 30.73.  So map_luts is spelled out here, with that one
// change - the rest is synth_ice40's own script.
//
// TIMING=1 FOR THE MODELS.  From yosys 0.72 abc9_model.v keeps its cells'
// timing behind `ifdef TIMING, and synth_ice40 reads it with -DTIMING=1;
// without it abc9 stops at the carry wrapper, "has no timing".  0.70's file
// has no TIMING in it, so the define changes nothing there: both make the
// same netlist they did.
const ABC9 = '&scorr;&sweep;&dc2;&dch,-r;&ps;&if,-W,250,-v;&mfs';

// Writes out/top.json and out/top.stat; returns count(cell), the whole
// design's number of that cell.
export async function synthesize(o, out) {
  mkdirSync(out, { recursive: true });
  const files = [...modules(o).map((m) => `rtl/${m}.sv`), o.system ? 'tools/fpga-system.sv' : 'tools/fpga-top.sv'];
  await run('yosys', ['-q', '-p',
    `read_verilog -sv ${defines(o)}${files.join(' ')}; `
    + `synth_ice40 -top top -run :map_luts; `
    + `read_verilog -D ICE40_HX -DTIMING=1 -icells -lib -specify +/ice40/abc9_model.v; abc9 -W 250 -script +${ABC9}; `
    + `ice40_wrapcarry -unwrap; techmap -map +/ice40/ff_map.v; clean; opt_lut -tech ice40; `
    + `synth_ice40 -top top -run map_cells:; write_json ${out}/top.json; `
    + `tee -o ${out}/top.stat stat`]);
  const stat = readFileSync(`${out}/top.stat`, 'utf8');
  // A design with a kept hierarchy has a section per module and then the
  // whole design's, last - which is the one wanted.
  // yosys 0.52 prints `SB_LUT4   2665`, later ones `2665   SB_LUT4`.
  return (cell) => {
    const m = [...stat.matchAll(new RegExp(`^[ \\t]*(?:${cell}[ \\t]+(\\d+)|(\\d+)[ \\t]+${cell})[ \\t]*$`, 'gm'))].pop();
    return Number(m?.[1] ?? m?.[2] ?? 0);
  };
}

// --- place one seed --------------------------------------------------------------
// At `freq` MHz for the main clock; with asc, the placed and routed design
// is written there for icepack.  Returns the clocks reached, the cells used
// and the critical path's ends.
export async function place(o, out, seed, { freq = 50, asc = null } = {}) {
  const log = `${out}/s${seed}.log`;
  const plan = floorplan(o);
  const pcf = o.hdmi ? `${out}/pins.pcf` : null;
  await run('sh', ['-c',
    `nextpnr-ice40 --up5k --package sg48 --pcf-allow-unconstrained `
    + `--json ${out}/top.json --seed ${seed} --freq ${freq} `
    + (plan ? `--pre-place ${plan} ` : '')
    + (pcf ? `--pcf ${pcf} --pre-pack tools/fpga-hdmi-clocks.py ` : '')
    + (asc ? `--asc ${asc} ` : '')
    + `> ${log} 2>&1 || true`]);
  const text = readFileSync(log, 'utf8');
  const found = text.match(/Max frequency for clock +'[^']*': ([\d.]+) MHz/g) ?? [];
  // The last report of each clock.  Without HDMI there is one clock.
  const of = (name) => found.filter((f) => f.includes(`${name}'`)).pop();
  const mhz = o.hdmi ? of("'clk") : found.pop();
  const ser = o.hdmi ? Number(/([\d.]+) MHz/.exec(of('clk5') ?? '')?.[1] ?? 0) : 0;
  if (!mhz) throw new Error(`seed ${seed}: nextpnr reported no frequency, see ${log}`);
  const crit = text.split('Critical path report for clock')[1]?.split('ns logic')[0] ?? '';
  const cells = /Source (\S+)/g, sinks = /Sink (\S+)/g;
  const src = [...crit.matchAll(cells)].map((m) => m[1]);
  const snk = [...crit.matchAll(sinks)].map((m) => m[1]);
  return {
    seed,
    mhz: Number(/([\d.]+) MHz/.exec(mhz)[1]),
    ser,
    lc: Number(/ICESTORM_LC:\s+(\d+)\//.exec(text)?.[1] ?? 0),
    depth: Math.max(src.length - 1, 0),
    from: src[0] ?? '?',
    to: snk[snk.length - 1] ?? '?',
    log,
  };
}
