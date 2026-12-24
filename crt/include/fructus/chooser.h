/* fructus/chooser.h - the flash's layout, and the entries the chooser shows.

   THE FLASH IS 32 SECTIONS OF 128 KB, each but the first a PACKAGE, with all
   that belongs to a program or a bitstream in it, so that no part of one is
   updated without the others:

     section 0       0x000000  icemulti's header, and bitstream 0, the chooser's
             1       0x020000  bitstream 3, the updater's
             2       0x040000  the chooser
             3       0x060000  the updater
       ----          0x080000  CHOOSER_CRITICAL
             4 - 5   0x080000  bitstreams 1 and 2, for programs that need them
             6 - 31  0x0c0000  the other programs, to the end of the 4 MB

   BELOW CHOOSER_CRITICAL IS ALL THAT GETTING TO THE UPDATER TAKES, and nothing
   else.  Model B's flash is written through the updater, so a board that has
   lost any of it needs a clip.  So it is written only by the updater, and
   only with J11's pins 1-2 fitted; and as it is the lowest 512 KB, the flash's
   own block-protect bits can cover exactly it against a program with an SPI
   driver and a bug: SEC 0, TB 1, BP 100 in the W25Q32JV's status register.
   The updater can always clear those: they are a guard, not a lock.  Model A,
   whose flash iceprog writes, has the same layout and leaves them clear.

   and in a package, from its section's start:

     0x00000  its descriptor, struct chooser_entry, 8 KB
     0x02000  the 64 KB memory image, which boot page 2 k, for section k,
              loads: rtl/spiboot.sv reads every image at 0x2000 of its page
     0x12000  56 KB of storage, the program's own: fonts, levels, saves

   A SECTION'S FIRST 8 BYTES are CHOOSER_MAGIC if a package is there, so
   what is in the flash is found by looking at each section's start, and there
   is no directory to keep.  Erased flash reads 0xff.  Whoever installs one
   erases them first and writes them last, so a package half written is none.
   Model B's updater, updater/updater.c, keeps the storage when a program is
   installed over one of the same name: it is the program's to cope with what
   an older version of it left there.

   A PACKAGE OF DATA, kind CHOOSER_DATA, has the same descriptor, and up to
   120 KB of anything after it, from 0x02000 to the section's end.  It
   marks the section taken; the chooser doesn't show it.  A program that
   wants more than its 56 KB finds its packages of data by their ids,
   fructus/package.h.

   A BITSTREAM, kind CHOOSER_BITSTREAM, is a package too, bitstream b, 1 - 3,
   in section CHOOSER_BITSTREAM_SECTION (b): the same descriptor, which says what hardware it is, and icepack's file
   from 0x02000.  Bitstream 0 alone has none: icemulti's header is at the
   flash's address 0, and it follows that.  The header has the addresses of
   all four, there or not, so that it is never written again: it shares an
   erase sector with bitstream 0, the chooser's.

   WHICH BITSTREAM A PROGRAM RUNS ON it says by name, not by section: a short
   word, "game", and a version.  A bitstream's descriptor has the word for
   what it is and its version, which goes up when it has something new that a
   program may need.  One of the same name and the same version or a later one
   will do, wherever it is; the chooser starts nothing without.  a-game and
   b-game are both "game", so that a game is one package for both boards.  No
   name is the chooser's own bitstream.  The names are tools/builds.mjs's.

   Every byte is a byte, and the only wider fields are uint16_t at even
   offsets, little-endian as the processor and an x86 host store them: the
   same struct describes the flash on both.  CHOOSER_CHECK below holds the
   layout.

   COLOURS are bytes in the 8-bit pixel format, docs/vga.md, as DISPLAY_RGB
   makes them: 40 and up.  An icon is shown at 8 bpp, where 0 - 39 would be
   palette lookups, and a look's colours go into the palette, where 0 - 39
   shows black and 4 - 7 is blanking on HDMI.  */
