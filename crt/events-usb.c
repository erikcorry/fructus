/* events-usb.c - the USB port, for the event queue: what is the same for
   every device on it.  See fructus/events.h and fructus/usb.h.  A member of
   libc.a of its own, so that only a program that calls a getter of one of
   its classes has it, and with it the handler for the port's line,
   [cpu.irq] usb.

   THE CLASSES are the kinds of device, usb-class.h, each a file and a
   member of its own too: events-usb-keyboard.c and events-usb-mouse.c.  A
   class's getter hands it to usb_class_on, so a program has the classes it calls for and no
   others, and a device of any other kind is left alone.  This file finds a
   device, resets, enumerates and polls it, and gives its class the
   reports.

   TWO HALVES.  The interrupt handler does what cannot wait, which is
   little: it reads the status, clears what it saw, and puts an EVENT_USB
   with the status word.  It does not take the answer's bytes - nothing
   overwrites them before the driver's next GO, and only the driver says GO
   - and it puts no frame event while the last is still in the ring, so a
   program that is busy for a while finds one tick waiting, not a ring full
   of them.  Everything else is the driver's, `usb' below, an events_run
   handler for EVENT_USB: it is called for every such event, with
   interrupts on, and works out from the time and the port what to do next.

   A DEVICE GOES THROUGH
       EMPTY      nothing there
       DEBOUNCE   a device seen: 100 ms of it, at the one speed, before
                  touching it
       RESET      held in reset: its wire at SE0 15 ms, or its hub port's
                  reset until the hub says it is over
       RECOVER    10 ms for the device to come to
       ENUMERATE  the control transfers, `steps' below, one at a time
       RUN        endpoint 1 polled every bInterval ms, reports into keys
       DEAD       no class for it, or three enumerations running ended
                  in a STALL of a request it must take: left alone until
                  it is unplugged
   and back to EMPTY from any of them when its wire has been SE0 for 3 ms,
   a transaction has gone unanswered three times running, or endpoint 1
   has STALLed, which a device that missed its configuration does.  Its
   class is told when it goes.

   SIX OF THEM, `devices': 0 and 1 are what is plugged into connector 0
   and 1, and 2 - 5 are behind a hub on either.  The number is the one the
   classes and the events have, and a device's address is it plus one.

   ONE ENGINE, TWO WIRES: a transaction at a time, `busy' the device it is
   for.  When it ends - its EVENT_USB, or the watchdog below - the devices
   after it are offered the engine first, in turn, so none starves another.

   HUBS, FULL-SPEED ONES, ONE TIER.  A hub plugged into a
   connector is enumerated as any device is, then its descriptor read for
   its ports, 7 at most, and each port powered; in RUN its endpoint 1
   says which ports have news, and each is asked its status and has its
   change bits cleared - steps from RUN and back, as SET_OUTPUT is.  A port
   with something on it takes a free device of 2 - 5, which its status
   then moves through EMPTY, DEBOUNCE and RESET in place of a wire, the
   reset being the hub's PORT_RESET.  One device on a connector at a time
   is at address 0, from its reset to its SET_ADDRESS.  A low-speed device
   behind a hub, as its port's status says after the reset, has its
   transactions go with FRUCTUS_USB_PRE, so that the port puts a PRE before
   each of its packets and talks to it at low speed: the hub passes on to
   its low-speed ports only what follows a PRE.  A hub behind a hub is not
   taken, and a port
   whose news came while 2 - 5 were all taken is found again only when it
   has more.  A device behind a hub that goes quiet is EMPTY, and its port
   asked again whether it is there.  The hub's going takes its devices.

   THE WATCHDOG.  A full ring loses the event that ends a transaction, and
   the driver would wait for it for ever.  So a transaction whose event has
   not come 3 ms after its GO, with the port no longer busy, is ended from
   the port's status; and so that the event, if it was only late, is not
   taken for the next transaction's, the handler copies `generation' into
   it, which the driver changes at every GO.

   THE CLOCK IS THE PORT'S FRAMES: the interrupt counts each FRAME into
   `ms', 16 bits, and every time here is in those.  A wait of n ms is n
   frames, so n - 1 to n ms of the machine's, and frames missed while
   interrupts are off only make it longer.  The cycle counter's 32 bits
   took a register pair everywhere, a multiply for bInterval, and spills
   besides: 16 bits made the driver 9% smaller.

   A FUNCTION OF A DEVICE TAKES ITS STRUCT, which knows its connector and
   number, and not the number: &devices[k] was computed afresh at every
   use, 13 times in answer alone.  And parse stays out of answer, whose
   registers it would otherwise take.  With the clock, these took the code
   from 2,601 bytes to 2,076.

   FULL SPEED, with rtl/usbfs.sv: a device whose idle line has D+ high has
   its connector's FRUCTUS_USB_FULL bit set from its reset until it goes,
   and the port does the rest - the bit rate, the SOF in place of the bare
   keep-alive.  What is the driver's is the size of a packet: endpoint 0's
   is the device descriptor's bMaxPacketSize0, 8 to 64, and an answer may
   be 67 bytes, the count of which is in the first byte's load.  On
   rtl/usb.sv a full-speed device, a hub with it, never answers, and is
   DEAD after its three tries, with an EVENT_UNSUPPORTED for the program to
   say so.  Which of the two the port is can't be read from it, so a broken
   full-speed device on rtl/usbfs.sv that never answers is one too.  */
