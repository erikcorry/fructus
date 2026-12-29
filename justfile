# Fructus: spec -> generated sources -> toolchain.
#
# isa/fructus.toml is the source of truth.  Everything under rtl/, the customasm
# ruledefs, and four files in vendor/binutils-gdb are generated from it, so the
# generate-* recipes come before the ones that build.

prefix := env('HOME') / 'fructus-tools'
target := 'fructus-elf'
build  := justfile_directory() / 'build/binutils'

# List the recipes.
default:
    @just --list --unsorted

# ------------------------------------------------------------------- system --

# Install the apt packages the toolchain and the tests need.
install-deps:
    @sudo apt-get install -y build-essential bison flex m4 texinfo \
        libgmp-dev libmpfr-dev libmpc-dev iverilog yosys nextpnr-ice40
    @echo
    @echo "bison, flex and m4 generate ld's and binutils' parsers, which are not"
    @echo "shipped pre-generated; texinfo supplies makeinfo for the manuals;"
    @echo "GMP, MPFR and MPC are what GCC does its constant arithmetic with;"
    @echo "iverilog, yosys and nextpnr-ice40 are for the rtl/ checks."
    @echo
    @echo "Not from apt: node (nvm here), and customasm (cargo install customasm)."

# Install what the board scripts in board/ need (see board/README.md).
install-board-deps:
    @sudo apt-get install -y kicad openjdk-25-jre-headless
    @echo
    @echo "kicad gives kicad-cli and Python's pcbnew module; the board files are"
    @echo "KiCad 9's, which is trixie's.  Java runs Freerouting, for route-pcb.py."
    @echo
    @echo "Not from apt: Freerouting 2.6.0, as ~/bin/freerouting-2.6.0.jar:"
    @echo "  curl -L -o ~/bin/freerouting-2.6.0.jar \\"
    @echo "    https://github.com/freerouting/freerouting/releases/download/v2.6.0/freerouting-2.6.0.jar"

# ---------------------------------------------------------------- toolchain --

# Regenerate the binutils sources that come from isa/fructus.toml.
generate-tool-sources:
    @npm run --silent binutils

# Configure and build gas, objdump and readelf for fructus-elf.
build-tools: generate-tool-sources
    @sh tools/build-binutils.sh

# Install the toolchain into $HOME/fructus-tools, or prefix=... .
install-tools: build-tools
    @# gas has its own install rule, which renames as-new to {{target}}-as and
    @# also drops a copy in {{prefix}}/{{target}}/bin, where a cross gcc looks
    @# for its assembler before consulting PATH.
    @make -C {{build}}/gas install prefix={{prefix}} >/dev/null
    @# objdump and readelf are copied rather than installed: binutils/Makefile
    @# has `install: $(BUILT_SOURCES)', whose built sources are the bison and
    @# flex outputs for ar, windres and dlltool.  These two link statically
    @# against the in-tree libbfd and libopcodes, so a copy is complete.
    @mkdir -p {{prefix}}/bin
    @install -m 755 {{build}}/binutils/objdump {{prefix}}/bin/{{target}}-objdump
    @install -m 755 {{build}}/binutils/readelf {{prefix}}/bin/{{target}}-readelf
    @echo "installed into {{prefix}}/bin:"
    @ls {{prefix}}/bin
    @echo
    @echo 'export PATH={{prefix}}/bin:$PATH'

# Link sources into a flat 16K ROM image the emulator can load.
rom *sources='rom/hello.s': build-tools
    #!/usr/bin/env bash
    set -e
    mkdir -p build/rom
    objs=""
    for src in {{sources}}; do
        obj="build/rom/$(basename "$src" .s).o"
        {{build}}/gas/as-new -o "$obj" "$src"
        objs="$objs $obj"
    done
    {{build}}/ld/ld-new -T ld/fructus-rom16k.ld -o build/rom/image.elf $objs
    # 0xff is what an unprogrammed EPROM reads as, and pad-to fixes the size at
    # 16K whatever the program leaves unused.
    {{build}}/binutils/objcopy -O binary --gap-fill 0xff --pad-to 0x10000 \
        build/rom/image.elf build/fructus.rom
    text=$({{build}}/binutils/readelf -S build/rom/image.elf \
           | sed -n 's/.*\.text  *PROGBITS  *[0-9a-f]*  *[0-9a-f]*  *\([0-9a-f]*\).*/\1/p')
    # The reset slot holds `jmp target' and not a pointer: one opcode byte and
    # a little-endian address after it.  Reading it as a 16-bit word - which is
    # what this did under the 6502 layout - reports the opcode as half of an
    # address and looks plausible while being wrong.
    op=$(od -A n -t x1 -j 16380 -N 1 build/fructus.rom | tr -d ' ')
    lo=$(od -A n -t x1 -j 16381 -N 1 build/fructus.rom | tr -d ' ')
    hi=$(od -A n -t x1 -j 16382 -N 1 build/fructus.rom | tr -d ' ')
    echo "build/fructus.rom: 16384 bytes, $((16#$text)) in .text"
    echo "reset slot at 0xfffc: opcode 0x$op, jmp 0x$hi$lo"

