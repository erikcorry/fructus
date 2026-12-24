// screen.cc - the updater's screen.
//
// 28 ROWS OF 80 CHARACTERS in the terminal's 8 x 17 font, on 476 of the 480
// lines: the 32 sections in two columns, J11's pins 1-2, what is being done
// and how far it is, and a red band when the board must not be unplugged.
//
// NOTHING HERE WAITS, as the PC on the USB-C would wait too.  screen_work ()
// draws at most one row and returns.  The buffer shown can't be written, so a
// change is drawn into the hidden one, that one is shown, and then it is drawn
// into the other: a row has a bit in `dirty' for each buffer that lacks it.
// A change of buffer is taken at a vertical sync, which has passed once a
// whole blank has: one that had begun before the change may have had its sync.
//
// A ROW'S PAPER is 80 bytes at 8 bpp, 8 columns a pixel: a colour behind
// each character.  The bar is nothing but paper.
//
// In WRITETHRU the program's globals can't be written: a row is made in
// locals, on the stack, and only its copying is in that mode.  Linked with
// ld/fructus-writethru.ld, as the font goes from one half to the other.
#include "screen.h"

#include <fructus/display.h>
#include <fructus/jumpers.h>
#include <fructus/spi.h>
#include <string.h>

#include "../terminal/font.h"

