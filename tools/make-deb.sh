#!/bin/sh
# =============================================================================
# make-deb.sh - the toolchain as a Debian package, fructus-toolchain
# =============================================================================
#
#   sh tools/make-deb.sh            build/deb/fructus-toolchain_<ver>_<arch>.deb
#   VERSION=0.2.0 sh tools/make-deb.sh
#
# Installs, for Debian 12 and Ubuntu 24.04 and anything newer:
#
#   /usr/bin/fructus-elf-gcc, -g++, fcc      tools/fcc: crt0, libc, the
#                                            simulator's link and the .bin
#   /usr/bin/fructus-elf-{as,ld,ar,ranlib,nm,objdump,objcopy,readelf}
#   /usr/bin/fructus-run                     tools/fcc-run.mjs, the simulator
#   /usr/bin/fructus-package                 tools/package.mjs, a program as a
#                                            file for the board's flash
#   /usr/bin/fructus-flash-section           tools/flash-section.sh, which
#                                            writes one to a Model A
#   /usr/bin/fructus-flash-image             tools/flash-image.mjs, a whole flash
#   /usr/lib/fructus/                        everything they use
#   /usr/lib/udev/rules.d/60-fructus.rules   dfu-util for Model B, without root
#
# .github/workflows/deb.yml runs it for amd64 and arm64 on a v* tag, in a
# Debian 12 container - the oldest system it supports, since a binary linked
# against one glibc runs on every later one and not on earlier ones.  Built on
# a newer system the package is correct but only for systems at least as new.
#
# IT IS NOT THE CHECKOUT'S TOOLCHAIN COPIED.  That one is configured into
# $HOME/fructus-tools and finds its assembler at an absolute path in build/,
# and its xgcc finds cc1 and its headers only because tools/fcc passes -B.
# This one is configured with --prefix=/usr/lib/fructus and installed by gcc's
# and binutils' own rules into a staging directory, so the real driver finds
# cc1, libgcc, libsupc++, the C++ headers and the assembler by itself - an
# installed gcc looks for all of them relative to where it is, which is also
# why it can be run from the staging directory to build the C library.  The
# configure flags are otherwise the checkout's: tools/toolchain-flags.sh.
#
# /usr/lib/fructus IS ALSO A COPY OF THE CHECKOUT'S LAYOUT where tools/fcc and
# the simulator look for things - tools/, isa/fructus.toml, crt/, libc/, ld/,
# node_modules/smol-toml - so that both find their root as they do in a
# checkout, from where the script is.  tools/fcc tells the two layouts apart.
#
# The build directories are kept, build/deb/{binutils,gcc}, so a second run is
# incremental; a VERSION or flags change needs rm -rf build/deb.
#
# Needs: build-essential bison flex texinfo libgmp-dev libmpfr-dev libmpc-dev
# zlib1g-dev dpkg-dev nodejs, and `npm ci' for node_modules/smol-toml.
# =============================================================================
set -e
cd "$(dirname "$0")/.."
root=$(pwd)
. "$root/tools/toolchain-flags.sh"

P=/usr/lib/fructus
W=$root/build/deb
D=$W/root
arch=$(dpkg --print-architecture)
jobs=$(nproc)

# v0.2.0 tagged is 0.2.0; four commits past it is 0.2.0+4.gabc1234, which
# sorts after 0.2.0 and before 0.2.1.  No tag at all is 0~<date>.<sha>.
if [ -z "$VERSION" ]; then
    VERSION=$(git describe --tags --match 'v[0-9]*' 2>/dev/null |
              sed -e 's/^v//' -e 's/-\([0-9]*\)-g\([0-9a-f]*\)$/+\1.g\2/') ||
        VERSION=
    [ -n "$VERSION" ] ||
        VERSION=0~$(git log -1 --format=%cd --date=format:%Y%m%d).$(git rev-parse --short HEAD)
fi

[ -f vendor/gcc/gcc/config/fructus/fructus.cc ] && [ -f vendor/binutils-gdb/configure ] || {
    echo "vendor/gcc and vendor/binutils-gdb are not checked out: git submodule update --init"
    exit 1; }
[ -f node_modules/smol-toml/package.json ] || { echo "node_modules is missing: npm ci"; exit 1; }

