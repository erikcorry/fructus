/* fructus/usb.h - the USB host port, on two connectors.

   An option of the system's, rtl/usb.sv, built with FRUCTUS_USB, which is
   low speed only; or rtl/usbfs.sv, with FRUCTUS_USBFS too, which has the
   same registers and more, and talks to full-speed devices as well.
   [cpu.io] in isa/fructus.toml has the register map, and the RTL's headers
   the whole of how they behave.  The words are symbols in the linker scripts,
   for the reason fructus/display.h gives.

   THE PORT DOES PACKETS AND YOU DO TRANSACTIONS.  The port does NRZI, bit
   stuffing, SYNC, the end of a packet, the 1 ms keep-alive, a transaction's
   packets back to back and the ACK of a good answer; everything else -
   PIDs, tokens and their CRC5s, data and its CRC16, toggles, retries,
   enumeration - is yours.  A transaction is:

       fructus_usb_new ();                        empty what was to send
       fructus_usb_put_token (FRUCTUS_USB_IN, address, endpoint);
       fructus_usb_go (1);                        send it, ACK a good answer

   and, at the interrupt that follows - EOP or TIMEOUT - the answer from
   its PID on, fructus_usb_count bytes taken with fructus_usb_getc.  A
   SETUP or an OUT puts its DATA packet after the token, the PID and the
   bytes and the CRC16, the last with fructus_usb_put_last, 15 bytes in
   all at most: one GO sends both, as the device needs them.  fructus_usb_go
   again sends the same, for a NAKed poll or a retry.

   ONE CONNECTOR AT A TIME.  FRUCTUS_USB_PORT1 in the control word says
   which the transactions go to; the keep-alive goes to both, and the
   status has both lines, for fructus_usb_attached.

   NOTHING HERE WAITS, but for the program's own loop on BUSY: stores and
   loads of the buffers while a transaction is going are the program's
   mistake.  On a machine without the port the words are plain memory, so
   a status of zero is idle, nothing received and nothing attached.
   tools/fcc-run.mjs has the port, tools/usb.js, and with --usb-keyboard
   FILE a keyboard on connector 0, tools/usb-keyboard.js, that types FILE;
   tests/usb-keyboard.c enumerates it with what is here.  A program on
   events_run has the keyboard driver instead, events_usb_keyboard in
   fructus/events.h, and then the port is the driver's.

   THE STATUS AND THE BYTES RECEIVED ARE LOADED THROUGH fructus/io.h's
   window, and only so; __usb_ctrl is plain memory beneath, and reads as
   written.  */
#ifndef _FRUCTUS_USB_H
#define _FRUCTUS_USB_H

#include <stdint.h>
#include <fructus/io.h>

#ifdef __cplusplus
extern "C" {
#endif

extern volatile uint16_t __usb_data;
extern volatile uint16_t __usb_status;
extern volatile uint16_t __usb_ctrl;

/* __usb_data: a byte stored is appended to what GO sends; a load takes the
   next byte received.  */
#define FRUCTUS_USB_LAST       0x100  /* with a byte stored: a packet's last */
#define FRUCTUS_USB_ENTRIES    15     /* bytes to send, or received, at most */
#define FRUCTUS_USB_PACKET     67     /* rtl/usbfs.sv's most, PID to CRC16 */

/* __usb_status.  EOP, TIMEOUT, FRAME and ERROR stay set until a 1 is
   written to them there, fructus_usb_clear; GO clears EOP and TIMEOUT.  */
#define FRUCTUS_USB_BUSY       0x001  /* from GO to the transaction's end */
#define FRUCTUS_USB_EOP        0x002  /* an answer has ended */
#define FRUCTUS_USB_CRC_OK     0x004  /* and its CRC16 was good */
#define FRUCTUS_USB_TIMEOUT    0x008  /* nothing answered within 20 bits */
#define FRUCTUS_USB_FRAME      0x010  /* 1 ms has passed */
#define FRUCTUS_USB_ERROR      0x020  /* a packet run out, or over 15 bytes back */
#define FRUCTUS_USB_DP0        0x040  /* connector 0's line, D+ */
#define FRUCTUS_USB_DM0        0x080  /* and D- */
#define FRUCTUS_USB_DP1        0x100  /* connector 1's */
#define FRUCTUS_USB_DM1        0x200
#define FRUCTUS_USB_COUNT_SHIFT 10    /* bits 10 - 13: the bytes received */
#define FRUCTUS_USB_EVENTS     (FRUCTUS_USB_EOP | FRUCTUS_USB_TIMEOUT \
                                | FRUCTUS_USB_FRAME | FRUCTUS_USB_ERROR)

