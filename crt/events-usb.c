/* events-usb.c - the USB port's keyboards, for the event queue: see
   fructus/events.h and fructus/usb.h.  A member of libc.a of its own, so
   that only a program that calls events_usb_keyboard has it, and with it
   the handler for the port's line, [cpu.irq] usb.

   TWO HALVES.  The interrupt handler does what cannot wait, which is
   little: it reads the status, clears what it saw, and puts an EVENT_USB
   with the status word.  It does not take the answer's bytes - nothing
   overwrites them before the driver's next GO, and only the driver says GO
   - and it puts no frame event while the last is still in the ring, so a
   program that is busy for a while finds one tick waiting, not a ring full
   of them.  Everything else is the driver's, `usb' below, an events_run
   handler for EVENT_USB: it is called for every such event, with
   interrupts on, and works out from the time and the port what to do next.

   EACH CONNECTOR'S KEYBOARD GOES THROUGH
       EMPTY      nothing, or nothing low speed, on the wire
       DEBOUNCE   a low-speed device seen: 100 ms of it before touching it
       RESET      the wire held at SE0, 15 ms: a bus reset
       RECOVER    10 ms for the device to come to
       ENUMERATE  the control transfers, `steps' below, one at a time
       RUN        endpoint 1 polled every bInterval ms, reports into keys
       DEAD       no boot keyboard, or three enumerations running ended
                  in a STALL of a request it must take: left alone until
                  it is unplugged
   and back to EMPTY from any of them when its wire has been SE0 for 3 ms,
   a transaction has gone unanswered three times running, or endpoint 1
   has STALLed, which a keyboard that missed its configuration does.  A
   keyboard that goes is sent releases for its keys still down.

   THE KEYS' CHARACTERS are here, below: three layouts, DK's dead keys and
   the letters they make, Caps Lock and its light, and the repeat, so a program has a key's
   character as a code point and needs no tables of its own.

   ONE ENGINE, TWO WIRES: a transaction at a time, `busy' the connector
   it is for.  When it ends - its EVENT_USB, or the watchdog below - the
   other connector is offered the engine first, so neither starves the
   other.  Each wire is its own bus, so both keyboards are address 1.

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

   A FUNCTION OF A KEYBOARD TAKES ITS STRUCT, which knows its port, and
   not the port's number: &keyboards[k] was computed afresh at every use,
   13 times in answer alone.  And parse stays out of answer, whose
   registers it would otherwise take.  With the clock, these took the
   code from 2,601 bytes to 2,076.  */
#include <fructus/events.h>
#include <fructus/usb.h>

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

/* ---- the keyboards' state ---------------------------------------------------- */

enum { EMPTY, DEBOUNCE, RESET, RECOVER, ENUMERATE, RUN, DEAD };

/* The control transfers of an enumeration, in order.  SET_IDLE and the
   report descriptor may be STALLed: some keyboards do.  The report
   descriptor is fetched and thrown away, as some keyboards send no
   reports until it has been asked for.  SET_LEDS, SET_REPORT of the
   output report, is the last, and is also sent alone, from RUN and back to
   it, when the lights change; it may be STALLed too.  */
enum { GET_DEVICE, SET_ADDRESS, GET_CONFIG, SET_CONFIG, SET_IDLE, GET_REPORT,
       SET_PROTOCOL, SET_LEDS, STEPS };

/* A control transfer's stages.  */
enum { SETUP, DATA, STATUS };

struct keyboard
{
  uint8_t port;                 /* its connector, 0 or 1 */
  uint8_t state, step, stage;
  uint8_t toggle;               /* DATA1 next: the control pipe's, or endpoint's */
  uint8_t address;
  uint8_t fails;                /* transactions unanswered in a row */
  uint8_t in;                   /* the transfer has a data stage in */
  uint16_t length, got;         /* its wLength, and the bytes so far */
  uint16_t due;                 /* when it next wants something, in ms */
  uint16_t live;                /* when its wire was last seen not SE0 */

  /* From the configuration descriptor, as it streams past.  */
  uint8_t config, iface, ep, interval;
  uint8_t pos, len, type;       /* where in which descriptor */
  uint8_t field[3];             /* bytes of it kept until it can be judged */
  uint8_t boot;                 /* in a boot keyboard's interface */

