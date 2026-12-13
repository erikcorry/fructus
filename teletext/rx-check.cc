// rx-check.cc - rx.cc's pages, from the UART's interrupt through the event
// queue; teletext/rx-check.mjs runs it.
//
// tools/fcc-run.mjs --paced sends the bytes at 115200 baud and raises the
// interrupt line for each.  The EVENT_RX handler gives them to receive(),
// and for each of the first three pages it gives prints
//
//     page N sum S
//
// N the page's index, S the sum of its 1000 bytes; then "lost N", the bytes
// the event queue had no room for, and the end.
#include "rx.h"

#include <stdlib.h>
#include <fructus/events.h>
#include <fructus/uart.h>

using namespace teletext;

static void put(const char *s) {
  while (*s) fructus_uart_putc(*s++);
}

static void number(unsigned v) {
  char digits[6];
  int n = 0;
  do digits[n++] = '0' + v % 10; while (v /= 10);
  while (n) fructus_uart_putc(digits[--n]);
}

static void bytes(struct event *e, void *context) {
  int &pages_seen = *static_cast<int *>(context);
  const Page *p = receive(e->data, e->length);
  if (!p) return;
  put("page ");
  number(p - pages);
  uint16_t sum = 0;
  for (int r = 0; r < ROWS; r++)
    for (int c = 0; c < COLUMNS; c++) sum += p->text[r][c];
  put(" sum ");
  number(sum);
  put("\n");
  if (++pages_seen < 3) return;
  put("lost ");
  number(fructus_events.lost);
  put("\n");
  exit(0);
}

int main() {
  static int pages_seen;
  events_on(events_uart_rx(), bytes, &pages_seen);
  events_run();
}