#include <fructus/events.h>
#include <fructus/usb.h>
#include "usb-class.h"

/* ---- the interrupt ----------------------------------------------------------- */

static volatile uint8_t ticking;        /* a frame event is in the ring */
static volatile uint8_t generation;     /* changed at every GO */
static volatile uint16_t ms;            /* frames counted: the driver's clock */

#define ENDED (FRUCTUS_USB_EOP | FRUCTUS_USB_TIMEOUT)

static void __attribute__ ((used))
interrupt (void)
{
  uint16_t s = fructus_usb_status ();
  fructus_usb_clear (s & FRUCTUS_USB_EVENTS);
  if (s & FRUCTUS_USB_FRAME)
    ms++;
  if (!(s & ENDED) && ticking)
    return;
  uint8_t *p = event_put (EVENT_USB, 3);
  if (p)
    {
      p[0] = s;
      p[1] = s >> 8;
      p[2] = generation;
      if (!(s & ENDED))
        ticking = 1;
    }
}

EVENTS_IRQ (usb, interrupt);

/* ---- the devices' state ------------------------------------------------------ */

enum { EMPTY, DEBOUNCE, RESET, RECOVER, ENUMERATE, RUN, DEAD };

/* The control transfers of an enumeration, in order.  SET_IDLE and the
   report descriptor may be STALLed: some keyboards do.  The report
   descriptor is fetched even for a class that has no use for it, as some
   keyboards send no reports until it has been asked for.  SET_OUTPUT, SET_REPORT of the
   class's output report, a keyboard's lights, is the last, for a class that
   has one, and is also sent alone, from RUN and back to it, when the report
   changes; it may be STALLed too.

   A hub's, after SET_CONFIG: its descriptor, and PORT_POWER for each port.
   Then, from RUN and back, for the port in hand: its status, the clearing
   of its change bits one at a time, and its reset.  */
enum { GET_DEVICE, SET_ADDRESS, GET_CONFIG, SET_CONFIG, SET_IDLE, GET_REPORT,
       SET_PROTOCOL, SET_OUTPUT, GET_HUB, POWER, PORT_STATUS, PORT_CLEAR,
       PORT_RESET, STEPS };

/* A control transfer's stages.  */
enum { SETUP, DATA, STATUS };

/* A hub port's status, wPortStatus's low and high bytes.  */
#define PORT_CONNECTED 0x01
#define PORT_ENABLED   0x02
#define PORT_RESETTING 0x10
#define PORT_LOW_SPEED 0x02             /* of the high byte */

