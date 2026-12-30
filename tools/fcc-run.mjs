#!/usr/bin/env node
// =============================================================================
// fcc-run.mjs - run a compiled C program on the simulator
// =============================================================================
//
//   node tools/fcc-run.mjs prog.bin [--max N] [--stats] [--static-bp | --micro] [--input FILE [--paced]] [--flash FILE [--flash-save FILE] [--flash-guard] [--flash-worn ADDR]] [--jumpers N] [--usb-keyboard[1] FILE [--usb-hold MS]] [--usb-mouse[1] FILE [--usb-mouse-kind KIND]] [--usb-unplug MS,MS] [--usb-noise N] [--usbfs | --no-usbfs] [--usb-full-speed CONNECTORS [--usb-max0 N]] [--usb-hub [--usb-hub-unplug MS,MS]] [--usb-host FILE] [--frames DIR] [--max-frames N] [--x11 [--scale N]] [--keyboard] [--tty [--tty-command CMD] [--tty-size COLSxROWS] [--tty-log FILE] [--trace]]
//
// prog.bin is the flat image tools/fcc writes: ld/fructus-sim.ld linked at 0,
// objcopied to binary.  The program starts at 0, where crt/crt0.s has put a
// jump over the zero page to _start, and runs until `halt'.
//
// THE EXIT STATUS IS r0 AT THE HALT, which is what crt/crt0.s arranges: main's
// return value falls into exit, exit is a halt, and abort halts with 134.  A
// program that never halts exits 125 with the pc it was at, and one that
// touches a guard of the I/O page 124, naming the instruction after it.
//
// A PROGRAM THAT NEVER ENDS, as most for a screen don't, is no error where the
// run was asked to end: 0 when its window is closed, and 0 after the N frames
// of --max-frames N, which leaves --max unlimited unless it is given too.
//
// --static-bp TIMES IT AS THE CORE BUILT WITH FRUCTUS_STATIC_BP, b-game's:
// every branch guessed taken when it goes backward, with no table.
//
// --micro TIMES IT AS THE MICROCODED CORE, rtl/micro: an instruction costs
// the words of microcode it runs.  FRUCTUS_CORE=micro in the environment is
// the same, for the scripts that run programs through this.
//
// THE MACHINE HAS THE I/O PAGE, [cpu.io] in isa/fructus.toml: its guards
// trap to [cpu.vectors] io_guard, and the shadows have a word each.  A byte
// stored to its console, 0x0420 (`__console' in the linker script), is
// printed: that is this runner intercepting the store, not tools/sim.js.
//
// THAT IS THE UART'S DATA REGISTER, [cpu.io] in isa/fructus.toml and
// rtl/uart.sv, and the rest of the UART is here too, as far as a program
// polling it can tell: its status at 0x0422 is never busy, and says a byte
// was received while --input FILE has bytes left; a load of 0x0420 takes the
// next.  Both only in the late bit's window, as tools/gpu.js says; outside
// it they are the memory beneath.  Sending takes no time.
//
// --paced SENDS THE INPUT AT THE LINE'S RATE instead: a byte every ten bits,
// a bit being the divisor at 0x0428 plus one cycles, 217 + 1 if the program
// never set it - 2,180 cycles at 115200 baud.  The line starts when the
// program first looks at the receiver, by its status or by enabling its
// interrupt.  As in rtl/uart.sv, one byte is held: one arriving while it
// waits is lost and sets `overrun', and fcc-run says how many were.  Status
// bit 3, hold, is the board's CTS#: a few bytes more, and then the line
// waits until the program clears it.
//
// THE RECEIVE INTERRUPT is modelled, status bit 4: the line, tools/sim.js's
// irq, is high while it is enabled and a byte waits: [cpu.irq] uart_rx.  The
// transmitter's, bit 5, is not.  Without --paced a byte waits whenever input
// is left, so a handler is entered again and again until it is all taken.
// The display's line interrupt, tools/gpu.js, is [cpu.irq] line.
//
// THE SPI PORT, tools/spi.js as rtl/spi.sv has it, at 0x0438: with --flash
// FILE a model of the board's 4 MB flash, tools/flash.js, is behind its flash
// select, FILE's bytes from address 0 and 0xff past them - a whole image as
// icemulti and iceprog would lay it out.  An erase or a program changes the
// model only; --flash-save FILE writes it out at the end if one did.
// --flash-guard has the protect bits saved in it that guard the lowest 512
// KB, and --flash-worn ADDR a byte that is 0 after any change to its page.
// An erase or a program takes its typical time.  Without --flash, or behind the header's selects, every byte reads 0xff.
// --jumpers N is Model B's J11, [cpu.io] jumpers, as a build with
// FRUCTUS_JUMPERS reads it: N's bit 0 pins 1-2 fitted, bit 1 pins 3-4
// (fructus/jumpers.h).  Without it, as on a board with none, none.
// A store to spi_boot is a soft boot, as rtl/spiboot.sv's: the 64 KB at its
// page of the flash become memory and the program starts again at 0.  A
// word with bits 9:8 set is a warm boot, as bitstream 0's builds have it:
// the machine is taken to be in that bitstream from then on, the memory
// kept, and the page is the record's at word 0, {~page, page}; without a
// good one, back to bitstream 0 and the chooser's 0x08.  The devices are
// the ones there were, whatever the bitstream would have.
//
// THE USB PORT, tools/usb.js as rtl/usb.sv has it, at 0x0430, a transaction
// at a time: with --usb-keyboard FILE a low-speed keyboard,
// tools/usb-keyboard.js, is on connector 0 and types FILE once it is
// configured, and --usb-keyboard1 FILE one on connector 1.  --usb-mouse and
// --usb-mouse1 are a mouse there instead, tools/usb-mouse.js, which sends
// FILE's movements, a line each, "buttons dx dy wheel", laid out as
// --usb-mouse-kind's mouse does, wheel without it.  Without any of them
// nothing is plugged in.  --usb-unplug FROM,TO unplugs each device from
// FROM ms to TO ms of the machine's time, and --usb-noise N disturbs one
// transaction in N, as tools/usb.js says.  --usbfs makes the port
// rtl/usbfs.sv's, which talks full speed too, --no-usbfs keeps it
// rtl/usb.sv's, where a full-speed device never answers, and --usb-full-speed (which
// implies it) makes the devices on CONNECTORS full speed - 0, 1 or 01 -
// endpoint 0's packets 64 bytes, or --usb-max0's.  --usb-hub (which
// implies --usbfs) puts a full-speed hub, tools/usb-hub.js, on connector 0,
// and the devices for connectors 0 and 1 on its ports 1 and 2 instead, and
// --usb-hub-unplug FROM,TO unplugs the hub itself.
// --usb-hold MS holds each key
// down that long, for the driver's repeat.  FILE is UTF-8, and typed in the
// keyboard's layout, which a \0 in it - control-space - moves on, as the
// driver's does.  Its interrupt is [cpu.irq] usb.
//
// WITH --usb-host FILE THE PORT IS A DEVICE'S, b-updater's, tools/usbdev.js,
// and the PC at the other end does what FILE's default export says, a
// generator over tools/usb-host.js.  The run ends when that does, 0 if it
// returned and 1, with why, if it threw.  --usb-noise disturbs it too.
// --stats says how many of each device's reports the program took, and
// how often it was configured.
//
// The cycle counter at 0x0424 (`__cycles') is the I/O page's own, in
// tools/sim.js and rtl/cpu.sv alike; crt/include/fructus/cycles.h reads it.
//
// AND THE DISPLAY, tools/gpu.js: the frame buffers and the GPU's registers at
// 0x0480, as tools/fpga-system.sv has them.  A frame is drawn whenever the
// shown buffer changes or COPY starts, and once more at the end if the last
// one differs.  --frames DIR writes each as DIR/frame-0001.png and so on;
// --x11 shows them in a window at $DISPLAY, --scale N times the size, and
// after the program stops keeps it open until it is closed or a key is
// pressed in it.  Without either, the frames are drawn and dropped.
//
// --keyboard is the window, as --x11, whose keys are a USB keyboard on
// connector 0, as --tty below has it, but without the shell: for a program
// driven by the keys alone, as the chooser is.  The run keeps to the
// board's clock, and ends when the window is closed.
//
// --tty MAKES IT A MACHINE TO USE: the window, as --x11, whose keys are a
// USB keyboard on connector 0, by tools/x11-keys.js, and whose pointer is a
// USB mouse on connector 1, by tools/x11-mouse.js, if --usb-keyboard1 or
// --usb-mouse1 has not put something else there; and the UART on a
// pseudo-terminal from script(1) with CMD in it - the login shell, $SHELL
// -l, unless --tty-command says - TERM=xterm-256color and COLSxROWS, 80x28,
// terminal/'s size; 128x60 for its dense build.  What the program sends
// goes to the shell, and what the shell writes arrives at the UART paced
// at the program's baud rate, overruns and all, as on the board, held back
// by its CTS# as the board's converter is: past 4 KB waiting, fcc-run stops
// reading the shell, which then waits as it would on the board's serial
// line with crtscts.  Bytes lost are counted on stderr.  The run keeps to the
// board's 25.175 MHz, so that the key repeat and the baud rate are the
// board's, and ends when the shell does or the window is closed.  --trace
// says on stderr when each thing happens, the wall's time and the
// machine's: each X key event, each report the driver takes, the bytes
// sent and received, and each frame drawn.  With --flash the program is
// taken to be the chooser until its first soft boot: what it sends goes to
// stderr, not the shell, and the shell's output waits for the program
// booted, so the chooser's messages are neither typed into the shell nor
// echoed back as Enter.  --tty-log FILE keeps every
// byte the shell wrote, and a byte lost to overrun is told on stderr with
// its offset in FILE, so that a stream that drew wrongly can be replayed.
// =============================================================================

