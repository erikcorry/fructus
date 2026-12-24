/* fructus/spi.h - the SPI port, and the flash on it.

   An option of the system's, rtl/spi.sv, built with FRUCTUS_SPI; [cpu.io]
   in isa/fructus.toml has the register map, and rtl/spi.sv's header the
   whole of how it behaves.  tools/fcc-run.mjs has the port too, with
   --flash FILE behind its flash select.

   A BYTE IS EIGHT CYCLES on the wire, at the system's clock, mode 0.  A store
   to __spi_data sends one and keeps the byte the device sends meanwhile; a
   load of it reads FRUCTUS_SPI_BUSY and that byte, through fructus/io.h's
   window.  With FRUCTUS_SPI_STREAM in the control register a load that
   finds the port idle sends 0xff too, so a block is read a load a byte:
   fructus_spi_read.

   THE FLASH IS ON ITS OWN PINS, which rtl/spiboot.sv has only while it boots;
   the header's three devices share its clock and data lines, each with a chip
   select of its own.  A write to __spi_ctrl ends any byte under way.

   The functions keep the mode's late bit set only while they load the data
   register, as fructus_io_load does, and so may be called with any mode, but
   not from an interrupt handler while another call is under way.  */
#ifndef _FRUCTUS_SPI_H
#define _FRUCTUS_SPI_H

#include <stdint.h>
#include <fructus/io.h>

