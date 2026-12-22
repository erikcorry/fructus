// =============================================================================
// usb-mouse.js - a low-speed USB mouse, for tools/usb.js's connectors
// =============================================================================
//
// new UsbMouse({ text, kind }) is a HID mouse in the boot subclass, on
// tools/usb-device.js, that sends a report `every' ms once it has been
// configured, a line of `text' each:
//
//     buttons dx dy [wheel]
//
// buttons 1 the left, 2 the right, 4 the middle, and where the kind has them
// 8 and 16 the side ones, added; dx to the right, dy
// down, wheel away from the user.  A line of # is a comment.
//
// THE KINDS are how it lays a report out, and describes it, as real mice
// differ in:
//   wheel  3 buttons, 8-bit x, y and wheel: 4 bytes, the cheap mouse's
//   id     a report id, 16 buttons, x and y of 12 bits packed, the wheel and
//          a tilt, as Logitech's; and reports of another id, vendor ones,
//          which the host must pass over, before every fourth
//   wide   5 buttons, x and y of 16 bits, and the wheel, sized by a Pop, as
//          Microsoft's; X's usage with its page in it, 4 bytes
//   hp     a real one, HP's USB Optical Mouse, 03f0:094a, its descriptors
//          byte for byte: as wheel, but 8 button bits for 3 buttons
//   perixx  another, a vertical mouse with Perixx on its label, on USB
//          Sunplus's Optical Mouse, 1bcf:0005, its report descriptor byte
//          for byte: a report id, 5 buttons, x and y of 12 bits, the wheel
//          and a tilt, 7 bytes
//   boot   its report descriptor STALLs: the host is left with the boot
//          protocol
//   stubborn  wheel, but SET_IDLE and SET_PROTOCOL STALL
// In the boot protocol, SET_PROTOCOL 0, any of them sends HID 1.11 appendix
// B.2's three bytes, buttons, x and y, and the wheel is lost.
// =============================================================================

import { UsbDevice, describe, MS } from './usb-device.js';

const BEGIN = [0x05, 0x01, 0x09, 0x02, 0xa1, 0x01];             // a mouse, an application
const POINTER = [0x09, 0x01, 0xa1, 0x00];                       // its pointer, physical
const BYTE = [0x15, 0x81, 0x25, 0x7f];                          // -127 to 127
const buttons = (n) => [0x05, 0x09, 0x19, 0x01, 0x29, n, 0x15, 0x00, 0x25, 0x01, 0x95, n, 0x75, 0x01, 0x81, 0x02];
const clamp = (v, bits) => Math.max(-(1 << (bits - 1)) + 1, Math.min((1 << (bits - 1)) - 1, v));
const low = (v) => v & 0xff;

