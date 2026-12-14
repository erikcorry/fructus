/* usb-keyboard.c - fructus/usb.h against tools/usb-keyboard.js, polled.

   Run as `tools/fcc-run.mjs usb-keyboard.bin --usb-keyboard TEXT': waits
   for the keyboard on connector 0, resets the bus, enumerates it as a
   driver would - the device descriptor's first 8 bytes at address 0,
   SET_ADDRESS, the whole device and configuration descriptors,
   SET_CONFIGURATION, SET_IDLE 0, SET_PROTOCOL boot, SET_REPORT the LEDs -
   then polls endpoint 1 and prints what is typed, up to a newline.  Exits
   with the number of the first check that failed, 0 if none did.

   Not the driver: no interrupts, no event queue, no unplugging.  It is
   here to hold the port's model and the keyboard's to what software
   sees.  */

#include <fructus/cycles.h>
#include <fructus/usb.h>
#include <stdio.h>

static uint8_t address;
static uint8_t answer[16];
static unsigned count;

static void
wait_ms (unsigned ms)
{
  uint32_t t = fructus_cycles ();
  while (fructus_cycles () - t < ms * 25175u)
    ;
}

/* Send what is stored; the answer into `answer', and its first byte, 0 for
   none.  The events are cleared first, so that what is waited for is this
   transaction's, however soon after GO the status is read.  */
static uint8_t
transact (int ack)
{
  uint16_t s;
  fructus_usb_clear (FRUCTUS_USB_EOP | FRUCTUS_USB_TIMEOUT);
  fructus_usb_go (ack);
  while (!((s = fructus_usb_status ()) & (FRUCTUS_USB_EOP | FRUCTUS_USB_TIMEOUT)))
    ;
  count = 0;
  if (s & FRUCTUS_USB_EOP)
    {
      count = fructus_usb_count ();
      for (unsigned i = 0; i < count; i++)
        answer[i] = fructus_usb_getc ();
    }
  while (fructus_usb_busy ())
    ;
  return count ? answer[0] : 0;
}

/* An IN to endpoint ep until it is not NAKed.  */
static uint8_t
in (uint8_t ep)
{
  uint8_t pid;
  fructus_usb_new ();
  fructus_usb_put_token (FRUCTUS_USB_IN, address, ep);
  while ((pid = transact (1)) == FRUCTUS_USB_NAK)
    ;
  return pid;
}

/* A control transfer: SETUP, the data stage into or out of buf, and the
   status stage.  The bytes moved, or -1.  */
static int
control (const uint8_t setup[8], uint8_t *buf)
{
  int length = setup[6] | setup[7] << 8, got = 0, toggle = 1;
  fructus_usb_new ();
  fructus_usb_put_token (FRUCTUS_USB_SETUP, address, 0);
  fructus_usb_put_data (FRUCTUS_USB_DATA0, setup, 8);
  if (transact (0) != FRUCTUS_USB_ACK)
    return -1;
  if (setup[0] & 0x80)
    {
      while (got < length)
        {
          uint8_t pid = in (0);
          if (pid != (toggle ? FRUCTUS_USB_DATA1 : FRUCTUS_USB_DATA0))
            return -1;
          int k = count - 3;
          for (int i = 0; i < k && got < length; i++)
            buf[got++] = answer[1 + i];
          toggle ^= 1;
          if (k < 8)
            break;
        }
      fructus_usb_new ();
      fructus_usb_put_token (FRUCTUS_USB_OUT, address, 0);
      fructus_usb_put_data (FRUCTUS_USB_DATA1, 0, 0);
      return transact (0) == FRUCTUS_USB_ACK ? got : -1;
    }
  if (length)
    {
      fructus_usb_new ();
      fructus_usb_put_token (FRUCTUS_USB_OUT, address, 0);
      fructus_usb_put_data (FRUCTUS_USB_DATA1, buf, length);
      if (transact (0) != FRUCTUS_USB_ACK)
        return -1;
    }
  /* The status stage: a zero-length DATA1.  */
  return in (0) == FRUCTUS_USB_DATA1 && count == 3 ? length : -1;
}