  uint8_t report[8];            /* the last report, for what changed */
  uint8_t dead;                 /* a dead key's accent, 1 + its index, or 0 */
  uint8_t leds;                 /* the lights last sent */
  uint8_t run_toggle;           /* endpoint 1's, while SET_LEDS is out */
  uint16_t nav;                 /* keypad keys pressed as navigation keys */
  uint8_t repeat;               /* the key that repeats, or 0 */
  uint16_t repeat_ch, repeat_at;  /* its character, and when next */
};

static struct keyboard keyboards[2] = { [1].port = 1 };
static int8_t busy = -1;        /* the connector a transaction is out for */
static uint16_t went;           /* and when */
static uint8_t last;            /* the connector served last */
static uint8_t tries[2];        /* enumerations begun since one ran or a wire was empty */
static uint16_t controls;       /* the control word, commands and port aside */

static int
reached (uint16_t now, uint16_t t)
{
  return (int16_t) (now - t) >= 0;
}

/* ---- key events ---------------------------------------------------------------- */

/* THE LAYOUTS.  US is the two strings, for usages 0x04 - 0x38, and UK and
   DK are what they change: a key's character plain, shifted, or with AltGr,
   which US has none of.  0x64, the key beside the left shift that ISO
   keyboards have, is US's backslash.  DEAD_KEY + n is the nth of
   `accents', a dead key's.  The layout is one for both connectors.

   A KEY HELD REPEATS from the keyboard's struct: the key, its character
   and when next, which `usb' looks at on every frame.  The keyboard's own
   repeat, SET_IDLE's, is a report again, which changes nothing.  */
enum { US, UK, DK, LAYOUTS };
static uint8_t layout;

/* CAPS LOCK is one for both connectors, as the layout is, and their
   lights show it: HID's output report, bit 1.  It shifts a key whose
   plain character is a small letter, ASCII's or Latin-1's - DK's æ ø å
   too - and shift with it unshifts.  */
#define NUM_LIGHT 0x01
#define CAPS_LIGHT 0x02
static uint8_t lights = NUM_LIGHT;

/* NUM LOCK, the same, starts on.  On, the keypad's keys type their
   characters; off, its digits and point are the keys printed under them,
   as a PC's keyboard controller makes them: each comes as that key's own
   usage, Home for 7 and so on, so that a program needs nothing for it, and
   5 types nothing.  The operators and Enter are the same either way.  A
   key's release is the usage its press was, whatever Num Lock has done
   since: the keyboard's `nav', a bit a key.  */
static const char keypad_chars[] = "/*-+\n1234567890.";
static const uint8_t nav_keys[11] = { 0x4d, 0x51, 0x4e, 0x50, 0, 0x4f,
                                      0x4a, 0x52, 0x4b, 0x49, 0x4c };

static uint8_t
keypad (struct keyboard *d, uint8_t usage, uint8_t down)
{
  unsigned i = usage - 0x59;
  if (i >= 11 || !nav_keys[i])
    return usage;
  uint16_t bit = 1u << i;
  if (down)
    {
      if (lights & NUM_LIGHT)
        return usage;
      d->nav |= bit;
    }
  else if (d->nav & bit)
    d->nav &= ~bit;
  else
    return usage;
  return nav_keys[i];
}

static const char plain[] =
  "abcdefghijklmnopqrstuvwxyz1234567890\n\x1b\b\t -=[]\\#;'`,./";
static const char shifted[] =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()\n\x1b\b\t _+{}|~:\"~<>?";

enum { PLAIN, SHIFT, ALTGR };
#define DEAD_KEY 0xfff0
static const uint16_t accents[5] = { '`', 0xb4, '^', '~', 0xa8 };

struct change
{
  uint8_t usage, layer;
  uint16_t ch;
};

