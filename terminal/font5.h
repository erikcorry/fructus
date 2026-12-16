// font5.h - the dense terminal's font: 256 codes of 5x8, Latin-1's.
//
// terminal/gen-font5.mjs makes font5.cc from Spleentt 5x8 and says how.  A
// cell's base is its code: ASCII 0x20-0x7e, Latin-1 0xa0-0xff, box drawing
// 0x01-0x0f - its arms - SYMBOLS from 0x80, or FALLBACK.  FONT is one font
// row a line, 256 bytes each: line L of a cell shows FONT[256 L + code], and the line table's
// font_line for line L is 4 L.  A row's pixels are its low five bits, bit 0
// leftmost.
#ifndef TERMINAL_FONT5_H
#define TERMINAL_FONT5_H

#include <stdint.h>

namespace terminal {

constexpr int LINES = 8;
constexpr uint8_t FALLBACK = 0x7f;      // an empty box, for what the font lacks

// The codes from SYMBOL: gen-font5.mjs reads them here.  There is room to
// 0x9f.
constexpr uint8_t SYMBOL = 0x80;
constexpr char16_t SYMBOLS[] = u"←↑→↓▔…↔↕⎿✓✗●";
constexpr int SYMBOL_COUNT = sizeof SYMBOLS / sizeof SYMBOLS[0] - 1;

// The code of c, one of SYMBOLS.
constexpr uint8_t symbol(char16_t c) {
  int i = 0;
  while (SYMBOLS[i] != c) i++;
  return SYMBOL + i;
}

constexpr uint8_t UP = 1, DOWN = 2, LEFT = 4, RIGHT = 8;   // box drawing's arms

extern const uint8_t FONT[LINES * 256];
extern const uint8_t BOX[128];          // U+2500-U+257F's codes, 0 for ╱ ╲ ╳

}  // namespace terminal

#endif
