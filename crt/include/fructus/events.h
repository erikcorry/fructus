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
#define EVENT_USB   3      /* the USB port's interrupt: its driver's own */
#define EVENT_KEY   4      /* a key pressed or released: struct event_key */
#define EVENT_LAYOUT 5     /* the keyboard's layout changed: struct event_layout */
#define EVENT_MOUSE 6      /* a mouse moved, or a button: struct event_mouse */
#define EVENT_UNSUPPORTED 7 /* a USB device the port can't talk to: struct event_unsupported */
/* 8 - 15 are the program's own.  Those sixteen
   have handlers, events_on; a type above them may be appended and taken
   with event_next, but events_run frees it unseen.  */
#define EVENT_USER  8
#define EVENT_TYPES 16

#define EVENT_NO_LINE ((int16_t) 0x8000)

/* EVENT_KEY's payload.  `usage' is the key, by the HID usage tables'
   keyboard page: 0x04 - 0x1d a - z, 0x28 Enter, 0x4f - 0x52 the arrows,
   0xe0 - 0xe7 the modifiers - left control, shift, alt, GUI, then the
   right ones - which come as keys of their own as well as bits in
   `modifiers', in the same order.  Usage 0 is no key: a character a dead
   key left over, pressed and released at once.

   `ch' is the character typed, a Unicode code point, or 0 for a key that
   types none, and for every release.  It is the layout's - US, UK or DK,
   which control-space cycles through, starting at US - with shift and
   AltGr heeded and nothing else: control and alt are the program's to
   apply.  AltGr is the right alt in UK and DK, and a key that types a
   character with it, or is a dead key with it, comes without the right
   alt's bit in `modifiers'.
   DK's dead keys, the accents ` ´ ^ ~ and ¨, type nothing, and the next
   key types the letter with its accent, one of the 111 there are for
   ASCII letters, or the accent and then its own character; space types
   the accent alone.  Caps Lock, one for both connectors as the layout is,
   shifts a key whose plain character is a small letter, ASCII's or
   Latin-1's, and shift with it unshifts; both keyboards' lights show it.
   Num Lock is the same, and starts on: off, the keypad's digits and point
   come as the keys printed under them, Home for 7 and so on, and 5 types
   nothing.

   A key held repeats, the last pressed, from 500 ms 30 times a second
   until it is released or another is pressed: down 2, with the
   character it typed when pressed.  Modifiers and dead keys do not.  */
/* EVENT_LAYOUT's payload, from the keyboard's driver after control-space,
   for a program that shows the layout; one that does not leaves the type
   alone.  `layout' is 0 US, 1 UK or 2 DK, and `name' those two letters.  */
struct event_layout {
  uint8_t layout;
  char name[2];
};

/* EVENT_MOUSE's payload: what has changed since the mouse's last event, as
   it was sent, with no acceleration.  Where the pointer is, if there is
   one, is the program's.  Movement while the ring was full is in the next
   event.  */
struct event_mouse {
  uint8_t buttons;             /* down now: 1 left, 2 right, 4 middle, and
                                  8 and 16 the side ones, if it has them */
  uint8_t port;                /* the USB device: 0 or 1 the one in that
                                  connector, 2 - 5 one behind a hub */
  int16_t dx, dy;              /* to the right and down */
  int16_t wheel;               /* notches away from the user */
};

/* EVENT_UNSUPPORTED's payload.  A full-speed device, as many controllers
   are, on a port that only has low speed, rtl/usb.sv's, never answers; the
   driver, of whichever class, gives it up after three tries, about a third
   of a second, and says so once, until it is unplugged.  For a program to
   tell its user; one that does not leaves the type alone.  */
struct event_unsupported {
  uint8_t port;                /* the connector, 0 or 1 */
};

struct event_key {
  uint8_t usage;
  uint8_t modifiers;
  uint8_t down;                /* 1 pressed, 0 released, 2 repeated */
  uint8_t port;                /* the USB device, as event_mouse's */
  uint16_t ch;                 /* Unicode */
};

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

   THE HANDLER GETS THE EVENT WHERE IT LIES IN THE RING, not a copy: e
   points into the ring, and is good only until the handler returns, when
   events_run frees it.  A handler keeps nothing of it but what it copies
   out, and calls neither event_next nor event_done, which are the loop's.
   Its length and payload are as put, but its TYPE MAY ALREADY BE
   OVERWRITTEN: the handler knows its type from being called, or from
   its context if it serves several.

   events_start is the same start without the loop, for a program that
   takes its events itself, with event_next and event_done.  Interrupts
   off, then: the ring, if the program has given none with events_init a
   default of 1K; the interrupt stack, 128 bytes, into __shadow_isp; and
   interrupts on.  */
