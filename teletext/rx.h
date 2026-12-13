// rx.h - teletext pages from the serial line, through the event queue.
//
// THE PROTOCOL: a page is its 1000 bytes, row by row, and then a 0.  0 is
// free in a level 1 page - the spacing attributes are 0x01-0x1f - and 12,
// which would have been the obvious "new page", is normal height.  A byte
// is stored with bit 7 clear, so a sender may use the BBC's 0x80-0x9f for
// the attributes; only a 0 as sent ends the page.  A page that came up short
// or long, a byte lost, say, is dropped, and the next one starts clean at
// its first byte.
//
// THE BYTES COME THROUGH THE EVENT QUEUE, fructus/events.h: main.cc's
// handler for EVENT_RX hands each event's bytes to receive().  The bytes
// that come while a page is drawn, 9-14 ms, wait in the queue's ring: some
// 160 at 115200 baud.
//
// TWO PAGES.  One is being received; the other is the one receive last
// gave, which the program draws, and draws again when the flashing changes
// phase.  When a page is completed, receive gives it and the two trade at
// once, so what is received next is written over the page given before,
// which the program has stopped drawing by then.  Two pages completed in
// one call give the newer: the program gets the newest whole page, never a
// mix.
#ifndef TELETEXT_RX_H
#define TELETEXT_RX_H

#include <stdint.h>

namespace teletext {

constexpr int COLUMNS = 40, ROWS = 25, PAGE_BYTES = COLUMNS * ROWS;
constexpr uint8_t END_OF_PAGE = 0;

struct Page {
  uint8_t text[ROWS][COLUMNS];
};

extern Page pages[2];

// Bytes from the line, into the page being received: the newest page they
// complete, or nullptr.  The page given before is written over from here on.
const Page *receive(const uint8_t *bytes, int n);

}  // namespace teletext

#endif
