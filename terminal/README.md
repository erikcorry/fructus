# The Fructus terminal

An ANSI terminal on the Fructus VGA display: 80 columns by 28 rows of 8×17
cells, in 640×480, fed from the UART at 230400 baud, with a USB keyboard
whose keys go back on the same line. Close enough to xterm for vim, less and
the shells with `TERM=xterm-256color`.

The source comments are the full description; this page is the overview.

## Running it

### With the Debian package

This directory and the toolchain package are all it takes; nothing else in the
repository is needed, and nothing has to be built first.  Install the package
as [the main README](../README.md#quick-start) says, then, in this directory:

```
fcc -Os -T /usr/lib/fructus/ld/fructus-writethru.ld main.cc terminal.cc \
  keys.cc mouse.cc label.cc decompose.cc font.cc row.cc bidi.cc -o terminal
node demo.mjs > demo.in
fructus-run terminal.bin --input demo.in --paced --x11 --scale 2
```

and the dense terminal:

```
fcc -Os -DTERMINAL_DENSE -T /usr/lib/fructus/ld/fructus-writethru.ld main.cc \
  terminal.cc keys.cc mouse.cc label.cc font5.cc -o terminal-dense
node demo.mjs --dense > dense.in
fructus-run terminal-dense.bin --input dense.in --paced --x11 --scale 2
```

What comes from where:

- **From here:** the program's own sources, and [`demo.mjs`](demo.mjs), which writes
  the escape sequences the demo feeds in.  [`demo.mjs`](demo.mjs) needs only node.
- **From the package:** `fcc` (gcc, with the C library linked in), the
  linker script, and `fructus-run`, the simulator.  The script,
  `fructus-writethru.ld`, is the board's layout for a program that draws in
  WRITETHRU, where a store to the top 32K goes to the frame buffer: all it
  writes is below 0x8000, and the top half is code, font and vectors.  The
  `<fructus/uart.h>`, `<fructus/display.h>` and `<fructus/events.h>` that
  the sources include are the package's too, in
  `/usr/lib/fructus/crt/include`, and the code behind them is in its C
  library - see [the main README](../README.md#the-c-library-and-the-drivers-in-it).
  So is the interrupt vector table, which the linker script asks for and
  which sends the UART's bytes to the event queue whose handlers [`main.cc`](main.cc) is:
  that takes the package from 0.2.0 on, as 0.1.0's library has no table.

`--x11` opens a window on an X display, which Wayland desktops have through
XWayland.  Without one, `--frames DIR` writes every frame that changes as
`DIR/frame-0001.png` and so on, and `--max N` stops after N instructions:
the terminal never exits by itself.

### From a checkout

With the toolchain built in the checkout (the main README's quick start),
from the repository's root:

```
tools/fcc -Os -T ld/fructus-writethru.ld -Iterminal terminal/main.cc \
  terminal/terminal.cc terminal/keys.cc terminal/mouse.cc terminal/label.cc \
  terminal/decompose.cc \
  terminal/font.cc terminal/row.cc terminal/bidi.cc -o build/terminal
node terminal/demo.mjs > build/demo.in
node tools/fcc-run.mjs build/terminal.bin --input build/demo.in --paced --x11 --scale 2
```

The [dense terminal](#the-dense-terminal) is 128 columns by 60 rows of 5×8
cells, Latin-1 and box drawing:

```
tools/fcc -Os -DTERMINAL_DENSE -T ld/fructus-writethru.ld -Iterminal terminal/main.cc \
  terminal/terminal.cc terminal/keys.cc terminal/mouse.cc terminal/label.cc terminal/font5.cc -o build/terminal-dense
node terminal/demo.mjs --dense > build/dense.in
node tools/fcc-run.mjs build/terminal-dense.bin --input build/dense.in --paced --x11 --scale 2
```

To use it, with a shell on the host - your login shell, on a
pseudo-terminal - at the other end of the UART, and the window's keys
typed on a simulated USB keyboard (the window must have the focus):

```
node tools/fcc-run.mjs build/terminal.bin --tty --scale 2
node tools/fcc-run.mjs build/terminal-dense.bin --tty --tty-size 128x60 --scale 2
```

The machine runs at the board's 25.175 MHz, not faster, and the shell's
output arrives at 230400 baud, held back on the board's CTS# when the
event queue is nearly full, as [`crt/events-uart.c`](../crt/events-uart.c) does: the shell then
waits, as it does on the board with `stty crtscts` on the host's side.
fcc-run says how many bytes were lost, if any were. `--tty-command CMD` runs CMD instead of the
shell, `ssh somewhere` for instance.

`node terminal/check.mjs`, from a checkout with the toolchain built, runs the
cases on the host and on Fructus. It also
plays three inputs into [`main.cc`](main.cc) at its 230400 baud, and checks that no byte is
lost and that the last frame matches [`preview.cc`](preview.cc)'s, pixel for pixel. And
it checks the keys: [`keys.cc`](keys.cc)'s bytes for each kind of key on the host, and
[`main.cc`](main.cc), normal and dense, typed on by the simulated keyboard.

`fcc-run.mjs --usb-keyboard FILE` plugs a keyboard into the simulator that
types FILE once it is configured; what the terminal sends back is printed.
A control character in FILE is typed as control and its letter.

## The pieces

| File | What it does |
|---|---|
| [`terminal.h`](terminal.h), [`terminal.cc`](terminal.cc) | bytes in, cells out: the escape sequences, the screen's state |
| [`font5.h`](font5.h), [`font5.cc`](font5.cc), [`gen-font5.mjs`](gen-font5.mjs) | the dense terminal's 5×8 font, from [Spleentt](https://github.com/tommythorn/spleentt-5x8-font) |
| [`box-arms.mjs`](box-arms.mjs) | box drawing's arms, for both fonts' generators |
| [`font.h`](font.h), [`font.cc`](font.cc) | the font, cut into zones; [`font.cc`](font.cc) is generated by [`gen-font.mjs`](gen-font.mjs) from X11's 9x15, whose `--bdf` also writes it as an 8×16 BDF font with the rest of 9x15 ([fixed-8-x-16](https://github.com/erikcorry/fixed-8-x-16)) |
| [`decompose.cc`](decompose.cc) | precomposed letters as a base and one mark; generated by [`gen-decompose.mjs`](gen-decompose.mjs) |
| [`bidi.h`](bidi.h), [`bidi.cc`](bidi.cc) | a row's cells in the order the display shows them |
| [`row.h`](row.h), [`row.cc`](row.cc) | a row of cells into the frame buffer's arrays |
| [`keys.cc`](keys.cc) | a key pressed as the bytes xterm sends for it |
| [`mouse.cc`](mouse.cc) | the mouse, as xterm reports it |
| [`label.h`](label.h), [`label.cc`](label.cc) | the keyboard's layout flashed up in a sprite when control-space changes it |
| [`main.cc`](main.cc) | the program: the UART's ring, two buffers, the line tables, the keyboard |
| [`dump.cc`](dump.cc), [`preview.cc`](preview.cc), [`rules-check.cc`](rules-check.cc), [`keys-dump.cc`](keys-dump.cc), [`mouse-dump.cc`](mouse-dump.cc) | for the checks: the screen as text, as a picture, the C glyph rule against the generator's, and a key's bytes and the mouse's |
| [`demo.mjs`](demo.mjs) | a screen of colours, accents, symbols and boxes |
| [`coverage.mjs`](coverage.mjs), [`coverage.cc`](coverage.cc), [`coverage-extra.json`](coverage-extra.json) | each language's letters through the terminal, from CLDR's exemplars and alphabets by hand: what it can't show |

## What it understands

| Kind | Supported |
|---|---|
| C0 | BS HT LF VT FF CR SO SI; CAN and SUB abandon a sequence |
| ESC | `7 8 D E H M c = >`, `( )` with `0` or `B`, `#8` |
| CSI | `@ A B C D E F G H I J K L M P S T X Z` `` ` `` `a b c d e f g h l m n r s u`, `! p`, `SP k` |
| Modes | 4 insert, 8 bidi; `?1` cursor keys, `?6` origin, `?7` autowrap, `?25` cursor, `?47 ?1047 ?1049` alternate screen, `?1000 ?1002 ?1003 ?1006` the mouse, `?2500 ?2501` bidi |
| SGR | 0 1 4 7 8 22 24 27 28, 30–37 39 40–47 49 90–97 100–107, 38/48 with `5;n` or `2;r;g;b` or the colon forms, `4:0`–`4:5` |
| Answers | DA (`CSI c`, `CSI > c`), DSR (`CSI 5 n`, `CSI 6 n`) |
| Ignored | OSC, DCS, PM, APC (read to their end); 58 and 59, the underline's colour |

**Not shown:** italic, dim, blink, double width and double height. Bold is
the brighter colour.

**Colours:** 16 ANSI colours (the VGA's), xterm's 256, and 24-bit direct
colour, all brought down to the display's 8-bit pixels: red 0–5, green
0–6, blue 0–4.

**Wide characters** (CJK, emoji) take two cells, shown as � and a space, so
that the host and the terminal agree on the columns; one the font has an
alias for, CJK's 〈 〉, is that and a space. Joiners, variation
selectors, tags, and combining marks outside U+0300–U+036F have zero width
and are dropped.

**Scrolling moves no cells.** The display reads each scan line from its
line-table pointer, so a scroll rewrites pointers and draws only the row
that came in.

## The keyboard

A USB keyboard on either connector, through the C library's driver,
[`crt/events-usb-keyboard.c`](../crt/events-usb-keyboard.c): each key pressed, and repeated while held, is sent on the
line as xterm sends it, in the driver's layout - US, UK or DK, control-space
going to the next, which shows for a second in the top right corner - with
characters beyond ASCII in UTF-8.

| Key | Sent |
|---|---|
| Enter, keypad Enter | CR |
| Backspace | DEL, and BS with control |
| Shift-Tab | `CSI Z` |
| Control with a letter or `@ [ \ ] ^ _` | its C0 code; 2 NUL, 3–7 ESC to US, 8 and ? DEL, / US; control-space is the driver's |
| Alt | ESC, then the key's bytes |
| Arrows, Home, End | `CSI A`–`D`, `CSI H`, `CSI F`; `SS3` in cursor-key mode, `CSI ? 1 h` |
| Insert, Delete, Page Up, Page Down | `CSI 2 ~`, `3 ~`, `5 ~`, `6 ~` |
| F1–F4, F5–F12 | `SS3 P`–`S`; `CSI 15 ~`, `17`–`21 ~`, `23 ~`, `24 ~` |
| The keypad | its characters with Num Lock on; with it off, the keys printed under them, as above |

With shift, alt or control an arrow or function key is `CSI 1 ; m` and its
final, or `CSI n ; m ~`, with m one more than shift 1, alt 2, control 4.

**Not yet:** the
application keypad (`ESC =` is still ignored).

## The mouse

A USB mouse on either connector moves an arrow, sprite 0, through the C
library's [`crt/events-usb-mouse.c`](../crt/events-usb-mouse.c) and [`crt/pointer.c`](../crt/pointer.c). It is hidden until the
mouse moves, and again when a key is typed.

The host is told of it as xterm tells it, when it asks:

| Mode | Sent |
|---|---|
| `CSI ? 1000 h` | buttons pressed and released, and the wheel |
| `CSI ? 1002 h` | those, and movement to another cell with a button down |
| `CSI ? 1003 h` | those, and any movement to another cell |
| `CSI ? 1006 h` | the reports as `CSI < b ; x ; y M`, `m` for a release, instead of `CSI M` and three bytes |

b has shift, alt and control from the USB keyboard added. With none of the
first three on, the wheel sends three arrow keys a notch on the alternate
screen, so that `less` scrolls, and nothing on the primary one.

In `tools/fcc-run.mjs --tty`'s window the X pointer is that mouse, on
connector 1, and X's own cursor is hidden over the window.

## The font

Each cell is 8×17, cut into five zones, and each zone has its own 256
codes:

| Zone | Lines | Holds |
|---|---|---|
| EDGE | 0–2, 13–16 | accents over capitals, descenders, accents below, the underline |
| RISER | 3–5 | capitals and ascenders above the x-height, accents over small letters |
| X_TOP | 6–7 | the top of the x-height |
| X_MIDDLE | 8–9 | |
| X_BOTTOM | 10–12 | down to the baseline |

A zone needs one code for each different slice, not one for each glyph, so
letters that share tops or bottoms share codes. Codes in use:

| | EDGE | RISER | X_TOP | X_MIDDLE | X_BOTTOM |
|---|---|---|---|---|---|
| Used, of 256 | 250 | 241 | 255 | 255 | 252 |

A cell holds a base and a mark. The mark is one combining accent
(U+0300–U+036F), or one of four special values: TONOS, SECOND, THIRD or
BRAILLE.
SECOND and THIRD choose the second and third sets of bases. That gives three
sets:

| Set | Size | Contents |
|---|---|---|
| First | 253 of 256 | ASCII; Latin-1's symbols and its letters of their own (Æ Ð Ø Þ ß æ ð ø þ); Latin Extended-A's (Đ Ħ Ĳ Ł Ŋ Œ Ŧ ...); quotes, dashes, €, arrows, ≤ ≥ ≠ π; box drawing (light, heavy, double, rounded); blocks, shades, quadrants, lower eighths |
| Second | 251 of 256 | symbols (✓ ✗ ■ □ ▲ ▼ ► ◄ ○ ⇐ ⇒ ⇔ ™ † ‡ ‰ ′ ″ №), maths (∞ √ ≈ ≡ ∑ ∂ ∫ ∀ ∃ ∈ ∅ ∧ ∨ ∩ ∪ ⌈⌉ ⌊⌋ and the rest of Markus Kuhn's SECS), ⁿ ⁰ ₀–₃, ℕ ℤ ℝ ℚ ℂ, Claude Code's symbols, ĸ Ə ə ƒ, Greek and Cyrillic letters that look like no Latin letter, Skolt Sámi's Ʒ ʒ Ǯ ǯ Ǥ ǥ |
| Third | 88 of 256 | Hebrew: the 22 letters, the 5 final forms, ׳ ״ ־ (the maqaf, redrawn at the top of the letters), ׀ ׃ and ₪; Yiddish's ligatures װ ױ ײ and pointed letters אַ אָ בֿ וּ יִ ײַ כּ פּ פֿ שׂ תּ; Tatar's җ Җ ң Ң ө Ө ү Һ; then letters that take no accent: Catalan's ŀ Ŀ, the long ſ, Mohawk's ʌ Ʌ; the left eighths ▏▎▍▋▊▉ and ▔ ▕; dashed box drawing ╌╍╎╏┄┅┆┇┈┉┊┋ and the half lines ╴╵╶╷╸╹╺╻ |

**Braille** (U+2800–U+28FF) is the mark BRAILLE, and the base is the dots
themselves, bit n for dot n + 1, so it takes no bases. A dot is a pixel, in
columns 2 and 5 and on lines 2, 5, 8 and 11. The rows are shifted up so
that each one is in a zone of its own (EDGE, RISER, X_MIDDLE, X_BOTTOM),
and each zone needs only four slices: none, left, right and both. In EDGE
and the riser those are the diaeresis's (¨) and its halves, so Braille costs
just 3 codes in X_MIDDLE and 3 in X_BOTTOM.

**Accented letters** are a base and a mark, from 405 decompositions:

- **Latin:** all of Latin-1 Supplement and Latin Extended-A, plus the letters
  from Latin Extended-B and Latin Extended Additional that are a Latin-1 base
  with one of the same accents. The marks below the letter are the cedilla,
  the ogonek, and the comma, dot and macron below: Romanian's ș ț, Latvian's
  ģ ķ ļ ņ, Asturian's ḥ ḷ, Sicilian's ḍ, Mapudungun's ḻ ṉ ṯ.
- **i and j:** i is always a dotless ı with a dot, so an accent replaces the
  dot. j does the same with ȷ.
- **Overrides:** 23 of the 322 accented letters are letters that have ink
  where their accent goes, so they get codes of their own.

**Greek and Cyrillic** cover modern Greek, Russian, Ukrainian, Belarusian,
Serbian, Macedonian and Bulgarian:

- Letters that look like Latin letters (Α, а, і, Ё ...) are drawn as the
  Latin letter, with an accent where they have one. So are a few of
  Cyrillic's extensions: һ as h, Ү as Y, the palochka Ӏ ӏ as I, ӕ Ӕ as æ Æ,
  ҫ Ҫ as ç Ç, and ә Ә as ə Ə. With Tatar's own letters in the third set,
  that covers Tatar, Chechen, Kabardian, Adyghe and Ossetian.

**Yiddish's pointed letters** come either as their presentation forms or as
a letter and a point. `POINTED` turns the letter and point into the pointed
letter. Other Hebrew points are dropped.
- A Greek capital's tonos (Ά Έ Ή ...) is a mark of its own, placed at the
  letter's left.

**Aliases** draw 86 other code points as an existing base: ʼ as ’, − as -,
Hawaiian's ʻokina as ‘, the typographic spaces as a space, Claude Code's
spinner stars, ★ and ※ as *, and so on. Box drawing that mixes light and heavy
(┍ ┝ ╂ ╼ ...) is drawn all light: ┌ ├ ┼ ─.

### Languages

Checked against the exemplar letters of CLDR 49's locales, and by hand for
some that CLDR lacks: `node terminal/coverage.mjs` with
[cldr-json](https://github.com/unicode-org/cldr-json) checked out in
`~/github`.

- **Europe:** the alphabet of every national language, in Latin, Greek and
  Cyrillic script. Also Asturian, Breton, Catalan, Cornish, Corsican, Faroese,
  Frisian, Friulian, Galician, Irish and Scottish Gaelic, Karelian,
  Kashubian, Komi, Latgalian, Latin, Ligurian, Low German, Luxembourgish,
  Manx, Occitan, Romansh, Rusyn, the Sámi languages (Northern, Inari, Skolt,
  Lule, Southern), Sardinian, Sicilian, Silesian, Sorbian, Tatar, Venetian,
  Walloon, Welsh and Yiddish; and in the Caucasus, Chechen, Kabardian, Adyghe
  and Ossetian.
- **The Americas:** English, Spanish, Portuguese and French, and in Latin
  script Aymara, Greenlandic, Guaraní, Haitian, Hawaiian, Inuktitut, K'iche',
  Kaingang, Lakota, Mapudungun, Mohawk, Nahuatl, Nheengatu, Ojibwe,
  Papiamentu, Quechua and Yupik.

**A letter takes one accent.** A letter with two loses the second:

- Navajo's high-toned nasal vowels ą́ ę́ į́ ǫ́.
- Lithuanian's accented ą̃ ė́ ų́ ... (dictionaries only).
- Stress marks on Cyrillic letters from the second set, such as и́ ы́ э́ ю́
  я́ є́ (dictionaries and learners' texts). These letters take no accent at
  all, so even one is dropped.

**Missing:**
- Cyrillic extensions with no Latin lookalike: Bashkir's ғ ҙ ҡ, Chuvash's
  Ӳ, Mari's ҥ Ӱ, Udmurt's ӝ ӟ ӥ ӵ, Yakut's ҕ ҥ, and Kazakh's ғ қ in Tatar
  loanwords. They show as �.
- Polytonic Greek.
- Armenian, Georgian, Cherokee and Canadian syllabics.
- Vietnamese's stacked accents, ỵ's dot (there is no room under the
  descender), and any letter with two marks that Unicode encodes
  precomposed (ǖ ...), which shows as �.
- Arabic, and every script further east.
- Hebrew points other than Yiddish's, and cantillation, which are dropped.
- Hebrew presentation forms (U+FB1D–U+FB4F), which show as �.
- Box drawing's diagonals ╱ ╲ ╳.

**Room left:** 3 bases in the first set, 5 in the second, and 168 in the
third. X_TOP and X_MIDDLE have 1 code left each, X_BOTTOM 4, and EDGE 6,
which counts each slice's underlined twin. Splitting a
zone costs 2,240 bytes of frame buffer, 80 bytes for each of the 28 rows.

## The frame buffer

Each of the two 32 KB buffers, at the CPU's WRITETHRU addresses:

| Address | Contents | Bytes |
|---|---|---|
| 0x8000 | the font, 17 lines × 256 codes | 4,352 |
| 0x9100 | codes, 5 zones × 28 rows × 80 | 11,200 |
| 0xbcc0 | foreground colours | 2,240 |
| 0xc580 | background colours | 2,240 |
| 0xce40 | a row of black, for the lines outside the text | 80 |
| 0xce90 | free | 8,560 |
| 0xf000 | line tables | 4,096 |

## Drawing

B is shown. A pass draws the rows changed since the last into A, then shows
A for one frame in COPY, which copies it into B as the display reads it
(docs/vga.md, "Double buffering"), and shows B again. So each change is drawn
once. The event queue ([`crt/include/fructus/events.h`](../crt/include/fructus/events.h)) is emptied into the
screen at the start of each pass, before each row the 80×28 terminal draws,
and all through the two waits for a vertical sync, which wait for the
display's line interrupt at line -32, just after the sync. So the line is
limited by
`put()`, some 550 cycles a byte, and not by drawing: 345600 baud loses
nothing on the scrolling input, and 460800 would take every cycle.

The 80×28 terminal draws from a copy of the screen in `.upper`, taken before
each pass from the rows changed, so that bytes can go on arriving between its
rows. The dense one has no room for a copy and draws from the screen itself,
so it takes no bytes while it draws: its rows are plain copies, some 1,100
cycles each by `memcpy`, and a pass of all 60 is about 65,000 cycles, 60
bytes' time at 230400 baud, which wait in the queue. Either way a buffer
holds one state of the screen, never a mix.

The dense terminal doesn't use COPY: it flips the buffers. Its rows are
cheap enough to draw each change twice, once into each buffer, so it draws a
change into the hidden buffer at once and asks for that buffer to be shown at
line 472's event (the line interrupt is always on), or straight away if the
pass ends after it, before the sync. A buffer asked to be shown is drawn into
again only after the sync, when it is hidden; the line read at the asking says
when that is. From the UART to the beam at the top row:

| frames | the dense one with COPY, as before | flipping |
|---|---|---|
| idle, a byte at a time, mean / worst | 0.57 / 1.06 | 0.57 / 1.06 |
| 230400 baud without a pause, mean / worst | 1.58 / 3.05 | 0.59 / 1.07 |

Measured on [`tools/fcc-run.mjs`](../tools/fcc-run.mjs)'s model of the display, with the cursor hidden
for the second.

## The dense terminal

Built with `-DTERMINAL_DENSE`: the same parser and the same program, on the
display's 5-pixel cells (mode bits 15–14 = `10`). 128×60 cells of 5×8 fill
all 480 lines. The font is Tommy Thorn's Spleentt 5x8, from Frederic Cambus's
Spleen, under the BSD 2-clause licence, with Latin-1 from X11's 5x8.

| | 80×28 | dense, 128×60 |
|---|---|---|
| Characters | the font's 600-odd bases, accents, bidi | Latin-1; box drawing in one weight, in codes 1–15; the rest an empty box |
| Underline | yes | no |
| Colours | 8-bit fg and bg, bold brighter | ANSI's 16, the first 8 for a background; others the nearest |
| A cell | 4 bytes | 2: code, colours |
| Scrolling | line-table pointers | the same |
| Alternate screen | a second screen | the one screen, the primary stashed above 0x8000 |

**Latin-1**, U+00A0–U+00FF, is its own code in the font; the input is UTF-8,
as for the normal terminal. Spleentt's Latin-1 is empty, so [`gen-font5.mjs`](gen-font5.mjs)
makes it. The small letters are Spleentt's, 5 rows tall, under X11's accents in
the two rows above. æ ø þ µ are drawn in the generator to match, and the
capitals, ß, ð and the symbols are X11's 5x8 as they are. Combining accents are
still dropped, so a letter and its accent as two code points show the letter.

**Box drawing** is one weight. A code 1–15 is its arms: up 1, down 2, left
4, right 8. So ─ │ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼ and the half lines ╴ ╵ ╶ ╷ are all of
them. Heavy, double, mixed, dashed and rounded draw as the light shape with
the same arms, through `BOX`, from [`box-arms.mjs`](box-arms.mjs)'s table, which [`gen-font.mjs`](gen-font.mjs)
shares. The diagonals ╱ ╲ ╳ are `/ \ X`.

**Symbols.** ← ↑ → ↓ ▔ … ↔ ↕ ⎿ ✓ ✗ ● are the codes from 0x80, `SYMBOLS` in
[`font5.h`](font5.h), with room for 20 more. ⎿ ✓ ✗ … are drawn in the generator and the
rest are X11's, ← → ↔ moved up a row so that their shafts meet ─. ⏺ ✔ ✘ are
drawn as ● ✓ ✗.

**Punctuation.** Some of what the font lacks is drawn as a character it has,
from `STAND_INS` in [`terminal.cc`](terminal.cc): ‘ and ’, as GNU's tools put round names in
their messages, as the backtick and `'`; “ and ” as `"`; – and — as `-`; • as
·; ❯ as `>`; and ★ ※ and Claude Code's spinner stars as `*`.

**One screen.** At 2 bytes a cell a screen is 15,420 bytes, and only 28K is
writable below 0x8000, so the alternate screen can't have one of its own.
When it comes, [`main.cc`](main.cc) copies the primary into `.upper`, in the processor's
own RAM below the code (0x8f1c–0xcb58 now). Stores up there reach the
processor's RAM only in `DISPLAY_CPU`, so the copy switches the mode for its
duration. When the alternate screen goes, the copy comes back with plain
loads, which WRITETHRU reads from the same RAM.

**The frame buffer:**

| Address | Contents | Bytes |
|---|---|---|
| 0x8000 | the font, 8 lines × 256 codes | 2,048 |
| 0x8800 | codes, 60 rows × 128 | 7,680 |
| 0xa600 | foreground colours | 7,680 |
| 0xc400 | background colours, 8 bpp, 5 wide | 7,680 |
| 0xe200 | a row of black, for lines 480–511 | 128 |
| 0xf000 | line tables | 4,096 |

## Right to left

This follows Egmont Koblinger's
[BiDi in Terminal Emulators](https://terminal-wg.pages.freedesktop.org/bidi/),
at level 1. The cells stay in the order they arrived, so cursor addressing,
insert and delete work unchanged; [`bidi.cc`](bidi.cc) reorders each row only when it
is drawn.

| Sequence | Effect |
|---|---|
| `CSI 8 h` / `CSI 8 l` | implicit (the default) / explicit |
| `CSI 2 SP k` | right to left |
| `CSI 1 SP k`, `CSI 0 SP k` | left to right |
| `CSI ? 2501 h` / `l` | autodetection: the direction from the first strong letter |
| `CSI ? 2500 h` / `l` | box drawing mirrored in right-to-left runs |

Each row stores its four properties in a byte, `Row::bidi`. The terminal
keeps a current set:
- A sequence received with the cursor at the start of a row also changes
  that row.
- A row takes the whole current set when a line feed (LF, VT, FF, IND or
  NEL) lands on it, and when it comes in blank (a scroll, IL or DL, an erase
  of the display, the alternate screen).
- An autowrapped row takes the properties of the row it wrapped from.

**Implicit mode** is the Unicode bidi algorithm (UAX #9) for the classes our
bases can have: L, R, EN, ES, ET, CS, ON and WS. [`gen-font.mjs`](gen-font.mjs) gives every
base its class. [`bidi.cc`](bidi.cc) applies W4–W7, N1–N2, I1–I2, L1, L2 and L4, so:
- Numbers read left to right, and ₪ beside a number stays with it.
- Spaces at the end of a row go to the paragraph's end, the left edge of a
  right-to-left row.
- Brackets and the other mirrored pairs in right-to-left runs show as their
  pair.

**Explicit mode** shows the cells as they are. A right-to-left row is
filled from the right edge, with mirrored characters mirrored.

**Speed:** a row with no right-to-left letter in a left-to-right paragraph
skips all of this. A right-to-left row costs about 18,000 cycles in
`bidi_order` and 38,000 to draw, about twice a left-to-right row's. A pass
that redraws all 28 rows takes about 1.5M cycles with the wait for vertical
sync. The 1,024-byte ring covers 2.2M.

### What is missing

- **Paragraphs are rows.** Koblinger's paragraphs run on across
  soft-wrapped rows. Here each row is reordered by itself, which keeps a
  row's drawing dependent on that row alone. Wrapped text that mixes
  directions can be laid out differently from VTE's.
- **Only level 1.**
  - Embeddings, overrides and isolates (LRE, RLO, FSI and the rest) are
    dropped as zero width.
  - The LRM and RLM marks are dropped too, so they can't steer how a neutral
    character is resolved.
- **No Arabic:** no AL or AN classes, no shaping, no presentation forms.
  The font has no Arabic anyway.
- **Mirroring needs a pair in the font.** The 17 pairs are ( ) < > [ ] { }
  « » ‹ › ≤ ≥ ≪ ≫ ⌈ ⌉ ⌊ ⌋ ⊂ ⊃ ⊆ ⊇ ⊄ ⊅ ⊈ ⊉ ⊊ ⊋ ∈ ∋ ∉ ∌. Mirrored
  characters with no pair, such as ∑ √ ∫ ∂ ∀ ∃ ≈, would need flipped glyphs,
  and are drawn as they are.
- **Box mirroring covers U+2500–U+257F pairs only.** Blocks (▌ ▐ ▖ ▗ ...)
  stay as they are, as the spec suggests.
- **No arrow-key swapping, mode 1243.** Left is always `CSI D`, as in xterm.
- **SCP's second parameter:** values 1 and 2, which move the cursor, are
  ignored, as the spec allows. The SPD aliases (`CSI 0 SP S`, `CSI 3 SP S`)
  aren't recognized.
- **Erased cells are spaces.** The spec treats erased cells as distinct from
  spaces and ignores them inside a row. Here a blank in the middle of a row
  is a space, a neutral. At the end of a row the two behave the same.
- **ED** gives the current properties only to rows it erases whole, not to
  the cursor's row when it's partly erased.
- **Soft reset (`CSI ! p`)** leaves the current bidi properties as they are.
  RIS (`ESC c`) clears them.
- **No reporting:** DECRQM can't ask about modes 8, 2500 or 2501.
- **The cursor** is a block on its cell, wherever that cell is shown. There
  is no I-beam on the side of the cell that shows the character's direction.
- **A wide character** in a right-to-left run is reordered as two cells, �
  and a space.
