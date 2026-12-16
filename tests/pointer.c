/* pointer.c - crt/pointer.c, the mouse pointer, with tools/usb-mouse.js's
   mouse on tools/fcc-run.mjs: tests/pointer-check.mjs.

   A blue screen, and the pointer on it, hidden while the right button is
   down.  Prints where it is at each mouse event, "X Y SHOWN".  Line 480's
   handler is late, by 0 to 15 ms, no two frames alike, as a program's that
   is drawing would be.  Ends six frames after all three buttons are down.  */

#include <fructus/cycles.h>
#include <fructus/display.h>
#include <fructus/pointer.h>
#include <stdio.h>
#include <stdlib.h>

static uint8_t left;

static void
mouse (struct event *e, void *context)
{
  (void) context;
  const struct event_mouse *m = (const struct event_mouse *) e->data;
  pointer_move (m);
  if (m->buttons == 2)
    pointer_hide ();
  if (m->buttons == 7)
    left = 6;
  printf ("%d %d %d\n", fructus_pointer.x, fructus_pointer.y, fructus_pointer.shown);
}

static void
line (struct event *e, void *context)
{
  (void) e;
  (void) context;
  static uint16_t late;
  late = (late + 5003) % 12000;
  uint32_t t = fructus_cycles ();
  while (fructus_cycles () - t < 32ul * late)
    ;
  pointer_blank ();
  if (left && !--left)
    exit (0);
}

int
main (void)
{
  uint8_t *blue = (uint8_t *) 0x8000;
  DISPLAY_MODE = DISPLAY_SHOW_A | DISPLAY_WRITETHRU;
  display_sync ();
  for (int i = 0; i < 80; i++)
    blue[i] = DISPLAY_RGB (0, 0, 5);
  for (int i = 0; i < 512; i++)
    {
      DISPLAY_LINEMODE[i] = DISPLAY_8BPP | DISPLAY_WIDTH (8);
      DISPLAY_BACKGROUND[i] = 0x8000 | DISPLAY_NO_TEXT;
    }
  pointer_setup ();
  DISPLAY_MODE = DISPLAY_WRITETHRU;
  events_on (events_usb_mouse (), mouse, 0);
  events_on (events_display_line (), line, 0);
  fructus_events.line[0] = 480;
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
  events_run ();
}
