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

   Not yet: sections 0 - 3, which are refused, and anything on the screen.  */
#include <string.h>
#include <fructus/chooser.h>
#include <fructus/spi.h>
#include <fructus/usbdev.h>

#define BLOCK 4096
#define PAGE  FRUCTUS_FLASH_PAGE

/* --- DFU 1.1's numbers --------------------------------------------------------- */

enum { DETACH, DNLOAD, UPLOAD, GETSTATUS, CLRSTATUS, GETSTATE, ABORT };

enum { DFU_IDLE = 2, DNLOAD_SYNC, DNBUSY, DNLOAD_IDLE, MANIFEST_SYNC, MANIFEST,
       DFU_ERROR = 10 };

/* What the PC is told went wrong; dfu-util has a sentence for each.  */
enum { OK = 0, NOT_FOR_HERE = 1, NOT_A_PACKAGE = 2, MAY_NOT_WRITE = 3, NOT_ERASED = 5,
       NOT_VERIFIED = 7, TOO_LONG = 8, TOO_SHORT = 9, UNEXPECTED = 15 };

static uint8_t state = DFU_IDLE, error;
static uint8_t section;                 /* the alt setting */

static void
fail (uint8_t why)
{
  state = DFU_ERROR;
  error = why;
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
static uint8_t erased;                  /* the emptying block's sector is, of storage kept */
#define STORAGE (CHOOSER_STORAGE (0))   /* where in a section it starts */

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
give_up (uint8_t why)
{
  step = REST;
  fail (why);
}

static void
work (void)
{
  static const uint8_t zeros[8], ones[8] = { 255, 255, 255, 255, 255, 255, 255, 255 };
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
      else
        step = wiping ? REST : PAGES;
      break;
    case PAGES:
      {
        struct block *b = &blocks[emptying];
        uint16_t n = b->n - page < PAGE ? b->n - page : PAGE;
        if (programmed)
          {
            programmed = 0;
            if (!flash_holds (base + at + page, b->data + page, n))
              {
                give_up (NOT_VERIFIED);
                break;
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
        else if (all_here)
          {
            fructus_flash_program_begin (base, CHOOSER_MAGIC, 8);
            step = FINISHED;
          }
        break;
      }
    case FINISHED:
      step = REST;
      if (!flash_holds (base, (const uint8_t *) CHOOSER_MAGIC, 8))
        fail (NOT_VERIFIED);
      break;
    case REST:
      break;
    }
}

/* --- a download ----------------------------------------------------------------- */

static uint32_t length;                 /* the file's, so far */
static uint16_t next_block;             /* the number the PC should give it */

/* Forget the download, wherever it was.  A section half written stays so: it
   has no magic number.  */
static void
drop (void)
{
  step = REST;
  state = DFU_IDLE;
  error = OK;
  length = next_block = at = page = 0;
  blocks[0].n = blocks[1].n = 0;
  filling = emptying = programmed = wiping = all_here = keeping = erased = 0;
}

static int
is_blank (const uint8_t *p, uint16_t n)
{
  while (n--)
    if (*p++ != 0xff)
      return 0;
  return 1;
}

/* The start of a descriptor, struct chooser_entry.  */
struct head {
  char magic[8];
  uint8_t id[8], version, kind, skip[14];
  char name[2][CHOOSER_FIELD];
};
_Static_assert (__builtin_offsetof (struct chooser_entry, name) == 32
                && __builtin_offsetof (struct chooser_entry, kind) == 17, "struct head");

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

/* The first block says what the file is, before the flash is touched.  */
static uint8_t
look (const uint8_t *p, uint16_t n)
{
  const struct chooser_entry *e = (const struct chooser_entry *) p;
  if (section < CHOOSER_CRITICAL / CHOOSER_SECTION_SIZE)
    return MAY_NOT_WRITE;
  if (n != BLOCK)
    return NOT_A_PACKAGE;
  if (is_blank (p, n))
    {
      wiping = 1;
      return OK;
    }
  if (memcmp (e->magic, CHOOSER_MAGIC, 8) || e->version != CHOOSER_VERSION
      || e->kind < CHOOSER_PROGRAM || e->kind > CHOOSER_BITSTREAM)
    return NOT_A_PACKAGE;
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
      base = CHOOSER_SECTION (section);
      if (!wiping)
        {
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
  length += n;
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
    step = FORGET;
  else if (length <= CHOOSER_ENTRY_SIZE)
    {
      give_up (TOO_SHORT);
      return;
    }
  all_here = 1;
  state = MANIFEST_SYNC;
}

/* --- what the PC reads ---------------------------------------------------------- */

#define ALTS     CHOOSER_SECTIONS
#define CONFIG   (9 + 9 * ALTS + 9)
#define SECTION_NAME 4                  /* section 0's string */

/* 0x1209 0x0001 is pid.codes' for tests: ours is still to come.  */
static const uint8_t device[18] = { 18, 1, 0, 2, 0, 0, 0, 64, 0x09, 0x12, 1, 0, 0, 1, 1, 2, 0, 1 };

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
  char digits[2] = { '0' + k / 10, '0' + k % 10 };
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
  if (state != DFU_ERROR)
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
      section = 0;
      drop ();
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
      left = wanted = zlp = pending = configured = section = 0;
      drop ();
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
  fructus_usbdev_settings (FRUCTUS_USBDEV_ATTACH, 0);
  for (;;)
    {
      port ();
      work ();
    }
}
