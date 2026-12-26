#!/bin/sh
# =============================================================================
# flash-section.sh - a package into one section of Model A's flash, by iceprog
# =============================================================================
#
#   tools/flash-section.sh [--data] SECTION FILE.pkg
#
#   tools/flash-section.sh 4 build/packages/a-game.pkg
#   ICEPROG='iceprog -d i:0x0403:0x6010:1' tools/flash-section.sh 6 game.pkg
#
# FILE.pkg is tools/package.mjs's, the same that dfu-util takes to Model B.  Its
# last 16 bytes, the DFU suffix, are not for the flash and are left off.
#
# A PROGRAM'S STORAGE, the section's last 56 KB, stays as it is: saves and all.
# With --data it becomes what the file has, and the rest of it is erased.  Use
# that the first time, or over another program: iceprog doesn't look at whose
# storage is there, as Model B's updater does.  Any other package, empty.pkg
# too, always replaces the whole section.
#
# Section 0 is refused: it starts with icemulti's header, not a package.
# tools/flash-image.mjs makes that one.
# =============================================================================

set -eu

SECTION=131072          # 128 KB, crt/include/fructus/chooser.h's layout
STORAGE=73728           # after the descriptor's 8 KB and the program's 64 KB

fail() { echo "flash-section.sh: $*" >&2; exit 1; }
usage() { echo "usage: tools/flash-section.sh [--data] SECTION FILE.pkg" >&2; exit 2; }

data=0
if [ "${1-}" = --data ]; then data=1; shift; fi
[ $# = 2 ] || usage
k=$1 file=$2

case $k in
  [0-9] | [12][0-9] | 3[01]) ;;
  *) usage ;;
esac
[ "$k" != 0 ] || fail "section 0 starts with the boot header: tools/flash-image.mjs makes it"
[ -f "$file" ] || fail "no file $file"

# What it is: the suffix's "UFD", then the descriptor's magic number and kind.
[ "$(tail -c 8 "$file" | head -c 3 | tr -d '\0')" = UFD ] ||
  fail "$file has no DFU suffix: is it one of tools/package.mjs's?"
size=$(($(wc -c < "$file") - 16))
[ "$size" -le $SECTION ] || fail "$file has $size bytes, more than a section's $SECTION"
kind=empty
if [ "$(head -c 7 "$file" | tr -d '\0')" = FRUCTUS ]; then
  case $(od -An -tu1 -j17 -N1 "$file" | tr -d ' ') in
    1) kind=program ;;
    2) kind=data ;;
    3) kind=bitstream ;;
    *) fail "$file is of a kind this script doesn't know" ;;
  esac
elif [ -n "$(head -c 8 "$file" | LC_ALL=C tr -d '\377' | od -An -tx1)" ]; then
  fail "$file is no package"
fi
case $kind:$k in
  empty:* | bitstream:[145]) ;;
  bitstream:*) fail "$file is a bitstream: those go in 4 and 5, and the updater's in 1" ;;
  *:[145]) fail "$file is a $kind package, and section $k is for a bitstream" ;;
esac

offset=$((k * SECTION))
if [ $kind = program ] && [ $data = 0 ]; then
  echo "section $k: the program, and the storage left as it is"
  [ "$size" -le $STORAGE ] ||
    echo "  $file has $((size - STORAGE)) bytes of storage that are not written: --data writes them"
  # The storage starts inside a 64 KB block, so erase by 4 KB.
  head -c $STORAGE "$file" | ${ICEPROG:-iceprog} -i 4 -o $offset -
else
  echo "section $k: all of it, $kind"
  { head -c "$size" "$file"
    head -c $((SECTION - size)) /dev/zero | LC_ALL=C tr '\0' '\377'
  } | ${ICEPROG:-iceprog} -o $offset -
fi