struct device
{
  uint8_t port;                 /* its connector, 0 or 1 */
  uint8_t slot;                 /* its number, `devices' index */
  uint8_t hport;                /* its port on its connector's hub, or 0 */
  uint8_t state, step, stage;
  uint8_t toggle;               /* DATA1 next: the control pipe's, or endpoint's */
  uint8_t address;
  uint8_t fails;                /* transactions unanswered in a row */
  uint8_t in;                   /* the transfer has a data stage in */
  uint8_t full;                 /* the device is full speed */
  uint8_t low;                  /* behind a hub at low speed: its packets after a PRE */
  uint8_t max0;                 /* endpoint 0's bMaxPacketSize0 */
  uint16_t length, got;         /* its wLength, and the bytes so far */
  uint16_t due;                 /* when it next wants something, in ms */
  uint16_t live;                /* when its wire was last seen not SE0 */

  /* From the configuration descriptor, as it streams past.  */
  uint8_t config, iface, ep, interval;
  uint8_t pos, len, type;       /* where in which descriptor */
  uint8_t field[3];             /* bytes of it kept until it can be judged;
                                   a hub's, its power-on wait, then a port's
                                   status and change bits */
  const struct usb_class *class;  /* the interface's, or 0 for none we have */

  uint8_t protocol;             /* 1 for its own reports, 0 for the boot ones */
  uint8_t output;               /* the output report last sent */
  uint8_t run_toggle;           /* endpoint 1's, while a step from RUN is out */

  uint8_t hub;                  /* a hub's ports, or 0 for no hub */
  uint8_t at;                   /* a hub's port in hand */
  uint8_t news;                 /* a hub's ports to ask, a bit each */
};

#define DEVICES USB_DEVICES
static struct device devices[DEVICES];
static const struct usb_class *classes[USB_PROTOCOLS];  /* by protocol */
static int8_t busy = -1;        /* the device a transaction is out for */
static uint16_t went;           /* and when */
static uint8_t last;            /* the device served last */
static uint8_t tries[DEVICES];  /* enumerations begun since one ran or it was found */
static uint8_t heard;           /* connectors whose device has answered, a bit each */
static uint16_t controls;       /* the control word, commands and port aside */

/* ---- the configuration descriptor, a byte at a time ------------------------- */

/* The first interface that is one of our classes' - class 3, subclass 1,
   the class's protocol - or a hub's, class 9, and its first interrupt IN
   endpoint.  Not inlined: in answer's loop its state was spilled and
   reloaded a byte at a time.  */
static void __attribute__ ((noinline))
parse (struct device *d, uint8_t b)
{
  uint8_t p = d->pos;
  if (p == 0)
    d->len = b < 2 ? 2 : b;
  else if (p == 1)
    d->type = b;
  else if (d->type == 2 && p == 5)
    d->config = b;
  else if (d->type == 4)
    {
      if (p == 2 || p == 5 || p == 6)
        d->field[p == 2 ? 0 : p - 4] = b;
      else if (p == 7)
        {
          /* Once an endpoint is taken its interface stands.  */
          if (!d->ep)
            {
              d->class = d->field[1] == 3 && d->field[2] == 1 && b < USB_PROTOCOLS
                         ? classes[b] : 0;
              d->hub = d->field[1] == 9 && !d->hport;
              d->iface = d->field[0];
            }
        }
    }
  else if (d->type == 5 && (d->class || d->hub) && !d->ep)
    {
      if (p == 2 || p == 3)
        d->field[p - 2] = b;
      else if (p == 6 && (d->field[0] & 0x80) && (d->field[1] & 3) == 3)
        {
          d->ep = d->field[0] & 15;
          d->interval = b ? b : 10;
        }
    }
  if (++d->pos >= d->len)
    d->pos = 0;
}

/* ---- transactions ------------------------------------------------------------ */

/* A new transaction for connector k, its packets to follow.  */
static void
begin (int k)
{
  while (fructus_usb_busy ())
    ;
  __usb_ctrl = controls | (k ? FRUCTUS_USB_PORT1 : 0) | FRUCTUS_USB_CLEAR;
}