/* __usb_ctrl.  It reads as the value last written - plain memory beneath -
   so GO, ACK and CLEAR, which are commands, read back as written however
   long ago; the helpers below leave them out of what they keep.  */
#define FRUCTUS_USB_IRQ_EOP      0x001  /* interrupt on EOP */
#define FRUCTUS_USB_IRQ_TIMEOUT  0x002  /* on TIMEOUT */
#define FRUCTUS_USB_IRQ_FRAME    0x004  /* on FRAME */
#define FRUCTUS_USB_KEEPALIVE    0x008  /* an EOP every frame, on both */
#define FRUCTUS_USB_RESET0       0x010  /* hold connector 0 at SE0: 10 ms is a bus reset */
#define FRUCTUS_USB_RESET1       0x020  /* and connector 1 */
#define FRUCTUS_USB_PORT1        0x040  /* transactions to connector 1, not 0 */
#define FRUCTUS_USB_GO           0x080  /* send what is stored, await an answer */
#define FRUCTUS_USB_ACK_ANSWER   0x100  /* with GO: ACK an answer with a good CRC */
#define FRUCTUS_USB_CLEAR        0x200  /* empty what is stored */
#define FRUCTUS_USB_FULL0        0x400  /* rtl/usbfs.sv: connector 0's device is full speed */
#define FRUCTUS_USB_FULL1        0x800  /* and connector 1's */
#define FRUCTUS_USB_PRE         0x1000  /* rtl/usbfs.sv: the transaction's device is
                                           low speed behind that full-speed hub:
                                           a PRE before each packet out */
#define FRUCTUS_USB_COMMANDS     (FRUCTUS_USB_GO | FRUCTUS_USB_ACK_ANSWER \
                                  | FRUCTUS_USB_CLEAR)

/* The PIDs.  A PID's high nibble is its low one inverted; the port sends
   the SYNC before each.  */
#define FRUCTUS_USB_OUT    0xe1
#define FRUCTUS_USB_IN     0x69
#define FRUCTUS_USB_SOF    0xa5
#define FRUCTUS_USB_SETUP  0x2d
#define FRUCTUS_USB_DATA0  0xc3
#define FRUCTUS_USB_DATA1  0x4b
#define FRUCTUS_USB_ACK    0xd2
#define FRUCTUS_USB_NAK    0x5a
#define FRUCTUS_USB_STALL  0x1e

/* The control word's settings, the commands aside.  */
static inline void
fructus_usb_control (uint16_t bits)
{
  __usb_ctrl = bits & ~FRUCTUS_USB_COMMANDS;
}

static inline uint16_t
fructus_usb_controls (void)
{
  return __usb_ctrl & ~FRUCTUS_USB_COMMANDS;
}

static inline uint16_t
fructus_usb_status (void)
{
  return fructus_io_load (&__usb_status);
}

/* Clear any of EVENTS.  */
static inline void
fructus_usb_clear (uint16_t events)
{
  __usb_status = events;
}

/* What is on the end of connector k's wire, from the pull-up a device has:
   on D- a low-speed device; on D+ a full-speed one, which only rtl/usbfs.sv
   speaks to, with FRUCTUS_USB_FULL0 or 1 set.  Neither: nothing, or a bus
   reset in progress.  */
#define FRUCTUS_USB_NOTHING     0
#define FRUCTUS_USB_LOW_SPEED   1
#define FRUCTUS_USB_FULL_SPEED  2

static inline int
fructus_usb_attached (int k)
{
  uint16_t line = (fructus_usb_status () >> (k ? 8 : 6)) & 3;
  if (line == 2)
    return FRUCTUS_USB_LOW_SPEED;
  if (line == 1)
    return FRUCTUS_USB_FULL_SPEED;
  return FRUCTUS_USB_NOTHING;
}

