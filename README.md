# Fructus

A 16-bit compact 8-register instruction set with an implementation of it as an FPGA
soft-core running at about 30MHz that can take as few as 614 FPGA cells.  A toolchain
that can compile C, C++, and Smalltalk.

Ports of gcc, g++, gas, gcc, ld, objdump, and SOM are provided.
A minimal libc and libgcc are provided. A rudimentary
embedded OS, based on an event loop is being built, with USB
support for both host and device roles.

Two prototype devices are in development, based on the tiny
iCE40 UltraPlus chip with just over 5000 LUTs.  They provide
a flat 64k on-chip memory map with two 32k frame buffers for
tear-free display updates at VGA resolution with 216 colours.

![The chooser, the program at power-up, on the simulator: the Fructus logo, five programs' icons, and the chosen one's description and QR code](chooser/screenshot.png)

This is [the chooser](chooser/README.md), which starts the programs in the flash.

The Fructus Model A has
USB-C, USB-A, VGA, HDMI, analog audio, Pmod, Qwiic. A USB-C
to serial chip provides a virtual serial port and the ability
to update the flash from a PC.

The Fructus Model B cuts down on the components for better manufacturability.
Audio and video over HDMI only, no VGA. No serial chip: software updates are handled
by an updater program, running on the softcore, exposing the DFU protocol over USB-C.

A simulator is available, written in JavaScript, with interrupts, virtual
displays, USB A peripherals, serial port. It runs at almost the same speed as
the FPGA. Tests keep it in sync with the much slower iverilog simulator.

The CPU runs at 30MHz on iCE40, but depending on the configuration it can be downclocked to
the 25MHz VGA pixel clock so it can be built with a single clock domain.

Because we have our own FPGA implementation, gcc/g++ fork, microkernel,
standard library, Smalltalk implementation, and (soon) Raspberry-PI-sized prototype
board we control the whole stack and changes can be made at whatever level
makes most sense. This also makes the project a lot of fun! At the same time it's an
exercise in working with limitations. In a tiny machine like this, where
the frame buffer has less than 1 bit per pixel, can you leverage sprites,
per-line scroll registers, character generators and a soft-CPU to deliver
something worthwhile? Maybe even with a soundtrack from an audio implementation
inspired by the Commordore 64?  In the 80s that was possible, why not now? It's small
enough that you can have the whole system in your head and in the palm of your
hand!

## ISA and FPGA implementation

There are two FPGA implementations.  In the performance implementation of the
core (2984 cells), most instructions take one cycle, whatever their length, in
a three-stage pipeline.  Full barrel shifter and 16×16 multiply, using the
iCE40's DSPs. An optional dynamic branch predictor in block RAM.

If performance is not so important to you, and all you need is a 16 bit CPU
that can run C/C++, you can pick the micro implementation.  This core is only
614 cells, and most ALU instructions take two cycles, so it runs at about half
the speed. It has the full barrel shifter and the multiply too, and runs the
same programs.  This implementation leaves a lot
of cells for your own FPGA structures, eg for unusual high speed peripheral
protocols.

Both counts include the full 64k of memory and the loader that fills it from
flash at power-up, but no peripherals.

Common for both is that there is no cache, no memory controller
for off-chip memory, no virtual memory, and no floating point hardware.
Memory is flat-addressable 64k plus 2x32k for the optional dual frame
buffers.

The [instruction set reference](docs/fructus-isa.pdf) (PDF) has a page for every
instruction: each of its encodings in hex and drawn bit by bit, its cycle
counts, its semantics and the spec's notes on it.  The opcode map and the design
principles are in [`docs/isa.md`](docs/isa.md).

The design is RISC-inspired:
- The only memory operations are load, store, push, pop, store-multiple, load-multiple.
- 8 16 bit registers, and all ALU instructions can use all 8.
- Flat 16 bit address space.
- All ALU operations have a regular three-register form, rd = ra * rb
- There's also an immediate form with immediates from -512 to 511: rd = ra * #imm
- For larger immediates the assembler can transparently use a scratch register.
- The stack pointer is a regular register, sp = r6
- The return address is a regular register, lr = r7
- No status flags, but explicit compare-branch and operations that write 0 or 1 to a regular register.
- Modern calling convention. Arguments and return values are passed in registers where possible, including small structs.