static void
go (struct device *d, int ack, uint16_t now)
{
  generation = generation + 1;
  busy = d->slot;
  went = now;
  __usb_ctrl = controls | (d->port ? FRUCTUS_USB_PORT1 : 0) | FRUCTUS_USB_GO
               | (ack ? FRUCTUS_USB_ACK_ANSWER : 0) | (d->low ? FRUCTUS_USB_PRE : 0);
}

/* The lowest of the bits, not all 0: a hub's port with news, or a change
   bit still to clear.  */
static uint8_t
lowest (uint8_t bits)
{
  uint8_t i = 0;
  while (!(bits & 1))
    bits >>= 1, i++;
  return i;
}

static void
setup_packet (struct device *d, uint8_t s[8])
{
  static const uint8_t requests[STEPS][8] = {
    [GET_DEVICE] = { 0x80, 6, 0, 1, 0, 0, 8, 0 },
    [SET_ADDRESS] = { 0x00, 5, 0, 0, 0, 0, 0, 0 },
    [GET_CONFIG] = { 0x80, 6, 0, 2, 0, 0, 255, 0 },
    [SET_CONFIG] = { 0x00, 9, 0, 0, 0, 0, 0, 0 },
    [SET_IDLE] = { 0x21, 0x0a, 0, 0, 0, 0, 0, 0 },
    [GET_REPORT] = { 0x81, 6, 0, 0x22, 0, 0, 255, 0 },
    [SET_PROTOCOL] = { 0x21, 0x0b, 0, 0, 0, 0, 0, 0 },
    [SET_OUTPUT] = { 0x21, 0x09, 0, 2, 0, 0, 1, 0 },
    [GET_HUB] = { 0xa0, 6, 0, 0x29, 0, 0, 8, 0 },
    [POWER] = { 0x23, 3, 8, 0, 0, 0, 0, 0 },
    [PORT_STATUS] = { 0xa3, 0, 0, 0, 0, 0, 4, 0 },
    [PORT_CLEAR] = { 0x23, 1, 16, 0, 0, 0, 0, 0 },
    [PORT_RESET] = { 0x23, 3, 4, 0, 0, 0, 0, 0 },
  };
  for (int i = 0; i < 8; i++)
    s[i] = requests[d->step][i];
  if (d->step == SET_ADDRESS)
    s[2] = d->slot + 1;
  else if (d->step == SET_CONFIG)
    s[2] = d->config;
  else if (d->step >= POWER)
    {
      s[4] = d->at;
      if (d->step == PORT_CLEAR)
        s[2] += lowest (d->field[2]);
    }
  else if (d->step >= SET_IDLE)
    s[4] = d->iface;
  if (d->step == SET_PROTOCOL)
    s[2] = d->protocol;
}

/* The device's next transaction, its state wanting one.  */
static void
start (struct device *d, uint16_t now)
{
  begin (d->port);
  if (d->state == RUN)
    {
      fructus_usb_put_token (FRUCTUS_USB_IN, d->address, d->ep);
      go (d, 1, now);
      return;
    }
  if (d->stage == SETUP)
    {
      uint8_t s[8];
      setup_packet (d, s);
      if (d->step == SET_OUTPUT)
        d->output = *d->class->output;
      d->in = s[0] & 0x80;
      d->length = s[6] | s[7] << 8;
      d->got = 0;
      d->pos = 0;
      fructus_usb_put_token (FRUCTUS_USB_SETUP, d->address, 0);
      fructus_usb_put_data (FRUCTUS_USB_DATA0, s, 8);
      go (d, 0, now);
    }
  else if (d->stage == DATA && !d->in)
    {
      /* SET_OUTPUT's one byte.  */
      fructus_usb_put_token (FRUCTUS_USB_OUT, d->address, 0);
      fructus_usb_put_data (FRUCTUS_USB_DATA1, &d->output, 1);
      go (d, 0, now);
    }
  else if (d->stage == DATA || !d->in)
    {
      /* A data stage's IN, or the status stage of a transfer without one,
         which is an IN of nothing.  */
      fructus_usb_put_token (FRUCTUS_USB_IN, d->address, 0);
      go (d, 1, now);
    }
  else
    {
      fructus_usb_put_token (FRUCTUS_USB_OUT, d->address, 0);
      fructus_usb_put_data (FRUCTUS_USB_DATA1, 0, 0);
      go (d, 0, now);
    }
}