rm -rf "$D"
mkdir -p "$W/binutils" "$W/gcc" "$D$P/bin" "$D$P/$TARGET/bin" "$D/usr/bin"

# --- binutils ---------------------------------------------------------------
# Copied rather than `make install'ed, as tools/build-binutils.sh does: they
# link libbfd and libopcodes statically, so each is complete, and install
# rules want makeinfo for manuals nobody here reads.  ld's scripts are compiled
# into it.  $P/fructus-elf/bin is where an installed gcc looks for its as and
# ld before the PATH.
(
    cd "$W/binutils"
    [ -f Makefile ] || "$root/vendor/binutils-gdb/configure" $BINUTILS_FLAGS --prefix=$P
    make -j$jobs MAKEINFO=true all-gas all-opcodes all-ld
    make MAKEINFO=true configure-binutils
    make -C binutils -j$jobs MAKEINFO=true objdump readelf objcopy ar ranlib nm-new
)
for t in as:gas/as-new ld:ld/ld-new objdump:binutils/objdump readelf:binutils/readelf \
         objcopy:binutils/objcopy ar:binutils/ar ranlib:binutils/ranlib nm:binutils/nm-new; do
    install -s -m 755 "$W/binutils/${t#*:}" "$D$P/bin/$TARGET-${t%%:*}"
    ln -s "../../bin/$TARGET-${t%%:*}" "$D$P/$TARGET/bin/${t%%:*}"
done

# --- gcc --------------------------------------------------------------------
# --with-build-time-tools points the build, and libgcc's, at the binutils just
# staged; nothing of that path is kept in the compiler.  MAKEINFO=true: no
# manuals.  install-strip-gcc strips the driver and cc1/cc1plus, which is most
# of the package.
(
    cd "$W/gcc"
    [ -f Makefile ] || "$root/vendor/gcc/configure" --target=$TARGET --prefix=$P $GCC_FLAGS \
        --with-build-time-tools="$D$P/$TARGET/bin"
    PATH=$D$P/bin:$PATH
    make -j$jobs MAKEINFO=true all-gcc
    make -j$jobs MAKEINFO=true all-target-libgcc
    make -j$jobs MAKEINFO=true all-target-libstdc++-v3
    make MAKEINFO=true DESTDIR="$D" install-strip-gcc install-target-libgcc \
        install-target-libstdc++-v3
)
# What a cross compiler installs and this one has no use for: manuals, the
# fixincludes tooling, the plugin headers, and the gcc-ar family, which wrap
# the LTO plugin that ld here was built without, lto-dump, a debugging tool for
# compiler developers at 25 MB, and gcov, for which the target has no runtime.
rm -rf "$D$P/share/info" "$D$P/share/man" "$D$P/libexec/gcc/$TARGET"/*/install-tools \
       "$D$P/lib/gcc/$TARGET"/*/install-tools "$D$P/lib/gcc/$TARGET"/*/plugin \
       "$D$P/bin/$TARGET"-gcc-ar "$D$P/bin/$TARGET"-gcc-nm "$D$P/bin/$TARGET"-gcc-ranlib \
       "$D$P/bin/$TARGET"-lto-dump "$D$P/bin/$TARGET"-gcov "$D$P/bin/$TARGET"-gcov-dump \
       "$D$P/bin/$TARGET"-gcov-tool
rmdir "$D$P/share" 2>/dev/null || true

# --- fcc, the simulator, and what they read -----------------------------------
mkdir -p "$D$P/tools" "$D$P/isa" "$D$P/ld" "$D$P/libc" "$D$P/node_modules"
# The commands, and every file of tools/ they import, and those import,
# followed from the import lines: a list kept here by hand missed the USB
# devices, and v0.2.0 had no package for it.
cmds="fcc-run.mjs package.mjs flash-image.mjs"
js=$cmds todo=$cmds
while [ -n "$todo" ]; do
    found=$(cd tools && sed -n "s/.*\(from\|import(\) *'\.\/\([^']*\)'.*/\2/p" $todo | sort -u)
    todo=
    for f in $found; do
        case " $js " in *" $f "*) ;; *) js="$js $f" todo="$todo $f" ;; esac
    done