static const struct change uk[] = {
  { 0x1f, SHIFT, '"' }, { 0x20, SHIFT, 0xa3 }, { 0x21, ALTGR, 0x20ac },
  { 0x34, SHIFT, '@' }, { 0x35, SHIFT, 0xac }, { 0x35, ALTGR, 0xa6 },
  { 0x04, ALTGR, 0xe1 }, { 0x08, ALTGR, 0xe9 }, { 0x0c, ALTGR, 0xed },
  { 0x12, ALTGR, 0xf3 }, { 0x18, ALTGR, 0xfa }, { 0 }
};

static const struct change dk[] = {
  { 0x1f, SHIFT, '"' }, { 0x1f, ALTGR, '@' }, { 0x20, ALTGR, 0xa3 },
  { 0x21, SHIFT, 0xa4 }, { 0x21, ALTGR, '$' }, { 0x22, ALTGR, 0x20ac },
  { 0x23, SHIFT, '&' }, { 0x24, SHIFT, '/' }, { 0x24, ALTGR, '{' },
  { 0x25, SHIFT, '(' }, { 0x25, ALTGR, '[' }, { 0x26, SHIFT, ')' },
  { 0x26, ALTGR, ']' }, { 0x27, SHIFT, '=' }, { 0x27, ALTGR, '}' },
  { 0x2d, PLAIN, '+' }, { 0x2d, SHIFT, '?' },
  { 0x2e, PLAIN, DEAD_KEY + 1 }, { 0x2e, SHIFT, DEAD_KEY + 0 }, { 0x2e, ALTGR, '|' },
  { 0x2f, PLAIN, 0xe5 }, { 0x2f, SHIFT, 0xc5 },
  { 0x30, PLAIN, DEAD_KEY + 4 }, { 0x30, SHIFT, DEAD_KEY + 2 }, { 0x30, ALTGR, DEAD_KEY + 3 },
  { 0x31, PLAIN, '\'' }, { 0x31, SHIFT, '*' }, { 0x32, PLAIN, '\'' },
  { 0x32, SHIFT, '*' }, { 0x33, PLAIN, 0xe6 }, { 0x33, SHIFT, 0xc6 },
  { 0x34, PLAIN, 0xf8 }, { 0x34, SHIFT, 0xd8 }, { 0x35, PLAIN, 0xbd },
  { 0x35, SHIFT, 0xa7 }, { 0x36, SHIFT, ';' }, { 0x37, SHIFT, ':' },
  { 0x38, PLAIN, '-' }, { 0x38, SHIFT, '_' },
  { 0x64, PLAIN, '<' }, { 0x64, SHIFT, '>' }, { 0x64, ALTGR, '\\' },
  { 0x08, ALTGR, 0x20ac }, { 0x10, ALTGR, 0xb5 }, { 0 }
};

static const struct change *const changes[LAYOUTS] = { 0, uk, dk };

static uint16_t
lookup (uint8_t usage, uint8_t layer)
{
  if (changes[layout])
    for (const struct change *c = changes[layout]; c->usage; c++)
      if (c->usage == usage && c->layer == layer)
        return c->ch;
  if (layer == ALTGR)
    return 0;
  if (usage == 0x64)
    usage = 0x31;
  if (usage >= 0x04 && usage <= 0x38)
    return (layer == SHIFT ? shifted : plain)[usage - 4];
  return 0;
}

/* A key's character, and the modifiers less the right alt if it was AltGr
   and typed one.  */
static uint16_t
character (uint8_t usage, uint8_t *modifiers)
{
  if ((*modifiers & 0x40) && layout != US)
    {
      uint16_t c = lookup (usage, ALTGR);
      if (c)
        {
          *modifiers &= ~0x40;
          return c;
        }
    }
  uint8_t shift = (*modifiers & 0x22) != 0;
  if (lights & CAPS_LIGHT)
    {
      uint16_t c = lookup (usage, PLAIN);
      if ((c >= 'a' && c <= 'z') || (c >= 0xe0 && c <= 0xfe && c != 0xf7))
        shift ^= 1;
    }
  if (usage >= 0x54 && usage <= 0x63)
    return usage >= 0x59 && !(lights & NUM_LIGHT) ? 0 : keypad_chars[usage - 0x54];
  return lookup (usage, shift ? SHIFT : PLAIN);
}

