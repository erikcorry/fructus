/* events-line.c - the display's line interrupt, for the event queue: see
   fructus/events.h.  A member of libc.a of its own, so that only a program
   that calls events_display_line has it, and with it the handler for the
   display's line, [cpu.irq] line.  The program turns the interrupt on,
   DISPLAY_LINE_IRQ_WORD, and says which lines it wants,
   fructus_events.line: a program may want it on only while it waits, since
   it comes every eighth line.  */
#include <fructus/events.h>
#include <fructus/display.h>

/* Entered only with the interrupt on and a line begun: the status says
   which, and writing the enable again clears the flag and drops the line.  */
static void __attribute__ ((used))
interrupt (void)
{
  uint16_t s = DISPLAY_STATUS;
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
  int16_t line = DISPLAY_LINE (s);
  if (line == fructus_events.line[0] || line == fructus_events.line[1])
    {
      int16_t *p = event_put (EVENT_LINE, 2);
      if (p)
        *p = line;
    }
}

EVENTS_IRQ (line, interrupt);

uint8_t
events_display_line (void)
{
  return EVENT_LINE;
}