import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { loadSpec } from './isa.js';
import { Machine } from './sim.js';
import { Gpu } from './gpu.js';
import { png } from './png.js';
import { openWindow } from './x11.js';
import { X11Keys } from './x11-keys.js';
import { X11Mouse } from './x11-mouse.js';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Flash } from './flash.js';
import { attachSpi } from './spi.js';
import { attachUsb } from './usb.js';
import { UsbKeyboard } from './usb-keyboard.js';
import { UsbMouse, MOUSE_KINDS } from './usb-mouse.js';
import { UsbHub } from './usb-hub.js';
import { attachUsbDevice } from './usbdev.js';
import { UsbHost } from './usb-host.js';

const args = process.argv.slice(2);
let flashGuard = false, flashWorn = -1, flashFile = null, flashSave = null, unplug = null, hub = false, hubUnplug = null, noise = 0, hold = 0, usbfs = false, noUsbfs = false, fullSpeed = '', max0;
const keyboards = [null, null], texts = [null, null], mice = [null, null];
let mouseKind = 'wheel', liveMouse = false, staticBp = false, micro = process.env.FRUCTUS_CORE === 'micro';
let ttyLog = null, inputBase = 0, trace = false, tty = false, ttyCommand = null, ttySize = '80x28';
let liveKeys = false, jumpers = 0, usbHost = null;
let file = null, max = 5e7, maxSet = false, maxFrames = Infinity, stats = false, frames = null, x11 = false, scale = 1, input = null, paced = false;
// An option's number, which must be there and be one.
function number(option, v) {
  const n = Number(v);
  if (v === undefined || v === '' || !Number.isFinite(n) || n < 0) {
    console.error(`fcc-run: ${option} wants a number, not ${v === undefined ? 'nothing' : JSON.stringify(v)}`);
    process.exit(2);
  }
  return n;
}
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--max') { max = number(args[i], args[++i]); maxSet = true; }
  else if (args[i] === '--max-frames') maxFrames = number(args[i], args[++i]);
  else if (args[i] === '--stats') stats = true;
  else if (args[i] === '--static-bp') staticBp = true;
  else if (args[i] === '--micro') micro = true;
  else if (args[i] === '--input') input = readFileSync(args[++i]);
  else if (args[i] === '--paced') paced = true;
  else if (args[i] === '--flash') flashFile = args[++i];
  else if (args[i] === '--flash-guard') flashGuard = true;
  else if (args[i] === '--flash-worn') flashWorn = number(args[i], args[++i]);
  else if (args[i] === '--flash-save') flashSave = args[++i];
  else if (args[i] === '--jumpers') jumpers = number(args[i], args[++i]) & 3;
  else if (args[i] === '--usb-keyboard') texts[0] = readFileSync(args[++i], 'utf8');
  else if (args[i] === '--usb-keyboard1') texts[1] = readFileSync(args[++i], 'utf8');
  else if (args[i] === '--usb-mouse') mice[0] = readFileSync(args[++i], 'utf8');
  else if (args[i] === '--usb-mouse1') mice[1] = readFileSync(args[++i], 'utf8');
  else if (args[i] === '--usb-mouse-kind') {
    mouseKind = args[++i];
    if (!MOUSE_KINDS.includes(mouseKind)) { console.error(`fcc-run: --usb-mouse-kind wants one of ${MOUSE_KINDS.join(', ')}`); process.exit(2); }
  }
  else if (args[i] === '--usb-unplug') unplug = args[++i].split(',').map(Number);
  else if (args[i] === '--usb-noise') noise = number(args[i], args[++i]);
  else if (args[i] === '--usbfs') usbfs = true;
  else if (args[i] === '--no-usbfs') noUsbfs = true;
  else if (args[i] === '--usb-full-speed') { usbfs = true; fullSpeed = args[++i]; }
  else if (args[i] === '--usb-max0') max0 = number(args[i], args[++i]);
  else if (args[i] === '--usb-hub') { usbfs = true; hub = true; }
  else if (args[i] === '--usb-hub-unplug') hubUnplug = args[++i].split(',').map(Number);
  else if (args[i] === '--usb-host') usbHost = args[++i];
  else if (args[i] === '--usb-hold') hold = number(args[i], args[++i]);
  else if (args[i] === '--frames') frames = args[++i];
  else if (args[i] === '--x11') x11 = true;
  else if (args[i] === '--scale') scale = Math.max(1, Math.round(number(args[i], args[++i])));
  else if (args[i] === '--tty') tty = true;
  else if (args[i] === '--keyboard') liveKeys = true;
  else if (args[i] === '--trace') trace = true;
  else if (args[i] === '--tty-log') ttyLog = args[++i];
  else if (args[i] === '--tty-command') ttyCommand = args[++i];
  else if (args[i] === '--tty-size') {
    ttySize = args[++i];
    if (!/^\d+x\d+$/.test(ttySize ?? '')) { console.error('fcc-run: --tty-size wants COLSxROWS, as 80x28'); process.exit(2); }
  }
  else file = args[i];
}
if (!file) {
  console.error('usage: node tools/fcc-run.mjs prog.bin [--max N] [--stats] [--static-bp | --micro] [--input FILE [--paced]] [--flash FILE [--flash-save FILE] [--flash-guard] [--flash-worn ADDR]] [--jumpers N] [--usb-keyboard[1] FILE [--usb-hold MS]] [--usb-mouse[1] FILE [--usb-mouse-kind KIND]] [--usb-unplug MS,MS] [--usb-noise N] [--usbfs | --no-usbfs] [--usb-full-speed CONNECTORS [--usb-max0 N]] [--usb-hub [--usb-hub-unplug MS,MS]] [--usb-host FILE] [--frames DIR] [--max-frames N] [--x11 [--scale N]] [--keyboard] [--tty [--tty-command CMD] [--tty-size COLSxROWS] [--tty-log FILE] [--trace]]');
  process.exit(2);
}

