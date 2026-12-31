# Instruction set architecture

## Registers

Eight registers of 16 bits, the program counter, and a little state for
interrupts. There are no flags to
test: a conditional branch does its own comparison.

| Register | Role | Notes |
|---|---|---|
| `r0` | first argument, return value | Caller-saved. Has many 1-byte encodings, such as `mov r0, #0` and `add r0, r0, #1`. |
| `r1` | second argument, second word of a return value | Caller-saved. |
| `r2`, `r3` | third and fourth arguments, third and fourth words of a return value | Caller-saved if the function's signature uses them for arguments or its return value, otherwise callee-saved. |
| `r4` | general | Always callee-saved, and never an argument. The frame pointer in the few functions that need one. |
| `r5` | scratch | Caller-saved, and never an argument. The assembler may use it to build an immediate that doesn't fit. `cli` leaves the old interrupt enable here and `sei` takes it from here. `jmp r5` and `call r5` are one byte. |
| `r6` | `sp`, the stack pointer | The stack grows down. `push` and `pop` use it, and entering or leaving an interrupt handler switches it to another stack. |
| `r7` | `lr`, the link register for return addresses | `call` puts the return address here, not on the stack, and `ret` jumps to it, so a function that makes calls must save it. Once saved, it is free for general use. |
| `pc` | program counter | Has no number, so no instruction can name it as an operand. During an instruction it is the address of the next one, which is what branches are relative to and what `call` puts in `lr`. |
| `shadow_sp`, `shadow_lr`, `shadow_isp` | shadow registers | Used automatically by interrupts and `rti`. Have no numbers, but each has an address in the I/O page: 0x0410, 0x0412 and 0x0414. See [Interrupts](#interrupts). |
| `ie` | interrupt enable | One bit, 0 from reset. Has no number and no address: `cli` clears it and leaves the old value in `r5`, and `sei` sets it from `r5`. Interrupts clear it and `rti` sets it. |

The calling convention in full, with variadic functions and 32-bit values, is in
the comments of [`isa/abi.s`](../isa/abi.s).

![The Fructus opcode map: 169 assigned first bytes in an eight-column grid, coloured by addressing mode, with a key](opcodes.svg)

## Design principles

**Instruction length comes from the first byte alone.** Because of the layout
it's just a few LUTs to get the length. The rest of the decoder is fairly
regular too.  It is table based in the current FPGA implementations.

**Displacements count bytes and are not scaled by access width**, so that
a V8-style or SOM virtual machine can tag pointers in the low bit.
Field offsets come out odd in tagged VMs (`ld rd, [rp, #-1]`),
and a scaled displacement could not express them at all.

**There is no carry flag.** The carry out of a 16-bit add is recoverable from the
result — `sum < A` — so 32-bit arithmetic is add, compare, conditionally bump.

**`r5` belongs to the assembler.** Not all immediates fit in the instruction
encoding.  Any immediate that does not fit its
instruction expands through r5 in the assembler, so naturally r5 is caller-save.
This is like MIPS's `$at`.  In practice, though, most code disables this feature.
gcc doesn't need it and hand-crafted (or AI crafted) assembler is mostly just written
with an awareness of which constants are encodable, freeing up r5 as a regular register.

**Unaligned 16-bit access is legal**, with no fault, but on the current
implementation it costs a cycle because the data bus is 16 bits aligned.

**The exception instructions are the lowest opcodes** — `brk` at `0x00`,
`halt` at `0x01` — so erased memory, an unwritten ROM and a wild jump into a
zeroed page all trap to the handler with the faulting address in `lr`, where a
monitor can print it. `nop` is at `0x82`, away from them.

**The cost model is the pipeline's**, and it is under `[cpu]` in the spec,
with the fetcher keeping up: an ALU instruction is one cycle; a conditional
branch guessed right one if not taken and two if taken, and guessed wrong
five; `jmp` and `call` to an absolute address two and three; through a
register five, or two and three when the guess of the target is right, and
`ret` five, or two when the return stack's guess is right; any of them one
more when the instruction at the target spans two words, except a call that
went straight to its target; `ld`, `ld8` and a store of N accesses N + 1, and
`pop` and `ldm` N + 2, where an access is a byte or a whole word at an even
address, so `ld` and `st` are two aligned and three not, and a three-register
`push` four with sp even and seven with it odd;
mul, mulhu, mulhs, clz and popcount two. A taken branch is what
makes a longer unrolled loop worth anything once the instruction mix is fixed,
and a memory instruction is the slowest thing a program does often. The
simulator does not keep a list of which instructions are which: the semantics
say which assign `pc` conditionally, which unconditionally, and which touch
memory.

### The one-byte region

Thirty-two slots make up the one-byte instruction range: `x000_xxxx`.  Some
of the instructions in this range are special instructions that are naturally
without parameters, like `brk` and `halt`, `ret`, `rti`, `sei`, and `cli`.

The rest of the one-byte range is filled up with one-byte aliases for instructions
that occur frequently in the test programs. They have no performance-advantage,
only a code density advantage.  This is abbreviations like `add r0, r0, #1`,
`mov r0, r1`, `mov r0, #0` or the common stack operations like
`push lr` and `ld r0, [sp, #0]`.

**The one byte instructions were selected based on their static frequencies**:
the fully pinned
instructions that occur most in SOM++'s DeltaBlue and in CoreMark at `-Os` and
`-O2` with `malloc` linked in.

## The zero page

Not an addressing mode, a convention with a relocation behind it. A register
holding 0x0200 is a base from which `[rb, #imm10]` reaches the whole of
0x0000–0x03ff, since imm10 is signed, and 0x0200 is a single set bit, so the
base costs a two-byte `mov`. This was inspired by the 6502's zero page,
but in practice it's a tough tradeoff to dedicate a register to accessing
globals, so it's not much used.

```
0x0000 - 0x01ff  zp_lo   .zplo, .zplo.bss    [rb, #-512..-1]
0x0200 - 0x03ff  zp_hi   .zphi, .zphi.bss    [rb, #0..511]
0x0400 - 0x04ff  the I/O page, below
0x0500 - ...     the stack, growing down towards the I/O page from wherever
                 the system puts its top
```

The linker understands this, so you can just mark a variable as .zplo
(0-0x1ff) or .zphi (0x200-0x3ff) and it will relocate load and store
instructions under the assumption that the base register points at
0x200.

```
        .zplo
count:  .2byte  0
        .text
        mov     r4, #0x200
        ld      r0, [r4, #zp(count)]     ; 3 bytes, the imm10 form always
        st      r1, [r4, #zp(count)+2]
```

In C, `__attribute__ ((zp))` puts a variable with static storage in zp_lo and
`__attribute__ ((zp ("hi")))` in zp_hi. Its address stays an ordinary one, so
`mov rd, #x` then `[rd, #0]` still reaches it, and gcc decides per function
which way is smaller: through the base, a function touching d zero page
variables r times costs about 2 + 3r bytes in one register, and directly
3d + 2r in d of them. So the base wins with several variables and loses with
one variable used often. An element at a variable index is reached
`[rt, ri]` either way and counts for neither. `-mzp-base=always` and
`-mzp-base=never` override the choice. The base is one pseudo set at the top
of the function, so the register allocator decides whether to keep it or to
rematerialize the `mov` where it is used.

## Memory map

Memory is 64 KB of RAM, flat, for code and data alike. The machine fixes only
these addresses, the same on the simulator and on the boards:

| Address | |
|---|---|
| 0x0000 | where the processor starts from reset |
| 0x0400–0x04ff | [the I/O page](#the-io-page) |
| 0x8000–0xffff | in two of the display's modes, stores here, or loads and stores, go to a frame buffer instead ([`vga.md`](vga.md)) |
| 0xffcc–0xffff | [the vectors](#the-vectors) |

The rest is the linker script's choice, and **the simulator's script and the
Model A's lay a program out differently**. [`tools/fcc`](../tools/fcc) uses the simulator's
unless told otherwise with `-T`.

| | Simulator: [`ld/fructus-sim.ld`](../ld/fructus-sim.ld) | Model A: [`ld/fructus-writethru.ld`](../ld/fructus-writethru.ld) |
|---|---|---|
| 0x0000–0x0002 | `jmp _start` | the same |
| 0x0003–0x03ff | the zero page | the same |
| 0x0400–0x04ff | the I/O page | the same |
| from 0x0500 | the stack, 4K, to 0x14ff | the stack, 2.75K, to 0x0fff |
| to 0x7fff | malloc's heap | `.data`, `.bss`, code that doesn't fit above 0x8000, then malloc's heap |
| from 0x8000 | code, constants, `.data`, `.bss` | the font, constants, `.upper`, then as much of the code as fits, to 0xffcb |
| 0xffcc–0xffff | the vectors if the program uses the event queue, else more program | the vectors, always |

The Model A's script keeps everything a program writes below 0x8000 because it
is for programs that draw in the display's WRITETHRU mode, where a store above
that goes to the frame buffer and not to memory.

In both, the `jmp` at 0 also keeps every object off address 0, which is NULL,
and `-Wl,--defsym=__stack_top=...` moves the top of the stack. On the
simulator's script that must be a multiple of 256, and a program that needs
more than 32K moves its start down into the heap by defining `__heap_end`:
`asm (".globl __heap_end\n.set __heap_end, 0x6000");` for 40K. On the Model A's,
code spills a whole input section at a time, so `-ffunction-sections` lets it
spill a function at a time.

The simulator, [`tools/fcc-run.mjs`](../tools/fcc-run.mjs), also behaves differently in three ways:

| | Simulator | Model A |
|---|---|---|
| memory at the start | the image, and zero everywhere else | all 64 KB copied from flash |
| `halt` | ends the run, with `r0` as the exit status, even with interrupts on | waits for an interrupt |
| touching a guard | ends the run, with exit status 124 | enters `io_guard` |

It models the display and its modes, so a program linked with the Model A's
script runs on it too. The reverse doesn't hold: the simulator's script leaves
`.bss` out of the image and relies on memory starting as zeros.

## The I/O page

256 bytes at 0x0400, between the zero page and the stack. `[cpu.io]` in
[`isa/fructus.toml`](../isa/fructus.toml) is the authority:

```
0x0400 - 0x040f  guard
0x0410 - 0x047f  the CPU's   0x0410 shadow_sp, 0x0412 shadow_lr, 0x0414 shadow_isp,
                             0x0418 the irq pin's interrupt enable,
                             0x0424 cycles (two words, low first);
                 devices'    the UART's 0x0420 data (the console), 0x0422 status
                             and 0x0428 divisor; USB, SPI and sound from 0x0430:
                             docs/io.md
0x0480 - 0x04ef  the GPU's   docs/vga.md, "Registers"
0x04f0 - 0x04ff  guard
```

**The guards trap.** The top guard is a stack guard: the stack grows down
towards it, so a push past the bottom traps. The bottom one catches a zero page
array indexed off its end. The load or store completes, writing the memory
behind the guard as it would any other, and then the CPU enters `io_guard` as
it would [an interrupt](#interrupts), but whether or not interrupts are on.
Up to two more instructions may run first, so `lr` is just after the culprit,
not exactly at it. This is a debugging aid, not something to recover from, and
a frame larger than 16 bytes can step over the top guard with an `sp`-relative
store.

**One IO register to a 16-bit word**, at its even address, so an aligned `st`
writes exactly one IO register and a wide data bus never has to merge two
unrelated ones. A register of 8 bits or fewer takes `st8` there as well. **A
large array is an address and a data register**, a word each: the address
increments on every access to the data register and wraps at the array's size.
So the GPU's 2 KB of sprite patterns cost the IO page four bytes.

**Registers the hardware changes**, like a device's status word, need the
display mode's late bit set to be read. `fructus_io_load` in
[`crt/include/fructus/io.h`](../crt/include/fructus/io.h) does that; [`docs/vga.md`](vga.md), "Registers", says why.
The shadow registers and the cycle counter don't need it.

**The cycle counter** counts every clock since reset, 32 bits in two
read-only words at 0x0424, low word first. It has no hold register, so the
high word can move between the two loads: read high, low and high again, and
go round once more if the high word changed. `fructus_cycles()` in
[`crt/include/fructus/cycles.h`](../crt/include/fructus/cycles.h) does that. The simulator gives the same count
as [`rtl/cpu.sv`](../rtl/cpu.sv) at every load, which [`tests/cpu-check.mjs`](../tests/cpu-check.mjs) holds it to, so a
difference of two readings there is what the hardware takes.

## Interrupts

A C program that uses the event queue needs none of this: see "Interrupts as
events" in [`tools.md`](tools.md).

**There is no second register set.** A handler runs with the same eight
registers and the same `pc` as the code it interrupted. Entering a handler and
leaving it only copy a few values between those and three shadow registers:
entry puts the interrupted `sp` and `lr` aside in shadow registers, since it
needs `sp` for the handler's stack and `lr` for the return address, and `rti`
puts them back. `r0` to `r5` are not touched, so the handler finds the
interrupted code's values in them and must leave them as they were.

Besides the ordinary registers, then, there is one flag and the three shadow
registers:

| | |
|---|---|
| `ie` | interrupts are on. No instruction reads it but `cli` |
| `shadow_sp`, 0x0410 | the interrupted code's `sp`, while a handler runs |
| `shadow_lr`, 0x0412 | the interrupted code's `lr`, while a handler runs |
| `shadow_isp`, 0x0414 | the handlers' `sp`, while a handler isn't running |

Reset clears `ie`. It leaves the shadow registers undefined, so set
`shadow_isp` to the top of an interrupt stack before turning interrupts on.

The shadow registers never stand in for `sp` or `lr`: an instruction that names
`sp` means the one `sp`, in a handler too. No instruction has a shadow register
as an operand, but each is a word in the I/O page for loads and stores. A crash handler can report the interrupted
`sp` and `lr`, and a scheduler can swap them.

### Entry and return

An interrupt is taken between two instructions. It does what `brk` does, except
that `brk` has a vector of its own. `rti` is the exact inverse:

| Entry | `rti` |
|---|---|
| `shadow_lr = lr` | `pc = lr` |
| `lr = pc` | `lr = shadow_lr` |
| `shadow_sp = sp` | `shadow_isp = sp` |
| `sp = shadow_isp` | `sp = shadow_sp` |
| `ie = 0` | `ie = 1` |
| `pc = vector` | |

`pc` is the address of the next instruction to run, so after a `brk` or a
`halt`, `rti` goes on after it. Four things follow:

* **Entry touches no memory**, so it works even when the interrupted `sp` is bad.
* **A handler saves what it uses** of `r0` to `r5`, and `lr`, its return
  address, if it makes a call. It must pop all it pushed before `rti`, which keeps `sp` as the
  next handler's.
* **`rti` always turns interrupts on**, so a `brk` in code that had them off
  returns with them on.
* **Handlers don't nest.** A second entry, by `brk` or a guard too, overwrites
  `shadow_sp` and `shadow_lr` and starts again at the top of the interrupt
  stack. A handler that wants to be interrupted must first save those two, and
  point `shadow_isp` at stack that it won't use itself. Before its `rti` it
  turns interrupts off and restores the two.

### `cli` and `sei`

| | |
|---|---|
| `cli` | `r5 = ie; ie = 0` |
| `sei` | `ie = r5 & 1` |

They are a pair: `cli` turns interrupts off and leaves in `r5` whether they were
on, and `sei` *restores* that. So critical sections nest, and work in handlers:

```
        cli
        ...             ; interrupts are off; r5 must survive, or be saved
        sei             ; as they were before the cli
```

`sei` alone does not turn interrupts on: that is `mov r5, #1` and then `sei`.
`r5` is also the assembler's scratch register, so watch for an immediate between
the two that expands through it.

* **After `cli`, no interrupt is taken**, starting with the very next
  instruction. One that arrives during the `cli` comes before it or waits.
* **After a `sei` that turns them on, or an `rti`**, an interrupt already waiting
  may be taken before the next instruction, or after it. The pipelined core
  does the first and the microcoded core the second, so don't rely on either.

**`halt` stops until an interrupt**, which then returns to the instruction after
the `halt`. With interrupts off it stops until reset. `sei` followed by `halt`
is not a safe way to wait for an event: the interrupt can be taken between the
two, and then the `halt` sleeps with the event already there. `events_run` spins
instead.

### The vectors

Each vector is an address the processor jumps to, not a pointer it reads. The
slots are four bytes apart, room for a `jmp` and a spare byte. `[cpu.vectors]`
and `[cpu.irq]` in [`isa/fructus.toml`](../isa/fructus.toml) are the authority.

| Slot | | Entered when | On when | Until |
|---|---|---|---|---|
| 0xffcc | `io_guard` | a load or store touched a guard | always | |
| 0xffd0 | `irq0`, UART receive | a byte is waiting | 0x0422 bit 4 | the byte is read |
| 0xffd4 | `irq1`, display line | every eighth line begins | 0x0486 bit 0 | 0x0486 is written |
| 0xffd8 | `irq2`, UART transmit | the transmitter is idle | 0x0422 bit 5 | a byte is sent |
| 0xffdc | `irq3`, USB | a transaction ends or times out, or a frame begins | 0x0434 bits 0–2 | the flag is cleared in 0x0432 |
| 0xffe0 | `irq4`, the irq pin | the pin is low | 0x0418 bit 0 | the pin is high |
| 0xffe4–0xffec | `irq5`–`irq7` | unused | | |
| 0xfff0 | `nmi` | reserved, never entered | | |
| 0xfff4 | `illegal_insn` | reserved, never entered: an unused opcode stops the processor until reset | | |
| 0xfff8 | `brk` | `brk` runs | always | |
| 0xfffc | `reset` | never entered by the processor, which starts at 0 | | |

**Every device's enable is off at reset**, so hardware a program doesn't use
never interrupts it. If several lines are high, the lowest number goes first.

**The lines are levels.** The processor doesn't remember an interrupt; the
device holds its line high until it is served. A handler that returns without
doing what the last column says is entered again at once.

[`crt/vectors.s`](../crt/vectors.s) is the library's table. Each line's slot jumps to its driver's
handler, `__irq_uart_rx` for example, or to a `halt` if the program has no
driver for it. A program with a table of its own defines `__vectors`, and the
library's is left out.

A handler inherits the display's mode, and must leave it as it found it.
