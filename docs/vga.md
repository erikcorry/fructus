# VGA output

## Frame buffers

Two 32 KB buffers, A and B, enough for a VT100 or teletext display. At any
moment each buffer has one owner, so the video never stalls the CPU:

- one buffer serves the display, and
- the other is either attached to the CPU or in **write-through** mode.

In write-through, the two buffers share an address bus. Every word the
display reads from its buffer is also written, at the same address, into the
write-through buffer.

### Double buffering

The CPU owns A and the display shows B. To publish a new image:

1. The CPU finishes drawing in A.
2. For one frame (16 ms, vsync to vsync) the display shows A, and B is in
   write-through. A is complete, so what is shown is correct.
3. The display goes back to B, which now shows the same image. The CPU owns
   A again.

A always holds the latest image, so the CPU draws incrementally (scroll a
line, change a character). A plain page flip would hand back an image two
frames old.

The CPU cannot use A during the copy frame.

### Why one frame's reads are enough

The copy writes only the addresses the display fetched. Unused glyphs,
off-screen memory and the CPU's own data in B are left stale. That is enough
because B is only ever read by the display. Showing the same bytes, it
fetches the same addresses it fetched during the copy.

This holds only if **the set of addresses fetched depends on the buffer
contents and nothing else.** Anything else that changes the fetch pattern
while B is on screen reads addresses that were never copied:

| feature | rule |
|---|---|
| blink (VT100 blink, teletext flash) | always fetch the glyph; blank it after the fetch |
| teletext conceal/reveal | always fetch; hide on output |
| cursor | an overlay after the fetch, never a substituted character code |
| scroll offset, start address, mode, the `font` register | change only while A is shown, then copy again |

Every visual effect is a mask applied after the fetch, never a change to what
is fetched. Teletext double height is safe: it depends only on control codes
in the buffer.

### On an iCE40 UP5K

Each buffer can be one SPRAM block (16K × 16 = 32 KB, single ported); the
UP5K has four. SPRAM reads are registered, so the data comes a cycle after
its address: the write-through address into B is the display's read address
delayed one clock.

SPRAM is static: no refresh. But unlike EBR it is not loaded by the
bitstream, and comes up holding garbage, so the CPU writes the line tables
and font before the display is enabled. Its `STANDBY`, `SLEEP` and
`POWEROFF` inputs are tied inactive; `POWEROFF` loses the contents.

## Line tables

The top 4 KB of each frame buffer holds four 480-entry arrays of 16-bit
entries, one entry per scan line:

| address | array | entry |
|---|---|---|
| 0x7000 | `character_data` | pointer to the line's character codes |
| 0x7400 | `character_color` | pointer to the line's foreground colours |
| 0x7800 | `background_color` | pointer to the line's background pixels, even; bit 0 turns the text off |
| 0x7c00 | `graphics_mode` | the line's [mode word](#mode-word) |

At the top, the tables are at the top of the CPU's map too, 0xf000–0xffff,
in BLIT and WRITETHRU modes, and everything below them is one linear area.