/* A new transaction: nothing stored to send.  */
static inline void
fructus_usb_new (void)
{
  __usb_ctrl = fructus_usb_controls () | FRUCTUS_USB_CLEAR;
}

/* A byte of a packet to send, and a packet's last.  */
static inline void
fructus_usb_put (uint8_t byte)
{
  __usb_data = byte;
}

static inline void
fructus_usb_put_last (uint8_t byte)
{
  __usb_data = FRUCTUS_USB_LAST | byte;
}

/* Send what is stored, and await the answer; with ack, ACK it if its CRC16
   is good - for an IN, whose answer is data.  */
static inline void
fructus_usb_go (int ack)
{
  __usb_ctrl = fructus_usb_controls () | FRUCTUS_USB_GO
               | (ack ? FRUCTUS_USB_ACK_ANSWER : 0);
}

static inline int
fructus_usb_busy (void)
{
  return (fructus_usb_status () & FRUCTUS_USB_BUSY) != 0;
}

/* The bytes received, from the PID on, and the next of them.  */
static inline unsigned
fructus_usb_count (void)
{
  return (fructus_usb_status () >> FRUCTUS_USB_COUNT_SHIFT) & 15;
}

static inline uint8_t
fructus_usb_getc (void)
{
  return (uint8_t) fructus_io_load (&__usb_data);
}

/* The next byte received, in bits 7:0, and with rtl/usbfs.sv the whole
   count received, 0 - 127, in bits 14:8: its packets go to 67 bytes, and
   the status's count stops at 15.  rtl/usb.sv's bits 14:8 are 0, and its
   count never passes 15.  */
static inline uint16_t
fructus_usb_getw (void)
{
  return fructus_io_load (&__usb_data);
}

/* THE CRCS, which software makes for what it sends.  Both run over the
   bits in the order they go, low first, which a right shift does.

   CRC5 covers a token's eleven bits, the address in 6:0 and the endpoint
   in 10:7; fructus_usb_token gives the token's two bytes after its PID as
   a word, low byte first: send it low byte, then high as the last.  */
static inline uint16_t
fructus_usb_crc5 (uint16_t bits11)
{
  uint8_t c = 0x1f;
  for (int i = 0; i < 11; i++, bits11 >>= 1)
    c = ((c ^ bits11) & 1) ? (c >> 1) ^ 0x14 : c >> 1;
  return c ^ 0x1f;
}

static inline uint16_t
fructus_usb_token (uint8_t addr, uint8_t endp)
{
  uint16_t bits = (addr & 0x7f) | (uint16_t) (endp & 0xf) << 7;
  return bits | fructus_usb_crc5 (bits) << 11;
}

/* A token packet to send: its PID, and the address, endpoint and CRC5.  */
static inline void
fructus_usb_put_token (uint8_t pid, uint8_t addr, uint8_t endp)
{
  uint16_t t = fructus_usb_token (addr, endp);
  fructus_usb_put (pid);
  fructus_usb_put ((uint8_t) t);
  fructus_usb_put_last ((uint8_t) (t >> 8));
}

/* CRC16 covers a data packet's bytes after its PID, and goes after them,
   low byte first.  A received packet's is checked by the port: CRC_OK.  */
static inline uint16_t
fructus_usb_crc16 (const uint8_t *p, unsigned n)
{
  uint16_t c = 0xffff;
  while (n--)
    {
      c ^= *p++;
      for (int i = 0; i < 8; i++)
        c = (c & 1) ? (c >> 1) ^ 0xa001 : c >> 1;
    }
  return ~c;
}

/* A data packet to send: its PID, the n bytes and their CRC16.  */
static inline void
fructus_usb_put_data (uint8_t pid, const uint8_t *p, unsigned n)
{
  uint16_t c = fructus_usb_crc16 (p, n);
  fructus_usb_put (pid);
  while (n--)
    fructus_usb_put (*p++);
  fructus_usb_put ((uint8_t) c);
  fructus_usb_put_last ((uint8_t) (c >> 8));
}

#ifdef __cplusplus
}
#endif

#endif
