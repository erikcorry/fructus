/* updater.c - Model B's updater: packages into the flash, from a PC, by DFU.

   Runs on b-updater, whose USB-C is rtl/usbfs.sv as a device.  The plan is
   ideas/updater.md.  On the PC, with N the flash's section:

     dfu-util -l                          what is in each
     dfu-util -a N -D package.pkg         install, instead of what was there
     dfu-util -a N -D empty.pkg           wipe: 4 KB of 0xff

   A PACKAGE is a section from its start, fructus/chooser.h: the descriptor and
   what follows it, as much as there is.  Installing one erases the whole
   section, so that afterwards it holds the file and nothing else.

   A PROGRAM OVER ONE OF THE SAME NAME KEEPS THE STORAGE, saves and all: what
   the file has of storage replaces the 4 KB sectors it covers, and the rest
   stays.  What an older version left there is the program's to cope with.
   The name is looked at with no regard to the magic number, so that an
   install broken off and tried again keeps it too, unless it was broken
   off in the moment between the descriptor's erase and its writing.

   HALF A PACKAGE IS NONE.  The old magic number is written over before
   the erases, and the new one is written last, after every page has been
   read back.  So a cable pulled at any moment leaves the old package, the new
   one or an empty section.

   TWO BLOCKS of 4 KB: one arrives while the flash is busy with the other.
   port () and work () each do a little and return, and the PC is
   told to ask again later only when both blocks are full.

   SECTIONS 0 - 3 are what it takes to get here, so they are written only with
   J11's pins 1-2 fitted, and in two steps, as the cable that brings the file
   is the board's power too.  The file goes into the last empty section, with
   no magic number, is read back and must be all there; and then it is copied
   into place, which the PC can neither stop nor spoil.  Only the power can,
   for the second or so that it takes.  The file must be the one for its
   section: check_critical.  Section 0's is a package like the others,
   and of it only the bitstream is copied, to follow the boot header, which is
   put back as it was.  The flash's guard is lifted for the copy alone.

   THE SCREEN, updater/screen.cc, is drawn a row at a time between the rest.
   A copy into place waits until it says not to unplug the board.  */
#include <string.h>
#include <fructus/chooser.h>
#include <fructus/jumpers.h>
#include <fructus/spi.h>
#include <fructus/usbdev.h>
#include "screen.h"

#define BLOCK 4096
#define PAGE  FRUCTUS_FLASH_PAGE

/* --- DFU 1.1's numbers --------------------------------------------------------- */

enum { DETACH, DNLOAD, UPLOAD, GETSTATUS, CLRSTATUS, GETSTATE, ABORT };

enum { DFU_IDLE = 2, DNLOAD_SYNC, DNBUSY, DNLOAD_IDLE, MANIFEST_SYNC, MANIFEST,
       DFU_ERROR = 10 };

static uint8_t state = DFU_IDLE, error;
static uint8_t section;                 /* the alt setting */
static uint8_t busy;                    /* with a file, as the screen has it */

static uint8_t here (void);

static void
fail (uint8_t why)
{
  state = DFU_ERROR;
  error = why;
  busy = 0;
  screen_say (SCREEN_FAILED, here (), why);
}

/* --- the first four sections ---------------------------------------------------- */

#define CRITICAL       (CHOOSER_CRITICAL / CHOOSER_SECTION_SIZE)
#define BITSTREAM_SIZE 104090ul         /* icepack's, always, for the UP5K */
#define BOOT_HEADER    160              /* icemulti's: five records of 32 */

static uint8_t boot_header[BOOT_HEADER];

/* As tools/flash-image.mjs has it: a record's magic number, and the power-on
   record and bitstream 0's both saying that it follows the header.  */
static int
good_boot_header (void)
{
  static const uint8_t record[4] = { 0x7e, 0xaa, 0x99, 0x7e }, after[3] = { 0, 0, BOOT_HEADER };
  return !memcmp (boot_header, record, 4) && !memcmp (boot_header + 9, after, 3)
         && !memcmp (boot_header + 32, record, 4) && !memcmp (boot_header + 41, after, 3);
}

