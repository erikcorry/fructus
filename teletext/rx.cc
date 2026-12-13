// rx.cc - pages from the serial line's bytes: see rx.h for the protocol.
#include "rx.h"

namespace teletext {

Page pages[2];

namespace {

// The page the bytes go into; the other is the one receive gave last.
uint8_t rx_page;

// Where the next byte goes.  pos counts the page's bytes and runs on past
// 1000, so a long page is told from a whole one.
uint16_t pos;

// A byte from the line: true when it ends a whole page, pages[rx_page].
bool byte(uint8_t b) {
  if (b == END_OF_PAGE) {
    bool whole = pos == PAGE_BYTES;
    pos = 0;
    return whole;
  }
  // The page as bytes, row after row: text[0][pos] would index past row 0.
  if (pos < PAGE_BYTES) ((uint8_t *) &pages[rx_page])[pos] = b & 0x7f;
  pos++;
  return false;
}

}  // namespace

const Page *receive(const uint8_t *bytes, int n) {
  const Page *whole = nullptr;
  for (int i = 0; i < n; i++)
    if (byte(bytes[i])) {
      whole = &pages[rx_page];
      rx_page ^= 1;
    }
  return whole;
}

}  // namespace teletext
