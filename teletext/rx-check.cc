// rx-check.cc - rx.cc's pages, from the UART's interrupt through the event
// queue; teletext/rx-check.mjs runs it.
//
// tools/fcc-run.mjs --paced sends the bytes at 115200 baud and raises the
// interrupt line for each.  For each of the first three pages take_page
// gives, and for one call more at the end, it prints
//
//     page N sum S
//
// N the page's index, S the sum of its 1000 bytes; "none" when there is no
// page to take.  Then "lost N", the bytes the event queue had no room for.
#include "rx.h"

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

static void report(const Page *p) {
  if (!p) {
    put("none\n");
    return;
  }
  put("page ");
  number(p - pages);
  uint16_t sum = 0;
  for (int r = 0; r < ROWS; r++)
    for (int c = 0; c < COLUMNS; c++) sum += p->text[r][c];
  put(" sum ");
  number(sum);
  put("\n");
}

int main() {
  rx_start();
  for (int n = 0; n < 3;)
    if (const Page *p = take_page()) {
      report(p);
      n++;
    }
  report(take_page());
  put("lost ");
  number(fructus_events.lost);
  put("\n");
  return 0;
}
