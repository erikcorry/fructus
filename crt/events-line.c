/* events-line.c - the display's line interrupt, for the event queue: see
   fructus/events.h.  A member of libc.a of its own, so that only a program
   that calls events_display_line has it, and its entry in the drivers'
   table.  The program turns the interrupt on, DISPLAY_LINE_IRQ_WORD, and
   says which lines it wants, fructus_events.line: a program may want it on
   only while it waits, since it comes every eighth line.  */
#include <fructus/events.h>
#include <fructus/display.h>

/* A plain load of 0x0486 is the word last written there, so it says
   whether the program has the interrupt on; status bit 14 alone may be set
   with it off, since every line sets it.  */
static void
interrupt (void)
{
  uint16_t on = DISPLAY_LINE_IRQ_WORD;
  if (!(on & DISPLAY_LINE_IRQ_ON))
    return;
  uint16_t s = DISPLAY_STATUS;
  if (!(s & DISPLAY_LINE_IRQ))
    return;
  DISPLAY_LINE_IRQ_WORD = on;
  int16_t line = DISPLAY_LINE (s);
  if (line == fructus_events.line[0] || line == fructus_events.line[1])
    {
      int16_t *p = event_put (EVENT_LINE, 2);
      if (p)
        *p = line;
    }
}

EVENTS_DRIVER (events_line_driver, interrupt, 0);

uint8_t
events_display_line (void)
{
  return EVENT_LINE;
}
