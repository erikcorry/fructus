// terminal.h - an ANSI terminal's screen, 80x28 cells, from UTF-8 bytes.
//
// THE FIRST STAGE of the VGA terminal in ideas/vt100.md: bytes in, cells out.
// No display here; what draws the cells into the frame buffer reads them.
// Plain C++ with nothing of the board, so it builds for the host too.
//
// A CELL IS 32 BITS:
//
//     base    8 bits   the character, its accent split off - é is e and
//                      U+0301 - as its code in the font, font.h
//     mark    7 bits   that accent, U+0300-U+036F as its code point less
//                      0x2ff, so 0 is none; or font.h's SECOND or THIRD,
//                      for a base from the font's second or third set, or
//                      BRAILLE, for a base that is Braille's dots
//     under   1 bit    underlined, the mark byte's top bit
//     fg, bg  8 bits   each a colour in the display's 8-bit pixel format,
//                      reverse video and bold already applied
//
// kept as a row's four arrays, and a byte of the row's bidi properties: 321
// bytes a row, 8,988 a screen.
//
// RIGHT TO LEFT is Egmont Koblinger's "BiDi in Terminal Emulators"
// (terminal-wg.pages.freedesktop.org/bidi), level 1, with each row its own
// paragraph: a row that autowrapped takes the properties of the one before.
// The cells stay in logical order, as received; terminal/bidi.cc orders them
// for the display.  Each row has the four properties, all off at reset:
//
//     BIDI_EXPLICIT   CSI 8 l, and CSI 8 h for implicit, the default: in
//                     explicit mode the cells show as they are, and the
//                     host orders them
//     BIDI_RTL        CSI 2 SP k, and CSI 1 SP k or CSI 0 SP k for left to
//                     right: the paragraph's direction
//     BIDI_AUTO       CSI ? 2501 h: the direction from the first strong
//                     letter, implicit mode's only
//     BIDI_BOX        CSI ? 2500 h: box drawing mirrored in right-to-left
//                     runs
//
// The sequences set the terminal's current properties, and the row the
// cursor is on takes the one changed when the cursor is at its start.  Rows
// take all of them when a line feed lands on them, and when they come in
// blank: a scroll's, an erasure of the display's, the alternate screen's.
// Mode 1243, the arrow keys' direction, is not here: they are xterm's.
// ideas/vt100.md had a 16-bit Unicode base; the font's 256 bases are a byte.
//
// DECOMPOSITION, terminal/gen-decompose.mjs's table: a precomposed Latin
// letter is its base and one mark, so the font needs only bases and accents.
// i is always a dotless ı and the dot, so an accent over an i replaces the
// dot, and ȷ likewise for j.  A letter with two marks, or none that splits,
// is a base of its own; a combining mark after a letter goes on its cell if
// the cell has none.  A character the font lacks is its FALLBACK, �, and
// wide ones - CJK, emoji - take two cells, the second a space, so the
// program that sent them agrees with us about the columns.
//
// SCROLLING MOVES NO CELLS.  line[y] is the row of rows[] shown at line y,
// and a scroll turns line[] round inside the region and clears what came in.
// The display can do the same with its line tables' pointers.
//
// WHAT IT UNDERSTANDS is xterm's, as much as vim, less and the shells use
// with TERM=xterm-256color:
//
//   C0     BS HT LF VT FF CR SO SI, and CAN SUB to abandon a sequence
//   ESC    7 8 D E H M c = >, ( ) with 0 or B, #8
//   CSI    @ A B C D E F G H I J K L M P S T X Z ` a b c d e f g h l m n r s u,
//          and ! p, SP k
//   modes  4 insert, 8 bidi; ?1 cursor keys, ?6 origin, ?7 autowrap, ?25 cursor, ?47 ?1047
//          ?1049 the alternate screen, ?1000 ?1002 ?1003 ?1006 the mouse,
//          ?2500 ?2501 bidi
//   SGR    0 1 4 7 8 22 24 27 28, 30-37 39 40-47 49 90-97 100-107,
//          38/48 with 5;n or 2;r;g;b or their colon forms, 4:0-4:5 as
//          underline off or on; 58 and 59, the underline's colour, ignored:
//          it is the text's
//   OSC, DCS, PM, APC  read to their end and ignored
//
// Bold is a brighter colour: ideas/vt100.md keeps the brightest levels back
// for it.  Italic, dim, blink, double width and height are not shown.
//
// THE DENSE TERMINAL, built with -DTERMINAL_DENSE, is 128x60 cells of 5x8,
// the display's 5-pixel cells, in font5.h's Spleentt.  The same sequences,
// but a cell is Latin-1 and a byte of colours: 2 bytes, 15,420 a screen.
//
//   - The colours are the 16 of ANSI, terminal.cc's ANSI: the cell's attr
//     byte has the foreground in bits 0-3, bold and SGR 90-97 its bright 8,
//     and the background in bits 4-6, the first 8 only - SGR 100-107 show
//     as 40-47.  Bit 7 is spare.  xterm's 256 and 38;2's RGB take the
//     nearest of the 16, and a background then its first 8.  fg_of and
//     bg_of give the display's bytes.
//
//   - A base is ASCII, Latin-1's 0xa0-0xff - its code point, the input being
//     UTF-8 as ever - box drawing, or FALLBACK for the rest.  Box drawing,
//     the DEC line drawing among it, is light lines: heavy, double, dashed
//     and rounded are drawn as the light with the same arms, and the
//     diagonals are / \ X.  Arrows, … and font5.h's other SYMBOLS are in
//     the font; quotes, dashes, • ❯ and some stars are ASCII's or ·
//     (terminal.cc's STAND_INS).  Combining marks are dropped.
//   - No underline, so SGR 4 does nothing, and no bidi, so the sequences
//     that set its properties do nothing either.
//   - ONE SCREEN.  Two would not fit in the 28K below 0x8000, so the
//     alternate screen is the primary's cells, and the program keeps a copy
//     of the primary while it is shown: stash() when the alternate screen
//     comes, unstash() when it goes.
#ifndef TERMINAL_TERMINAL_H
#define TERMINAL_TERMINAL_H