/* THE ACCENTED LETTERS, every one Unicode has that is an ASCII letter and
   one of the five accents, generated from its decompositions: for accent
   n, bases[composing[n]] up to composing[n + 1] are the letters, and
   composed[] the same places their accented forms.  */
static const uint8_t composing[6] = { 0, 16, 50, 76, 92, 111 };
static const char bases[] =
  "AEIOUaeiouNnWwYy"
  "AEIOUYaeiouyCcLlNnRrSsZzGgKkMmPpWw"
  "AEIOUaeiouCcGgHhJjSsWwYyZz"
  "ANOanoIiUuVvEeYy"
  "AEIOUaeiouyYHhWwXxt"
  ;
static const uint16_t composed[] = {
  0x00c0, 0x00c8, 0x00cc, 0x00d2, 0x00d9, 0x00e0, 0x00e8, 0x00ec,
  0x00f2, 0x00f9, 0x01f8, 0x01f9, 0x1e80, 0x1e81, 0x1ef2, 0x1ef3,
  0x00c1, 0x00c9, 0x00cd, 0x00d3, 0x00da, 0x00dd, 0x00e1, 0x00e9,
  0x00ed, 0x00f3, 0x00fa, 0x00fd, 0x0106, 0x0107, 0x0139, 0x013a,
  0x0143, 0x0144, 0x0154, 0x0155, 0x015a, 0x015b, 0x0179, 0x017a,
  0x01f4, 0x01f5, 0x1e30, 0x1e31, 0x1e3e, 0x1e3f, 0x1e54, 0x1e55,
  0x1e82, 0x1e83,
  0x00c2, 0x00ca, 0x00ce, 0x00d4, 0x00db, 0x00e2, 0x00ea, 0x00ee,
  0x00f4, 0x00fb, 0x0108, 0x0109, 0x011c, 0x011d, 0x0124, 0x0125,
  0x0134, 0x0135, 0x015c, 0x015d, 0x0174, 0x0175, 0x0176, 0x0177,
  0x1e90, 0x1e91,
  0x00c3, 0x00d1, 0x00d5, 0x00e3, 0x00f1, 0x00f5, 0x0128, 0x0129,
  0x0168, 0x0169, 0x1e7c, 0x1e7d, 0x1ebc, 0x1ebd, 0x1ef8, 0x1ef9,
  0x00c4, 0x00cb, 0x00cf, 0x00d6, 0x00dc, 0x00e4, 0x00eb, 0x00ef,
  0x00f6, 0x00fc, 0x00ff, 0x0178, 0x1e26, 0x1e27, 0x1e84, 0x1e85,
  0x1e8c, 0x1e8d, 0x1e97,
};

static uint16_t
compose (uint8_t accent, uint16_t c)
{
  for (int i = composing[accent]; i < composing[accent + 1]; i++)
    if (bases[i] == c)
      return composed[i];
  return 0;
}

static void
put_key (struct keyboard *d, uint8_t usage, uint8_t modifiers, uint8_t down, uint16_t ch)
{
  struct event_key e = { usage, modifiers, down, d->port, ch };
  event_append (EVENT_KEY, &e, sizeof e);
}

#define REPEAT_DELAY 500
#define REPEAT_EVERY 33

/* A key pressed or released, as its event: the layouts, the dead keys and
   control-space here, and the repeat begun or ended.  */
