# FPGA peripheral support

**The UART** is an option of the system's, [`tools/fpga-system.sv`](../tools/fpga-system.sv) built with
`FRUCTUS_UART` and [`rtl/uart.sv`](../rtl/uart.sv), for the serial line most boards take to a
USB converter: ports `uart_rx` and `uart_tx`, and `uart_cts_n` for the
converter's CTS#, open drain. Eight data bits, no parity, one
stop bit, at 115200 baud from reset; the divisor at 0x0428 is clocks to a bit
less one, 12 bits, so 9600 baud and up.
Its data register is the console, so `putchar` reaches the host on the
hardware as it does on the simulator: a byte stored is sent, and a load takes
the byte received. The status word at 0x0422 has bit 0 `busy`, bit 1
`received`, bit 2 `overrun`, bit 3 `hold` (CTS# let go: the host should
wait), bit 4 the enable of an interrupt on `received`
and bit 5 of one while not `busy`, for a handler feeding a buffer out; each
has an interrupt line and a vector of its own. Its status and data, like the USB port's
and the display's status, reach a load only while the mode's late bit is
set ([`docs/vga.md`](vga.md), "Registers"); [`crt/include/fructus/io.h`](../crt/include/fructus/io.h) opens that
window around a load, and the headers read through it. A status of zero is idle, so
on a machine without the UART, where the word is plain memory, `putchar`'s
wait for `busy` to clear never waits. [`crt/include/fructus/uart.h`](../crt/include/fructus/uart.h) has
`fructus_uart_getc()` and the rest; `tools/fcc-run.mjs --input FILE` is what
its UART receives. Built without the option the system's netlist is the same
as before. With it the system is 4385 logic cells of the UP5K's 5280,
against 4229, and places at 28.13 MHz against 28.31 (medians of sixteen); two
pins, and no block RAM, DSP or SPRAM.

**The USB port** is another option, `FRUCTUS_USB` and [`rtl/usb.sv`](../rtl/usb.sv): a
low-speed host, 1.5 Mbit/s, for keyboards and mice, on two connectors that
share one engine - ports `usb_dp` and `usb_dm`, `usb_dp2` and `usb_dm2`, each
wanting 22 ohms in series and 15k to ground. The hardware does packets and
software transactions. Stores to the data register at 0x0430 append the
packets to send, a token and, for a SETUP or OUT, its DATA packet, 15 bytes
at most; GO in the control word at 0x0434 sends them back to back, each with
its SYNC, and waits for the answer, which goes into a buffer of its own, from
its PID on, for loads of the data register to take. The answer's end, or 20
bits of nothing, is the interrupt, the port's own vector. With ACK given with
GO, an answer whose CRC16 is good is ACKed by the hardware inside the 7.5-bit
turnaround that no interrupt could promise. The status word at 0x0432 has the
count received, both connectors' lines, and the 1 ms frame; the keep-alive
goes out every frame on both. [`crt/include/fructus/usb.h`](../crt/include/fructus/usb.h) has the registers,
the helpers that store tokens and data packets, and the CRCs;
[`tests/usb-check.mjs`](../tests/usb-check.mjs) holds the RTL to a device model on each connector.
`tools/fcc-run.mjs --usb-keyboard FILE` puts the port, [`tools/usb.js`](../tools/usb.js), a
transaction at a time, and a boot keyboard that types FILE,
[`tools/usb-keyboard.js`](../tools/usb-keyboard.js), on the simulator - `--usb-keyboard1` on the other
connector, `--usb-unplug` and `--usb-noise` for what goes wrong on a real
wire; [`tests/usb-keyboard.c`](../tests/usb-keyboard.c) enumerates it through `usb.h`.
[`crt/events-usb.c`](../crt/events-usb.c) is the driver, for a program on `events_run`: the port's
interrupt only puts an event, and the driver, that event's handler, finds,
resets, enumerates and polls a device on either connector, and gives its
reports to the device's class. [`crt/events-usb-keyboard.c`](../crt/events-usb-keyboard.c) is the class of boot
keyboards: it puts an `EVENT_KEY` for each key pressed, released or repeated,
with its character as a Unicode code point in one of three layouts, US, UK and
DK, which control-space cycles through, DK's five dead keys composing all 111
accented letters Unicode has for them, and Caps Lock with its light; a change
of layout is an `EVENT_LAYOUT`, which the terminal shows in a sprite.
[`crt/events-usb-mouse.c`](../crt/events-usb-mouse.c) is the class of mice: an `EVENT_MOUSE` has the buttons
and how far the mouse and its wheel have moved since the last. The boot
protocol has no wheel, so it reads the mouse's report descriptor, as it streams
past, for where the buttons, x, y and the wheel are in a report, and falls back
to the boot protocol if there is none to read. Movement that comes while the
event ring is full is added to the next event. [`tools/usb-mouse.js`](../tools/usb-mouse.js),
`--usb-mouse` and `--usb-mouse1`, is the mouse on the simulator, seven kinds
of it, two of them real mice's, and [`tests/usb-mouse-check.mjs`](../tests/usb-mouse-check.mjs) the check.
The driver's own code takes about 2% of the processor with nothing plugged in,
most of it looking at both wires every 1 ms frame, and 3% with a keyboard,
besides the queue's share of a thousand events a second (tests/usb-keys.c and a
profile, 2026-12-14).
The two buffers are two block RAMs. With the UART and SPI, the system is 5181
logic cells against 5121 with the single-connector port that interrupted a
byte at a time; the HDMI build 5210 against 5166 (2026-12-14).