# Remove the toolchain build tree.  The installed copy is left alone.
clean-tools:
    rm -rf {{build}}

# Print what the built assembler makes of a source file.
disassemble file:
    @{{build}}/gas/as-new -o build/_j.o {{file}}
    @{{build}}/binutils/objdump -d build/_j.o

# Compile a C or C++ file at -Os and print what the compiler made of it.
disassemble-c file:
    @tools/fcc -Os -c -o build/_k.o {{file}}
    @{{build}}/binutils/objdump -d build/_k.o

# ----------------------------------------------------------------- compiler --

# Regenerate the GCC port's immediate tables from isa/fructus.toml.
generate-gcc-sources:
    @npm run --silent gcc

# Configure and build the C compiler and libgcc.  Needs build-tools first.
build-gcc: generate-gcc-sources
    @sh tools/build-gcc.sh

# Install the compiler as fructus-elf-gcc and fructus-elf-g++ in
# $HOME/fructus-tools/bin, or prefix=... .  They are links to tools/fcc, not
# copies of GCC: the installed compiler is the build tree's, with crt/include,
# the libc and the simulator's link that the tests use, so it cannot drift from
# them.  It needs this checkout, as tools/fcc does.
install-gcc: build-gcc
    @mkdir -p {{prefix}}/bin
    @ln -sf {{justfile_directory()}}/tools/fcc {{prefix}}/bin/{{target}}-gcc
    @ln -sf {{justfile_directory()}}/tools/fcc {{prefix}}/bin/{{target}}-g++
    @echo "linked into {{prefix}}/bin: {{target}}-gcc {{target}}-g++ -> tools/fcc"
    @echo
    @echo 'export PATH={{prefix}}/bin:$PATH'

# Compile a C file for the simulator and run it; the exit status is main's.
run-c file *flags='-O2':
    @tools/fcc {{flags}} {{file}} -o build/_c
    @node tools/fcc-run.mjs build/_c.bin --stats

# GCC's C execute torture tests on the simulator, e.g. `just torture -O2 pr'.
torture *args='-O2':
    @node tools/torture.mjs {{args}}

# CoreMark on the simulator, at -Os and -O2, each with and without -mno-mul: the
# figures in the README.  Each build runs ten seconds of a 30 MHz clock, as
# EEMBC's rules ask - about seven minutes in all.  `just coremark 3' runs
# three iterations instead, the same CoreMark/MHz in seconds, which EEMBC's
# report fails for the time alone.
coremark *args:
    @sh tests/coremark/run.sh {{args}}

# The SPEC stand-ins on the simulator - espresso, eqntott, compress and jpeg,
# each checked against the host's output - in about a minute.  `just spec92
# -mno-mul jpeg' runs one without the multiplier; tests/spec92/README.md says what
# they are.
spec92 *args:
    @bash tests/spec92/run.sh {{args}}

# FructusMark: CoreMark, SOM++'s DeltaBlue and Richards, and the SPEC
# stand-ins, as one score against -Os's 100 at the baseline, eight at once - `just
# fructusmark -O2', `--no-mul' or `-j 4' for the others, about a minute and
# a half each.  tests/fructusmark/README.md has the rules.
fructusmark *args:
    @bash tests/fructusmark/run.sh {{args}}

# Where a program's cycles go, by function, kind of cost, mnemonic and - with
# -g - source line; or two builds compared.  tools/profile.mjs's header has the
# options, and CoreMark at -Os against -O2 as an example.
profile *args:
    @node tools/profile.mjs {{args}}

# Five small C kernels in tests/bench: cycles, odd-address costs and bytes,
# for weighing a compiler change, e.g. `just bench tools/fcc -Os'.
bench *args:
    @node tests/bench/bench.mjs {{args}}

# ------------------------------------------------------------------ the spec --

# Check isa/fructus.toml against its own invariants.
check:
    @npm run --silent check

# Regenerate the customasm ruledefs.
generate-ruledefs:
    @npm run --silent gen

# Regenerate rtl/ from the spec.
generate-rtl:
    @npm run --silent rtl

# Everything the spec generates.
generate: generate-ruledefs generate-rtl generate-tool-sources generate-gcc-sources

# Run the whole suite.  Skips the toolchain checks if it is not built.
test:
    @sh tests/run.sh

