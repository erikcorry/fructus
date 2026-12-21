#!/usr/bin/env node
// =============================================================================
// gen-isa.js - the facts about the instruction set that rtl/ writes by hand
// =============================================================================
//
//   node tools/gen-isa.js > rtl/isa.svh
//
// rtl/cpu.sv and rtl/alu.sv are written by hand, but a few things in them are
// facts about the instruction set rather than choices about the circuit: the
// exception vector, which registers sp and lr are, and which bit of the
// right-hand immediate chooses each unary operation.  They come from here, as
// macros, so that a change to isa/fructus.toml reaches them by `npm run rtl`.
//
// MACROS AND NOT A PACKAGE, because yosys's mapping answers to the text: every
// macro expands to exactly the expression that was written in its place, and
// the synthesised netlist was compared, and was the same, before and after.
// An equivalent expression written differently can move the processor by a
// MHz or more - see rtl/cpu.sv's header.
//
// WHAT CANNOT BE A MACRO IS CHECKED HERE INSTEAD, and fails `npm run rtl` with
// the place to change:
//
//   - brk is opcode 0, because an interrupt is a brk put in place of the
//     opcode by an AND - rtl/cpu.sv, `op = opraw & ...`;
//   - sp and lr differ only in bit 0, because a routine names them as
//     {`FRUCTUS_REG_SPLR, which} - rtl/cpu.sv, `kreg`;
//   - the unary operations are the five rtl/alu.sv computes, since a new one
//     needs its circuit written whichever bit chooses it.
// =============================================================================

import { loadSpec } from './isa.js';
import { unaryLayout } from './control.js';

const spec = loadSpec();
const fail = (msg) => { throw new Error(`gen-isa.js: ${msg}`); };

// --- the vector and the registers --------------------------------------------------
const vector = spec.cpu.vectors.brk;
const regs = spec.optype.reg;
const reg = (name) => {
  const k = regs.names.indexOf(regs.aliases?.[name] ?? name);
  if (k < 0) fail(`isa/fructus.toml names no register ${name}`);
  return k;
};
const sp = reg('sp'), lr = reg('lr');

// [cpu.io]'s shadow words.  rtl/cpu.sv decodes them from bits 15:1 of the
// address, so each must be a word at an even address, and three distinct ones.
const io = spec.cpu.io;
const shadowWords = ['shadow_sp', 'shadow_lr', 'shadow_isp'].map((n) => io?.[n]);
if (shadowWords.some((a) => typeof a !== 'number' || a & 1) || new Set(shadowWords).size !== 3)
  fail(`[cpu.io]'s shadow_sp, shadow_lr and shadow_isp must be three distinct even addresses`);
// And its guards: rtl/cpu.sv compares bits 15:8 with the page and 7:4 with
// 0 and 0xf, so the page must start on 256 bytes and each guard be 16.
if (io.page & 0xff || io.guard_bytes !== 16)
  fail(`[cpu.io]: the page at 0x${io.page.toString(16)} must be 256-byte aligned and its guards 16 bytes, not ${io.guard_bytes}`);
// And the cycle counter's two words, decoded like the shadows from bits
// 15:2 - so on four bytes - and clear of them and of the guards.
if (typeof io.cycles !== 'number' || io.cycles & 3 || (io.cycles & ~0xff) !== io.page
    || (io.cycles & 0xf0) === 0 || (io.cycles & 0xf0) === 0xf0
    || shadowWords.some((a) => (a & ~3) === io.cycles))
  fail(`[cpu.io]: cycles must be four aligned bytes in the page, clear of the guards and shadows`);
// And the UART's three words, decoded by tools/fpga-system.sv from bits 15:1:
// even, in the processor's half - which rtl/cpu.sv reads ahead of memory only
// at the shadows and the counter - and clear of those.
const uartWords = ['console', 'uart_status', 'uart_divisor'].map((n) => io[n]);
if (uartWords.some((a) => typeof a !== 'number' || a & 1 || a < io.page + 0x10 || a >= io.page + 0x80
                          || shadowWords.includes(a) || (a & ~3) === io.cycles)
    || new Set(uartWords).size !== 3)
  fail(`[cpu.io]: console, uart_status and uart_divisor must be distinct even words in 0x${(io.page + 0x10).toString(16)} - 0x${(io.page + 0x7f).toString(16)}, clear of the shadows and cycles`);
// tools/fpga-system.sv picks the UART's word to read by bits 7 and 1 alone:
// the data and the status are the four bytes at a multiple of four, below
// 0x80 in the page, where the GPU's are above.
if (io.console & 3 || io.uart_status !== io.console + 2 || io.console & 0x80)
  fail('[cpu.io]: uart_status must follow console, at a multiple of four with bit 7 clear');
