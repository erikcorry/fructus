/* fructus/usbdev.h - the USB device port: endpoint 0 of a full-speed device.

   rtl/usbfs.sv built as a device, FRUCTUS_USBDEV, for the USB-C of Model B's
   updater; that file's header has the whole of how it behaves.  The words are
   the host port's, fructus/usb.h, and so are the PIDs, the CRC16 and
   fructus_usb_put_data, which writes a packet to send.

   THE PORT ANSWERS AND YOU KEEP UP.  The PC wants its answer within half a
   microsecond, so the port ACKs, NAKs and STALLs by itself, and holds the PC
   off with NAKs for as long as you like.  Yours are the transfers: a packet
   received is read, PID first, and let go of by clearing its event; one to
   send is written, and SENT comes when the PC has it.  The toggles are yours
   too: a packet received with the PID of the last one is the last one again,
   the PC having missed the ACK, and is dropped.

   A SETUP ENDS WHATEVER WAS GOING ON.  While its event is set ready and stall
   do nothing, so: read its bytes, clear it, then answer.  Look at SENT before
   SETUP: with both set it is the last transfer's.

   AND IT MAY COME OVER ONE STILL BEING READ, as the port must take it
   whatever is in the buffer: a PC that missed our ACK sends its SETUP again
   some microseconds later.  The port clears the old event, and sets it again
   when the new packet has ended; and the count that comes with every byte
   falls when it starts, by which fructus_usbdev_receive knows to give up.  A
   packet takes 200 cycles, so an interrupt handler as long as that is to be
   kept out of it, or one could come and go unseen between two bytes.

   A BUS RESET SETS THE ADDRESS TO 0 in the port, but not in the word that
   the functions here keep the settings in, which is plain memory: call
   fructus_usbdev_settings with address 0 before anything else.  */
#ifndef _FRUCTUS_USBDEV_H
#define _FRUCTUS_USBDEV_H

#include <fructus/usb.h>

#ifdef __cplusplus
extern "C" {
#endif

/* __usb_status.  The events stay until fructus_usb_clear.  */
#define FRUCTUS_USBDEV_READY   0x01  /* the packet to send is not yet taken */
#define FRUCTUS_USBDEV_OUT     0x02  /* a data packet has come */
#define FRUCTUS_USBDEV_SETUP   0x04  /* a SETUP's eight bytes have */
#define FRUCTUS_USBDEV_SENT    0x08  /* the PC has ACKed ours */
#define FRUCTUS_USBDEV_RESET   0x10  /* the PC has reset the bus */
#define FRUCTUS_USBDEV_ERROR   0x20  /* a packet to send had no last byte */
#define FRUCTUS_USBDEV_DP      0x40  /* the lines, D+ and D- */
#define FRUCTUS_USBDEV_DM      0x80

/* __usb_ctrl: the settings, and the commands.  */
#define FRUCTUS_USBDEV_IRQ_RECEIVED 0x01  /* interrupt on OUT and SETUP */
#define FRUCTUS_USBDEV_IRQ_SENT     0x02
#define FRUCTUS_USBDEV_IRQ_RESET    0x04
#define FRUCTUS_USBDEV_ATTACH       0x08  /* the pull-up: the PC sees a device */
#define FRUCTUS_USBDEV_STALL        0x10
#define FRUCTUS_USBDEV_CLEAR        0x20
#define FRUCTUS_USBDEV_GO           0x80

static inline void
fructus_usbdev_settings (uint8_t bits, uint8_t address)
{
  __usb_ctrl = bits | (uint16_t) address << 8;
}

static inline void
fructus_usbdev_command (uint8_t c)
{
  __usb_ctrl = (__usb_ctrl & 0x7f0f) | c;
}

/* Refuse the transfer, until the next SETUP.  */
static inline void
fructus_usbdev_stall (void)
{
  fructus_usbdev_command (FRUCTUS_USBDEV_STALL);
}

/* The next packet for the PC: n bytes, at most 64, as DATA0 or DATA1.  */
static inline void
fructus_usbdev_send (uint8_t pid, const uint8_t *p, unsigned n)
{
  fructus_usbdev_command (FRUCTUS_USBDEV_CLEAR);
  fructus_usb_put_data (pid, p, n);
  fructus_usbdev_command (FRUCTUS_USBDEV_GO);
}

/* The packet received: its bytes into p, which has room for 64, and how many;
   and its event, FRUCTUS_USBDEV_SETUP or OUT, cleared.  The value is its PID,
   or 0 if another packet is coming over it: there is nothing to do then but
   look at the status again.  Its CRC was good, or the port would not have taken it.  */
static inline uint8_t
fructus_usbdev_receive (uint8_t event, uint8_t *p, uint8_t *n)
{
  uint16_t w = fructus_usb_getw ();
  uint8_t pid = w, count = w >> 8;
  if (count < 3)
    return 0;
  *n = count - 3;
  for (uint8_t i = count - 3; i; i--)
    {
      w = fructus_usb_getw ();
      if ((uint8_t) (w >> 8) != count)
        return 0;
      *p++ = w;
    }
  /* Still arriving, its count the same for a byte or two: no event yet.  */
  if (!(fructus_usb_status () & event))
    return 0;
  fructus_usb_clear (event);
  return pid;
}

#ifdef __cplusplus
}
#endif

#endif