typedef void (*event_handler) (struct event *e, void *context);
void events_on (uint8_t type, event_handler handler, void *context);
void events_start (void);
void events_run (void) __attribute__ ((noreturn));

/* THE DRIVERS, AND THEIR GETTERS.  An event from a device has its type from
   a function, not a constant, because calling it is what puts the driver
   into the program: each is in a member of libc.a of its own, with its
   interrupt line's handler, and the linker takes a member only for a symbol
   something wants.  The handler's name is one crt/vectors.s's slot for the
   line jumps to, weakly defined there to halt, and the driver's strong one
   is taken instead.  So the drivers a program has are the getters it calls,
   and there is nothing to configure.  Each line has a vector of its own -
   [cpu.irq] in isa/fructus.toml - so a handler knows its device without
   reading a status.

   A getter turns its device's interrupt on, if it has one to turn on, and
   it comes once interrupts are on - at events_start, since they are off
   from reset.  A program that has turned them on itself turns them off
   with events_cli before its getters.

   events_uart_rx: EVENT_RX, the UART's bytes, and the receive interrupt
   turned on; the baud rate is the program's, __uart_divisor.  The host is
   held back while the ring is nearly full, by FRUCTUS_UART_HOLD on the
   board's CTS#, so that a host with crtscts loses nothing however fast the
   line: crt/events-uart.c has how.

   events_display_line: EVENT_LINE, the display's line interrupt, for the
   lines in fructus_events.line.  The program turns the interrupt on,
   DISPLAY_LINE_IRQ_WORD, and may keep it on only while it waits: it comes
   every eighth line.

   events_usb_keyboard: EVENT_KEY, a key pressed or released on a boot
   keyboard on either of the USB port's connectors, crt/events-usb.c
   and crt/events-usb-keyboard.c, which have the whole of how.  The port's
   interrupt only puts an EVENT_USB, and the driver is events_run's handler
   for those, so the keyboards need events_run, and the program leaves
   EVENT_USB alone.  A keyboard is found within about 150 ms of being
   plugged in, and one unplugged has its keys still down released.  The port
   is the driver's: fructus/usb.h is for a program without it.

   events_usb_mouse: EVENT_MOUSE, a mouse moved, its wheel turned or a button
   pressed or released, the same way, crt/events-usb-mouse.c.  A program may
   have both, and either kind of device on either connector, or behind a
   full-speed hub there - four of them at most behind hubs, low-speed ones
   only on rtl/usbfs.sv's port, which sends their PREs; one it has not
   asked for is left alone.  */
uint8_t events_uart_rx (void);
uint8_t events_display_line (void);
uint8_t events_usb_keyboard (void);
uint8_t events_usb_mouse (void);

/* A DRIVER, for one more device: a file of its own in crt/ - fcc builds
   each into libc.a - with a getter that turns the device's interrupt on,
   and

       static void interrupt (void) { ... }
       EVENTS_IRQ (uart_rx, interrupt);

   for the line [cpu.irq] calls uart_rx: it defines __irq_uart_rx, which
   saves what a C function may change, calls interrupt with interrupts off,
   and returns from the interrupt.  interrupt puts an event, with event_put
   or event_rx, and does what makes its device drop the line.  A program
   with a vector table of its own defines __vectors, and gets only its
   own.  */
#define EVENTS_IRQ(line, fn)                                                  \
  __asm__ (".section .text.__irq_" #line ",\"ax\"\n"                          \
           ".globl __irq_" #line "\n"                                         \
           "__irq_" #line ":\n"                                               \
           "        push    r0, r1\n"                                         \
           "        push    r5\n"                                             \
           "        push    lr\n"                                             \
           "        call    " #fn "\n"                                        \
           "        pop     lr\n"                                             \
           "        pop     r5\n"                                             \
           "        pop     r1, r0\n"                                         \
           "        rti\n"                                                    \
           "        .text\n")

/* INTERRUPTS OFF, AND BACK AS THEY WERE: events_cli returns whether they
   were on, which events_sei puts back, so that a section inside another -
   or in a handler - leaves them off:

       uint16_t was = events_cli ();
       ...
       events_sei (was);

   events_sei (1) turns them on.  The value is in r5 at both instructions,
   and wherever the compiler puts it in between.  */
static inline uint16_t
events_cli (void)
{
  register uint16_t was __asm__ ("r5");
  __asm__ volatile ("cli" : "=r" (was) : : "memory");
  return was;
}

static inline void
events_sei (uint16_t was)
{
  register uint16_t r5 __asm__ ("r5") = was;
  __asm__ volatile ("sei" : : "r" (r5) : "memory");
}

#ifdef __cplusplus
}
#endif

#endif