#ifndef _FRUCTUS_CHOOSER_H
#define _FRUCTUS_CHOOSER_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define CHOOSER_SECTIONS     32
#define CHOOSER_SECTION_SIZE 0x20000ul
#define CHOOSER_SECTION(k)   ((uint32_t)(k) * CHOOSER_SECTION_SIZE)
#define CHOOSER_ENTRY(k)     CHOOSER_SECTION (k)
#define CHOOSER_ENTRY_SIZE   0x2000
#define CHOOSER_MEMORY(k)    (CHOOSER_SECTION (k) + 0x2000ul)
#define CHOOSER_STORAGE(k)   (CHOOSER_SECTION (k) + 0x12000ul)
#define CHOOSER_STORAGE_SIZE 0xe000u
#define CHOOSER_BULK(k)      CHOOSER_MEMORY (k)     /* a package of data's */
#define CHOOSER_BULK_SIZE    0x1e000ul
/* The same as fructus_spi_boot's page: the flash's address >> 16.  */
#define CHOOSER_PAGE(k)      (2 * (k))
#define CHOOSER_CRITICAL     0x80000ul  /* the first byte that may be lost */
#define CHOOSER_HOME         2          /* the chooser's own section */
#define CHOOSER_FIRST        6          /* the first of the other programs' */

/* Bitstream b's, 0 - 3: SB_WARMBOOT's number, and the header's address for it.  */
#define CHOOSER_BITSTREAM_SECTION(b) ((b) == 0 ? 0 : (b) == 3 ? 1 : (b) + 3)

/* THE UPDATER is bitstream 3 and section 3, by convention, its bitstream's
   name CHOOSER_UPDATER.  It has an entry like any program's; and Model B's
   J11 pins 3-4 start it at power-on, with no look at the entry, if its
   bitstream is there.  */
#define CHOOSER_UPDATER      "updater"
#define CHOOSER_UPDATER_SECTION 3

#define CHOOSER_MAGIC        "FRUCTUS\x1a" /* 8 bytes, no terminator */
#define CHOOSER_PROGRAM      1          /* an entry's kind: it can be started */
#define CHOOSER_DATA         2          /* the section is taken, no more */
#define CHOOSER_BITSTREAM    3          /* a bitstream, 1 - 3 */
#define CHOOSER_VERSION      1

#define CHOOSER_ICON_W       52
#define CHOOSER_ICON_H       39
#define CHOOSER_LOOKS        16
#define CHOOSER_STEPS        128
#define CHOOSER_NAME         10         /* a bitstream's name */
#define CHOOSER_FIELD        9          /* a text field under the icon */
#define CHOOSER_LINE         40         /* a line of the description */
#define CHOOSER_LINES        10
#define CHOOSER_QR_MAX       32         /* modules a side; version 3 is 29 */
#define CHOOSER_URL          64         /* the QR code's text, shown under it */

/* A LOOK of the sprite drawn over the icon: one 24 x 21 pattern at 2 bits a
   pixel, as display_set_pattern takes it - row r is pattern[3r .. 3r + 2], 8
   pixels a word, the leftmost in a word's low two bits.  Pixel value 0 is
   transparent, 1 and 2 are colour1 and colour2, and 3 is always white, an
   entry every icon shares.  About 7 icons are on screen and the sprites have
   15 palette entries, so each icon gets two, which the chooser rewrites when
   its sprite changes look.  128 bytes.  */
struct chooser_look {
  uint16_t pattern[63];
  uint8_t colour1, colour2;             /* direct colours, 0x20 and up */
};

/* A STEP of the sprite's timeline: show look `look` at (x, y), relative to
   the icon's top left and free to overhang it, for `frames` 60 Hz frames,
   then go on to the next step.  A look of CHOOSER_RESTART goes back to step
   0, and one at step 0 means the icon has no sprite.  A frames of 0 stays on
   the step for good, so a still sprite is one step.  4 bytes.  */
#define CHOOSER_RESTART  255
struct chooser_step {
  uint8_t look;                         /* 0 - 15, or CHOOSER_RESTART */
  int8_t  x, y;
  uint8_t frames;                       /* 1 - 255, or 0 for ever */
};

