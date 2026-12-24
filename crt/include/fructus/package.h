/* fructus/package.h - a running program's own section of the flash.

   Programs are installed in any of the flash's 128 KB sections,
   fructus/chooser.h, and nothing tells one which it was started from.  So
   each build has a number of its own, 64 bits, the start of its git commit's
   hash as a rule: the program has it, its entry in the flash has it, and
   the program looks for the section whose entry matches.  Two versions of a
   program have two numbers, so both can be installed and each finds its own
   storage; two copies of one build are the same to it, and it finds the
   first.  A build of uncommitted changes has its commit's number too: give
   it another to install it beside the commit's.

     FRUCTUS_PACKAGE_ID (0x3dbbd1e2f0a94c17);     once, in one file, or from
                                                 the command line's -D
     int k = fructus_package_self ();
     if (k >= 0)
       fructus_flash_read (CHOOSER_STORAGE (k), font, sizeof font);

   tools/chooser-entry.mjs takes the number from the program's image, by the
   tag before it, so the entry's is the same.  A package of data is found
   the same way, by its own: fructus_package_find.  */
#ifndef _FRUCTUS_PACKAGE_H
#define _FRUCTUS_PACKAGE_H

#include <string.h>
#include <fructus/chooser.h>
#include <fructus/spi.h>

#ifdef __cplusplus
extern "C" {
#endif

struct fructus_package_id {
  char    tag[8];
  uint8_t id[8];                        /* as the hash is written, first digits first */
};
extern const struct fructus_package_id __fructus_package_id;

#define FRUCTUS_PACKAGE_BYTE(n, k) (uint8_t) ((n##ull) >> (56 - 8 * (k)))
#define FRUCTUS_PACKAGE_ID(n) \
  extern const struct fructus_package_id __fructus_package_id = \
    { { 'F', 'R', 'P', 'K', 'G', 'I', 'D', 0x1a }, \
      { FRUCTUS_PACKAGE_BYTE (n, 0), FRUCTUS_PACKAGE_BYTE (n, 1), \
        FRUCTUS_PACKAGE_BYTE (n, 2), FRUCTUS_PACKAGE_BYTE (n, 3), \
        FRUCTUS_PACKAGE_BYTE (n, 4), FRUCTUS_PACKAGE_BYTE (n, 5), \
        FRUCTUS_PACKAGE_BYTE (n, 6), FRUCTUS_PACKAGE_BYTE (n, 7) } }

/* The first section whose package has this id, or -1.  */
static inline int
fructus_package_find (const uint8_t id[8])
{
  struct { char magic[8]; uint8_t id[8]; } head;
  for (int k = 0; k < CHOOSER_SECTIONS; k++)
    {
      fructus_flash_read (CHOOSER_ENTRY (k), &head, sizeof head);
      if (!memcmp (head.magic, CHOOSER_MAGIC, 8) && !memcmp (head.id, id, 8))
        return k;
    }
  return -1;
}

/* This program's.  -1 if it was not started from a package: loaded by the
   simulator, say.  */
static inline int
fructus_package_self (void)
{
  return fructus_package_find (__fructus_package_id.id);
}

#ifdef __cplusplus
}
#endif

#endif
