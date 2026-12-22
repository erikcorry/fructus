// =============================================================================
// usb-device.js - a USB HID device, low or full speed, for tools/usb.js's connectors
// =============================================================================
//
// UsbDevice is what tools/usb-keyboard.js and tools/usb-mouse.js are made
// from: a device with one interrupt endpoint, its descriptors, and a schedule
// of reports.
//
// WHAT IT CHECKS, as a device would, by ignoring what fails: a token's PID
// check bits and CRC5, a DATA packet's CRC16, the address.  A packet it
// ignores is no answer, so the host times out.
//
// ENDPOINT 0, the control transfers: GET_DESCRIPTOR for the device, the
// configuration (with its interface, HID and endpoint descriptors), and the
// report descriptor; SET_ADDRESS, from the status stage's end, as the spec
// has it; SET_CONFIGURATION and GET_CONFIGURATION; HID's SET_IDLE, GET_IDLE,
// SET_PROTOCOL, GET_PROTOCOL and, with `output', a one-byte SET_REPORT,
// which it keeps in `leds'.  Anything else STALLs until the next SETUP, and
// so does the report descriptor if there is none.  A DATA stage goes 8 bytes
// a packet, DATA1 first; a SETUP always ACKs and starts over.
//
// FULL SPEED, with `fullSpeed': its idle line is D+ high, which tools/usb.js
// reads, and endpoint 0's packets are `max0' bytes, 64 unless said, which
// the device descriptor's bMaxPacketSize0 says too.
//
// ENDPOINT 1, interrupt IN, 10 ms: NAK until a report is due, then the
// report with the endpoint's toggle, which flips when the host ACKs - and
// the same report again, same toggle, if it does not.  Reports are
// delivered in order, every one, however slowly the host polls: what a
// device would lose, a test should not.  With the idle rate non-zero the
// current report is sent again each time it runs out; SET_IDLE 0 turns that
// off.  STALL before SET_CONFIGURATION.
//
// TIME is the port's cycle count at 25.175 MHz: the schedule's is from
// `start' ms before its first report, at SET_CONFIGURATION.
//
// UNPLUGGED, with `unplug: [from, to]' in ms of the machine's time: its wire
// is SE0 and it answers nothing, and plugged in again it has lost its
// address and configuration, as a device that lost its power has.  The
// schedule goes on from where it stopped, `start' ms after it is configured
// again.  `configurations' counts the SET_CONFIGURATIONs.
// =============================================================================

import { crc16 } from './usb.js';

export const PID = { OUT: 0xe1, IN: 0x69, SETUP: 0x2d, DATA0: 0xc3, DATA1: 0x4b,
                     ACK: 0xd2, NAK: 0x5a, STALL: 0x1e };
export const MS = 25175;

export function crc5(bits11) {
  let c = 0x1f;
  for (let i = 0; i < 11; i++, bits11 >>= 1)
    c = ((c ^ bits11) & 1) ? (c >> 1) ^ 0x14 : c >> 1;
  return c ^ 0x1f;
}

// The descriptors of a device whose interface is HID's boot subclass and
// `protocol', 1 a keyboard, 2 a mouse, its reports `size' bytes: pid.codes'
// test VID and PID, a device that is no product.
export function describe({ protocol, report, size, product = 1 }) {
  const DEVICE = [0x12, 0x01, 0x10, 0x01, 0x00, 0x00, 0x00, 0x08, 0x09, 0x12, product, 0x00,
                  0x00, 0x01, 0x00, 0x00, 0x00, 0x01];
  const HID = [0x09, 0x21, 0x11, 0x01, 0x00, 0x01, 0x22, report.length & 0xff, report.length >> 8];
  const CONFIG = [0x09, 0x02, 34, 0x00, 0x01, 0x01, 0x00, 0x80, 50,
                  0x09, 0x04, 0x00, 0x00, 0x01, 0x03, 0x01, protocol, 0x00,
                  ...HID,
                  0x07, 0x05, 0x81, 0x03, size, 0x00, 10];
  return { DEVICE, CONFIG, REPORT: report, HID };
}

