/* flash-guard.c - the flash's guard and its times, through fructus/spi.h, for
   tests/flash-check.mjs.  Returns the first check that failed, or 0.  */
#include <fructus/spi.h>
#include <fructus/chooser.h>
#include <fructus/cycles.h>

static uint8_t
at (uint32_t a)
{
  uint8_t b;
  fructus_flash_read (a, &b, 1);
  return b;
}

/* Whether a sector's first byte, 0x5a in the image, can be changed.  */
static int
writable (uint32_t a)
{
  static const uint8_t b = 0x3c;
  fructus_flash_erase_sector (a);
  int erased = at (a) == 0xff;
  fructus_flash_program (a, &b, 1);
  return erased && at (a) == 0x3c ? 1 : !erased && at (a) != 0x3c ? 0 : -1;
}

int
main (void)
{
  const uint32_t last = CHOOSER_CRITICAL - FRUCTUS_FLASH_SECTOR;
  /* Started with --flash-guard.  */
  if ((fructus_flash_status () & FRUCTUS_FLASH_GUARD_BITS) != FRUCTUS_FLASH_GUARD_512K)
    return 1;
  if (writable (0) != 0 || writable (last) != 0 || writable (CHOOSER_CRITICAL) != 1)
    return 2;
  fructus_flash_guard (FRUCTUS_FLASH_GUARD_NONE);
  if ((fructus_flash_status () & FRUCTUS_FLASH_GUARD_BITS) || writable (last) != 1)
    return 3;
  fructus_flash_guard (FRUCTUS_FLASH_GUARD_512K);
  if (writable (last - FRUCTUS_FLASH_SECTOR) != 0)
    return 4;

  /* An erase begun leaves the program its 45 ms.  */
  uint32_t t = fructus_cycles ();
  fructus_flash_erase_begin (CHOOSER_CRITICAL);
  if (fructus_cycles () - t > 2000 || !(fructus_flash_status () & FRUCTUS_FLASH_BUSY))
    return 5;
  fructus_flash_wait ();
  t = fructus_cycles () - t;
  return t > 1100000 && t < 1170000 ? 0 : 6;
}