static int
may_write_critical (void)
{
  return fructus_jumpers () & FRUCTUS_JUMPER_SLOT0;
}

/* --- the flash's side ----------------------------------------------------------- */

static struct block {
  uint16_t n;                           /* bytes, or 0 for free */
  uint8_t data[BLOCK + 64];             /* room for a packet too many */
} blocks[2];
static uint8_t filling, emptying;       /* which of them */

/* What work () does next, once the flash is no longer busy.  Before PAGES the
   waits are for erases.  */
static enum { REST, FORGET, ERASE_LOW, ERASE_HIGH, ERASE_LAST, BLANK, PAGES, FINISHED } step;
static uint32_t base;                   /* the section's address */
static uint32_t at;                     /* and the emptying block's in it */
static uint16_t page;                   /* the page's in the block */
static uint8_t programmed;              /* it is, and not yet read back */
static uint8_t wiping, all_here;
static uint8_t keeping;                 /* the storage */
static uint8_t critical;                /* the section is, so base is a spare one's */
static uint8_t copying;                 /* from the spare one, into place */
static uint8_t tries;                   /* left, for the copy */
static uint32_t source, size;           /* and what it copies */
static uint8_t target;                  /* to this section */
static uint8_t erased;                  /* the emptying block's sector is, of storage kept */
#define STORAGE (CHOOSER_STORAGE (0))   /* where in a section it starts */

/* The section the file is for, whatever the PC has picked during a copy.  */
static uint8_t
here (void)
{
  return critical ? target : section;
}

static void
erase_64k (uint32_t addr)
{
  fructus_flash_write_enable ();
  fructus_flash_command (0xd8, addr);
  fructus_spi_select (0);
}

static int
flash_holds (uint32_t addr, const uint8_t *want, uint16_t n)
{
  uint8_t have[PAGE];
  fructus_flash_read (addr, have, n);
  return !memcmp (have, want, n);
}

static void
copy_begin (void)
{
  fructus_flash_guard (FRUCTUS_FLASH_GUARD_NONE);
  copying = 1;
  base = CHOOSER_SECTION (target);
  at = programmed = 0;
  keeping = target >= CHOOSER_HOME;     /* the chooser's and our own storage */
  step = FORGET;
  screen_say (SCREEN_COPYING, target, OK);
}

static void
copy_end (void)
{
  copying = 0;
  fructus_flash_guard (FRUCTUS_FLASH_GUARD_512K);
}

static void
give_up (uint8_t why)
{
  if (copying && --tries)               /* better than what it leaves */
    {
      copy_begin ();
      return;
    }
  if (copying)
    {
      copy_end ();
      screen_damaged (target);
    }
  step = REST;
  fail (why);
}

/* The flash has it all.  */
static void
finish (void)
{
  if (copying)
    copy_end ();
  step = REST;
  busy = 0;
  screen_say (wiping ? SCREEN_WIPED : SCREEN_INSTALLED, here (), OK);
}

/* The copy's next page, by way of the first block, which is free by now.  */
static void
copy_page (void)
{
  uint8_t *p = blocks[0].data;
  uint16_t n = size - at < PAGE ? size - at : PAGE;
  if (programmed)
    {
      programmed = 0;
      if (flash_holds (base + at, p, n))
        {
          at += n;
          screen_progress (at, size);
        }
      else
        give_up (NOT_VERIFIED);
      return;
    }
  if (target)
    fructus_flash_read (source + at, p, n);
  else if (at)
    fructus_flash_read (source + at - BOOT_HEADER, p, n);
  else
    {
      memcpy (p, boot_header, BOOT_HEADER);
      fructus_flash_read (source, p + BOOT_HEADER, PAGE - BOOT_HEADER);
    }
  fructus_flash_program_begin (base + at, p, n);
  programmed = 1;
}

