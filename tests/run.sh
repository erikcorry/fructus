#!/bin/sh
# Regenerate the customasm ruledefs and assemble everything against them.
#
# Needs the customasm binary:  cargo install customasm
# or a release build from https://github.com/hlorenzi/customasm/releases
# Point $CUSTOMASM at it if it is not on the PATH.
set -e
cd "$(dirname "$0")/.."

CA=${CUSTOMASM:-customasm}
command -v "$CA" >/dev/null 2>&1 || { echo "customasm not found; set \$CUSTOMASM"; exit 1; }

mkdir -p build
node tools/gen-customasm.js        > build/fructus.asm
node tools/gen-customasm.js --noat > build/fructus-noat.asm

fail=0

# --- the spec's own invariants ----------------------------------------------
# `npm run check` and `npm test` used to be separate commands, so a spec that
# failed its own invariants could still pass the whole suite - which happened:
# an illustrative line in a comment was read as an opcode-map claim, check.js
# said so, and the suite stayed green because nothing here ran it.
#
# It runs FIRST because everything below is generated from the file it
# validates: the ruledefs, the RTL, the opcode map.  Checking the generated
# artifacts while the source is invalid tests the wrong thing.
if out=$(node tools/check.js 2>&1); then
    printf 'ok    isa/fructus.toml: %s\n' "$(printf '%s' "$out" | grep -E '^[0-9]+ forms')"
else
    printf 'FAIL  isa/fructus.toml does not satisfy its own invariants\n'
    printf '%s\n' "$out" | grep -A 20 '^FAIL'
    fail=1
fi

