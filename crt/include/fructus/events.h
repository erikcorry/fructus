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
   and its driver, events_display_line below, makes an EVENT_LINE, payload
   the line as an int16_t, only for the lines in fructus_events.line[0] and
   [1], which must be multiples of 8.  They are signed, so -32 is in the
   back porch, after the sync, and 480 and 488 in the front porch.  To have
   more than two, the program, given one line's event, writes the next it
   wants into that word.  EVENT_NO_LINE matches nothing.  An interrupt held off for eight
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
/* 3 - 7 are the system's to come; 8 - 15 the program's own.  Those sixteen
   have handlers, events_on; a type above them may be appended and taken
   with event_next, but events_run frees it unseen.  */
#define EVENT_USER  8
#define EVENT_TYPES 16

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

/* THE EVENT LOOP.  A program registers a handler for each type it wants,
   and then gives main over to events_run, which never returns:

       static void bytes (struct event *e, void *context) { ... }

       int main (void)
       {
         events_on (events_uart_rx (), bytes, &state);
         events_run ();
       }

   events_run starts the queue, as events_start does, and then takes each
   event, calls its type's handler with it and the context given, and frees
   it.  A handler may take as long as it likes - what comes meanwhile waits
   in the ring - and may append events of its own.  An event with no
   handler is freed unseen.  One handler a type: a second events_on for it
   replaces the first.

   events_start is the same start without the loop, for a program that
   takes its events itself, with event_next and event_done.  Interrupts
   off, then: the ring, if the program has given none with events_init a
   default of 1K; the interrupt stack, 128 bytes, into __shadow_isp; each
   driver's start; and interrupts on.  */
typedef void (*event_handler) (struct event *e, void *context);
void events_on (uint8_t type, event_handler handler, void *context);
void events_start (void);
void events_run (void) __attribute__ ((noreturn));

/* THE DRIVERS, AND THEIR GETTERS.  An event from a device has its type from
   a function, not a constant, because calling it is what puts the driver
   into the program: each is in a member of libc.a of its own, with the
   driver's half of the interrupt and an entry in the linker's table of
   drivers, and the linker takes a member only for a symbol something
   wants.  So the drivers a program has are the getters it calls, and
   there is nothing to configure.

   events_uart_rx: EVENT_RX, the UART's bytes.  Its start turns the
   receive interrupt on; the baud rate is the program's, __uart_divisor.

   events_display_line: EVENT_LINE, the display's line interrupt, for the
   lines in fructus_events.line.  The program turns the interrupt on,
   DISPLAY_LINE_IRQ_WORD, and may keep it on only while it waits: it comes
   every eighth line, some 2% of the processor.  */
uint8_t events_uart_rx (void);
uint8_t events_display_line (void);

/* A DRIVER, for one more device: a file of its own in crt/ - fcc builds
   each into libc.a - with a getter, and

       EVENTS_DRIVER (name, interrupt, start);

   interrupt: called on every interrupt, from the dispatcher, with
   interrupts off; it looks at its device's status, through fructus/io.h's
   window, and does nothing unless its interrupt is on and pending, and
   otherwise puts an event with event_put or event_rx.  start: from
   events_start, with interrupts off, to turn the device's interrupt on; 0
   for none.  THE VECTOR: crt/vectors.s's brk slot jumps to events_irq,
   which saves what C may change and calls each driver's interrupt in turn;
   it is in events.c, which any driver brings in, and crt/vectors.s has a
   weak events_irq that only returns for a program that has no queue.  A
   program with a vector table of its own defines __vectors, and gets only
   its own.  */
struct events_driver
{
  void (*interrupt) (void);
  void (*start) (void);
};
#define EVENTS_DRIVER(name, interrupt, start)                                 \
  __attribute__ ((used, section (".events_drivers")))                         \
  const struct events_driver name = { interrupt, start }

/* events_irq: the handler crt/vectors.s jumps to, with its own saves and
   rti.  events_dispatch: the drivers' halves alone, in C, for the handler
   of a program with a vector table of its own.  */
void events_irq (void);
void events_dispatch (void);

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