if (!existsSync(file)) {
  console.error(`fcc-run: no program ${file}`);
  process.exit(2);
}
if (maxFrames !== Infinity && !maxSet) max = Infinity;
if (liveKeys && !tty) {
  x11 = true;
  max = Infinity;
  texts[0] ??= '';
}
if (tty) {
  if (ttyLog) writeFileSync(ttyLog, "");
  x11 = true;
  paced = true;
  input = [];                           // grows as the shell writes
  max = Infinity;
  texts[0] ??= '';
  if (texts[1] === null && mice[1] === null) { mice[1] = ''; liveMouse = true; }
}

const spec = loadSpec();
const CONSOLE = spec.cpu.io.console;
const m = new Machine(spec, { io: true, staticBp, micro });
m.load(readFileSync(file));
m.pc = 0;
m.R[m.named.sp] = 0;      // crt0 sets it from __stack_top

const sent = [];                        // for the shell, at the slice's end
// With --tty and --flash the program is the chooser, until its first soft
// boot: what it sends is its own messages, not keys for the shell, so they
// go to stderr, and the shell's output waits for the program it was meant for.
let beforeBoot = tty && flashFile !== null;
const wr8 = m.wr8.bind(m);
m.wr8 = (a, v) => {
  if ((a & 0xffff) === CONSOLE) {
    m.bus += 1;
    if (beforeBoot) process.stderr.write(String.fromCharCode(v & 0xff));
    else if (tty) sent.push(v & 0xff);
    else process.stdout.write(String.fromCharCode(v & 0xff));
  }
  else wr8(a, v);
};
// The UART's receiving side: `held' is the byte waiting, -1 for none, and
// a load of the data register's even byte takes it.  The status's bits 3, 4
// and 5, hold and the interrupts' enables, are memory's, written through as
// the hardware's are.
const STATUS = spec.cpu.io.uart_status, DIVISOR = spec.cpu.io.uart_divisor;
const peek = m.peek.bind(m);
const word = (a) => (m.little ? peek(a) | peek(a + 1) << 8 : peek(a) << 8 | peek(a + 1));
const lostAt = [];                      // offsets in --tty-log of bytes lost
let next = 0, held = -1, overrun = false, lost = 0, due = -1;
// HOLD, status bit 3, is the board's CTS#: the converter sends CTS_LAG more
// bytes once it is set - the FT2232H's datasheet does not say how many, so
// this is a guess to measure on the board - and then none until it clears,
// the next a byte's time after.  `lag' is the bytes still to come, -1 when
// not holding.
const CTS_LAG = 3;
let lag = -1;
function arrive() {
  if (!input || beforeBoot) return;
  if (!paced) {
    if (held < 0 && next < input.length) held = input[next++];
    return;
  }
  if (due < 0) due = m.cyc;
  const byteTime = 10 * ((word(DIVISOR) || 217) + 1);
  if (!(peek(STATUS) & 8)) lag = -1;
  else if (lag < 0) lag = CTS_LAG;
  while (next < input.length && m.cyc >= due) {
    if (lag === 0) {
      due = m.cyc + byteTime;
      break;
    }
    if (lag > 0) lag--;
    if (held >= 0) {
      overrun = true;
      lost++;
      if (ttyLog) lostAt.push(inputBase + next);
    }
    else held = input[next];
    next++;
    due += byteTime;
  }
}
m.peek = (a) => {
  a &= 0xffff;
  if (!gpu.late()) return peek(a);
  if ((a & ~1) === spec.cpu.io.jumpers) return a & 1 ? 0 : jumpers;
  if (a === STATUS) {
    arrive();
    return (peek(a) & 0x38) | (held >= 0 ? 2 : 0) | (overrun ? 4 : 0);
  }
  if (a === STATUS + 1) return 0;
  if (a === CONSOLE) {
    arrive();
    const v = Math.max(held, 0);
    held = -1;
    overrun = false;
    return v;
  }
  if (a === CONSOLE + 1) return 0;
  return peek(a);
};
// THE BUZZER, a build with FRUCTUS_BUZZER's: 0x043c bit 1.  Not heard, but
// --stats says how often it went on and for how long.
const BUZZER = 0x043c, buzzer = { times: 0, cycles: 0, since: -1 };
const poke = m.poke.bind(m);
m.poke = (a, v) => {
  if ((a & 0xffff) === BUZZER && !!(v & 2) !== buzzer.since >= 0) {
    if (v & 2) { buzzer.times++; buzzer.since = m.cyc; }
    else { buzzer.cycles += m.cyc - buzzer.since; buzzer.since = -1; }
  }
  return poke(a, v);
};
// The lowest line high, [cpu.irq], as tools/fpga-system.sv picks it.
const IRQ = spec.cpu.irq;
m.irq = () => {
  if (peek(STATUS) & 0x10) {
    arrive();
    if (held >= 0) return IRQ.uart_rx;
  }
  if (gpu.irq()) return IRQ.line;
  return usb.irq() ? IRQ.usb : -1;
};

