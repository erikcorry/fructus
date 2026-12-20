/* fructus/display.h - the display's registers and frame buffers.

   docs/vga.md is the reference; tools/fpga-system.sv is the hardware and
   tools/gpu.js the simulator's model of it, which tools/fcc-run.mjs shows
   with --x11 or writes out with --frames.

   TWO FRAME BUFFERS, A and B, of 32 KB.  The display shows one; the mode says
   what the processor's data above 0x8000 is:

     DISPLAY_CPU        its own memory, as ever
     DISPLAY_COPY       its own; and A, which must be the one shown, is copied
                        into B in the next frame
     DISPLAY_BLIT       the buffer not shown, for loads and stores
     DISPLAY_WRITETHRU  its own for loads, the buffer not shown for stores

   OR'd with DISPLAY_SHOW_A, or not, for the buffer shown.  The processor's
   code and the exception vectors are never redirected: only data.

   A C PROGRAM'S GLOBALS ARE ABOVE 0x8000 in ld/fructus-sim.ld, with its code.
   In BLIT mode it can see none of them, and in WRITETHRU it can read them but
   its stores to them land in the buffer.  So draw with locals - the stack is
   below 0x8000 - and set DISPLAY_CPU again before touching globals.

   A CHANGE OF THE BUFFER SHOWN, or of COPY, takes effect at the next vertical
   sync, and until then the processor's stores to the buffer shown, or the one
   being copied into, are dropped.  display_sync() waits for it.

   The frame buffer's own addresses, 0x0000 - 0x7fff, are seen by the
   processor at 0x8000 - 0xffff.  The font register ignores bit 15, so either
   form may be written there.  In the line tables a pointer's bit 15 is the
   inverse of a bit of the line's fine scroll, so the processor's form - bit
   15 set - is the one that means no scroll: see DISPLAY_SCROLL.  With the
   text off, they are ignored.  */
#ifndef _FRUCTUS_DISPLAY_H
#define _FRUCTUS_DISPLAY_H

#include <stdint.h>
#include <fructus/io.h>

