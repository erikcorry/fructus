/* events.c - the event queue: see fructus/events.h.

   Offsets, not pointers, so that `head' and `tail' are each one word.
   Neither is ever `size': an event that ends at the ring's end leaves 0.
   head == tail is empty, so an event may not fill the ring up to the tail.

   Nothing here needs a lock beyond interrupts off.  A handler runs to the
   end without being interrupted, and the program changes head and open, and
   reads them, only between cli and sei; it frees an event by storing tail,
   which no handler stores.  */
#include <fructus/events.h>
#include <fructus/display.h>
#include <fructus/uart.h>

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
  events_cli ();
  uint8_t *p = event_put (type, n);
  if (p)
    for (uint8_t i = 0; i < n; i++)
      p[i] = s[i];
  events_sei ();
  return p != 0;
}

struct event *
event_next (void)
{
  struct event *e = 0;
  events_cli ();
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
  events_sei ();
  return e;
}

void
event_done (struct event *e)
{
  uint16_t t = (uint8_t *) e - E.ring + room (e->length);
  E.tail = t == E.size ? 0 : t;
}

/* An EVENT_LINE for `line', if it is asked for: events_irq's slow path.  */
void
events_post_line (int16_t line)
{
  int16_t *p = event_put (EVENT_LINE, 2);
  if (p)
    *p = line;
}

/* A plain load of 0x0486 is the word last written there, so it says
   whether the program has the interrupt on; status bit 14 alone may be set
   with it off, since every line sets it.  */
void
events_line_interrupt (void)
{
  uint16_t on = DISPLAY_LINE_IRQ_WORD;
  if (!(on & DISPLAY_LINE_IRQ_ON))
    return;
  uint16_t s = DISPLAY_STATUS;
  if (!(s & DISPLAY_LINE_IRQ))
    return;
  DISPLAY_LINE_IRQ_WORD = on;
  int16_t line = DISPLAY_LINE (s);
  if (line == E.line[0] || line == E.line[1])
    events_post_line (line);
}

/* Likewise a plain load of the UART's status is its enables as written.  */
void
events_uart_interrupt (void)
{
  if (!(__uart_status & FRUCTUS_UART_RX_INTERRUPT))
    return;
  if (!fructus_uart_ready ())
    return;
  event_rx ((uint8_t) fructus_io_load (&__console));
}

void
events_interrupt (void)
{
  events_line_interrupt ();
  events_uart_interrupt ();
}

/* EVENTS_IRQ, THE WHOLE HANDLER, for a vector to jump to: events_interrupt,
   but in some 70 cycles where that is some 125.  One window of fructus/io.h's reads both status
   words, and a line no one asked for and no byte received return from
   here; the rest go to the C above.  It keeps r0, r1, r2 and r5 and, round
   a call, lr: the C keeps r2 - r4, taking at most one argument.

   The mode's late bit: on, and two instructions before a load sees it.
   The display's status is 0x0484 and the UART's 0x0422, -94 from 0x0480;
   a load of the UART's in a build without it reads the word last written,
   which never says a byte was received.  The UART's status has its
   enables in bits 4 and 5, so bit 4 and bit 1 both set is a byte for the
   handler.  The line interrupt's word, 0x0486, a plain load reads as last
   written.  */
__asm__ (
"        .section .text.events_irq,\"ax\"\n"
"        .globl  events_irq\n"
"events_irq:\n"
"        push    r0, r1, r2\n"
"        push    r5\n"
"        mov     r1, #0x480\n"
"        ld      r2, [r1]\n"             /* the mode */
"        or      r0, r2, #8\n"
"        st      r0, [r1]\n"             /* the late bit on */
"        nop\n"
"        nop\n"
"        ld      r0, [r1, #4]\n"         /* the display's status */
"        ld      r5, [r1, #-94]\n"       /* the UART's */
"        st      r2, [r1]\n"             /* the mode back */
"        brclr   r0, #0x4000, 2f\n"      /* no line begun */
"        ld      r2, [r1, #6]\n"
"        brclr   r2, #1, 2f\n"           /* the line interrupt off */
"        st      r2, [r1, #6]\n"         /* its flag cleared */
"        shl     r0, r0, #6\n"
"        asr     r0, r0, #6\n"           /* the line, signed */
"        mov     r2, #fructus_events\n"
"        ld      r1, [r2, #12]\n"
"        br      eq, r0, r1, 1f\n"
"        ld      r1, [r2, #14]\n"
"        br      ne, r0, r1, 2f\n"
"1:      push    lr, r5\n"              /* r5 the C's to change */
"        call    events_post_line\n"
"        pop     r5, lr\n"
"2:      brclr   r5, #2, 3f\n"           /* no byte received */
"        brclr   r5, #0x10, 3f\n"        /* or not ours */
"        push    lr\n"
"        call    events_uart_interrupt\n"
"        pop     lr\n"
"3:      pop     r5\n"
"        pop     r2, r1, r0\n"
"        rti\n"
"        .text\n");