const flash = new Flash(flashFile ? readFileSync(flashFile) : undefined, undefined,
                        { now: () => m.cyc, status: [flashGuard ? 0x30 : 0, 0, 0] });
flash.worn = flashWorn;
// A SOFT BOOT, a store to spi_boot: between this instruction and the next,
// the 64 KB at page << 16 of the flash becomes memory and the processor
// starts at 0 as from reset - registers, shadows, interrupts off, the
// fetcher and predictor's state (set from outside, so dispatch() resets
// them) - and the SPI port's selects clear.  The display goes on showing
// what it was, as the hardware's frame buffers keep it; its registers and
// the other devices' are left as they were, where a reset would clear them.
let bootPage = -1, bootSlot = 0, bitstream = 0, boots = 0;
const spiPort = attachSpi(m, { late: () => gpu.late(), flash, io: spec.cpu.io,
  onBoot: (page) => { bootPage = page; bootSlot = 0; },
  onBootHigh: (byte) => { if (bootPage >= 0) bootSlot = byte & 3; } });
const step = m.step.bind(m);
m.step = (t) => {
  if (bootPage >= 0) {
    if (bootSlot !== 0 && bitstream === 0) {
      // A WARM BOOT: the new bitstream's spiboot reads the record.
      const rec = m.mem[0] | m.mem[1] << 8;
      bitstream = bootSlot;
      if (rec >> 8 === (~rec & 0xff)) {
        bootPage = rec & 0xff;
        note?.(`warm boot into bitstream ${bitstream}, its record page 0x${bootPage.toString(16)}`);
      } else {
        note?.(`warm boot into bitstream ${bitstream}: no record, back to bitstream 0`);
        bitstream = 0;
        bootPage = 0x04;
      }
    }
    const at = (bootPage << 16) + 0x2000;  // rtl/spiboot.sv's OFFSET
    note?.(`soft boot from 0x${at.toString(16)}`);
    beforeBoot = false;
    m.mem.set(flash.mem.subarray(at, at + 0x10000));
    m.R.fill(0);
    m.pc = 0;
    m.fe = null;
    m.halted = m.ie = m.guardHit = m.guardPending = false;
    m.shadow_sp = m.shadow_isp = m.shadow_lr = 0;
    m.vector = spec.cpu.vectors.brk;
    m.poke(spec.cpu.io.spi_ctrl, 0);
    bootPage = -1;
    boots++;
  }
  return step(t);
};
for (let k = 0; k < 2; k++) {
  if (mice[k] !== null) keyboards[k] = new UsbMouse({ text: mice[k], kind: liveMouse ? 'wide' : mouseKind, unplug, fullSpeed: fullSpeed.includes(k), max0 });
  if (texts[k] !== null) keyboards[k] = new UsbKeyboard({ text: texts[k], unplug, fullSpeed: fullSpeed.includes(k), max0, ...(hold ? { hold, every: hold + 30 } : {}) });
}
// The devices themselves, for --stats, and what is on the connectors.
const leaves = keyboards.map((d, k) => d && { d, where: hub ? `on the hub's port ${k + 1}` : `on connector ${k}` });
const connectors = hub ? [new UsbHub({ devices: keyboards, unplug: hubUnplug }), null] : keyboards;
if (usbHost && connectors.some(Boolean)) { console.error('fcc-run: with --usb-host the port is a device\'s, and nothing can be plugged into it'); process.exit(2); }
const usb = usbHost
  ? attachUsbDevice(m, { late: () => gpu.late(), io: spec.cpu.io, noise, host: new UsbHost(),
                         session: (await import(pathToFileURL(resolve(usbHost)).href)).default,
                         onDone: () => { m.halted = true; } })
  : attachUsb(m, { late: () => gpu.late(), devices: connectors, io: spec.cpu.io, noise, fullSpeed: usbfs && !noUsbfs });

