// =============================================================================
// usb-keyboard.js - a low-speed USB keyboard, for tools/usb.js's connectors
// =============================================================================
//
// new UsbKeyboard({ text }) is a HID boot keyboard, as the cheap wired ones
// are, that types `text' once it has been configured: each character a key
// pressed, with shift for the shifted ones, and released, US layout; a
// control character other than BS, HT, LF and ESC is control and its letter,
// 0x01 control-A to 0x1a control-Z.
//
// WHAT IT CHECKS, as a device would, by ignoring what fails: a token's PID
// check bits and CRC5, a DATA packet's CRC16, the address.  A packet it
// ignores is no answer, so the host times out.
//
// ENDPOINT 0, the control transfers: GET_DESCRIPTOR for the device, the
// configuration (with its interface, HID and endpoint descriptors), and the
// report descriptor; SET_ADDRESS, from the status stage's end, as the spec
// has it; SET_CONFIGURATION and GET_CONFIGURATION; HID's SET_IDLE, GET_IDLE,
// SET_PROTOCOL, GET_PROTOCOL and SET_REPORT, the LEDs, which it keeps.
// Anything else STALLs until the next SETUP.  A DATA stage goes 8 bytes a
// packet, DATA1 first; a SETUP always ACKs and starts over.
//
// ENDPOINT 1, interrupt IN, 8 bytes, 10 ms: NAK until a report is due, then
// the report with the endpoint's toggle, which flips when the host ACKs -
// and the same report again, same toggle, if it does not.  Reports are
// delivered in order, every one, however slowly the host polls: what a
// keyboard would lose, a test should not.  With SET_IDLE's duration
// non-zero the current report is sent again each time it runs out; the
// default is 500 ms, as boot keyboards have it, and SET_IDLE 0 turns that
// off.  STALL before SET_CONFIGURATION.
//
// TIME is the port's cycle count at 25.175 MHz: typing starts `start' ms
// after SET_CONFIGURATION, each key held `hold' ms, the next `every' ms on.
//
// UNPLUGGED, with `unplug: [from, to]' in ms of the machine's time: its wire
// is SE0 and it answers nothing, and plugged in again it has lost its
// address and configuration, as a device that lost its power has.  The
// typing goes on from where it stopped, `start' ms after it is configured
// again - a release first if a key was down.  `configurations' counts the
// SET_CONFIGURATIONs.
// =============================================================================

import { crc16 } from './usb.js';

export const PID = { OUT: 0xe1, IN: 0x69, SETUP: 0x2d, DATA0: 0xc3, DATA1: 0x4b,
                     ACK: 0xd2, NAK: 0x5a, STALL: 0x1e };
const MS = 25175;

export function crc5(bits11) {
  let c = 0x1f;
  for (let i = 0; i < 11; i++, bits11 >>= 1)
    c = ((c ^ bits11) & 1) ? (c >> 1) ^ 0x14 : c >> 1;
  return c ^ 0x1f;
}

// pid.codes' test VID and PID: a device that is no product.
const DEVICE = [0x12, 0x01, 0x10, 0x01, 0x00, 0x00, 0x00, 0x08, 0x09, 0x12, 0x01, 0x00,
                0x00, 0x01, 0x00, 0x00, 0x00, 0x01];
// The boot keyboard's report, HID 1.11 appendix B.1.
const REPORT = [0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x05, 0x07, 0x19, 0xe0, 0x29, 0xe7,
                0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02, 0x95, 0x01,
                0x75, 0x08, 0x81, 0x01, 0x95, 0x05, 0x75, 0x01, 0x05, 0x08, 0x19, 0x01,
                0x29, 0x05, 0x91, 0x02, 0x95, 0x01, 0x75, 0x03, 0x91, 0x01, 0x95, 0x06,
                0x75, 0x08, 0x15, 0x00, 0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65,
                0x81, 0x00, 0xc0];
const HID = [0x09, 0x21, 0x11, 0x01, 0x00, 0x01, 0x22, REPORT.length, 0x00];
const CONFIG = [0x09, 0x02, 34, 0x00, 0x01, 0x01, 0x00, 0x80, 50,
                0x09, 0x04, 0x00, 0x00, 0x01, 0x03, 0x01, 0x01, 0x00,
                ...HID,
                0x07, 0x05, 0x81, 0x03, 0x08, 0x00, 10];
