/* events-uart.c - the UART's receive interrupt, for the event queue: see
   fructus/events.h.  A member of libc.a of its own, so that only a program
   that calls events_uart_rx has it, and with it the handler for the UART's
   receive line, [cpu.irq] uart_rx.  */
#include <fructus/events.h>
#include <fructus/uart.h>

/* Entered only for a byte waiting, so nothing to look at first: the load,
   in fructus/io.h's window, takes it and drops the line.  */
static void __attribute__ ((used))
interrupt (void)
{
  event_rx ((uint8_t) fructus_io_load (&__console));
}

EVENTS_IRQ (uart_rx, interrupt);

/* The receive interrupt on, keeping whatever else the program has on.  It
   comes once interrupts are, at events_start.  */
uint8_t
events_uart_rx (void)
{
  __uart_status = __uart_status | FRUCTUS_UART_RX_INTERRUPT;
  return EVENT_RX;
}
