// rx.cc - pages from the event queue: see rx.h for the protocol.
#include "rx.h"

#include <fructus/events.h>
#include <fructus/uart.h>

extern "C" volatile uint16_t __shadow_isp;

namespace teletext {

Page pages[2];

namespace {

// The page the bytes go into; the other is the one take_page gave last.
uint8_t rx_page;

// Where the next byte goes.  pos counts the page's bytes and runs on past
// 1000, so a long page is told from a whole one.
uint16_t pos;

// The ring holds what comes while a page is drawn, coalesced into one
// EVENT_RX: some 160 bytes at 115200 baud, 320 at 230400.  Below 0x8000, as
// everything written is.
constexpr uint16_t RING = 1024;
__attribute__((aligned(2))) uint8_t ring[RING];

// events_irq saves what it uses on the interrupt stack, as the terminal's.
__attribute__((aligned(2))) uint8_t interrupt_stack[128];

// A byte from the line: true when it ends a whole page, pages[rx_page].
bool receive(uint8_t byte) {
  if (byte == END_OF_PAGE) {
    bool whole = pos == PAGE_BYTES;
    pos = 0;
    return whole;
  }
  // The page as bytes, row after row: text[0][pos] would index past row 0.
  if (pos < PAGE_BYTES) ((uint8_t *) &pages[rx_page])[pos] = byte & 0x7f;
  pos++;
  return false;
}

}  // namespace

void rx_start() {
  __shadow_isp = (uint16_t) (uintptr_t) (interrupt_stack + sizeof interrupt_stack);
  events_init(ring, RING);
  __uart_status = FRUCTUS_UART_RX_INTERRUPT;
  events_sei();
}

const Page *take_page() {
  const Page *whole = nullptr;
  while (struct event *e = event_next()) {
    if (e->type == EVENT_RX)
      for (int i = 0; i < e->length; i++)
        if (receive(e->data[i])) {
          whole = &pages[rx_page];
          rx_page ^= 1;
        }
    event_done(e);
  }
  return whole;
}

}  // namespace teletext