**Every pointer's bit 15 is the inverse of a bit of the line's [fine
scroll](#fine-scroll).** They are byte addresses in the 32 KB buffer, and
the CPU's own addresses of the buffer, 0x8000–0xffff, have bit 15 set, so
written in that form they find the same bytes and mean no scroll.
The text generator's two are the lower pair, so without it everything below
0x7800 is free.

In BLIT and WRITETHRU modes the tables' stores go to the buffer alone, so
`graphics_mode` for lines 488–511, at 0xffd0–0xffff, never touches the
[exception vectors](#the-whole-system-on-a-up5k) in the CPU's own RAM there.

At the start of scan line n the GPU reads the four entries for line n, 8
bytes in all. Every line therefore has its own mode, font row and data
location, set by the table and not by interrupts: the Elite split-screen
trick, systematized. Scrolling rewrites pointers and moves no text.

A text line is 80 character codes and 80 foreground colours, one of each per
8-pixel cell. A foreground colour is one byte in the [8-bit pixel
format](#8-bit-pixel-format): 0–215 are direct colours, 0 being black, and
216–255 select a palette entry.

**16-pixel fonts**: a mode bit gives the text generator 40 columns of
16-pixel cells, each glyph row a 16-bit word, so each line is 40 codes and 40
colours. That is teletext's 40 columns at twice its horizontal resolution,
and a 320-wide tile mode for games. It replaces doubling 8-pixel glyphs,
which it costs 24 LUTs and 15 flops more than, 25 logic cells in the whole
system and no measurable clock (the `font` register's cost is separate, see
[Fonts](#fonts)): a program that wants the
coarser look stores its font 8 pixels wide and doubles it as it copies it
into the buffer, which is not short of room when the screen is text.

**Colour fonts** (mode bits 15–14 `11`): 80 columns of 8-pixel cells, each
glyph row a 16-bit word of two bits a pixel, so three foreground colours and
transparent. Pixel n is bits 8 + n and n of the row: the low byte is a plane
laid out as an 8-pixel font's row and the high byte a second plane. Pixel 0
is transparent, and 1, 2 and 3 show entries 1, 2 and 3 of the cell's
**colour-font set**: the cell's colour byte's low six bits pick one of 64
sets of four entries in the palette's upper half, entry 256 + 4s + p
(`DISPLAY_FONT_SET`), so a colour font never shares entries with a pixel
byte. Sets 0–3 are also the [sprites'](#sprites) colours; the colour byte's
top two bits are reserved. An ordinary 8-pixel font with zero high bytes
shows in its set's entry 1.
The rows are at the 16-pixel font's addresses, so a 256-glyph colour font of
16 rows is 8 KB. It costs the text generator 12 LUTs, 7 carry cells and 2
flops, no logic cells in the whole system once packed (4504 before, 4503
after) and no measurable clock (29.88 MHz median before, 29.63 after, over 16
seeds whose critical paths are all in the processor).

**Text off**: bit 0 of a line's `background_color` pointer, which the
background ignores since it reads words, makes the fg/bg mux always take the
background. Pointing `character_data` at a line of spaces shows the same
picture, as long as glyph 32 is blank in the rows used, but it needs the font
and the character tables in memory. With the bit they are free for pixels,
which is what lets 320×240 at 3 bpp fit, and it is in the one table such a
picture keeps: the character tables are pixels then, so a flag in them would
be too.

### Fine scroll

A line can start 0–7 columns into its text and background, which move
together; the sprites stay in screen coordinates. Moving by whole cells or
background words is the pointers' job, and the fine scroll is the rest, so
it reaches every column wherever a cell and a background word each span
at most 8 columns: 8-pixel or colour-font text, over 2 bpp at width 1, 4
bpp at width 1 or 2, or 8 bpp at widths up to 4 - the layouts of tile-based
games. A 16-pixel cell, or a word of 1 bpp, of 2 bpp at width 2 or of 3
bpp, spans more, and only 8 of each step's columns are reachable: half of
them for 16.

The scroll s is 3 bits, the inverse of bit 15 of the line's
`background_color` (bit 0), `character_data` (bit 1) and `character_color`
(bit 2) entries - the only spare bits in the tables - so pointers in the
CPU's form mean s = 0. `DISPLAY_SCROLL (p, s, i)` in [`fructus/display.h`](../crt/include/fructus/display.h)
makes the entry.

**With the text off there is no fine scroll**: all three bits are ignored
and s is 0. The text tables may be pixels then - a 320×240 3 bpp picture
runs through them - so their bits cannot mean anything, and the one bit left,
the background pointer's, would not place 3 bpp's 5-pixel words finely
anyway. The text-off bit comes with the background pointer, the first of
the line's words, and clears each scroll bit as it arrives.

Both generators start s cycles before column 0 and end with it, so their
reads keep their even and odd cycles, and what they make for the first s
columns lands in the back porch, where `visible` blacks it out: column x
shows their column x + s. With s not 0 the line ends partway through a cell,
which the text generator finishes anyway - its glyph and colour reads follow
the code's read by flops, not by `active`. That and the scroll cost 10
LUTs, 3 carry cells and 9 flops in the display, 33 logic cells in the whole
system (4503 to 4536) and no measurable clock: 29.59 MHz median over 16
seeds against 29.63, best 30.77 against 30.66, the display never on the
critical path.

For VT100, 30 text rows of 16 lines: `character_data` holds 16 copies of a
pointer to the first row's 80 bytes, then 16 copies of a pointer to the
second row's, and so on.

### Mode word

Each `graphics_mode` entry is 16 bits, all of them spoken for:

| bits | field | |
|---|---|---|
| 7–0 | `font_line` | the font window, see [Fonts](#fonts) |
| 10–8 | depth | the background's depth and palette range, see [Background](#background) |
| 13–11 | pixel width − 1 | background pixels 1 to 8 columns wide |
| 15–14 | text | `00` 80 columns of 8-pixel cells; `01` 40 columns of 16-pixel cells, a 16-bit word per glyph row; `10` 128 columns of 5-pixel cells, the low five bits of an 8-pixel font; `11` 80 columns of 8-pixel cells in a colour font, a 16-bit word per glyph row, two bits a pixel |

`font_line` is the low byte, so the CPU can change it with a byte store.

One depth code, `111`, is spare. No "no background" mode is needed: 1 bpp at
width 8 is 80 pixels, so one 10-byte line of zeros serves every line that
wants a plain background, in palette entry 248 (or 250).

### Fonts

Glyphs are 8 pixels wide, one byte per glyph row, or with the mode word's
16-pixel font 16 pixels wide, one aligned 16-bit word per glyph row. A row's
bit 0 is its leftmost pixel, as it is for background pixels and sprite
patterns, and a word is stored little-endian, as the CPU stores it, so pixel
n of a 16-pixel row is bit n of the word and bit n mod 8 of byte n / 8. Font
files such as BDF put the leftmost pixel in the top bit, so a font converted
from one has each row's bits reversed. The font area starts at
the address in the `font` [register](#registers), whose bit 15 is ignored
like every pointer's, so the CPU's own address of the buffer works there too.
A 16-pixel font must start at an even address, since its rows are aligned
words. Its size depends on the glyph width, count and height, typically 4 KB
for 8-pixel glyphs. It comes up as 0x6000, the 4 KB below the line tables.
Call the start F.

At the start of each line the GPU sets

```
font_base = font + (font_line << 6)          8-pixel font
font_base = font + (font_line << 7)          16-pixel font
```

and each character code c then fetches its row from `font_base + c`, or with
the 16-pixel font from the word at `font_base + 2c`. So `font_line` counts
64-byte steps for an 8-pixel font and 128-byte steps for a 16-pixel one,
whose rows are twice as long, and the same `font_line` serves a font of
either width. The font is stored row-major, row 0 of every glyph, then row 1
of every glyph, so `font_line` steps by the glyph count divided by 64 for
each glyph row:

| font | `font_line` for glyph row r | 8 pixels, 16 rows | 16 pixels, 16 rows |
|---|---|---|---|
| 256 glyphs | 4r (up to 64 rows) | 4 KB | 8 KB |
| 128 glyphs | 2r | 2 KB | 4 KB |
| ASCII 32–127 | 2r, as 128 glyphs | 2 KB | 4 KB |
| 64 glyphs | r | 1 KB | 2 KB |

A 96-glyph ASCII row is not a whole number of steps, so ASCII takes a
128-glyph font's room. The width costs one mux of nine bits on the add.

Games can use the same mechanism for tiles: a 32×32 tile is 4 code points
wide, and a 256-glyph font of 32 rows holds 64 of them.

Because the row comes from the table, some effects are just table contents:

- **Double height:** repeat each `font_line` twice.
- **Smooth scroll:** start the top text row part-way into its glyph.
- **Mixed fonts:** different areas of the screen point at different fonts.

`font_line` is a byte, so an 8-pixel font area ends at most 255 × 64 + 255
bytes past F, just under 16.6 KB, and a 16-pixel one reaches the whole
buffer; addresses past its end wrap to its start. `font_line`'s low six bits
are zero, so the per-line add is nine bits wide and `font`'s low six bits
pass straight through it, with no adder. They are paid for one step later,
in the glyph address: `font_base + c` must now add the code to them, carries
and all, where a font on a 64-byte boundary left them zero and the code
passed through. Letting the font start anywhere costs 12 LUTs, 6 carry cells
and 12 flops, 24 logic cells in the whole system, and no measurable clock.

### Background

A glyph pixel that is not 0 shows the cell's foreground colour; a 0 shows the
background pixel from the line's `background_color` data: 640 screen pixels
at 1, 2, 3, 4 or 8 bits per pixel, each pixel 1 to 8 screen pixels wide, but
**3 bpp only at even widths** (see [Memory cycles](#memory-cycles)). The
pointer is even: its bit 0 turns the text off.

An 8-bit pixel is a byte in the [8-bit pixel format](#8-bit-pixel-format).
Fewer bits select a palette entry, with a fixed prefix per depth so that no
two depths overlap and no addition is needed:

| code | bpp | palette index | entries | pixels per word | bytes per line (width 1) |
|---|---|---|---|---|---|
| `000` | 1 | `1111100p` | 248–249 | 16 | 80 |
| `001` | 1 | `1111101p` | 250–251 | 16 | 80 |
| `010` | 2 | `111100pp` | 240–243 | 8 | 160 |
| `011` | 2 | `111101pp` | 244–247 | 8 | 160 |
| `100` | 3 | `11011ppp` | 216–223 | 5, bit 15 unused | 256 |
| `101` | 4 | `1110pppp` | 224–239 | 4 | 320 |
| `110` | 8 | the byte itself | any | 2 | 640 |
| `111` | spare | | | | |

Code bit 0 picks the variant at 1 and 2 bpp. The index is the pixel ORed
into a fixed value per code, so no addition is needed.

**The two variants double-buffer the palette.** A band of lines at 1 or 2
bpp can use one set of entries while the CPU rewrites the other, and the
line table switches sets at an exact line. The CPU's deadline is the height
of the band, not one line's horizontal blanking. The status register's
current line is enough to know when a band has begun. No two depths share
an entry, and 252–255 are reached only by a foreground or 8 bpp byte.

A low-depth pixel so becomes a pixel-format byte of 216 or more, and every
depth goes down one path from there. Wider pixels divide the byte count: a
text mode is 8 bits per pixel, 8 wide, so 80 bytes per line, one background
colour per cell. Width 3 gives 213 pixels and leaves the last screen column
over.

A retro game can run at 320×240, 2 bits per pixel, width 2, with each
`background_color` pointer repeated for two lines: 160 bytes × 240 lines =
19,200 bytes.

At 3 bpp, width 2, a line is 64 words, 128 bytes, and 240 lines are 30,720.
With the text generator running that leaves room for 224 lines (28 KB after
the 4 KB of tables). Without it, `character_data`, `character_color` and the
font are not needed, and everything below 0x7800 is exactly 30,720 bytes:
320×240 in 8 colours. A full 640×480 in 8 colours would be 120 KB.

### Unpacking

Pixels are stored least significant bits first, so pixel 0 is the low bits of
its word, matching the little-endian byte order of 8 bpp.

```
width counter   0 .. w-1       steps every pixel clock
pixel counter   0 .. ppw-1     steps when the width counter wraps
shift register  16 bits        shifts right by bpp when the pixel counter
                               steps, loads the next word when it wraps
pixel           the low bpp bits of the shift register
```

3 bpp is not a special case: 5 pixels per word, and bit 15 is dropped when
the next word loads.

[`rtl/video/background.sv`](../rtl/video/background.sv) implements this: 143 LUT4s and 66 flops by yosys,
about 3% of a UP5K. Its output reaches `pixel` a parameter `LATENCY`
cycles after the column, at least 4. The display's `LATENCY` is 8, and the
background makes up the difference by **running late** - delaying `active`
by 4 cycles, 4 flops, instead of delaying its byte, 8 flops a cycle. The
shift must be even so its reads stay on odd cycles, which is why the text
generator was made to take 8 cycles rather than 9. The line's pointer, depth
and width come straight from the table words as they arrive.
[`tests/background-check.mjs`](../tests/background-check.mjs) checks every column of every depth code and
supported width against a reference built from this section.

### Memory cycles

Counting x from column 0, even cycles belong to the text generator and odd
cycles to the background generator - except with 5-pixel cells, see [Text
generator](#text-generator).

The text generator reads bytes: a character code, a foreground colour and a
glyph byte per 8-pixel cell, 3 of its 4 cycles. So `character_data` and
`character_color` may start at any address, odd or even.

The background generator reads 16-bit words. It has to: 8 bpp at width 1 is
one word every two pixels, all of the odd cycles. Its reads are **a fixed
schedule, with no FIFO**. A word arrives the cycle after its read, as from
an SPRAM:

- word 0 is read at x = 1 and goes into the shift register at the end of
  x = 2, so the shift register runs three cycles behind the columns;
- every later word is read two shift-register cycles before its first pixel,
  and lands in the shift register just as the last word's last pixel ends.

That read falls on an odd cycle only if a word lasts an even number of
cycles, pixels per word × width. 16, 8, 4 and 2 pixels always do; 5 pixels,
at 3 bpp, do only at even widths, which is why 3 bpp is restricted to them.
Holding a word for a cycle would lift the restriction for about 35 logic
cells, but no BBC mode or terminal needs 3 bpp at an odd width.

A `background_color` pointer is even: its bit 0 is the [text
off](#line-tables). (An odd one was supported for a while by dropping the
first word's low byte as it loaded; it and a FIFO were taken out as more
hardware than they were worth.)

### Text generator

[`rtl/video/foreground.sv`](../rtl/video/foreground.sv) makes the glyph bit and foreground colour for each
column, from three byte reads per cell on the even cycles. At the cell's
phase, x mod 8 (x mod 16 with the 16-pixel font):

| phase | |
|---|---|
| 0 | read the character code, `character_data`++ |
| 1 | the glyph row's address: `font` + (`font_line` << 6) + code, or `font` + (`font_line` << 7) + 2 code with the 16-pixel or colour font |
| 2 | read the glyph row |
| 4 | read the foreground colour, `character_color`++ |
| 6 | glyph and colour move to the output stage |

Phase 6's memory cycle is spare. A 16-pixel row is one aligned word, read in
the same slot as a byte: its address is 2 code past the font base, so the
byte lane hands over its low byte. The glyph registers are 16 bits and always
take the word's high byte above the lane's byte, so a 16-pixel row arrives
whole and an 8-pixel one arrives as its byte with eight bits above it never
shown. The one mux the 16-pixel font adds is the code's place in
the address. Mode bit 14 is that choice for the colour font too, whose cells
otherwise run on the 8-pixel schedule.

**The colour font's planes** cost no shifter. The glyph register shifts once
a column as in the other modes, and the high plane is read at bit 8 beside
the low one at bit 0; it would reach the low byte only after the cell's
eight columns. The pixel's two bits make the add, `color` + p − 1 for p ≠ 0,
in the output stage, which has a cycle to itself.

**5-pixel cells** (mode bits 15–14 `10`) show the low five bits of each
row of an ordinary 8-pixel font, at the 8-pixel font's addresses, so 128
columns: 5×8 fonts such as Tommy Thorn's Spleentt are stored with their
glyphs left-aligned, in bits 0–4 of the byte. Three reads do not fit in a
cell's even cycles, so these cells read on odd ones too, at x mod 5:

| phase | |
|---|---|
| 1 | read the character code, `character_data`++ |
| 2 | the glyph row's address, as for 8-pixel cells |
| 3 | read the glyph row |
| 4 | read the foreground colour, `character_color`++ |
| 6 (the next cell's 1) | glyph and colour move to the output stage |

That is x mod 10 = 1, 3, 4, 6, 8 and 9, leaving the background 5 and 7. The
background reads a word every pixels-per-word × width columns, first at
column 5 (column 1 of its own count, which runs 4 late at `LATENCY` 8), so
its reads miss the text's only when that period is a multiple of 10:

| background | widths with 5-pixel text |
|---|---|
| 1, 2, 4, 8 bpp | 5 only |
| 3 bpp | 2, 4, 6, 8 - all of its widths |

8 bpp at width 5 is one background byte per cell. With any other background
the two share cycles, the text gets the port, and the background's pixels
are undefined. Moving the code read to phase 1 rather than 0 is what leaves
column 5 free, and costs no latency: the colour still arrives at phase 5.

**Every cell width moves at phase 6**, the first cycle after the colour
arrives, so a cell is shown from 7 cycles after its first column either way
and the latency does not depend on the mode: a 16-pixel cell is still showing
its last columns while the next cell's reads happen, so the next glyph and
colour wait in their own registers. With the output register the text
generator's latency is 8, and the display's `LATENCY` is 8.

The glyph address is added in the one cycle between the code arriving and
the glyph read, from the memory's output. That is not the slowest path:
nextpnr puts the text generator behind a real SPRAM at about 50 MHz, twice
the pixel clock, limited by the read-address mux into the SPRAM. Reading the
colour before the glyph would give the add more time but gain nothing, and
adding into the address mux instead would lengthen that slowest path.

That mux is now chosen by the schedule rather than by the reads: the pointer
by two flops, `sel`, and the generator by `active` or a flop `near` (active
in the last four cycles) and a flop, `own`, both set
a cycle ahead from the next column's phase - for 8 and 16 pixels its bits 2:1
and its even-ness - with the tables in the blanking and the background
otherwise. Choosing it
by which read was happening gave the same address, but it put the width
mux, the phase compares and the background's `bits_left` compares in front of
the SPRAM, about ten LUTs from the timing counters. In the whole system, with
the CPU's 64 KB and write-only frame buffers, that path sometimes set the
clock. After the change, no seed out of eight put the display on the critical
path.

187 LUT4s, 51 carry cells and 142 flops by yosys 0.70+176 `synth_ice40`;
5-pixel cells cost 8 LUT4s, 1 carry and 11 flops of that, 32 logic cells in
the whole system, and no measurable clock (29.52 MHz median over 8 seeds
against 29.50, the display never on the critical path). After a read, the
next step - the glyph address, taking the glyph and colour, the move - is
timed by a flop of that read, not by a phase compare, which is what makes the
three widths share one datapath.

A line may end anywhere in a cell, as one with [fine scroll](#fine-scroll)
does: a cell whose first column is active is finished, its glyph and colour
reads following its code's by flops, 2 and 4 cycles later or 2 and 3 at 5
pixels, and the generator keeps its turn at the port for the 4 cycles after
`active` that they can take.

[`tests/foreground-check.mjs`](../tests/foreground-check.mjs) checks every column at all three widths, the
colour font, and with text off, pointers of either parity, lines ending
anywhere in a cell, and that no read
lands on the background's cycles, against a reference built from this
section.

### Pixel path

```
glyph pixel p ≠ 0 ? foreground byte (colour font: 256 + 4 set + p) : background byte
  → palette: 0–215 the byte itself, 216 and up an entry
  → decode to the red, green and blue pin encodings
  → IO flops → DACs
```

Foreground and background are chosen before the palette, so there is one
palette read per pixel: the EBR's read port serves the display and its write
port stays free for the CPU, which can change entries mid-frame.

Every byte goes through the palette's EBR, in fact, not only those of 216
and up: see [8-bit pixel format](#8-bit-pixel-format).

### Top level

[`rtl/video/video.sv`](../rtl/video/video.sv) joins the timing, the line tables, both generators, the
palette and the decode:

- **The line tables are read as the front porch ends**: line n's four
  entries are the words at n, 0x200 + n, 0x400 + n and 0x600 + n, on the
  first four cycles after the front porch, and **each generator takes its
  fields from a word the cycle it arrives** - there is no copy of the
  tables. The generators start up to 7 cycles early for the [fine
  scroll](#fine-scroll), found from the timing's countdown the cycle
  before, after the last table word. So SYNC and back porch together must
  be at least 13 cycles, the back porch alone at least 8, and the front
  porch at least 6, for the background, running 4 cycles late, to finish
  its reads before the table reads begin. All were found by testing: 12, 7
  and 5 fail.
- **The pins show column x at LATENCY + 2**: one cycle for the palette read,
  with the direct byte delayed alongside it, and one for the output
  register. HSYNC, VSYNC and visible are delayed to match, and the pins are
  0 when visible is not set.
- **A palette entry of 216–255** decodes to black.

**The CPU and the display share one clock**, the 25.175 MHz pixel clock
(25.125 from the PLL); the CPU's own limit is about 30 MHz. So a register the
CPU writes is read by the display with no synchroniser, and a block RAM's
separate read and write clocks are not needed. The display itself runs at
about 50 MHz behind a real SPRAM. An 800×600 mode would want a 40 MHz pixel
clock - within the display's reach, with 1,056-cycle lines for the sprites
and 800 columns inside the line buffer - but past the CPU's, which would
then need a clock of its own, and only 512 of its lines could have table
entries.

The whole display, sprites included, is 711 LUT4s and 8 block RAMs (the
palette, and the sprites' seven) by yosys; by module, 676 LUT4s and 345
flops. With the sprite engine a line must be at least 705 cycles.

### The whole system on a UP5K

[`tools/fpga-system.sv`](../tools/fpga-system.sv) puts the CPU, its 64 KB in two SPRAMs, the display and
both frame buffers on one part: about 3,300 logic cells (63%), 10 of 30 block
RAMs, all 4 SPRAMs, and one of the 8 DSP multipliers, for `mul`. It places at
27.7 MHz (`just speed-system`, medians of sixteen seeds, 26.9 to 29.1), and
every seed clears the 25.175 MHz pixel clock. The CPU alone with 64 KB places
at 29.2, and alone with 32 KB at 30.8. Built without blit mode the system
places at 27.9, so blit mode costs it little. That result depends on four
rules:

- **Nothing combinational joins the CPU's address to the frame buffers.**
  The UP5K's SPRAMs are two pairs at opposite corners of the die, so a CPU
  that addresses or reads a frame buffer in the same cycle has its
  read-to-address path cross the die twice. Wired that way, the first
  harness placed at 23 MHz. That loss was the frame buffers, not the split
  of the CPU's 64 KB over two SPRAMs, which costs about 1.4 MHz on its own.
  So register and frame buffer writes land a cycle late, out of flops, and
  the CPU reads a frame buffer only in blit mode, a cycle late (see
  [`rtl/cpu.sv`](../rtl/cpu.sv)).
- **The SPRAMs are pinned** by [`tools/fpga-system.py`](../tools/fpga-system.py): the CPU's pair on one
  side, the frame buffers on the other. The CPU and the display were pinned
  into regions beside them too, once worth about 1.7 MHz: left to itself the
  placer put the CPU's read mux between the two pairs. What pulled it there
  was logic the system decoded from the CPU's address - the SPRAMs' write
  enables and the I/O registers' read - which the placer timed through the
  fetch's arms of the address mux. Decoded from the CPU's flops instead
  (`mem_whi`, `mem_rmar`), the regions bought nothing, and they are gone.
- **The display chooses its read address by schedule** (see
  [Text generator](#text-generator)). Before that change, its own address
  path sometimes set the clock of the whole system.
- **The CPU is synthesised as a hierarchy of its own** (`keep_hierarchy` in
  [`tools/fpga-system.sv`](../tools/fpga-system.sv)). Flattened into the system, yosys mapped the CPU's
  decode deeper than it maps the CPU alone - ten or eleven cells from the
  SPRAM to an operand flop instead of seven - and the system placed at 24.4
  MHz, below the pixel clock.

**The mode** is the control register at 0x0480. Bit 3 is the late bit (see
[Registers](#registers)), bit 2 says which buffer the display shows, and bits
1:0 what happens to the other one:

| bits 1:0 | the buffer not shown |
|---|---|
| 0 CPU | untouched: the CPU's data above 0x8000 is its own RAM |
| 1 COPY | written with every word the display reads, only while A is shown |
| 2 BLIT | the CPU's data above 0x8000 |
| 3 WRITETHRU | written with every CPU write above 0x8000, which no longer goes to the CPU's own RAM |

So A and B are used alike: a program may bring each up from its state two
frames ago in software and never copy, or keep A as its latest image and
copy it to B, as in [Double buffering](#double-buffering). COPY runs only
from A to B, since either buffer can be the one kept latest; the other
direction would cost 45 logic cells.

- **COPY** publishes A to B. The shown buffer and the copy change only
  during vertical sync, so the copy is always of whole frames; holding COPY
  for two frame times is sure to cover one. CPU writes to a buffer being
  shown or copied into are dropped, so after a change of buffer, or after
  COPY, BLIT and WRITETHRU wait for the next vertical sync.
- **BLIT** makes the CPU the blitter. Loads and stores above 0x8000 go to the
  buffer not shown, but instruction fetches do not. So the exception vectors
  at the top of memory are safe in every mode: each is a jump the CPU fetches
  and executes, not an address it loads, and entering an exception reads no
  memory at all. A handler does inherit the mode, though, so its own loads and
  stores above 0x8000 go to the buffer. `ld`, `ld8` and `ldm` cost a cycle
  more, and the CPU has separate microcode routines for them. Code running in
  this mode keeps its data, constants and stack below 0x8000: a `pop` there
  reads the CPU's own memory while a `push` writes the buffer, and nothing
  checks.
  Without `` `define FRUCTUS_BLIT `` the CPU is built exactly as before.
- **WRITETHRU** suits drawing that never reads back. Stores above 0x8000 go
  to the buffer not shown and nowhere else; loads there still read the CPU's
  own RAM at full speed. So that half of the CPU's memory is read-only: code
  and constants may live there, but data and the stack belong below 0x8000.
  A `pop` above 0x8000 pops what was there before.

**No RAM pays for read-during-write.** A read and a write of one word in
the same cycle give the block RAM undefined data. Written plainly, the RTL
promises the old value, and yosys keeps that promise with registers and
comparators on every RAM the CPU writes - 111 LUT4s and 138 flops for the
palette and the sprites' RAMs. `(* no_rw_check *)` drops the promise: a CPU
write in the cycle the display reads the same entry gives one wrong pixel,
or one sprite drawn wrong for a line. Software already avoids writing those
at the wrong moment, since that tears. [`tests/video-check.mjs`](../tests/video-check.mjs) runs whole frames from random
line tables, a random palette and sixteen random sprites, at the minimum
porches (with a 704-column picture, for the sprites' 705-cycle line) and at
standard VGA's, and compares every cycle's syncs and pins with a reference
built from this document.

### Sprites

[`rtl/video/sprites.sv`](../rtl/video/sprites.sv): sixteen 24×21 sprites at 2 bits per pixel, in the
manner of the VIC-II but twice as many and at full horizontal resolution.
Pixel value 0 is transparent and 1–3 take the sprite's three colours, each
1–15 for palette entry 256 + c (a colour of 0 is transparent too). Entries
257–271 are in the upper half: no pixel byte reaches them, so sprites share
no entries with text or background, only with colour-font sets 0–3. The
sprite is chosen in front of them as the palette is addressed:

```
sprite pixel c ≠ 0 ? entry 256 + c : colour-font pixel p ≠ 0 ? 256 + 4 set + p :
glyph pixel p ≠ 0 ? foreground : background
```

Sprite 0 is in front of sprite 1 and so on. **Sprite 0 is the mouse
pointer**: [`crt/pointer.c`](../crt/pointer.c), [`fructus/pointer.h`](../crt/include/fructus/pointer.h), keeps its x and y and copies
them to sprite 0 in the vertical blank, or later if the beam is clear of it, so
the pointer never tears.

- **Two line buffers.** During each line the engine builds the next line's
  sprites in one while the display reads the other, and they swap at the
  horizontal wrap. A buffer is 1024 4-bit pixels in one block RAM, written 16
  bits at a time with a nibble mask and read a word at a time. Screen column
  c is buffer pixel c + 48, so a sprite slides off either edge.
- **The whole building buffer is cleared** at the start of each line, 4
  pixels a write, not just the part the display reads, so no sprite pixel
  outlives its line whatever the visible area does.
- **Sprites are drawn 15 first and 0 last**, writing only colours that are
  not 0, which puts the lower numbers in front without reading the buffer.
- **Every sprite has a fixed 28-cycle slot**, shown or not, so its
  attributes are read on fixed cycles: sprite s's words 0, 1 and 2 at
  257 + 28·(15 − s) + {0, 1, 2} cycles after the horizontal wrap of the line
  before the one they draw. A sprite is drawn at most once on a line, so it
  can be reused only lower down the screen, as on the VIC-II: during line
  n, a write before sprite s's slot is drawn on line n + 1, and one after it
  from line n + 2. A multiplexer moves a sprite as soon as the slot for its
  last line has passed.
- **Double height, not double width.** Doubling vertically halves the row
  and costs no time. Doubling horizontally would double the pixel writes, and
  sixteen doubled sprites don't fit in a line.

The engine's line, from the cycle after the horizontal wrap: 256 cycles of
clearing, then sixteen slots of 28, **704 cycles, so a line must be at least
705** (standard lines are 800). In a slot, attribute words are read at 0, 1
and 2, pattern words at 3, 11 and 19, each on the cycle of the last word's
last pixel, and pixel j of word w is written at 4 + 8w + j.

Attributes, four 16-bit words per sprite at 4s:

| word | bits |
|---|---|
| 0 | x + 48 [9:0], double height [10], pattern [14:11] |
| 1 | y + 42 [9:0] |
| 2 | colour 1 [3:0], colour 2 [7:4], colour 3 [11:8] |
| 3 | unused |

Sixteen patterns of 64 words: row r is words 3r to 3r + 2, eight pixels to
a word, pixel 0 in the low two bits; word 63 is unused. The pattern index is
the VIC-II's sprite pointer: sprites can share a pattern in different
colours, a sprite animates by changing one field, and a sprite reused lower
down the screen changes its image with one write where rewriting the bitmap
would take 63.

**A colour of 0 is transparent, and the test for it comes after the 2-bit
value becomes a colour**, so a pixel whose colour is 0 is not written and
whatever is beneath it stays. One bitmap therefore holds two monochrome
images: value 1 is the first image, value 2 the second, value 3 both. The
colours (c₁, 0, c₃) show the first and (0, c₂, c₃) the second, one attribute
write apart.

211 LUT4s, 87 flops and 7 block RAMs: attributes 1, patterns 4, line
buffers 2. None of it is in a frame buffer, so sprites move without reading
buffer memory and the write-through copy is unaffected.

The CPU reaches 2 KB of patterns and 128 bytes of attributes, more than the
256-byte I/O page, through an address register and an auto-incrementing data
register for each (see [Registers](#registers)).

### Timing

The GPU's reads are completely predictable, so it can fetch as far ahead as
it likes, and there is no timing pressure on the table reads, the
`font_base + c` add or the glyph fetch. The pipelines are padded so that the
background, the font/foreground and the syncs reach the fg/bg mux and the
pins in the same cycle.

PADDING IS NOT FREE ON AN iCE40. A logic cell's flop takes its D input only
from the cell's own LUT, so a flop that registers real logic shares that
cell for nothing, but a flop that only delays another flop takes a whole
cell, its LUT passing the bit through. There is no shift-register
primitive like Xilinx's SRL16. A stage costs a cell per bit: 8 for the
pixel byte, about 3 for HSYNC, VSYNC and `visible`. Cheap - ten stages are
about 2% of a UP5K - and cheaper still because the last stage goes in the
`SB_IO` output flops, which are not logic cells, and because a pipeline can
start its fetch earlier instead of delaying its result.

The worst case is 80-column text over an 8 bpp, width 1 background. Every 16
pixels need 8 background words, 1 word of two character codes, 1 word of two
foreground colours and 2 glyph bytes: 12 reads in 16 pixel clocks. The four
table reads at the start of a line fall in the 160 clocks of horizontal
blanking.

## 8-bit pixel format

```
 7       3 2 1 0
┌─────────┬─┬─┬─┐
│    k    │r│g│b│
└─────────┴─┴─┴─┘
```

- **0–215**: direct colour, 6 levels each of red, green and blue. Each level
  is `2q + h`, with q 0–2 and h its low bit, and the byte is

  ```
  8k + 4 h_red + 2 h_green + h_blue,    k = 9 q_red + 3 q_green + q_blue
  ```

  so the top five bits are k, 0–26, and the low three are the h bits.
- **216–255**: a palette entry, of 40 for bytes.

That is 6 × 6 × 6 = 216 colours, every colour the DACs can make, with true
greys: 0 is black, 215 white, and 7, 104, 111 and 208 the greys between.
`DISPLAY_RGB` in [`fructus/display.h`](../crt/include/fructus/display.h) makes a byte from levels.

Palette entries are stored as 8-bit direct-format bytes and go through the
same decoder as direct pixels. A palette entry of 216–255 shows black.

The palette lives in one `SB_RAM40_4K` (iCE40 LUTs can't be RAM), all of it,
512 × 8, and the CPU's 9-bit index addresses it directly. The lower half
is indexed by the byte: 0–215 are preloaded with themselves, so a direct
colour reads back unchanged and every byte takes the same path, and a write
to them is dropped (`addr[8] | addr[7:0] >= 216`); 216–255 are the
palette's entries for bytes. The upper half is the colour font's 64 sets of
four, the first fifteen entries past 256 also the [sprites'](#sprites)
colours. It is dual ported, so the CPU can rewrite entries mid-frame for
colour cycling and flashing. The read is synchronous:

```
byte ── EBR[sprite ? 256 + c : colour font ? 256 + 4 set + p : byte] ── decode ── IO flops ── pins
```

The nine DAC outputs are registered in the IO flops, so the decode logic's
glitches never reach the pins and all nine switch together.

### Decode

Each channel is a 2-2-1 ladder, so a level `2q + h` is the weight-1 pin at h
and the two weight-2 pins a thermometer code of q: 00, 01, 11. **The three
weight-1 pins are the byte's low three bits, wired straight through**, and
the six weight-2 pins are a 32-entry table of the top five bits: six
functions of five inputs, about 15 LUT4s in two layers. Division by 36 and 6
would be 8-input functions to the same end.

## DACs

Each channel is three iCE40 pins into a resistor network, from a 3.3 V bank
(VCCIO = 3.3 V; iCE40 pins are not 5 V tolerant). The monitor terminates
each line in 75 Ω to ground.

```
 x[2] ──[ R2 ]──┐
 x[1] ──[ R1 ]──┼──────────► VGA red / green / blue
 x[0] ──[ R0 ]──┘
```

The pins are not binary weighted. The weights are chosen so that **all three
pins high is full scale (0.71 V, 2% over the nominal 0.7 V)**. As a result:

- No pin pattern overdrives the monitor, whatever the decoder outputs.
- The worst pin current is about 4.4 mA, within the rated iCE40 drive.

1% resistors. The ratios keep the steps even; the absolute values only set
full scale. All three channels are the same:

| channel | weights x[2] x[1] x[0] | R2 | R1 | R0 |
|---|---|---|---|---|
| red, green, blue | 2 2 1 | 680 Ω | 680 Ω | 1.36 kΩ (680 + 680) |

One JLC basic value, four resistors a channel: R0 is two 680s in series, so
its ratio to R2 and R1 is exactly 2. (698, 698 and 1.4 kΩ give exactly
0.70 V, but each is two parts at JLC: six a channel.)

### Pin encodings

| level | `x[2:0]` |
|---|---|
| 0 | 000 |
| 1 | 001 |
| 2 | 010 |
| 3 | 011 |
| 4 | 110 |
| 5 | 111 |

### Levels into 75 Ω

Computed with the values above.

| level | each channel |
|---|---|
| 0 | 0 |
| 1 | 0.143 V |
| 2 | 0.285 V |
| 3 | 0.428 V |
| 4 | 0.571 V |
| 5 | 0.713 V |
| worst pin current | 4.4 mA |

### No 75 Ω back-termination

The source impedance is about 270 Ω. The monitor end is terminated, so
nothing reflects there and the source mismatch doesn't matter at 640×480
(25 MHz) over a normal cable. Matching it would need a shunt to ground and
much lower resistor values, pushing pin currents past what an iCE40 pin is
rated for (≈ 8 mA at LVCMOS33).

## Sync

640×480 @ 60 Hz. **Both syncs are active low.**

| | visible | front porch | sync | back porch | total |
|---|---|---|---|---|---|
| horizontal (pixels) | 640 | 16 | 96 | 48 | 800 |
| vertical (lines) | 480 | 10 | 2 | 33 | 525 |

Original VGA told the monitor its mode by the sync polarities alone. −/−
means 480 lines. −/+ is the 400-line text mode (640×400, 720×400 @ 70 Hz)
and +/− is 350 lines. Later VESA modes such as 800×600 @ 60 Hz are +/+.

The polarities are fixed at −/−; there are no polarity bits. The target is
640×480 and letterboxed or narrower pictures inside it, which the monitor
sees as the same mode, and modern monitors identify a mode mainly by its
line and frame rates.

### Pixel clock

Officially 25.175 MHz; anything from about 25.0 to 25.2 MHz works. From a
12 MHz board oscillator, `icepll -i 12 -o 25.175` gives 25.125 MHz:

```systemverilog
SB_PLL40_PAD #(
    .FEEDBACK_PATH("SIMPLE"),
    .DIVR(4'd0), .DIVF(7'd66), .DIVQ(3'd5),   // 12 × 67 / 32 = 25.125 MHz
    .FILTER_RANGE(3'd1)
) pll (
    .PACKAGEPIN(clk12), .PLLOUTGLOBAL(pclk),
    .RESETB(1'b1), .BYPASS(1'b0), .LOCK(locked)
);
```

Use `SB_PLL40_CORE` instead if the clock pin can't feed the PLL pad.

### Timing generator

The timing is programmable, in the order the phases happen:

```c
struct timing {
  // Standard VGA             H      V
  uint16_t front_porch;   // 16    10
  uint16_t pulse;         // 96     2
  uint16_t back_porch;    // 48    33
  uint16_t pixels;        // 640  480
  //       total             800  525
};
```

One module, instantiated twice: the horizontal copy steps every pixel clock,
the vertical copy once per line. It never adds the lengths up, so no total
appears in the hardware. Each copy is a 2-bit `state` and a 10-bit
`countdown`:

```
state      0 FP → 1 SYNC → 2 BP → 3 VISIBLE → 0 FP ...
step:      if countdown == 0:  countdown = timing[state + 1] - 1,  state = state + 1
           else:               countdown--
sync_n  =  !(state == SYNC)
active  =   (state == VISIBLE)
```

- The load goes through the counter's own decrementer,
  `next = (countdown == 0 ? timing[state + 1] : countdown) - 1`, so there is
  one 10-bit decrementer and no separate subtract. `timing[state + 1]` is a
  4-to-1 mux with its inputs wired one place round, not an adder.
- **The vertical copy steps when the horizontal state goes from VISIBLE
  back to FP.** Every vertical edge, VSYNC's included, therefore falls at
  the start of a horizontal front porch. The vertical VISIBLE phase starts
  with line 0's horizontal blanking, which is where line 0's four table
  reads happen.
- Every length must be at least 1: a 0 loads 0 − 1 = 1023.
- A timing register written mid-frame takes effect the next time its phase
  is entered.

HSYNC never stops. Each of the 525 lines, blank or not and including the two
VSYNC lines, has its own pulse; vertical blanking is just lines without
pixels.

A line counter, cleared as the vertical VISIBLE phase begins, gives the
line number n that indexes the line tables.

A letterboxed or narrow picture keeps these standard timings and draws black
where the picture isn't, so the monitor sees plain 640×480. An LCD's
auto-adjust finds the picture's edges from where the content stops being
black, though, so run it on a full-screen image or it may stretch or shift a
letterboxed one.

- `hsync_n`, `vsync_n` and `visible` go through as many flops as the pixel
  pipeline (fetch, palette EBR, output register), so sync and blanking line
  up with the pixels they belong to.
- The DAC pins are forced to 0 whenever the delayed `visible` is false. The
  monitor takes the back porch as its black reference; colour there tints
  or drifts the picture.
- The syncs are registered, ideally in IO flops: the phase decode is
  combinational, and a glitch on HSYNC causes jitter.

### Electrical

The sync inputs are high-impedance TTL, so 3.3 V drives them directly. Each
goes through a 47–100 Ω series resistor to damp ringing and protect the pin.

## 640×512 @ 50 Hz (experimental)

For BBC Micro emulation. Horizontal timing is exactly 640×480's; the
vertical total is stretched to make 50 Hz at the same pixel clock:

| | visible | front porch | sync | back porch | total |
|---|---|---|---|---|---|
| horizontal (pixels) | 640 | 16 | 96 | 48 | 800 |
| vertical (lines) | 512 | 46 | 2 | 69 | 629 |

25.175 MHz / 800 / 629 = 50.03 Hz (49.93 Hz from the PLL's 25.125 MHz; the
BBC ran at 50.08 Hz). Syncs −/−, as for 640×480.

Not every monitor will take it. Many LCDs accept 50 Hz for 576p TV timing
(31.25 kHz, 625 lines, close to this), but some are specified from 56 Hz.
It can be tried from a PC's VGA output first:

```
xrandr --newmode "640x512_50" 25.175  640 656 752 800  512 558 560 629  -hsync -vsync
```

512 lines is the most the line tables hold: 512 × 2 bytes fills each 1 KB
array exactly.

### BBC Micro modes

| BBC mode | | here | frame buffer |
|---|---|---|---|
| 0 | 640×256, 2 colours | 1 bpp, width 1, each line pointer twice | 20 KB |
| 1 | 320×256, 4 colours | 2 bpp, width 2 | 20 KB |
| 2 | 160×256, 16 colours | 4 bpp, width 4 | 20 KB |
| 7 | teletext, 40×25 | text, 16-pixel font, 20 lines per row | 1 KB + font |

The background palette ranges match the BBC's colour counts: mode 0 uses
entries 28–29, mode 1 24–27, mode 2 0–15. VDU 19 and flashing colours are
palette writes.

### Teletext

Mode 7 is 25 rows of 20 lines, 500 of the 512.

Teletext attributes (colour, mosaics, double height, flash, conceal, hold)
take effect from a control code to the end of the row. The GPU does not
parse them: the CPU walks each 40-byte row as the SAA5050 would and writes
per-cell character codes, foreground colours and background.

**Double height can start mid-row.** The font has 192 glyphs and 40 rows:

| codes | glyphs | rows 0–19 | rows 20–39 |
|---|---|---|---|
| 32–127 | normal | the 20-row glyph | the same again |
| 128–223 | double height | top half, each row twice | bottom half, each row twice |

From a double-height control code on, the CPU adds 96 to the codes. An upper
row uses font rows 0–19 and the row below it rows 20–39, so the same codes
show the bottom halves while normal characters look the same in both.

The glyphs are 16 pixels wide, so a row of 192 is 384 bytes, 3 of
`font_line`'s 128-byte steps: `font_line = 3r`, and row r covers F + 384r + 64
to F + 384r + 447, which touch without overlapping because codes start at 32.
All 40 rows fit, in 15,360 bytes from F. A 16×20 font of 256 glyphs, without
the double-height rows, is 10 KB.

The 128 mosaic glyphs don't fit beside these in 256 codes. They may go in the
background layer instead: a 16-pixel cell is two 8-wide background pixels,
the mosaic's two columns, and its three block rows (6, 8 and 6 lines) are
line-table entries. Contiguous mosaics fit that directly.

Separated mosaics are approximate. The gap between block rows is a line
whose pointer shows the cell's background in mosaic cells, which is cheap.
The gap between the left and right blocks is not possible: a block is one
8-wide pixel, and narrower pixels (width 2, 4 bpp) would cost about 24 KB
for a screen. So separated mosaics are drawn with gap lines but no gap
columns.

## Registers

In the GPU's part of the I/O page, 0x0480-0x04ef; the page's layout, its
guards and the CPU's part are `[cpu.io]` in [`isa/fructus.toml`](../isa/fructus.toml) and "The I/O
page" in the README. Each register has a 16-bit word to itself, written by an
aligned `st`. A register of 8 bits or fewer can also take `st8` to its even
address, and a write to the odd byte alone is dropped. A large array is an
address register and a data register: every write to the data register
writes the entry the address names and increments the address, which wraps
at the array's size. [`tools/fpga-system.sv`](../tools/fpga-system.sv) implements them. The page is
written through into RAM, so a register reads back as last written, and a
CPU write reaches the registers a cycle after the store. An array's data
register reads as the word last written to it and does not move the
address, because the block RAMs' read ports are the display's.

THE WORDS THE HARDWARE CHANGES ARE READ ONLY THROUGH THE LATE BIT: status and
the three array addresses, and the UART's and USB port's data and status. A
load reads them only while the mode's bit 3 is set, which BLIT sets too;
then every load takes its word on the CPU's late port, `mem_late`, a cycle
later, as in BLIT. Without it a load of one of them is the RAM beneath, what
was last written there, and a load of a data register takes no byte. A load
sees a mode write from the fourth instruction after it, so the window is: set
the bit, three instructions, the loads, put the mode back.
[`crt/include/fructus/io.h`](../crt/include/fructus/io.h)'s `fructus_io_load` does that, and the headers
for the display, the UART and USB read through it. An interrupt handler must
leave the mode as it found it.

The read path was once on the CPU's `mem_data`, the port its loads read on
time. When `ld` came to write its register as its word arrives, that choice
was on the load's bypass into decode: with the UART and USB, every seed's
critical path, 24.04 MHz over 16 seeds, below the pixel clock. On the late
port it measured 29.05. On `mem_rdata`, which decode reads as well, it had
cost 1.8 MHz before that.

| address | register | contents | access |
|---|---|---|---|
| 0x0480 | mode | bit 3 late; bit 2 the buffer shown; bits 1:0 CPU, COPY, BLIT or WRITETHRU for the other | write |
| 0x0482 | font | the font's address, 15 bits; even for a 16-pixel font | write |
| 0x0484 | status | bit 15 vertical blank, bit 14 the line interrupt's flag, bits 9:0 the current line, signed | read, late |
| 0x0486 | line interrupt | bit 0 its enable; any write clears its flag, status bit 14 | write |
| 0x0490-0x0496 | `timing_h` | `struct timing`, 4 words, 10 bits each | write only |
| 0x0498-0x049e | `timing_v` | `struct timing`, 4 words, 10 bits each | write only |
| 0x04a0 | palette address | 9 bits: 216–255 for bytes, 256–511 for colour-font sets and sprites; writes to 0–215 are dropped | read late, and write |
| 0x04a2 | palette data | 8 bits, through the EBR's second port | write |
| 0x04a4 | pattern address | 10 bits: 16 sprites × 64 words | read late, and write |
| 0x04a6 | pattern data | 16 bits, through the block RAMs' second ports | write |
| 0x04a8 | attribute address | 6 bits: 16 sprites × 4 words | read late, and write |
| 0x04aa | attribute data | 16 bits, through its block RAM's second port | write |

The timing registers are write only because reading them back would need a
16-bit 8-to-1 mux onto the data bus, about 50 LUTs, for values the CPU wrote
itself. The timing costs 80 flops of the UP5K's 5,280.

The status register's current line lets the CPU time a mid-frame palette
change by polling, without an interrupt.

THE LINE IS SIGNED AND COUNTS THROUGH THE BLANK. Line 0 is the first
visible line, and the count goes on through the front porch - 480 to 489 at
the standard timing - and the sync, whose two lines mean nothing; as the
sync ends it loads minus the back porch's length, so the back porch is -33
to -1. It is its own counter in [`rtl/video/video.sv`](../rtl/video/video.sv), not the one the line
tables and sprites use, which stays 0 through the blank.

THE LINE INTERRUPT. As the count changes to a multiple of 8 - when the
previous line's pixels end, 160 cycles before its own - the flag, status
bit 14, is set, and while 0x0486's bit 0 is set it raises the processor's
interrupt line. Any write to 0x0486 clears the flag. So a handler reads the
status, writes 0x0486 with bit 0 again, and decides in software what the
line is for: [`crt/include/fructus/events.h`](../crt/include/fructus/events.h) makes events of the lines a
program asks for. Every eighth line is 66 interrupts a frame - -32 to -8,
0 to 472, 480 and 488 - and the handler, entered at the line's own vector
and written in C, spends about 1.2% of the processor on them; one a line
was 9%. It costs a 10-bit counter, its compare, and two
flops; [`tests/line-irq-check.mjs`](../tests/line-irq-check.mjs) holds the RTL and [`tools/gpu.js`](../tools/gpu.js) to the
same lines.

## In the simulator

[`tools/fcc-run.mjs`](../tools/fcc-run.mjs) runs a program with the display attached
([`tools/gpu.js`](../tools/gpu.js)): both frame buffers, the registers above, and the mode's
routing of data above 0x8000. [`crt/include/fructus/display.h`](../crt/include/fructus/display.h) names it all
for C, and [`examples/display.c`](../examples/display.c) uses it. It reads the registers the hardware changes
only in the late bit's window, a write to the mode seen from the third
instruction after, as the board does, so a program that forgets
`fructus_io_load` fails there too.

```
tools/fcc -O2 examples/display.c -o build/display
node tools/fcc-run.mjs build/display.bin --x11 --scale 2       # a window at $DISPLAY
node tools/fcc-run.mjs build/display.bin --frames build/frames # PNG files
```

It is not cycle accurate. The display draws a whole frame at once, with the
processor stopped, at the vertical sync after the shown buffer changes, when
COPY starts (copying into B exactly the words of A that frame read), and at
a sync after the palette, a sprite or the font register changed; a change
made mid-frame shows whole in the next. The timing a program can see is the
hardware's: the processor runs on the pixel clock, so the status register
counts lines from the simulator's cycle count, a change of mode takes effect
at the next vertical sync, and until then stores to the buffer still shown or
being copied into are dropped. Not modelled: blit mode's trap on `push` and
`pop` above 0x8000. Pixels come from [`tools/display.js`](../tools/display.js), which
[`tests/video-check.mjs`](../tests/video-check.mjs) holds to the RTL; [`tests/display-check.mjs`](../tests/display-check.mjs) checks the
model around it.

A compiled program's globals are above 0x8000, with its code, so it draws
with locals in BLIT or WRITETHRU and sets the mode back before using them.

## HDMI (experimental)

`-DFRUCTUS_HDMI` replaces the DACs and sync pins with eight pins carrying DVI
video over an HDMI connector: [`rtl/video/tmds.sv`](../rtl/video/tmds.sv), [`rtl/video/tmds_rom.sv`](../rtl/video/tmds_rom.sv)
(generated by [`tools/gen-tmds.js`](../tools/gen-tmds.js)), pins in [`tools/fpga-hdmi.pcf`](../tools/fpga-hdmi.pcf), measured with
`node tools/speed.mjs --system --hdmi`, checked by [`tests/hdmi-check.mjs`](../tests/hdmi-check.mjs). It
has not been tried on a monitor. There is no audio, and DDC and hot plug detect
are not connected.

**Clocks.** The one PLL makes 126 MHz from 12 MHz, and `tmds.sv` divides by 5
for the pixel clock, 25.2 MHz, which also clocks the processor. That is 0.1% over
640x480's 25.175, and the frame timing is unchanged. With the PLL taken, the
plan in `ideas/two-clocks.md` would need its CPU clock from an oscillator.

**Symbols.** `tmds_rom`, 256 x 30 bits in two block RAMs, replaces the decode. It
is addressed by the pixel byte, and each byte's symbols are balanced, so there
is no disparity counter. Symbols have at most 5 transitions, and no sequence of
them puts a control code on the wire at any offset, which the generator checks.
Black decodes as 7 and white as 249.

**Addresses 252-255 are blanking** (`{vsync pulse, hsync pulse}`), so **a palette
entry must not be 252-255**: it would send control codes in the visible area.
`DISPLAY_RGB` never makes one. Other bytes of 216-251 still show black. Every
channel has six levels, so the three lanes share one table of six symbols.

**Driving the pins.** The UP5K has no differential outputs, so each pair is two
pins with opposite data. They need series resistors on the board, about 270 ohms
as a starting point, and the eye has not been measured.

## Connector (DE-15)

| pin | signal |
|---|---|
| 1 | red |
| 2 | green |
| 3 | blue |
| 5, 10 | ground |
| 6, 7, 8 | red, green, blue return: ground |
| 13 | HSYNC |
| 14 | VSYNC |