static void
key (struct keyboard *d, uint8_t usage, uint8_t modifiers, uint8_t down, uint16_t now)
{
  usage = keypad (d, usage, down);
  if (!down)
    {
      if (usage == d->repeat)
        d->repeat = 0;
      put_key (d, usage, modifiers, 0, 0);
      return;
    }
  if (usage >= 0xe0)
    {
      put_key (d, usage, modifiers, 1, 0);
      return;
    }
  uint16_t ch = character (usage, &modifiers);
  d->repeat = 0;
  if (usage == 0x39 || usage == 0x53)
    {
      lights ^= usage == 0x39 ? CAPS_LIGHT : NUM_LIGHT;
      put_key (d, usage, modifiers, 1, 0);
      return;
    }
  if (usage == 0x2c && (modifiers & 0x11) && !(modifiers & ~0x11))
    {
      layout = layout + 1 < LAYOUTS ? layout + 1 : 0;
      d->dead = 0;
      put_key (d, usage, modifiers, 1, 0);
      static const char names[] = "USUKDK";
      struct event_layout l = { layout, { names[2 * layout], names[2 * layout + 1] } };
      event_append (EVENT_LAYOUT, &l, sizeof l);
      return;
    }
  if (d->dead)
    {
      uint8_t a = d->dead - 1;
      uint16_t c = ch >= DEAD_KEY ? 0 : compose (a, ch);
      d->dead = 0;
      if (c)
        ch = c;
      else if (ch == ' ' || ch == DEAD_KEY + a)
        ch = accents[a];
      else if (ch)
        {
          put_key (d, 0, modifiers, 1, accents[a]);
          put_key (d, 0, modifiers, 0, 0);
        }
    }
  if (ch >= DEAD_KEY)
    {
      d->dead = ch - DEAD_KEY + 1;
      ch = 0;
    }
  else
    {
      d->repeat = usage;
      d->repeat_ch = ch;
      d->repeat_at = now + REPEAT_DELAY;
    }
  put_key (d, usage, modifiers, 1, ch);
}

/* The key held, again, if it is time.  */
static void
repeat (struct keyboard *d, uint16_t now)
{
  if (!d->repeat || !reached (now, d->repeat_at))
    return;
  d->repeat_at = now + REPEAT_EVERY;
  uint8_t modifiers = d->report[0];
  character (d->repeat, &modifiers);
  put_key (d, d->repeat, modifiers, 2, d->repeat_ch);
}

static int
holds (const uint8_t *r, uint8_t usage)
{
  for (int i = 2; i < 8; i++)
    if (r[i] == usage)
      return 1;
  return 0;
}

/* A boot report: the modifiers' bits in byte 0, the keys down in 2 - 7.
   Releases first, then presses, each with the modifiers as they are after
   the report.  A report of ErrorRollOver - too many keys - says nothing of
   which are down, and is passed over.  */
static void
report (struct keyboard *d, const uint8_t *r, uint16_t now)
{
  uint8_t *was = d->report;
  if (r[2] == 0x01)
    return;
  for (int i = 0; i < 8; i++)
    if ((was[0] ^ r[0]) & (1 << i))
      key (d, 0xe0 + i, r[0], (r[0] >> i) & 1, now);
  for (int i = 2; i < 8; i++)
    if (was[i] >= 0x04 && !holds (r, was[i]))
      key (d, was[i], r[0], 0, now);
  for (int i = 2; i < 8; i++)
    if (r[i] >= 0x04 && !holds (was, r[i]))
      key (d, r[i], r[0], 1, now);
  for (int i = 0; i < 8; i++)
    was[i] = r[i];
}

/* ---- the configuration descriptor, a byte at a time ------------------------- */

/* The first interface that is a boot keyboard - class 3, subclass 1,
   protocol 1 - and its first interrupt IN endpoint.  Not inlined: in
   answer's loop its state was spilled and reloaded a byte at a time.  */
static void __attribute__ ((noinline))
parse (struct keyboard *d, uint8_t b)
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
          d->boot = d->field[1] == 3 && d->field[2] == 1 && b == 1;
          if (d->boot && !d->ep)
            d->iface = d->field[0];
        }
    }
  else if (d->type == 5 && d->boot && !d->ep)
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
go (int k, int ack, uint16_t now)
{
  generation = generation + 1;
  busy = k;
  went = now;
  __usb_ctrl = controls | (k ? FRUCTUS_USB_PORT1 : 0) | FRUCTUS_USB_GO
               | (ack ? FRUCTUS_USB_ACK_ANSWER : 0);
}

