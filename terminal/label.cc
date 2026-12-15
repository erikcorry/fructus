// label.cc - the keyboard's layout, US, UK or DK, flashed up in the top
// right corner for a second when control-space changes it.
//
// A SPRITE, so the text and its buffers know nothing of it: sprite 15,
// 24x21, white letters on blue, from patterns 13 - 15, one a layout, made
// at start from four 5x7 letters drawn twice the size.  Sprite 0 is left
// for a mouse pointer.  The driver's EVENT_LAYOUT asks for it, and it is
// put up at the next LABEL_LINE, below the picture, and taken down there
// 60 frames on; meanwhile the line interrupt is on, which the normal
// terminal turns on only while it waits, so that it leaves it on for the
// label.
#include "label.h"

#include <fructus/display.h>

namespace terminal {
namespace {

constexpr unsigned SPRITE = 15, PATTERN = 13;
constexpr int X = 640 - 24 - 4, Y = 4;
constexpr uint8_t FRAMES = 60;

// D, K, S and U: a row a byte, the leftmost pixel bit 4.
const uint8_t LETTERS[4][7] = {
  {0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e},
  {0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11},
  {0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e},
  {0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e},
};
// US, UK, DK.
const uint8_t NAMES[3][2] = {{3, 2}, {3, 1}, {0, 1}};

uint8_t pending;                        // 1 + the layout to put up, or 0
uint8_t frames;                         // the frames it has left

}  // namespace

// Each pattern's rows straight to the pattern port, a word every 8 pixels:
// the box colour 1, a letter's pixels colour 2.
void label_setup() {
  static const uint8_t colours[2] = {DISPLAY_RGB(0, 1, 4), DISPLAY_RGB(5, 5, 5)};
  display_set_palette(DISPLAY_SPRITE_COLOUR(1), colours, 2);
  DISPLAY_PAT_ADDR = 64 * PATTERN;
  for (int l = 0; l < 3; l++) {
    for (int y = 0; y < 21; y++) {
      unsigned w = 0, gy = (unsigned) (y - 3) >> 1;
      for (int x = 0; x < 24; x++) {
        int c = x >= 12, lx = x - 1 - 12 * c;
        unsigned v = 1;
        if (gy < 7 && (unsigned) lx < 10 && LETTERS[NAMES[l][c]][gy] >> (4 - (lx >> 1)) & 1) v = 2;
        w |= v << 2 * (x & 7);
        if ((x & 7) == 7) {
          DISPLAY_PAT_DATA = w;
          w = 0;
        }
      }
    }
    DISPLAY_PAT_DATA = 0;               // word 63, unused
  }
}

void label_layout(struct event *e, void *) {
  pending = 1 + ((const struct event_layout *) e->data)->layout;
  fructus_events.line[1] = LABEL_LINE;
  DISPLAY_LINE_IRQ_WORD = DISPLAY_LINE_IRQ_ON;
}

// The sprite's words as display_set_sprite writes them: put up, its place,
// pattern and colours; taken down, its colours 0 alone.
bool label_line() {
  if (pending) {
    DISPLAY_ATTR_ADDR = 4 * SPRITE;
    DISPLAY_ATTR_DATA = (X + 48) | (PATTERN + pending - 1) << 11;
    DISPLAY_ATTR_DATA = Y + 42;
    DISPLAY_ATTR_DATA = 1 | 2 << 4;
    pending = 0;
    frames = FRAMES;
    return false;
  }
  if (!frames || --frames) return false;
  DISPLAY_ATTR_ADDR = 4 * SPRITE + 2;
  DISPLAY_ATTR_DATA = 0;
  fructus_events.line[1] = EVENT_NO_LINE;
  return true;
}

}  // namespace terminal