/* The download's next page, or what follows the last.  */
static void
download_page (void)
{
  struct block *b = &blocks[emptying];
  uint16_t n = b->n - page < PAGE ? b->n - page : PAGE;
  if (programmed)
    {
      programmed = 0;
      if (!flash_holds (base + at + page, b->data + page, n))
        {
          give_up (NOT_VERIFIED);
          return;
        }
      page += n;
      if (page == b->n)
        {
          at += page;
          page = b->n = erased = 0;
          emptying ^= 1;
        }
    }
  else if (b->n && keeping && at >= STORAGE && !erased)
    {
      fructus_flash_erase_begin (base + at);
      erased = 1;
    }
  else if (b->n)
    {
      fructus_flash_program_begin (base + at + page, b->data + page, n);
      programmed = 1;
    }
  else if (all_here && critical)
    {
      if (!tries)                       /* say so first, and then do it */
        screen_say (SCREEN_COPYING, target, OK);
      else if (screen_is_up ())
        copy_begin ();
      tries = 3;
    }
  else if (all_here)
    {
      fructus_flash_program_begin (base, CHOOSER_MAGIC, 8);
      step = FINISHED;
    }
}

static void
work (void)
{
  static const uint8_t zeros[8] = { 0 }, ones[8] = { 255, 255, 255, 255, 255, 255, 255, 255 };
  if (step == REST || fructus_flash_status () & FRUCTUS_FLASH_BUSY)
    return;
  switch (step)
    {
    case FORGET:
      fructus_flash_program_begin (base, zeros, 8);
      step = ERASE_LOW;
      break;
    case ERASE_LOW:
      erase_64k (base);
      step = ERASE_HIGH;
      break;
    case ERASE_HIGH:
      if (keeping)                      /* the image's last 8 KB */
        fructus_flash_erase_begin (base + STORAGE - 0x2000);
      else
        erase_64k (base + 0x10000);
      step = keeping ? ERASE_LAST : BLANK;
      break;
    case ERASE_LAST:
      fructus_flash_erase_begin (base + STORAGE - 0x1000);
      step = BLANK;
      break;
    case BLANK:
      if (!flash_holds (base, ones, 8))
        give_up (NOT_ERASED);
      else if (wiping)
        finish ();
      else
        step = PAGES;
      break;
    case PAGES:
      if (!copying)
        download_page ();
      else if (at < size)
        copy_page ();
      else if (target)
        {
          fructus_flash_program_begin (base, CHOOSER_MAGIC, 8);
          step = FINISHED;
        }
      else                              /* section 0 has no magic number */
        finish ();
      break;
    case FINISHED:
      if (!flash_holds (base, (const uint8_t *) CHOOSER_MAGIC, 8))
        give_up (NOT_VERIFIED);
      else
        finish ();
      break;
    case REST:
      break;
    }
}

/* --- a download ----------------------------------------------------------------- */

static uint32_t length;                 /* the file's, so far */
static uint16_t next_block;             /* the number the PC should give it */
static uint8_t bitstream;               /* it is one */

/* Forget the download, wherever it was.  A section half written stays so: it
   has no magic number.  A copy into place goes on, whatever the PC does.  */
static void
drop (void)
{
  if (copying)
    {
      state = MANIFEST;
      return;
    }
  if (busy)
    screen_say (SCREEN_STOPPED, here (), OK);
  busy = 0;
  step = REST;
  state = DFU_IDLE;
  error = OK;
  length = next_block = at = page = 0;
  blocks[0].n = blocks[1].n = 0;
  filling = emptying = programmed = wiping = all_here = keeping = erased = critical = tries = 0;
}

static int
is_blank (const uint8_t *p, uint16_t n)
{
  while (n--)
    if (*p++ != 0xff)
      return 0;
  return 1;
}

#define SAME_PLACE(f) \
  typedef char f##_at[__builtin_offsetof (struct chooser_entry, f) == __builtin_offsetof (struct head, f) ? 1 : -1] \
    __attribute__ ((unused))
SAME_PLACE (kind);
SAME_PLACE (name);
SAME_PLACE (version_text);

