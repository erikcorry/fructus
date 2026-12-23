// main.cc - the terminal on the display: bytes from the serial line, drawn,
// and the USB keyboard's keys sent back on it.
//
//   tools/fcc -Os -T ld/fructus-writethru.ld -Iterminal terminal/main.cc
//     terminal/terminal.cc terminal/keys.cc terminal/mouse.cc terminal/label.cc
//     terminal/decompose.cc terminal/font.cc terminal/row.cc terminal/bidi.cc
//     -o build/terminal
//   node tools/fcc-run.mjs build/terminal.bin --input bytes --paced --x11 --scale 2
//     [--usb-keyboard typed]
//
// THE BUFFER, as the processor addresses it in WRITETHRU (docs/vga.md):
//
//     0x8000   the font, font.cc's FONT: .font is linked there, so setup
//              copies it with p[i] = p[i]; 17 font rows of 256
//     0x9100   the codes, 80 a text row: EDGE's 28 rows, RISER's, X_TOP's,
//              X_MIDDLE's, X_BOTTOM's
//     0xbcc0   the foreground colours, 28 rows of 80
//     0xc580   the background, a byte a cell: 8 bits a pixel, 8 wide
//     0xce40   80 bytes of black, for the lines off the text
//     0xf000   the line tables
//
// THE ROWS IN THE BUFFER ARE THE TERMINAL'S ROWS[], not the lines of the
// screen: screen line y shows rows[line[y]], and the line tables say which.
// So a scroll changes the line tables' pointers and draws only the row that
// came in.  The text is lines 2-477 of 480.
//
// TWO BUFFERS, AND COPY (docs/vga.md, "Double buffering").  B is shown, and
// each pass draws into A the rows changed since the last, then shows A for
// a frame in COPY, which copies it into B, and shows B again.  So a change
// is drawn once, and A always has the latest.  The record of where A has
// the cursor drawn, the cell's colours swapped, is the only one.  The dense
// terminal flips instead, below.
//
// THE DENSE TERMINAL, -DTERMINAL_DENSE (terminal.h), is 128x60 cells of 5x8,
// all 480 lines, in the display's 5-pixel cells:
//
//   tools/fcc -Os -DTERMINAL_DENSE -T ld/fructus-writethru.ld -Iterminal
//     terminal/main.cc terminal/terminal.cc terminal/keys.cc terminal/mouse.cc
//     terminal/label.cc terminal/font5.cc -o build/terminal-dense
//
//     0x8000   the font, font5.cc's FONT, 8 font rows of 256
//     0x8800   the codes, 128 a text row, 60 rows: a cell's base is its code
//     0xa600   the foreground colours
//     0xc400   the background, a byte a cell: 8 bits a pixel, 5 wide
//     0xe200   128 bytes of black, for lines 480-511
//     0xf000   the line tables
//
// Its one screen is 15K of the 28K below 0x8000, so the primary screen,
// while the alternate one is shown, is kept above 0x8000, in .upper: the
// processor's own RAM there, which it stores to only in DISPLAY_CPU.
//
// IT FLIPS THE BUFFERS, a frame each, and no COPY: its rows are cheap
// enough to draw each change twice, once into each buffer.  A change is
// drawn into the hidden buffer at once, and that buffer asked to be shown
// at line 472's event, so what comes before then shows in the next frame:
// from the UART to the beam at the top row, 0.57 frames on average and 1.07
// at most, idle or at 230400 baud, where COPY's pass every other frame took
// 1.58 and 3.05 at that rate (tools/fcc-run.mjs's model, 1,440 bytes).
//
// THE SERIAL LINE FILLS THE EVENT QUEUE, crt/include/fructus/events.h, and
// the terminal is events_run's handlers: the UART's receive interrupt
// enters its own vector (crt/vectors.s), whose handler puts each byte into
// an EVENT_RX, and bytes() puts them into the screen.  The drawing is in
// steps, EVENT_STEPs, each queued behind what came during the one before:
// a row each for the normal terminal, a whole pass for the dense one.  The
// line runs at 230400 baud.  The UART holds one byte, and the next comes
// 1,090 cycles later; a row is some 30,000 cycles, or 38,000 right to left
// through bidi.cc, and the bytes that come meanwhile coalesce into one
// event, so the ring holds what comes during a row and a handler with
// little more than the bytes themselves.  put() is some 550 cycles a byte,
// and at 460800 baud it would be all of them.
//
// THE KEYBOARD is crt/events-usb-keyboard.c's, on either USB connector: each
// key pressed is an EVENT_KEY, and typed() sends what keys.cc makes of it on
// the line, waiting on the UART a byte at a time - 8 bytes at most, some
// 8,700 cycles, while the receive interrupt goes on filling the ring.  A
// release sends nothing; a key held repeats, which the driver does, and
// its layout, US, UK or DK, is the driver's too: control-space, which
// label.cc shows in the top right corner for a second.  The driver
// takes an event a millisecond: with its interrupt, some 480 cycles with
// nothing plugged in, 1.9% of the processor, and 660 with a keyboard.
//
// THE WAIT FOR A VERTICAL SYNC is for an EVENT_LINE at line -32, the back
// porch's first of 8n, so after the sync.  The normal terminal has the line
// interrupt on only for its two waits, in which the bytes are put but
// nothing drawn; the dense one has it on always, for line 472's event.
//
// THE SPRITES, label.cc's label and the mouse pointer, are changed in the
// vertical blank, at line 480's event, which is asked for only while one of
// them has something to do: blank_wanted().
//
// THE MOUSE, crt/events-usb-mouse.c's on either connector, moves an arrow,
// fructus/pointer.h.  It is hidden until the mouse moves, and again by a
// key that sends something.  And mouse.cc sends the host what it has asked
// for, with the modifiers of the last key event.
#ifdef TERMINAL_DENSE
#include "font5.h"
#include "terminal.h"
#else
#include "row.h"
#endif

