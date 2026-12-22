/* events-usb-mouse.c - mice on the USB port, a class of crt/events-usb.c's:
   see fructus/events.h and usb-class.h.  A member of libc.a of its own, so
   that only a program that calls events_usb_mouse has it.

   THE REPORT DESCRIPTOR SAYS WHERE THINGS ARE.  The boot protocol's report
   is three bytes, buttons, x and y, and has no wheel, so a mouse is left in
   its report protocol and its descriptor read for the buttons, x, y and the
   wheel: each the bit it starts at and how many it has.  The descriptor is
   a run of items, a prefix byte - its low two bits the size of what follows,
   0, 1, 2 or 4 bytes - and a little-endian value.  Those that matter:

       the globals  the usage page, the size in bits and the count of the
                    fields to come, and the id of the report they are in,
                    all standing until changed, or put aside by a Push and
                    brought back by a Pop
       the locals   usages, what each field is, or the first of a range,
                    forgotten at the next main item
       Input        a main item: here are the fields

   It is read as it comes, a byte at a time, and not kept.  A mouse whose
   descriptor is refused, or has no x and y in it, is put in the boot
   protocol, and has no wheel.

   MOVEMENT IS NEVER LOST to a full ring: what there was no room for is
   added to the next event's, and tried again every tick.  A click that
   came and went meanwhile is.  */
#include <fructus/events.h>
#include "usb-class.h"

/* Where in a report something is, in bits; size 0 for nowhere.  */
struct field
{
  uint8_t at, size;
};

/* The globals.  */
struct globals
{
  uint8_t page, size, count, id;
};

struct mouse
{
  struct event_mouse e;         /* what is to be sent */
  uint8_t sent;                 /* the buttons the program knows of */
  uint8_t id;                   /* the report's, or 0 for a mouse without */
  struct field buttons, x, y, wheel;

  /* The descriptor, as it streams past.  */
  uint8_t prefix, left, got;    /* an item's, its bytes to come and had */
  uint16_t value, high;         /* its value */
  struct globals now, pushed;
  uint16_t bit;                 /* where the next field is in its report */
  uint8_t usages[4], usage_count;
};

static struct mouse mice[USB_DEVICES];

/* ---- the report descriptor ------------------------------------------------------ */

#define PAGE_DESKTOP 1
#define PAGE_BUTTON 9

/* An Input item: its fields, the ones wanted noted.  The first of each is
   taken, and all from the report x is in.  A low-speed report is 8 bytes,
   so a field beyond is no use.  */
static void
input (struct mouse *m)
{
  const struct globals *g = &m->now;
  int mine = !m->x.size || g->id == m->id;
  for (uint8_t i = 0; i < g->count; i++, m->bit += g->size)
    {
      if ((m->value & 1) || !mine || g->size > 16 || m->bit + g->size > 64)
        continue;
      struct field *f = 0;
      if (g->page == PAGE_BUTTON)
        {
          if (i == 0 && !m->buttons.size)
            m->buttons = (struct field) { m->bit, g->count < 8 ? g->count : 8 };
        }
      else if (g->page == PAGE_DESKTOP && m->usage_count)
        {
          uint8_t u = m->usages[i < m->usage_count ? i : m->usage_count - 1];
          if (u == 0x30)
            {
              f = &m->x;
              m->id = g->id;
            }
          else if (u == 0x31)
            f = &m->y;
          else if (u == 0x38)
            f = &m->wheel;
        }
      if (f && !f->size)
        *f = (struct field) { m->bit, g->size };
    }
}

