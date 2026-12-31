# Fructus Tools

| | |
|---|---|
| `npm run check` | validates the encoding invariants and the object format, prints the opcode census |
| `npm run gen` | emits `build/fructus.asm`, a customasm ruledef |
| `npm run sim -- <bin>` | runs a flat binary. `--trace`, `--pc`, `--sp`, `--max` |
| `just profile <prog> [<prog2>]` | where a compiled program's cycles go — by function, kind of cost, mnemonic and, with `-g`, source line — or two builds compared row by row. `--from`/`--to` a symbol, `--per`, `--lines`, `--kinds` |
| `just bench [<compiler>] [flags]` | five small C kernels in `tests/bench`, their cycles and bytes, for weighing a compiler change |
| `npm run map` | the opcode map: `build/opcodes.html` and [`docs/opcodes.svg`](opcodes.svg) |
| `npm run manual` | the instruction set reference, [`docs/fructus-isa.pdf`](fructus-isa.pdf), from the spec |
| `npm run map6502` | the same map for the NMOS 6502: `build/6502.html` and [`docs/6502.svg`](6502.svg) |
| `npm run rtl` | the generated files in `rtl/`, from the spec |
| `npm test` | everything, `npm run check` included |
| `just bitstream <build>` | a ready-made build's bitstream, `build/bitstreams/<build>.bin`: see [Builds](#builds). `--list` has them |
| `just flash-image <build> <prog.bin> <out>` | that bitstream and a program from [`tools/fcc`](../tools/fcc) as a flash image for iceprog. `--entry entry.json` adds a chooser entry and its program, `--full` pads to the whole 4 MB |
| `just release <version>` | a release's files but for the `.deb`s: see [Builds](builds-and-performance.md) |
| `tools/flash-section.sh <section> <file.pkg>` | one of [`tools/package.mjs`](../tools/package.mjs)'s packages into one section of Model A's flash, by iceprog. A program's storage stays as it is; `--data` replaces it too, for a first install or over another program |
| `just chooser [<build>]`, `just chooser-show` | [the chooser](../chooser/README.md) and its demo entries as a flash image; on the simulator in a window, with `fcc-run --tty`, so that the terminal entry gets a shell: until the chooser's soft boot its UART lines go to stderr and the shell waits |

Heading for hardware: [docs/fpga-toolchain.md](fpga-toolchain.md) are the
guide to installing the open-source iCE40 toolchain.

### gcc

There is a gas port and a gcc port.  g++ works with no exceptions, no RTTI, no std lib.
Soft floating point routines are not written yet, and printf doesn't support floating
point formats.

- char: 8 bit
- short: 16 bit
- int: 16 bit
- pointer: 16 bit
- long: 32 bit
- long long: 64 bit

Unusually, the calling convention depends on the arity. `r2` and `r3` are caller-saved
when the function takes an argument in them and callee-saved when it does not —
a static approximation of interprocedural register allocation.
[`isa/abi.s`](../isa/abi.s) has the arguments for and against.  So far it's working great.

- r0: caller save
- r1: caller save
- r2: caller save if it passes an argument or returns a value
- r3: caller save if it passes an argument or returns a value
- r4: callee save
- r5: caller save, used for large immediates
- r6: sp, stack pointer
- r7: lr, return address

Atomic operations: `__atomic_*` and the older `__sync_*`, C's `_Atomic`,
C++'s `std::atomic` - are `cli`, the operation, `sei`: inline for a byte or a
word, and in
`libgcc/config/fructus/atomic.c` for anything wider. Loads and stores of
bytes or (16 bit) words don't need it, being naturally atomic.

`cli` leaves the old interrupt flag
in the low bit of r5 and `sei` puts it back, so that we can use the same
routines in interrupt handlers where they are not really needed, since nothing
can interrupt.

For longer sequences, [`fructus/atomic.h`](../crt/include/fructus/atomic.h) also has avr-libc's `ATOMIC_BLOCK`.

### The C library and the drivers in it

There is one library, `libc.a`, and it holds the hardware drivers as well as
the C library.  That's unusual, but there is no operating system to put them
in, so the program drives the machine itself.  `fcc` (Fructus gcc) links the
library into every program and adds its headers to every compile: nothing to `-l` or `-I`.

Each function is in a section of its own and the link drops the unused ones.
The idea is that by calling an initialization function for a driver you cause
the linked to include the rest of the driver. There is no "make config" for
the OS/driver functions.

`libc.a` is built from:

- [`crt/libc.c`](../crt/libc.c): strings, `ctype`, `strtol`, `qsort`, `printf`
- [`crt/malloc.c`](../crt/malloc.c): the heap
- [`crt/events.c`](../crt/events.c): the event queue and the event loop
- [`crt/events-uart.c`](../crt/events-uart.c), [`crt/events-line.c`](../crt/events-line.c), [`crt/events-usb.c`](../crt/events-usb.c): the drivers,
  one member each, for the UART's received bytes, the display's line
  interrupt and the USB port, each with the handler for its interrupt line
