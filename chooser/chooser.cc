// chooser.cc - the power-on image: what is in the flash, and start one.
//
//   tools/fcc -Os -mmul -T ld/fructus-writethru.ld chooser/chooser.cc terminal/font5.cc \
//     -o build/chooser
//   just chooser-show          the demo entries in chooser/entries/, in a window
//
// THE ENTRIES are crt/include/fructus/chooser.h's, one at the start of each
// 128 KB section of the flash that has a program, which tools/flash-image.mjs
// --entry writes from tools/chooser-entry.mjs's JSON.  The chooser looks at
// every section's first bytes for them, reads them through the SPI
// port and starts one with fructus_spi_boot, which loads its 64 KB at
// CHOOSER_PAGE (k) and resets, or, for another bitstream, fructus_warm_boot,
// which reconfigures the FPGA and leaves the page at word 0 for it.  The boot
// button always comes back here, in any bitstream.
//
// THE KEYS: left and right choose, Home and End go to the ends, Enter
// starts - on a USB keyboard, or from the UART as a VT100 sends them, ESC [
// D, ESC [ C, ESC [ H, ESC [ F and CR, which is how tests drive it.
//
// THE SCREEN, one frame buffer's 32 KB, drawn whole into the one not shown
// and then shown, so each buffer is a complete picture and nothing is
// copied.  It is drawn in WRITETHRU, and so linked with
// ld/fructus-writethru.ld, which keeps everything written - the globals,
// and the event queue's, which the interrupts write meanwhile - below
// 0x8000, where a store is still the processor's own.  640 x 480, every line's own entries in the line tables:
//
//     24 -  63  the title: the Fructus logo, chooser/logo.h, in the colour
//               font, orange antialiased in colour-font set ORANGE
//     72 -  79  "Model A", 5-pixel text, ending half a cell left of the
//               logo's foot, as the slant would
//     98 - 136  the strip: seven icons at 8 bpp, 90 pixels apart, each with
//               its sprite; the chosen one between yellow bars
//    146 - 193  under each icon its name, version and author, 9 cells of 5
//               pixels in its 18
//    210 - 289  the chosen entry's description, ten lines of 40
//    304 - 463  its QR code, at the right, if it has one: 1 bpp at width 4, so a module
//               is 4 pixels square, a 20-byte row of background repeated for
//               4 lines, with a quiet zone of 4 modules
//    466 - 473  the keys, or what went wrong, and which entry of how many;
//               at the right, under the QR code, its URL
//
// THE BUFFER, as the processor addresses it in WRITETHRU, 0x8000 on:
//
//     0x0000  the strip, 39 lines of 640 bytes, 624      24352
//             apart: see STRIP_LINE
//     0x5f20  the keys' line, 128 codes                    128
//     0x5fa0  the title's colours, 80                       80
//     0x5ff0  unused                                       400
//     0x6180  the font: 128 codes of 5 x 8, font5's       1024
//     0x6580  the names, six rows of 128 codes             768
//     0x6880  the description, ten rows 44 apart           440
//     0x6a38  the QR code, 32 rows of 20 bytes             640
//     0x6cb8  its quiet zone's row                          20
//     0x6ccc  the title's codes, five rows 24 apart        120
//     0x6d44  unused                                        44
//     0x6d70  the names' colours, 128                      128
//     0x6df0  the description's colours, 128               128
//     0x6e70  the keys' line's colours                     128
//     0x6ef0  the title's highlight colours, 80             80
//     0x6f40  unused                                        28
//     0x6f5c  the blank background, 80 bytes at 1 bpp       80
//     0x6fac  "Model A"'s line, 44 codes                    44
//     0x6fd8  unused                                        40
//     0x7000  the line tables
//
// A 5-PIXEL TEXT LINE READS 128 CODES, and the keys' line and the
// description use 40: a row of them is 44 bytes, and its columns 44 -
// 127 show what follows it in the buffer, in colour 0, black, on the black
// background, which is nothing.  Columns 40 - 43 are a row's own spaces.
// That is why the QR code is below the description and not beside it: the
// codes past a row's 44th would print over its light modules.  The title's
// lines read 80 codes of the colour font, and its rows use 24: past them its
// colour is set DARK, black.
//
// THE COLOUR FONT SHARES THE 5-PIXEL ONE'S ROOM.  Glyph row y of code c is
// the word at font + 128 y + 2c, with font_line y, and the 5-pixel font's
// byte at font + 128 y + c, with font_line 2y: the same 128 bytes a row.
// The title's 10 glyphs are codes 0 - 9, in bytes 0 - 19 of each row,
// where the 5-pixel font has its control codes, which nothing shows.
//
// THE SPRITES are the icons' own, one each, sprites 1 - 7 for the seven
// places.  A place's sprite has two patterns, 2p and 2p + 1, and a new look
// goes into the one not shown before the sprite is moved to it, and two
// palette entries, colours 2p + 1 and 2p + 2; colour 15 is white, every
// sprite's third.  A look and a step are read from the flash when they are
// needed, in the vertical blank: 128 bytes and 4.
#include <fructus/chooser.h>
#include <fructus/display.h>
#include <fructus/events.h>
#include <fructus/jumpers.h>
#include <fructus/spi.h>
#include <fructus/uart.h>
#include <string.h>