/* AN ENTRY.  Text is ASCII padded with spaces or NULs,
   with no terminator, so a field may use all 9 or 40 characters.  The QR
   code is its modules, not its URL, so the chooser needs no encoder: row r
   is qr[r][0 .. 3], bit 0 of qr[r][0] its leftmost module, 1 dark, with no
   quiet zone.  The chooser shows it with a font of 1 x 2 blocks, two rows a
   character, so 32 modules square is 32 x 16 characters.  8 KB.  */
struct chooser_entry {
  /* 0: what it is */
  char     magic[8];                    /* CHOOSER_MAGIC, or no package */
  /* Which it is: a number of the build's own, by which a running program
     finds its section, fructus/package.h.  The first 64 bits of its git
     commit's hash, as a rule.  */
  uint8_t  id[8];
  uint8_t  version;                     /* CHOOSER_VERSION */
  uint8_t  kind;                        /* CHOOSER_PROGRAM, _DATA or _BITSTREAM */
  uint8_t  qr_size;                     /* modules a side, 0 for no QR code */
  uint8_t  reserved0;
  /* The bitstream a program needs, or which one this is: its name, padded
     with NULs, all NULs for the chooser's own; and its version, the least
     that will do or the one it is.  */
  char     bitstream[CHOOSER_NAME];
  uint16_t bitstream_version;

  /* 32: under the icon */
  char     name[2][CHOOSER_FIELD];
  char     version_text[CHOOSER_FIELD];
  char     author[3][CHOOSER_FIELD];
  uint8_t  reserved1[128 - 32 - 6 * CHOOSER_FIELD];

  /* 128: the QR code, and the description shown for the entry selected */
  uint8_t  qr[CHOOSER_QR_MAX][CHOOSER_QR_MAX / 8];
  char     description[CHOOSER_LINES][CHOOSER_LINE];
  char     url[CHOOSER_URL];            /* the QR code's text, padded with
                                           spaces or zeros */
  uint8_t  reserved2[1024 - 256 - CHOOSER_LINES * CHOOSER_LINE - CHOOSER_URL];

  /* 1024: the icon, row by row, as 8 bpp shows it */
  uint8_t  icon[CHOOSER_ICON_H][CHOOSER_ICON_W];
  uint8_t  reserved3[4096 - 1024 - CHOOSER_ICON_H * CHOOSER_ICON_W];

  /* 4096: the sprite */
  struct chooser_step timeline[CHOOSER_STEPS];
  uint8_t  reserved4[1024 - CHOOSER_STEPS * 4];
  struct chooser_look looks[CHOOSER_LOOKS];
  uint8_t  reserved5[8192 - 5120 - CHOOSER_LOOKS * 128];
};

/* Each part where the comments say, and an entry exactly its slot: a
   mistake here is a compile error, on the processor and on the host.  */
#ifdef __cplusplus
#define CHOOSER_ASSERT(e) static_assert (e, #e)
#else
#define CHOOSER_ASSERT(e) _Static_assert (e, #e)
#endif
#define CHOOSER_AT(f, n) \
  CHOOSER_ASSERT (__builtin_offsetof (struct chooser_entry, f) == n)
CHOOSER_ASSERT (sizeof (struct chooser_look) == 128);
CHOOSER_ASSERT (sizeof (struct chooser_step) == 4);
CHOOSER_AT (magic, 0);
CHOOSER_AT (id, 8);
CHOOSER_AT (version, 16);
CHOOSER_AT (kind, 17);
CHOOSER_AT (qr_size, 18);
CHOOSER_AT (bitstream, 20);
CHOOSER_AT (bitstream_version, 30);
CHOOSER_AT (name, 32);
CHOOSER_AT (version_text, 50);
CHOOSER_AT (author, 59);
CHOOSER_AT (qr, 128);
CHOOSER_AT (description, 256);
CHOOSER_AT (url, 656);
CHOOSER_AT (icon, 1024);
CHOOSER_AT (timeline, 4096);
CHOOSER_AT (looks, 5120);
CHOOSER_ASSERT (sizeof (struct chooser_entry) == CHOOSER_ENTRY_SIZE);
#undef CHOOSER_AT
#undef CHOOSER_ASSERT

#ifdef __cplusplus
}
#endif

#endif