export const DESCRIPTORS = { DEVICE, CONFIG, REPORT, HID };

// Characters to the keys that type them, {usage, mods} each: mods 0x02
// left shift, 0x01 left control, 0x40 the right alt, AltGr.  One map a
// layout, US, UK and DK, as Windows has them, written out here apart from
// crt/events-usb-keyboard.c's tables so that each checks the other.  A character
// with an accent is DK's dead key and then its letter, by Unicode's own
// decomposition; \0 is control-space, which goes to the next layout, and
// \x1f is Caps Lock, \x1e Num Lock, \x1d the keypad's 7 and \x1c its 5.
const S = 0x02, A = 0x40;
const LAYOUTS = [new Map(), new Map(), new Map()];
{
  const [us, uk, dk] = LAYOUTS;
  const put = (m, c, usage, mods = 0) => m.set(c, [{ usage, mods }]);
  for (const m of LAYOUTS) {
    for (let i = 0; i < 26; i++) {
      put(m, String.fromCharCode(97 + i), 0x04 + i);
      put(m, String.fromCharCode(65 + i), 0x04 + i, S);
    }
    '1234567890'.split('').forEach((c, i) => put(m, c, 0x1e + i));
    put(m, '\n', 0x28); put(m, '\x1b', 0x29); put(m, '\b', 0x2a); put(m, '\t', 0x2b); put(m, ' ', 0x2c);
    put(m, '\0', 0x2c, 0x01);
    put(m, '\x1f', 0x39); put(m, '\x1e', 0x53); put(m, '\x1d', 0x5f); put(m, '\x1c', 0x5d);
    for (let i = 0; i < 26; i++) {
      const c = String.fromCharCode(1 + i);
      if (!m.has(c)) put(m, c, 0x04 + i, 0x01);
    }
  }
  for (const m of [us, uk]) {
    '!@#$%^&*()'.split('').forEach((c, i) => put(m, c, 0x1e + i, S));
    const pairs = ['-_', '=+', '[{', ']}', '\\|', null, ';:', '\'"', '`~', ',<', '.>', '/?'];
    pairs.forEach((p, i) => { if (p) { put(m, p[0], 0x2d + i); put(m, p[1], 0x2d + i, S); } });
  }
  put(uk, '"', 0x1f, S); put(uk, '\u00a3', 0x20, S); put(uk, '\u20ac', 0x21, A); put(uk, '@', 0x34, S);
  put(uk, '#', 0x32); put(uk, '~', 0x32, S); put(uk, '\u00ac', 0x35, S); put(uk, '\u00a6', 0x35, A);
  put(uk, '\\', 0x64); put(uk, '|', 0x64, S);
  'aeiou'.split('').forEach((v) => put(uk, String.fromCharCode(v === 'a' ? 0xe1 : v === 'e' ? 0xe9 : v === 'i' ? 0xed : v === 'o' ? 0xf3 : 0xfa), 0x04 + v.charCodeAt(0) - 97, A));
  const row = (usage, plain, shifted, altgr) => {
    if (plain) put(dk, plain, usage);
    if (shifted) put(dk, shifted, usage, S);
    if (altgr) put(dk, altgr, usage, A);
  };
  row(0x1e, null, '!'); row(0x1f, null, '"', '@'); row(0x20, null, '#', '\u00a3'); row(0x21, null, '\u00a4', '$');
  row(0x22, null, '%', '\u20ac'); row(0x23, null, '&'); row(0x24, null, '/', '{'); row(0x25, null, '(', '[');
  row(0x26, null, ')', ']'); row(0x27, null, '=', '}'); row(0x2d, '+', '?'); row(0x2e, null, null, '|');
  row(0x2f, '\u00e5', '\u00c5'); row(0x32, "'", '*'); row(0x33, '\u00e6', '\u00c6'); row(0x34, '\u00f8', '\u00d8');
  row(0x35, '\u00bd', '\u00a7'); row(0x36, ',', ';'); row(0x37, '.', ':'); row(0x38, '-', '_');
  row(0x64, '<', '>', '\\'); row(0x10, null, null, '\u00b5');
  // The dead keys, by the combining mark each puts on its letter.
  const dead = { '\u0301': { usage: 0x2e, mods: 0 }, '\u0300': { usage: 0x2e, mods: S },
                 '\u0308': { usage: 0x30, mods: 0 }, '\u0302': { usage: 0x30, mods: S },
                 '\u0303': { usage: 0x30, mods: A } };
  const spacing = { '\u0301': '\u00b4', '\u0300': '`', '\u0308': '\u00a8', '\u0302': '^', '\u0303': '~' };
  for (const [mark, k] of Object.entries(dead)) dk.set(spacing[mark], [k, { usage: 0x2c, mods: 0 }]);
  dk.dead = dead;
}