static void
setup_packet (struct keyboard *d, uint8_t s[8])
{
  static const uint8_t requests[STEPS][8] = {
    [GET_DEVICE] = { 0x80, 6, 0, 1, 0, 0, 8, 0 },
    [SET_ADDRESS] = { 0x00, 5, 1, 0, 0, 0, 0, 0 },
    [GET_CONFIG] = { 0x80, 6, 0, 2, 0, 0, 255, 0 },
    [SET_CONFIG] = { 0x00, 9, 0, 0, 0, 0, 0, 0 },
    [SET_IDLE] = { 0x21, 0x0a, 0, 0, 0, 0, 0, 0 },
    [GET_REPORT] = { 0x81, 6, 0, 0x22, 0, 0, 255, 0 },
    [SET_PROTOCOL] = { 0x21, 0x0b, 0, 0, 0, 0, 0, 0 },
    [SET_LEDS] = { 0x21, 0x09, 0, 2, 0, 0, 1, 0 },
  };
  for (int i = 0; i < 8; i++)
    s[i] = requests[d->step][i];
  if (d->step == SET_CONFIG)
    s[2] = d->config;
  else if (d->step >= SET_IDLE)
    s[4] = d->iface;
}

/* Connector k's next transaction, its state wanting one.  */
static void
start (struct keyboard *d, uint16_t now)
{
  int k = d->port;
  begin (k);
  if (d->state == RUN)
    {
      fructus_usb_put_token (FRUCTUS_USB_IN, d->address, d->ep);
      go (k, 1, now);
      return;
    }
  if (d->stage == SETUP)
    {
      uint8_t s[8];
      setup_packet (d, s);
      if (d->step == SET_LEDS)
        d->leds = lights;
      d->in = s[0] & 0x80;
      d->length = s[6] | s[7] << 8;
      d->got = 0;
      d->pos = 0;
      fructus_usb_put_token (FRUCTUS_USB_SETUP, d->address, 0);
      fructus_usb_put_data (FRUCTUS_USB_DATA0, s, 8);
      go (k, 0, now);
    }
  else if (d->stage == DATA && !d->in)
    {
      /* SET_LEDS's one byte.  */
      fructus_usb_put_token (FRUCTUS_USB_OUT, d->address, 0);
      fructus_usb_put_data (FRUCTUS_USB_DATA1, &d->leds, 1);
      go (k, 0, now);
    }
  else if (d->stage == DATA || !d->in)
    {
      /* A data stage's IN, or the status stage of a transfer without one,
         which is an IN of nothing.  */
      fructus_usb_put_token (FRUCTUS_USB_IN, d->address, 0);
      go (k, 1, now);
    }
  else
    {
      fructus_usb_put_token (FRUCTUS_USB_OUT, d->address, 0);
      fructus_usb_put_data (FRUCTUS_USB_DATA1, 0, 0);
      go (k, 0, now);
    }
}

static int
wants (struct keyboard *d, uint16_t now)
{
  return (d->state == ENUMERATE || d->state == RUN) && reached (now, d->due);
}

/* ---- the states -------------------------------------------------------------- */

static void
forget (struct keyboard *d, uint16_t now)
{
  static const uint8_t none[8];
  report (d, none, now);
  int k = d->port;
  uint8_t was = d->state;
  *d = (struct keyboard) { .port = k, .state = EMPTY, .live = now };
  if (was == RESET)
    {
      controls &= ~(k ? FRUCTUS_USB_RESET1 : FRUCTUS_USB_RESET0);
      __usb_ctrl = controls;
    }
}

static void
enumerate (struct keyboard *d, uint8_t step, uint16_t due)
{
  d->state = ENUMERATE;
  d->step = step;
  d->stage = SETUP;
  d->toggle = 1;
  d->due = due;
}

/* Enumerated, or SET_LEDS sent: endpoint 1 is polled, its toggle as it
   was - 0 after SET_CONFIG, which the struct starts with.  */
static void
finish (struct keyboard *d)
{
  d->state = RUN;
  d->toggle = d->run_toggle;
  tries[d->port] = 0;
}

/* The lights, if they have changed: SET_LEDS, from RUN and back.  */
static void
light (struct keyboard *d, uint16_t now)
{
  if (d->state != RUN || d->leds == lights || busy == d->port)
    return;
  d->run_toggle = d->toggle;
  enumerate (d, SET_LEDS, now);
}

/* A stage of a control transfer is over, well: the next, or the next
   step.  */
