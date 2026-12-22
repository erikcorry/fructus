/* usb-mouse.c - crt/events-usb-mouse.c, the mouse driver, with the
   keyboards' beside it, against tools/usb-mouse.js on tools/fcc-run.mjs:
   tests/usb-mouse-check.mjs.

   Prints each event, "m PORT BUTTONS DX DY WHEEL", and each character typed,
   "k PORT C", and ends at an event with all three buttons down.

   With -DFULL each mouse event has the ring kept full for 60 ms, so that
   the driver handles the reports which come in with no room for their
   events; and only the sums are printed, "sum EVENTS DX DY WHEEL".  The ring
   is filled with events of the program's own, and the last of them, when
   there is nothing else in the ring, waits for the port's next interrupt to
   put its event there and fills up behind it.

   Exits 0, or the number of the check that failed.  */

#include <fructus/cycles.h>
#include <fructus/events.h>
#include <stdio.h>
#include <stdlib.h>

#ifdef FULL
static uint32_t until;
static int fillers;

static void
fill (void)
{
  uint16_t was = events_cli ();
  for (uint8_t n = 255;; n >>= 1)
    {
      while (event_put (EVENT_USER, n))
        fillers++;
      if (!n)
        break;
    }
  events_sei (was);
}

static void
filler (struct event *e, void *context)
{
  (void) e;
  (void) context;
  if (--fillers || (int32_t) (fructus_cycles () - until) > 0)
    return;
  uint32_t t = fructus_cycles ();
  while (fructus_cycles () - t < WAIT)          /* 30000 or so: a frame is 25175 */
    ;
  fill ();
}
#endif

static void
mouse (struct event *e, void *context)
{
  (void) context;
  const struct event_mouse *m = (const struct event_mouse *) e->data;
  static uint8_t buttons[6];
  if (e->length != sizeof *m || m->port > 5)
    exit (1);
  /* Every event says something.  */
  if (!m->dx && !m->dy && !m->wheel && m->buttons == buttons[m->port])
    exit (2);
  buttons[m->port] = m->buttons;
#ifdef FULL
  static int events, x, y, wheel;
  events++;
  x += m->dx;
  y += m->dy;
  wheel += m->wheel;
  if (m->buttons == 7)
    {
      printf ("sum %d %d %d %d\n", events, x, y, wheel);
      exit (0);
    }
  until = fructus_cycles () + 60 * 25175ul;
  if (!fillers)
    fill ();
#else
  printf ("m %d %d %d %d %d\n", m->port, m->buttons, m->dx, m->dy, m->wheel);
  if (m->buttons == 7)
    exit (0);
#endif
}

static void
keys (struct event *e, void *context)
{
  (void) context;
  const struct event_key *k = (const struct event_key *) e->data;
  if (k->down && k->ch)
    printf ("k %d %c\n", k->port, k->ch);
}

int
main (void)
{
  events_on (events_usb_mouse (), mouse, 0);
  events_on (events_usb_keyboard (), keys, 0);
#ifdef FULL
  events_on (EVENT_USER, filler, 0);
#endif
  events_run ();
}