static int
wants (struct device *d, uint16_t now)
{
  return (d->state == ENUMERATE || d->state == RUN) && reached (now, d->due);
}

/* ---- the states -------------------------------------------------------------- */

/* Device d is gone, or is to be started again: EMPTY, its class told.  A
   hub's devices go with it, and their numbers are free.  */
static void
forget (struct device *d, uint16_t now)
{
  if (d->class)
    d->class->gone (d->slot, now);
  int k = d->port, s = d->slot, h = d->hport;
  if (d->hub)
    for (struct device *c = devices + 2; c < devices + DEVICES; c++)
      if (c->hport && c->port == k)
        {
          forget (c, now);
          c->hport = 0;
        }
  *d = (struct device) { .port = k, .slot = s, .hport = h, .state = EMPTY, .max0 = 8,
                         .live = now, .due = now };
  if (h)
    return;
  uint16_t was = controls;
  controls &= ~(k ? FRUCTUS_USB_RESET1 | FRUCTUS_USB_FULL1
                  : FRUCTUS_USB_RESET0 | FRUCTUS_USB_FULL0);
  if (controls != was)
    __usb_ctrl = controls;
}

static void
enumerate (struct device *d, uint8_t step, uint16_t due)
{
  d->state = ENUMERATE;
  d->step = step;
  d->stage = SETUP;
  d->toggle = 1;
  d->due = due;
}

/* Enumerated, or a step from RUN done: endpoint 1 is polled, its toggle as
   it was - 0 after SET_CONFIG, which the struct starts with.  */
static void
finish (struct device *d)
{
  d->state = RUN;
  d->toggle = d->run_toggle;
  tries[d->slot] = 0;
}

/* A step from RUN, which comes back to it.  */
static void
aside (struct device *d, uint8_t step, uint16_t now)
{
  d->run_toggle = d->toggle;
  enumerate (d, step, now);
}

/* Reset over, and 10 ms after: enumerated, unless it has been tried three
   times already.  */
static void
recover (struct device *d, uint16_t now)
{
  if (d->state != RECOVER || !reached (now, d->due))
    return;
  if (++tries[d->slot] > 3)
    {
      d->state = DEAD;
      if (d->full && !d->hport && !(heard >> d->port & 1))
        event_append (EVENT_UNSUPPORTED, &d->port, sizeof (struct event_unsupported));
    }
  else
    enumerate (d, GET_DEVICE, now);
}

/* Whether a device behind connector k's hub is at address 0, or is about
   to be.  */
static int
zero (int k)
{
  for (struct device *c = devices + 2; c < devices + DEVICES; c++)
    if (c->hport && c->port == k
        && (c->state == RESET || c->state == RECOVER || (c->state == ENUMERATE && !c->address)))
      return 1;
  return 0;
}

/* A hub's share of every tick, in RUN: the next port to ask about, or to
   reset - one with news, or with a device behind it that waits.  A port
   with a device EMPTY or in its reset is asked every 10 ms.  */
static void
hub_tick (struct device *h, uint16_t now)
{
  if (h->state != RUN || busy == h->slot)
    return;
  if (h->news)
    {
      h->at = lowest (h->news);
      h->news &= h->news - 1;
      aside (h, PORT_STATUS, now);
      return;
    }
  for (struct device *c = devices + 2; c < devices + DEVICES; c++)
    if (c->hport && c->port == h->port && reached (now, c->due))
      {
        uint8_t step = PORT_STATUS;
        if (c->state == DEBOUNCE)
          {
            if (zero (h->port))
              continue;
            c->state = RESET;
            c->due = now + 20;
            step = PORT_RESET;
          }
        else if (c->state != EMPTY && c->state != RESET)
          continue;
        else
          c->due = now + 10;
        h->at = c->hport;
        aside (h, step, now);
        return;
      }
}