export class UsbDevice {
  // idleRate is the idle rate from a bus reset, in 4 ms; rest the report
  // before any other; output whether it takes a SET_REPORT; refuses the
  // requests it STALLs, by number.
  constructor({ descriptors, start = 20, unplug = null, idleRate = 0, rest = [], output = false,
                refuses = [], fullSpeed = false, max0 = fullSpeed ? 64 : 8 }) {
    this.fullSpeed = fullSpeed;
    this.max0 = max0;
    const DEVICE = [...descriptors.DEVICE];
    DEVICE[7] = max0;
    this.descriptors = { ...descriptors, DEVICE };
    this.schedule = [];
    this.start = start * MS;
    this.unplug = unplug && unplug.map((ms) => ms * MS);
    this.idleRate = idleRate;
    this.rest = rest;
    this.output = output;
    this.refuses = refuses;
    this.off = false;
    this.configurations = 0;
    this.next = 0;                        // the next report of the schedule
    this.typed = 0;                       // reports taken by the host
    this.leds = 0;
    this.suspended = false;
    this.log = [];                        // the requests, for tests
    this.busReset();
  }

  busReset() {
    this.address = 0;
    this.configuration = 0;
    this.configuredAt = -1;
    this.protocol = 1;                    // report, until SET_PROTOCOL
    this.idle = this.idleRate;            // in 4 ms, 0 for never
    this.ep0 = { stage: 'idle', stall: false };
    this.toggle1 = 0;
    this.current = this.rest;
    this.lastSent = -1;
    this.inFlight = null;
  }

  suspend() { this.suspended = true; }

  plugged(now) {
    const off = this.unplug !== null && now >= this.unplug[0] && now < this.unplug[1];
    if (off && !this.off) { this.busReset(); this.suspended = false; }
    this.off = off;
    return !off;
  }

  // A token's three bytes, or null if it is not one for this device.
  token(p) {
    if (p.length !== 3 || p.spoilt || ((p[0] >> 4) ^ 0xf) !== (p[0] & 0xf)) return null;
    const bits = p[1] | (p[2] & 0x07) << 8;
    if (crc5(bits) !== p[2] >> 3) return null;
    const addr = bits & 0x7f, endp = bits >> 7;
    return addr === this.address ? { pid: p[0], endp } : null;
  }

  dataOk(p) {
    if (!p || p.spoilt || p.length < 3) return false;
    if (p[0] !== PID.DATA0 && p[0] !== PID.DATA1) return false;
    return crc16(p.slice(1, -2)) === (p[p.length - 2] | p[p.length - 1] << 8);
  }

  static data(toggle, bytes) {
    const c = crc16(bytes);
    return [toggle ? PID.DATA1 : PID.DATA0, ...bytes, c & 0xff, c >> 8];
  }

  transaction(packets, now) {
    const t = this.token(packets[0]);
    if (!t) return null;
    if (t.pid === PID.SETUP || t.pid === PID.OUT) {
      const d = packets[1];
      if (!this.dataOk(d)) return null;
      if (t.endp !== 0) return [PID.STALL];
      return t.pid === PID.SETUP ? this.setup(d.slice(1, -2)) : this.out0(d[0], d.slice(1, -2));
    }
    if (t.pid !== PID.IN || packets.length !== 1) return null;
    if (t.endp === 0) return this.in0(now);
    if (t.endp === 1) return this.in1(now);
    return [PID.STALL];
  }

