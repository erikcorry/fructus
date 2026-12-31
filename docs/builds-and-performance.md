# Fructus FPGA builds and performance

## Builds

Various configurations of Fructus are possible, with a performance or micro
core (see below). There is support for various
IO engines and peripheral buses.

Not all features fit in the FPGA at once with the performance core, so there are several
preconfigured builds that fit and make sense, currently all using the performance
core.

Each bitstream sets its own clock, using the board's 12 MHz oscillator and the
UP5K's one PLL, whose settings are part of the bitstream. So one board can run
a 30 MHz program and a 25.2 MHz game from the same flash. The UP5K has only
one PLL, so a build with a display runs the processor at the pixel clock.
[`tools/builds.mjs`](../tools/builds.mjs) defines six builds. Each is named for
the board it is for. Bitstream 0 is a chooser on both boards, `a-chooser` or
`b-chooser`. The builds for the other slots are started from it by
`SB_WARMBOOT` ([`ideas/warmboot.md`](../ideas/warmboot.md)):

| Build | Board | Display | Sound | I/O | Branch prediction | Clock | Logic cells | Block RAMs |
| --- | --- | --- | --- | --- | --- | --- | ---: | ---: |
| `b-game` | Model B, and Model A | HDMI | HDMI | USB ×2, SPI | backward taken | 25.2 MHz | 5176 (**98.0%**) | 29 (97%) |
| `a-game` | Model A | VGA and HDMI at once | the jack | USB ×2 at full and low speed, SPI | backward taken | 25.2 MHz | 5112 (**96.8%**) | 28 (93%) |
| `a-embedded` | Model A | none | the jack | UART, USB ×2, SPI | the table, plus the `jmp ra` table | 30 MHz or more | not ready yet | - |
| `a-chooser` | Model A | VGA and HDMI at once | buzzer | UART, USB ×2, SPI | the table | 25.2 MHz | 5179 (**98.1%**) | 20 (67%) |
| `b-chooser` | Model B | HDMI | none | USB ×2 at full and low speed, SPI | the table | 25.2 MHz | 5189 (**98.3%**) | 21 (70%) |
| `b-updater` | Model B | HDMI | none | USB-C as a full-speed device, SPI | backward taken | 25.2 MHz | 4868 (**92.2%**) | 20 (67%) |

The UP5K has 5280 logic cells and 30 block RAMs. Every build with a display uses all
four of its SPRAMs: two are the processor's 64 KB and two the frame buffers.

- **`b-game`** is for games.
  - **Hardware:** HDMI with its sound (sound off is plain DVI), two USB
    connectors for keyboards, mice and pads, and the SPI port for data in the
    flash beyond the 64 KB program.
  - **No UART:** Model B has no FT2232H.
  - **No dynamic branch predictor.
- **`a-game`** is `b-game` for Model A.
  - **What differs:** the sound leaves by the jack and the speaker, not over
    HDMI, which is plain DVI, and the screen is on VGA as well.
  - **The same programs:** they take the same cycles as on `b-game` and play
    at the same pitch and speed.
  - **Full-speed USB:** [`rtl/usbfs.sv`](../rtl/usbfs.sv), as in `b-chooser`, for controllers.
    `b-game` has no room for it, so a game meant for both boards can count on
    low-speed devices only.
- **`a-embedded`** has no display.
  - **Clock:** the PLL is free for 30 MHz (12 × 80 / 32), the processor's own
    speed, or more.  Since there is no VGA clock we are not limited to 25.2MHz.
  - **What it adds:** the cells, block RAMs and SPRAMs the frame buffers would
    take go to the UART, USB, SPI and sound through Model A's amplifier. They
    also go to the `jmp ra` target table that was removed to make room for USB
    (51c29ac).
  - **Still needed:**
    - a top level without the display;
    - its PLL;
    - the table back as an option;
    - Model A's pins.
    - A good way to use the 2x 32k frame buffers for program memory.
