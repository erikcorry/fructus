// terminal.cc - bytes to cells: see terminal.h.
#include "terminal.h"

#ifdef TERMINAL_DENSE
#include "font5.h"
#else
#include "font.h"
#endif

namespace terminal {

const Screen *screen;
uint8_t cursor_x, cursor_y;
bool cursor_shown;
bool cursor_keys;
bool alternate_shown;
Rows dirty;
bool moved;

namespace {

constexpr Rows ALL_ROWS = ((Rows) 1 << ROWS) - 1;

// --- colours ------------------------------------------------------------------

// The display's 8-bit pixel format, as fructus/display.h's DISPLAY_RGB and
// DISPLAY_RGB888 make it: red, green and blue 0-5, or 0-255 each.
constexpr uint8_t rgb(unsigned r, unsigned g, unsigned b) {
  return (uint8_t) (72 * (r >> 1) + 24 * (g >> 1) + 8 * (b >> 1)
                    + 4 * (r & 1) + 2 * (g & 1) + (b & 1));
}
constexpr uint8_t rgb888(unsigned r, unsigned g, unsigned b) {
  return rgb((r + 25) / 51, (g + 25) / 51, (b + 25) / 51);
}

// The 16 colours are the Linux console's, the VGA's: 170 for the first 8,
// the brightest levels kept for the second 8, and so for bold.
constexpr uint8_t ANSI_RGB[16][3] = {
  { 0, 0, 0 }, { 170, 0, 0 }, { 0, 170, 0 }, { 170, 85, 0 },
  { 0, 0, 170 }, { 170, 0, 170 }, { 0, 170, 170 }, { 170, 170, 170 },
  { 85, 85, 85 }, { 255, 85, 85 }, { 85, 255, 85 }, { 255, 255, 85 },
  { 85, 85, 255 }, { 255, 85, 255 }, { 85, 255, 255 }, { 255, 255, 255 },
};
#define C(i) rgb888(ANSI_RGB[i][0], ANSI_RGB[i][1], ANSI_RGB[i][2])

}  // namespace

// terminal.h's, for the dense terminal's fg_of and bg_of.
extern const uint8_t ANSI[16];
constexpr uint8_t ANSI[16] = {
  C(0), C(1), C(2), C(3), C(4), C(5), C(6), C(7), C(8), C(9), C(10), C(11), C(12), C(13), C(14), C(15),
};
#undef C

namespace {

// A colour as SGR set it: 0-255 xterm's indexed colours, DEFAULT, or
// DIRECT and a pixel byte from 38;2;r;g;b.
constexpr uint16_t DEFAULT = 0x100, DIRECT = 0x200;
constexpr uint8_t BOLD = 1, UNDER = 2, REVERSE = 4, HIDDEN = 8;

struct Pen {
  uint16_t fg, bg;
  uint8_t flags;
};

#ifdef TERMINAL_DENSE

// The dense terminal's colours are ANSI's indexes, as SGR's 30-37 and 90-97
// give them; extended() makes xterm's 256 and 38;2's RGB the nearest of the
// 16, by the sum of the three differences.  A background's bright 8 show as
// the first 8, as 100-107 do.
uint8_t nearest(unsigned r, unsigned g, unsigned b) {
  auto d = [](unsigned a, unsigned b) { return a > b ? a - b : b - a; };
  uint8_t best = 0;
  unsigned least = ~0u;
  for (int i = 0; i < 16; i++) {
    unsigned e = d(r, ANSI_RGB[i][0]) + d(g, ANSI_RGB[i][1]) + d(b, ANSI_RGB[i][2]);
    if (e < least) least = e, best = i;
  }
  return best;
}

// xterm's 256 as RGB: its cube's levels, 0, 95, 135, 175, 215 and 255, and
// its 24 greys from 8 by 10.
uint8_t nearest_indexed(unsigned c) {
  if (c < 16) return c;
  if (c >= 232) {
    unsigned v = 8 + 10 * (c - 232);
    return nearest(v, v, v);
  }
  c -= 16;
  auto level = [](unsigned l) { return l ? 55 + 40 * l : 0; };
  return nearest(level(c / 36), level(c / 6 % 6), level(c % 6));
}

uint8_t colour(uint16_t c, bool bold, uint8_t otherwise) {
  if (c == DEFAULT) return otherwise;
  if (c < 8 && bold) c += 8;
  return c;
}

#else

// xterm's 6x6x6 cube, 16-231, is the display's, a level for each of xterm's:
// 0, 95, 135, 175, 215 and 255 show as 0, 51, ... 255, darker at the bottom but
// all 216 distinct, where the nearest levels would merge 215 and 255.  Its 24
// greys, 232-255, take the nearest of the display's six.
uint8_t colour(uint16_t c, bool bold, uint8_t otherwise) {
  if (c == DEFAULT) return otherwise;
  if (c & DIRECT) return (uint8_t) c;
  if (c < 8 && bold) c += 8;
  if (c < 16) return ANSI[c];
  if (c >= 232) {
    unsigned v = 8 + 10 * (c - 232);
    return rgb888(v, v, v);
  }
  c -= 16;
  return rgb(c / 36, c / 6 % 6, c % 6);
}

#endif

// --- what is not one cell -----------------------------------------------------

struct Range {
  uint32_t first, last;
};

// East Asian Wide and Fullwidth, coarsely, and the emoji blocks.
constexpr Range WIDE[] = {
  { 0x1100, 0x115f }, { 0x2e80, 0x303e }, { 0x3041, 0x33ff }, { 0x3400, 0x4dbf },
  { 0x4e00, 0x9fff }, { 0xa000, 0xa4cf }, { 0xac00, 0xd7a3 }, { 0xf900, 0xfaff },
  { 0xfe30, 0xfe4f }, { 0xff00, 0xff60 }, { 0xffe0, 0xffe6 }, { 0x1f300, 0x1f64f },
  { 0x1f680, 0x1f6ff }, { 0x1f900, 0x1f9ff }, { 0x20000, 0x3fffd },
};

// Zero width: the joiners, bidi controls and marks, variation selectors and
// tags, and the combining blocks other than U+0300-U+036F, whose marks are
// dropped.
constexpr Range ZERO_WIDTH[] = {
  // Hebrew's points and cantillation: the font has letters, unpointed.
  { 0x0591, 0x05bd }, { 0x05bf, 0x05bf }, { 0x05c1, 0x05c2 }, { 0x05c4, 0x05c5 },
  { 0x05c7, 0x05c7 },
  { 0x1ab0, 0x1aff }, { 0x1dc0, 0x1dff }, { 0x200b, 0x200f }, { 0x2028, 0x202e },
  { 0x2060, 0x2069 }, { 0x20d0, 0x20ff }, { 0xfe00, 0xfe0f }, { 0xfe20, 0xfe2f },
  { 0xfeff, 0xfeff }, { 0xe0000, 0xe01ef },
};

// The tables are in order, so a character below a range is in none after it:
// ASCII is out at the first.
template <int N>
bool in(uint32_t c, const Range (&ranges)[N]) {
  for (const Range &r : ranges) {
    if (c < r.first) return false;
    if (c <= r.last) return true;
  }
  return false;
}

// The DEC special graphics set, ESC ( 0, for 0x5f-0x7e: the line drawing.
constexpr uint16_t GRAPHICS[32] = {
  0x0020, 0x25c6, 0x2592, 0x2409, 0x240c, 0x240d, 0x240a, 0x00b0,
  0x00b1, 0x2424, 0x240b, 0x2518, 0x2510, 0x250c, 0x2514, 0x253c,
  0x23ba, 0x23bb, 0x2500, 0x23bc, 0x23bd, 0x251c, 0x2524, 0x2534,
  0x252c, 0x2502, 0x2264, 0x2265, 0x03c0, 0x2260, 0x00a3, 0x00b7,
};

#ifdef TERMINAL_DENSE

// Characters the dense font lacks, drawn as one it has: the quotes, which
// GNU's messages put round names, the dashes, the bullet, and the stars
// Claude Code writes, as font.cc's ALIASES has them.
constexpr struct {
  uint16_t code;
  uint8_t base;
} STAND_INS[] = {
  { 0x2013, '-' }, { 0x2014, '-' },                     // – —
  { 0x2018, '`' }, { 0x2019, '\'' },                    // ‘ ’
  { 0x201c, '"' }, { 0x201d, '"' },                     // “ ”
  { 0x2022, 0xb7 }, { 0x276f, '>' },                    // • as ·, ❯
  { 0x23fa, symbol(u'●') },                             // ⏺
  { 0x2714, symbol(u'✓') }, { 0x2718, symbol(u'✗') },   // ✔ ✘
  { 0x203b, '*' }, { 0x2605, '*' }, { 0x2722, '*' },    // ※ ★ ✢
  { 0x2733, '*' }, { 0x2736, '*' }, { 0x273b, '*' },    // ✳ ✶ ✻
  { 0x273d, '*' },                                      // ✽
};

// c's base in the dense font: ASCII, Latin-1, box drawing's arms, the
// diagonals as / \ X, SYMBOLS, STAND_INS's, and the rest FALLBACK.
uint8_t base_of(uint32_t c) {
  if ((c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c <= 0xff)) return c;
  if (c >= 0x2571 && c <= 0x2573) return "/\\X"[c - 0x2571];
  if (c >= 0x2500 && c <= 0x257f) return BOX[c - 0x2500];
  for (int i = 0; i < SYMBOL_COUNT; i++)
    if (SYMBOLS[i] == c) return SYMBOL + i;
  for (const auto &t : STAND_INS)
    if (t.code == c) return t.base;
  return FALLBACK;
}

#else

constexpr uint8_t DOT = 0x307 - 0x2ff;

bool below(uint8_t mark) { return MARK_BELOW[mark >> 3] >> (mark & 7) & 1; }

// i and j under an accent above lose their dots: as code points, and as
// bases.
uint32_t dotless(uint32_t c) { return c == 'i' ? 0x131 : c == 'j' ? 0x237 : c; }
uint8_t dotless_base(uint8_t base) {
  return base == DOTTED_I ? DOTLESS_I : base == 'j' ? DOTLESS_J : base;
}

// c as a base's code point, and in mark its accent or 0.
uint32_t decompose(uint32_t c, uint8_t &mark) {
  mark = 0;
  if (c == 'i') {
    mark = DOT;
    return 0x131;
  }
  if (c < DECOMPOSITIONS[0].code || c > DECOMPOSITIONS[DECOMPOSITION_COUNT - 1].code) return c;
  int lo = 0, hi = DECOMPOSITION_COUNT - 1;
  while (lo <= hi) {
    int mid = (lo + hi) / 2;
    const Decomposition &d = DECOMPOSITIONS[mid];
    if (d.code == c) {
      if (!d.mark) return decompose(d.base, mark);   // Cyrillic і is i, dot and all
      mark = d.mark;
      return mark && !below(mark) ? dotless(d.base) : d.base;
    }
    if (d.code < c) lo = mid + 1;
    else hi = mid - 1;
  }
  return c;
}

#endif

// --- the state ----------------------------------------------------------------

// Even, so that main.cc's rows are copied a word at a time.
#ifdef TERMINAL_DENSE
alignas(2) Screen screens[1];           // the alternate screen is this one
#else
alignas(2) Screen screens[2];
#endif
Screen *s = &screens[0];

Pen pen;
uint8_t ink, paper, under, erase_bg;    // the pen as cells take it: dense,
                                        // ink and erase_bg are attr bytes

uint8_t x, y;
bool pending;                           // a character in the last column: the
                                        // next one wraps first
uint8_t top, bottom;                    // the scrolling region, inclusive
bool origin, autowrap, insert;
uint8_t charset[2], shift;              // G0 and G1: 1 for line drawing
uint8_t tabs[COLUMNS / 8];
uint32_t last;                          // the last character printed, for REP
uint8_t bidi;                           // the current bidi properties, terminal.h's

struct Saved {
  uint8_t x, y;
  bool pending, origin;
  Pen pen;
  uint8_t charset[2], shift;
};
Saved saved[2];                         // DECSC's, one for each screen: saved[alternate_shown]

enum : uint8_t { GROUND, ESCAPE, ESCAPE_INTER, CSI, STRING };
uint8_t state, inter, priv;
constexpr int MAX_PARAMS = 16;
uint16_t params[MAX_PARAMS];
uint8_t param;                          // the one being read
uint16_t sub;                           // bit i: params[i] came after a colon

uint32_t code;                          // UTF-8: the code point so far, and
uint8_t need;                           // the bytes still to come

// --- cells --------------------------------------------------------------------

Row &row(int line) { return s->rows[s->line[line]]; }
void touch(int line) { dirty |= (Rows) 1 << s->line[line]; }

// A cell's mark and a row's bidi properties.  The dense terminal has
// neither: what is stored goes nowhere, and it reads as 0.
#ifdef TERMINAL_DENSE
uint8_t nowhere;
uint8_t &mark_at(Row &, int) { return nowhere = 0; }
uint8_t &paragraph(Row &) { return nowhere = 0; }
#else
uint8_t &mark_at(Row &r, int i) { return r.mark[i]; }
uint8_t &paragraph(Row &r) { return r.bidi; }
#endif

#ifdef TERMINAL_DENSE
// A cell's colours, ANSI's indexes in the attr byte, the background's first
// 8.  resolve() makes the bytes once, when the pen changes: ink the attr of
// a character, erase_bg that of a blank, white on the pen's background.
constexpr uint8_t WHITE = 7, BRIGHT_WHITE = 15, BLACK = 0, BACKGROUNDS = 7;
void paint_pen(Row &r, int i) { r.attr[i] = ink; }
void paint_blank(Row &r, int i) { r.attr[i] = erase_bg; }
void copy_colours(Row &r, int to, int at) { r.attr[to] = r.attr[at]; }
#else
constexpr uint8_t WHITE = ANSI[7], BRIGHT_WHITE = ANSI[15], BLACK = ANSI[0], BACKGROUNDS = 0xff;
void paint_pen(Row &r, int i) { r.fg[i] = ink; r.bg[i] = paper; }
void paint_blank(Row &r, int i) { r.fg[i] = WHITE; r.bg[i] = erase_bg; }
void copy_colours(Row &r, int to, int at) { r.fg[to] = r.fg[at]; r.bg[to] = r.bg[at]; }
#endif

void resolve() {
  bool bold = pen.flags & BOLD;
  uint8_t f = colour(pen.fg, bold, bold ? BRIGHT_WHITE : WHITE);
  uint8_t b = colour(pen.bg, false, BLACK) & BACKGROUNDS;
  erase_bg = b;
  if (pen.flags & REVERSE) {
    uint8_t t = f;
    f = b;
    b = t & BACKGROUNDS;
  }
  ink = pen.flags & HIDDEN ? b : f;
  paper = b;
  under = pen.flags & UNDER ? UNDERLINE : 0;
#ifdef TERMINAL_DENSE
  ink |= paper << 4;
  erase_bg = WHITE | erase_bg << 4;
#endif
}

// Columns from to to - 1 of a line blank, in the pen's background, as
// xterm's erasures are.
void erase(int line, int from, int to) {
  Row &r = row(line);
  for (int i = from; i < to; i++) {
    r.base[i] = ' ';
    mark_at(r, i) = 0;
    paint_blank(r, i);
  }
  touch(line);
}

// A line blank, and a paragraph of its own with the current properties.
void blank(int line) {
  erase(line, 0, COLUMNS);
  paragraph(row(line)) = bidi;
}

void erase_lines(int from, int to) {
  for (int l = from; l < to; l++) blank(l);
}

// Lines first to last, n times by one: up, the top line going round to the
// bottom and blanked, or down.
void scroll(int first, int last, int n, bool up) {
  uint8_t *l = s->line;
  if (n > last - first + 1) n = last - first + 1;
  while (n-- > 0) {
    if (up) {
      uint8_t r = l[first];
      for (int i = first; i < last; i++) l[i] = l[i + 1];
      l[last] = r;
      blank(last);
    } else {
      uint8_t r = l[last];
      for (int i = last; i > first; i--) l[i] = l[i - 1];
      l[first] = r;
      blank(first);
    }
  }
  moved = true;
}

// Columns from on of the cursor's line along by n, right or left, the cells
// left behind blank.
void slide(int from, int n, bool right) {
  Row &r = row(y);
  int keep = COLUMNS - from - n;
  if (keep < 0) keep = 0, n = COLUMNS - from;
  for (int k = 0; k < keep; k++) {
    int to = right ? COLUMNS - 1 - k : from + k, at = right ? to - n : to + n;
    r.base[to] = r.base[at];
    mark_at(r, to) = mark_at(r, at);
    copy_colours(r, to, at);
  }
  if (right) erase(y, from, from + n);
  else erase(y, COLUMNS - n, COLUMNS);
}

// --- the cursor ---------------------------------------------------------------

int clamp(int v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }

void go(int nx, int ny, int lo, int hi) {
  x = clamp(nx, 0, COLUMNS - 1);
  y = clamp(ny, lo, hi);
  pending = false;
}

// To a place counted from the region's top in origin mode.
void place(int nx, int ny) {
  if (origin) go(nx, top + ny, top, bottom);
  else go(nx, ny, 0, ROWS - 1);
}

void index() {
  pending = false;
  if (y == bottom) scroll(top, bottom, 1, true);
  else if (y < ROWS - 1) y++;
}

// A line feed's: the line it lands on takes the current bidi properties.
void new_line() {
  index();
  paragraph(row(y)) = bidi;
  touch(y);
}

// An autowrap's: the line it lands on goes on with the paragraph.
void wrap() {
  uint8_t p = paragraph(row(y));
  x = 0;
  index();
  paragraph(row(y)) = p;
  touch(y);
}

void reverse_index() {
  pending = false;
  if (y == top) scroll(top, bottom, 1, false);
  else if (y > 0) y--;
}

bool tab(int col) { return tabs[col >> 3] >> (col & 7) & 1; }

void tab_forward() {
  while (x < COLUMNS - 1 && !tab(++x)) {}
  pending = false;
}

void tab_back() {
  while (x > 0 && !tab(--x)) {}
  pending = false;
}

void save() {
  Saved &v = saved[alternate_shown];
  v.x = x, v.y = y, v.pending = pending, v.origin = origin, v.pen = pen;
  v.charset[0] = charset[0], v.charset[1] = charset[1], v.shift = shift;
}

void restore() {
  const Saved &v = saved[alternate_shown];
  x = v.x, y = v.y, pending = v.pending, origin = v.origin, pen = v.pen;
  charset[0] = v.charset[0], charset[1] = v.charset[1], shift = v.shift;
  resolve();
}

// --- characters ---------------------------------------------------------------

void cell(int col, uint8_t base, uint8_t mark) {
  Row &r = row(y);
  r.base[col] = base;
  mark_at(r, col) = mark | under;
  paint_pen(r, col);
  touch(y);
}

#ifndef TERMINAL_DENSE

// A combining mark onto the cell before the cursor: in its place if the
// cell's only accent is ı's dot, else only if it has none.
void combine(uint32_t c) {
  if (!pending && x == 0) return;
  int col = pending ? x : x - 1;
  Row &r = row(y);
  uint8_t m = c - 0x2ff, had = r.mark[col] & MARK;
  uint8_t &base = r.base[col];
  if (base == DOTLESS_I && had == DOT) {
    if (below(m)) base = DOTTED_I;
    had = 0;
  }
  if (had) return;
  if (!below(m)) base = dotless_base(base);
  r.mark[col] = (r.mark[col] & UNDERLINE) | m;
  touch(y);
}

// A Hebrew point onto the letter before the cursor: the pointed letter, if
// the font has it, and otherwise nothing.
void point(uint32_t c) {
  if (!pending && x == 0) return;
  int col = pending ? x : x - 1;
  Row &r = row(y);
  if ((r.mark[col] & MARK) != THIRD) return;
  for (int i = 0; i < POINTED_COUNT; i++)
    if (POINTED[i].letter == r.base[col] && POINTED[i].point == c - 0x500) {
      r.base[col] = POINTED[i].pointed;
      touch(y);
      return;
    }
}

#endif

void print(uint32_t c) {
  if (charset[shift] && c >= 0x5f && c <= 0x7e) c = GRAPHICS[c - 0x5f];
#ifdef TERMINAL_DENSE
  if ((c >= 0x300 && c <= 0x36f) || in(c, ZERO_WIDTH)) return;
  int width = in(c, WIDE) ? 2 : 1;
  uint8_t base = base_of(c), mark = 0;
#else
  if (c >= 0x300 && c <= 0x36f) return combine(c);
  if (c >= 0x591 && c <= 0x5c7 && in(c, ZERO_WIDTH)) return point(c);
  if (in(c, ZERO_WIDTH)) return;
  int width = in(c, WIDE) ? 2 : 1;
  uint8_t mark = 0;
  // A wide character is FALLBACK unless it is an alias, 〈 as ‹; either way
  // its second cell is blank.
  uint16_t b = c > 0xffff ? FALLBACK : base_of(decompose(c, mark));
  uint8_t base = b;
  if (b & SECOND_SET) mark = SECOND;
  else if (b & THIRD_SET) mark = THIRD;
  else if (b & BRAILLE_SET) mark = BRAILLE;
#endif

  if (pending) wrap();
  if (x + width > COLUMNS) {
    if (autowrap) {
      erase(y, x, COLUMNS);
      wrap();
    } else {
      x = COLUMNS - width;
    }
  }
  if (insert) slide(x, width, true);
  cell(x, base, mark);
  if (width == 2) cell(x + 1, ' ', 0);
  x += width;
  if (x >= COLUMNS) {
    x = COLUMNS - 1;
    pending = autowrap;
  }
  last = c;
}

// --- sequences ----------------------------------------------------------------

char *decimal(char *p, unsigned v) {
  if (v >= 10) p = decimal(p, v / 10);
  *p++ = '0' + v % 10;
  return p;
}

void report_cursor() {
  char b[16] = "\033[", *p = decimal(b + 2, y + 1 - (origin ? top : 0));
  *p++ = ';';
  p = decimal(p, x + 1);
  *p++ = 'R';
  *p = 0;
  send(b);
}

void alternate(bool on, bool keep_cursor) {
  if (alternate_shown == on) return;
  if (on && keep_cursor) save();
  alternate_shown = on;
#ifdef TERMINAL_DENSE
  if (on) stash(*s);
  else unstash(*s);
#else
  s = &screens[on];
  screen = s;
#endif
  if (on) erase_lines(0, ROWS);
  else if (keep_cursor) restore();
  dirty = ALL_ROWS;
  moved = true;
}

// One of the current bidi properties, and the cursor's line's too at its
// start.
void set_bidi(uint8_t p, bool on) {
  bidi = on ? bidi | p : bidi & ~p;
  if (x == 0 && !pending) {
    paragraph(row(y)) = (paragraph(row(y)) & ~p) | (bidi & p);
    touch(y);
  }
}

void set_mode(unsigned m, bool on) {
  switch (m) {
  case 1: cursor_keys = on; break;
  case 6: origin = on; place(0, 0); break;
  case 7: autowrap = on; if (!on) pending = false; break;
  case 25: cursor_shown = on; break;
  case 47: case 1047: alternate(on, false); break;
  case 1049: alternate(on, true); break;
  case 1000: mouse_tracking = on ? MOUSE_BUTTONS : 0; break;
  case 1002: mouse_tracking = on ? MOUSE_DRAG : 0; break;
  case 1003: mouse_tracking = on ? MOUSE_ALL : 0; break;
  case 1006: mouse_sgr = on; break;
  case 2500: set_bidi(BIDI_BOX, on); break;
  case 2501: set_bidi(BIDI_AUTO, on); break;
  }
}

// The colour in the n parameters after 38, 48 or 58 at i: 5 and an index,
// or 2 and red, green and blue - with a colour space's id between in the
// colon form, 2::r:g:b, so the last three.  NONE if neither.
constexpr uint16_t NONE = 0xffff;
uint16_t extended(int i, int n) {
  if (n >= 2 && params[i + 1] == 5) {
#ifdef TERMINAL_DENSE
    return nearest_indexed(params[i + 2] & 0xff);
#else
    return params[i + 2] & 0xff;
#endif
  }
  if (n < 4 || params[i + 1] != 2) return NONE;
  auto v = [&](int k) { return params[i + n - 2 + k] > 255 ? 255u : params[i + n - 2 + k]; };
#ifdef TERMINAL_DENSE
  return nearest(v(0), v(1), v(2));
#else
  return DIRECT | rgb888(v(0), v(1), v(2));
#endif
}

// SGR.  A parameter's colon sub-parameters are its own: 4:0 to 4:5 are
// underline styles, all drawn as one but for 4:0, off, and 38:5:n and
// 38:2::r:g:b are colours.  The semicolon forms 38;5;n and 38;2;r;g;b take
// as many.  58 and 59, the underline's own colour, are read and dropped: it
// is the text's.
void sgr() {
  for (int i = 0; i <= param; i++) {
    unsigned p = params[i];
    int n = 0;
    while (i + n < param && sub >> (i + n + 1) & 1) n++;
    if (p == 38 || p == 48 || p == 58) {
      if (!n) n = i < param && params[i + 1] == 5 ? 2 : i < param && params[i + 1] == 2 ? 4 : 0;
      if (n > param - i) n = param - i;
      uint16_t c = extended(i, n);
      if (c != NONE && p != 58) (p == 38 ? pen.fg : pen.bg) = c;
      i += n;
      continue;
    }
    if (n) {
      if (p == 4) pen.flags = params[i + 1] ? pen.flags | UNDER : pen.flags & ~UNDER;
      i += n;
      continue;
    }
    if (p == 0) pen = { DEFAULT, DEFAULT, 0 };
    else if (p == 1) pen.flags |= BOLD;
    else if (p == 4) pen.flags |= UNDER;
    else if (p == 7) pen.flags |= REVERSE;
    else if (p == 8) pen.flags |= HIDDEN;
    else if (p == 22) pen.flags &= ~BOLD;
    else if (p == 24) pen.flags &= ~UNDER;
    else if (p == 27) pen.flags &= ~REVERSE;
    else if (p == 28) pen.flags &= ~HIDDEN;
    else if (p >= 30 && p <= 37) pen.fg = p - 30;
    else if (p == 39) pen.fg = DEFAULT;
    else if (p >= 40 && p <= 47) pen.bg = p - 40;
    else if (p == 49) pen.bg = DEFAULT;
    else if (p >= 90 && p <= 97) pen.fg = p - 90 + 8;
    else if (p >= 100 && p <= 107) pen.bg = p - 100 + 8;
  }
  resolve();
}

void soft_reset() {
  pen = { DEFAULT, DEFAULT, 0 };
  resolve();
  origin = insert = cursor_keys = mouse_sgr = false;
  mouse_tracking = 0;
  autowrap = cursor_shown = true;
  top = 0, bottom = ROWS - 1;
  charset[0] = charset[1] = shift = 0;
  Saved &v = saved[alternate_shown];
  v = Saved{};
  v.pen = pen;
}

// The parameter i, or otherwise if it is missing or 0.
int arg(int i, int otherwise = 1) { return i <= param && params[i] ? params[i] : otherwise; }

void csi(uint8_t f) {
  int a = arg(0);
  if (priv == '?') {
    if (f == 'h' || f == 'l')
      for (int i = 0; i <= param; i++) set_mode(params[i], f == 'h');
    return;
  }
  if (priv == '>') {
    if (f == 'c') send("\033[>0;0;0c");
    return;
  }
  if (priv) return;
  if (inter == '!' && f == 'p') return soft_reset();
  // SCP: 0 or 1 left to right, 2 right to left; its second parameter's 1
  // and 2 move the cursor, and are not here.
  if (inter == ' ' && f == 'k') {
    if (params[0] <= 2 && (param == 0 || params[1] == 0)) set_bidi(BIDI_RTL, params[0] == 2);
    return;
  }
  if (inter) return;
  int up_to = y >= top ? top : 0, down_to = y <= bottom ? bottom : ROWS - 1;
  switch (f) {
  case '@': slide(x, a, true); break;
  case 'A': go(x, y - a, up_to, ROWS - 1); break;
  case 'B': case 'e': go(x, y + a, 0, down_to); break;
  case 'C': case 'a': go(x + a, y, 0, ROWS - 1); break;
  case 'D': go(x - a, y, 0, ROWS - 1); break;
  case 'E': go(0, y + a, 0, down_to); break;
  case 'F': go(0, y - a, up_to, ROWS - 1); break;
  case 'G': case '`': go(a - 1, y, 0, ROWS - 1); break;
  case 'H': case 'f': place(arg(1) - 1, a - 1); break;
  case 'I': while (a--) tab_forward(); break;
  case 'Z': while (a--) tab_back(); break;
  case 'J':
    if (params[0] == 0) erase(y, x, COLUMNS), erase_lines(y + 1, ROWS);
    else if (params[0] == 1) erase_lines(0, y), erase(y, 0, x + 1);
    else erase_lines(0, ROWS);
    break;
  case 'K':
    if (params[0] == 0) erase(y, x, COLUMNS);
    else if (params[0] == 1) erase(y, 0, x + 1);
    else erase(y, 0, COLUMNS);
    break;
  case 'L': case 'M':
    if (y >= top && y <= bottom) {
      scroll(y, bottom, a, f == 'M');
      go(0, y, 0, ROWS - 1);
    }
    break;
  case 'P': slide(x, a, false); break;
  case 'S': scroll(top, bottom, a, true); break;
  case 'T': if (param == 0) scroll(top, bottom, a, false); break;
  case 'X': erase(y, x, x + a < COLUMNS ? x + a : COLUMNS); break;
  case 'b': if (last) while (a--) print(last); break;
  case 'c': if (params[0] == 0) send("\033[?1;2c"); break;
  case 'd': place(x, a - 1); break;
  case 'g':
    if (params[0] == 0) tabs[x >> 3] &= ~(1 << (x & 7));
    else if (params[0] == 3) for (uint8_t &t : tabs) t = 0;
    break;
  case 'h': case 'l':
    for (int i = 0; i <= param; i++)
      if (params[i] == 4) insert = f == 'h';
      else if (params[i] == 8) set_bidi(BIDI_EXPLICIT, f == 'l');
    break;
  case 'm': sgr(); break;
  case 'n':
    if (params[0] == 5) send("\033[0n");
    else if (params[0] == 6) report_cursor();
    break;
  case 'r': {
    int t = arg(0) - 1, b = clamp(arg(1, ROWS) - 1, 0, ROWS - 1);
    if (t < b) {
      top = t, bottom = b;
      place(0, 0);
    }
    break;
  }
  case 's': save(); break;
  case 'u': restore(); break;
  }
}

// ESC # 8: the screen full of E, for lining a monitor up.
void align() {
  for (int l = 0; l < ROWS; l++) {
    y = l;
    for (int c = 0; c < COLUMNS; c++) cell(c, 'E', 0);
  }
  top = 0, bottom = ROWS - 1;
  go(0, 0, 0, ROWS - 1);
}

void escape(uint8_t c) {
  state = GROUND;
  if (c >= 0x20 && c <= 0x2f) {
    inter = c;
    state = ESCAPE_INTER;
    return;
  }
  switch (c) {
  case '[':
    param = 0;
    params[0] = 0;
    sub = 0;
    priv = inter = 0;
    state = CSI;
    break;
  case ']': case 'P': case 'X': case '^': case '_': state = STRING; break;
  case '7': save(); break;
  case '8': restore(); break;
  case 'D': new_line(); break;
  case 'E': x = 0; new_line(); break;
  case 'H': tabs[x >> 3] |= 1 << (x & 7); break;
  case 'M': reverse_index(); break;
  case 'c': reset(); break;
  }
}

void escape_final(uint32_t c) {
  if (c >= 0x20 && c <= 0x2f) return;
  state = GROUND;
  if (inter == '(' || inter == ')') charset[inter - '('] = c == '0';
  else if (inter == '#' && c == '8') align();
}

void csi_byte(uint32_t c) {
  if (c >= '0' && c <= '9') {
    if (params[param] < 1000) params[param] = params[param] * 10 + (c - '0');
  } else if (c == ';' || c == ':') {
    if (param < MAX_PARAMS - 1) {
      params[++param] = 0;
      if (c == ':') sub |= 1 << param;
    }
  } else if (c >= '<' && c <= '?') {
    priv = c;
  } else if (c >= 0x20 && c <= 0x2f) {
    inter = c;
  } else {
    state = GROUND;
    if (c >= 0x40 && c <= 0x7e) csi(c);
  }
}

// C0: executed inside a sequence too, as a VT does, but for a string's.
void control(uint8_t c) {
  if (c == 0x18 || c == 0x1a) state = GROUND;
  else if (c == 0x1b) state = ESCAPE;
  else if (state == STRING) {
    if (c == 0x07) state = GROUND;
  } else switch (c) {
  case 0x07: bell(); break;
  case 0x08: if (x > 0) x--; pending = false; break;
  case 0x09: tab_forward(); break;
  case 0x0a: case 0x0b: case 0x0c: new_line(); break;
  case 0x0d: x = 0; pending = false; break;
  case 0x0e: shift = 1; break;
  case 0x0f: shift = 0; break;
  }
}

void codepoint(uint32_t c) {
  if (c < 0x20) return control(c);
  if (c == 0x7f) return;
  switch (state) {
  case GROUND: print(c); break;
  case ESCAPE: if (c < 0x80) escape(c); else state = GROUND; break;
  case ESCAPE_INTER: escape_final(c); break;
  case CSI: csi_byte(c); break;
  }
}

}  // namespace

#ifndef TERMINAL_DENSE

namespace {

// The base for c in a sorted table, or -1.
int find(const Unicode *table, int count, uint32_t c) {
  int lo = 0, hi = count - 1;
  while (lo <= hi) {
    int mid = (lo + hi) / 2;
    if (table[mid].code == c) return table[mid].base;
    if (table[mid].code < c) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

}  // namespace

uint16_t base_of(uint32_t c) {
  if (c >= 0x20 && c < 0x7f && c != 'i') return c;
  if (c >= 0x2800 && c <= 0x28ff) return BRAILLE_SET | (c - 0x2800);
  int b = find(UNICODE, UNICODE_COUNT, c);
  if (b < 0) b = find(ALIASES, ALIAS_COUNT, c);
  return b < 0 ? FALLBACK : b;
}

#endif

void reset() {
  pen = { DEFAULT, DEFAULT, 0 };
  resolve();
  origin = insert = pending = cursor_keys = mouse_sgr = false;
  mouse_tracking = 0;
  autowrap = cursor_shown = true;
  top = 0, bottom = ROWS - 1;
  charset[0] = charset[1] = shift = 0;
  for (uint8_t &t : tabs) t = 0x01;
  bidi = 0;
  for (Screen &k : screens) {
    s = &k;
    for (int l = 0; l < ROWS; l++) s->line[l] = l;
    erase_lines(0, ROWS);
  }
  s = &screens[0];
  screen = s;
  alternate_shown = false;
  x = y = 0;
  saved[0] = saved[1] = Saved{};
  saved[0].pen = saved[1].pen = pen;
  state = GROUND;
  need = 0;
  last = 0;
  dirty = ALL_ROWS;
  moved = true;
}

void put(uint8_t byte) {
  if (byte < 0x80) {
    if (need) need = 0, codepoint(0xfffd);
    codepoint(byte);
  } else if (byte < 0xc0) {
    if (!need) codepoint(0xfffd);
    else if (code = code << 6 | (byte & 0x3f), !--need) codepoint(code);
  } else {
    if (need) codepoint(0xfffd);
    if (byte < 0xc2 || byte > 0xf4) {
      need = 0;
      codepoint(0xfffd);
    } else {
      need = byte >= 0xf0 ? 3 : byte >= 0xe0 ? 2 : 1;
      code = byte & (0x3f >> need);
    }
  }
  cursor_x = x;
  cursor_y = y;
}

}  // namespace terminal