# Run the suite against the toolchain too.
test-all: build-tools test

# The opcode map, as HTML.
map:
    @npm run --silent map

# ----------------------------------------------------------------- hardware --
#
# nextpnr's placer is randomised, and a single placement of this design wanders
# by two or three MHz - enough to reverse the verdict on a change worth one.  So
# the unit the figures in rtl/cpu.sv's header are quoted in is a MEDIAN OF
# SIXTEEN - the older ones of eight - and a comparison against them has to be
# measured the same way.  The recipes print the spread alongside it, which is
# there to be read: a median that moves by less than the spread has not been
# shown to do anything.
#
# Needs yosys and nextpnr-ice40, and skips with a message without them.

# Place rtl/ on an iCE40 UP5K behind a real SPRAM and report the median MHz.
speed seeds='16':
    @node tools/speed.mjs {{seeds}}

# The same for the whole system - tools/fpga-system.sv, the processor with its
# 64 KB, the display and blit mode - whose floor is the 25.175 MHz pixel clock.
speed-system seeds='16':
    @node tools/speed.mjs {{seeds}} --system

# The same with the display on HDMI, rtl/video/tmds.sv, and the serial clock too.
speed-hdmi seeds='16':
    @node tools/speed.mjs {{seeds}} --system --hdmi

# A ready-made build - tools/builds.mjs, README.md's "Builds" - as a bitstream
# in build/bitstreams/NAME.bin, at the seed of eight with the most margin on its clocks.
# `just bitstream --list' says which builds are ready and what the rest lack.
bitstream *args:
    @node tools/bitstream.mjs {{args}}

# Every ready build's bitstream, for a release.
bitstreams:
    @node tools/bitstream.mjs --all

# A release's files but for the .debs, in build/release/: `just release v0.3.1',
# with what is new written in release/v0.3.1.md and all committed.
# tools/release.mjs says how the two halves of a release go.
release *args:
    @node tools/release.mjs {{args}}

# A build's bitstream and a program from tools/fcc, as a flash image for
# iceprog: `just flash-image b-game build/game.bin build/flash.bin'.
flash-image build prog out *args:
    @node tools/flash-image.mjs {{build}} {{prog}} -o {{out}} {{args}}

# The chooser, chooser/chooser.cc, and a flash image with the demo entries in
# chooser/entries/ and their programs: build/chooser-flash.bin, for the
# simulator, or with `just chooser a-chooser' the bitstream too, for iceprog,
# and other bitstreams after it: `just chooser b-chooser --slot 1 b-game'.
chooser build="none" *slots:
    tools/fcc -Os -T ld/fructus-writethru.ld chooser/chooser.cc terminal/font5.cc -o build/chooser
    tools/fcc -Os -T ld/fructus-writethru.ld -Iterminal terminal/main.cc terminal/terminal.cc \
      terminal/keys.cc terminal/mouse.cc terminal/label.cc terminal/decompose.cc terminal/font.cc \
      terminal/row.cc terminal/bidi.cc -o build/terminal
    tools/fcc -Os -T ld/fructus-writethru.ld -Iteletext teletext/main.cc teletext/rx.cc \
      teletext/screen.cc teletext/font.cc -o build/teletext
    make -s -C examples display hello
    node tools/flash-image.mjs {{build}} build/chooser.bin -o build/chooser-flash.bin \
      --entry chooser/entries/terminal.json --entry chooser/entries/teletext.json \
      --entry chooser/entries/display.json --entry chooser/entries/embedded.json {{slots}}

# The programs as packages for Model B's updater, in build/packages/, for
# `dfu-util -a SECTION -D': the entries', the chooser, the updater, and
# empty.pkg, which wipes a section.
packages: chooser
    tools/fcc -Os -T ld/fructus-writethru.ld updater/updater.c updater/screen.cc terminal/font.cc -o build/updater
    mkdir -p build/packages
    for e in terminal teletext display embedded updater; do \
      node tools/package.mjs chooser/entries/$e.json -o build/packages/$e.pkg || exit 1; done
    node tools/package.mjs --chooser build/chooser.bin -o build/packages/chooser.pkg
    node tools/package.mjs --empty -o build/packages/empty.pkg

# A build's bitstream as such a package: `just bitstream-package b-game'.
bitstream-package build:
    mkdir -p build/packages
    node tools/package.mjs --bitstream {{build}} -o build/packages/{{build}}.pkg

# The chooser on the simulator, in a window: left, right and Enter, from a
# USB keyboard the window types for, as on the board; and a shell on the
# UART, for the terminal entry.
chooser-show: chooser
    node tools/fcc-run.mjs build/chooser.bin --flash build/chooser-flash.bin --tty --scale 2