/* A hub port's status has come, in field: what it says of the device
   behind it.  Then its change bits are cleared, if it has any.  */
static void
port_status (struct device *h, uint16_t now)
{
  uint8_t s = h->field[0];
  struct device *c = 0, *free = 0;
  for (struct device *e = devices + 2; e < devices + DEVICES; e++)
    if (!e->hport)
      free = free ? free : e;
    else if (e->port == h->port && e->hport == h->at)
      c = e;
  if (!c && (s & PORT_CONNECTED) && free)
    {
      c = free;
      c->port = h->port;
      c->hport = h->at;
      tries[c->slot] = 0;
      forget (c, now);
    }
  if (c)
    {
      if (!(s & PORT_CONNECTED))
        {
          forget (c, now);
          c->hport = 0;
        }
      else
        {
          /* Gone and back since it was last asked: started again.  */
          if ((h->field[2] & PORT_CONNECTED) && c->state > DEBOUNCE)
            forget (c, now);
          if (c->state == EMPTY)
            {
              c->state = DEBOUNCE;
              c->due = now + 100;
            }
          else if (c->state == RESET && !(s & PORT_RESETTING) && (s & PORT_ENABLED))
            {
              c->state = RECOVER;
              c->low = h->field[1] & PORT_LOW_SPEED;
              c->due = now + 10;
            }
        }
    }
  h->field[2] &= 0x1f;
  if (h->field[2])
    enumerate (h, PORT_CLEAR, now);
  else
    finish (h);
}

/* The class's share of every tick, and its output report, if that has
   changed: SET_OUTPUT, from RUN and back.  A hub's, its ports.  */
static void
tick (struct device *d, uint16_t now)
{
  if (d->hub)
    {
      hub_tick (d, now);
      return;
    }
  const struct usb_class *c = d->class;
  if (!c)
    return;
  if (c->tick)
    c->tick (d->slot, now);
  if (!c->output || d->state != RUN || d->output == *c->output || busy == d->slot)
    return;
  aside (d, SET_OUTPUT, now);
}

/* The step is done with: the next, or RUN.  A class without an output
   report has no SET_OUTPUT.  A hub has its own steps after SET_CONFIG, and
   with its ports powered waits its descriptor's bPwrOn2PwrGood, in 2 ms.  */
static void
next_step (struct device *d, uint16_t due)
{
  uint8_t s = d->step;
  if (d->hub && s >= SET_CONFIG)
    {
      if (s == SET_CONFIG)
        enumerate (d, GET_HUB, due);
      else if (s == GET_HUB || (s == POWER && d->at < d->hub))
        {
          d->at = s == GET_HUB ? 1 : d->at + 1;
          enumerate (d, POWER, due);
        }
      else if (s == PORT_STATUS)
        port_status (d, due);
      else if (s == PORT_CLEAR && (d->field[2] &= d->field[2] - 1))
        enumerate (d, PORT_CLEAR, due);
      else
        {
          finish (d);
          if (s == POWER)
            d->due = due + 2 * d->field[0];
        }
      return;
    }
  if (s == SET_OUTPUT || (s == SET_PROTOCOL && !d->class->output))
    finish (d);
  else
    enumerate (d, s + 1, due);
}

/* A stage of a control transfer is over, well: the next, or the next
   step.  */
static void
advance (struct device *d, uint16_t now)
{
  d->due = now;
  if (d->stage == SETUP)
    {
      d->stage = d->length ? DATA : STATUS;
      d->toggle = 1;
      return;
    }
  if (d->stage == DATA)
    {
      d->stage = STATUS;
      return;
    }
  /* The status stage: the request has taken effect.  */
  if (d->step == SET_ADDRESS)
    {
      d->address = d->slot + 1;
      d->due = now + 2;
    }
  if (d->step == GET_CONFIG && !d->ep)
    {
      d->state = DEAD;
      return;
    }
  next_step (d, d->due);
}

