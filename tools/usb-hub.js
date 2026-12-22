// =============================================================================
// usb-hub.js - a full-speed USB hub, for tools/usb.js's connectors
// =============================================================================
//
// UsbHub is a tools/usb-device.js device whose interface is a hub's, class
// 9, with `ports' downstream ports, 4 unless said, and on them `devices',
// port 1 first: devices of tools/usb-keyboard.js and tools/usb-mouse.js,
// or null for an empty port.
//
// ITS OWN, at its address: endpoint 0's standard requests, as the device's,
// and the hub class's - GET_DESCRIPTOR of the hub descriptor; the hub's
// GET_STATUS, all 0; a port's GET_STATUS, SET_FEATURE of PORT_POWER and
// PORT_RESET, CLEAR_FEATURE of PORT_ENABLE, PORT_POWER and the change bits
// C_PORT_CONNECTION to C_PORT_RESET.  Endpoint 1, interrupt IN, every
// `interval' ms, 255 unless said, as a full-speed hub's often is: a byte
// with bit p set for each port p with a change bit set, or NAK if none.
// They take effect at once, not at the status stage, which no host here
// can tell.
//
// A PORT is powered from its PORT_POWER until the hub is reset or
// unplugged.  Powered, it is connected while its device is plugged in,
// and a change sets C_PORT_CONNECTION, and disables it.  PORT_RESET holds a
// port with a device in reset 10 ms, then enables it with C_PORT_RESET set,
// and the device has a bus reset.
//
// WHAT IT PASSES ON: a transaction not for its own address goes to the
// devices on its enabled ports, and the first to answer answers: one after
// a PRE, transaction's { pre: true }, to the low-speed ones alone, and one
// without to the full-speed ones - as a hub has it, it is not for the hub
// itself either.  Its endIn is the answerer's.  So
// the address is the devices' own to check, and two at address 0 would
// both answer: the host's business not to enable two.
//
// AS THE DEVICE IS otherwise: `unplug', and a bus reset, which also
// unpowers its ports, so that its devices lose their state too.
// =============================================================================

import { UsbDevice, PID, MS } from './usb-device.js';

// pid.codes' test VID, and a PID that is no product.
const DEVICE = [0x12, 0x01, 0x10, 0x01, 0x09, 0x00, 0x00, 0x40, 0x09, 0x12, 0x09, 0x00,
                0x00, 0x01, 0x00, 0x00, 0x00, 0x01];
const config = (interval) => [0x09, 0x02, 25, 0x00, 0x01, 0x01, 0x00, 0xe0, 50,
                              0x09, 0x04, 0x00, 0x00, 0x01, 0x09, 0x00, 0x00, 0x00,
                              0x07, 0x05, 0x81, 0x03, 0x01, 0x00, interval];

const C_CONNECTION = 0x01, C_ENABLE = 0x02, C_RESET = 0x10;

export class UsbHub extends UsbDevice {
  constructor({ devices = [], ports = 4, interval = 255, unplug = null } = {}) {
    super({ descriptors: { DEVICE, CONFIG: config(interval), REPORT: [], HID: [] },
            unplug, fullSpeed: true, max0: 64 });
    this.devices = Array.from({ length: ports }, (_, i) => devices[i] ?? null);
    this.ports = this.devices.map(() => ({ powered: false, enabled: false, connected: false,
                                          resetUntil: -1, change: 0 }));
    this.answerer = null;
    this.now = 0;
  }

  busReset() {
    super.busReset();
    for (const p of this.ports ?? []) Object.assign(p, { powered: false, enabled: false,
                                                       connected: false, resetUntil: -1, change: 0 });
  }

  // The ports, brought up to `now': connections, and resets over.
  scan(now) {
    this.ports.forEach((p, i) => {
      const d = this.devices[i];
      const there = d !== null && (!d.plugged || d.plugged(now));
      const connected = p.powered && there;
      if (connected !== p.connected) {
        p.connected = connected;
        p.change |= C_CONNECTION;
        if (p.enabled) p.change |= C_ENABLE;
        p.enabled = false;
        p.resetUntil = -1;
      }
      if (p.resetUntil >= 0 && now >= p.resetUntil) {
        p.resetUntil = -1;
        p.enabled = true;
        p.change |= C_RESET;
        d.suspended = false;
        d.busReset();
      }
    });
  }

  status(i) {
    const p = this.ports[i], d = this.devices[i];
    const s = (p.connected ? 0x0001 : 0) | (p.enabled ? 0x0002 : 0) | (p.resetUntil >= 0 ? 0x0010 : 0)
            | (p.powered ? 0x0100 : 0) | (p.connected && !d.fullSpeed ? 0x0200 : 0);
    return [s & 0xff, s >> 8, p.change, 0];
  }

  transaction(packets, now, { pre = false } = {}) {
    this.scan(now);
    this.now = now;
    this.answerer = null;
    const mine = pre ? null : super.transaction(packets, now);
    if (mine !== null) return mine;
    for (let i = 0; i < this.devices.length; i++) {
      const d = this.devices[i];
      if (!this.ports[i].enabled || d.fullSpeed === pre) continue;
      const r = d.transaction(packets, now);
      if (r !== null) { this.answerer = d; return r; }
    }
    return null;
  }

  endIn(acked) {
    if (this.answerer) { const d = this.answerer; this.answerer = null; d.endIn(acked); return; }
    super.endIn(acked);
  }

  setup(s) {
    const type = s[0];
    if ((type & 0x60) !== 0x20) return super.setup(s);
    const req = s[1], value = s[2] | s[3] << 8, index = s[4] | s[5] << 8, length = s[6] | s[7] << 8;
    this.log.push({ type, req, value, index, length });
    const e = this.ep0 = { stage: 'status-in', stall: false, toggle: 1, req, type, value };
    const send = (bytes) => {
      e.stage = 'in'; e.data = bytes.slice(0, length); e.pos = 0; e.length = length;
    };
    const p = this.ports[index - 1];
    if (type === 0xa0 && req === 6 && value >> 8 === 0x29) {
      const n = this.ports.length;
      send([7 + 2, 0x29, n, 0x00, 0x00, 50, 0, 0x00, 0xff]);
    } else if (type === 0xa0 && req === 0) send([0, 0, 0, 0]);
    else if (type === 0xa3 && req === 0 && p) send(this.status(index - 1));
    else if (type === 0x23 && req === 3 && p && value === 8) p.powered = true;
    else if (type === 0x23 && req === 3 && p && value === 4) {
      if (p.connected) { p.resetUntil = this.now + 10 * MS; p.enabled = false; }
    } else if (type === 0x23 && req === 1 && p && value >= 16 && value <= 20) p.change &= ~(1 << (value - 16));
    else if (type === 0x23 && req === 1 && p && value === 1) p.enabled = false;
    else if (type === 0x23 && req === 1 && p && value === 8) Object.assign(p, { powered: false, enabled: false });
    else if (type === 0x20 && (req === 1 || req === 3)) { /* hub features: none */ }
    else e.stall = true;
    return [PID.ACK];
  }

  in1(now) {
    if (!this.configuration) return [PID.STALL];
    let bits = 0;
    this.ports.forEach((p, i) => { if (p.change) bits |= 1 << (i + 1); });
    if (!bits) return [PID.NAK];
    this.inFlight = { ep: 1, report: [bits], fromSchedule: false, now };
    return UsbDevice.data(this.toggle1, [bits]);
  }

  // What the devices behind it took, for --stats.
  get done() { return this.devices.every((d) => d === null || d.done); }
}