# --- everything must assemble in r5 mode ------------------------------------
for src in libc/*.s libgcc/*.s isa/abi.s tests/stress.s tests/longimm.s tests/data.s tests/branch-cost.s; do
    cat build/fructus.asm "$src" > build/_t.asm
    if "$CA" -q -o /dev/null build/_t.asm 2>build/_err; then
        printf 'ok    %s\n' "$src"
    else
        printf 'FAIL  %s\n' "$src"; sed 's/\x1b\[[0-9;]*m//g' build/_err | head -20; fail=1
    fi
done

# --- bytes -> text -> bytes, against the decoder ------------------------------
# The decoder is a second reading of the same `encoding` strings, sharing no
# code with the generator below the point where both parse the TOML.  If they
# disagree about a field, the re-assembled bytes differ.
# tests/data.s is excluded because it contains DATA: this test decodes
# linearly from byte 0 and requires the whole file to tile as instructions,
# which data need not.
if node tests/roundtrip.mjs libc/*.s libgcc/*.s isa/abi.s tests/stress.s tests/longimm.s tests/branch-cost.s; then :; else fail=1; fi

# --- and binutils' disassembler against ours, operand by operand -------------
# A THIRD reading of the encoding: hand-written C over the generated tables,
# against the JavaScript that walks the TOML.  It compares the printed operands
# and not just the mnemonic and length, which is the distinction that matters -
# the earlier structure-only check passed for weeks while every eight-bit
# displacement was read from the wrong byte.  Skips itself when the toolchain
# is not built; see tools/build-binutils.sh.
if node tests/dis-check.mjs libc/*.s libgcc/*.s isa/abi.s tests/stress.s tests/longimm.s tests/branch-cost.s; then :; else fail=1; fi

# --- and gas against customasm, byte for byte --------------------------------
# The two assemblers choose encodings by different mechanisms - customasm ranks
# rules by size and iterates, gas walks a shortest-first table - so identical
# output is evidence that both readings of the spec agree.
# Files needing the assembler scratch are skipped; gas has no long-immediate
# expansion.
if node tests/gas-check.mjs libc/*.s libgcc/*.s isa/abi.s tests/stress.s tests/longimm.s tests/branch-cost.s; then :; else fail=1; fi

# --- assembled code, actually executed ---------------------------------------
if node tests/sim-check.mjs; then :; else fail=1; fi

# --- libc, against a reference rather than a second copy of the algorithm ----
if node tests/libc-check.mjs; then :; else fail=1; fi

# --- libc/strcmp.s at every alignment, against C's definition ----------------
if node tests/string-check.mjs; then :; else fail=1; fi

# --- nothing may need the assembler scratch ----------------------------------
# THE RULE IS: DO NOT KEEP ANYTHING IN r5 THAT HAS TO SURVIVE.  r5 is a normal
# caller-saved register and also the one the assembler borrows when an
# immediate does not fit its instruction, so an expansion anywhere between a
# write and its last read destroys the value with no diagnostic at all.
#
# Reasoning about that instruction by instruction does not scale - whether a
# given `lsr r5, lr, #14` expands depends on which forms exist for that
# mnemonic, which is not something a reader should have to know.  So the rule
# is enforced instead of remembered: the --noat ruledef omits every rule that
# borrows the scratch, and a file that assembles against it cannot contain an
# expansion, so r5 in that file is an ordinary register.
#
# isa/abi.s is the one exception and is checked separately below, because it
# demonstrates the clobber on purpose.
for src in libc/*.s libgcc/*.s; do
    cat build/fructus-noat.asm "$src" > build/_t.asm
    if "$CA" -q -o /dev/null build/_t.asm 2>build/_err; then
        printf 'ok    %s needs no assembler scratch\n' "$src"
    else
        printf 'FAIL  %s needs the assembler scratch, so r5 is not safe to keep anything in\n' "$src"
        sed 's/\x1b\[[0-9;]*m//g' build/_err | head -10; fail=1
    fi
done

# --- libgcc, against plain arithmetic ----------------------------------------
if node tests/libgcc-check.mjs; then :; else fail=1; fi

# --- the RTL, against the spec's own value tables ----------------------------
# Every generated file under rtl/ is regenerated here before it is checked: a
# committed copy that has drifted from the spec fails rather than being tested
# in place.  The vectors come from the TOML too, by a path that shares no code
# with the generators.  rtl/cpu.sv and rtl/alu.sv are written by hand, and
# take the few facts about the instruction set they need from rtl/isa.svh.
mkdir -p rtl
for f in immgen.sv lhs.sv dest.sv cond.sv compare.sv classify.sv ucode.sv isa.svh; do
    node "tools/gen-${f%.*}.js" > "build/_$f"
    if cmp -s "build/_$f" "rtl/$f"; then
        printf 'ok    rtl/%s is up to date with isa/fructus.toml\n' "$f"
    else
        printf 'FAIL  rtl/%s is stale - run `npm run rtl`\n' "$f"; fail=1
    fi
    rm -f "build/_$f"
done
node tools/gen-micro.js > build/_rom.sv
if cmp -s build/_rom.sv rtl/micro/rom.sv; then
    printf 'ok    rtl/micro/rom.sv is up to date with isa/fructus.toml\n'
else
    printf 'FAIL  rtl/micro/rom.sv is stale - run `npm run rtl`\n'; fail=1
fi
rm -f build/_rom.sv
if node tests/rtl-check.mjs; then :; else fail=1; fi
# The decodes on the slowest paths, held to a LUT depth the opcode map gives
# them, and to the spec.
if node tests/depth-check.mjs; then :; else fail=1; fi
if node tests/cpu-check.mjs; then :; else fail=1; fi
if node tests/cpu-check.mjs --static-bp; then :; else fail=1; fi
# The microcoded core, alone and in the system; the rest of the system's tests
# are in dontcare-check --micro below.
if node tests/cpu-check.mjs --micro; then :; else fail=1; fi
for t in line-irq buzzer usb spi reboot; do
    if FRUCTUS_CORE=micro node "tests/$t-check.mjs"; then :; else fail=1; fi
done
if node tests/blit-check.mjs; then :; else fail=1; fi
if node tests/uart-check.mjs; then :; else fail=1; fi
# The display's line interrupt, in the RTL and in tools/gpu.js alike.
if node tests/line-irq-check.mjs; then :; else fail=1; fi
if node tests/buzzer-check.mjs; then :; else fail=1; fi
if node tests/game-check.mjs; then :; else fail=1; fi
if node tests/usb-check.mjs; then :; else fail=1; fi
if node tests/usbfs-check.mjs; then :; else fail=1; fi
if node tests/usbdev-check.mjs; then :; else fail=1; fi
if node tests/usbdev-sim-check.mjs; then :; else fail=1; fi
if node tests/dfu-check.mjs; then :; else fail=1; fi
if node tests/updater-screen-check.mjs; then :; else fail=1; fi
if node tests/package-check.mjs; then :; else fail=1; fi
if node tests/updater-check.mjs; then :; else fail=1; fi
if node tests/spi-check.mjs; then :; else fail=1; fi
if node tests/flash-check.mjs; then :; else fail=1; fi
if node tests/boot-check.mjs; then :; else fail=1; fi
if node tests/boot-check.mjs --jumpers; then :; else fail=1; fi
if node tests/reboot-check.mjs; then :; else fail=1; fi
if node tests/flash-image-check.mjs; then :; else fail=1; fi
# The chooser: its entries, QR codes, flash layout, and the program on the simulator.
if node tests/chooser-check.mjs; then :; else fail=1; fi
# The same three with rtl/'s don't-cares filled - zeros, ones, random bits - as
# synthesis may fill them: an x that something reads after all passes as x.
if node tests/dontcare-check.mjs; then :; else fail=1; fi
if node tests/dontcare-check.mjs --micro; then :; else fail=1; fi
if node tests/background-check.mjs; then :; else fail=1; fi
if node tests/foreground-check.mjs; then :; else fail=1; fi
if node tests/video-check.mjs; then :; else fail=1; fi
if node tests/hdmi-check.mjs; then :; else fail=1; fi
if node tests/hdmi-audio-check.mjs; then :; else fail=1; fi
# tools/gpu.js, the simulator's display around tools/display.js; skips
# without the compiler.
if node tests/display-check.mjs; then :; else fail=1; fi
# How tools/fcc-run.mjs ends a program that never does; skips likewise.
if node tests/fcc-run-check.mjs; then :; else fail=1; fi
# crt/events.c, the event queue, with the UART's and the line interrupts;
# skips without the compiler.
if node tests/events-check.mjs; then :; else fail=1; fi
# GCC's atomic operations, with an interrupt at every instruction; skips
# without the compiler.
if node tests/atomic-check.mjs; then :; else fail=1; fi
# teletext/rx.h's protocol, through the event queue; skips without the compiler.
if node teletext/rx-check.mjs; then :; else fail=1; fi
# terminal/terminal.cc, bytes to cells, on the host and on Fructus.
if node terminal/check.mjs; then :; else fail=1; fi

# --- the binutils opcode table, if the submodule is checked out --------------
# opcodes/ is what gas and the disassembler SHARE, so a stale table would make
# the assembler and the ISA disagree silently.  Skipped rather than failed when
# the submodule is absent, which is the normal state for a plain clone.
if [ -d vendor/binutils-gdb/opcodes ]; then
    for f in "include/opcode/fructus.h:--header" "opcodes/fructus-opc.c:--table"; do
        path=${f%%:*}; flag=${f##*:}
        node tools/gen-opcodes.js "$flag" > build/_opc.tmp
        if cmp -s build/_opc.tmp "vendor/binutils-gdb/$path"; then
            printf 'ok    binutils %s is up to date with isa/fructus.toml\n' "$path"
        else
            printf 'FAIL  binutils %s is stale - run `npm run binutils`\n' "$path"; fail=1
        fi
        rm -f build/_opc.tmp
    done
else
    printf 'skip  vendor/binutils-gdb not checked out, opcode table not checked\n'
fi

# --- the GCC port's copies of things this repository owns --------------------
# Both are generated, like the opcode table.  fructus-isa.h is the list of
# constants the compiler may print, and a stale one lets the compiler emit an
# immediate gas refuses.  lib1funcs.S is libgcc/lib1funcs.s with the ELF
# paperwork the GCC tree needs added to it - a .globl and a section per
# routine, so that --gc-sections can drop what a program does not call.
if [ -d vendor/gcc/gcc/config/fructus ]; then
    node tools/gen-gcc.js > build/_isa.h
    if cmp -s build/_isa.h vendor/gcc/gcc/config/fructus/fructus-isa.h; then
        printf 'ok    gcc config/fructus/fructus-isa.h is up to date with isa/fructus.toml\n'
    else
        printf 'FAIL  gcc config/fructus/fructus-isa.h is stale - run `npm run gcc`\n'; fail=1
    fi
    rm -f build/_isa.h
    node tools/gen-lib1funcs.js > build/_lib1.S
    if cmp -s build/_lib1.S vendor/gcc/libgcc/config/fructus/lib1funcs.S; then
        printf 'ok    gcc libgcc/config/fructus/lib1funcs.S is up to date with libgcc/lib1funcs.s\n'
    else
        printf 'FAIL  gcc libgcc/config/fructus/lib1funcs.S is stale - run `npm run gcc`\n'; fail=1
    fi
    rm -f build/_lib1.S
else
    printf 'skip  vendor/gcc has no fructus port checked out, its copies not checked\n'
fi

# --- the compiler keeps the sliding convention ------------------------------
# Compiled code calling compiled code agrees with itself whatever the
# convention, so the torture suite cannot see a wrong one.  tests/abi-caller.s
# is written by hand: it puts sentinels in r2, r3 and r4, calls compiled
# functions of each arity, and checks exactly the registers isa/abi.s says the
# callee keeps.  Skipped when the compiler is not built; see tools/fcc.
if [ -x build/gcc/gcc/xgcc ] && [ -x build/cross-bin/fructus-elf-as ]; then
    for o in -O2 -O0; do
        if tools/fcc $o tests/abi-caller.s tests/abi-callee.c -o build/_abi 2>build/_err \
           && node tools/fcc-run.mjs build/_abi.bin; then
            printf 'ok    compiled callees keep the sliding convention at %s\n' "$o"
        else
            printf 'FAIL  compiled callees break the sliding convention at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_abi build/_abi.bin

    # --- and decomposes structs into their fields ---------------------------
    # A field of any size takes a whole register, so the limit is four
    # REGISTERS rather than eight bytes - and a struct whose fields do not all
    # fit goes on the stack as a unit.  tests/abi-struct.s puts the fields
    # where isa/abi.s says and checks what comes back.
    for o in -O2 -O0; do
        if tools/fcc $o tests/abi-struct.s tests/abi-struct.c -o build/_as 2>build/_err \
           && node tools/fcc-run.mjs build/_as.bin; then
            printf 'ok    structs are passed by their fields at %s\n' "$o"
        else
            printf 'FAIL  structs are not passed by their fields at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_as build/_as.bin

    # --- the multiplier, and -mno-mul without it ----------------------------
    # gcc uses mul by default.  A part without a DSP has none, so with
    # -mno-mul the compiler must not emit one; either way the products must
    # be right.  tests/mul.c checks
    # products of every width and divisions by constants against shift and
    # add, and each mode tests something different - mul and mulhu or mulhs
    # inline, the `_mul' helpers, reciprocals, or libgcc's shift-and-add.
    muls='^[[:space:]]mul(h[su])?[[:space:]]'
    if tools/fcc -O2 -S tests/mul.c -o build/_mul.s 2>build/_err && grep -q -E "$muls" build/_mul.s \
       && tools/fcc -O2 -mno-mul -S tests/mul.c -o build/_nomul.s 2>build/_err && ! grep -q -E "$muls" build/_nomul.s; then
        printf 'ok    the compiler emits mul, mulhu and mulhs, and none with -mno-mul\n'
    else
        printf 'FAIL  the compiler emits no mul by default, or one with -mno-mul\n'; fail=1
    fi
    rm -f build/_mul.s build/_nomul.s
    for o in -O2 -Os "-O2 -mno-mul" "-Os -mno-mul"; do
        if tools/fcc $o tests/mul.c -o build/_mul 2>build/_err \
           && node tools/fcc-run.mjs build/_mul.bin; then
            printf 'ok    products and constant divisions are right at %s\n' "$o"
        else
            printf 'FAIL  products or constant divisions at %s (%s wrong)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    # Linked with -mno-mul, nothing of the libraries' may reach the multiplier
    # either: not in a program, not anywhere in libsupc++, and in libgcc only
    # in the routines whose names say so.
    dis=build/cross-bin/fructus-elf-objdump
    lm=$(tools/fcc -O2 -mno-mul tests/mul.c -o build/_mul 2>build/_err && $dis -d build/_mul | awk '
           /^[0-9a-f]+ <.*>:$/ { n++ } /[ \t]mul(h[su])?[ \t]/ { bad++ } END { print (n > 5 ? bad + 0 : "none disassembled") }')
    ls=$($dis -d build/gcc/fructus-elf/libstdc++-v3/libsupc++/.libs/libsupc++.a | awk '
           /^[0-9a-f]+ <.*>:$/ { n++ } /[ \t]mul(h[su])?[ \t]/ { bad++ } END { print (n > 5 ? bad + 0 : "none disassembled") }')
    lg=$($dis -d build/gcc/fructus-elf/libgcc/libgcc.a | awk '
           /^[0-9a-f]+ <.*>:$/ { n++; f = $2 } /[ \t]mul(h[su])?[ \t]/ && f !~ /_mul[>.]|__recip_mul/ { print f }
           END { if (n <= 5) print "none disassembled" }' | sort -u | tr '\n' ' ')
    if [ "$lm" = 0 ] && [ "$ls" = 0 ] && [ -z "$lg" ]; then
        printf 'ok    nothing linked with -mno-mul uses the multiplier\n'
    else
        printf 'FAIL  the multiplier with -mno-mul: a program %s, libsupc++ %s, libgcc: %s\n' "$lm" "$ls" "$lg"; fail=1
    fi
    rm -f build/_mul build/_mul.bin

    # --- the zero page --------------------------------------------------------
    # tests/zp.c puts variables in both halves with the zp attribute and
    # tests/zp.s reads them through R_FRUCTUS_ZP10 by hand.  Every -mzp-base
    # mode must agree on the answers; auto must use the base somewhere and
    # never nowhere.  Then the two things that must fail: a zp_hi that runs
    # into the I/O page is a link error, and a symbol written into an imm10
    # field without zp() is refused rather than taken as an address.
    for o in -O2 -Os -O0 '-O2 -mzp-base=always' '-O2 -mzp-base=never'; do
        if tools/fcc $o tests/zp.c tests/zp.s -o build/_zp 2>build/_err \
           && node tools/fcc-run.mjs build/_zp.bin; then
            printf 'ok    zero page variables at %s\n' "$o"
        else
            printf 'FAIL  zero page variables at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    if tools/fcc -Os -S tests/zp.c -o - 2>/dev/null | grep -q '#zp(' \
       && ! tools/fcc -Os -mzp-base=never -S tests/zp.c -o - 2>/dev/null | grep -q 'zp('; then
        printf 'ok    -mzp-base=auto reaches the zero page through the base, =never does not\n'
    else
        printf 'FAIL  -mzp-base: auto never uses the base, or never does\n'; fail=1
    fi
    printf '\t.zphi\n\t.skip 0x201\n' > build/_zpbig.s
    # --no-gc-sections: nothing refers to the blob, and it would be dropped.
    if tools/fcc tests/zp.c tests/zp.s build/_zpbig.s -Wl,--no-gc-sections -o build/_zp 2>build/_err; then
        printf 'FAIL  a zp_hi of 0x201 bytes linked\n'; fail=1
    elif grep -q 'zp_hi overflows' build/_err; then
        printf 'ok    a zp_hi that reaches the I/O page is a link error\n'
    else
        printf 'FAIL  an oversized zp_hi failed, but not as an overflow\n'; head -5 build/_err; fail=1
    fi
    printf '\tld r0, [r1, #x]\nx:\t.2byte 0\n' > build/_zpbare.s
    if build/cross-bin/fructus-elf-as -o build/_zpbare.o build/_zpbare.s 2>/dev/null; then
        printf 'FAIL  gas took a bare symbol as an imm10 displacement\n'; fail=1
    else
        printf 'ok    gas takes a symbol in imm10 only through zp()\n'
    fi
    rm -f build/_zp build/_zp.bin build/_zpbig.s build/_zpbare.s build/_zpbare.o

    # --- tagged pointers ------------------------------------------------------
    # tests/tag1.s writes `.short tag1(sym)' against tests/tag1.c's objects, in
    # an aligned table and at odd addresses in a byte stream, and loads two with
    # `mov rd, #tag1(sym)'; R_FRUCTUS_16_TAG1 must place each address plus one.
    # Then the things that must fail: a tag on an odd address is a link error,
    # on an odd constant gas's, and a tagged jump or call target is refused.
    for o in -O2 -O0; do
        if tools/fcc $o tests/tag1.c tests/tag1.s -o build/_tag 2>build/_err \
           && node tools/fcc-run.mjs build/_tag.bin; then
            printf 'ok    tagged pointers at %s\n' "$o"
        else
            printf 'FAIL  tagged pointers at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    printf '\t.section .rodata\n\t.globl table, stream\ntable:\nstream:\n\t.short tag1(o1 + 1)\n' \
        > build/_tagodd.s
    if tools/fcc tests/tag1.c build/_tagodd.s -o build/_tag 2>build/_err; then
        printf 'FAIL  a tagged pointer to an odd address linked\n'; fail=1
    elif grep -q 'tagged pointer to an odd address' build/_err; then
        printf 'ok    a tagged pointer to an odd address is a link error\n'
    else
        printf 'FAIL  a tagged pointer to an odd address failed, but not for that\n'
        head -5 build/_err; fail=1
    fi
    for bad in '.short tag1(0x1001)' 'mov r0, #tag1(0x1001)' 'jmp tag1(x)' 'call tag1(x)'; do
        printf '\t%s\nx:\tret\n' "$bad" > build/_tagodd.s
        if build/cross-bin/fructus-elf-as -o build/_tagodd.o build/_tagodd.s 2>/dev/null; then
            printf 'FAIL  gas took `%s'"'"'\n' "$bad"; fail=1
        else
            printf 'ok    gas refuses `%s'"'"'\n' "$bad"
        fi
    done
    rm -f build/_tag build/_tag.bin build/_tagodd.s build/_tagodd.o

    # --- a program moves the boundary between the heap and itself -----------
    # tests/heap-end.s defines __heap_end, which ld/fructus-sim.ld's default
    # gives way to: the program goes at 0x6000 and malloc must get exactly the
    # 75 pages below it, which tests/malloc.c checks against __heap_pages.
    if tools/fcc -O2 tests/malloc.c tests/heap-end.s -o build/_heap 2>build/_err \
       && node tools/fcc-run.mjs build/_heap.bin \
       && build/cross-bin/fructus-elf-readelf -s build/_heap | grep -q ' 00006000 .* _start$'; then
        printf 'ok    a program'"'"'s own __heap_end moves it to 0x6000, with 75 pages of heap\n'
    else
        printf 'FAIL  a program'"'"'s own __heap_end did not move it\n'; head -5 build/_err; fail=1
    fi
    rm -f build/_heap build/_heap.bin

    # --- dispatch bytes -------------------------------------------------------
    # tests/dispatch.s writes `.byte dispatch(sym)' against handlers defined at
    # the ends of their range; R_FRUCTUS_8_DISPATCH must place the byte the
    # dispatch turns into each address.  Then what must fail: an address
    # between two handlers and one below the range are link errors, and a
    # constant out of the range is gas's.
    handlers="-Wl,--defsym=h_low=0xf010 -Wl,--defsym=h_high=0xfff0"
    for o in -O2 -O0; do
        if tools/fcc $o $handlers tests/dispatch.c tests/dispatch.s -o build/_disp \
               2>build/_err \
           && node tools/fcc-run.mjs build/_disp.bin; then
            printf 'ok    dispatch bytes at %s\n' "$o"
        else
            printf 'FAIL  dispatch bytes at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    for bad in "h_low + 8:dispatch to an address no handler is at" \
               "h_low - 16:relocation truncated to fit"; do
        printf '\t.section .rodata\n\t.globl stream\nstream:\n\t.byte dispatch(%s)\n' \
            "${bad%%:*}" > build/_dispbad.s
        if tools/fcc $handlers tests/dispatch.c build/_dispbad.s -o build/_disp \
               2>build/_err; then
            printf 'FAIL  a dispatch to %s linked\n' "${bad%%:*}"; fail=1
        elif grep -q "${bad#*:}" build/_err; then
            printf 'ok    a dispatch to %s is a link error\n' "${bad%%:*}"
        else
            printf 'FAIL  a dispatch to %s failed, but not for that\n' "${bad%%:*}"
            head -5 build/_err; fail=1
        fi
    done
    printf '\t.byte dispatch(0xf008)\n' > build/_dispbad.s
    if build/cross-bin/fructus-elf-as -o build/_dispbad.o build/_dispbad.s 2>/dev/null; then
        printf 'FAIL  gas placed a dispatch byte that no handler has\n'; fail=1
    else
        printf 'ok    gas refuses a dispatch to a constant no handler is at\n'
    fi
    rm -f build/_disp build/_disp.bin build/_dispbad.s build/_dispbad.o

    # --- gas pads code with nop, not brk ------------------------------------
    # gas's default fill for a .p2align in code is 0x00, which is brk, so a
    # loop that -falign-loops padded and the program fell into trapped.
    # tc-fructus.h sets NOP_OPCODE from include/opcode/fructus.h, which
    # tools/gen-opcodes.js writes from the spec's nop.  Both halves: the
    # padding bytes, and a padded program that runs.
    printf '\t.text\n\tret\n\t.p2align 2\n\tret\n' > build/_pad.s
    if build/cross-bin/fructus-elf-as build/_pad.s -o build/_pad.o 2>build/_err \
       && [ "$(build/cross-bin/fructus-elf-objdump -d build/_pad.o | grep -c 'nop$')" = 3 ] \
       && tools/fcc -O2 -falign-loops=2 tests/mul.c -o build/_al 2>>build/_err \
       && node tools/fcc-run.mjs build/_al.bin; then
        printf 'ok    gas pads code with nop, and -falign-loops code runs\n'
    else
        printf 'FAIL  gas pads code with something other than nop\n'
        head -10 build/_err; fail=1
    fi
    rm -f build/_pad.s build/_pad.o build/_al build/_al.bin

    # --- setjmp and longjmp, which no epilogue unwinds ----------------------
    # tests/setjmp.c sets three locals before the setjmp and checks them after
    # a longjmp from twenty frames down, so it fails if libc/setjmp.s restores
    # the wrong registers or loses sp.
    for o in -O2 -O0; do
        if tools/fcc $o tests/setjmp.c -o build/_sj 2>build/_err \
           && node tools/fcc-run.mjs build/_sj.bin; then
            printf 'ok    setjmp and longjmp at %s\n' "$o"
        else
            printf 'FAIL  setjmp and longjmp at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_sj build/_sj.bin

    # --- the UART, as tools/fcc-run.mjs has it ------------------------------
    # tests/uart.c echoes --input in upper case through fructus/uart.h and
    # putchar, and counts it; the receive side is the runner's.
    printf 'hello, serial line\n' > build/_uin.txt
    if tools/fcc -O2 tests/uart.c -o build/_uart 2>build/_err \
       && node tools/fcc-run.mjs build/_uart.bin --input build/_uin.txt > build/_uout.txt \
       && printf 'HELLO, SERIAL LINE\n19\n' | cmp -s - build/_uout.txt; then
        printf 'ok    the UART on the simulator: input echoed, every byte taken\n'
    else
        printf 'FAIL  the UART on the simulator (check %s)\n' "$?"
        head -10 build/_err build/_uout.txt; fail=1
    fi
    rm -f build/_uart build/_uart.bin build/_uin.txt build/_uout.txt

    # tests/uart-cts.c: crt/events-uart.c's hold, the board's CTS#, keeping
    # a handler slower than a 921600 baud line from losing a byte.
    node -e "const b = Buffer.alloc(8000); for (let i = 0; i < 8000; i++) b[i] = i * 7;
             require('fs').writeFileSync('build/_ctsin', b)"
    if tools/fcc -O2 tests/uart-cts.c -o build/_cts 2>build/_err \
       && node tools/fcc-run.mjs build/_cts.bin --input build/_ctsin --paced --max 100000000 > build/_ctsout \
       && grep -qx 'bytes 8000 sum 36000 lost 0 held [1-9][0-9]*' build/_ctsout; then
        printf 'ok    the UART held back on CTS#: 8000 bytes at 921600 baud into a slow handler, none lost (%s)\n' \
               "$(sed 's/.*held/held/' build/_ctsout)"
    else
        printf 'FAIL  the UART held back on CTS#\n'
        head -10 build/_err build/_ctsout; fail=1
    fi
    rm -f build/_cts build/_cts.bin build/_ctsin build/_ctsout

    # --- the USB port's header, on a simulator without the port -------------
    # tests/usb.c checks the CRCs fructus/usb.h makes against packets as
    # analysers show them, and the words its helpers store.
    if tools/fcc -O2 tests/usb.c -o build/_usb 2>build/_err \
       && node tools/fcc-run.mjs build/_usb.bin; then
        printf 'ok    fructus/usb.h: tokens, CRC16 and what the helpers store\n'
    else
        printf 'FAIL  fructus/usb.h (check %s)\n' "$?"
        head -10 build/_err; fail=1
    fi
    rm -f build/_usb build/_usb.bin

    # --- the USB port and a keyboard on the simulator ------------------------
    # tools/usb.js and tools/usb-keyboard.js: the keyboard alone, and
    # tests/usb-keyboard.c enumerating it through fructus/usb.h and reading
    # what it types; and crt/events-usb.c, the driver, through
    # tests/usb-keys.c, on either connector, both, with noise and unplugged.
    if node tests/usb-keyboard-check.mjs; then :; else fail=1; fi
    # And tools/usb-mouse.js's mice, through crt/events-usb-mouse.c.
    if node tests/usb-mouse-check.mjs; then :; else fail=1; fi
    # And the pointer the mouse moves, crt/pointer.c.
    if node tests/pointer-check.mjs; then :; else fail=1; fi

    # --- a tail call through a pointer keeps its target ---------------------
    # The epilogue runs between loading the target and the jump, and pops the
    # callee-saved registers, so the target has to be staged in r5 - which a
    # frame over 511 bytes must then not use to unwind itself.  tests/sibcall.c
    # has both shapes.  -Os as well, because that is where it went wrong.
    for o in -O2 -Os -O0; do
        if tools/fcc $o tests/sibcall.c -o build/_sc 2>build/_err \
           && node tools/fcc-run.mjs build/_sc.bin; then
            printf 'ok    indirect tail calls keep their target at %s\n' "$o"
        else
            printf 'FAIL  an indirect tail call loses its target at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_sc build/_sc.bin

    # --- a call through a pointer is not a call through lr ------------------
    # `call ra' writes lr before it jumps, so `call lr' goes to the next
    # instruction.  tests/call-lr.c has the shape that put the target in lr,
    # at -Os, from SOM++.
    for o in -O2 -Os -O0; do
        if tools/fcc $o tests/call-lr.c -o build/_cl 2>build/_err \
           && node tools/fcc-run.mjs build/_cl.bin; then
            printf 'ok    calls through a pointer reach their target at %s\n' "$o"
        else
            printf 'FAIL  a call through a pointer misses its target at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_cl build/_cl.bin

    # --- __builtin_return_address (0) is lr on entry -----------------------
    # A leaf never stores it, so a compiler that looks for it on the stack
    # returns some other word.  tests/return-address.c checks it against the
    # call instruction before it.  -w: level 1 is asked for, and GCC warns.
    for o in -O2 -Os -O1 -O0; do
        if tools/fcc $o -w tests/return-address.c -o build/_ra 2>build/_err \
           && node tools/fcc-run.mjs build/_ra.bin; then
            printf 'ok    __builtin_return_address is the return address at %s\n' "$o"
        else
            printf 'FAIL  __builtin_return_address is wrong at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_ra build/_ra.bin

    # --- a masked shift count may lose its mask -----------------------------
    # fructus.h says SHIFT_COUNT_TRUNCATED, so GCC may drop the `& 15', `& 31'
    # or `& 63' on a count and rely on the shift reading only those bits.
    # tests/shift-trunc.c tries int, long and long long with every count up
    # to 127: the 16-bit instruction, the helpers, and at -O2 the 32-bit
    # shift GCC expands inline.
    for o in -O2 -Os -O0; do
        if tools/fcc $o tests/shift-trunc.c -o build/_st 2>build/_err \
           && node tools/fcc-run.mjs build/_st.bin; then
            printf 'ok    masked shift counts at %s\n' "$o"
        else
            printf 'FAIL  a masked shift count goes wrong at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_st build/_st.bin

    # --- 32-bit division, against its own identity --------------------------
    # tests/div32.c needs no reference implementation: a quotient and
    # remainder are right exactly when a == q * b + r and r < b, and the
    # multiply that checks it shares no code with the division.  The
    # divisions are lib1funcs.s's `_mul' routines, and with -mno-mul the C.
    for o in -O2 -O0 "-O2 -mno-mul"; do
        if tools/fcc $o tests/div32.c -o build/_d32 2>build/_err \
           && node tools/fcc-run.mjs build/_d32.bin; then
            printf 'ok    32-bit division at %s\n' "$o"
        else
            printf 'FAIL  32-bit division at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_d32 build/_d32.bin

    # --- 64-bit division, the same way ---------------------------------------
    # tests/div64.c reaches each path of libgcc's hand-written __udivmoddi4,
    # with -mno-mul, and __udivmoddi4_mul's with __muldi3_mul's products without.
    for o in -O2 -O0 "-O2 -mno-mul"; do
        if tools/fcc $o tests/div64.c -o build/_d64 2>build/_err \
           && node tools/fcc-run.mjs build/_d64.bin; then
            printf 'ok    64-bit division at %s\n' "$o"
        else
            printf 'FAIL  64-bit division at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_d64 build/_d64.bin

    # --- clrsb and the overflow builtins ------------------------------------
    # tests/overflow.c: clrsbhi2's branch, complement and clz on every 16-bit
    # value, and addv/subv/negv - br vs, or a comparison against a constant -
    # against the same sums done in 32 bits.
    for o in -O2 -Os -O0; do
        if tools/fcc $o tests/overflow.c -o build/_ov 2>build/_err \
           && node tools/fcc-run.mjs build/_ov.bin; then
            printf 'ok    clrsb and int overflow at %s\n' "$o"
        else
            printf 'FAIL  clrsb and int overflow at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_ov build/_ov.bin

    # --- the heap, against the two things it must never do ------------------
    # crt/malloc.c is cmpctmalloc cut down to two-byte headers and 256-byte
    # pages.  tests/malloc.c needs no reference allocator: every live block is
    # filled with a byte of its own and read back, so an overlap changes a
    # neighbour, and malloc_free_bytes () is exact, so a page that goes
    # missing is a number that does not match.
    for o in -O2 -O0; do
        if tools/fcc $o tests/malloc.c -o build/_mal 2>build/_err \
           && node tools/fcc-run.mjs build/_mal.bin; then
            printf 'ok    malloc hands out no byte twice and loses none at %s\n' "$o"
        else
            printf 'FAIL  malloc at %s (check %s)\n' "$o" "$?"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_mal build/_mal.bin

    # --- the I/O page: the console, and the stack guard ---------------------
    # tests/stack-guard.c prints a line and then recurses for ever, so passing
    # is the line on stdout and fcc-run's exit 124: the top guard trapped.
    for o in -O2 -O0; do
        if tools/fcc $o tests/stack-guard.c -o build/_sg 2>build/_err; then
            st=0; out=$(node tools/fcc-run.mjs build/_sg.bin 2>build/_err) || st=$?
        else
            out=; st=x
        fi
        if [ "$st" = 124 ] && [ "$out" = descending ]; then
            printf 'ok    a recursion with no bottom traps in the stack guard at %s\n' "$o"
        else
            printf 'FAIL  stack guard at %s (exit %s, printed "%s")\n' "$o" "$st" "$out"
            head -10 build/_err; fail=1
        fi
    done
    rm -f build/_sg build/_sg.bin
else
    printf 'skip  the compiler is not built, the sliding convention not checked\n'
fi

# --- isa/abi.s expands exactly once, on purpose ------------------------------
# It shows what a frame larger than 512 bytes costs, and the third line of that
# example is the expansion that clobbers r5 - which is the whole point of the
# paragraph around it.  Pinning the count keeps that one deliberate and stops a
# second, accidental one hiding behind it.
cat build/fructus-noat.asm isa/abi.s > build/_t.asm
n=$("$CA" -q -o /dev/null build/_t.asm 2>&1 | sed 's/\x1b\[[0-9;]*m//g' \
    | grep -c '^error: failed to resolve instruction' || true)
if [ "$n" = 1 ]; then
    printf 'ok    isa/abi.s needs the scratch exactly once, as documented\n'
else
    printf 'FAIL  isa/abi.s needs the scratch %s times, expected 1\n' "$n"; fail=1
fi

# --- compiler mode drops the scratch, so the cases that need it must fail ----
# Exactly four: the three where the destination is also the source, and the
# store, which has no destination to borrow.
cat build/fructus-noat.asm tests/longimm.s > build/_t.asm
n=$("$CA" -q -o /dev/null build/_t.asm 2>&1 | sed 's/\x1b\[[0-9;]*m//g' \
    | grep -c '^error: failed to resolve instruction' || true)
if [ "$n" = 4 ]; then
    printf 'ok    tests/longimm.s --noat rejects %s instructions, as expected\n' "$n"
else
    printf 'FAIL  tests/longimm.s --noat rejected %s instructions, expected 4\n' "$n"; fail=1
fi

rm -f build/_t.asm build/_err
exit $fail