But we don't want to pay the typical code density penalty of RISC on a 64k machine
- Compact encodings for two-register forms where rd is ra.
- Compact encodings for smaller and common immediates like -16 to 15, single-bit-set, and common masks.
- One-byte encodings for very popular ALU operations that hard code all three arguments.
- The length of the instructions is 1-3 bytes and the first byte determines the length.
- Still many free opcodes for experimentation eg. instructions for garbage collectors (we already have popcount and clz).
- Byte packing: `movhi rd, ra, rb` or `movhi rd, ra, #imm` replaces ra's high byte without a spare
  register.
- The intention is that the assembler programmer can code as if all three-register and two-register-imm16
  forms were available, but the tooling selects the shortest possible encoding. For C code, gcc is aware
  of the encoding tradeoffs and selects instructions to match.
- Up to three arbitrary registers can be pushed or popped in a single two-byte instruction for compact
  function prologs and epilogs. Store-multiple and load-multiple can write or read up to three registers
  (repeats allowed) for memcpy, memset, strlen. Their pointer is fixed, as `sp` is for push and pop —
  `stm` stores through `r5` and `ldm` loads through `r1`, each counting up — which leaves all of
  byte 1 for the register list.

Originally inspired by 1980s 6502 machines, it has turned into an instruction
set for a tiny system-on-a-chip.  Because space is at a premium the instruction
encoding is non-obvious, but all encodings map onto a regular internal
architecture and the source-level assembly language is also regular.  The
irregularity is hidden between the assmbler and the instruction decoder.

The ALU is strictly two-input, single output. Comparator operations (conditional
branch and the "? 1 : 0" instructions iseq, isset, ishi) have a fourth 3-bit
input which selects the condition. Unary operations are implemented as
binary operations where the second (immediate) input selects the operation.

Right now almost half the opcode space is still free. Common instructions have a one-byte
encoding.

ALU instruction forms (those requiring 9 bits take up two opcodes):
- reg, reg, reg - *2-byte* - Any three registers
- reg, reg, imm3 - *2-byte* - Immediate is one of -1, 0, 1, 2, 3, 4, 6, 8
- reg, imm5 - *2-byte* - Immediate between -16 and +15
- reg, immbit5 - *2-byte* - Immediate is any value 1 << n or its bitwise complement
- reg, immask5 - *2-byte* - Immediate is one of the following or their complements: 
  0xc000, 0x3000, 0x0c00, 0x0300, 0x00c0, 0x0030, 0x000c, 0x0003,
  0xf000, 0x0f00, 0x00f0, 0x000f, 0xff00, 0xf0f0, 0xcccc, 0xaaaa
- reg, reg, imm10 - *3-byte* - Immediate is any value between -512 and 511
- reg (implicit in opcode), imm16 - *3-byte* - Any immediate, only for mov and some control flow instructions

Condition forms (all *2-byte*, but the branch instructions add a third byte for the relative PC offset):
- reg, reg, cond - The usual 8 conditions including overflow. Their inverses are achieved by reversing the two registers
- reg, imm5 - The imm5 selects common constant-condition pairs
- reg, immbit5 - Immediate as above is and-ed with the register and tested for zero (brclr) or non-zero (brset, isset)
- reg, immask5 - Immediate as above is and-ed with the register and tested for zero (brclr) or non-zero (brset, isset)

## The implementation structure

To allow experimentation with the ISA
[`isa/fructus.toml`](isa/fructus.toml) is the single source of truth. It holds
every encoding, every operand type, the instruction semantics. The
assembler, the decoder and the simulator are all generated from it or driven by
it.

fructus.toml also contains some of the considerations that went into the design so far, so
it's part of the documentation.

## Quick start

To compile and run programs, without building anything: the toolchain is a
Debian package, for Debian 12, Ubuntu 24.04 and newer, on amd64 and arm64.

```sh
curl -fsSL -o /tmp/fructus-toolchain.deb https://github.com/erikcorry/fructus/releases/latest/download/fructus-toolchain_$(dpkg --print-architecture).deb && sudo apt install /tmp/fructus-toolchain.deb
```

It installs `fructus-elf-gcc` and `fructus-elf-g++` (also `fcc`), the
binutils as `fructus-elf-as`, `-ld`, `-ar`, `-objdump` and the rest, and
`fructus-run`, the simulator: `fructus-elf-gcc -O2 hello.c -o hello &&
fructus-run hello.bin`.  `fructus-package` and `fructus-flash-section` put a
program on a Model A; the release's page says how, and has a flash image for a
new board.  [`tools/make-deb.sh`](tools/make-deb.sh) builds it and says what is in it;
[`.github/workflows/deb.yml`](.github/workflows/deb.yml) builds and tests it for each `v*` tag.