const T0 = Date.now();
const note = trace ? (what) => console.error(`fcc-run: ${String(Date.now() - T0).padStart(7)} ms, machine `
                                            + `${(m.cyc / 25175).toFixed(0).padStart(7)} ms: ${what}`) : null;
const live = tty || liveKeys;           // keys from the window, at the board's clock
const keys = live ? new X11Keys(keyboards[0]) : null;
const onKey = keys && ((down, code, time) => {
  note?.(down === null ? 'X: focus lost' : `X: key ${code} ${down ? 'down' : 'up'}, X time ${time}`);
  keys.key(down, code, time);
});
if (keys && trace) {
  const k = keys.keyboard, endIn = k.endIn.bind(k);
  k.endIn = (acked) => {
    const f = k.inFlight;
    if (acked && f?.fromSchedule) note(`USB: report ${f.report.join(',')} taken`);
    endIn(acked);
  };
}
const pointer = liveMouse ? new X11Mouse(keyboards[1], { scale }) : null;
const onMouse = pointer && ((what, x, y, button) => {
  note?.(`X: pointer ${what}${button ? ` ${button}` : ''} at ${x}, ${y}`);
  pointer.event(what, x, y, button);
});
const win = x11 ? await openWindow({ title: file, scale, ...(onKey ? { onKey } : {}), ...(onMouse ? { onMouse } : {}) })
  .catch((e) => { console.error(`fcc-run: no window: ${e.message}`); process.exit(2); }) : null;

