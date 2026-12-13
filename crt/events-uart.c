/* events-uart.c - the UART's receive interrupt, for the event queue: see
   fructus/events.h.  A member of libc.a of its own, so that only a program
   that calls events_uart_rx has it, and its entry in the drivers' table.  */
#include <fructus/events.h>
#include <fructus/uart.h>

/* A plain load of the UART's status is its enables as written; only the
   window of fructus/io.h, inside fructus_uart_ready, reads the hardware's.  */
static void
interrupt (void)
{
  if (!(__uart_status & FRUCTUS_UART_RX_INTERRUPT))
    return;
  if (!fructus_uart_ready ())
    return;
  event_rx ((uint8_t) fructus_io_load (&__console));
}

/* The receive interrupt on, keeping whatever else the program has on.  */
static void
start (void)
{
  __uart_status = __uart_status | FRUCTUS_UART_RX_INTERRUPT;
}

EVENTS_DRIVER (events_uart_driver, interrupt, start);

uint8_t
events_uart_rx (void)
{
  return EVENT_RX;
}