static void
read_head (uint8_t k, struct head *h)
{
  fructus_flash_wait ();                /* it answers nothing while it is busy */
  fructus_flash_read (CHOOSER_ENTRY (k), h, sizeof *h);
}

/* Whether the section has a program of this one's name, or had until an
   install was broken off.  */
static int
same_program (const struct chooser_entry *e)
{
  struct head h;
  read_head (section, &h);
  return e->kind == CHOOSER_PROGRAM && h.kind == CHOOSER_PROGRAM
         && !memcmp (h.name, e->name, sizeof h.name);
}

/* Whether it is the one package that a section of the first four may have, by
   its descriptor; and where to put it for now.  */
static uint8_t
check_critical (const struct chooser_entry *e)
{
  static const struct { uint8_t kind; char bitstream[CHOOSER_NAME]; } want[CRITICAL] = {
    { CHOOSER_BITSTREAM, "b-chooser" }, { CHOOSER_BITSTREAM, CHOOSER_UPDATER },
    { CHOOSER_DATA, "" }, { CHOOSER_PROGRAM, CHOOSER_UPDATER } };
  if (e->kind != want[section].kind || memcmp (e->bitstream, want[section].bitstream, CHOOSER_NAME)
      || (section == CHOOSER_HOME && memcmp (e->name[0], "Chooser  ", CHOOSER_FIELD))
      || (section == 0 && !good_boot_header ()))
    return NOT_FOR_HERE;
  for (uint8_t k = CHOOSER_SECTIONS - 1; k >= CRITICAL; k--)
    {
      struct head h;
      read_head (k, &h);
      if (memcmp (h.magic, CHOOSER_MAGIC, 8))
        {
          base = CHOOSER_SECTION (k);
          target = section;
          critical = 1;
          return OK;
        }
    }
  return NO_ROOM;
}

/* The first block says what the file is, before the flash is touched.  */
static uint8_t
look (const uint8_t *p, uint16_t n)
{
  const struct chooser_entry *e = (const struct chooser_entry *) p;
  if (section < CRITICAL && !may_write_critical ())
    return MAY_NOT_WRITE;
  if (n != BLOCK)
    return NOT_A_PACKAGE;
  base = CHOOSER_SECTION (section);     /* for a critical one, until check_critical */
  if (is_blank (p, n) && section < CRITICAL)
    return MAY_NOT_WRITE;               /* replaced, never wiped */
  if (is_blank (p, n))
    {
      wiping = 1;
      return OK;
    }
  bitstream = e->kind == CHOOSER_BITSTREAM;
  if (memcmp (e->magic, CHOOSER_MAGIC, 8) || e->version != CHOOSER_VERSION
      || e->kind < CHOOSER_PROGRAM || e->kind > CHOOSER_BITSTREAM)
    return NOT_A_PACKAGE;
  if (section < CRITICAL)
    return check_critical (e);
  /* The boot header has the bitstreams' addresses, below CHOOSER_FIRST.  */
  if ((e->kind == CHOOSER_BITSTREAM) != (section < CHOOSER_FIRST))
    return NOT_FOR_HERE;
  keeping = same_program (e);
  return OK;
}

/* The filling block has its n bytes.  If the one before it failed
   meanwhile, the PC hears of that when it asks.  */
static void
block_here (uint16_t n)
{
  struct block *b = &blocks[filling];
  if (state == DFU_ERROR)
    return;
  state = DNLOAD_SYNC;
  if (!length)
    {
      uint8_t why = look (b->data, n);
      if (why)
        {
          fail (why);
          return;
        }
      busy = 1;
      if (!wiping)
        {
          screen_file (((const struct chooser_entry *) b->data)->name);
          screen_say (SCREEN_RECEIVING, section, OK);
          memset (b->data, 0xff, 8);    /* the magic number, for later */
          step = FORGET;
        }
    }
  else if (wiping || length % BLOCK)    /* only the last may be short */
    {
      give_up (NOT_A_PACKAGE);
      return;
    }
  else if (length + n > CHOOSER_SECTION_SIZE)
    {
      give_up (TOO_LONG);
      return;
    }
  /* A bitstream starts as icepack's do.  */
  if (length == CHOOSER_ENTRY_SIZE && bitstream)
    {
      static const uint8_t start[8] = { 0xff, 0, 0, 0xff, 0x7e, 0xaa, 0x99, 0x7e };
      if (n < 8 || memcmp (b->data, start, 8))
        {
          give_up (NOT_A_PACKAGE);
          return;
        }
    }
  length += n;
  screen_progress (length, CHOOSER_SECTION_SIZE);
  next_block++;
  if (!wiping)
    {
      b->n = n;
      filling ^= 1;
    }
}