#ifdef __cplusplus
extern "C" {
#endif

/* The registers, 0x0480 - 0x04ab: `__display' is 0x0480 in the linker
   scripts, as `__console' is 0x0420.  A symbol and not a constant address
   because GCC takes an access to a constant address below 4096 for a null
   pointer's, and -Warray-bounds says so at every one.  */
struct display_registers {
  uint16_t mode;                /* 0x0480 write */
  uint16_t font;                /* 0x0482 write: the font's address */
  uint16_t status;              /* 0x0484 read */
  uint16_t line_irq;            /* 0x0486 write: bit 0 the line interrupt's
                                   enable; any write clears its flag */
  uint16_t unused[4];
  uint16_t timing_h[4];         /* 0x0490 front porch, sync, back porch, visible */
  uint16_t timing_v[4];         /* 0x0498 */
  uint16_t pal_addr;            /* 0x04a0, 9 bits; then each write to ... */
  uint16_t pal_data;            /* 0x04a2 ... sets one entry and steps */
  uint16_t pat_addr;            /* 0x04a4 */
  uint16_t pat_data;            /* 0x04a6 */
  uint16_t attr_addr;           /* 0x04a8 */
  uint16_t attr_data;           /* 0x04aa */
};
extern volatile struct display_registers __display;

#define DISPLAY_MODE        __display.mode
#define DISPLAY_FONT        __display.font
/* The status, and the arrays' addresses read back, are the hardware's only
   through fructus/io.h's window: DISPLAY_STATUS opens it.  */
#define DISPLAY_STATUS      fructus_io_load (&__display.status)
#define DISPLAY_TIMING_H(i) __display.timing_h[i]
#define DISPLAY_TIMING_V(i) __display.timing_v[i]
#define DISPLAY_PAL_ADDR    __display.pal_addr
#define DISPLAY_PAL_DATA    __display.pal_data
#define DISPLAY_PAT_ADDR    __display.pat_addr
#define DISPLAY_PAT_DATA    __display.pat_data
#define DISPLAY_ATTR_ADDR   __display.attr_addr
#define DISPLAY_ATTR_DATA   __display.attr_data

/* The mode register.  */
#define DISPLAY_CPU        0
#define DISPLAY_COPY       1
#define DISPLAY_BLIT       2
#define DISPLAY_WRITETHRU  3
#define DISPLAY_SHOW_A     4
#define DISPLAY_LATE       8   /* loads take the late port: see fructus/io.h.
                                  DISPLAY_BLIT sets it as well.  */

/* The status register.  */
#define DISPLAY_VBLANK     0x8000              /* the line is not visible */
#define DISPLAY_LINE_IRQ   0x4000              /* a line has begun since the
                                                  last write to line_irq */
/* The line, signed, from the first visible one, 0.  It counts on through
   the blank: the front porch's lines are 480, 481 ... at the standard
   timing, and the back porch's are -33 ... -1, its first minus its length.
   The two lines of the sync between them go on from the front porch's and
   mean nothing.  */
#define DISPLAY_LINE(s)    ((int)(((s) & 0x3ff) ^ 0x200) - 0x200)

/* THE LINE INTERRUPT is raised as the count changes to a multiple of 8 -
   when the previous line's pixels end, a horizontal blank, 160 cycles,
   before its own - while DISPLAY_LINE_IRQ_ON is set in
   DISPLAY_LINE_IRQ_WORD.  Writing the word clears the flag, and so takes the
   line down: a handler reads the status, writes DISPLAY_LINE_IRQ_ON again,
   and decides in software what the line means.  Every eighth line, 6,400
   cycles apart, 66 a frame: -32 ... -8 in the back porch, 0 ... 472, and
   480 and 488 in the front porch.  crt/include/fructus/events.h filters
   them.  */
#define DISPLAY_LINE_IRQ_WORD __display.line_irq
#define DISPLAY_LINE_IRQ_ON 1

/* The buffer, as the processor sees it in BLIT or WRITETHRU.  */
#define DISPLAY_FB         ((uint8_t *)0x8000)

/* The line tables, one 16-bit entry per scan line.  */
#define DISPLAY_CHARS      ((uint16_t *)0xf000)  /* the line's character codes */
#define DISPLAY_COLOURS    ((uint16_t *)0xf400)  /* its foreground colours */
#define DISPLAY_BACKGROUND ((uint16_t *)0xf800)  /* its background pixels; even,
                                                    or | DISPLAY_NO_TEXT */
#define DISPLAY_LINEMODE   ((uint16_t *)0xfc00)  /* its mode word */

/* A mode word: OR one depth, one width and the font line together.  */
#define DISPLAY_FONT_LINE(n) ((n) & 0xff)
#define DISPLAY_1BPP_248   (0 << 8)    /* 1 bit per pixel, palette 248-249 */
#define DISPLAY_1BPP_250   (1 << 8)    /*                  palette 250-251 */
#define DISPLAY_2BPP_240   (2 << 8)    /* 2 bits, palette 240-243 */
#define DISPLAY_2BPP_244   (3 << 8)    /*         palette 244-247 */
#define DISPLAY_3BPP       (4 << 8)    /* 3 bits, palette DISPLAY_3BPP_PALETTE,
                                          216-223; even widths only */
#define DISPLAY_4BPP       (5 << 8)    /* 4 bits, palette DISPLAY_4BPP_PALETTE, 224-239 */
#define DISPLAY_8BPP       (6 << 8)    /* the byte itself, see DISPLAY_RGB */
#define DISPLAY_3BPP_PALETTE 216
#define DISPLAY_4BPP_PALETTE 224
#define DISPLAY_WIDTH(w)   (((w) - 1) << 11)   /* each pixel 1-8 columns wide */
#define DISPLAY_WIDE_FONT  0x4000      /* 40 cells of 16 pixels, a word a glyph row */
#define DISPLAY_NARROW_FONT 0x8000     /* 128 cells of 5 pixels, a byte's low five bits */
#define DISPLAY_COLOUR_FONT 0xc000     /* 80 cells of 8 pixels, a word a glyph row: pixel
                                          n is {bit 8 + n, bit n}, 0 transparent and p
                                          DISPLAY_FONT_SET (the cell's colour, p) */

/* ORed into a DISPLAY_BACKGROUND entry, not the mode word: the line is
   background only.  The background reads words, so its pointer's bit 0 is
   free for this.  */
#define DISPLAY_NO_TEXT    1

/* Fine scroll: the line starts s columns, 0-7, into its text and background,
   which move together; the sprites stay put.  Its three bits are the inverse
   of bit 15 of the line's pointers - bit 0 of DISPLAY_BACKGROUND's, bit 1 of
   DISPLAY_CHARS', bit 2 of DISPLAY_COLOURS' - so pointer p, either form, as
   table entry i, 0, 1 or 2 in that order, is DISPLAY_SCROLL (p, s, i).  A
   line with DISPLAY_NO_TEXT has no fine scroll and ignores all three bits,
   so its text entries may be anything - pixels, say.  Moving by whole cells
   or words is the pointers' job; s is the rest.  */
#define DISPLAY_SCROLL(p, s, i) \
  ((uint16_t)(((p) & 0x7fff) | (~(unsigned)(s) >> (i) & 1) << 15))

/* A colour in the 8-bit pixel format: red, green and blue 0-5 each, so
   0, 0, 0 is 0 and 5, 5, 5 is 215.  A byte 216-255 is a palette entry
   instead.  A constant expression, for tables.  The C++ function evaluates
   each argument once, the C macro twice.

   Each level is 2q + h, q 0-2 and h 0-1.  The byte is 8k + the three h,
   red's at 4, green's 2 and blue's 1, with k = 9 q_red + 3 q_green +
   q_blue: so 72 per q of red, 24 of green and 8 of blue.  */
#ifdef __cplusplus
constexpr uint8_t DISPLAY_RGB (unsigned r, unsigned g, unsigned b)
{
  return (uint8_t)(72 * (r >> 1) + 24 * (g >> 1) + 8 * (b >> 1)
                   + 4 * (r & 1) + 2 * (g & 1) + (b & 1));
}
#else
#define DISPLAY_RGB(r, g, b) \
  ((uint8_t)(72 * ((r) >> 1) + 24 * ((g) >> 1) + 8 * ((b) >> 1) \
             + 4 * ((r) & 1) + 2 * ((g) & 1) + ((b) & 1)))
#endif

/* The nearest colour to red, green and blue of 0-255 each.  The levels show
   as 0, 51, 102, 153, 204 and 255, so a channel takes (v + 25) / 51, the
   nearest: 85 is level 2 and 170 level 3.  A constant expression; as
   DISPLAY_RGB, the C macro evaluates each argument twice.  */
#ifdef __cplusplus
constexpr uint8_t DISPLAY_RGB888 (unsigned r, unsigned g, unsigned b)
{
  return DISPLAY_RGB ((r + 25) / 51, (g + 25) / 51, (b + 25) / 51);
}
#else
#define DISPLAY_RGB888(r, g, b) \
  DISPLAY_RGB (((r) + 25) / 51, ((g) + 25) / 51, ((b) + 25) / 51)
#endif

/* The palette entry of sprite colour c, 1-15: see display_set_sprite.  */
#define DISPLAY_SPRITE_COLOUR(c) (256 + (c))

/* The palette entry of a colour-font pixel p, 1-3, in a cell of colour f:
   set f's low six bits, 64 sets of four, of which entry 0 is not used, as
   pixel 0 is transparent.  Sets 0-3 are the sprites' colours: a program
   with sprites gives its cells sets 4-63.  The cell colour's top two bits
   are reserved, 0.  */
#define DISPLAY_FONT_SET(f, p) (256 + 4 * ((f) & 63) + (p))

/* The line being drawn, 0-479 from the top, or -1 in the vertical blank.

   At the standard 640x480 timing a line is 800 pixel clocks, 31.8
   microseconds, and the processor runs on the same clock, so a line is 800
   of its cycles.  The blank starts where line 480 would be and lasts 45
   lines, 1.43 ms, and the whole frame is 525 lines, 16.7 ms.  So at line n
   there are 480 - n lines, (480 - n) x 31.8 microseconds or (480 - n) x 800
   cycles, to the next vertical blank.  */
static inline int display_line (void)
{
  uint16_t s = DISPLAY_STATUS;
  return s & DISPLAY_VBLANK ? -1 : (int)DISPLAY_LINE (s);
}

/* Wait for the start of the next vertical blank: the time to change the
   palette or a sprite without tearing.  */
static inline void display_vblank (void)
{
  while (DISPLAY_STATUS & DISPLAY_VBLANK) ;
  while (!(DISPLAY_STATUS & DISPLAY_VBLANK)) ;
}

/* Wait until a whole vertical blank, and so a vertical sync, has passed:
   after it, a change of the buffer shown or of COPY has taken effect.  Up to
   two frames.  */
static inline void display_sync (void)
{
  display_vblank ();
  while (DISPLAY_STATUS & DISPLAY_VBLANK) ;
}

/* Set palette entries first to first + n - 1 from bytes[0 .. n - 1].
   first is 216-511, and the entries wrap from 511 to 0; a write to 0-215,
   the direct colours, is dropped.  Each byte is a colour in the 8-bit pixel
   format, as DISPLAY_RGB makes from levels or DISPLAY_RGB888 from 0-255; a
   byte of 216-255 there shows black, but must not be 252-255, which on HDMI
   is blanking.  Entries 216-255 are the ones pixel bytes reach: background
   pixels of fewer than 8 bits, 3 bpp 216-223, 4 bpp 224-239, 2 bpp 240-243
   or 244-247, 1 bpp 248-249 or 250-251; and a foreground or 8 bpp byte of
   216-255.  Entries 256-511 are the colour font's sets, DISPLAY_FONT_SET
   (f, p), and the first fifteen past 256 also the sprite colours 1-15,
   DISPLAY_SPRITE_COLOUR (c).

   The display reads the palette as it draws, so a change made mid-frame
   shows from that point down: call display_vblank first for a clean one.  */
static inline void display_set_palette (unsigned first, const uint8_t *bytes, unsigned n)
{
  DISPLAY_PAL_ADDR = first;
  while (n--) DISPLAY_PAL_DATA = *bytes++;
}

/* Set sprite s, 0-15, where sprite 0 is in front of sprite 1 and so on.
   x and y are the screen position of its top left pixel: x -48 to 975 and
   y -42 to 981, so it can slide off any edge; the visible screen is 0-639
   by 0-479.  pattern is 0-15, see display_set_pattern.  tall, 0 or 1,
   doubles its height to 42 lines.  Pixel value 0 is always transparent;
   c1, c2 and c3 are the colours of pixel values 1, 2 and 3: 1-15 for
   palette entry DISPLAY_SPRITE_COLOUR (c), 257-271, or 0 to make that value
   transparent too.

   A sprite is read a line ahead, so moving it mid-frame can split it
   between its old place and its new: call display_vblank first.  */
static inline void display_set_sprite (unsigned s, int x, int y, unsigned pattern,
                                       unsigned tall, unsigned c1, unsigned c2, unsigned c3)
{
  DISPLAY_ATTR_ADDR = 4 * s;
  DISPLAY_ATTR_DATA = ((x + 48) & 0x3ff) | tall << 10 | pattern << 11;
  DISPLAY_ATTR_DATA = (y + 42) & 0x3ff;
  DISPLAY_ATTR_DATA = c1 | c2 << 4 | c3 << 8;
}

/* Set sprite pattern p, 0-15, from words[0 .. 62]: 24 by 21 pixels of 2
   bits, value 0 always transparent and 1-3 the sprite's colours c1-c3.  Row r, 0-20,
   is words 3r to 3r + 2, 8 pixels each, its leftmost pixel in a word's low
   two bits.  As with display_set_sprite, call display_vblank first if the
   pattern is in use.  */
static inline void display_set_pattern (unsigned p, const uint16_t *words)
{
  DISPLAY_PAT_ADDR = 64 * p;
  for (unsigned i = 0; i < 63; i++) DISPLAY_PAT_DATA = words[i];
}

#ifdef __cplusplus
}
#endif

#endif