// The shell, on a pty of script(1)'s.  Its --echo is the pty's ECHO flag,
// which must be on: readline, seeing it off, echoes nothing.
let shell = null, shellStatus = null;
const BACKLOG = 4096;                   // the FT2232H's receive buffer, a channel's
if (tty) {
  const [cols, rows] = ttySize.split('x').map(Number);
  const command = ttyCommand ?? `${process.env.SHELL || '/bin/sh'} -l`;
  shell = spawn('script', ['-qfe', '--echo', 'always', '-c', `stty rows ${rows} cols ${cols}; ${command}`, '/dev/null'],
                { env: { ...process.env, TERM: 'xterm-256color' }, stdio: ['pipe', 'pipe', 'inherit'],
                  detached: true });
  // Its own process group, so that ^C where fcc-run was started stops
  // fcc-run, which hangs the shell up, rather than reaching script itself.
  process.on('SIGINT', () => { shellStatus = 130; });
  shell.stdout.on('data', (b) => {
    if (next >= input.length) { inputBase += input.length; input.length = 0; next = 0; due = -1; }
    if (ttyLog) appendFileSync(ttyLog, b);
    note?.(`the shell wrote ${JSON.stringify(b.toString('latin1').slice(0, 40))}${b.length > 40 ? '...' : ''}`);
    for (const c of b) input.push(c);
    // The converter's buffer and the host's: past them the shell waits.
    if (input.length - next > BACKLOG) shell.stdout.pause();
  });
  shell.on('exit', (code) => { shellStatus = code ?? 1; });
  shell.stdin.on('error', () => {});
}
if (frames) mkdirSync(frames, { recursive: true });
// With --tty or --keyboard the window has the latest frame, every 30 ms of the wall's at
// most, and none that looks as the last did - the terminal's A and B, after
// a COPY, are the same picture - since drawing one takes as long as a
// frame of the machine's.
let latest = null, onScreen = null;
const gpu = new Gpu(m, {
  onFrame: (pic) => {
    if (gpu.frames > maxFrames) return;    // drawn in the last slice, or by finish
    if (frames) writeFileSync(`${frames}/frame-${String(gpu.frames).padStart(4, '0')}.png`, png(pic));
    if (win && !live) win.show(pic);
    if (live) latest = pic;
    note?.(`frame ${gpu.frames}, buffer ${pic.buffer}`);
  },
});