static void
advance (struct keyboard *d, uint16_t now)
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
      d->address = 1;
      d->due = now + 2;
    }
  if (d->step == GET_CONFIG && !d->ep)
    {
      d->state = DEAD;
      return;
    }
  if (d->step + 1 < STEPS)
    {
      enumerate (d, d->step + 1, d->due);
      return;
    }
  finish (d);
}

/* Connector k's transaction has ended, with status s: an answer, from its
   PID on, or none.  */
static void
answer (struct keyboard *d, uint16_t s, uint16_t now)
{
  uint8_t a[16];
  unsigned n = 0;
  busy = -1;
  last = d->port;
  while (fructus_usb_busy ())
    ;
  if (s & FRUCTUS_USB_EOP)
    {
      n = (s >> FRUCTUS_USB_COUNT_SHIFT) & 15;
      for (unsigned i = 0; i < n; i++)
        a[i] = fructus_usb_getc ();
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
      if (n == 11)
        report (d, a + 1, now);
      return;
    }
  if (pid == FRUCTUS_USB_NAK)
    {
      d->due = now + 1;
      return;
    }
  if (pid == FRUCTUS_USB_STALL)
    {
      /* Some keyboards refuse these.  A STALL of anything else may be the
         device out of step with us - an ACK lost - so start again.  */
      if (d->step == SET_IDLE || d->step == GET_REPORT)
        enumerate (d, d->step + 1, now);
      else if (d->step == SET_LEDS)
        finish (d);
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
        if (d->step == GET_CONFIG)
          parse (d, a[i]);
      if (n - 3 < 8 || d->got >= d->length)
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

/* What each connector's wire says, and the waits that have run out.  The
   wire is not looked at while a transaction is out on it, nor while it is
   being reset.  */
static void
watch (struct keyboard *d, uint16_t now)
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
  if (busy == k)
    return;
  int line = fructus_usb_attached (k);
  if (line != FRUCTUS_USB_NOTHING)
    d->live = now;
  switch (d->state)
    {
    case EMPTY:
      if (line == FRUCTUS_USB_NOTHING)
        tries[k] = 0;
      if (line == FRUCTUS_USB_LOW_SPEED)
        {
          d->state = DEBOUNCE;
          d->due = now + 100;
        }
      return;
    case DEBOUNCE:
      if (line != FRUCTUS_USB_LOW_SPEED)
        d->state = EMPTY;
      else if (reached (now, d->due))
        {
          controls |= k ? FRUCTUS_USB_RESET1 : FRUCTUS_USB_RESET0;
          __usb_ctrl = controls;
          d->state = RESET;
          d->due = now + 15;
        }
      return;
    case RECOVER:
      if (reached (now, d->due))
        {
          if (++tries[k] > 3)
            d->state = DEAD;
          else
            enumerate (d, GET_DEVICE, now);
        }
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
        answer (&keyboards[busy], s, now);
    }
  else
    ticking = 0;
  if (busy >= 0 && !fructus_usb_busy () && reached (now, went + 3))
    {
      uint16_t t = fructus_usb_status ();
      answer (&keyboards[busy], (t >> FRUCTUS_USB_COUNT_SHIFT) & 15 ? t | FRUCTUS_USB_EOP : t, now);
    }
  watch (&keyboards[0], now);
  watch (&keyboards[1], now);
  repeat (&keyboards[0], now);
  repeat (&keyboards[1], now);
  light (&keyboards[0], now);
  light (&keyboards[1], now);
  if (busy < 0)
    {
      int k = last ^ 1;
      if (wants (&keyboards[k], now))
        start (&keyboards[k], now);
      else if (wants (&keyboards[k ^ 1], now))
        start (&keyboards[k ^ 1], now);
    }
}

uint8_t
events_usb_keyboard (void)
{
  uint16_t now = ms;
  forget (&keyboards[0], now);
  forget (&keyboards[1], now);
  events_on (EVENT_USB, usb, 0);
  controls = FRUCTUS_USB_IRQ_EOP | FRUCTUS_USB_IRQ_TIMEOUT | FRUCTUS_USB_IRQ_FRAME
             | FRUCTUS_USB_KEEPALIVE;
  __usb_ctrl = controls;
  return EVENT_KEY;
}