#include "../terminal/font5.h"
#include "logo.h"

namespace {

// --- the screen -------------------------------------------------------------

constexpr int PLACES = 7;                       // icons on the screen at once
constexpr int PITCH = 90;
constexpr int ICON_X = 22;                      // place p's icon at 22 + 90 p
constexpr int FIELD_CELL = 5;                   // its text at cell 5 + 18 p
constexpr int TITLE_Y = 24, MODEL_Y = 72, STRIP_Y = 98, NAMES_Y = 146, DESC_Y = 210, QR_Y = 304, KEYS_Y = 466;
constexpr int TITLE_CELL = 4;                   // the title's first column
constexpr int TITLE_ROW = TITLE_COLS;           // its rows' codes, apart
constexpr uint8_t ORANGE = 4;                   // colour-font set 4, the logo's ramp
constexpr uint8_t SHINE = 5;                    // set 5, the highlight's: 0 - 3 are the sprites'
constexpr uint8_t DARK = 6;                     // set 6, black: the title lines' other cells
constexpr int NAME_ROWS = 6;
constexpr int TEXT_CELL = 3;                    // the 40-cell lines' first
constexpr int ROW = 44;                         // a 40-cell line's bytes
constexpr int QUIET = 4;                        // modules of quiet zone
constexpr int QR_UNITS = 160;                   // a QR row's pixels, 4 wide
constexpr int QR_ROW = QR_UNITS / 8;
constexpr int QR_MARGIN = 6;                    // units, 24 pixels, from the screen's right edge
constexpr int URL_END = 4 * (QR_UNITS - QR_MARGIN) / 5;    // the URL's cells end under the QR code's
static_assert(URL_END - CHOOSER_URL >= TEXT_CELL + CHOOSER_LINE, "the URL right of the keys");

// THE STRIP'S LINES OVERLAP: each starts STRIP_LINE bytes after the one
// above, so its last 16 bytes are the next one's first 16.  Both are black,
// left and right of the bars, and a background pointer has to be even.
constexpr int STRIP_LINE = 624;
static_assert(ICON_X - 5 >= 640 - STRIP_LINE && STRIP_LINE % 2 == 0, "the strip's left edge black");
static_assert(640 - (ICON_X + PITCH * (PLACES - 1) + CHOOSER_ICON_W + 5) >= 640 - STRIP_LINE,
              "the strip's right edge black");
constexpr uint16_t STRIP = 0x8000, FONT_AT = 0xe180, NAMES = 0xe580, DESC = 0xe880, QR = 0xea38,
                   QUIET_ROW = 0xecb8, TITLE = 0xeccc, KEYS = 0xdf20, NAME_INK = 0xed70,
                   INK = 0xedf0, KEY_INK = 0xee70, TITLE_HI = 0xeef0, TITLE_INK = 0xdfa0,
                   BLANK = 0xef5c, MODEL = 0xefac, END = 0xefd8;
// The title's colour lines are 80 bytes, as a colour-font line reads: the
// logo's cells in ORANGE or SHINE and the rest DARK, for the codes past the
// logo's, which are whatever follows them.
static_assert(KEYS + 128 == TITLE_INK && TITLE_INK + 80 <= FONT_AT && TITLE_HI + 80 <= BLANK,
              "the title's colours");
static_assert(STRIP + STRIP_LINE * (CHOOSER_ICON_H - 1) + 640 <= KEYS && KEYS + 128 <= FONT_AT, "the keys' line");
static_assert(TITLE + TITLE_ROWS * TITLE_ROW <= NAME_INK && MODEL + ROW == END, "the lines' codes");
static_assert(QR_Y + 4 * (CHOOSER_QR_MAX + 2 * QUIET) <= KEYS_Y, "the largest QR code above the keys");
static_assert(TITLE_COLS <= TITLE_ROW, "the title's rows");
static_assert(TITLE_GLYPHS <= 16, "the title's glyphs, in the 5-pixel font's codes 0 - 15");
static_assert(END <= 0xf000, "the buffer's data runs into the line tables");
static_assert(DESC + CHOOSER_LINES * ROW == QR, "the description's rows");
static_assert(QR + CHOOSER_QR_MAX * QR_ROW == QUIET_ROW, "the QR code's rows");

constexpr uint8_t BLACK = DISPLAY_RGB(0, 0, 0), WHITE = DISPLAY_RGB(5, 5, 5),
                  YELLOW = DISPLAY_RGB(5, 5, 0), GREY = DISPLAY_RGB(3, 3, 3),
                  DIM = DISPLAY_RGB(2, 2, 3);

uint8_t *at(uint16_t a) { return (uint8_t *) (uintptr_t) a; }

// --- what is in the flash ----------------------------------------------------

uint8_t used[CHOOSER_SECTIONS];                 // the sections with a program
int count;
int chosen, first;                              // of used[], and the leftmost shown

// An entry's first bytes: what it is.
struct head {
  char magic[8];
  uint8_t id[8], version, kind, qr_size, reserved;
  char bitstream[CHOOSER_NAME];
  uint16_t bitstream_version;
};
#define AT(field) __builtin_offsetof(chooser_entry, field)
static_assert(sizeof(head) == AT(name) && __builtin_offsetof(head, bitstream) == AT(bitstream), "head");

void read_entry(int slot, uint16_t offset, void *buf, uint16_t n) {
  fructus_flash_read(CHOOSER_ENTRY(slot) + offset, buf, n);
}

head read_head(int slot) {
  head t;
  read_entry(slot, 0, &t, sizeof t);
  return t;
}

// There is a package of this kind.
bool is_package(const head &t, int kind) {
  return !memcmp(t.magic, CHOOSER_MAGIC, 8) && t.version == CHOOSER_VERSION && t.kind == kind;
}

// The bitstream t's program needs: 1 - 3, or 0, the one this runs on, or -1
// if the flash has none that will do.  The FPGA sent to an empty one would
// not come back.
int find_bitstream(const head &t) {
  if (!t.bitstream[0]) return 0;
  for (int b = 1; b <= 3; b++) {
    head h = read_head(CHOOSER_BITSTREAM_SECTION(b));
    if (is_package(h, CHOOSER_BITSTREAM) && !memcmp(h.bitstream, t.bitstream, CHOOSER_NAME)
        && h.bitstream_version >= t.bitstream_version) return b;
  }
  return -1;
}

// Every section, the bitstreams' too: one with no bitstream may have a
// program.
void find_entries() {
  count = 0;
  for (int k = 0; k < CHOOSER_SECTIONS; k++) {
    head t = read_head(k);
    if (is_package(t, CHOOSER_PROGRAM))
      used[count++] = k;
  }
}

// --- the display's mode ----------------------------------------------------

// A store sees a mode write from the third instruction after it, hence the
// nops; the barrier keeps the compiler's stores on their side.
bool showing_a;

void set_mode(uint16_t m) {
  DISPLAY_MODE = m;
  __asm__ volatile("nop\n\tnop" ::: "memory");
}

// --- the sprites -------------------------------------------------------------

struct place {
  int8_t slot;                                  // the entry's, or -1 for none
  uint8_t step;                                 // in its timeline
  uint8_t left;                                 // frames still to show it
  bool forever;                                 // its frames was 0
  int8_t look;                                  // shown, or -1
  uint8_t pattern;                              // of its two, the one shown
};
place places[PLACES];

void hide(int p) {
  display_set_sprite(1 + p, 0, -42, 0, 0, 0, 0, 0);
}

// Step `places[p].step' of its timeline, from the flash.
chooser_step read_step(const place &q) {
  chooser_step s;
  read_entry(q.slot, AT(timeline) + 4 * q.step, &s, 4);
  return s;
}

// In the vertical blank: each place's sprite a frame on.
void animate() {
  for (int p = 0; p < PLACES; p++) {
    place &q = places[p];
    if (q.slot < 0 || q.forever) continue;
    if (q.left > 1) { q.left--; continue; }
    chooser_step s = read_step(q);
    if (s.look == CHOOSER_RESTART) {
      q.step = 0;
      s = read_step(q);
      if (s.look == CHOOSER_RESTART || s.look >= CHOOSER_LOOKS) {   // no sprite
        q.forever = true;
        hide(p);
        continue;
      }
    }
    if (s.look >= CHOOSER_LOOKS) { q.forever = true; hide(p); continue; }
    unsigned pat = 2 * p + q.pattern;
    if (s.look != q.look) {
      chooser_look l;
      read_entry(q.slot, AT(looks) + 128 * s.look, &l, sizeof l);
      q.pattern ^= 1;
      pat = 2 * p + q.pattern;
      display_set_pattern(pat, l.pattern);
      display_set_palette(DISPLAY_SPRITE_COLOUR(2 * p + 1), &l.colour1, 2);
      q.look = s.look;
    }
    display_set_sprite(1 + p, ICON_X + PITCH * p + s.x, STRIP_Y + s.y, pat, 0, 2 * p + 1, 2 * p + 2, 15);
    q.forever = s.frames == 0;
    q.left = s.frames;
    q.step++;
  }
}

// The places afresh, for what is shown now: each from its first step at the
// next vertical blank.
void restart_sprites() {
  for (int p = 0; p < PLACES; p++) {
    int i = first + p;
    places[p] = { (int8_t) (i < count ? used[i] : -1), 0, 0, false, -1, 0 };
    hide(p);
  }
}

// --- drawing, in WRITETHRU: stores above 0x8000 land in the buffer, and
// loads there are the program's, so nothing is read back from it -------------

// n bytes of text at `to', ASCII with anything else a space, padded with
// spaces to `width'.
void put_text(uint16_t to, const char *s, int n, int width) {
  uint8_t *d = at(to);
  for (int i = 0; i < width; i++) {
    char c = i < n ? s[i] : ' ';
    d[i] = c > ' ' && c < 127 ? c : ' ';
  }
}

// A 9-cell field centred in its 9: its spaces at the end moved half to the front.
void put_field(uint16_t to, const char *s) {
  int n = CHOOSER_FIELD;
  while (n > 0 && (s[n - 1] == ' ' || s[n - 1] == 0)) n--;
  int pad = (CHOOSER_FIELD - n) / 2;
  char buf[CHOOSER_FIELD];
  for (int i = 0; i < CHOOSER_FIELD; i++) buf[i] = i >= pad && i < pad + n ? s[i - pad] : ' ';
  put_text(to, buf, CHOOSER_FIELD, CHOOSER_FIELD);
}

void put_string(uint16_t to, const char *s) { put_text(to, s, strlen(s), ROW); }

// The decimal digits of v into buf, returning the end.
char *decimal(char *buf, int v) {
  if (v >= 10) buf = decimal(buf, v / 10);
  *buf++ = '0' + v % 10;
  return buf;
}

void draw_font() {
  using terminal::FONT;
  for (int r = 0; r < terminal::LINES; r++) {
    uint8_t *d = at(FONT_AT + 128 * r);
    memcpy(d, &FONT[256 * r], 128);
    // The title's glyphs over codes 0 - 31, as the colour font has them.
    uint16_t *w = (uint16_t *) d;
    for (int c = 0; c < TITLE_GLYPHS; c++) w[c] = TITLE_GLYPH[c][r];
  }
}

void draw_strip(int chosen_place) {
  memset(at(STRIP), BLACK, STRIP_LINE * (CHOOSER_ICON_H - 1) + 640);
  uint8_t row[CHOOSER_ICON_W];
  for (int p = 0; p < PLACES && first + p < count; p++) {
    int slot = used[first + p], x = ICON_X + PITCH * p;
    for (int y = 0; y < CHOOSER_ICON_H; y++) {
      read_entry(slot, AT(icon) + CHOOSER_ICON_W * y, row, sizeof row);
      memcpy(at(STRIP + STRIP_LINE * y + x), row, sizeof row);
    }
  }
  // The chosen one's bars, two pixels wide, three off each side.
  if (chosen_place < 0) return;
  int x = ICON_X + PITCH * chosen_place;
  for (int y = 0; y < CHOOSER_ICON_H; y++) {
    uint8_t *line = at(STRIP + STRIP_LINE * y);
    line[x - 5] = line[x - 4] = line[x + CHOOSER_ICON_W + 3] = line[x + CHOOSER_ICON_W + 4] = YELLOW;
  }
}

void draw_names(int chosen_place) {
  uint8_t ink[128];
  memset(ink, BLACK, sizeof ink);
  for (int r = 0; r < NAME_ROWS; r++) put_text(NAMES + 128 * r, "", 0, 128);
  for (int p = 0; p < PLACES && first + p < count; p++) {
    char fields[NAME_ROWS][CHOOSER_FIELD];        // the names, version and author
    read_entry(used[first + p], AT(name), fields, sizeof fields);
    int cell = FIELD_CELL + 18 * p;
    for (int r = 0; r < NAME_ROWS; r++) put_field(NAMES + 128 * r + cell, fields[r]);
    memset(ink + cell, p == chosen_place ? YELLOW : GREY, CHOOSER_FIELD);
  }
  memcpy(at(NAME_INK), ink, sizeof ink);
}

// The description and the QR code of the entry chosen; the QR code's size,
// 0 for none.
int draw_details(int slot) {
  char line[CHOOSER_LINE];
  for (int r = 0; r < CHOOSER_LINES; r++) {
    if (slot < 0) { put_text(DESC + ROW * r, "", 0, ROW); continue; }
    read_entry(slot, AT(description) + CHOOSER_LINE * r, line, sizeof line);
    put_text(DESC + ROW * r, "", 0, TEXT_CELL);
    put_text(DESC + ROW * r + TEXT_CELL, line, CHOOSER_LINE, ROW - TEXT_CELL);
  }
  int size = slot >= 0 ? read_head(slot).qr_size : 0;
  if (size > CHOOSER_QR_MAX) size = 0;
  // Light is 1, palette entry 251: the quiet zone and the light modules,
  // QR_MARGIN from the right of the 160.
  int x0 = QR_UNITS - QR_MARGIN - size - 2 * QUIET, x1 = x0 + size + 2 * QUIET;
  uint8_t quiet[QR_ROW], row[QR_ROW], modules[CHOOSER_QR_MAX / 8];
  memset(quiet, 0, sizeof quiet);
  for (int x = x0; x < x1; x++) quiet[x >> 3] |= 1 << (x & 7);
  memcpy(at(QUIET_ROW), quiet, sizeof quiet);
  for (int y = 0; y < size; y++) {
    read_entry(slot, AT(qr) + 4 * y, modules, sizeof modules);
    memcpy(row, quiet, sizeof row);
    for (int x = 0; x < size; x++)
      if (modules[x >> 3] >> (x & 7) & 1) {
        int u = x0 + QUIET + x;
        row[u >> 3] &= ~(1 << (u & 7));
      }
    memcpy(at(QR + QR_ROW * y), row, sizeof row);
  }
  return size;
}

void draw_tables(int qr_size) {
  uint16_t blank_bg = BLANK | DISPLAY_NO_TEXT;
  int qr_end = QR_Y + (qr_size ? 4 * (qr_size + 2 * QUIET) : 0);
  for (int n = 0; n < 480; n++) {
    uint16_t bg = blank_bg, chars = 0x8000, colours = 0x8000, lm = DISPLAY_1BPP_248;
    auto text = [&](uint16_t c, uint16_t k, int top) {
      bg = BLANK;
      chars = c;
      colours = k;
      lm = DISPLAY_NARROW_FONT | DISPLAY_1BPP_248 | DISPLAY_FONT_LINE(2 * (n - top));
    };
    if (n >= TITLE_Y && n < TITLE_Y + 8 * TITLE_ROWS) {
      int row = (n - TITLE_Y) / 8;
      bg = BLANK;
      chars = TITLE + TITLE_ROW * row - TITLE_CELL;
      colours = TITLE_INK;
      lm = DISPLAY_COLOUR_FONT | DISPLAY_1BPP_248 | DISPLAY_FONT_LINE((n - TITLE_Y) % 8);
    } else if (n >= MODEL_Y && n < MODEL_Y + 8) {
      text(MODEL, INK, MODEL_Y);
    } else if (n >= STRIP_Y && n < STRIP_Y + CHOOSER_ICON_H) {
      bg = (STRIP + STRIP_LINE * (n - STRIP_Y)) | DISPLAY_NO_TEXT;
      lm = DISPLAY_8BPP | DISPLAY_WIDTH(1);
    } else if (n >= NAMES_Y && n < NAMES_Y + 8 * NAME_ROWS)
      text(NAMES + 128 * ((n - NAMES_Y) / 8), NAME_INK, NAMES_Y + 8 * ((n - NAMES_Y) / 8));
    else if (n >= DESC_Y && n < DESC_Y + 8 * CHOOSER_LINES)
      text(DESC + ROW * ((n - DESC_Y) / 8), INK, DESC_Y + 8 * ((n - DESC_Y) / 8));
    else if (n >= QR_Y && n < qr_end) {
      int m = (n - QR_Y) / 4 - QUIET;          // the module row
      bg = (m >= 0 && m < qr_size ? QR + QR_ROW * m : QUIET_ROW) | DISPLAY_NO_TEXT;
      lm = DISPLAY_1BPP_250 | DISPLAY_WIDTH(4);
    } else if (n >= KEYS_Y && n < KEYS_Y + 8) text(KEYS, KEY_INK, KEYS_Y);
    DISPLAY_BACKGROUND[n] = bg;
    DISPLAY_CHARS[n] = chars;
    DISPLAY_COLOURS[n] = colours;
    DISPLAY_LINEMODE[n] = lm;
  }
}

// --- the title's highlight ----------------------------------------------------

// Every SHINE_PERIOD frames a yellow band SHINE_LINES high moves down the
// logo a line a frame, entering at its top and leaving at its bottom.  The
// colour pointers are in the line tables, in the buffer, and the buffer
// shown can't be written: so each frame of a pass writes the hidden one's 40
// and flips.  The picture is otherwise the same in both, redraw() sees to
// that.  Two frames after the band has gone set both back to orange.
constexpr int SHINE_PERIOD = 300;               // frames: 5 seconds
constexpr int SHINE_LINES = 8;
constexpr int SHINE_PASS = 8 * TITLE_ROWS + SHINE_LINES - 1 + 2;
uint16_t shine_clock;

// A title colour line, the logo's cells in set s: into the buffer not
// shown for the highlight, as COPY doesn't copy it while no line reads it.
void draw_title_ink(uint16_t to, uint8_t s) {
  uint8_t ink[80];
  memset(ink, DARK, sizeof ink);
  memset(ink + TITLE_CELL, s, TITLE_COLS);
  memcpy(at(to), ink, sizeof ink);
}

void draw_shine_ink() {
  draw_title_ink(TITLE_HI, SHINE);
}
void shine() {
  int t = shine_clock - (SHINE_PERIOD - SHINE_PASS);
  if (++shine_clock == SHINE_PERIOD) shine_clock = 0;
  if (t < 0) return;
  int top = t - (SHINE_LINES - 1);              // the band's first line in the logo
  bool a = showing_a;
  set_mode((a ? DISPLAY_SHOW_A : 0) | DISPLAY_WRITETHRU);
  draw_shine_ink();
  for (int n = 0; n < 8 * TITLE_ROWS; n++)
    DISPLAY_COLOURS[TITLE_Y + n] = n >= top && n < top + SHINE_LINES ? TITLE_HI : TITLE_INK;
  set_mode(a ? 0 : DISPLAY_SHOW_A);
  showing_a = !a;
}

// A USB device has not answered, as a full-speed one doesn't on a-chooser's
// port: said until the next key.
bool unsupported;

// The whole picture, into A, and then shown and copied to B, so that the two
// are the same but for the title's highlight, and shine() can flip between
// them.  The copy is only of what the display reads, which is all of the
// picture but the highlight's colours: shine() writes those itself.
void redraw() {
  if (showing_a) {                              // B shown, so A can be drawn
    set_mode(DISPLAY_CPU);
    showing_a = false;
    display_sync();
  }
  int chosen_place = chosen - first;
  int slot = count ? used[chosen] : -1;
  const char *keys = "Left/right choose, Enter starts";
  char need[16 + CHOOSER_NAME + 8] = "Needs bitstream ";
  if (unsupported) keys = "That USB device needs full speed";
  else if (!count) keys = "Nothing in the flash";
  else {
    head t = read_head(slot);
    if (find_bitstream(t) < 0) {
      char *p = need + 16;
      for (int i = 0; i < CHOOSER_NAME && t.bitstream[i]; i++) *p++ = t.bitstream[i];
      *p++ = ' ';
      *decimal(p, t.bitstream_version) = 0;
      keys = need;
    }
  }

  set_mode(DISPLAY_WRITETHRU);
  draw_font();
  draw_strip(count ? chosen_place : -1);
  draw_names(count ? chosen_place : -1);
  int qr_size = draw_details(slot);
  for (int r = 0; r < TITLE_ROWS; r++) {
    uint8_t row[TITLE_ROW] = {};
    memcpy(row, TITLE_CODES[r], TITLE_COLS);
    memcpy(at(TITLE + TITLE_ROW * r), row, TITLE_ROW);
  }
  draw_title_ink(TITLE_INK, ORANGE);
  draw_shine_ink();
  // "Model A", ending half a cell left of the logo's foot, in 5-pixel cells.
  constexpr char MODEL_NAME[] = "Model A";
  constexpr int MODEL_LEN = sizeof MODEL_NAME - 1;
  constexpr int MODEL_END = (8 * TITLE_CELL + TITLE_FOOT - 4 + 2) / 5;
  static_assert(MODEL_END - MODEL_LEN >= TEXT_CELL && MODEL_END <= TEXT_CELL + CHOOSER_LINE,
                "Model A in the white of INK");
  put_text(MODEL, "", 0, MODEL_END - MODEL_LEN);
  put_text(MODEL + MODEL_END - MODEL_LEN, MODEL_NAME, MODEL_LEN, ROW - (MODEL_END - MODEL_LEN));
  // The keys, or what went wrong; and which entry, of how many.
  char line[ROW - TEXT_CELL];
  memset(line, ' ', sizeof line);
  memcpy(line, keys, strlen(keys));
  if (count) {
    char *t = line + 33;
    t = decimal(t, chosen + 1);
    *t++ = '/';
    decimal(t, count);
  }
  put_text(KEYS, "", 0, TEXT_CELL);
  put_text(KEYS + TEXT_CELL, line, sizeof line, 128 - TEXT_CELL);
  // The chosen one's URL, if it has a QR code: right-justified, to end
  // under the QR code's right edge.
  char url[CHOOSER_URL];
  int url_len = 0;
  if (qr_size) {
    read_entry(slot, AT(url), url, sizeof url);
    url_len = sizeof url;
    while (url_len > 0 && (url[url_len - 1] == ' ' || url[url_len - 1] == 0)) url_len--;
  }
  put_text(KEYS + URL_END - url_len, url, url_len, url_len);
  uint8_t ink[128];
  memset(ink, BLACK, sizeof ink);
  memset(ink + TEXT_CELL, WHITE, CHOOSER_LINE);
  memcpy(at(INK), ink, sizeof ink);
  memset(ink + TEXT_CELL, DIM, CHOOSER_LINE);
  memset(ink + URL_END - url_len, GREY, url_len);
  memcpy(at(KEY_INK), ink, sizeof ink);
  memset(at(BLANK), 0, 80);
  draw_tables(qr_size);

  // Show A, and copy it to B: COPY held for two frame times covers one.
  set_mode(DISPLAY_SHOW_A | DISPLAY_COPY);
  display_sync();
  display_sync();
  set_mode(DISPLAY_SHOW_A);
  showing_a = true;
  restart_sprites();
}

// --- the keys ---------------------------------------------------------------

// THE DISPLAY AS AT POWER-UP, for the program started: a reset clears none
// of its registers, so the chooser puts back what it changed.  B shown, in
// CPU mode, once the sync has passed; the palette entries and sprites it
// set - 248 - 251, the font sets ORANGE and SHINE, the sprite colours - at
// zero, as the block RAM comes up; the font at 0x6000.  B keeps the
// chooser's picture until the program draws its own.
void hand_over() {
  DISPLAY_LINE_IRQ_WORD = 0;
  set_mode(DISPLAY_CPU);
  display_sync();
  const uint8_t zero[16] = {};
  display_set_palette(248, zero, 4);
  display_set_palette(DISPLAY_FONT_SET(ORANGE, 1), zero, 3);
  display_set_palette(DISPLAY_FONT_SET(SHINE, 1), zero, 3);
  display_set_palette(DISPLAY_SPRITE_COLOUR(1), zero, 15);
  for (int s = 0; s < 16; s++) display_set_sprite(s, -48, -42, 0, 0, 0, 0, 0);
  DISPLAY_FONT = 0x6000;
}

void start() {
  if (!count) return;
  head t = read_head(used[chosen]);
  int bitstream = find_bitstream(t);
  if (bitstream < 0) return;                     // redraw() has said so
  hand_over();
  const char *s = "chooser: starting section ";
  while (*s) fructus_uart_putc(*s++);
  char num[4], *e = decimal(num, used[chosen]);
  for (char *c = num; c < e; c++) fructus_uart_putc(*c);
  fructus_uart_putc('\n');
  while (fructus_io_load(&__uart_status) & FRUCTUS_UART_BUSY) ;
  // Bitstream 0's entries by a soft boot, the others' by a warm boot: the
  // record at word 0 says which page their bitstream is to load.
  if (bitstream == 0) fructus_spi_boot(CHOOSER_PAGE(used[chosen]));
  fructus_warm_boot(bitstream, CHOOSER_PAGE(used[chosen]));
}

void move(int to) {
  if (!count) return;
  if (to < 0) to = 0;
  if (to >= count) to = count - 1;
  if (to == chosen) return;
  chosen = to;
  if (chosen < first) first = chosen;
  if (chosen >= first + PLACES) first = chosen - PLACES + 1;
  redraw();
}

enum key { NONE, LEFT, RIGHT, HOME, END_KEY, ENTER };

void act(key k) {
  unsupported = false;
  switch (k) {
  case LEFT: move(chosen - 1); break;
  case RIGHT: move(chosen + 1); break;
  case HOME: move(0); break;
  case END_KEY: move(count - 1); break;
  case ENTER: start(); break;
  case NONE: break;
  }
}

void typed(struct event *e, void *) {
  auto *k = (const event_key *) e->data;
  if (!k->down) return;
  switch (k->usage) {
  case 0x50: act(LEFT); break;
  case 0x4f: act(RIGHT); break;
  case 0x4a: act(HOME); break;
  case 0x4d: act(END_KEY); break;
  case 0x28: case 0x58: act(ENTER); break;
  }
}

void not_supported(struct event *, void *) {
  unsupported = true;
  redraw();
}

// The UART's bytes, as a VT100 sends the same keys.
uint8_t escape;                                 // 0, 1 after ESC, 2 after ESC [

void bytes(struct event *e, void *) {
  for (int i = 0; i < e->length; i++) {
    uint8_t c = e->data[i];
    if (escape == 1) { escape = c == '[' ? 2 : 0; continue; }
    if (escape == 2) {
      escape = 0;
      act(c == 'D' ? LEFT : c == 'C' ? RIGHT : c == 'H' ? HOME : c == 'F' ? END_KEY : NONE);
      continue;
    }
    if (c == 0x1b) escape = 1;
    else if (c == '\r' || c == '\n') act(ENTER);
  }
}

// The first line after the picture: the vertical blank's start.
constexpr int16_t BLANK_LINE = 480;

void line(struct event *, void *) {
  shine();                                      // first: its flip must be asked before the sync
  animate();
}

// THE UPDATER JUMPER, Model B's J11 pins 3-4: start the updater at once,
// before anything is drawn, if the flash has its bitstream, fructus/
// chooser.h's CHOOSER_UPDATER; else the chooser carries on.  Every boot
// into bitstream 0 asks, so with the jumper left on the updater's boot
// button, which comes back here, starts the updater again.
void updater() {
  if (!(fructus_jumpers() & FRUCTUS_JUMPER_UPDATER)) return;
  head t = {};
  memcpy(t.bitstream, CHOOSER_UPDATER, sizeof CHOOSER_UPDATER);
  int b = find_bitstream(t);
  if (b > 0)
    fructus_warm_boot(b, CHOOSER_PAGE(CHOOSER_UPDATER_SECTION));
  const char *s = "chooser: the updater jumper is fitted, but there is no updater bitstream\n";
  while (*s) fructus_uart_putc(*s++);
}

}  // namespace