// A guard trap stops the run where it enters, rather than in whatever the
// image has at the vector, which is usually nothing: zeroes, so brk forever.
// With a window the run goes in slices, so that frames reach it as they are
// drawn rather than all at the end.
// So does one that --max-frames is to stop.
// With --tty, a slice is waited for until the wall clock has caught up.
const HZ = 25175000, began = Date.now(), cyc0 = m.cyc;
let why, ended = false, told = 0, drawn = 0, refreshed = 0, cursorHidden = false;
for (;;) {
  why = m.run({ max: win || maxFrames !== Infinity ? Math.min(max, m.count + 200000) : max, stopAt: spec.cpu.vectors.io_guard });
  if (sent.length) note?.(`sent ${JSON.stringify(Buffer.from(sent).toString('latin1'))}`);
  if (sent.length) { shell?.stdin.write(Buffer.from(sent)); sent.length = 0; }
  if (why !== 'ran out' || m.count >= max) break;
  if (gpu.frames >= maxFrames) { ended = true; break; }
  if (!win) { if (maxFrames === Infinity) break; continue; }
  if (tty && (win.isClosed || shellStatus !== null)) break;
  if (!tty && win.isClosed) { ended = true; break; }
  // The program has a mouse, and so an arrow of its own.
  if (liveMouse && !cursorHidden && keyboards[1].configuration) { win.hideCursor(); cursorHidden = true; }
  if (live) {
    gpu.sync();                         // the display's syncs, which an idle program does not make
    if (Date.now() - refreshed >= 1000) { gpu.refresh(); refreshed = Date.now(); }
    if (latest && latest !== onScreen && Date.now() - drawn >= 30) {
      const o = onScreen, same = o && o.width === latest.width && o.height === latest.height
                                 && o.rgb.every((v, i) => v === latest.rgb[i]);
      if (!same) win.show(latest);
      onScreen = latest;
      drawn = Date.now();
    }
  }
  if (tty && shell.stdout.isPaused() && input.length - next <= BACKLOG / 2) shell.stdout.resume();
  if (tty && lost > told) {
    console.error(`fcc-run: ${lost} bytes from the shell lost to overrun`
                + (lostAt.length ? `, at ${lostAt.splice(0).join(', ')} in ${ttyLog}` : ''));
    told = lost;
  }
  const ahead = live ? (m.cyc - cyc0) / HZ * 1000 - (Date.now() - began) : 0;
  await new Promise((r) => (ahead > 2 ? setTimeout(r, ahead) : setImmediate(r)));
}
if (tty) {
  gpu.finish();
  if (why !== 'ran out') console.error(`fcc-run: the program ${why} after ${m.count} instructions, pc 0x${m.pc.toString(16)}`);
  win.close();
  try { process.kill(-shell.pid, 'SIGHUP'); } catch {}
  process.exit(shellStatus ?? 0);
}
gpu.finish();
if (flashSave && flash.dirty) writeFileSync(flashSave, flash.mem);
if (win && !win.isClosed && !ended) {
  console.error('fcc-run: the program has stopped; close the window or press a key in it');
  await win.closed;
}
if (why === 'stopped') {
  console.error(`fcc-run: I/O page guard touched just before 0x${m.R[m.named.lr].toString(16)}, `
              + `sp was 0x${m.shadow_sp.toString(16)}`);
  process.exit(124);
}
if (stats)
  console.error(`${m.count} instructions, ${m.cycles()} cycles, r0 = ${m.R[0]}`);