#include <stdint.h>

namespace terminal {

constexpr uint8_t MARK = 0x7f, UNDERLINE = 0x80;
enum : uint8_t { BIDI_EXPLICIT = 1, BIDI_RTL = 2, BIDI_AUTO = 4, BIDI_BOX = 8 };

#ifdef TERMINAL_DENSE
constexpr int COLUMNS = 128, ROWS = 60;
using Rows = uint64_t;          // a bit a row

struct Row {
  uint8_t base[COLUMNS];        // Latin-1, or font5.h's codes
  uint8_t attr[COLUMNS];        // foreground bits 0-3, background 4-6
};

// The 16 colours, in the display's pixel format.
extern const uint8_t ANSI[16];
inline uint8_t fg_of(const Row &r, int i) { return ANSI[r.attr[i] & 15]; }
inline uint8_t bg_of(const Row &r, int i) { return ANSI[r.attr[i] >> 4 & 7]; }
#else
constexpr int COLUMNS = 80, ROWS = 28;
using Rows = uint32_t;

struct Row {
  uint8_t base[COLUMNS];        // font.h's codes
  uint8_t mark[COLUMNS];        // MARK and UNDERLINE
  uint8_t fg[COLUMNS], bg[COLUMNS];
  uint8_t bidi;                 // BIDI_EXPLICIT and the rest
};

inline uint8_t fg_of(const Row &r, int i) { return r.fg[i]; }
inline uint8_t bg_of(const Row &r, int i) { return r.bg[i]; }
#endif

struct Screen {
  Row rows[ROWS];
  uint8_t line[ROWS];           // the row shown at each line
};

// The screen shown, primary or alternate, and the cursor on it.  Read only
// but for dirty and moved, which whoever draws the screen clears.
extern const Screen *screen;
extern uint8_t cursor_x, cursor_y;
extern bool cursor_shown;
extern Rows dirty;              // bit r: rows[r] changed
extern bool moved;              // line[] changed, or the screen did

#ifdef TERMINAL_DENSE
// The program's: a copy of the primary screen, kept while the alternate one
// is shown, and given back.
void stash(const Screen &s);
void unstash(Screen &s);
#endif

// Everything to how it is at power on: both screens blank, the pen white on
// black, tab stops every 8.
void reset();

// One byte of what the host sends.
void put(uint8_t byte);

// The terminal's answers - the cursor's place, what kind of terminal it is -
// for the host.  The program defines it.
void send(const char *s);

// BEL.  The program defines it.
void bell();

// THE KEYBOARD, keys.cc: a key pressed as the bytes xterm sends for it,
// into out, 8 bytes at most, and their count.  usage, modifiers and ch are
// crt/events-usb-keyboard.c's struct event_key's: the HID usage, the modifier bits,
// and the character, a Unicode code point, or 0.
int key(uint8_t usage, uint8_t modifiers, uint16_t ch, char *out);

// Cursor-key mode, CSI ? 1 h: the arrows, Home and End send SS3, not CSI.
// Off at reset and soft reset.
extern bool cursor_keys;

// The alternate screen is shown.
extern bool alternate_shown;

// THE MOUSE, mouse.cc: what xterm sends the host, if it has asked, with
// send().  The cell the mouse is in, from 0; the buttons down, as
// crt/events-usb-mouse.c's struct event_mouse has them; the notches the
// wheel has turned, away being positive; and the keyboard's modifier bits.
void mouse(uint8_t x, uint8_t y, uint8_t buttons, int wheel, uint8_t modifiers);

// What the host has asked for: nothing, 0, or CSI ? 1000, 1002 or 1003 h;
// and CSI ? 1006 h, the reports in decimal.  Off at reset and soft reset.
enum : uint8_t { MOUSE_BUTTONS = 1, MOUSE_DRAG, MOUSE_ALL };
extern uint8_t mouse_tracking;
extern bool mouse_sgr;

// gen-decompose.mjs's tables, in decompose.cc.
struct Decomposition {
  uint16_t code;
  uint8_t base, mark;
};
extern const Decomposition DECOMPOSITIONS[];
extern const int DECOMPOSITION_COUNT;
extern const uint8_t MARK_BELOW[16];

}  // namespace terminal

#endif
