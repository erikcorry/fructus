/* usb-unsupported.c - a full-speed device on a port without full speed:
   tests/usb-keyboard-check.mjs.  Prints the first thing the driver says of
   it, an EVENT_UNSUPPORTED or a key, and which connector.  */
#include <fructus/events.h>
#include <stdio.h>
#include <stdlib.h>

static void
keys (struct event *e, void *context)
{
  (void) context;
  printf ("key %d\n", ((struct event_key *) e->data)->port);
  exit (0);
}

static void
unsupported (struct event *e, void *context)
{
  (void) context;
  printf ("unsupported %d\n", ((struct event_unsupported *) e->data)->port);
  exit (e->length != sizeof (struct event_unsupported));
}

int
main (void)
{
  events_on (events_usb_keyboard (), keys, 0);
  events_on (EVENT_UNSUPPORTED, unsupported, 0);
  events_run ();
}
