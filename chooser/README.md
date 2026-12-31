# The chooser

The power-on program of bitstream 0 on both boards: Model A's `a-chooser`
build and Model B's `b-chooser`. It shows what is in the flash, a strip of
icons with a sprite each, and starts the one chosen. The boot button always
comes back to it, from any bitstream.

![The chooser on the simulator, with the updater and the four demo entries](screenshot.png)

```sh
just chooser-show            # the demo entries, in a window, on the simulator
just chooser a-chooser       # the same, with the bitstream: build/chooser-flash.bin for iceprog
just chooser b-chooser --slot 1 b-game   # Model B's, with b-game as bitstream 1
```

Left and right choose, Home and End go to the ends, and Enter starts. The keys
come from a USB keyboard, or from the UART as a VT100 sends them.

## An entry

The flash is 32 sections of 128 KB
([`crt/include/fructus/chooser.h`](../crt/include/fructus/chooser.h)): 0 is
the chooser's bitstream, 1 the updater's, 2 the chooser, 3 the updater, 4 and 5
are for other bitstreams and 6–31 for other programs. The first four are what
it takes to reach the updater, and only the updater writes them. A program has a
section to itself, so it is installed or replaced whole:

| Offset | Size | |
|---|---:|---|
| 0x00000 | 8 KB | its descriptor, `struct chooser_entry` |
| 0x02000 | 64 KB | the memory image |
| 0x12000 | 56 KB | storage, the program's own: fonts, levels, saves |

The section's first 8 bytes are a magic number, and the chooser looks for it at
the start of every section. [`tools/chooser-entry.mjs`](../tools/chooser-entry.mjs) makes an entry from a
JSON file and two pictures, and `tools/flash-image.mjs --entry` puts each one
in the next section, with its program:

```json
{
  "name":        ["Teletext", "viewer"],
  "version":     "0.1",
  "author":      ["Erik", "Corry"],
  "description": "Wrapped at 40 characters, ten lines at most.",
  "url":         "https://github.com/erikcorry/fructus",
  "icon":        "teletext.ppm",
  "looks":       "teletext-looks.ppm",
  "timeline":    [[0, 24, -16, 10], [1, 24, -16, 10], [2, 24, -16, 0]],
  "bitstream":   "game",
  "bitstream_version": 1,
  "program":     "../../build/teletext.bin",
  "data":        "fonts.bin"
}
```

`data`, up to 56 KB, is what the storage starts with; without it the storage
is erased. **The id** is 64 bits that say which build this is, usually the start of its
git commit's hash, and come right after the magic number. A program carries
its own id and looks for the section that has the same one, which is how it
finds its storage: `fructus_package_self()` in
[`crt/include/fructus/package.h`](../crt/include/fructus/package.h). So two
versions of a program can be installed side by side. The packager reads the id
from the program's image; for a program without one it takes `"id"` from the
JSON, or the current git commit.

**A package of data** has `data` and no `program`: up to 120 KB, after the
same 8 KB descriptor. It is for a program that needs more than its own
section, which finds it by its id. The chooser doesn't show it.

`entries/` has four demo entries, and the updater's.

### The text

- **Under the icon:**
  - the name, two lines of 9 characters;
  - the version, 9 characters;
  - the author, three lines of 9 characters.

  They're centred.
- **For the chosen entry:** the description, ten lines of 40 characters.

All text is ASCII.

### The QR code

The QR code comes from `url`, up to 53 bytes. It's encoded on the host by
[`tools/qr.mjs`](../tools/qr.mjs), so the chooser stores the modules, and the URL's text as
well, at offset 656, which it shows right-justified under the code.

### The pictures

Pictures are **PPM**, P6 or P3, which most paint programs can save.
Each pixel becomes the nearest of the display's 216 colours.

- **The icon** is 52 × 39.
- **The looks** are the sprite's appearances: up to 16 of 24 × 21, side by
  side in one picture.
  - Magenta (255 0 255) is transparent.
  - White is the colour every sprite shares.
  - A look may have **two other colours**, since seven sprites share the
    palette's fifteen sprite entries.

### The timeline

The timeline is up to 127 steps of `[look, x, y, frames]`:
- **`x` and `y`** are relative to the icon's top left, and may go past its
  edges.
- **`frames`** is how long the step lasts, in 60ths of a second. 0 holds the
  step for ever.

The timeline loops.

### The bitstream

`bitstream` names the hardware the program needs, and `bitstream_version` the
least version of it that will do, 1 if left out. Without a name the program
runs on the chooser's own bitstream.

A bitstream in section 1, 4 or 5 has the same 8 KB descriptor as a program, with
its own name and version in it, and its image follows at 0x2000. The chooser
looks through those three for the name, so it doesn't matter which one it is
in. If there is none, it says "Needs bitstream game 1" and doesn't start the
program.

