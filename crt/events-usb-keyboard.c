/* events-usb-keyboard.c - boot keyboards on the USB port, a class of
   crt/events-usb.c's: see fructus/events.h and usb-class.h.  A member of
   libc.a of its own, so that only a program that calls events_usb_keyboard
   has it.

   THE KEYS' CHARACTERS are here: three layouts, DK's dead keys and the
   letters they make, Caps Lock and Num Lock and their lights, and the
   repeat, so a program has a key's character as a code point and needs no
   tables of its own.  A keyboard that goes is sent releases for its keys
   still down.  */
#include <fructus/events.h>
#include "usb-class.h"

struct keyboard
{
  uint8_t port;                 /* its number, usb-class.h's */
  uint8_t report[8];            /* the last report, for what changed */
  uint8_t dead;                 /* a dead key's accent, 1 + its index, or 0 */
  uint16_t nav;                 /* keypad keys pressed as navigation keys */
  uint8_t repeat;               /* the key that repeats, or 0 */
  uint16_t repeat_ch, repeat_at;  /* its character, and when next */
};

static struct keyboard keyboards[USB_DEVICES] =
  { [1].port = 1, [2].port = 2, [3].port = 3, [4].port = 4, [5].port = 5 };

/* THE LAYOUTS.  US is the two strings, for usages 0x04 - 0x38, and UK and
   DK are what they change: a key's character plain, shifted, or with AltGr,
   which US has none of.  0x64, the key beside the left shift that ISO
   keyboards have, is US's backslash.  DEAD_KEY + n is the nth of
   `accents', a dead key's.  The layout is one for both connectors.

   A KEY HELD REPEATS from the keyboard's struct: the key, its character
   and when next, which is looked at on every tick.  The keyboard's own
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
tick (uint8_t port, uint16_t now)
{
  struct keyboard *d = &keyboards[port];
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
report (uint8_t port, const uint8_t *r, uint8_t n, uint16_t now)
{
  struct keyboard *d = &keyboards[port];
  uint8_t *was = d->report;
  if (n != 8 || r[2] == 0x01)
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

static void
gone (uint8_t port, uint16_t now)
{
  static const uint8_t none[8];
  report (port, none, 8, now);
  keyboards[port] = (struct keyboard) { .port = port };
}

static const struct usb_class keyboard =
{
  .protocol = USB_KEYBOARD,
  .output = &lights,
  .report = report,
  .gone = gone,
  .tick = tick,
};

uint8_t
events_usb_keyboard (void)
{
  usb_class_on (&keyboard);
  return EVENT_KEY;
}