const KINDS = {
  wheel: {
    size: 4, bits: 8,
    report: [...BEGIN, ...POINTER, ...buttons(3), 0x95, 0x01, 0x75, 0x05, 0x81, 0x01,
             0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38, ...BYTE, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06,
             0xc0, 0xc0],
    make: (b, x, y, w) => [b, low(x), low(y), low(w)],
  },
  id: {
    size: 8, bits: 12, buttons: 31,
    report: [...BEGIN, 0x85, 0x02, ...POINTER, ...buttons(16),
             0x05, 0x01, 0x16, 0x01, 0xf8, 0x26, 0xff, 0x07, 0x75, 0x0c, 0x95, 0x02, 0x09, 0x30, 0x09, 0x31, 0x81, 0x06,
             ...BYTE, 0x75, 0x08, 0x95, 0x01, 0x09, 0x38, 0x81, 0x06,
             0x05, 0x0c, 0x0a, 0x38, 0x02, 0x95, 0x01, 0x81, 0x06, 0xc0, 0xc0,
             // A vendor's collection, its own id, with usages that are X and Y elsewhere.
             0x06, 0x00, 0xff, 0x09, 0x01, 0xa1, 0x01, 0x85, 0x10, 0x75, 0x08, 0x95, 0x06,
             0x15, 0x00, 0x26, 0xff, 0x00, 0x19, 0x30, 0x29, 0x35, 0x81, 0x00, 0xc0],
    make: (b, x, y, w) => [2, b, 0, low(x), (x >> 8 & 15) | (y & 15) << 4, low(y >> 4), low(w), 0],
    other: [0x10, 7, 99, 99, 99, 99, 99],
  },
  wide: {
    size: 6, bits: 16, buttons: 31,
    report: [...BEGIN, ...POINTER, ...buttons(5), 0x95, 0x01, 0x75, 0x03, 0x81, 0x03,
             0x05, 0x01, 0x0b, 0x30, 0x00, 0x01, 0x00, 0x09, 0x31, 0x16, 0x01, 0x80, 0x26, 0xff, 0x7f,
             0x75, 0x10, 0x95, 0x02, 0x81, 0x06,
             0xa1, 0x02, 0x75, 0x08, 0x95, 0x01, 0xa4,
             0x09, 0x48, 0x15, 0x00, 0x25, 0x01, 0x75, 0x02, 0x95, 0x04, 0xb1, 0x02, 0xb4,
             0x09, 0x38, ...BYTE, 0x81, 0x06, 0xc0, 0xc0, 0xc0],
    make: (b, x, y, w) => [b, low(x), low(x >> 8), low(y), low(y >> 8), low(w)],
  },
  boot: { size: 3, bits: 8, report: [], make: (b, x, y) => [b, low(x), low(y)] },
};
const hex = (s) => [...Buffer.from(s.replace(/\s/g, ''), 'hex')];
KINDS.hp = {
  ...KINDS.wheel,
  device: hex('12 01 00 02 00 00 00 08 f0 03 4a 09 00 01 01 02 00 01'),
  config: hex(`09 02 22 00 01 01 00 a0 32  09 04 00 00 01 03 01 02 00
               09 21 11 01 00 01 22 2e 00  07 05 81 03 04 00 0a`),
  report: hex(`05 01 09 02 a1 01 09 01 a1 00 05 09 19 01 29 03
               15 00 25 01 95 08 75 01 81 02 05 01 09 30 09 31
               09 38 15 81 25 7f 75 08 95 03 81 06 c0 c0`),
};
KINDS.perixx = {
  size: 7, bits: 12, buttons: 31,
  report: hex(`05 01 09 02 a1 01 85 01 09 01 a1 00 05 09 19 01
               29 05 15 00 25 01 95 05 75 01 81 02 95 01 75 03
               81 03 05 01 16 01 f8 26 ff 07 75 0c 95 02 09 30
               09 31 81 06 15 81 25 7f 75 08 95 01 09 38 81 06
               c0 05 0c 0a 38 02 95 01 81 06 c0`),
  make: (b, x, y, w) => [1, b, low(x), (x >> 8 & 15) | (y & 15) << 4, low(y >> 4), low(w), 0],
};
KINDS.stubborn = { ...KINDS.wheel, refuses: [0x0a, 0x0b] };
export const MOUSE_KINDS = Object.keys(KINDS);

export class UsbMouse extends UsbDevice {
  constructor({ text = '', kind = 'wheel', start = 20, every = 20, unplug = null, fullSpeed = false, max0 } = {}) {
    const k = KINDS[kind];
    if (!k) throw new Error(`no kind of mouse '${kind}': ${MOUSE_KINDS.join(', ')}`);
    const descriptors = describe({ protocol: 2, report: k.report, size: k.size, product: 2 });
    if (k.device) Object.assign(descriptors, { DEVICE: k.device, CONFIG: k.config, HID: k.config.slice(18, 27) });
    super({ descriptors, start, unplug,
            refuses: k.refuses, fullSpeed, max0 });
    this.kind = k;
    this.liveButtons = 0;
    let at = start * MS, n = 0;
    for (const line of text.split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      const v = line.trim().split(/\s+/).map(Number);
      if (v.length < 3 || v.length > 4 || v.some((x) => !Number.isInteger(x))) throw new Error(`not a mouse report: ${line}`);
      const [b, x, y, w = 0] = v;
      if (k.other && n++ % 4 === 0) this.schedule.push({ at, report: k.other });
      this.schedule.push({ at, move: [b, x, y, w], report: null });
      at += every * MS;
    }
  }

  // A live mouse's movement, with the buttons as they are now, sent after
  // the ones before it.  A movement alone is added to one alone before it
  // that the host has yet to be offered, and so are the wheel's notches, so
  // that a hand faster than the host's polls leaves no queue behind it; but
  // not to a button's report, which says where the button was pressed.
  live(buttons, dx, dy, wheel, add = true) {
    if (this.next > 1000 && !this.inFlight) { this.schedule.splice(0, this.next); this.next = 0; }
    const last = this.schedule.at(-1), kind = buttons !== this.liveButtons ? 'button' : wheel ? 'wheel' : 'move';
    this.liveButtons = buttons;
    if (add && kind !== 'button' && last?.kind === kind && this.next < this.schedule.length && last.report === null) {
      last.move[1] += dx; last.move[2] += dy; last.move[3] += wheel;
    } else this.schedule.push({ at: 0, move: [buttons, dx, dy, wheel], kind, report: null });
  }

  // A report is made as it is sent, the protocol being the host's to choose.
  in1(now) {
    const s = this.schedule[this.next];
    if (s?.move) {
      const k = this.protocol ? this.kind : KINDS.boot;
      const [b, x, y, w] = s.move;
      s.report = k.make(b & (k.buttons ?? 7), clamp(x, k.bits), clamp(y, k.bits), clamp(w, 8));
    }
    return super.in1(now);
  }
}