- **`a-chooser`** is the power-on image, bitstream 0, and its program is
  [`chooser/`](../chooser/README.md). It is also the default bitstream for
  programs, for example Model A's terminal program can use it.
  - **What it does:** it shows the programs in the flash the screen.
    The user can pick a program with the USB keyboard and soft-boot into
    it.
  - **The UART:** its debugging line, and the host connection for the terminal.
  - **A buzzer**, for the terminal's BEL, on the jack and the speaker: a
    984 Hz square wave at a quarter of full scale. No full sound engine.
  - **Both screens:** `FRUCTUS_VGA` beside `FRUCTUS_HDMI` puts the same pixel
    byte on the DACs and into HDMI's ROM in the same cycle, at the PLL's
    25.2 MHz, 0.1% over VGA's 25.175. [`tests/hdmi-check.mjs`](../tests/hdmi-check.mjs) holds both
    outputs to the single-output builds, cycle for cycle.
- **`b-chooser`** is Model B's bitstream 0, with the same chooser program.
  - **Hardware:** HDMI without sound, both USB connectors and the SPI port.
- **`b-updater`** is Model B's bitstream 3, for writing the flash from a PC on
  the USB-C with `dfu-util`: [`ideas/updater.md`](../ideas/updater.md).
  - **Hardware:** the same [`rtl/usbfs.sv`](../rtl/usbfs.sv), as a device instead of a host, so
    the USB-A sockets do nothing. The chooser starts it when J11's pins 3-4
    are fitted.

`just bitstream --list` shows which builds are ready, and what the others still
need. To build one:

```sh
just bitstream b-game          # build/bitstreams/b-game.bin, and b-game.txt
tools/fcc -Os game.cpp -o build/game
just flash-image b-game build/game.bin build/flash.bin
iceprog build/flash.bin        # Model A, through its FT2232H
```

[`tools/bitstream.mjs`](../tools/bitstream.mjs) synthesises a build the same way [`tools/speed.mjs`](../tools/speed.mjs)
measures it (through [`tools/fpga.mjs`](../tools/fpga.mjs)). It then places it at seeds 1 to 8
and keeps the seed with the most margin. Each build has one or two clocks to
meet: the processor's, and for HDMI the 126 MHz serial clock. A seed's margin
is how far its tightest clock is over its target, as a percentage. nextpnr
places the same netlist at the same seed the same way, so the same commit and
tools give the same bitstream. `b-game.txt` records the commit, the seed and
its margin, the clocks reached and the cells used.

[`tools/flash-image.mjs`](../tools/flash-image.mjs) lays out the chooser's flash layout:

| Address | Contents |
|---|---|
| 0 | icemulti's header, with the addresses of all four bitstreams, and bitstream 0 |
| 0x020000 | with `--slot 3`, the updater's bitstream, after an 8 KB descriptor with its name and version |
| 0x042000 | the program's 64 KB, which [`rtl/spiboot.sv`](../rtl/spiboot.sv) loads at power-up and whenever the soft boot button is held: the chooser |
| 0x060000 | with `--updater`, the updater |
| 0x080000 | with `--slot 1` and `--slot 2`, bitstreams for programs that need them, the second at 0x0a0000 |
| 0x0c0000 | with `--entry`, the other programs, up to 26 |

Everything needed to reach the updater, and so to write the flash of a Model B
without a clip, is in the first 512 KB: the updater writes there only with a
jumper fitted, and the flash's own protect bits can guard exactly that much.

Every program has a 128 KB section to itself, with all that belongs to it: its 8 KB descriptor for the chooser, from
[`tools/chooser-entry.mjs`](../tools/chooser-entry.mjs), its 64 KB memory image, and 56 KB of storage for
whatever it likes. The section's first 8 bytes are a magic number, by
which the chooser finds what is there. A section can also be a package of
data, up to 120 KB after the same descriptor, for a program that needs more:
[`chooser/README.md`](../chooser/README.md).

