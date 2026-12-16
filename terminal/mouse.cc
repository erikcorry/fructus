// mouse.cc - the mouse's buttons, wheel and movement, as xterm tells the
// host of them.
//
// THE HOST ASKS with one of three modes, and gets a report of
//
//   ? 1000    buttons pressed and released, and the wheel
//   ? 1002    those, and the mouse moved to another cell with a button down
//   ? 1003    those, and moved to another cell at all
//
// the last set being the one in force, and any of them reset being none.
//
// A REPORT has a code b - the button: 0 left, 1 middle, 2 right, 3 none, 128
// and 129 the side ones, 64 and 65 the wheel turned away and back a notch;
// + 32 if the mouse moved; + 4 with shift, 8 with alt, 16 with control - and
// the cell, from 1.  With ? 1006, which every program now sets:
//
//   CSI < b ; x ; y M      and m for M when the button is released
//
// and without, CSI M and three bytes, b, x and y each with 32 added, where a
// release is button 3, whichever it was.  Our 128 columns fit in that.
//
// THE WHEEL WITH NO MODE ON is arrow keys on the alternate screen, WHEEL_LINES
// a notch, so that less and man, which ask for nothing, scroll.  On the
// primary one there is nothing to scroll back to.
#include "terminal.h"

namespace terminal {

uint8_t mouse_tracking;
bool mouse_sgr;

namespace {

constexpr int WHEEL_LINES = 3;
constexpr uint8_t MOVED = 32, NONE = 3, WHEEL = 64;
// The driver's buttons, from bit 0: left, right, middle, and the side ones.
constexpr int BUTTONS = 5;
constexpr uint8_t CODES[BUTTONS] = { 0, 2, 1, 128, 129 };

uint8_t cell_x, cell_y, down;           // as of the last event

char *decimal(char *p, uint8_t n) {
  if (n >= 10) p = decimal(p, n / 10);
  *p++ = '0' + n % 10;
  return p;
}

void report(uint8_t b, uint8_t modifiers, bool release) {
  if (release && !mouse_sgr) b = NONE;
  if (modifiers & 0x22) b += 4;
  if (modifiers & 0x44) b += 8;
  if (modifiers & 0x11) b += 16;
  char s[16] = "\033[", *p = s + 2;
  if (mouse_sgr) {
    *p++ = '<';
    p = decimal(p, b);
    *p++ = ';';
    p = decimal(p, cell_x + 1);
    *p++ = ';';
    p = decimal(p, cell_y + 1);
    *p++ = release ? 'm' : 'M';
  } else {
    *p++ = 'M';
    *p++ = 32 + b;
    *p++ = 32 + cell_x + 1;
    *p++ = 32 + cell_y + 1;
  }
  *p = 0;
  send(s);
}

}  // namespace

// The movement first, with the buttons as they were, then the buttons where
// it ended, then the wheel.
void mouse(uint8_t x, uint8_t y, uint8_t buttons, int wheel, uint8_t modifiers) {
  buttons &= (1 << BUTTONS) - 1;
  bool moved = x != cell_x || y != cell_y;
  uint8_t was = down, changed = was ^ buttons;
  cell_x = x;
  cell_y = y;
  down = buttons;
  if (!mouse_tracking) {
    if (!alternate_shown) return;
    char b[8];
    b[key(wheel > 0 ? 0x52 : 0x51, 0, 0, b)] = 0;
    for (int n = WHEEL_LINES * (wheel < 0 ? -wheel : wheel); n; n--) send(b);
    return;
  }
  if (moved && (mouse_tracking == MOUSE_ALL || (mouse_tracking == MOUSE_DRAG && was))) {
    uint8_t b = NONE;
    for (int i = BUTTONS; i--;)
      if (was >> i & 1) b = CODES[i];
    report(b + MOVED, modifiers, false);
  }
  for (int i = 0; i < BUTTONS; i++)
    if (changed >> i & 1) report(CODES[i], modifiers, !(buttons >> i & 1));
  for (; wheel; wheel += wheel > 0 ? -1 : 1) report(wheel > 0 ? WHEEL : WHEEL + 1, modifiers, false);
}

}  // namespace terminal