if (stats && flashFile) console.error(`fcc-run: the flash's protect bits are 0x${(flash.sr[0] & 0x7c).toString(16)}, saved 0x${(flash.saved[0] & 0x7c).toString(16)}`);
if (flash.refused) console.error(`fcc-run: the flash's guard refused ${flash.refused} erases and programs`);
if (buzzer.times && stats) {
  const on = buzzer.since >= 0;
  const ms = (buzzer.cycles + (on ? m.cyc - buzzer.since : 0)) / 25200;
  console.error(`fcc-run: the buzzer: ${buzzer.times} on, ${ms.toFixed(1)} ms, now ${on ? 'on' : 'off'}`);
}
if (gpu.torn && stats) console.error(`fcc-run: ${gpu.torn} writes to a sprite while the beam was on it, which tears it`);
if (noise && stats) console.error(`fcc-run: USB noise disturbed ${usb.noisy} of ${usb.transactions} transactions`);
leaves.forEach((leaf) => {
  const keyboard = leaf?.d;
  if (keyboard && stats)
    console.error(`fcc-run: the USB ${keyboard instanceof UsbMouse ? 'mouse' : 'keyboard'} ${leaf.where}: its reports, ${keyboard.typed} of ${keyboard.schedule.length} taken; `
                + `address ${keyboard.address}, LEDs 0x${keyboard.leds.toString(16)}, configured ${keyboard.configurations} times`);
});
if (input && (stats || lost))
  console.error(`fcc-run: ${next} of ${input.length} bytes of input sent, ${lost} lost to overrun`);
if (usbHost && usb.done) {
  if (usb.failed) console.error(`fcc-run: the USB host: ${usb.failed.name === 'UsbError' || usb.failed.stall !== undefined ? usb.failed.message : usb.failed.stack}`);
  else if (stats) console.error(`fcc-run: the USB host is done${usb.result === undefined ? '' : `: ${usb.result}`}; ${usb.transactions} transactions, ${usb.naks} NAKs`);
  process.exit(usb.failed ? 1 : 0);
}
if (usbHost) console.error('fcc-run: the USB host was not done');
if (ended) process.exit(0);
if (why !== 'halted') {
  console.error(`fcc-run: ${why} after ${m.count} instructions, pc 0x${m.pc.toString(16)}`);
  process.exit(125);
}
process.exit(m.R[0] & 0xff);
