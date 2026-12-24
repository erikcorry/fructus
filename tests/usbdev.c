/* usbdev.c - a USB device with fructus/usbdev.h, for tests/usbdev-sim-check.mjs:
   enumerated by tools/usb-host.js, it keeps up to 300 bytes that vendor
   request 1 writes and gives them back for request 2.  Anything else it
   doesn't know STALLs.  Polled.  */
#include <fructus/usbdev.h>

static const uint8_t device[18] = { 18, 1, 0, 2, 0, 0, 0, 64, 0x09, 0x12, 1, 0, 0, 1, 0, 0, 0, 1 };
static const uint8_t config[18] = { 9, 2, 18, 0, 1, 1, 0, 0xc0, 0, 9, 4, 0, 0, 0, 0xff, 0, 0, 0 };

static uint8_t kept[300];
static unsigned held;

static uint8_t setup[64];               /* as big as any packet that could come */
static const uint8_t *from;             /* data to send */
static unsigned left, wanted;           /* of it; and still to come, for request 1 */
static uint8_t pid;                     /* the next packet's */
static uint8_t zlp;                     /* a short packet is still owed */
static uint8_t address, pending;        /* and one to take up once the status is sent */

#define FLIP (FRUCTUS_USB_DATA0 ^ FRUCTUS_USB_DATA1)

static void
more (void)
{
  unsigned n = left < 64 ? left : 64;
  fructus_usbdev_send (pid, from, n);
  pid ^= FLIP;
  from += n;
  left -= n;
  zlp = zlp && n == 64;
}

static void
status (void)
{
  left = zlp = 0;
  fructus_usbdev_send (FRUCTUS_USB_DATA1, 0, 0);
}

static void
start (void)
{
  unsigned length = setup[6] | setup[7] << 8;
  uint16_t what = setup[0] << 8 | setup[1];
  unsigned n = 0;
  left = wanted = zlp = pending = 0;
  pid = FRUCTUS_USB_DATA1;
  if (what == 0x8006 && setup[3] == 1)
    from = device, n = sizeof device;
  else if (what == 0x8006 && setup[3] == 2)
    from = config, n = sizeof config;
  else if (what == 0xc002)
    from = kept, n = held;
  else if (what == 0x0005)
    {
      pending = setup[2];
      status ();
      return;
    }
  else if (what == 0x0009)
    {
      status ();
      return;
    }
  else if (what == 0x4001 && length <= sizeof kept)
    {
      held = 0;
      wanted = length;
      if (!length)
        status ();
      return;
    }
  else
    {
      fructus_usbdev_stall ();
      return;
    }
  left = n < length ? n : length;
  zlp = n < length;
  more ();
}

static void
port (void)
{
  uint8_t s = fructus_usb_status (), n;
  if (s & FRUCTUS_USBDEV_RESET)
    {
      fructus_usbdev_settings (__usb_ctrl & 0x0f, address = 0);
      fructus_usb_clear (FRUCTUS_USBDEV_RESET | FRUCTUS_USBDEV_SENT);
      left = wanted = zlp = pending = 0;
      return;
    }
  if (s & FRUCTUS_USBDEV_SENT)
    {
      fructus_usb_clear (FRUCTUS_USBDEV_SENT);
      if (pending)
        {
          fructus_usbdev_settings (__usb_ctrl & 0x0f, address = pending);
          pending = 0;
        }
      else if (left || zlp)
        more ();
      return;
    }
  if (s & FRUCTUS_USBDEV_SETUP)
    {
      if (fructus_usbdev_receive (FRUCTUS_USBDEV_SETUP, setup, &n))
        start ();
      return;
    }
  if (s & FRUCTUS_USBDEV_OUT)
    {
      uint8_t packet[64];
      uint8_t p = fructus_usbdev_receive (FRUCTUS_USBDEV_OUT, packet, &n);
      if (!wanted || p != pid)
        return;                         /* a status, or the last packet again */
      for (uint8_t i = 0; i < n && held < sizeof kept; i++)
        kept[held++] = packet[i];
      pid ^= FLIP;
      wanted -= n < wanted ? n : wanted;
      if (!wanted)
        status ();
    }
}

int
main (void)
{
  fructus_usbdev_settings (FRUCTUS_USBDEV_ATTACH, 0);
  for (;;)
    port ();
}
