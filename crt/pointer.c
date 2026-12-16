/* pointer.c - a mouse pointer in sprite 0: see fructus/pointer.h.  A member
   of libc.a of its own, so that only a program that calls it has it.  */
#include <fructus/display.h>
#include <fructus/pointer.h>

#define WIDTH 640
#define HEIGHT 480
#define WHITE 14
#define BLACK 15

struct fructus_pointer fructus_pointer = { WIDTH / 2, HEIGHT / 2, 0, 0 };

static int16_t drawn = -1;      /* the line the sprite is at, -1 for none */

/* The arrow's rows, a pattern's first two words of three: X, value 1, is
   white and ., 2, black.  */
static const uint16_t arrow[][2] = {
  { 0x0001, 0x0000 },   /* X           */
  { 0x0005, 0x0000 },   /* XX          */
  { 0x0019, 0x0000 },   /* X.X         */
  { 0x0069, 0x0000 },   /* X..X        */
  { 0x01a9, 0x0000 },   /* X...X       */
  { 0x06a9, 0x0000 },   /* X....X      */
  { 0x1aa9, 0x0000 },   /* X.....X     */
  { 0x6aa9, 0x0000 },   /* X......X    */
  { 0xaaa9, 0x0001 },   /* X.......X   */
  { 0xaaa9, 0x0006 },   /* X........X  */
  { 0x5aa9, 0x0015 },   /* X.....XXXXX */
  { 0x1a69, 0x0000 },   /* X..X..X     */
  { 0x6919, 0x0000 },   /* X.X X..X    */
  { 0x6905, 0x0000 },   /* XX  X..X    */
  { 0xa401, 0x0001 },   /* X    X..X   */
  { 0xa400, 0x0001 },   /*      X..X   */
  { 0x5000, 0x0000 },   /*       XX    */
};
#define ROWS (sizeof arrow / sizeof arrow[0])

void
pointer_setup (void)
{
  static const uint8_t colours[2] = { DISPLAY_RGB (5, 5, 5), DISPLAY_RGB (0, 0, 0) };
  display_set_palette (DISPLAY_SPRITE_COLOUR (WHITE), colours, 2);
  DISPLAY_PAT_ADDR = 0;
  for (uint8_t r = 0; r < 21; r++)
    {
      DISPLAY_PAT_DATA = r < ROWS ? arrow[r][0] : 0;
      DISPLAY_PAT_DATA = r < ROWS ? arrow[r][1] : 0;
      DISPLAY_PAT_DATA = 0;
    }
}

/* v + d, kept from 0 to last.  The sum could overflow, so it is not made
   until it is known to fit.  */
static int16_t
add (int16_t v, int16_t d, int16_t last)
{
  if (d > last - v)
    return last;
  return d < -v ? 0 : v + d;
}

void
pointer_move (const struct event_mouse *m)
{
  if (!(m->dx | m->dy))
    return;
  struct fructus_pointer *p = &fructus_pointer;
  p->x = add (p->x, m->dx, WIDTH - 1);
  p->y = add (p->y, m->dy, HEIGHT - 1);
  p->shown = p->changed = 1;
}

void
pointer_hide (void)
{
  struct fructus_pointer *p = &fructus_pointer;
  if (p->shown)
    p->changed = 1;
  p->shown = 0;
}

void
pointer_blank (void)
{
  struct fructus_pointer *p = &fructus_pointer;
  if (!p->changed)
    return;
  int16_t from = p->y, to = from;
  if (drawn >= 0)
    {
      if (!p->shown || drawn < from)
        from = drawn;
      if (!p->shown || drawn > to)
        to = drawn;
    }
  /* A sprite's words are read on the line before each of its own, and what
     is written takes up to two lines to show; two more for an interrupt
     between here and there.  */
  int16_t line = DISPLAY_LINE (DISPLAY_STATUS);
  if (line < HEIGHT && line >= from - 4 && line <= to + 21)
    return;
  DISPLAY_ATTR_ADDR = 0;
  DISPLAY_ATTR_DATA = p->x + 48;
  DISPLAY_ATTR_DATA = p->y + 42;
  DISPLAY_ATTR_DATA = p->shown ? WHITE | BLACK << 4 : 0;
  drawn = p->shown ? p->y : -1;
  p->changed = 0;
}
