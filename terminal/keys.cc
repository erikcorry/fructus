// keys.cc - a key pressed, as the bytes xterm sends the host for it.
//
// What the USB keyboard's driver gives, crt/events-usb.c's struct
// event_key: the key's HID usage, the modifiers, and its character in the
// layout's - US, UK or DK - with shift, AltGr and DK's dead keys heeded.
// What goes back is xterm's, with its defaults, for TERM=xterm-256color:
//
//   characters    as they are, in UTF-8; Enter CR, Backspace DEL, shift-Tab
//                 CSI Z
//   control       with a letter or @ [ \ ] ^ _ its C0 code, and xterm's
//                 others: space and 2 NUL, 3-7 ESC to US, 8 and ? DEL,
//                 / US; control-Backspace BS
//   alt           ESC before the key's bytes; meta's eighth bit is not here
//   arrows        CSI A-D, or SS3 A-D in cursor-key mode, CSI ? 1 h
//   Home, End     CSI H and F, or SS3 in cursor-key mode
//   Insert, Delete, Page Up, Page Down   CSI 2 ~, 3 ~, 5 ~, 6 ~
//   F1-F4         SS3 P-S
//   F5-F12        CSI 15 ~, 17-21 ~, 23 ~, 24 ~
//   the keypad    its characters, Enter CR: no application keypad, and
//                 Num Lock taken as on
//
// A function key, arrow or the like with shift, alt or control is xterm's
// CSI 1 ; m and the final, or CSI n ; m ~, m one more than shift 1, alt 2,
// control 4.  GUI does nothing, and the modifiers alone, Caps Lock and the
// keys with no sequence send nothing.
#include "terminal.h"

namespace terminal {

namespace {

constexpr uint8_t LEFT_CONTROL = 0x01, LEFT_SHIFT = 0x02, LEFT_ALT = 0x04;

// The usages with sequences, 0x3a F1 to 0x52 Up, as CSI's final, or a
// number for CSI n ~; SS3 for F1-F4, and in cursor-key mode for the rest
// of the letters.
struct Sequence {
  char final;
  uint8_t number;
};
constexpr Sequence SEQUENCES[0x53 - 0x3a] = {
  { 'P', 0 }, { 'Q', 0 }, { 'R', 0 }, { 'S', 0 },          // F1-F4
  { '~', 15 }, { '~', 17 }, { '~', 18 }, { '~', 19 },      // F5-F8
  { '~', 20 }, { '~', 21 }, { '~', 23 }, { '~', 24 },      // F9-F12
  {}, {}, {},                                              // Print Screen, Scroll Lock, Pause
  { '~', 2 }, { 'H', 0 }, { '~', 5 },                      // Insert, Home, Page Up
  { '~', 3 }, { 'F', 0 }, { '~', 6 },                      // Delete, End, Page Down
  { 'C', 0 }, { 'D', 0 }, { 'B', 0 }, { 'A', 0 },          // Right, Left, Down, Up
};

// Keypad usages 0x54 to 0x63: / * - + Enter 1-9 0 .
constexpr char KEYPAD[] = "/*-+\r1234567890.";

char *decimal(char *p, unsigned n) {
  if (n >= 10) p = decimal(p, n / 10);
  *p++ = '0' + n % 10;
  return p;
}

// The control character for c with control held, or -1 for none.
int control(char c) {
  if (c >= 'a' && c <= 'z') return c - 'a' + 1;
  if (c >= '@' && c <= '_') return c & 0x1f;
  if (c == ' ' || c == '2') return 0;
  if (c >= '3' && c <= '7') return c - '3' + 0x1b;
  if (c == '8' || c == '?') return 0x7f;
  if (c == '/') return 0x1f;
  return -1;
}

}  // namespace

int key(uint8_t usage, uint8_t modifiers, uint16_t ch, char *out) {
  bool shift = modifiers & (LEFT_SHIFT << 4 | LEFT_SHIFT);
  bool alt = modifiers & (LEFT_ALT << 4 | LEFT_ALT);
  bool ctrl = modifiers & (LEFT_CONTROL << 4 | LEFT_CONTROL);
  char *p = out;
  if (usage >= 0x3a && usage <= 0x52) {
    Sequence s = SEQUENCES[usage - 0x3a];
    if (!s.final) return 0;
    int m = 1 + shift + 2 * alt + 4 * ctrl;
    *p++ = '\033';
    if (m == 1 && !s.number && (usage <= 0x3d || cursor_keys)) {
      *p++ = 'O';
    } else {
      *p++ = '[';
      if (s.number) p = decimal(p, s.number);
      else if (m > 1) *p++ = '1';
      if (m > 1) {
        *p++ = ';';
        p = decimal(p, m);
      }
    }
    *p++ = s.final;
    return p - out;
  }
  if (usage >= 0x54 && usage <= 0x63) ch = KEYPAD[usage - 0x54];
  if (!ch) return 0;
  if (alt) *p++ = '\033';
  if (ch >= 0x80) {
    if (ch >= 0x800) {
      *p++ = 0xe0 | ch >> 12;
      *p++ = 0x80 | (ch >> 6 & 0x3f);
    } else {
      *p++ = 0xc0 | ch >> 6;
    }
    *p++ = 0x80 | (ch & 0x3f);
    return p - out;
  }
  int c = ch;
  if (ch == '\n') c = '\r';
  else if (ch == '\b') c = ctrl ? '\b' : 0x7f;
  else if (ch == '\t' && shift) {
    *p++ = '\033';
    *p++ = '[';
    c = 'Z';
  } else if (ctrl && control(ch) >= 0) c = control(ch);
  *p++ = c;
  return p - out;
}

}  // namespace terminal
