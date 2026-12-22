/* usb-keys.c - crt/events-usb.c and its keyboards, against
   tools/usb-keyboard.js on tools/fcc-run.mjs: tests/usb-keyboard-check.mjs.

   events_run with nothing but EVENT_KEY's handler, which is slow on
   purpose: each key pressed holds it 5 ms, so that the port's events wait
   behind it, and every fourth fills the ring first with events of no type,
   so that what the port's interrupt puts meanwhile is lost - with two
   keyboards, sometimes the end of a transaction the driver has just
   started, which its watchdog must then end.  Each key pressed that
   has a character is printed after its device's number - its
   connector's, or 2 - 5 behind a hub - "0H0i1x...", so
   that two keyboards typing at once can be told apart.  Each event is
   checked against the keys down: a key pressed while down, or released
   while up, or repeated while up, or with `modifiers' disagreeing with the
   modifier keys' own events - but for the right alt's bit, which AltGr
   takes when it types a character or is a dead key's - fails.  Characters are printed in
   UTF-8, and repeats too.  The run ends when every device that has typed has
   typed a newline, and a newline must come with no key but itself down.

   Exits 0, or the number of the check that failed.  */

#include <fructus/events.h>
#include <fructus/cycles.h>
#include <stdio.h>
#include <stdlib.h>

static uint8_t down[6][32];             /* a bit a usage */
static uint8_t modifiers[6];
static uint8_t typing, ended;           /* a bit a device */

static int
is_down (int k, uint8_t u)
{
  return (down[k][u >> 3] >> (u & 7)) & 1;
}

static void
keys (struct event *e, void *context)
{
  (void) context;
  struct event_key *key = (struct event_key *) e->data;
  int k = key->port;
  uint8_t u = key->usage;
  if (e->length != sizeof *key || k > 5)
    exit (1);
  if (key->down == 2)
    {
      if (!is_down (k, u))
        exit (6);
    }
  else
    {
      if (key->down == is_down (k, u))
        exit (key->down ? 2 : 3);
      down[k][u >> 3] ^= 1 << (u & 7);
      if (u >= 0xe0)
        modifiers[k] ^= 1 << (u - 0xe0);
    }
  if (key->modifiers != modifiers[k]
      && !(u < 0xe0 && key->modifiers == (modifiers[k] & ~0x40)))
    exit (4);
  if (!key->down || !key->ch)
    return;
  static uint8_t presses;
  if (++presses % 4 == 0)
    {
      /* Full at once: a transaction the driver has just started ends
         about 100 us on, and its event must find no room.  */
      uint16_t was = events_cli ();
      for (uint8_t n = 255; n; n >>= 1)
        while (event_put (EVENT_TYPES, n))
          ;
      events_sei (was);
    }
  uint32_t t = fructus_cycles ();
  while (fructus_cycles () - t < 5 * 25175ul)
    ;
  typing |= 1 << k;
  putchar ('0' + k);
  uint16_t c = key->ch;
  if (c >= 0x800)
    putchar (0xe0 | c >> 12), putchar (0x80 | (c >> 6 & 0x3f));
  else if (c >= 0x80)
    putchar (0xc0 | c >> 6);
  putchar (c >= 0x80 ? 0x80 | (c & 0x3f) : c);
  if (c != '\n')
    return;
  for (int i = 0; i < 32; i++)
    if (down[k][i] != (i == (u >> 3) ? 1 << (u & 7) : 0))
      exit (5);
  ended |= 1 << k;
  if (ended == typing)
    exit (0);
}

int
main (void)
{
  events_on (events_usb_keyboard (), keys, 0);
  events_run ();
}