With no entries the image is 328 KB. `--full` pads it to the flash's 4 MB,
for programmers that want the whole chip, as flashrom does through Model B's
SOIC clip. A build of `none` leaves out the bitstream, for
`tools/fcc-run.mjs --flash`.

**CoreMark for each build**, at its clock and with its branch predictor. A
build's cycles per iteration depend on the predictor, not on the clock:

| Build | Clock | Predictor | `-O2` | CoreMark/MHz | `-Os` | CoreMark/MHz |
|---|---|---|---:|---:|---:|---:|
| `b-game`, `a-game` | 25.2 MHz | backward taken | **35.96** | 1.427 | 30.83 | 1.223 |
| `a-embedded` | 30 MHz or more | the table | **44.69** | 1.490 | 37.94 | 1.265 |
| `a-chooser` | 25.2 MHz | the table | **37.54** | 1.490 | 31.87 | 1.265 |

- **`b-game`'s guess costs about 4%:** 700,697 cycles per iteration at
  `-O2`, against 671,301 with the table (`tests/coremark/run.sh
  --static-bp`).
- **`a-embedded`'s figures are at its 30 MHz floor,** and grow with any
  faster clock its seed allows. The `jmp ra` table it is to have is not in
  the simulator yet, so they don't count it. When it was last in, it was
  worth 0.8% of FructusMark.
- **All runs pass EEMBC's validation.** These are from 2026-12-19, commit
  231eb0e.