// The keys for c in layout l, or undefined.
function keysOf(l, c) {
  const m = LAYOUTS[l];
  if (m.has(c)) return m.get(c);
  const d = c.normalize('NFD');
  if (m.dead && d.length === 2 && m.dead[d[1]] && m.has(d[0])) return [m.dead[d[1]], ...m.get(d[0])];
  return undefined;
}
export const keyOf = (c) => keysOf(0, c)?.[0];

const report = (mods, usage) => [mods, 0, usage, 0, 0, 0, 0, 0];

export class UsbKeyboard {
  constructor({ text = '', start = 20, hold = 15, every = 30, unplug = null } = {}) {
    this.schedule = [];
    this.start = start * MS;
    this.unplug = unplug && unplug.map((ms) => ms * MS);
    this.off = false;
    this.configurations = 0;
    this.next = 0;                        // the next report of the schedule
    let at = start * MS;
    let l = 0;                            // the layout, as control-space moves it
    for (const c of text) {
      for (const k of keysOf(l, c) ?? []) {
        this.schedule.push({ at, report: report(k.mods, k.usage) });
        this.schedule.push({ at: at + hold * MS, report: report(0, 0) });
        at += every * MS;
      }
      if (c === '\0') l = (l + 1) % LAYOUTS.length;
    }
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
    this.idle = 125;                      // 500 ms, in 4 ms
    this.ep0 = { stage: 'idle', stall: false };
    this.toggle1 = 0;
    this.current = report(0, 0);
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
    if (type === 0x80 && req === 6) {
      if (desc === 1) send(DEVICE);
      else if (desc === 2) send(CONFIG);
      else e.stall = true;
    } else if (type === 0x81 && req === 6 && index === 0) {
      if (desc === 0x22) send(REPORT);
      else if (desc === 0x21) send(HID);
      else e.stall = true;
    } else if (type === 0x00 && req === 5) none();
    else if (type === 0x00 && req === 9 && (value === 0 || value === 1)) none();
    else if (type === 0x80 && req === 8) send([this.configuration]);
    else if (type === 0x21 && req === 0x0a) none();             // SET_IDLE
    else if (type === 0xa1 && req === 0x02) send([this.idle]);  // GET_IDLE
    else if (type === 0x21 && req === 0x0b) none();             // SET_PROTOCOL
    else if (type === 0xa1 && req === 0x03) send([this.protocol]);
    else if (type === 0x21 && req === 0x09 && length === 1) { e.stage = 'out'; }  // SET_REPORT
    else e.stall = true;
    return [PID.ACK];
  }

  in0(now) {
    const e = this.ep0;
    if (e.stall) return [PID.STALL];
    if (e.stage === 'in') {
      const chunk = e.data.slice(e.pos, e.pos + 8);
      this.inFlight = { ep: 0, n: chunk.length };
      return UsbKeyboard.data(e.toggle, chunk);
    }
    if (e.stage === 'status-in') {
      this.inFlight = { ep: 0, n: 0, status: true, now };
      return UsbKeyboard.data(1, []);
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
    return UsbKeyboard.data(this.toggle1, r);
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
      if (f.n < 8 || e.pos >= e.length) e.stage = 'status-out';
      return;
    }
    this.toggle1 ^= 1;
    this.current = f.report;
    this.lastSent = f.now;
    if (f.fromSchedule) { this.next++; this.typed++; }
  }

  get done() { return this.next >= this.schedule.length; }

  // A live keyboard's keys, as they are now: the modifiers' byte and up to
  // six usages, more being ErrorRollOver.  A report the host has yet to take
  // is sent after the ones before it.
  live(mods, usages) {
    const r = [mods, 0, 0, 0, 0, 0, 0, 0];
    if (usages.length > 6) r.fill(0x01, 2);
    else usages.forEach((u, i) => { r[2 + i] = u; });
    this.schedule.push({ at: 0, report: r });
  }
}