int main() {
  updater();
  DISPLAY_FONT = FONT_AT;
  const uint8_t palette[4] = { BLACK, WHITE, BLACK, GREY };     // 248 - 251: 251 the QR code's light
  display_set_palette(248, palette, 4);
  display_set_palette(DISPLAY_SPRITE_COLOUR(15), &WHITE, 1);
  const uint8_t orange[3] = { DISPLAY_RGB(3, 1, 0), DISPLAY_RGB(4, 2, 0), DISPLAY_RGB(5, 3, 0) };
  display_set_palette(DISPLAY_FONT_SET(ORANGE, 1), orange, 3);   // chooser/logo.mjs's ORANGE
  const uint8_t yellow[3] = { DISPLAY_RGB(3, 3, 0), DISPLAY_RGB(4, 4, 1), DISPLAY_RGB(5, 5, 2) };
  display_set_palette(DISPLAY_FONT_SET(SHINE, 1), yellow, 3);
  const uint8_t dark[3] = { BLACK, BLACK, BLACK };
  display_set_palette(DISPLAY_FONT_SET(DARK, 1), dark, 3);     // 0, black, as at power-up
  for (int s = 0; s < 16; s++) display_set_sprite(s, 0, -42, 0, 0, 0, 0, 0);
  find_entries();
  showing_a = false;                            // B is shown at power-up, so A is drawn first
  redraw();

  events_on(events_uart_rx(), bytes, nullptr);
  events_on(events_usb_keyboard(), typed, nullptr);
  events_on(EVENT_UNSUPPORTED, not_supported, nullptr);
  events_on(events_display_line(), line, nullptr);
  fructus_events.line[0] = BLANK_LINE;
  fructus_events.line[1] = EVENT_NO_LINE;
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
  const char *s = "chooser: ready\n";
  while (*s) fructus_uart_putc(*s++);
  events_run();
}
