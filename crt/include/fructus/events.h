/* fructus/events.h - one event queue, for a program that is an event loop.

   A ring of bytes holding events inline, each

       type     1 byte     0 is a no-op, which pads; see EVENT_* below
       length   1 byte     the payload's bytes, 0 - 255
       payload  length bytes

   starting at an even address and taking 2 + length rounded up to even
   bytes, so its first two bytes are one aligned word and the space left at
   the ring's end is always even.  AN EVENT NEVER CROSSES THE WRAPAROUND: one
   that would is put at the ring's start, and the bytes left at the end
   become a no-op event.

   INTERRUPT HANDLERS ADD EVENTS, with event_put, without locking: nothing
   interrupts a handler.  THE PROGRAM ADDS AND TAKES THEM with interrupts
   off around the change - event_append and event_next do the cli and sei
   themselves - and then works on the event it took with interrupts on, and
   frees it with event_done, one store.

   BYTES FROM THE UART ARE COALESCED: event_rx adds a byte to the last
   EVENT_RX if the program has not taken it yet, and nothing has been put
   after it.  So a byte costs two bytes of ring only when the program is
   keeping up anyway.  event_next ends the event it takes: what comes after
   starts a new one.

   THE DISPLAY'S LINE INTERRUPT comes every eighth line (fructus/display.h),
   and events_line_interrupt makes an EVENT_LINE, payload the line as an
   int16_t, only for the lines in fructus_events.line[0] and [1], which must
   be multiples of 8.  They are signed, so -32 is in the back porch, after
   the sync, and 480 and 488 in the front porch.  To have more than two, the
   program, given one line's event, writes the next it wants into that
   word.  EVENT_NO_LINE matches nothing.  An interrupt held off for eight
   lines - interrupts off for 6,400 cycles - misses that line's event.

   The ring must be below 0x8000: blit mode's loads above it read the
   frame buffer, in a handler as anywhere.  */
#ifndef _FRUCTUS_EVENTS_H
#define _FRUCTUS_EVENTS_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define EVENT_NOP   0      /* nothing: padding */
#define EVENT_RX    1      /* bytes from the UART, 1 - 255 of them */
#define EVENT_LINE  2      /* the display reached a line: int16_t, 2 bytes */
/* 3 - 0x7f are the system's to come; 0x80 - 0xff the program's own.  */
#define EVENT_USER  0x80

#define EVENT_NO_LINE ((int16_t) 0x8000)

struct event {
  uint8_t type;
  uint8_t length;
  uint8_t data[];
};

struct fructus_events {
  uint8_t *ring;               /* even, below 0x8000 */
  uint16_t size;               /* even */
  volatile uint16_t head;      /* where the next event goes */
  volatile uint16_t tail;      /* the oldest; the program's alone */
  volatile uint16_t open;      /* the EVENT_RX still growing, or EVENTS_NONE */
  volatile uint16_t lost;      /* events, and bytes, there was no room for */
  volatile int16_t line[2];    /* the lines that make an EVENT_LINE */
};
#define EVENTS_NONE 0xffff

extern struct fructus_events fructus_events;

/* The ring: `size' bytes at `ring', both even.  Interrupts off.  */
void events_init (void *ring, uint16_t size);

/* WITH INTERRUPTS OFF - in a handler, or between cli and sei: room for an
   event of n payload bytes, its type and length written, or 0 and `lost'
   counted when the ring is full.  Fill in the payload before interrupts are
   on again.  */
void *event_put (uint8_t type, uint8_t n);

/* With interrupts off: a byte received, into the growing EVENT_RX or a new
   one.  */
void event_rx (uint8_t c);

/* From the program, interrupts on: an event of n bytes from data, with
   interrupts off while it is put.  0 if there was no room.  */
int event_append (uint8_t type, const void *data, uint8_t n);

/* The oldest event, or 0 for none: no-op events are skipped and freed.  It
   stays in the ring, and no handler changes it, until event_done.  */
struct event *event_next (void);

/* Free the event event_next gave, which must be the oldest.  */
void event_done (struct event *e);

/* THE HANDLERS.  The C library's vector table, crt/vectors.s, sends the
   interrupt line to events_irq; the halves are for a program with a vector
   table and handler of its own, which defines __vectors.  Each
   loads its device's status through fructus/io.h's window, and does nothing
   unless its interrupt is enabled and pending.

   events_line_interrupt: the line interrupt, cleared and kept on, and an
   EVENT_LINE if the line is one of fructus_events.line.

   events_uart_interrupt: the byte received, if there is one, to event_rx.

   events_interrupt: both, for a shim that saves r0, r1, r5 and lr.

   events_irq: the same, but in assembly, with its own saves and rti, at
   about half the cost - some 70 cycles, against 6,400 between line
   interrupts: the handler a program that wants only these jumps to from its
   brk vector.  */
void events_line_interrupt (void);
void events_uart_interrupt (void);
void events_interrupt (void);
void events_irq (void);
void events_post_line (int16_t line);

static inline void
events_cli (void)
{
  __asm__ volatile ("cli" ::: "memory");
}

static inline void
events_sei (void)
{
  __asm__ volatile ("sei" ::: "memory");
}

#ifdef __cplusplus
}
#endif

#endif
