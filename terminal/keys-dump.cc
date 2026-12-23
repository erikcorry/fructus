// keys-dump.cc - keys.cc's bytes for a key, for terminal/check.mjs.
//
//   keys-dump BYTES USAGE MODIFIERS CH
//
// BYTES go to put() first, hex, or - for none: a mode to set.  Then the
// key, its three numbers hex, and what key() makes of it is written out.
#include "terminal.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>

void terminal::send(const char *) {}
void terminal::bell() {}

int main(int argc, char **argv) {
  if (argc != 5) return 2;
  terminal::reset();
  if (strcmp(argv[1], "-") != 0)
    for (const char *p = argv[1]; p[0] && p[1]; p += 2) {
      char hex[3] = { p[0], p[1], 0 };
      terminal::put((uint8_t) strtoul(hex, nullptr, 16));
    }
  char out[8];
  int n = terminal::key((uint8_t) strtoul(argv[2], nullptr, 16), (uint8_t) strtoul(argv[3], nullptr, 16),
                        (uint16_t) strtoul(argv[4], nullptr, 16), out);
  fwrite(out, 1, n, stdout);
}