/* A byte of a data stage in, the got-th.  */
static void
take (struct device *d, uint8_t b)
{
  uint16_t i = d->got;
  switch (d->step)
    {
    case GET_DEVICE:
      if (i == 7 && b >= 8)
        d->max0 = b;
      break;
    case GET_CONFIG:
      parse (d, b);
      break;
    case GET_REPORT:
      if (d->class->describe)
        d->protocol = d->class->describe (d->slot, b);
      break;
    case GET_HUB:
      if (i == 2)
        d->hub = b > 7 ? 7 : b ? b : 1;
      else if (i == 5)
        d->field[0] = b;
      break;
    case PORT_STATUS:
      if (i < 3)
        d->field[i] = b;
      break;
    }
}

/* Device d's transaction has ended, with status s: an answer, from its
   PID on, or none.  */
static void
answer (struct device *d, uint16_t s, uint16_t now)
{
  uint8_t a[FRUCTUS_USB_PACKET];
  unsigned n = 0;
  busy = -1;
  last = d->slot;
  while (fructus_usb_busy ())
    ;
  if (s & FRUCTUS_USB_EOP)
    {
      /* The status's count stops at 15; then the first byte's load has
         the whole count.  */
      n = (s >> FRUCTUS_USB_COUNT_SHIFT) & 15;
      if (n)
        {
          uint16_t w = fructus_usb_getw ();
          a[0] = w;
          if (n == 15 && (w >> 8))
            n = (w >> 8) < FRUCTUS_USB_PACKET ? w >> 8 : FRUCTUS_USB_PACKET;
          for (unsigned i = 1; i < n; i++)
            a[i] = fructus_usb_getc ();
        }
    }
  if (d->state != ENUMERATE && d->state != RUN)
    return;
  if (n == 0)
    {
      if (++d->fails >= 3)
        forget (d, now);
      else
        d->due = now + 1;
      return;
    }
  d->fails = 0;
  if (!d->hport)
    heard |= 1 << d->port;
  uint8_t pid = a[0];
  int data = pid == FRUCTUS_USB_DATA0 || pid == FRUCTUS_USB_DATA1;
  if (data && !(s & FRUCTUS_USB_CRC_OK))
    {
      d->due = now;                     /* not ACKed: it sends it again */
      return;
    }
  /* A repeated toggle is data the device sent again, our ACK lost: it has
     been ACKed now, and is dropped.  */
  if (data && (pid == FRUCTUS_USB_DATA1) != d->toggle)
    {
      d->due = now;
      return;
    }
  if (d->state == RUN)
    {
      d->due = now + d->interval;
      /* A STALL: not configured after all - the ACK of SET_CONFIGURATION's
         status stage may have been lost - so start again.  */
      if (pid == FRUCTUS_USB_STALL)
        {
          forget (d, now);
          return;
        }
      if (!data)
        return;                         /* NAK: nothing new */
      d->toggle ^= 1;
      if (d->hub)
        d->news |= n > 3 ? a[1] & 0xfe : 0;
      else
        d->class->report (d->slot, a + 1, n - 3, now);
      return;
    }
  if (pid == FRUCTUS_USB_NAK)
    {
      d->due = now + 1;
      return;
    }
  if (pid == FRUCTUS_USB_STALL)
    {
      /* Some devices refuse these, the protocol only when it is the one
         they are in from a reset; and a hub's port that is refused is
         asked again when there is news of it.  A STALL of anything else
         may be the device out of step with us - an ACK lost - so start
         again.  */
      if (d->step >= PORT_STATUS)
        finish (d);
      else if (d->step == SET_IDLE || d->step == GET_REPORT || d->step == SET_OUTPUT
               || (d->step == SET_PROTOCOL && d->protocol))
        next_step (d, now);
      else
        forget (d, now);
      return;
    }
  if (d->stage == DATA && !d->in)
    {
      if (pid == FRUCTUS_USB_ACK)
        advance (d, now);
      return;
    }
  if (d->stage == DATA)
    {
      if (!data)
        return;
      d->toggle ^= 1;
      for (unsigned i = 1; i + 2 < n && d->got < d->length; i++, d->got++)
        take (d, a[i]);
      /* A packet short of endpoint 0's size ends the stage.  */
      if (n - 3 < d->max0 || d->got >= d->length)
        advance (d, now);
      else
        d->due = now;
      return;
    }
  /* SETUP and the OUT of a status stage want an ACK, the IN of one an
     empty DATA1.  */
  if (pid == FRUCTUS_USB_ACK || (data && n == 3))
    advance (d, now);
}