/* The PC has sent it all.  */
static void
file_here (void)
{
  if (wiping)
    {
      step = FORGET;
      screen_say (SCREEN_WIPING, section, OK);
    }
  else if (length <= CHOOSER_ENTRY_SIZE)
    {
      give_up (TOO_SHORT);
      return;
    }
  else if (critical)
    {
      /* All of it and no more: a bitstream, or a program's 64 KB.  */
      uint32_t whole = CHOOSER_ENTRY_SIZE + (bitstream ? BITSTREAM_SIZE : 0x10000ul);
      if (length != whole)
        {
          give_up (length < whole ? TOO_SHORT : TOO_LONG);
          return;
        }
      if (!may_write_critical ())
        {
          give_up (MAY_NOT_WRITE);
          return;
        }
      source = base;
      size = whole;
      if (!target)                      /* the header for the descriptor */
        {
          source += CHOOSER_ENTRY_SIZE;
          size += BOOT_HEADER - CHOOSER_ENTRY_SIZE;
        }
    }
  all_here = 1;
  state = MANIFEST_SYNC;
}

/* --- what the PC reads ---------------------------------------------------------- */

#define ALTS     CHOOSER_SECTIONS
#define CONFIG   (9 + 9 * ALTS + 9)
#define NO_ROOM_STRING 3
#define SECTION_NAME 4                  /* section 0's string */

/* 1209:fc75, from pid.codes, is this updater's and no other device's; "FCTS".
   tools/package.mjs's files say that they are for it.  */
static const uint8_t device[18] = { 18, 1, 0, 2, 0, 0, 0, 64, 0x09, 0x12, 0x75, 0xfc, 0, 1, 1, 2, 0, 1 };

static uint8_t reply[CONFIG];

static unsigned
config (void)
{
  static const uint8_t head[9] = { 9, 2, CONFIG & 255, CONFIG >> 8, 1, 1, 0, 0x80, 250 };
  /* Downloads only, and it is there afterwards for the next.  */
  static const uint8_t dfu[9] = { 9, 0x21, 0x05, 0, 0, BLOCK & 255, BLOCK >> 8, 0x10, 0x01 };
  uint8_t *p = reply;
  memcpy (p, head, 9);
  p += 9;
  for (uint8_t k = 0; k < ALTS; k++, p += 9)
    {
      static const uint8_t interface[9] = { 9, 4, 0, 0, 0, 0xfe, 1, 2, 0 };
      memcpy (p, interface, 9);
      p[3] = k;
      p[8] = SECTION_NAME + k;
    }
  memcpy (p, dfu, 9);
  return CONFIG;
}

static uint8_t *
put (uint8_t *p, const char *s, uint8_t n)
{
  for (; n && *s; n--, s++)
    {
      *p++ = *s;
      *p++ = 0;
    }
  return p;
}

/* A field of a descriptor, without the padding, and a space before it.  */
static uint8_t *
put_field (uint8_t *p, const char *s)
{
  uint8_t n = CHOOSER_FIELD;
  while (n && (s[n - 1] == ' ' || !s[n - 1]))
    n--;
  return n ? put (put (p, " ", 1), s, n) : p;
}

