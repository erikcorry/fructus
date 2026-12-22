/* usb-class.h - between crt/events-usb.c, the USB port's driver, and the
   kinds of device it drives, each a file of its own.  The library's own: a
   program has fructus/events.h.  */
#ifndef USB_CLASS_H
#define USB_CLASS_H

#include <stdint.h>

/* HID's interface protocols, the boot subclass's.  */
enum { USB_KEYBOARD = 1, USB_MOUSE = 2, USB_PROTOCOLS };

/* The devices the driver keeps: 0 and 1 the connectors' own, 2 - 5 behind
   a hub on either.  */
#define USB_DEVICES 6

/* A CLASS takes the devices whose interface is HID's boot subclass and its
   `protocol'.  Its functions are called from events_run, interrupts on,
   with the device's number, below USB_DEVICES - its `port', as the events
   have it - and the time: milliseconds, 16 bits.  */
struct usb_class
{
  uint8_t protocol;
  /* The one-byte output report the device should have, its lights, sent
     when it is enumerated and whenever it changes.  0 for a class without
     one.  */
  const uint8_t *output;
  /* The report descriptor, a byte at a time.  What it last returns is the
     protocol the device is put in: 1, its own reports, as described, or 0,
     the boot protocol's, as it is without this function or a descriptor.  */
  uint8_t (*describe) (uint8_t port, uint8_t b);
  /* A report of n bytes, new.  */
  void (*report) (uint8_t port, const uint8_t *r, uint8_t n, uint16_t now);
  /* The device has gone, or is being started again: what it held down is
     let go, and its state forgotten.  It may have sent no report yet.  */
  void (*gone) (uint8_t port, uint16_t now);
  /* Every millisecond or so while there is a device, or 0.  */
  void (*tick) (uint8_t port, uint16_t now);
};

/* The class's devices wanted: a getter's.  It starts the connectors
   afresh.  */
void usb_class_on (const struct usb_class *c);

/* Whether `now' is at or past t, in the 16-bit clock.  */
static inline int
reached (uint16_t now, uint16_t t)
{
  return (int16_t) (now - t) >= 0;
}

#endif
