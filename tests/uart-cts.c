/* uart-cts.c - crt/events-uart.c holding the host back, on tools/fcc-run.mjs.

   The line at 921600 baud, a byte every 270 cycles, and a handler that takes
   longer than that over each byte: without the hold the event ring fills and
   bytes are lost.  The runner's --paced line stops a few bytes after
   FRUCTUS_UART_HOLD is set and goes on once it is cleared, as the board's
   converter does on CTS#.  Takes N bytes, the input's length, then prints

       bytes B sum S lost L held H

   B the bytes taken, S their sum, L fructus_events.lost and H the events
   that found the hold set - more than none, or the test proved nothing.  */
#include <stdio.h>
#include <stdlib.h>
#include <fructus/events.h>
#include <fructus/uart.h>

#define N 8000

static unsigned taken, sum, held;

static void
bytes (struct event *e, void *context)
{
  (void) context;
  if (__uart_status & FRUCTUS_UART_HOLD)
    held++;
  for (uint8_t i = 0; i < e->length; i++)
    {
      sum = (sum + e->data[i]) & 0xffff;
      for (volatile int k = 0; k < 40; k++)
        ;
    }
  taken += e->length;
  if (taken < N)
    return;
  printf ("bytes %u sum %u lost %u held %u\n", taken, sum, fructus_events.lost, held);
  exit (0);
}

int
main (void)
{
  fructus_uart_divisor (FRUCTUS_UART_DIV_921600);
  events_on (events_uart_rx (), bytes, 0);
  events_run ();
}