The g++ compiler supports a subset of C++: No exceptions, std collections, RTTI.  See below.

### Your own project

[fructus-grav](https://github.com/erikcorry/fructus-grav) is a small demo to
start from: one C file and a Makefile, with sprites and pixels, built with only
the package above and no checkout of this repository.  A project needs no more
than this:

```sh
fructus-elf-gcc -O2 game.c -o game                      # game.bin, 64K of memory from 0
fructus-run game.bin --keyboard                         # in a window, at the board's speed
fructus-run game.bin --frames frames --max-frames 60    # or a PNG a frame, without one

echo '{ "name": ["My game"], "program": "game.bin" }' > game.json
fructus-package game.json -o game.pkg                   # for the flash
fructus-flash-section --data 9 game.pkg                 # section 9 of a Model A's
```

The headers say how to use the hardware, [`fructus/display.h`](crt/include/fructus/display.h) first; they are in
`/usr/lib/fructus/crt/include/fructus`.  [`docs/tools.md`](docs/tools.md) lists
them, [`docs/vga.md`](docs/vga.md) has the display in full, and
[`chooser/README.md`](chooser/README.md) what else `game.json` can say.

### Working on Fructus itself

From a checkout:

```sh
just install-deps              # the apt packages: gcc's prerequisites, iverilog, yosys
cargo install customasm        # the second assembler the suite checks gas against
npm install                    # one dependency: a TOML parser
npm run gen                    # build/fructus.asm, the customasm ruledefs, from the spec
just build-tools               # gas, ld, objdump and readelf for fructus-elf
just build-gcc                 # the C compiler and libgcc
npm test                       # the suite: 168 checks
```

Then compile a C program and run it on the simulator. [`tools/fcc`](tools/fcc) drives gcc,
links crt0 and the C library, and writes a flat image; the exit status of the
run is `main`'s:

```sh
just run-c examples/hello.c
tools/fcc -O2 examples/hello.c -o build/hello && node tools/fcc-run.mjs build/hello.bin
```

Assembly runs on the bare simulator, which starts at address 0 and can trace
each instruction:

```sh
customasm -q build/fructus.asm myprog.s -f binary -o build/myprog.bin
npm run sim -- build/myprog.bin --trace
```

```
0000  mov r0, #10          r0=0000 r1=0000 r2=0000 ... r6=fffe r7=0000
0002  mov r1, #0           r0=000a r1=0000 ...
0004  add r1, r1, r0       r0=000a r1=0000 ...
0005  add r0, r0, #-1      r0=000a r1=000a ...
0006  br   ne, r0, #0, 0x0004   r0=0009 r1=000a ...
halted after 33 instructions
```

The registers on each line are the state entering that instruction, not after
the instruction.

# Other documentation

The [FPGA implementation](docs/implementation.md) for a small FPGA: an iCE40 with just over 5000 LUTs.

The [tests, mostly vibed by Claude](docs/tests.md).

The [instruction set architecture](docs/isa.md), a RISC-inspired 16 bit variable length instruction set, optimized for small internal memory banks.

The [peripheral support](docs/io.md), implemented in the FPGA with drivers in C/C++.

The [builds and their performance](docs/builds-and-performance.md). Not all features fit in all builds, for example the branch predictors are not always dynamic. The system clock is sometimes limited to match the pixel clock of the display. A Fructus board can fit many FPGA bitstreams and programs in flash and you can pick one when booting into the chooser.

[Tools](docs/tools.md): Compilers, library, minimal embedded OS. Programming support for peripherals.

## Repository overview:

```
isa/fructus.toml      the ISA: encodings, operand types, semantics, rationale
isa/abi.s             the calling convention in assembly format
tools/                the toolchain, all driven by the TOML
rtl/                  hardware, mostly generated from the spec
crt/                  crt0, the C library, malloc and the drivers, in C
libc/                 the libc routines written by hand in assembly
libgcc/               gcc's support routines, in assembly
ld/                   linker scripts: the simulator's, the board's for WRITETHRU, a 16K ROM
examples/             C programs to run on the simulator, with the display
rom/                  a minimal ROM image, built by `just rom`
docs/                 the generated opcode maps and instruction set reference
ideas/                proposals, not yet built
tests/                the test suite
```

## License

ISC, [`LICENSE`](LICENSE). Parts that came from others are listed in
[`THIRD-PARTY.md`](THIRD-PARTY.md), with their licences.
