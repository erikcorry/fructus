/* events.c - fructus/events.h on tools/fcc-run.mjs: tests/events-check.mjs.

   tools/fcc -Os -T ld/fructus-writethru.ld tests/events.c

   1. THE RING, against a model, with interrupts off: a pseudo-random mix of
      the program's events of 0 - 40 bytes, received bytes, and takes, some
      held while more arrive.  What comes out must be what went in, in order,
      bytes coalesced only into an event not yet taken; no event crosses the
      end; and a put refused only when the ring is nearly full.
   2. THE REAL THING: the UART's and the line interrupts on, the input
      echoed, and the line events logged for three frames' worth of a walk
      round four lines of 8n, each word rewritten with the line after next once
      its own has come.  Each EVENT_RX is held 2,000 cycles, two bytes'
      time at 230400 baud, so later bytes coalesce behind it.  Printed after the echo as "lines ..." and
      "rx events N bytes M lost L".
   3. THE LINE INTERRUPT'S COST: a counting loop for a frame with it off,
      and with it on making no events; printed as "cost N/1000".

   Exits 0, or the number of the check that failed.  */

#include <stdio.h>
#include <fructus/events.h>
#include <fructus/display.h>
#include <fructus/uart.h>
#include <fructus/cycles.h>

static uint8_t ring[512] __attribute__((aligned(2)));

/* --- 1. the ring against a model ---------------------------------------------- */

static uint32_t seed = 12345;
static unsigned
rnd (unsigned n)
{
  seed = seed * 1103515245u + 12345u;
  return (seed >> 16) % n;
}

/* What went in and is not yet out: an item is the program's event, type
   and length and the payload's first byte (the rest count up from it), or
   one received byte, type EVENT_RX.  */
struct item { uint8_t type, n, first; };
static struct item model[400];
static unsigned m_head, m_tail;

static int
check_ring (uint16_t size)
{
  events_init (ring, size);
  m_head = m_tail = 0;
  struct event *held = 0;
  uint8_t held_type = 0, held_n = 0;
  for (int op = 0; op < 6000; op++)
    {
      unsigned r = rnd (10);
      if (r < 3)
        {
          uint8_t n = rnd (41), first = rnd (256), buf[40];
          for (int i = 0; i < n; i++)
            buf[i] = first + i;
          uint16_t lost = fructus_events.lost;
          uint16_t used = (fructus_events.head - fructus_events.tail + size) % size;
          uint8_t type = EVENT_USER + rnd (8);
          if (event_append (type, buf, n))
            model[m_head++ % 400] = (struct item) { type, n, first };
          else if (fructus_events.lost == lost || used + 2 + n + 258 < size)
            return 11;     /* refused, not counted, or with room to spare */
        }
      else if (r < 7)
        {
          uint8_t c = rnd (256);
          uint16_t lost = fructus_events.lost;
          uint16_t was = events_cli ();
          event_rx (c);
          events_sei (was);
          if (fructus_events.lost == lost)
            model[m_head++ % 400] = (struct item) { EVENT_RX, 1, c };
        }
      else if (r < 9 && !held)
        {
          struct event *e = event_next ();
          if (!e)
            {
              if (m_head != m_tail)
                return 12;  /* the ring is empty and the model is not */
              continue;
            }
          if (e->type == EVENT_NOP)
            return 13;
          uint16_t at = (uint8_t *) e - ring;
          if ((at & 1) || at + 2 + e->length > size)
            return 14;      /* odd, or across the end */
          if (e->type == EVENT_RX)
            {
              if (e->length == 0)
                return 15;
              for (int i = 0; i < e->length; i++)
                {
                  struct item it = model[m_tail++ % 400];
                  if (it.type != EVENT_RX || it.first != e->data[i])
                    return 16;
                }
            }
          else
            {
              struct item it = model[m_tail++ % 400];
              if (it.type != e->type || it.n != e->length)
                return 17;
              for (int i = 0; i < e->length; i++)
                if (e->data[i] != (uint8_t) (it.first + i))
                  return 18;
            }
          if (rnd (3) == 0)
            {
              held = e;     /* hold it while more arrives */
              held_type = e->type;
              held_n = e->length;
            }
          else
            event_done (e);
        }
      else if (held)
        {
          if (held->type != held_type || held->length != held_n)
            return 19;      /* a taken event changed */
          event_done (held);
          held = 0;
        }
      if (m_head - m_tail > 390)
        return 20;          /* the model's own ring */
      uint16_t h = fructus_events.head, t = fructus_events.tail;
      if ((h | t) & 1 || h >= size || t >= size)
        return 21;
    }
  return 0;
}

/* --- 2. the line interrupt's cost ------------------------------------------------- */

static uint32_t
count_frame (void)
{
  uint32_t n = 0, end = fructus_cycles () + 525u * 800u;
  while ((int32_t) (fructus_cycles () - end) < 0)
    n++;
  return n;
}

/* --- 3. the real thing ------------------------------------------------------------ */

static const int16_t walk[4] = { -32, 96, 304, 488 };
static int16_t seen[16];

int
main (void)
{
  int r;
  if ((r = check_ring (512)))
    return r;
  if ((r = check_ring (64)))      /* tiny: wraps and refusals all the time */
    return 30 + r;

  /* The getters are what link the two drivers, and turn the UART's
     receive interrupt on: interrupts off first, as they are after reset,
     since check_ring left them on and a byte would go to its ring.
     events_start keeps the ring given here.  */
  events_cli ();
  if (events_uart_rx () != EVENT_RX || events_display_line () != EVENT_LINE)
    return 42;
  events_init (ring, sizeof ring);
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
  fructus_events.line[0] = walk[0];
  fructus_events.line[1] = walk[1];
  __uart_divisor = FRUCTUS_UART_DIV_230400;
  events_start ();

  int nseen = 0, next = 2;
  unsigned rx_events = 0, rx_bytes = 0;
  while (nseen < 12)
    {
      struct event *e = event_next ();
      if (!e)
        continue;
      if (e->type == EVENT_RX)
        {
          rx_events++;
          rx_bytes += e->length;
          for (int i = 0; i < e->length; i++)
            putchar (e->data[i]);
          /* slow, as a terminal drawing a row is, so that bytes coalesce
             while this one is held */
          uint32_t until = fructus_cycles () + 2000;
          while ((int32_t) (fructus_cycles () - until) < 0)
            ;
        }
      else if (e->type == EVENT_LINE)
        {
          int16_t line = *(int16_t *) e->data;
          seen[nseen++] = line;
          /* its word is free: the line after the other word's */
          int k = line == fructus_events.line[0] ? 0 : 1;
          fructus_events.line[k] = walk[next++ & 3];
        }
      else
        return 41;
      event_done (e);
    }
  events_cli ();
  __uart_status = 0;
  DISPLAY_LINE_IRQ_WORD = 0;
  fructus_events.line[0] = fructus_events.line[1] = EVENT_NO_LINE;
  struct event *e;
  while ((e = event_next ()))
    event_done (e);

  /* 2, last, as the handler's reads of the UART's status start
     tools/fcc-run.mjs's input.  */
  uint32_t off = count_frame ();
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
  events_sei (1);
  uint32_t on = count_frame ();
  events_cli ();
  if (event_next ())
    return 40;                    /* no line was asked for */

  printf ("\nlines");
  for (int i = 0; i < nseen; i++)
    printf (" %d", seen[i]);
  printf ("\nrx events %u bytes %u lost %u\n", rx_events, rx_bytes, fructus_events.lost);
  printf ("cost %lu/1000\n", (unsigned long) ((off - on) * 1000 / off));
  return 0;
}