namespace {

constexpr int ROWS = 28, COLS = 80, TOP = 2;
static_assert(TOP + ROWS * terminal::LINES <= 480, "the rows fit");
constexpr uint16_t CODES = 0x8000, INK = 0x9000, PAPER = 0xa000, FONT_AT = 0xe000;
constexpr int GLYPHS = 128;                     // the font's codes, ASCII, and a font row's bytes

enum : uint8_t { TITLE_ROW = 0, SECTIONS_ROW = 2, PINS_ROW = 19, DOING_ROW = 21, BAR_ROW = 22,
                 WARNING_ROW = 24, HELP_ROW = 26 };
constexpr int PER_COLUMN = CHOOSER_SECTIONS / 2;
constexpr int BAR = 64, BAR_AT = 8;             // cells

constexpr uint8_t BLACK = DISPLAY_RGB(0, 0, 0), WHITE = DISPLAY_RGB(5, 5, 5), GREY = DISPLAY_RGB(3, 3, 3),
                  DIM = DISPLAY_RGB(2, 2, 2), YELLOW = DISPLAY_RGB(5, 5, 0), GREEN = DISPLAY_RGB(0, 4, 0),
                  RED = DISPLAY_RGB(4, 0, 0), BLUE = DISPLAY_RGB(0, 0, 3), TROUGH = DISPLAY_RGB(1, 1, 1);

uint8_t *at(uint16_t a) { return (uint8_t *) (uintptr_t) a; }

// --- what there is to show ------------------------------------------------------

struct section {
  char name[2 * CHOOSER_FIELD + 1];             // padded with spaces; all of them for none
  char version[CHOOSER_FIELD];
};
section sections[CHOOSER_SECTIONS];
uint32_t stale;                                 // those to read from the flash again
char file[sizeof section::name];
uint8_t doing, target, why;
uint8_t cells;                                  // of the bar
uint8_t kb;                                     // received, 0 - 128
uint8_t broken;                                 // of the first four, by bits
bool pins, pins_then;                           // fitted, and when it was refused

// --- the two buffers --------------------------------------------------------------

constexpr uint32_t ALL = (1ul << ROWS) - 1;
uint32_t dirty[2];                              // rows that A and B lack
bool showing_a, drawn;                          // drawn: the hidden one has something new
enum : uint8_t { SHOWN, IN_BLANK, TO_BLANK, ANY_TIME } turning;   // the last three until the buffer has changed

void touch(int row) {
  dirty[0] |= 1ul << row;
  dirty[1] |= 1ul << row;
}

// A store sees a mode write from the third instruction after it.
void set_mode(uint16_t m) {
  DISPLAY_MODE = m;
  __asm__ volatile("nop\n\tnop" ::: "memory");
}

struct line {
  uint8_t code[COLS], ink[COLS], paper[COLS];
  void clear(uint8_t back = BLACK) {
    memset(code, ' ', COLS);
    memset(ink, WHITE, COLS);
    memset(paper, back, COLS);
  }
  // n characters of s at most; the column after.
  int put(int col, const char *s, uint8_t colour, int n = COLS) {
    for (; n && *s && col < COLS; n--, s++, col++) {
      code[col] = *s >= ' ' && *s < 127 ? *s : ' ';
      ink[col] = colour;
    }
    return col;
  }
  int number(int col, unsigned v, uint8_t colour) {
    char digits[3];
    int n = 0;
    do digits[n++] = '0' + v % 10; while (v /= 10);
    while (n) col = put(col, &digits[--n], colour, 1);
    return col;
  }
};

// --- the rows -----------------------------------------------------------------------

bool under_way() {
  return doing == SCREEN_RECEIVING || doing == SCREEN_WIPING || doing == SCREEN_COPYING;
}

void draw_section(line &l, int k, int col) {
  const section &s = sections[k];
  bool this_one = under_way() && k == target;
  bool none = s.name[0] == ' ' && s.name[1] == ' ';
  uint8_t colour = broken >> k & 1 ? RED : this_one ? YELLOW : none ? DIM : WHITE;
  l.number(col + (k < 10), k, this_one ? YELLOW : GREY);
  col += 4;
  if (broken >> k & 1) l.put(col, "BROKEN", colour);
  else if (this_one && doing == SCREEN_WIPING) l.put(col, "being wiped", colour);
  else if (this_one) l.put(col, file, colour, sizeof file);
  else if (none) l.put(col, "empty", colour);
  else {
    l.put(col, s.name, colour, sizeof s.name);
    l.put(col + sizeof s.name + 1, s.version, GREY, sizeof s.version);
  }
}

const char *reason() {
  switch (why) {
    case NOT_FOR_HERE: return "this file does not belong there";
    case NOT_A_PACKAGE: return "the file is not a package";
    case MAY_NOT_WRITE: return pins_then ? "it can be replaced, but not wiped" : "it needs J11 pins 1-2 fitted";
    case NOT_ERASED: return "the flash did not erase";
    case NOT_VERIFIED: return "the flash does not hold what was written";
    case TOO_LONG: return "the file is too long";
    case TOO_SHORT: return "the file is too short";
    case NO_ROOM: return "it needs an empty section to wait in, wipe one";
    default: return "the PC sent something unexpected";
  }
}

void draw_doing(line &l) {
  if (doing == SCREEN_READY) {
    l.put(1, "Ready for a file from the PC", WHITE);
    return;
  }
  static const char *const WORDS[] = { "", "Receiving", "Wiping", "Copying into place", "Installed", "Wiped", "Broken off", "Refused" };
  bool failed = doing == SCREEN_FAILED, flash = why == NOT_ERASED || why == NOT_VERIFIED;
  uint8_t colour = failed || doing == SCREEN_STOPPED ? DISPLAY_RGB(5, 2, 1) : under_way() ? YELLOW : DISPLAY_RGB(1, 5, 1);
  int col = l.put(1, failed && flash ? "Failed" : WORDS[doing], colour);
  col = l.put(col, ": section ", colour);
  col = l.number(col, target, colour);
  col = l.put(col, ", ", colour);
  if (failed) l.put(col, reason(), colour);
  else if (doing == SCREEN_WIPING || doing == SCREEN_WIPED) l.put(col - 2, "  ", colour);
  else {
    int n = sizeof file;
    while (n && file[n - 1] == ' ') n--;
    col = l.put(col, file, colour, n);
    if (doing == SCREEN_RECEIVING) {
      col = l.put(col, ", ", colour);
      col = l.number(col, kb, colour);
      l.put(col, " KB", colour);
    }
  }
}

void draw_warning(line &l) {
  if (doing == SCREEN_COPYING) {
    l.clear(RED);
    l.put(8, "DO NOT UNPLUG THE BOARD: it does not start without this section", WHITE);
  } else if (broken) {
    l.clear(RED);
    l.put(8, "DO NOT UNPLUG THE BOARD: send the broken section's file again", WHITE);
  } else if (doing == SCREEN_RECEIVING && target < CHOOSER_CRITICAL / CHOOSER_SECTION_SIZE)
    l.put(8, "Leave the board plugged in until this section is installed", YELLOW);
}

void draw(line &l, int row) {
  l.clear(row == TITLE_ROW ? BLUE : BLACK);
  if (row >= SECTIONS_ROW && row < SECTIONS_ROW + PER_COLUMN) {
    draw_section(l, row - SECTIONS_ROW, 1);
    draw_section(l, row - SECTIONS_ROW + PER_COLUMN, 1 + COLS / 2);
    return;
  }
  switch (row) {
    case TITLE_ROW:
      l.put(1, "Fructus Model B updater", WHITE);
      break;
    case PINS_ROW:
      if (pins) l.put(1, "J11 pins 1-2 are fitted: sections 0-3 can be replaced", YELLOW);
      else l.put(1, "J11 pins 1-2 are not fitted: sections 0-3 are safe", GREY);
      break;
    case DOING_ROW:
      draw_doing(l);
      break;
    case BAR_ROW:
      if (doing != SCREEN_RECEIVING && doing != SCREEN_COPYING) break;
      memset(l.paper + BAR_AT, TROUGH, BAR);
      memset(l.paper + BAR_AT, doing == SCREEN_COPYING ? YELLOW : GREEN, cells);
      break;
    case WARNING_ROW:
      draw_warning(l);
      break;
    case HELP_ROW:
      l.put(1, "Install into section 7:  dfu-util -a 7 -D game.pkg", GREY);
      break;
    case HELP_ROW + 1:
      l.put(1, "Wipe section 7:          dfu-util -a 7 -D empty.pkg", GREY);
      break;
  }
}

// Row `row' into the hidden buffer.
void draw_row(int row) {
  line l;
  draw(l, row);
  uint16_t shown = showing_a ? DISPLAY_SHOW_A : 0, offset = COLS * row;
  set_mode(shown | DISPLAY_WRITETHRU);
  memcpy(at(CODES + offset), l.code, COLS);
  memcpy(at(INK + offset), l.ink, COLS);
  memcpy(at(PAPER + offset), l.paper, COLS);
  set_mode(shown);
}

// What never changes: the font, the terminal's five zones of a character put
// together, and the line tables.
void draw_fixed() {
  using namespace terminal;
  uint16_t shown = showing_a ? DISPLAY_SHOW_A : 0;
  set_mode(shown | DISPLAY_WRITETHRU);
  for (int y = 0; y < LINES; y++) {
    const uint8_t *from = &FONT[256 * y], *code = GLYPH[ZONE_OF_LINE[y]];
    uint8_t *to = at(FONT_AT + GLYPHS * y);
    for (int c = ' '; c < 127; c++) to[c] = from[code[c == 'i' ? DOTTED_I : c]];
  }
  memset(at(PAPER + COLS * ROWS), BLACK, COLS);
  for (int n = 0; n < 480; n++) {
    int row = (n - TOP) / LINES, y = (n - TOP) % LINES;
    bool text = n >= TOP && row < ROWS;
    uint16_t offset = COLS * row;
    DISPLAY_BACKGROUND[n] = text ? PAPER + offset : (PAPER + COLS * ROWS) | DISPLAY_NO_TEXT;
    DISPLAY_CHARS[n] = CODES + offset;
    DISPLAY_COLOURS[n] = INK + offset;
    DISPLAY_LINEMODE[n] = DISPLAY_8BPP | DISPLAY_WIDTH(8) | (text ? DISPLAY_FONT_LINE(GLYPHS / 64 * y) : 0);
  }
  set_mode(shown);
}

void read_section(int k) {
  section s;
  memset(&s, ' ', sizeof s);
  if (k == 0) memcpy(s.name, "Chooser's bitstream", sizeof s.name);    // it has no descriptor
  else {
    head h;
    fructus_flash_read(CHOOSER_ENTRY(k), &h, sizeof h);
    if (!memcmp(h.magic, CHOOSER_MAGIC, 8)) {
      screen_file(h.name);                      // its two fields as one
      memcpy(s.name, file, sizeof s.name);
      memcpy(s.version, h.version_text, sizeof s.version);
      if (s.name[0] == ' ' && s.name[1] == ' ') s.name[0] = '?';
    }
  }
  if (memcmp(&sections[k], &s, sizeof s)) {
    sections[k] = s;
    touch(SECTIONS_ROW + k % PER_COLUMN);
  }
}

}  // namespace

