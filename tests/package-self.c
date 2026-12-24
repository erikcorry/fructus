/* package-self.c - a program that finds its own section and reads its storage.
   Run by tests/chooser-check.mjs, built twice with different ids.  */
#include <fructus/package.h>
#include <stdio.h>

#ifndef ID
#define ID 0x0123456789abcdef
#endif
#define PACKAGE_ID(n) FRUCTUS_PACKAGE_ID (n)
PACKAGE_ID (ID);

int
main (void)
{
  char word[8] = "none";
  int k = fructus_package_self ();
  if (k >= 0)
    fructus_flash_read (CHOOSER_STORAGE (k), word, sizeof word);
  printf ("section %d, storage %.8s\n", k, word);
  return 0;
}