- [`crt/events-usb-keyboard.c`](../crt/events-usb-keyboard.c), [`crt/events-usb-mouse.c`](../crt/events-usb-mouse.c): keyboards and mice,
  classes of the USB driver's ([`crt/usb-class.h`](../crt/usb-class.h)), each linked only into a
  program that asks for it
- [`crt/pointer.c`](../crt/pointer.c): a mouse pointer, an arrow in sprite 0, for a program that
  wants one
- [`crt/vectors.s`](../crt/vectors.s): the interrupt vector table, linked into any program that
  uses the event queue, on any linker script, and always by
  [`ld/fructus-writethru.ld`](../ld/fructus-writethru.ld): each interrupt line goes to its driver's
  handler, and every fault halts
- [`crt/new.cc`](../crt/new.cc): `operator new` and `delete`, non-throwing
- `libc/*.s`: `memcpy`, `memset`, `setjmp` and the rest in assembly

[`crt/crt0.s`](../crt/crt0.s) is the startup code, linked separately.

The headers are in `crt/include`: the standard ones (`stdio.h`, `stdlib.h`,
`string.h`, ...) and the machine's own, in `crt/include/fructus/`:

| Header | The device | Its code |
|---|---|---|
| `uart.h` | the serial line: send, receive, baud rate | inline in the header; `putchar`, and so `printf`, is in `libc.a` |
| `atomic.h` | none: `ATOMIC_BLOCK`, a block with interrupts off | inline |
| `events.h` | the event queue and event loop, and the drivers that feed it: UART bytes and display lines | `libc.a`: [`crt/events.c`](../crt/events.c) and a member per driver |
| `display.h` | the display's registers and frame buffers | inline |
| `pointer.h` | a mouse pointer in sprite 0, moved by the mouse's events | `libc.a`: [`crt/pointer.c`](../crt/pointer.c) |
| `io.h` | loading the registers the hardware changes | inline |
| `cycles.h` | the cycle counter | inline |
| `spi.h` | the SPI port and the flash on it | inline |
| `usb.h` | the low-speed USB host port | inline |
| `usbdev.h` | the USB device port, `b-updater`'s | inline |
| `audio.h` | the sound engine: three voices | inline |
| `chooser.h` | the flash's directory of bootable images, for [`chooser/`](../chooser/README.md) | declarations only |

Most of a driver is the header itself, compiled into the program, and
only the console and the interrupt-driven event queue, with the vector table
that leads to it, are code in the library.  The IO registers' addresses aren't
in the headers.  They are symbols the linker scripts in `ld/` define
(`__uart_status = 0x0422;`), so a program gets them from whichever script it
links with.

#### Interrupts as events

A program on the board's script gets its interrupts as events, and has no
assembly to write and nothing to configure.  It registers a handler for each
event type in `main` and ends with the event loop, which doesn't return:

```c
#include <fructus/events.h>

static void bytes (struct event *e, void *context)
{
  /* e->length bytes from the UART at e->data */
}

int main (void)
{
  events_on (events_uart_rx (), bytes, &state);
  events_run ();
}
```

The event type comes from a function, not a constant, because calling it is
what links the driver.  Each device has an interrupt line of its own, and
the processor enters each line at a vector of its own (`[cpu.irq]` in
[`isa/fructus.toml`](../isa/fructus.toml)), so no handler reads a status to find out why it ran.
[`crt/vectors.s`](../crt/vectors.s) jumps from each line's slot to a handler named after the
line, `__irq_uart_rx` say, which it defines weakly, to halt.  Each driver
is a member of `libc.a` of its own that defines its line's handler and its
getter, and the linker takes a member only for a symbol the program uses.
So the program gets the drivers whose getters it calls and no others, and
their handlers replace the weak ones.  A getter also turns its device's
interrupt on, and it comes once `events_run` or `events_start` turns
interrupts on.  [`teletext/main.cc`](../teletext/main.cc) is written this way.  A program that takes its events itself, as the terminal
does while it draws, calls the getters and `events_start()` and then
`event_next()`.  One that wants a different vector table defines `__vectors`
in its own, and the library's is left out.

In a checkout, `fcc` rebuilds `libc.a` (in `build/crt`) whenever a source is
newer than it.  The Debian package has it prebuilt in
`/usr/lib/fructus/lib/crt`, the headers in `/usr/lib/fructus/crt/include` and
the linker scripts in `/usr/lib/fructus/ld`, all from the release it was
built from.  A program built against the package gets that release's library
and headers, whatever its own checkout has.

