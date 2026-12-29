# Instruction set architecture

![The Fructus opcode map: 169 assigned first bytes in an eight-column grid, coloured by addressing mode, with a key](opcodes.svg)

## Design principles

**Instruction length comes from the first byte alone.** The decoder is a
256-entry table and the fetch unit never looks ahead. `tools/decode.js` asserts
it, which the assembler structurally cannot — it only ever goes the other way.

**Displacements count bytes and are never scaled by access width**, so that
a V8-style or SOM virtual machine can tag pointers in the low bit. Field offsets come out odd (`ld rd, [rp, #-1]`),
and a scaled displacement could not express them at all.

**There is no carry flag.** The carry out of a 16-bit add is recoverable from the
result — `sum < A` — so 32-bit arithmetic is add, compare, conditionally bump.

**`r5` belongs to the assembler.** Any immediate that does not fit its
instruction expands through it, so no function can promise to preserve it. This
is MIPS's `$at`, and it costs what MIPS's does.  It can be disabled for gcc
and assembler authors who are familiar with the restrictions on immediate range.

The rule that follows is **don't keep anything in `r5` that has to survive** —
not "check whether this particular instruction expands". Whether `lsr r5, lr, #14`
expands depends on which forms exist for that mnemonic, which is not something a
reader should have to know. So it is enforced rather than remembered: `npm test`
assembles every file in `libc/` and `libgcc/` against the `--noat` ruledef,
which omits every rule that borrows the scratch. A file that assembles there
cannot contain an expansion, and `r5` in it is an ordinary register.
`isa/abi.s` is the one exception, and expands exactly once on purpose to show
what it costs — the suite pins the count at one.

**Unaligned 16-bit access is legal**, with no fault, which is what lets the
stack pack byte arguments without padding.  It is not free: memory is a word
wide, so an aligned word moves in one cycle and an unaligned one a byte at a
time, a cycle a byte.  The first address decides for a whole `push`, `pop`,
`stm` or `ldm`, so a stack kept even moves a register a cycle.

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

## Possible enhancements

The opcode map makes the gaps visible, and two of them are worth naming. Neither
is implemented; they are here so the space does not get spent on something else
by accident. (Two earlier entries here, a multi-register store and an indexed
`ld rd, [ra, rb]`, have since become `stm`/`ldm` and the `[ra, rb]` forms of
`ld`, `ld8`, `st` and `st8`.)

### `rsb` with a `#1<<n` immediate

Slot `+4` of every ALU group is the immbit5 slot, and four of the eight
operations now use theirs — `add` (0x3c), `xor` (0x4c), `or` (0x54), `and`
(0x5c). `rsb` (0x44) is the one left that could plausibly want it:
`rsb rd, rd, #1<<n` computes (2ⁿ − rd), plausible for mirroring an index, and
no routine here has wanted one yet. The shifts leave theirs free because a
shift distance is four bits.

One opcode each and no new hardware — the 4-to-16 decoder is already built for
the other three. Cheap enough that the question is whether they earn their line
in the documentation, not whether the map can afford them.

The other three free `+4` slots — `shl`, `asr` and `lsr` at 0x64, 0x6c and 0x74
— are free for a reason and should stay that way. A shift count is masked to
four bits, so `1<<4` and everything above it reads as a shift of zero. immbit5
is meaningless there.

### The one-byte region

Thirty-two slots, `x000_xxxx`, and every one-byte instruction is in it:
the ones that take more than a cycle in `0000_xxxx` — `brk` and `halt` at the
bottom, `jmp r5` and `call r5` at 0x02 and 0x03 (the low bits of `jmp ra` and
`call ra`), the one-byte loads and store, `ret`, `rti`, `sei`, `cli`, pushes
and pops — and the single-cycle ones in `1000_xxxx`: `nop` at 0x82 and pinned
abbreviations — `add r0, r0, #1`, `mov r0, r1`, `mov r0, #0` and their
neighbours at one byte instead of two, as `push lr` and `ld r0, [sp, #0]` are
in the lower half.

`mov r0, #0` (0x88) is there for the 65C02's reason: `STZ` was one of that
part's most valuable additions because clearing a location is the commonest
thing a program does that the 6502 had no short way to say. Zeroing a register
is the same observation one level in — loop counters, accumulators, null
pointers, cleared flags — and `r0` is where a return value and a first argument
live.

**The second sixteen were spent by count**, not by guess: the fully pinned
instructions that occur most in SOM++'s DeltaBlue and in CoreMark at `-Os` and
`-O2` with `malloc` linked in, taken across all three so that no one program's
habits — an interpreter's dispatch, say — decide it. `jmp r5` and `call r5` are
the exception: r5 carries no argument, so an indirect target with its
arguments in r0-r3 can wait there, and gcc stages an indirect tail call in it
already.

## The zero page

Not an addressing mode, a convention with a relocation behind it. A register
holding 0x0200 is a base from which `[rb, #imm10]` reaches the whole of
0x0000–0x03ff, since imm10 is signed, and 0x0200 is a single set bit, so the
base costs a two-byte `mov`. The 6502's zero page was the same idea with the
base wired to zero.