// The USB port's three words, the same way; its data and status are the four
// bytes that differ from the UART's in bit 4 alone, which picks between them.
const usbWords = ['usb_data', 'usb_status', 'usb_ctrl'].map((n) => io[n]);
if (usbWords.some((a) => typeof a !== 'number' || a & 1 || a < io.page + 0x10 || a >= io.page + 0x80
                         || shadowWords.includes(a) || (a & ~3) === io.cycles || uartWords.includes(a))
    || new Set(usbWords).size !== 3)
  fail('[cpu.io]: usb_data, usb_status and usb_ctrl must be distinct even words beside the UART\'s');
if (io.usb_status !== io.usb_data + 2 || (io.usb_data ^ io.console) !== 0x10)
  fail('[cpu.io]: usb_status must follow usb_data, which must be console with bit 4 flipped');
// The SPI port's two: its data the word that differs from the USB port's in
// bit 3 alone, which picks it from the UART's and the USB port's words.
const spiWords = ['spi_data', 'spi_ctrl'].map((n) => io[n]);
if (spiWords.some((a) => typeof a !== 'number' || a & 1 || shadowWords.includes(a) || (a & ~3) === io.cycles
                         || uartWords.includes(a) || usbWords.includes(a))
    || io.spi_data !== (io.usb_data | 8) || io.spi_ctrl !== io.spi_data + 2)
  fail('[cpu.io]: spi_data must be usb_data with bit 3 set, and spi_ctrl the word after it');
if (io.spi_boot !== io.spi_data + 6)
  fail('[cpu.io]: spi_boot must be the third word after spi_data, past the sound\'s 0x043c');
if (typeof io.irq_pin !== 'number' || io.irq_pin & 1 || io.irq_pin < io.page + 0x10 || io.irq_pin >= io.page + 0x80
    || [...shadowWords, ...uartWords, ...usbWords, ...spiWords].includes(io.irq_pin) || (io.irq_pin & ~3) === io.cycles)
  fail('[cpu.io]: irq_pin must be an even word of its own in the processor\'s half');
// Model B's jumpers: a word of their own, read-only, which bits 15:1 alone
// pick out, so it is a compare beside the others.
if (typeof io.jumpers !== 'number' || io.jumpers & 1 || io.jumpers < io.page + 0x10 || io.jumpers >= io.page + 0x80
    || [...shadowWords, ...uartWords, ...usbWords, ...spiWords, io.irq_pin, io.spi_boot, io.page + 0x3c].includes(io.jumpers)
    || (io.jumpers & ~3) === io.cycles)
  fail('[cpu.io]: jumpers must be an even word of its own in the processor\'s half');
const ioGuard = spec.cpu.vectors.io_guard;
if (typeof ioGuard !== 'number') fail('[cpu.vectors] has no io_guard');
// The interrupt lines' vectors: rtl/cpu.sv adds four times the line's number
// to irq0's, and only to its low byte.
const irq0 = spec.cpu.vectors.irq0;
for (let n = 0; n < 8; n++) {
  if (spec.cpu.vectors[`irq${n}`] !== irq0 + 4 * n) fail(`[cpu.vectors] irq${n} is not irq0 + ${4 * n}`);
}
for (const v of [ioGuard, irq0, irq0 + 28]) {
  if ((v & 0xff00) !== (vector & 0xff00)) fail('[cpu.vectors] io_guard and irq0 - irq7 are not in brk\'s page');
}
const irqs = Object.entries(spec.cpu.irq ?? {});
if (irqs.some(([, n]) => !Number.isInteger(n) || n < 0 || n > 7)
    || new Set(irqs.map(([, n]) => n)).size !== irqs.length)
  fail('[cpu.irq]: each a distinct line, 0 - 7');
if ((sp ^ lr) !== 1 || (sp & 1) !== 0)
  fail(`sp is r${sp} and lr r${lr}: rtl/cpu.sv's kreg names them as {${sp >> 1}, which}, so they must be an even register and the one after it`);

const brkForm = spec.insn.find((i) => i.mnemonic === 'brk')?.form?.[0]?.encoding;
if (!brkForm) fail('isa/fructus.toml has no brk');
const brk = parseInt(brkForm.replace(/[\s_]/g, ''), 2);
if (brk !== 0)
  fail(`brk is opcode 0x${brk.toString(16)}: rtl/cpu.sv makes an interrupt a brk by ANDing the opcode to 0, which must become a mux`);

// --- the unary operations ------------------------------------------------------------
// rtl/alu.sv computes these five; unaryLayout() says which of bits 2:1 of the
// right-hand operand - `sel`, the imm3 value the encoding names - tells them
// apart.
const u = unaryLayout();
const FAST = ['bitrev', 'sxt8'], SLOW = ['clz', 'popcount'];
const fastHas = [...u.fast, u.fastThird?.mnemonic].filter(Boolean).sort();
const slowHas = [...u.slow, u.slowThird?.mnemonic].filter(Boolean).sort();
if (fastHas.join() !== FAST.join() || slowHas.join() !== SLOW.join())
  fail(`the spec's unary operations are ${fastHas.join(', ')} and, slow, ${slowHas.join(', ')}; `
       + `rtl/alu.sv computes ${FAST.join(', ')} and ${SLOW.join(', ')}`);