void screen_file(const char name[2][CHOOSER_FIELD]) {
  memset(file, ' ', sizeof file);
  int n = 0;
  for (int f = 0; f < 2; f++) {
    int m = CHOOSER_FIELD;
    while (m && (name[f][m - 1] == ' ' || !name[f][m - 1])) m--;
    if (!m) continue;
    if (n) n++;
    memcpy(file + n, name[f], m);
    n += m;
  }
}

void screen_say(uint8_t what, uint8_t section, uint8_t error) {
  touch(SECTIONS_ROW + target % PER_COLUMN);
  doing = what;
  target = section;
  why = error;
  pins_then = pins;
  cells = kb = 0;
  if (what == SCREEN_INSTALLED && section < 8) broken &= ~(1 << section);
  stale |= 1ul << section;
  touch(SECTIONS_ROW + section % PER_COLUMN);
  touch(DOING_ROW);
  touch(BAR_ROW);
  touch(WARNING_ROW);
}

void screen_damaged(uint8_t k) {
  broken |= 1 << k;
  touch(SECTIONS_ROW + k % PER_COLUMN);
  touch(WARNING_ROW);
}

void screen_progress(uint32_t done, uint32_t whole) {
  uint8_t c = (done >> 8) * BAR / (uint16_t) (whole >> 8);
  if (c > BAR) c = BAR;
  if (doing == SCREEN_RECEIVING && kb != done >> 10) {
    kb = done >> 10;
    touch(DOING_ROW);
  }
  if (c != cells) {
    cells = c;
    touch(BAR_ROW);
  }
}