```
0x0000 - 0x01ff  zp_lo   .zplo, .zplo.bss    [rb, #-512..-1]
0x0200 - 0x03ff  zp_hi   .zphi, .zphi.bss    [rb, #0..511]
0x0400 - 0x04ff  the I/O page, below
0x0500 - ...     the stack, growing down towards the I/O page from wherever
                 the system puts its top
```

In assembly, `.zplo` and `.zphi` switch to the two halves, and `#zp(sym)` in
any imm10 field is the symbol's displacement from the base, placed by the
linker as `R_FRUCTUS_ZP10`:

```
        .zplo
count:  .2byte  0
        .text
        mov     r4, #0x200
        ld      r0, [r4, #zp(count)]     ; 3 bytes, the imm10 form always
        st      r1, [r4, #zp(count)+2]
```

The linker refuses an address outside 0x0000–0x03ff, and the linker scripts
refuse a half that overflows. A program that wants zp_hi for something else
never says `.zphi`. A symbol is taken in an imm10 field only through `zp()`,
so `ld r0, [r4, #count]` is still an error rather than an address quietly
read as a displacement.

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

On the simulator, `ld/fructus-sim.ld` keeps 0x0000–0x0002 for a `jmp _start`,
since the CPU starts at 0. Above the zero page and the I/O page is a 4K
stack, 0x0500–0x14ff, then malloc's heap up to 0x7fff, then the program from
0x8000. `-Wl,--defsym=__stack_top=...` moves the boundary between the stack
and the heap; it must be a multiple of 256. A program that needs more than
32K moves the boundary between the heap and itself by defining `__heap_end`,
`asm (".globl __heap_end\n.set __heap_end, 0x6000");` for 40K, which the
script's default gives way to. The console is at 0x0420. The `jmp` also keeps every object off address 0, which is NULL;
`ld/fructus-rom16k.ld` keeps the two bytes free for the same reason.
`ld/fructus-writethru.ld`, for programs that draw in WRITETHRU, keeps
everything written below 0x8000: the stack from 0x0500 to 0x0fff, then
`.data` and `.bss`. Above 0x8000 are the font, the constants, `.upper` and
then as much of the code as fits; ld's `--enable-non-contiguous-regions`,
which `tools/fcc` always passes, puts the code that doesn't fit after `.bss`
instead, and malloc's heap is what is left up to 0x7fff. Code spills a
whole input section at a time, so `-ffunction-sections` lets it spill a
function at a time.
`tools/fpga-system.sv` has its registers in the I/O page.

## The I/O page

256 bytes at 0x0400, between the zero page and the stack. `[cpu.io]` in
`isa/fructus.toml` is the authority:

```
0x0400 - 0x040f  guard
0x0410 - 0x047f  the CPU's   0x0410 shadow_sp, 0x0412 shadow_lr, 0x0414 shadow_isp,
                             0x0424 cycles (two words, low first);
                             the system's UART: 0x0420 data (the console),
                             0x0422 status, 0x0428 divisor
0x0480 - 0x04ef  the GPU's   docs/vga.md, "Registers"
0x04f0 - 0x04ff  guard
```

**The guards trap.** A load or store that touches one runs out unchanged,
writing the memory behind a guard as it would any other, and then the CPU
enters `io_guard`, 0xffcc, in place of the next instruction, as an interrupt
does, so `lr` is that next instruction's address. The top guard is a stack
guard: the stack grows down towards it, so a push past the bottom traps. The
bottom one catches a zero page array indexed off its end. Both are debugging
aids, not something to recover from. The handler has a stack to report on,
since entry moves `sp` to `shadow_isp`, but a frame larger than 16 bytes can
step over the top guard with an `sp`-relative store.

**One register to a 16-bit word**, at its even address, so an aligned `st`
writes exactly one register and a wide data bus never has to merge two
unrelated ones. A register of 8 bits or fewer takes `st8` there as well. **A
large array is an address and a data register**, a word each: the address
increments on every access to the data register and wraps at the array's size.
A register the hardware changes, like a status word or an array's address,
reads as its current value.
So the GPU's 2 KB of sprite patterns cost the page four bytes.

**The shadows have a word each**, so a handler can read the interrupted code's
`sp` and `lr` for a crash report, a scheduler can swap them, and boot code can
set `shadow_isp` with a store instead of the `rti` it needs otherwise. They
are still not registers: no instruction names them.

**The cycle counter** counts every clock since reset, 32 bits in two
read-only words at 0x0424, low word first. It has no hold register, so the
high word can move between the two loads: read high, low and high again, and
go round once more if the high word changed. `fructus_cycles()` in
`crt/include/fructus/cycles.h` does that. The simulator gives the same count
as `rtl/cpu.sv` at every load, which `tests/cpu-check.mjs` holds it to, so a
difference of two readings there is what the hardware takes.

