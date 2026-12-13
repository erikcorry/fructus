# =============================================================================
# toolchain-flags.sh - the configure flags gcc and binutils are built with
# =============================================================================
#
# Sourced, not run.  ONE LIST FOR BOTH BUILDS: tools/build-binutils.sh and
# tools/build-gcc.sh, which build the toolchain in this checkout, and
# tools/make-deb.sh, which builds the one in the Debian package.  They differ
# only in where it lives - the checkout's is configured into $HOME/fructus-tools
# and finds its assembler at an absolute path in build/, the package's is
# installed under /usr/lib/fructus and finds it there - and a flag added to one
# and not the other would make the package a different compiler from the one
# the tests ran.  See those scripts for why each flag is here.
# =============================================================================
TARGET=fructus-elf

BINUTILS_FLAGS="--target=$TARGET \
--disable-gdb --disable-sim --disable-gprof --disable-gprofng \
--disable-libdecnumber --disable-readline --disable-libctf \
--disable-nls --disable-werror --disable-gold"

GCC_FLAGS="--enable-languages=c,c++ --disable-nls --disable-shared --disable-threads \
--disable-libssp --disable-libquadmath --disable-libgomp --disable-libatomic \
--disable-hosted-libstdcxx --without-headers --with-newlib --disable-multilib \
--disable-werror"