The names and versions are `provides` in [`tools/builds.mjs`](../tools/builds.mjs): `game`,
`embedded` and `updater`, all at version 1. `a-game` and `b-game` are both
`game`, so a game is one package for both boards. The version goes up when a
build has something new that a program may need.

`tools/flash-image.mjs --slot N BUILD` installs a build as bitstream N: 1 and 2
are sections 4 and 5, and 3, the updater's, is section 1. It must be a
`warmboot` one, and warns about an entry whose bitstream is missing.

### As a file for the updater

[`tools/package.mjs`](../tools/package.mjs) makes a file from an entry, a bitstream or the chooser, and
Model B's updater installs it from a PC into the section named:

```
just packages                                       # the programs here, and empty.pkg
dfu-util -a 7 -D build/packages/teletext.pkg        # into section 7
dfu-util -a 7 -D build/packages/empty.pkg           # and wiped
```

Linux keeps the board to root until it has [`tools/udev/60-fructus.rules`](../tools/udev/60-fructus.rules), which
the `.deb` installs; by hand, copy it to `/etc/udev/rules.d/` and plug the board
in again. The files say that they are for the updater, USB's 1209:fc75, and
`dfu-util` sends them to nothing else.

A program installed over one of the same name keeps its storage, but for the
4 KB sectors that its own `data` covers.

## How it starts a program

A store to `spi_boot` (0x043e, `fructus_spi_boot` in
[`crt/include/fructus/spi.h`](../crt/include/fructus/spi.h)) reloads memory from the flash and resets
everything, as at power-up:
- **Which image:** it reads the 64 KB at the stored byte's page,
  `CHOOSER_PAGE(k)` = 2k for section k.
- **The display first:** a reset leaves the display's registers alone. So
  the chooser first puts back what it changed: B is shown, the palette and
  sprites are zeroed, and the font is at 0x6000.

For another bitstream it is a **warm boot** instead (`fructus_warm_boot`):
- **The record:** the chooser writes `{~page, page}` to word 0 of memory.
  Its own first word, which nothing runs again.
- **The store:** the word to `spi_boot` has the bitstream in bits 9:8.
  Bitstream 0's builds then reconfigure the FPGA with `SB_WARMBOOT`, and
  leave memory alone.
- **The other side:** the new bitstream's [`rtl/spiboot.sv`](../rtl/spiboot.sv), built `WARM`,
  reads the record before loading anything, and loads that page. Without a
  good record, for instance if the SPRAM lost it, it goes back to bitstream
  0, the chooser. Whether SPRAM keeps its contents through a warm boot is
  still to test on a board: [`ideas/warmboot.md`](../ideas/warmboot.md).

## On the simulator

`just chooser-show` runs it in a window, the keys as a USB keyboard, with
`fcc-run --tty`: a shell on the UART for the terminal entry. Until the
soft boot the chooser's own UART lines go to stderr and the shell's output
waits, so they aren't typed into the shell and echoed back as Enter.
`--keyboard` in place of `--tty` is the same without the shell.

`fcc-run` models the warm boot too, taking the memory to survive: an entry
for another bitstream starts its program as the board would, and
`--trace` says which page the record named.

## The screen

The screen is drawn whole into one 32 KB frame buffer:
- **The icon strip** is 39 lines of 640 bytes, about 24 KB. The lines
  overlap by 16 bytes, black at both ends, which frees 608 bytes.
- **The text** uses the 5-pixel font, so the 9-character fields fit under
  the icons.
- **The QR code** is 1 bpp background pixels 4 wide, one 20-byte row a
  module row, in grey (palette entry 251) at the bottom right.
- **The title** is the Fructus logo in the colour font: 2 bits a pixel, so
  its slanted edges are antialiased, in orange from colour-font set 4.
  Its 10 glyphs sit in the 5-pixel font's control codes, which nothing
  shows: a colour-font glyph row is `font + 128·y + 2c`, the 5-pixel font's
  `font + 128·y + c`, the same 128 bytes. [`logo.mjs`](logo.mjs) makes [`logo.h`](logo.h) from the
  letters, a 3 × 5 font of half-cell steps, slanted half a cell a row
  (`node chooser/logo.mjs --header chooser/logo.h --png logo.png` to change
  them and see the result). "Model A" is a 5-pixel text line below it.
- **The highlight:** every 5 seconds a yellow band, colour-font set 5,
  moves down the logo a line a frame. A line's colours are a pointer in its
  line table, and the buffer shown can't be written; so `redraw()` draws A
  and COPYs it to B, and during a pass `shine()` writes the hidden buffer's
  40 pointers, each to the orange colour line or the yellow one, and flips.

[`chooser.cc`](chooser.cc)'s header has the buffer's map, byte by byte.