done
for f in $js; do install -m 644 "tools/$f" "$D$P/tools/"; done
for f in fcc flash-section.sh $cmds; do install -m 755 "tools/$f" "$D$P/tools/"; done
install -m 644 isa/fructus.toml "$D$P/isa/"
install -m 644 ld/*.ld "$D$P/ld/"
install -m 644 libc/*.s "$D$P/libc/"
cp -R crt "$D$P/crt"
cp -R node_modules/smol-toml "$D$P/node_modules/"
# tools/*.js are ES modules, which node decides from the nearest package.json.
printf '{ "type": "module", "private": true }\n' > "$D$P/package.json"

# The C library, with the multiplier and without, built by tools/fcc itself with the
# compiler just staged (FCC_BUILD_LIBC: see tools/fcc), and then the first
# programs it compiles, run on the simulator: if the staged tree is missing a
# file either needs, it shows here and not on someone else's machine.
S=$W/smoke
mkdir -p "$S"
printf '#include <stdio.h>\nint main(void) { printf("hello %%d\\n", 6 * 7); return 0; }\n' > "$S/hello.c"
printf '#include <stdio.h>\nstruct A { virtual int f() { return 1; } };\nstruct B : A { int f() { return 2; } };\nint main() { A *a = new B; printf("hello %%d\\n", 40 + a->f()); delete a; return 0; }\n' > "$S/hello.cc"
FCC_BUILD_LIBC=1 "$D$P/tools/fcc" -Os "$S/hello.c" -o "$S/hello"
FCC_BUILD_LIBC=1 "$D$P/tools/fcc" -Os -mno-mul "$S/hello.cc" -o "$S/hellox"
for b in hello hellox; do
    out=$(node "$D$P/tools/fcc-run.mjs" "$S/$b.bin")
    [ "$out" = "hello 42" ] || { echo "smoke test $b: got '$out'"; exit 1; }
done
# Only the two archives and two crt0s stay; the rest is the recipe's working.
for d in "$D$P/lib/crt" "$D$P/lib/crt/no-mul"; do
    find "$d" -maxdepth 1 -type f ! -name libc.a ! -name crt0.o -delete
done

# --- /usr/bin ---------------------------------------------------------------
for n in $TARGET-gcc $TARGET-g++ fcc; do ln -s ../lib/fructus/tools/fcc "$D/usr/bin/$n"; done
for t in as ld ar ranlib nm objdump objcopy readelf; do
    ln -s ../lib/fructus/bin/$TARGET-$t "$D/usr/bin/$TARGET-$t"
done
ln -s ../lib/fructus/tools/fcc-run.mjs "$D/usr/bin/fructus-run"
ln -s ../lib/fructus/tools/package.mjs "$D/usr/bin/fructus-package"
ln -s ../lib/fructus/tools/flash-section.sh "$D/usr/bin/fructus-flash-section"
ln -s ../lib/fructus/tools/flash-image.mjs "$D/usr/bin/fructus-flash-image"

# The same first program for the board, through those links.
printf '{ "name": ["Hello"], "program": "hello.bin" }\n' > "$S/hello.json"
"$D/usr/bin/fructus-package" "$S/hello.json" -o "$S/hello.pkg"
"$D/usr/bin/fructus-flash-image" none "$S/hello.bin" -o "$S/hello.img" --entry "$S/hello.json"
printf 'cat > "%s"\n' "$S/hello.sec" > "$S/iceprog.sh"
ICEPROG="sh $S/iceprog.sh" "$D/usr/bin/fructus-flash-section" 6 "$S/hello.pkg"
[ "$(wc -c < "$S/hello.sec")" = 73728 ] && [ -s "$S/hello.img" ] ||
    { echo "smoke test: no package or image"; exit 1; }

# --- the updater's USB ids, so that dfu-util needs no root ----------------------
install -D -m 644 tools/udev/60-fructus.rules "$D/usr/lib/udev/rules.d/60-fructus.rules"

# --- the package ------------------------------------------------------------
doc=$D/usr/share/doc/fructus-toolchain
mkdir -p "$doc"
# How to describe a program for the chooser, and a whole example.
install -m 644 chooser/README.md "$doc/chooser.md"
install -m 644 chooser/entries/display.json chooser/entries/display.ppm chooser/entries/display-looks.ppm \
               examples/display.c "$doc/"
sed -i 's|"\.\./\.\./build/examples/|"|' "$doc/display.json"
gcc_sha=$(git -C vendor/gcc rev-parse HEAD)
bu_sha=$(git -C vendor/binutils-gdb rev-parse HEAD)
cat > "$doc/copyright" <<EOF
Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: fructus
Source: https://github.com/erikcorry/fructus

Files: usr/lib/fructus/bin/* usr/lib/fructus/libexec/* usr/lib/fructus/lib/gcc/*
 usr/lib/fructus/include/* usr/lib/fructus/$TARGET/*
Copyright: Free Software Foundation, Inc. and others
License: GPL-3+ with GCC Runtime Library Exception 3.1
Comment: GCC and GNU Binutils with the Fructus port.  Corresponding source:
 https://github.com/erikcorry/gcc/tree/$gcc_sha
 https://github.com/erikcorry/binutils-gdb/tree/$bu_sha
 On Debian systems the GPL is in /usr/share/common-licenses/GPL-3.  libgcc
 and libsupc++, which are linked into programs, carry the GCC Runtime
 Library Exception, so a program built with them can be under any licence.

Files: usr/lib/fructus/node_modules/smol-toml/*
Copyright: Cynthia Rey and contributors
License: BSD-3-Clause
Comment: The licence text is in usr/lib/fructus/node_modules/smol-toml/LICENSE.

Files: usr/lib/fructus/crt/malloc.c usr/lib/fructus/lib/crt/*
Copyright: 2015, the Dartino project authors
License: BSD-3-Clause
Comment: crt/malloc.c, and so the libc.a built from it, is derived from
 cmpctmalloc.  The licence text is in usr/lib/fructus/crt/LICENSE.dartino.

Files: *
Copyright: the Fructus authors
License: ISC
Comment: The ISC licence, https://opensource.org/license/isc-license-txt
EOF

# The shared libraries the ELF programs need, as dpkg-shlibdeps finds them -
# it wants a debian/control to run in, so it gets a throwaway one.
elfs=$(find "$D$P" -type f -perm -u+x -exec sh -c 'head -c4 "$1" | grep -q ELF' _ {} \; -print)
mkdir -p "$W/shlibs/debian"
printf 'Source: fructus-toolchain\n\nPackage: fructus-toolchain\nArchitecture: any\n' \
    > "$W/shlibs/debian/control"
shlibs=$(cd "$W/shlibs" && dpkg-shlibdeps -O $elfs 2>/dev/null | sed -n 's/^shlibs:Depends=//p')
[ -n "$shlibs" ] || { echo "dpkg-shlibdeps found no dependencies"; exit 1; }

mkdir -p "$D/DEBIAN"
cat > "$D/DEBIAN/control" <<EOF
Package: fructus-toolchain
Version: $VERSION
Architecture: $arch
Maintainer: ${DEB_MAINTAINER:-Erik Corry}
Section: devel
Priority: optional
Installed-Size: $(du -sk --exclude=DEBIAN "$D" | cut -f1)
Depends: $shlibs, nodejs (>= 18)
Suggests: fpga-icestorm, dfu-util
Homepage: https://github.com/erikcorry/fructus
Description: C and C++ compiler, binutils and simulator for Fructus
 GCC $(cat vendor/gcc/gcc/BASE-VER) and GNU Binutils for the Fructus 16-bit
 retrocomputer, with its C library and a cycle-counting simulator.
 .
 fructus-elf-gcc (also fcc) compiles and links a program and writes the flat
 image prog.bin beside it; fructus-run prog.bin runs that image.
 .
 fructus-package makes a program into a file for the board's flash, and
 fructus-flash-section writes that to a Fructus Model A, with fpga-icestorm's
 iceprog.  A Model B takes it from dfu-util.
EOF

out=$W/fructus-toolchain_${VERSION}_$arch.deb
dpkg-deb --root-owner-group -Zxz --build "$D" "$out" >/dev/null
echo "$out"
ls -l "$out" | awk '{print $5, "bytes"}'