#ifdef __cplusplus
extern "C" {
#endif

extern volatile uint16_t __spi_data;
extern volatile uint16_t __spi_ctrl;
extern volatile uint16_t __spi_boot;
extern volatile uint16_t __boot_record;   /* word 0: fructus_warm_boot's */

/* __spi_data, loaded: the byte received, and whether one is on the wire.  */
#define FRUCTUS_SPI_BUSY    0x8000

/* __spi_ctrl: the chip selects, 1 to select, and streaming.  */
#define FRUCTUS_SPI_FLASH   0x01      /* the flash's */
#define FRUCTUS_SPI_CS0     0x02      /* the header's, pin 38 */
#define FRUCTUS_SPI_CS1     0x04      /* the header's, pin 11 */
#define FRUCTUS_SPI_CS2     0x10      /* the header's, pin 9, the irq pin: keep
                                         __irq_pin_enable 0 */
#define FRUCTUS_SPI_STREAM  0x08      /* a load that finds the port idle sends 0xff */

/* Select the devices in `sel', FRUCTUS_SPI_FLASH and so on, or 0 for none.
   Deselecting is how a command to the flash ends.  */
static inline void
fructus_spi_select (unsigned sel)
{
  __spi_ctrl = sel;
}

/* Send `byte' and return the one the device sent meanwhile.  STREAM must be
   clear.  */
static inline uint8_t
fructus_spi_xfer (uint8_t byte)
{
  uint16_t v, m, a;
  __asm__ volatile ("mov\t%2, #0x480\n\t"
                    "ld\t%1, [%2]\n\t"      /* the mode, from its copy */
                    "or\t%0, %1, #8\n\t"
                    "st\t%0, [%2]\n\t"
                    "st8\t%4, [%3]\n\t"     /* sent */
                    "nop\n\t"
                    "nop\n"
                    "1:\tld\t%0, [%3]\n\t"  /* the fourth instruction on */
                    "br\tlt, %0, #0, 1b\n\t"
                    "st\t%1, [%2]"
                    : "=&r" (v), "=&r" (m), "=&r" (a)
                    : "r" (&__spi_data), "r" (byte)
                    : "memory");
  return (uint8_t) v;
}

/* Receive n bytes into buf from the devices in `sel', sending 0xff: a load
   and a store a byte, about ten cycles.  Leaves `sel' selected.  */
static inline void
fructus_spi_read (unsigned sel, void *buf, uint16_t n)
{
  uint8_t *p = (uint8_t *) buf, *e = p + n;
  uint16_t v, m, a;
  if (n == 0)
    return;
  __spi_ctrl = sel | FRUCTUS_SPI_STREAM;
  __asm__ volatile ("mov\t%3, #0x480\n\t"
                    "ld\t%2, [%3]\n\t"
                    "or\t%0, %2, #8\n\t"
                    "st\t%0, [%3]\n\t"
                    "mov\t%0, #0xff\n\t"
                    "st8\t%0, [%5]\n\t"     /* the first byte, by a store */
                    "nop\n"                   /* the first load the fourth on */
                    "1:\tld\t%0, [%5]\n\t"  /* each later one, by this load */
                    "br\tlt, %0, #0, 1b\n\t"
                    "st8\t%0, [%1]\n\t"
                    "add\t%1, %1, #1\n\t"
                    "br\tne, %1, %4, 1b\n\t"
                    "st\t%2, [%3]"
                    : "=&r" (v), "+r" (p), "=&r" (m), "=&r" (a)
                    : "r" (e), "r" (&__spi_data)
                    : "memory");
  __spi_ctrl = sel;                     /* and ends the byte the last load began */
}

/* --- the flash, a W25Q32JV or anything that speaks its commands --------------- */

#define FRUCTUS_FLASH_SIZE   0x400000ul       /* 4 MB */
#define FRUCTUS_FLASH_SECTOR 0x1000           /* erased at a time */
#define FRUCTUS_FLASH_PAGE   0x100            /* programmed at a time */

/* A command and its 24-bit address, with the flash selected.  */
static inline void
fructus_flash_command (uint8_t cmd, uint32_t addr)
{
  fructus_spi_select (FRUCTUS_SPI_FLASH);
  fructus_spi_xfer (cmd);
  fructus_spi_xfer ((uint8_t) (addr >> 16));
  fructus_spi_xfer ((uint8_t) (addr >> 8));
  fructus_spi_xfer ((uint8_t) addr);
}

/* Read n bytes at addr into buf.  */
static inline void
fructus_flash_read (uint32_t addr, void *buf, uint16_t n)
{
  fructus_flash_command (0x03, addr);
  fructus_spi_read (FRUCTUS_SPI_FLASH, buf, n);
  fructus_spi_select (0);
}

/* The JEDEC ID, manufacturer first: 0xef4016 for a W25Q32JV.  */
static inline uint32_t
fructus_flash_id (void)
{
  uint32_t id;
  fructus_spi_select (FRUCTUS_SPI_FLASH);
  fructus_spi_xfer (0x9f);
  id = (uint32_t) fructus_spi_xfer (0xff) << 16;
  id |= (uint16_t) fructus_spi_xfer (0xff) << 8;
  id |= fructus_spi_xfer (0xff);
  fructus_spi_select (0);
  return id;
}

/* Wait while the flash is erasing or programming: status register 1's
   BUSY.  */
static inline void
fructus_flash_wait (void)
{
  fructus_spi_select (FRUCTUS_SPI_FLASH);
  fructus_spi_xfer (0x05);
  while (fructus_spi_xfer (0xff) & 1)
    ;
  fructus_spi_select (0);
}

static inline void
fructus_flash_write_enable (void)
{
  fructus_spi_select (FRUCTUS_SPI_FLASH);
  fructus_spi_xfer (0x06);
  fructus_spi_select (0);
}

/* Status register 1: BUSY, and the protect bits as they are now.  */
#define FRUCTUS_FLASH_BUSY 1

static inline uint8_t
fructus_flash_status (void)
{
  uint8_t s;
  fructus_spi_select (FRUCTUS_SPI_FLASH);
  fructus_spi_xfer (0x05);
  s = fructus_spi_xfer (0xff);
  fructus_spi_select (0);
  return s;
}

/* THE GUARD.  The flash ignores an erase or a program that touches what
   its protect bits cover, and says nothing: read back what you wrote.  Of what
   they can cover, two are wanted here: nothing, and the lowest 512 KB, which
   is CHOOSER_CRITICAL in fructus/chooser.h.

   fructus_flash_guard sets them until the power goes, at which those saved
   in the flash are back; fructus_flash_save_guard sets the saved ones too, and
   waits, some 10 ms.  So the updater, which alone lifts the guard, does it
   with the first, and a power cut brings it back.  A soft or a warm boot does
   not, so the updater sets it again before it leaves.  */
#define FRUCTUS_FLASH_GUARD_NONE 0x00
#define FRUCTUS_FLASH_GUARD_512K 0x30   /* TB, and BP2 - 0 of 100 */
#define FRUCTUS_FLASH_GUARD_BITS 0x7c

static inline void
fructus_flash_write_status (uint8_t enable, uint8_t bits)
{
  fructus_spi_select (FRUCTUS_SPI_FLASH);
  fructus_spi_xfer (enable);
  fructus_spi_select (0);
  fructus_spi_select (FRUCTUS_SPI_FLASH);
  fructus_spi_xfer (0x01);
  fructus_spi_xfer (bits);
  fructus_spi_select (0);
}

static inline void
fructus_flash_guard (uint8_t bits)
{
  fructus_flash_write_status (0x50, bits);
}

static inline void
fructus_flash_save_guard (uint8_t bits)
{
  fructus_flash_write_status (0x06, bits);
  fructus_flash_wait ();
}

/* Start to erase the 4 KB sector holding addr to 0xff, 45 ms typically and
   400 at most.  The flash takes nothing but fructus_flash_status until it is
   no longer busy.  */
static inline void
fructus_flash_erase_begin (uint32_t addr)
{
  fructus_flash_write_enable ();
  fructus_flash_command (0x20, addr);
  fructus_spi_select (0);
}

/* The same, and wait.  */
static inline void
fructus_flash_erase_sector (uint32_t addr)
{
  fructus_flash_erase_begin (addr);
  fructus_flash_wait ();
}

/* Start to program n bytes from buf at addr, 0.4 ms typically and 3 at most.
   Programming only clears bits, so the bytes must have been erased; and the n
   bytes must lie in one 256-byte page, as past its end the flash wraps to the
   page's start.  */
static inline void
fructus_flash_program_begin (uint32_t addr, const void *buf, uint16_t n)
{
  const uint8_t *p = (const uint8_t *) buf;
  fructus_flash_write_enable ();
  fructus_flash_command (0x02, addr);
  while (n--)
    fructus_spi_xfer (*p++);
  fructus_spi_select (0);
}

/* The same, and wait.  */
static inline void
fructus_flash_program (uint32_t addr, const void *buf, uint16_t n)
{
  fructus_flash_program_begin (addr, buf, n);
  fructus_flash_wait ();
}

/* BOOT AGAIN, from the 64 KB at (page << 16) + 0x2000 of the flash: the processor and
   the devices are reset and the image loaded at 0, as rtl/spiboot.sv does at
   power-up.  0x04 is the power-on image, the chooser's; an entry's is
   CHOOSER_PAGE (k) in fructus/chooser.h.  The flash is deselected first,
   since spiboot's read command would otherwise go on from whatever command
   was under way.  The frame buffers keep what they show until the image
   draws its own.  Never returns: the store is the last thing the program
   does.  */
static inline void __attribute__ ((noreturn))
fructus_spi_boot (uint8_t page)
{
  __spi_ctrl = 0;
  __spi_boot = page;
  for (;;) ;
}

/* START ANOTHER BITSTREAM, 1 - 3, and in it the 64 KB at (page << 16) + 0x2000: what
   the chooser does for an entry whose `bitstream' is not 0.  SB_WARMBOOT
   reconfigures the FPGA, and the new bitstream's rtl/spiboot.sv, built
   WARM, reads the page from word 0, which survives in the processor's
   SPRAM: {~page, page}, the complement a check against what a cold SPRAM
   holds.  Without a good record it goes back to bitstream 0, the chooser.
   Only bitstream 0's builds have the warm boot: elsewhere the store is a
   soft boot of the page, in the bitstream running.  Word 0 is the
   program's own first word, which nothing runs again.  Never returns.  */
static inline void __attribute__ ((noreturn))
fructus_warm_boot (unsigned bitstream, uint8_t page)
{
  __spi_ctrl = 0;
  __boot_record = (uint16_t) ((uint8_t) ~page << 8 | page);
  __spi_boot = (uint16_t) ((bitstream & 3) << 8 | page);
  for (;;) ;
}

#ifdef __cplusplus
}
#endif

#endif