#include "label.h"

#include <fructus/audio.h>
#include <fructus/cycles.h>
#include <fructus/display.h>
#include <fructus/events.h>
#include <fructus/pointer.h>
#include <fructus/uart.h>

using namespace terminal;

namespace {

// The buffer's arrays, from the end of the font at the linker's 0x8000.
// Addresses, not pointers: a pointer computed from another is initialised
// at run time, and ld/fructus-writethru.ld runs no constructors.
constexpr int TEXT_LINES = LINES * ROWS;
constexpr uint16_t ROW_BYTES = ROWS * COLUMNS;
#ifdef TERMINAL_DENSE
constexpr int TOP = 0;
constexpr uint16_t MODE = DISPLAY_8BPP | DISPLAY_WIDTH(5) | DISPLAY_NARROW_FONT;
constexpr uint16_t CODES_AT = 0x8000 + LINES * 256, FG_AT = CODES_AT + ROW_BYTES;
constexpr uint16_t BG_AT = FG_AT + ROW_BYTES, BLACK_AT = BG_AT + ROW_BYTES;
static_assert(FG_AT == 0xa600 && BLACK_AT == 0xe200, "the map above is out of date");
#else
constexpr int TOP = 2;
constexpr uint16_t MODE = DISPLAY_8BPP | DISPLAY_WIDTH(8);
constexpr uint16_t CODES_AT = 0x8000 + LINES * 256, FG_AT = CODES_AT + ZONES * ROW_BYTES;
constexpr uint16_t BG_AT = FG_AT + ROW_BYTES, BLACK_AT = BG_AT + ROW_BYTES;
static_assert(FG_AT == 0xbcc0 && BLACK_AT == 0xce40, "the map above is out of date");
#endif
static_assert(BLACK_AT + COLUMNS <= 0xf000, "the arrays run into the line tables");

#define CODES ((uint8_t *) CODES_AT)
#define FG ((uint8_t *) FG_AT)
#define BG ((uint8_t *) BG_AT)
#define BLACK ((uint8_t *) BLACK_AT)

uint16_t address(const uint8_t *p) { return (uint16_t) (uintptr_t) p; }

// The mode last written.  A store sees a mode write from the third
// instruction after it, as a load does (fructus/io.h), hence the nops; the
// barrier keeps the compiler's stores on their side of the mode.
uint16_t mode;

void set_mode(uint16_t m) {
  mode = m;
  DISPLAY_MODE = m;
  __asm__ volatile("nop\n\tnop" ::: "memory");
}

// What the pass draws from.  The normal terminal draws from a copy, taken
// while nothing is drawn, so that put() can go on between its rows: in
// .upper, which WRITETHRU's loads see and its stores do not reach, so it is
// written in DISPLAY_CPU.  The dense terminal has no room for one and draws
// from the screen itself, so its pass puts nothing until it is done: its
// rows were plain copies, some 1,100 cycles each, a pass of all 60 some
// 70,000 cycles; with the colours' runs (draw() below) a few hundred more
// a row of a few colours, so roughly 100,000 - some 90 bytes' time at
// 230400 baud, which wait in the queue.  Either way A has one state of the screen, never a mix.
#ifdef TERMINAL_DENSE
const Screen &view() { return *screen; }
#else
__attribute__((section(".upper"))) Screen copy;
const Screen &view() { return copy; }
#endif

#ifdef TERMINAL_DENSE

// The pointers of the text's lines, for the rows the screen shows now.
void line_tables() {
  for (int y = 0; y < ROWS; y++) {
    int r = view().line[y];
    uint16_t code = address(CODES + r * COLUMNS), fg = address(FG + r * COLUMNS);
    uint16_t bg = address(BG + r * COLUMNS);
    for (int line = TOP + LINES * y; line < TOP + LINES * (y + 1); line++) {
      DISPLAY_CHARS[line] = code;
      DISPLAY_COLOURS[line] = fg;
      DISPLAY_BACKGROUND[line] = bg;
    }
  }
}

// A row, as it is: no bidi, so cell x shows at x.  memcpy moves words, and
// both sides are even (terminal.cc's screens): a byte loop was 3.4 times as
// slow.  The colours are a byte a cell, terminal.h's attr, made the
// display's two a run of equal bytes at a time: a row is mostly one or a
// few runs.  The run is found a word, two cells, at a time, and a long one
// filled by memset, a word at a time.  Measured on a 128-cell row, against
// 600 cycles for the three copies when a cell's colours were two bytes:
// 1,000 for one run, 1,400 for 4, 2,600 for 16, 14,000 when every cell
// differs.  With the host held back on CTS#, only the average matters.
int draw(int r, int x = 0) {
  const Row &row = view().rows[r];
  __builtin_memcpy(CODES + r * COLUMNS, row.base, COLUMNS);
  uint8_t *fg = FG + r * COLUMNS, *bg = BG + r * COLUMNS;
  const uint8_t *a = row.attr;
  for (int i = 0; i < COLUMNS;) {
    uint8_t v = a[i];
    int j = i + 1;
    if (j & 1 && j < COLUMNS && a[j] == v) j++;
    if (!(j & 1)) {
      uint16_t w = v * 0x101;
      while (j < COLUMNS && *(const uint16_t *) (a + j) == w) j += 2;
      if (j < COLUMNS && a[j] == v) j++;
    }
    uint8_t f = ANSI[v & 15], b = ANSI[v >> 4 & 7];
    if (j - i <= 6) {
      for (int k = i; k < j; k++) fg[k] = f, bg[k] = b;
    } else {
      __builtin_memset(fg + i, f, j - i);
      __builtin_memset(bg + i, b, j - i);
    }
    i = j;
  }
  return x;
}

// The primary screen while the alternate is shown: above 0x8000, where
// WRITETHRU's stores would go to the buffer, so it is written in
// DISPLAY_CPU.
__attribute__((section(".upper"))) Screen kept;

#else

// The pointers of the text's lines, for the rows the screen shows now.
void line_tables() {
  for (int y = 0; y < ROWS; y++) {
    int r = view().line[y];
    for (int l = 0; l < LINES; l++) {
      int line = TOP + LINES * y + l;
      DISPLAY_CHARS[line] = address(CODES + (ZONE_OF_LINE[l] * ROWS + r) * COLUMNS);
      DISPLAY_COLOURS[line] = address(FG + r * COLUMNS);
      DISPLAY_BACKGROUND[line] = address(BG + r * COLUMNS);
    }
  }
}

// A row, and where its cell x shows.
int draw(int r, int x = 0) {
  RowArrays out = { {}, FG + r * COLUMNS, BG + r * COLUMNS };
  for (int z = 0; z < ZONES; z++) out.code[z] = CODES + (z * ROWS + r) * COLUMNS;
  return draw_row(view().rows[r], out, x);
}

#endif

// The cursor's cell, x, with its colours swapped where it shows, at.
void draw_cursor(int r, int at, int x) {
  const Row &row = view().rows[r];
  FG[r * COLUMNS + at] = bg_of(row, x);
  BG[r * COLUMNS + at] = fg_of(row, x);
}

// The parts that never change: the font, the modes, the black outside the
// text.  Then every row.
void setup_buffer() {
  volatile uint8_t *font = (volatile uint8_t *) FONT;
  for (unsigned i = 0; i < sizeof FONT; i++) font[i] = FONT[i];
  for (int i = 0; i < COLUMNS; i++) BLACK[i] = DISPLAY_RGB(0, 0, 0);
  for (int line = 0; line < 512; line++) {
    int l = line - TOP;
    if (l < 0 || l >= TEXT_LINES) {
      DISPLAY_CHARS[line] = DISPLAY_COLOURS[line] = address(BLACK);
      DISPLAY_BACKGROUND[line] = address(BLACK) | DISPLAY_NO_TEXT;
      DISPLAY_LINEMODE[line] = MODE;
    } else {
      DISPLAY_LINEMODE[line] = MODE | DISPLAY_FONT_LINE(sizeof FONT / LINES / 64 * (l % LINES));
    }
  }
  line_tables();
  for (int r = 0; r < ROWS; r++) draw(r);
}

#ifdef TERMINAL_DENSE
// Each buffer's: the rows and line tables it is missing, and where it has
// the cursor drawn, its row, -1 for nowhere, and its cell.  [0] is A.
Rows missing[2];
bool stale[2];
int8_t cursor_row[2] = { -1, -1 }, cursor_cell[2];

// The line whose event asks for a flip: late, so that what comes before it
// shows in the next frame, and 18 lines, 14,000 cycles, before the sync at
// 490, for a pass already drawing to finish and the event to come out of
// the queue.  A longer pass - a whole screen is some 65,000 cycles - makes
// the flip a frame late.
constexpr int16_t FLIP_LINE = 472;

// Show buffer k, A for 0, from the next vertical sync: WRITETHRU writes the
// other from then on.
void flip(int k) { set_mode((k == 0 ? DISPLAY_SHOW_A : 0) | DISPLAY_WRITETHRU); }

// Buffer k has something the other, shown, lacks: rows or line tables it
// has been given and the other not, or the cursor somewhere else.
bool differs(int k) {
  int o = 1 - k;
  return (missing[o] & ~missing[k]) || (stale[o] && !stale[k])
         || cursor_row[o] != cursor_row[k] || cursor_cell[o] != cursor_cell[k];
}
#else
// Where A has the cursor drawn: its row, -1 for nowhere, and its cell.
int8_t cursor_row = -1, cursor_cell;
#endif

// The line of the sprites' events, fructus_events.line[1]: the first after
// the picture.
constexpr int16_t BLANK_LINE = 480;

void blank_wanted() {
  fructus_events.line[1] = BLANK_LINE;
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
}

// BEL's beep, counted in frames at the same event: 6 of them, the first cut
// short by where in the frame it came, 83 to 100 ms.  One more BEL while it
// sounds begins the count again.
constexpr uint8_t BEEP = 6;
uint8_t beep;

// At its event; nothing more to do, no more of them.
void blank() {
  pointer_blank();
  if (beep && --beep == 0) fructus_buzzer(0);
  if (!label_blank() && !fructus_pointer.changed && !beep) fructus_events.line[1] = EVENT_NO_LINE;
}

// THE WORK IS IN STEPS, each an EVENT_STEP's handler, so that what comes
// from the line is put() between them: a step queues the next when it ends,
// behind the events that came while it ran.  At most one is in the ring;
// one the ring had no room for is queued again by the next bytes.
constexpr uint8_t EVENT_STEP = EVENT_USER;
bool queued;

void kick() {
  if (!queued) queued = event_append(EVENT_STEP, nullptr, 0);
}

#ifdef TERMINAL_DENSE
// PAGE FLIPPING.  One buffer is shown and the other, h, drawn, and they
// trade at a vertical sync.  Drawing and flipping are apart:
//
// - Whenever the screen has changed and h may be written, h is brought up
//   to date at once, in one step: the rows it is missing, those changed
//   since and those the other buffer was given last time, its line tables,
//   its cursor.  With nothing put() between, so h has one state of the
//   screen.
// - At line FLIP_LINE's event, if h has anything the shown buffer lacks,
//   it is asked to be shown: from the sync at 490.  The flip is late in
//   the frame so that all that comes before it shows in the next; and a
//   pass that ends between that event and the sync asks for itself.
// - Then the buffers have traded only once the sync is over.  The line at
//   the asking says when, (492 - line) lines on, as the wait for a sync
//   once did; and until then nothing is drawn, for the stores would go to
//   the buffer still shown, and be dropped: the step queues itself again
//   until then.
int h = 0;                            // the hidden buffer: A, from the setup
uint32_t traded_at;

bool trading() { return (int32_t) (fructus_cycles() - traded_at) < 0; }

// Show h from the next sync, if it has anything new; `late` only if that
// is soon, a pass that ends after FLIP_LINE's event.
void show(bool late) {
  if (trading()) return;              // one at a time
  if (!differs(h)) return;
  int l = DISPLAY_LINE(DISPLAY_STATUS);
  if (late && (l < FLIP_LINE || l > 489)) return;
  flip(h);
  // In the sync a mode takes at once; at its last line it might just
  // miss, and take a frame later.
  int lines = (l >= 491 ? 492 + 525 : 492) - l;
  traded_at = fructus_cycles() + (uint32_t) lines * 800;
  h = 1 - h;
}

void step(struct event *, void *) {
  queued = false;
  if (trading()) {
    kick();
    return;
  }
  Rows rows = dirty;
  bool tables = moved;
  dirty = 0;
  moved = false;
  missing[0] |= rows;
  missing[1] |= rows;
  stale[0] |= tables;
  stale[1] |= tables;
  int x = cursor_x;
  int cursor = cursor_shown ? view().line[cursor_y] : -1;
  Rows draw_rows = missing[h];
  if (cursor != cursor_row[h] || x != cursor_cell[h]) {
    if (cursor_row[h] >= 0) draw_rows |= (Rows) 1 << cursor_row[h];
    if (cursor >= 0) draw_rows |= (Rows) 1 << cursor;
  }
  if (!draw_rows && !stale[h]) return;

  if (stale[h]) line_tables();
  // The mask walked down a bit a row, a 32-bit half at a time: any 64-bit
  // shift but by 32 is a call, __lshrdi3, which this program has no room
  // for, where a 32-bit one by one is a few instructions.
  bool cursor_drawn = false;
  uint32_t d = (uint32_t) draw_rows;
  for (int r = 0; r < ROWS; r++) {
    if (d & 1) {
      draw(r);
      if (r == cursor) cursor_drawn = true;
    }
    d = r == 31 ? (uint32_t) (draw_rows >> 32) : d >> 1;
  }
  if (cursor_drawn) draw_cursor(cursor, x, x);
  missing[h] = 0;
  stale[h] = false;
  cursor_row[h] = cursor;
  cursor_cell[h] = x;
  show(true);
  kick();                             // a flip leaves the other to bring up
}

void line(struct event *e, void *) {
  if (*(const int16_t *) e->data == BLANK_LINE) {
    blank();
    return;
  }
  show(false);
  kick();
}

void bytes(struct event *e, void *) {
  for (int i = 0; i < e->length; i++) put(e->data[i]);
  kick();
}
#else
// B is shown and A drawn, from view(), a row a step.  Then A is shown for a
// frame in COPY, which copies it into B, and B is shown again.  Every
// change is drawn once, into A, and put() goes on all the while but for
// the copy into view().
enum Phase : uint8_t {
  PASS,       // the next step takes the screen's changes, if any
  ROW,        // the next draws a row
  COPYING,    // A shown in COPY, until line -32's event: its frame has begun
  SHOWING_B,  // B shown again, until the next -32: the copy's frame is over
};
Phase phase = PASS;
Rows rows;
int row, cursor, cell, at;

void step(struct event *, void *) {
  queued = false;
  if (phase == PASS) {
    Rows r = dirty;
    bool tables = moved;
    dirty = 0;
    moved = false;
    if (r || tables) {
      set_mode(DISPLAY_CPU);
      for (int y = 0; y < ROWS; y++)
        if (r >> y & 1) copy.rows[y] = screen->rows[y];
      for (int y = 0; y < ROWS; y++) copy.line[y] = screen->line[y];
      set_mode(DISPLAY_WRITETHRU);
    }
    cell = cursor_x;
    cursor = cursor_shown ? view().line[cursor_y] : -1;
    if (cursor != cursor_row || cell != cursor_cell) {
      if (cursor_row >= 0) r |= (Rows) 1 << cursor_row;
      if (cursor >= 0) r |= (Rows) 1 << cursor;
    }
    if (!r && !tables) return;
    if (tables) line_tables();
    rows = r;
    row = 0;
    at = cell;
    phase = ROW;
    kick();
    return;
  }
  if (phase != ROW) return;
  while (!(rows >> row & 1)) row++;
  int v = draw(row, cell);
  if (row == cursor) at = v;
  if (rows >> ++row) {
    kick();
    return;
  }
  if (cursor >= 0 && rows >> cursor & 1) draw_cursor(cursor, at, cell);
  cursor_row = cursor;
  cursor_cell = cell;
  set_mode(DISPLAY_SHOW_A | DISPLAY_COPY);
  fructus_events.line[0] = -32;
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
  phase = COPYING;
}

// The line interrupt off, if no line is wanted.
void line_irq() {
  if (fructus_events.line[0] == EVENT_NO_LINE && fructus_events.line[1] == EVENT_NO_LINE)
    DISPLAY_LINE_IRQ_WORD = 0;
}

void line(struct event *e, void *) {
  if (*(const int16_t *) e->data == BLANK_LINE) {
    blank();
    line_irq();
    return;
  }
  if (phase == COPYING) {
    set_mode(DISPLAY_WRITETHRU);
    phase = SHOWING_B;
  } else if (phase == SHOWING_B) {
    fructus_events.line[0] = EVENT_NO_LINE;
    line_irq();
    phase = PASS;
    kick();
  }
}

void bytes(struct event *e, void *) {
  for (int i = 0; i < e->length; i++) put(e->data[i]);
  if (phase == PASS || phase == ROW) kick();
}
#endif

uint8_t modifiers;                    // the keyboard's, as of its last event

void typed(struct event *e, void *) {
  const struct event_key *k = (const struct event_key *) e->data;
  modifiers = k->modifiers;
  if (!k->down) return;
  char b[8];
  int n = key(k->usage, k->modifiers, k->ch, b);
  for (int i = 0; i < n; i++) fructus_uart_putc(b[i]);
  if (n) {
    pointer_hide();
    if (fructus_pointer.changed) blank_wanted();
  }
}

void layout(struct event *e, void *) {
  label_layout((const struct event_layout *) e->data);
  blank_wanted();
}

void moused(struct event *e, void *) {
  const struct event_mouse *m = (const struct event_mouse *) e->data;
  pointer_move(m);
  if (fructus_pointer.changed) blank_wanted();
  // The lines above and below the text are the nearest row's.
  int y = (fructus_pointer.y - TOP) / LINES;
  mouse(fructus_pointer.x / (640 / COLUMNS), y < ROWS ? y : ROWS - 1, m->buttons, m->wheel, modifiers);
}

}  // namespace