const s = u.selBit - 1, o = u.otherBit - 1;     // sel's bit for the pair, and for a third
const bit = (i, level) => (level ? `sel[${i}]` : `~sel[${i}]`);
const fastPair = `sel[${s}] ? ${u.fast[1]} : ${u.fast[0]}`;
const fast = u.fastThird ? `${bit(o, u.fastThird.level)} ? ${u.fastThird.mnemonic} : ${fastPair}` : fastPair;
const pop = u.slow[1] === 'popcount' ? `sel[${s}]` : `~sel[${s}]`;

const hex = (v, w) => v.toString(16).padStart(w, '0');
process.stdout.write(`// =============================================================================
// isa.svh - the facts about the instruction set that rtl/ writes by hand
// =============================================================================
//
// GENERATED by tools/gen-isa.js from isa/fructus.toml.  Do not edit.
//
// brk is opcode 0x${hex(brk, 2)}, and sp and lr are r${sp} and r${lr}: rtl/cpu.sv relies on
// both, and tools/gen-isa.js checks them.
// =============================================================================

\`ifndef FRUCTUS_ISA_SVH
\`define FRUCTUS_ISA_SVH

// [cpu.vectors] brk: where brk goes.
\`define FRUCTUS_VECTOR_BRK 16'h${hex(vector, 4)}

// [cpu.vectors] io_guard: where a load or store that touches a guard goes.
\`define FRUCTUS_VECTOR_IO_GUARD 16'h${hex(ioGuard, 4)}

// [cpu.vectors] irq0: where interrupt line 0 goes, and line n 4n above it.
\`define FRUCTUS_VECTOR_IRQ0 16'h${hex(irq0, 4)}

// [cpu.irq]: which line is whose.
${irqs.map(([k, n]) => `\`define FRUCTUS_IRQ_${k.toUpperCase()} ${n}`).join('\n')}

// [cpu.io]: the page, whose first and last 16 bytes are its guards.
\`define FRUCTUS_IO_PAGE 8'h${hex(io.page >> 8, 2)}

// [cpu.io]: the shadows' words in the I/O page, which loads and stores reach.
\`define FRUCTUS_IO_SHADOW_SP  16'h${hex(io.shadow_sp, 4)}
\`define FRUCTUS_IO_SHADOW_LR  16'h${hex(io.shadow_lr, 4)}
\`define FRUCTUS_IO_SHADOW_ISP 16'h${hex(io.shadow_isp, 4)}

// [cpu.io]: the irq pin's enable, bit 0.
\`define FRUCTUS_IO_IRQ_PIN 16'h${hex(io.irq_pin, 4)}

// [cpu.io]: the cycle counter, two read-only words, low first.
\`define FRUCTUS_IO_CYCLES 16'h${hex(io.cycles, 4)}

// [cpu.io]: the UART's words - tools/fpga-system.sv's, with FRUCTUS_UART.
\`define FRUCTUS_IO_CONSOLE      16'h${hex(io.console, 4)}
\`define FRUCTUS_IO_UART_STATUS  16'h${hex(io.uart_status, 4)}
\`define FRUCTUS_IO_UART_DIVISOR 16'h${hex(io.uart_divisor, 4)}

// [cpu.io]: the USB port's - tools/fpga-system.sv's, with FRUCTUS_USB.
\`define FRUCTUS_IO_USB_DATA    16'h${hex(io.usb_data, 4)}
\`define FRUCTUS_IO_USB_STATUS  16'h${hex(io.usb_status, 4)}
\`define FRUCTUS_IO_USB_CTRL    16'h${hex(io.usb_ctrl, 4)}

// [cpu.io]: the SPI port's - tools/fpga-system.sv's, with FRUCTUS_SPI.
\`define FRUCTUS_IO_SPI_DATA    16'h${hex(io.spi_data, 4)}
\`define FRUCTUS_IO_SPI_CTRL    16'h${hex(io.spi_ctrl, 4)}
\`define FRUCTUS_IO_SPI_BOOT    16'h${hex(io.spi_boot, 4)}

// Model B's J11, with FRUCTUS_JUMPERS: read-only, a bit a jumper fitted.
\`define FRUCTUS_IO_JUMPERS     16'h${hex(io.jumpers, 4)}

// The registers the exception routines and the block moves name.
\`define FRUCTUS_REG_SP 3'd${sp}
\`define FRUCTUS_REG_LR 3'd${lr}
\`define FRUCTUS_REG_SPLR 2'd${sp >> 1}   // sp and lr but for bit 0, which is 1 for lr

// The fast unary operations, by sel - the right-hand operand's bits 2:1, which
// for a unary instruction is the imm3 value its encoding names.
\`define FRUCTUS_UNARY_FAST(sel, bitrev, sxt8) (${fast})

// The slow pair, clz and popcount: popcount when this is 1.
\`define FRUCTUS_UNARY_POP(sel) (${pop})

\`endif
`);