/* Usages 0x04 - 0x38, US layout, unshifted and shifted.  */
static const char plain[] = "abcdefghijklmnopqrstuvwxyz1234567890\n\x1b\b\t -=[]\\#;'`,./";
static const char shifted[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()\n\x1b\b\t _+{}|~:\"~<>?";

int
main (void)
{
  static const uint8_t get_device8[8] = { 0x80, 6, 0, 1, 0, 0, 8, 0 };
  static const uint8_t get_device[8] = { 0x80, 6, 0, 1, 0, 0, 18, 0 };
  static const uint8_t get_config[8] = { 0x80, 6, 0, 2, 0, 0, 255, 0 };
  static const uint8_t set_address[8] = { 0x00, 5, 1, 0, 0, 0, 0, 0 };
  static const uint8_t set_config[8] = { 0x00, 9, 1, 0, 0, 0, 0, 0 };
  static const uint8_t set_idle[8] = { 0x21, 0x0a, 0, 0, 0, 0, 0, 0 };
  static const uint8_t set_boot[8] = { 0x21, 0x0b, 0, 0, 0, 0, 0, 0 };
  static const uint8_t set_leds[8] = { 0x21, 0x09, 0, 2, 0, 0, 1, 0 };
  static const uint8_t get_bogus[8] = { 0x80, 6, 0, 7, 0, 0, 8, 0 };
  uint8_t d[64];

  while (fructus_usb_attached (0) != FRUCTUS_USB_LOW_SPEED)
    ;
  if (fructus_usb_attached (1) != FRUCTUS_USB_NOTHING)
    return 1;
  fructus_usb_control (FRUCTUS_USB_RESET0);
  wait_ms (10);
  if (fructus_usb_attached (0) != FRUCTUS_USB_NOTHING)
    return 2;
  fructus_usb_control (FRUCTUS_USB_KEEPALIVE);
  wait_ms (10);

  if (control (get_device8, d) != 8 || d[0] != 18 || d[1] != 1 || d[7] != 8)
    return 3;
  if (control (set_address, 0) != 0)
    return 4;
  address = 1;
  wait_ms (2);
  if (control (get_device, d) != 18 || d[4] != 0 || d[17] != 1)
    return 5;
  /* An unknown descriptor STALLs, and the next SETUP clears it.  */
  if (control (get_bogus, d) != -1 || answer[0] != FRUCTUS_USB_STALL)
    return 6;
  if (control (get_config, d) != 34 || d[1] != 2 || d[9 + 5] != 3 || d[9 + 7] != 1
      || d[27 + 2] != 0x81)
    return 7;
  if (control (set_config, 0) != 0 || control (set_idle, 0) != 0
      || control (set_boot, 0) != 0)
    return 8;
  uint8_t leds = 2;                     /* caps lock */
  if (control (set_leds, &leds) != 1)
    return 9;

  /* The reports: each new usage is a key pressed.  */
  uint8_t last[8] = { 0 }, toggle = 0;
  for (;;)
    {
      uint8_t pid = in (1);
      if (pid != (toggle ? FRUCTUS_USB_DATA1 : FRUCTUS_USB_DATA0) || count != 11)
        return 10;
      toggle ^= 1;
      for (int i = 2; i < 8; i++)
        {
          uint8_t u = answer[1 + i];
          int seen = 0;
          for (int j = 2; j < 8; j++)
            seen |= last[j] == u;
          if (u >= 4 && u <= 0x38 && !seen)
            {
              char c = (answer[1] & 0x22 ? shifted : plain)[u - 4];
              putchar (c);
              if (c == '\n')
                return 0;
            }
        }
      for (int i = 0; i < 8; i++)
        last[i] = answer[1 + i];
      wait_ms (10);
    }
}