static void
item (struct mouse *m)
{
  uint8_t v = m->value;
  switch (m->prefix & 0xfc)
    {
    case 0x04:                          /* Usage Page: a vendor's is 0 */
      m->now.page = m->value > 0xff ? 0 : v;
      return;
    case 0x74:
      m->now.size = v;
      return;
    case 0x94:
      m->now.count = v;
      return;
    case 0x84:                          /* Report ID, its first byte */
      m->now.id = v;
      m->bit = 8;
      if (!m->x.size)
        m->buttons.size = 0;
      return;
    case 0xa4:
      m->pushed = m->now;
      return;
    case 0xb4:
      m->now = m->pushed;
      return;
    case 0x08:                          /* Usage, perhaps with its page */
      if (m->usage_count < 4)
        m->usages[m->usage_count++] = m->value > 0xff || m->high > PAGE_DESKTOP ? 0 : v;
      return;
    case 0x18:                          /* Usage Minimum */
      for (uint8_t i = 0; i < 4; i++)
        m->usages[i] = v + i;
      m->usage_count = 4;
      return;
    case 0x80:
      input (m);
      break;
    case 0x90:                          /* Output, Feature, and collections' */
    case 0xb0:                          /* beginning and end */
    case 0xa0:
    case 0xc0:
      break;
    default:                            /* the other globals and locals */
      return;
    }
  m->usage_count = 0;
}

/* A byte of it.  Whether x and y have been found.  */
static uint8_t
describe (uint8_t port, uint8_t b)
{
  struct mouse *m = &mice[port];
  if (!m->left)
    {
      m->prefix = b;
      m->left = (b & 3) == 3 ? 4 : b & 3;
      m->got = 0;
      m->value = m->high = 0;
    }
  else
    {
      uint16_t v = m->got & 1 ? b << 8 : b;
      if (m->got & 2)
        m->high |= v;
      else
        m->value |= v;
      m->got++;
      m->left--;
    }
  if (!m->left)
    item (m);
  return m->x.size && m->y.size;
}

/* ---- the reports ---------------------------------------------------------------- */

/* The field f of the n bytes at r, or 0 if they end before it.  */
static uint16_t
bits (const uint8_t *r, uint8_t n, struct field f)
{
  uint16_t v = 0;
  if (f.at + f.size <= 8 * n)
    for (uint8_t i = f.at + f.size; i-- > f.at;)
      v = v << 1 | ((r[i >> 3] >> (i & 7)) & 1);
  return v;
}

static int16_t
movement (const uint8_t *r, uint8_t n, struct field f)
{
  uint16_t v = bits (r, n, f);
  if (!f.size)
    return 0;
  uint16_t sign = 1u << (f.size - 1);
  return (v ^ sign) - sign;
}

/* What there is to say, if anything and if there is room.  */
static void
tick (uint8_t port, uint16_t now)
{
  struct mouse *m = &mice[port];
  (void) now;
  if (!(m->e.dx | m->e.dy | m->e.wheel) && m->e.buttons == m->sent)
    return;
  m->e.port = port;
  if (!event_append (EVENT_MOUSE, &m->e, sizeof m->e))
    return;
  m->sent = m->e.buttons;
  m->e.dx = m->e.dy = m->e.wheel = 0;
}

static void
report (uint8_t port, const uint8_t *r, uint8_t n, uint16_t now)
{
  struct mouse *m = &mice[port];
  if (!m->x.size || !m->y.size)
    {
      m->id = 0;
      m->buttons = (struct field) { 0, 3 };
      m->x = (struct field) { 8, 8 };
      m->y = (struct field) { 16, 8 };
      m->wheel.size = 0;
    }
  if (!n || (m->id && r[0] != m->id))
    return;
  /* What waits for room first, so that a button's press and release are
     two events if they can be.  */
  tick (port, now);
  m->e.buttons = bits (r, n, m->buttons);
  m->e.dx += movement (r, n, m->x);
  m->e.dy += movement (r, n, m->y);
  m->e.wheel += movement (r, n, m->wheel);
  tick (port, now);
}

static void
gone (uint8_t port, uint16_t now)
{
  struct mouse *m = &mice[port];
  m->e.buttons = 0;
  tick (port, now);
  /* With no room for that, the next mouse here sends it.  */
  *m = (struct mouse) { .e = m->e, .sent = m->sent };
}

static const struct usb_class mouse =
{
  .protocol = USB_MOUSE,
  .describe = describe,
  .report = report,
  .gone = gone,
  .tick = tick,
};

uint8_t
events_usb_mouse (void)
{
  usb_class_on (&mouse);
  return EVENT_MOUSE;
}