// B is shown at power-up, or what the chooser left, which hands over so.
void screen_start(void) {
  memset(sections, ' ', sizeof sections);
  set_mode(DISPLAY_CPU);
  draw_fixed();
  DISPLAY_FONT = FONT_AT;
  dirty[0] = ALL;
  dirty[1] = ALL | 1ul << 31;                   // and draw_fixed, once it is hidden
  stale = 0xffffffff;
}

void screen_work(int flash_free) {
  bool now = fructus_jumpers() & FRUCTUS_JUMPER_SLOT0;
  if (now != pins) {
    pins = now;
    touch(PINS_ROW);
  }
  if (stale && flash_free) {
    char name[sizeof file];
    memcpy(name, file, sizeof file);
    int k = 0;
    while (!(stale >> k & 1)) k++;
    stale &= ~(1ul << k);
    read_section(k);
    memcpy(file, name, sizeof file);
    return;
  }
  if (turning) {
    bool blank = DISPLAY_STATUS & DISPLAY_VBLANK;
    if (turning == ANY_TIME && !blank) turning = TO_BLANK;
    else if (turning == TO_BLANK && blank) turning = IN_BLANK;
    else if (turning == IN_BLANK && !blank) turning = SHOWN;
    return;
  }
  uint32_t &rows = dirty[showing_a];            // the hidden one's
  if (rows >> 31) {
    draw_fixed();
    rows &= ALL;
  } else if (rows) {
    int row = 0;
    while (!(rows >> row & 1)) row++;
    rows &= ~(1ul << row);
    draw_row(row);
    drawn = true;
  } else if (drawn) {
    drawn = false;
    showing_a = !showing_a;
    set_mode(showing_a ? DISPLAY_SHOW_A : 0);
    turning = ANY_TIME;
  }
}

// The buffer shown lacks nothing.
int screen_is_up(void) {
  return !turning && !dirty[!showing_a];
}