**The SPI port** is another option, `FRUCTUS_SPI` and [`rtl/spi.sv`](../rtl/spi.sv): a byte at
a time on the flash's own pins, which [`rtl/spiboot.sv`](../rtl/spiboot.sv) has only while it
boots, so a running program can read and program the flash beyond its 64 KB
image, with three more chip selects for a header: ports `spi_cs0_n` and
`spi_cs1_n`, and the `irq` pin, which is driven only while it is selected and for
a cycle after. That pin interrupts while it is low, as a header device's
interrupt does, when the third select is not in use. Mode 0 at the system's clock, eight cycles a byte. A byte stored at
0x0438 is sent and the byte received kept; a load, through the late bit's
window, reads it with bit 15 `busy`. The control word at 0x043a has the four
selects and `stream`, with which a load that finds the port idle sends the
next byte, so a block is read at a load a byte; writing it ends any byte under
way. A store to 0x043e, `spi_boot`, boots again from the flash: the 64 KB
at the stored byte's page, `fructus_spi_boot()`, which is how the
[chooser](../chooser/README.md) starts a program. [`crt/include/fructus/spi.h`](../crt/include/fructus/spi.h)
has `fructus_flash_read()`, the JEDEC ID, erase and program. `tools/fcc-run.mjs --flash FILE` puts [`tools/flash.js`](../tools/flash.js), a
model of the board's W25Q32JV, behind the flash's select, and
[`tests/spi-check.mjs`](../tests/spi-check.mjs) runs [`tests/spi.c`](../tests/spi.c) on it and on the RTL and holds the
two alike. With the UART and USB, the system is 4966 logic cells against 4921,
29.45 MHz median against 30.01 (30.32 best against 30.45), sixteen seeds; two
pins and no block RAM.

[`tools/sim.js`](../tools/sim.js) implements all of this for a machine made with `io`, which is
[`tools/fcc-run.mjs`](../tools/fcc-run.mjs)'s. A program that touches a guard there exits 124, naming
the instruction after the one that did. [`tests/stack-guard.c`](../tests/stack-guard.c) recurses into
the top guard. [`rtl/cpu.sv`](../rtl/cpu.sv) maps the shadows too and traps on the guards, for
44 logic cells and no slowest path through any of it, and
[`tools/fpga-system.sv`](../tools/fpga-system.sv) has the GPU's registers.

