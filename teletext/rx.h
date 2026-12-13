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
// THE BYTES COME THROUGH THE EVENT QUEUE, fructus/events.h, as the
// terminal's do: the UART's interrupt enters the C library's events_irq,
// which adds each byte to an EVENT_RX, and take_page() empties the queue
// into the page being received.  The bytes that come while a page is drawn,
// 9-14 ms, wait in the ring: some 160 at 115200 baud.
//
// TWO PAGES.  One is being received; the other is the one take_page last
// gave, which the main program draws, and draws again when the flashing
// changes phase.  When a page is completed, take_page gives it and the two
// trade at once, so what is received next is written over the page given
// before, which the program has stopped drawing by then.  Two pages
// completed in one call give the newer: the program gets the newest whole
// page, never a mix.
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

// The event queue, the interrupt stack, the UART's receive interrupt, and
// interrupts on.
void rx_start();

// What has come from the line, into the page being received: the newest
// page completed since the last call, or nullptr.  The page given before is
// written over from here on.
const Page *take_page();

}  // namespace teletext

#endif