/* What connector k's wire says of device k, and the waits that have run
   out.  The wire is not looked at while a transaction is out on it, nor
   while it is being reset.  */
static void
watch (struct device *d, uint16_t now)
{
  int k = d->port;
  if (d->state == RESET)
    {
      if (reached (now, d->due))
        {
          controls &= ~(k ? FRUCTUS_USB_RESET1 : FRUCTUS_USB_RESET0);
          __usb_ctrl = controls;
          d->state = RECOVER;
          d->due = d->live = now + 10;
        }
      return;
    }
  if (busy >= 0 && devices[busy].port == k)
    return;
  int line = fructus_usb_attached (k);
  if (line != FRUCTUS_USB_NOTHING)
    d->live = now;
  switch (d->state)
    {
    case EMPTY:
      if (line == FRUCTUS_USB_NOTHING)
        {
          tries[k] = 0;
          heard &= ~(1 << k);
        }
      else
        {
          d->state = DEBOUNCE;
          d->full = line == FRUCTUS_USB_FULL_SPEED;
          d->due = now + 100;
        }
      return;
    case DEBOUNCE:
      if (line != (d->full ? FRUCTUS_USB_FULL_SPEED : FRUCTUS_USB_LOW_SPEED))
        d->state = EMPTY;
      else if (reached (now, d->due))
        {
          controls |= k ? FRUCTUS_USB_RESET1 : FRUCTUS_USB_RESET0;
          if (d->full)
            controls |= k ? FRUCTUS_USB_FULL1 : FRUCTUS_USB_FULL0;
          __usb_ctrl = controls;
          d->state = RESET;
          d->due = now + 15;
        }
      return;
    case RECOVER:
      recover (d, now);
      return;
    default:
      if (reached (now, d->live + 3))
        forget (d, now);
    }
}

/* ---- the driver -------------------------------------------------------------- */

static void
usb (struct event *e, void *context)
{
  (void) context;
  uint16_t s = e->data[0] | e->data[1] << 8;
  uint16_t now = ms;
  if (s & ENDED)
    {
      if (busy >= 0 && e->data[2] == generation)
        answer (&devices[busy], s, now);
    }
  else
    ticking = 0;
  if (busy >= 0 && !fructus_usb_busy () && reached (now, went + 3))
    {
      uint16_t t = fructus_usb_status ();
      answer (&devices[busy], (t >> FRUCTUS_USB_COUNT_SHIFT) & 15 ? t | FRUCTUS_USB_EOP : t, now);
    }
  watch (&devices[0], now);
  watch (&devices[1], now);
  for (struct device *d = devices + 2; d < devices + DEVICES; d++)
    recover (d, now);
  for (struct device *d = devices; d < devices + DEVICES; d++)
    tick (d, now);
  if (busy < 0)
    {
      uint8_t i = last;
      for (int j = 0; j < DEVICES; j++)
        {
          if (++i == DEVICES)
            i = 0;
          if (wants (&devices[i], now))
            {
              start (&devices[i], now);
              break;
            }
        }
    }
}

void
usb_class_on (const struct usb_class *c)
{
  uint16_t now = ms;
  classes[c->protocol] = c;
  for (int i = 0; i < DEVICES; i++)
    devices[i].slot = i;
  devices[1].port = 1;
  forget (&devices[0], now);
  forget (&devices[1], now);
  events_on (EVENT_USB, usb, 0);
  controls = FRUCTUS_USB_IRQ_EOP | FRUCTUS_USB_IRQ_TIMEOUT | FRUCTUS_USB_IRQ_FRAME
             | FRUCTUS_USB_KEEPALIVE;
  __usb_ctrl = controls;
}
