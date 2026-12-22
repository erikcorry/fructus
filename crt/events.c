/* events.c - the event queue: see fructus/events.h.

   Offsets, not pointers, so that `head' and `tail' are each one word.
   Neither is ever `size': an event that ends at the ring's end leaves 0.
   head == tail is empty, so an event may not fill the ring up to the tail.

   Nothing here needs a lock beyond interrupts off.  A handler runs to the
   end without being interrupted, and the program changes head and open, and
   reads them, only between cli and sei; it frees an event by storing tail,
   which no handler stores.

   THE DEVICES ARE NOT HERE.  Each is a file of its own, events-uart.c and
   events-line.c, and so a member of libc.a of its own, which the linker
   takes only for a program that calls its getter; each defines the
   handler crt/vectors.s's slot for its interrupt line jumps to.  So the
   program has its drivers and no others, and nothing configures it.

   THE VECTOR TABLE COMES WITH THE QUEUE.  This object names __vectors, an
   undefined symbol and no code, and a program that links it - any program
   that registers a handler, or starts the queue - has the linker take
   crt/vectors.s from libc.a for it, whatever its linker script: the
   drivers' interrupts need the table, and a program without the queue
   keeps the 52 bytes.  */
#include <fructus/events.h>

__asm__ (".globl __vectors");

extern volatile uint16_t __shadow_isp;

struct fructus_events fructus_events = {
  .open = EVENTS_NONE,
  .line = { EVENT_NO_LINE, EVENT_NO_LINE },
};

#define E fructus_events

/* The bytes an event of n payload bytes takes.  */
static inline uint16_t
room (uint16_t n)
{
  return 2 + ((n + 1) & ~1u);
}

void
events_init (void *ring, uint16_t size)
{
  E.ring = ring;
  E.size = size;
  E.head = E.tail = E.lost = 0;
  E.open = EVENTS_NONE;
}

/* Where `need' bytes go, or -1 for nowhere.  Past the tail to the end, if
   they fit - up to the very end only if the tail is not at 0, since the
   head would come back to it - and else at the start, before the tail,
   with a no-op event over what is left at the end.  That is under 258
   bytes, as the event did not fit in it: a length byte holds it.  */
static int
place (uint16_t need)
{
  uint16_t h = E.head, t = E.tail;
  if (h >= t)
    {
      uint16_t end = E.size - h;
      if (need < end || (need == end && t != 0))
        return h;
      if (need >= t)
        return -1;
      E.ring[h] = EVENT_NOP;
      E.ring[h + 1] = end - 2;
      return 0;
    }
  return need < t - h ? h : -1;
}

void *
event_put (uint8_t type, uint8_t n)
{
  uint16_t need = room (n);
  int at = place (need);
  if (at < 0)
    {
      E.lost = E.lost + 1;
      return 0;
    }
  uint8_t *e = E.ring + at;
  e[0] = type;
  e[1] = n;
  uint16_t h = at + need;
  E.head = h == E.size ? 0 : h;
  E.open = EVENTS_NONE;
  return e + 2;
}

/* The growing EVENT_RX ends at the head, since whatever is put after it
   closes it.  With an odd length its last word has a spare byte; with an
   even one it takes the next word, if that is free and not past the end.  */
void
event_rx (uint8_t c)
{
  uint16_t o = E.open;
  if (o != EVENTS_NONE)
    {
      uint8_t *e = E.ring + o;
      uint8_t n = e[1];
      if (n != 255)
        {
          if (n & 1)
            {
              e[2 + n] = c;
              e[1] = n + 1;
              return;
            }
          uint16_t h = E.head, t = E.tail, h2 = h + 2;
          if (h != 0 && (h >= t ? h2 < E.size || (h2 == E.size && t != 0) : h2 < t))
            {
              e[2 + n] = c;
              e[1] = n + 1;
              E.head = h2 == E.size ? 0 : h2;
              return;
            }
        }
    }
  uint8_t *p = event_put (EVENT_RX, 1);
  if (p)
    {
      *p = c;
      E.open = p - 2 - E.ring;
    }
}

int
event_append (uint8_t type, const void *data, uint8_t n)
{
  const uint8_t *s = data;
  uint16_t was = events_cli ();
  uint8_t *p = event_put (type, n);
  if (p)
    for (uint8_t i = 0; i < n; i++)
      p[i] = s[i];
  events_sei (was);
  return p != 0;
}

struct event *
event_next (void)
{
  struct event *e = 0;
  uint16_t was = events_cli ();
  uint16_t t = E.tail;
  while (t != E.head)
    {
      struct event *x = (struct event *) (E.ring + t);
      if (x->type != EVENT_NOP)
        {
          if (E.open == t)
            E.open = EVENTS_NONE;
          e = x;
          break;
        }
      t += room (x->length);
      if (t == E.size)
        t = 0;
      E.tail = t;
    }
  events_sei (was);
  return e;
}

/* A driver that waits for room - events-uart.c, holding the host back -
   defines __events_freed, and hears of each event freed.  Without it the
   weak reference is 0 and nothing is called.  */
extern void __events_freed (void) __attribute__ ((weak));

void
event_done (struct event *e)
{
  uint16_t t = (uint8_t *) e - E.ring + room (e->length);
  E.tail = t == E.size ? 0 : t;
  if (__events_freed)
    __events_freed ();
}

/* ---- the event loop ------------------------------------------------------ */

static struct
{
  event_handler handler;
  void *context;
} handlers[EVENT_TYPES];

void
events_on (uint8_t type, event_handler handler, void *context)
{
  if (type < EVENT_TYPES)
    {
      handlers[type].handler = handler;
      handlers[type].context = context;
    }
}

/* What a program gets that brings no ring and no stack of its own: the
   sizes the terminal and teletext use.  The ring holds what comes while
   the program is busy - a row drawn, a page - and the stack is the
   interrupt's: EVENTS_IRQ's saves and the deepest driver's C.  Both
   below 0x8000, as .bss is.  */
static uint8_t default_ring[1024] __attribute__ ((aligned (2)));
static uint8_t interrupt_stack[128] __attribute__ ((aligned (2)));

void
events_start (void)
{
  events_cli ();
  if (!E.ring)
    events_init (default_ring, sizeof default_ring);
  __shadow_isp = (uint16_t) (uintptr_t) (interrupt_stack + sizeof interrupt_stack);
  events_sei (1);               /* on, whatever they were: they are off from reset */
}

/* IT SPINS WHEN THERE IS NOTHING TO DO, rather than halting.  `sei; halt'
   would wait for an interrupt, but one that came between finding the queue
   empty and the halt would leave its event there until the next.  */
void
events_run (void)
{
  events_start ();
  for (;;)
    {
      struct event *e = event_next ();
      if (!e)
        continue;
      if (e->type < EVENT_TYPES && handlers[e->type].handler)
        handlers[e->type].handler (e, handlers[e->type].context);
      event_done (e);
    }
}
