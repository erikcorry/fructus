// mouse-dump.cc - mouse.cc's reports, for terminal/check.mjs.
//
//   mouse-dump BYTES X Y BUTTONS WHEEL MODIFIERS [X Y BUTTONS WHEEL MODIFIERS ...]
//
// BYTES go to put() first, hex, or - for none: the modes to set.  Then each
// five numbers are a mouse event, and what it sends is written out.
#include "terminal.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>

void terminal::send(const char *s) { fputs(s, stdout); }
void terminal::bell() {}

int main(int argc, char **argv) {
  if (argc < 2 || (argc - 2) % 5) return 2;
  terminal::reset();
  if (strcmp(argv[1], "-") != 0)
    for (const char *p = argv[1]; p[0] && p[1]; p += 2) {
      char hex[3] = { p[0], p[1], 0 };
      terminal::put((uint8_t) strtoul(hex, nullptr, 16));
    }
  for (char **a = argv + 2; *a; a += 5) terminal::mouse(atoi(a[0]), atoi(a[1]), atoi(a[2]), atoi(a[3]), atoi(a[4]));
}
