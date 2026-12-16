/* events-uart.c - the UART's receive interrupt, for the event queue: see
   fructus/events.h.  A member of libc.a of its own, so that only a program
   that calls events_uart_rx has it, and with it the handler for the UART's
   receive line, [cpu.irq] uart_rx.

   IT HOLDS THE HOST BACK when the ring is nearly full: FRUCTUS_UART_HOLD,
   which the board puts on the converter's CTS#.  Set by the interrupt when
   fewer than HOLD_ROOM bytes are free, with room for what the converter
   sends after it - the byte under way and a few more - and the EVENT_RX
   that a key between them would start; cleared from event_done once half
   the ring is, so that the line does not stop and start at every event.
   So a ring of 256 bytes at least.  A host that does not look at CTS -
   stty -crtscts - is not held, and what it sends with the ring full is
   lost.  */
#include <fructus/events.h>
#include <fructus/uart.h>

#define HOLD_ROOM 128

#define E fructus_events

/* The bytes free.  */
static uint16_t
room (void)
{
  uint16_t h = E.head, t = E.tail;
  return h >= t ? E.size - h + t : t - h;
}

/* Entered only for a byte waiting, so nothing to look at first: the load,
   in fructus/io.h's window, takes it and drops the line.  The status word's
   plain load is the word last stored there, hold and the enables.  */
static void __attribute__ ((used))
interrupt (void)
{
  event_rx ((uint8_t) fructus_io_load (&__console));
  if (room () < HOLD_ROOM)
    __uart_status = __uart_status | FRUCTUS_UART_HOLD;
}

EVENTS_IRQ (uart_rx, interrupt);

/* From event_done, in the program, with interrupts on.  No cli: the
   interrupt sets hold only with under HOLD_ROOM free, and this clears it
   only with half the ring free, so neither undoes the other between its
   load and its store - and nothing else in an interrupt stores the status
   word.  */
void
__events_freed (void)
{
  if ((__uart_status & FRUCTUS_UART_HOLD) && room () >= E.size / 2)
    __uart_status = __uart_status & ~FRUCTUS_UART_HOLD;
}

/* The receive interrupt on, keeping whatever else the program has on.  It
   comes once interrupts are, at events_start.  */
uint8_t
events_uart_rx (void)
{
  __uart_status = __uart_status | FRUCTUS_UART_RX_INTERRUPT;
  return EVENT_RX;
}