/* "7: Teletext viewer", as the flash has it now.  */
static uint8_t *
section_name (uint8_t *p, uint8_t k)
{
  struct head e;
  char digits[2] = { (char) ('0' + k / 10), (char) ('0' + k % 10) };
  p = put (p, digits + (k < 10), 1 + (k >= 10));
  p = put (p, ":", 1);
  if (!k)                               /* it has no descriptor */
    return put (p, " Chooser's bitstream", 255);
  read_head (k, &e);
  if (memcmp (e.magic, CHOOSER_MAGIC, 8))
    return put (p, " empty", 255);
  return put_field (put_field (p, e.name[0]), e.name[1]);
}

static unsigned
string (uint8_t k)
{
  uint8_t *p = reply + 2;
  if (k == 0)
    {
      *p++ = 0x09;                      /* US English */
      *p++ = 0x04;
    }
  else if (k == 1)
    p = put (p, "Fructus", 255);
  else if (k == 2)
    p = put (p, "Fructus Model B updater", 255);
  else if (k == NO_ROOM_STRING)
    p = put (p, "No empty section to receive it in", 255);
  else if (k >= SECTION_NAME && k < SECTION_NAME + ALTS)
    p = section_name (p, k - SECTION_NAME);
  else
    return 0;
  reply[0] = p - reply;
  reply[1] = 3;
  return p - reply;
}

/* Where the download is, and how long the PC should wait to ask again.  */
static unsigned
get_status (void)
{
  uint8_t ms = 0;
  if (state == DNLOAD_SYNC || state == DNBUSY)
    state = blocks[filling].n ? DNBUSY : DNLOAD_IDLE;
  else if (state == MANIFEST_SYNC || state == MANIFEST)
    {
      if (step == REST)
        drop ();
      else
        state = MANIFEST;
    }
  if (state == DNBUSY || state == MANIFEST)
    ms = step < PAGES ? 50 : 5;
  memset (reply, 0, 6);
  reply[0] = error;
  reply[1] = ms;
  reply[4] = state;
  reply[5] = error == NO_ROOM ? NO_ROOM_STRING : 0;
  return 6;
}

/* --- endpoint 0 ----------------------------------------------------------------- */

static uint8_t setup[64];               /* as big as any packet that could come */
static const uint8_t *from;             /* data to send */
static uint16_t left;                   /* of it */
static uint16_t wanted, got;            /* of a block: still to come, and here */
static uint8_t pid;                     /* the next packet's */
static uint8_t zlp;                     /* a short packet is still owed */
static uint8_t pending;                 /* an address, once the status is sent */
static uint8_t configured;

#define FLIP (FRUCTUS_USB_DATA0 ^ FRUCTUS_USB_DATA1)

static void
more (void)
{
  uint8_t n = left < 64 ? left : 64;
  fructus_usbdev_send (pid, from, n);
  pid ^= FLIP;
  from += n;
  left -= n;
  zlp = zlp && n == 64;
}

static void
answer (const uint8_t *p, unsigned n)
{
  unsigned asked = setup[6] | setup[7] << 8;
  if (!n)
    {
      fructus_usbdev_stall ();
      return;
    }
  from = p;
  left = n < asked ? n : asked;
  zlp = n < asked;
  more ();
}

static void
done (void)
{
  fructus_usbdev_send (FRUCTUS_USB_DATA1, 0, 0);
}

static void
refuse (void)
{
  if (state != DFU_ERROR && !copying)
    give_up (UNEXPECTED);
  fructus_usbdev_stall ();
}