void terminal::send(const char *s) {
  while (*s) fructus_uart_putc(*s++);
}

void terminal::bell() {
  fructus_buzzer(1);
  beep = BEEP;
  blank_wanted();
}

#ifdef TERMINAL_DENSE
// In COPY the processor's stores are its own already, and writing another
// mode then could drop the copy.
void terminal::stash(const Screen &s) {
  uint16_t m = mode;
  if ((m & 3) != DISPLAY_COPY) set_mode((m & DISPLAY_SHOW_A) | DISPLAY_CPU);
  kept = s;
  set_mode(m);
}

void terminal::unstash(Screen &s) { s = kept; }
#endif

int main() {
  reset();
  DISPLAY_FONT = address(FONT);
  set_mode(DISPLAY_CPU);
#ifndef TERMINAL_DENSE
  copy = *screen;
#endif
  set_mode(DISPLAY_SHOW_A | DISPLAY_WRITETHRU);
  display_sync();
  setup_buffer();     // B
  set_mode(DISPLAY_WRITETHRU);
  display_sync();
  setup_buffer();     // A, and B shown
  dirty = 0;
  moved = false;

  // The getters are what link the UART's, the line's, the keyboard's and the
  // mouse's drivers, and the receive interrupt on; events_run starts the default
  // ring, 1K.
  events_on(events_uart_rx(), bytes, nullptr);
  events_on(events_display_line(), line, nullptr);
  events_on(events_usb_keyboard(), typed, nullptr);
  events_on(EVENT_STEP, step, nullptr);
  events_on(events_usb_mouse(), moused, nullptr);
  events_on(EVENT_LAYOUT, layout, nullptr);
  label_setup();
  pointer_setup();
  __uart_divisor = FRUCTUS_UART_DIV_230400;
#ifdef TERMINAL_DENSE
  traded_at = fructus_cycles();
  fructus_events.line[0] = FLIP_LINE;
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
#endif
  events_run();
}