  // --- endpoint 0 ---------------------------------------------------------------
  setup(s) {
    if (s.length !== 8) return null;
    const type = s[0], req = s[1], value = s[2] | s[3] << 8, index = s[4] | s[5] << 8;
    const length = s[6] | s[7] << 8;
    this.log.push({ type, req, value, index, length });
    const e = this.ep0 = { stage: 'idle', stall: false, toggle: 1, req, type, value };
    const send = (bytes) => {
      e.stage = 'in'; e.data = bytes.slice(0, length); e.pos = 0; e.length = length;
    };
    const none = () => { e.stage = 'status-in'; };
    const desc = value >> 8;
    if (this.refuses.includes(req)) e.stall = true;
    else if (type === 0x80 && req === 6) {
      if (desc === 1) send(this.descriptors.DEVICE);
      else if (desc === 2) send(this.descriptors.CONFIG);
      else e.stall = true;
    } else if (type === 0x81 && req === 6 && index === 0) {
      if (desc === 0x22 && this.descriptors.REPORT.length) send(this.descriptors.REPORT);
      else if (desc === 0x21) send(this.descriptors.HID);
      else e.stall = true;
    } else if (type === 0x00 && req === 5) none();
    else if (type === 0x00 && req === 9 && (value === 0 || value === 1)) none();
    else if (type === 0x80 && req === 8) send([this.configuration]);
    else if (type === 0x21 && req === 0x0a) none();             // SET_IDLE
    else if (type === 0xa1 && req === 0x02) send([this.idle]);  // GET_IDLE
    else if (type === 0x21 && req === 0x0b) none();             // SET_PROTOCOL
    else if (type === 0xa1 && req === 0x03) send([this.protocol]);
    else if (type === 0x21 && req === 0x09 && length === 1 && this.output) { e.stage = 'out'; }  // SET_REPORT
    else e.stall = true;
    return [PID.ACK];
  }

  in0(now) {
    const e = this.ep0;
    if (e.stall) return [PID.STALL];
    if (e.stage === 'in') {
      const chunk = e.data.slice(e.pos, e.pos + this.max0);
      this.inFlight = { ep: 0, n: chunk.length };
      return UsbDevice.data(e.toggle, chunk);
    }
    if (e.stage === 'status-in') {
      this.inFlight = { ep: 0, n: 0, status: true, now };
      return UsbDevice.data(1, []);
    }
    return [PID.STALL];
  }

  out0(pid, bytes) {
    const e = this.ep0;
    if (e.stall) return [PID.STALL];
    const toggle = pid === PID.DATA1 ? 1 : 0;
    if (e.stage === 'out') {
      if (toggle !== e.toggle) return [PID.ACK];                 // a repeat
      if (e.req === 0x09) this.leds = bytes[0] ?? 0;
      e.stage = 'status-in';
      return [PID.ACK];
    }
    if (e.stage === 'status-out' || e.stage === 'in') {          // the status stage
      e.stage = 'idle';
      e.done = true;
      return [PID.ACK];
    }
    // The status stage's OUT again, its ACK lost: ACKed again.
    if (e.stage === 'idle' && e.done && bytes.length === 0) return [PID.ACK];
    return [PID.STALL];
  }

  // The status stage of a request without data is over: it takes effect.
  finish(now) {
    const e = this.ep0;
    if (e.type === 0x00 && e.req === 5) this.address = e.value & 0x7f;
    if (e.type === 0x00 && e.req === 9) {
      this.configuration = e.value;
      const n = this.next < this.schedule.length ? this.schedule[this.next].at - this.start : 0;
      this.configuredAt = e.value ? now - n : -1;
      if (e.value) this.configurations++;
      this.toggle1 = 0;
    }
    if (e.type === 0x21 && e.req === 0x0a) this.idle = e.value >> 8;
    if (e.type === 0x21 && e.req === 0x0b) this.protocol = e.value & 1;
    e.stage = 'idle';
  }

  // --- endpoint 1 ---------------------------------------------------------------
  in1(now) {
    if (!this.configuration) return [PID.STALL];
    const due = this.next < this.schedule.length
             && now >= this.configuredAt + this.schedule[this.next].at;
    let r = null;
    if (due) r = this.schedule[this.next].report;
    else if (this.idle && this.lastSent >= 0 && now - this.lastSent >= this.idle * 4 * MS) r = this.current;
    if (!r) return [PID.NAK];
    this.inFlight = { ep: 1, report: r, fromSchedule: due, now };
    return UsbDevice.data(this.toggle1, r);
  }

  endIn(acked) {
    const f = this.inFlight;
    this.inFlight = null;
    if (!f || !acked) return;
    if (f.ep === 0) {
      const e = this.ep0;
      if (f.status) { this.finish(f.now); return; }
      e.pos += f.n;
      e.toggle ^= 1;
      if (f.n < this.max0 || e.pos >= e.length) e.stage = 'status-out';
      return;
    }
    this.toggle1 ^= 1;
    this.current = f.report;
    this.lastSent = f.now;
    if (f.fromSchedule) { this.next++; this.typed++; }
  }

  get done() { return this.next >= this.schedule.length; }
}