**The release's bitstreams are built locally, then uploaded.** `just
bitstreams` builds every ready build, using the yosys that the figures in this
README were measured with. `just release v0.3.1` does that if they are not the
current commit's, and puts them in `build/release/v0.3.1/` with everything else
to attach to the release beside the toolchain's `.deb`: the packages, and
`model-a-flash.bin`, a whole flash for a new Model A. To make a release:

1. Write what is new in [`release/v0.3.1.md`](../release/v0.3.1.md), and commit.
2. `sh tools/make-deb.sh`, which builds the `.deb` and tries it: CI does the
   same only once there is a tag.
3. `just release v0.3.1`.
4. Tag and push. CI builds and tests the `.deb`s and publishes the release,
   with that text and [`release/files.md`](../release/files.md), which says how to use the files.
5. Attach the files, with `gh release upload` or in a browser.

## Performance

[CoreMark](../tests/coremark/) v1.01, EEMBC's sources unmodified (`coremark.md5`
checks them), built with this repository's GCC and run on the simulator.
The cycles are the I/O page's counter, which [`tests/cpu-check.mjs`](../tests/cpu-check.mjs) holds to
[`rtl/cpu.sv`](../rtl/cpu.sv)'s at every load, so they are the hardware's cycles rather than
an estimate. Every build passes EEMBC's validation: ten seconds of run
time, and the known CRCs for both the performance and validation seeds.

| Build | Bytes | Cycles/iteration | CoreMark/MHz | CoreMark at 30 MHz | at 25.2 MHz | µ core at 25.2 MHz |
|---|---:|---:|---:|---:|---:|---:|
| `-Os` | 8499 | 790,648 | 1.265 | 37.94 | 31.87 | 17.02 |
| `-Os -mno-mul` | 8750 | 1,692,832 | 0.591 | 17.72 | 14.89 | 8.94 |
| `-O2` | 12004 | 671,305 | 1.490 | 44.69 | 37.54 | 19.36 |
| `-O2 -mno-mul` | 12133 | 1,591,495 | 0.628 | 18.85 | 15.83 | 9.54 |

The performance core's numbers are _with_ the table predictor. The [µ core](#a-smaller-slower-core)
has no predictor: it takes 1,480,615 cycles an iteration
at `-Os` and 1,301,676 at `-O2` (`just coremark --micro`). 30 MHz is the processor without a
display; with one it runs at the 25.2 MHz pixel clock. [Builds](#builds) has
each ready-made build's figure, at its clock and with its predictor. Bytes are the whole image — `.text`,
`.rodata` and `.data`, printf and the libgcc helpers included. gcc uses
the 16×16 multiply in the DSPs; with `-mno-mul`, for a part without one, a
multiply is a shift-and-add call. GCC 16.2.1, `MEM_METHOD` `MEM_STACK`. `just coremark` regenerates the
table, in about seven minutes, and `just profile` shows where the cycles go —
[`tools/profile.mjs`](../tools/profile.mjs) has CoreMark at `-Os` against `-O2` as its example.
CoreMark® is a trademark of EEMBC.

[FructusMark](../tests/fructusmark/README.md) puts CoreMark, SOM++'s DeltaBlue
and Richards, and stand-ins for SPECint92's espresso, eqntott, compress and
jpeg into one score. It is the geometric mean of the speedups over `-Os`
at the baseline commit, which scores 100:

| | performance core | with `-mno-mul` | µ core | with `-mno-mul` |
|-|------:|--------:|---------:|---------:|
| `-Os` | **136.4** | 99.9 | 71.3 | 54.7 |
| `-O2` | 145.3 | 117.9 | 74.7 | 62.4 |

`just fructusmark` scores `-Os` in about a minute and a half, and
`-O2`, `--no-mul` and `--micro` select the other builds. The score is in cycles, so
it compares the cores at equal clocks.

### A smaller, slower core

[`rtl/micro/cpu.sv`](../rtl/micro/cpu.sv) is a microcoded processor (the µ core) that runs the same programs as
[`rtl/cpu.sv`](../rtl/cpu.sv) in a fifth of the cells, at about half the speed. `micro: true` in a
build's options ([`tools/fpga.mjs`](../tools/fpga.mjs)) puts it in a system, and `--micro` selects
it in [`tools/speed.mjs`](../tools/speed.mjs), [`tools/fcc-run.mjs`](../tools/fcc-run.mjs) and `just fructusmark`. No
ready-made build uses it yet. Measured on 2026-12-28, sixteen seeds each:

| | Pipelined | Microcoded |
|---|---:|---:|
| Bootable (`--boot`): logic cells, of 5,280 | 2,984 | 614 |
| Bootable: block RAMs, of 30 | 8 | 8 |
| Bootable: DSPs, of 8 | 2 | 2 |
| Bootable: clock, median (best) | 29.79 (30.6) MHz | 27.88 (28.9) MHz |
| With VGA as well (`--system`): logic cells | 4,538 | 2,025 |
| With VGA as well: clock, median (best) | 28.76 (30.1) MHz | 27.47 (28.9) MHz |
| FructusMark `-Os`, at equal clocks | 136.4 | 71.3 |

- **Bootable is the least that runs on a board:** the processor, its full
  64 KB, and the loader that fills them from the flash at power-up
  ([`rtl/spiboot.sv`](../rtl/spiboot.sv)), with no peripherals. `node tools/speed.mjs --boot`
  measures it, and `--boot --micro` the µ core's.
- **It has the same multiply**, [`rtl/mul.sv`](../rtl/mul.sv) and its two DSPs, which costs it
  19 cells. A multiply takes three cycles, or four with a 10-bit constant.
- **It accesses memory a byte at a time**, so a word load or store is two
  accesses. A device's register still reads as one word.
- **It fits every display build.** It takes as many block RAMs and DSPs as the
  pipelined core. With it `a-game` places in 2,832 cells and 29 block
  RAMs, `b-game` in 2,904 and all 30, and HDMI with the UART, USB, SPI and sound
  together in 3,064 and 30. All pass 25.2 MHz at each of eight seeds, but not
  always HDMI's 126 MHz serial clock: seven, six and four of the eight
  meet both.
- **Half of its microcode's bits are not in the ROM** but made from the others
  by 24 LUTs, which saves three block RAMs. [`tools/micro-columns.cc`](../tools/micro-columns.cc) found
  which; run it again if [`tools/gen-micro.js`](../tools/gen-micro.js) says its recipe no longer fits.