static void
request (void)
{
  uint16_t what = setup[0] << 8 | setup[1], value = setup[2] | setup[3] << 8;
  uint16_t n = setup[6] | setup[7] << 8;
  left = wanted = zlp = pending = 0;
  pid = FRUCTUS_USB_DATA1;
  switch (what)
    {
    case 0x8006:                        /* GET_DESCRIPTOR */
      if (setup[3] == 1)
        answer (device, sizeof device);
      else if (setup[3] == 2)
        answer (reply, config ());
      else
        answer (reply, setup[3] == 3 ? string (setup[2]) : 0);
      break;
    case 0x0005:                        /* SET_ADDRESS */
      pending = setup[2];
      done ();
      break;
    case 0x0009:                        /* SET_CONFIGURATION */
      if (value > 1)
        {
          fructus_usbdev_stall ();
          break;
        }
      configured = value;
      drop ();
      section = 0;
      done ();
      break;
    case 0x8008:                        /* GET_CONFIGURATION */
      answer (&configured, 1);
      break;
    case 0x010b:                        /* SET_INTERFACE: a section */
      if (value >= ALTS || setup[4])
        {
          fructus_usbdev_stall ();
          break;
        }
      drop ();
      section = value;
      done ();
      break;
    case 0x810a:                        /* GET_INTERFACE */
      answer (&section, 1);
      break;
    case 0x8000:                        /* GET_STATUS: nothing to say */
    case 0x8100:
    case 0x8200:
      reply[0] = reply[1] = 0;
      answer (reply, 2);
      break;

    case 0x2100 | DNLOAD:
      if (state != DFU_IDLE && state != DNLOAD_IDLE)
        refuse ();
      else if (n)
        {
          if (n > BLOCK || value != next_block)
            {
              refuse ();
              break;
            }
          wanted = n;
          got = 0;
        }
      else if (state == DFU_IDLE)
        refuse ();
      else
        {
          file_here ();
          done ();
        }
      break;
    case 0xa100 | GETSTATUS:
      answer (reply, get_status ());
      break;
    case 0xa100 | GETSTATE:
      answer (&state, 1);
      break;
    case 0x2100 | CLRSTATUS:
    case 0x2100 | ABORT:
      drop ();
      done ();
      break;
    default:
      fructus_usbdev_stall ();
    }
}

static void
port (void)
{
  uint8_t s = fructus_usb_status (), n;
  if (s & FRUCTUS_USBDEV_RESET)
    {
      fructus_usbdev_settings (__usb_ctrl & 0x0f, 0);
      fructus_usb_clear (FRUCTUS_USBDEV_RESET | FRUCTUS_USBDEV_SENT);
      left = wanted = zlp = pending = configured = 0;
      drop ();
      section = 0;
    }
  else if (s & FRUCTUS_USBDEV_SENT)
    {
      fructus_usb_clear (FRUCTUS_USBDEV_SENT);
      if (pending)
        {
          fructus_usbdev_settings (__usb_ctrl & 0x0f, pending);
          pending = 0;
        }
      else if (left || zlp)
        more ();
    }
  else if (s & FRUCTUS_USBDEV_SETUP)
    {
      if (fructus_usbdev_receive (FRUCTUS_USBDEV_SETUP, setup, &n))
        request ();
    }
  else if (s & FRUCTUS_USBDEV_OUT)
    {
      static uint8_t unwanted[64];
      uint8_t p = fructus_usbdev_receive (FRUCTUS_USBDEV_OUT,
                                          wanted ? blocks[filling].data + got : unwanted, &n);
      if (!wanted || p != pid)
        return;                         /* a status, or the last packet again */
      if (n != (wanted < 64 ? wanted : 64))
        {
          wanted = 0;
          refuse ();
          return;
        }
      pid ^= FLIP;
      got += n;
      wanted -= n;
      if (!wanted)
        {
          block_here (got);
          done ();
        }
    }
}

int
main (void)
{
  /* The guard, for a flash fresh from the clip.  */
  if ((fructus_flash_status () & FRUCTUS_FLASH_GUARD_BITS) != FRUCTUS_FLASH_GUARD_512K)
    fructus_flash_save_guard (FRUCTUS_FLASH_GUARD_512K);
  fructus_flash_read (0, boot_header, BOOT_HEADER);
  screen_start ();
  fructus_usbdev_settings (FRUCTUS_USBDEV_ATTACH, 0);
  for (;;)
    {
      port ();
      work ();
      screen_work (step == REST && !(fructus_flash_status () & FRUCTUS_FLASH_BUSY));
    }
}
