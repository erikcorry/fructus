// =============================================================================
// usb.js - the USB host port, rtl/usb.sv, on a tools/sim.js machine
// =============================================================================
//
// attachUsb(m, { late, devices }) adds the port's three words, [cpu.io]
// usb_data, usb_status and usb_ctrl, to a machine with the I/O page: `late'
// says whether a load is in the late bit's window, tools/gpu.js's late(), and
// `devices' is what is plugged into connectors 0 and 1 - objects with the
// interface below, tools/usb-keyboard.js's for one, or null for nothing.
//
// A TRANSACTION AT A TIME, NOT A BIT.  GO hands the packets stored to the
// device on the connector `port' picks, at once, and the device answers at
// once; what the timing of the wire decides - when the answer's EOP comes,
// the timeout, the end of the ACK and so of `busy' - is worked out from the
// packets' lengths in bits, stuffing and all, at 1.5 Mbit/s of the system's
// 25.175 MHz, and the status read against the cycle count.  Close to
// rtl/usb.sv, not exact: tests/usb-check.mjs holds the RTL to the bits.
//
// AS THE HARDWARE HAS IT otherwise: stores to usb_data append {last, byte},
// bit 8 only from a whole word; GO sends them as packets, the entries up to
// each with `last', and one run out before its last byte ends there with
// `error' - and reaches the device spoilt; GO again sends the same; CLEAR
// empties them; sixteen stores wrap, as the RTL's 4-bit pointer does.
// Loads of usb_data, in the window, take the answer's bytes from the PID
// on.  ACK with GO ACKs an answer with a good CRC16.  `frame' comes every
// 32 lines of the display's, as tools/fpga-system.sv makes it.  The interrupt is eop, timeout and frame, each if enabled.
//
// THE DEVICE, for each transaction:
//
//   transaction(packets, now) - packets: the host's, each an array of bytes
//       from the PID on, with `spoilt' set on one run out; now: the cycle
//       count.  Returns the answer, bytes from the PID on with any CRC, or
//       null for none.
//   endIn(acked) - after an answer that was data: whether the host ACKed.
//   busReset() - its connector's reset bit has been set and cleared.
//   suspend() - 3 ms passed with no packet and no keep-alive.
//   plugged(now) - optional: false while it is unplugged, when its wire
//       is SE0 and nothing answers.
//
// WITH fullSpeed, rtl/usbfs.sv's host role instead, its registers a superset:
// control bits 10 and 11 say connector 0's, 1's device is full speed, and a
// transaction there goes at 12 Mbit/s; bit 12 that it is for a low-speed
// device behind a hub there, which takes low speed's rate and a PRE before
// each packet out, and the device has transaction's third argument
// { pre: true } - tools/usb-hub.js passes only that on to a low-speed one; the buffers are 127 entries; a load
// of usb_data's high byte, DATA + 1, has the count received, and the
// status's stops at 15; the frame is exactly 1 ms, 25200 cycles of the 25.2
// MHz the HDMI builds run at.  A device with `fullSpeed' set idles in J
// with D+ high.  Without fullSpeed here, such a device is there and never
// answers.
//
// A suspended device is woken by the next transaction, which it misses:
// as near as this comes to a resume's ten milliseconds.
//
// NOISE, with `noise: N': one transaction in N, picked by a fixed
// pseudo-random sequence, goes wrong in one of four ways, in turn - the
// host's packets never reach the device; the device's answer never reaches
// the host; a DATA answer has a bit flipped, so the port does not ACK it;
// the port's ACK of one never reaches the device - which a driver's
// retries and toggles are for.  `port.noisy' counts them.
// =============================================================================

import { loadSpec } from './isa.js';

export const HZ = 25.175e6;
export const BIT = HZ / 1.5e6;                 // cycles a bit at low speed
export const FRAME = 32 * 800;                 // 32 display lines, 1.016 ms at 25.2 MHz
const SUSPEND = 3 * FRAME;

// A packet's bits on the wire from its SYNC to the end of its EOP's J:
// a stuffed 0 after every six 1s, and three bits of EOP.
export function packetBits(bytes) {
  let n = 0, ones = 0;
  for (const b of [0x80, ...bytes])
    for (let k = 0; k < 8; k++) {
      n++;
      if ((b >> k) & 1) { if (++ones === 6) { n++; ones = 0; } }
      else ones = 0;
    }
  return n + 3;
}

export function crc16(bytes) {
  let c = 0xffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1;
  }
  return ~c & 0xffff;
}

// A data packet's CRC16 is good, as the port's residue check finds it.
const crcGood = (p) => p.length >= 3 && crc16(p.slice(1, -2)) === (p[p.length - 2] | p[p.length - 1] << 8);

export function attachUsb(m, { late, devices = [null, null], io = loadSpec().cpu.io, noise = 0,
                                 fullSpeed = false } = {}) {
  const DATA = io.usb_data, STAT = io.usb_status, CTRL = io.usb_ctrl;
  const N = fullSpeed ? 128 : 16;              // a buffer's entries; one fewer kept received
  const FRAME_AT = fullSpeed ? 25200 : FRAME;
  const SETTINGS = fullSpeed ? 0x1c7f : 0x07f;
  const peek = m.peek.bind(m), poke = m.poke.bind(m);
  const now = () => m.cyc;

  const txm = new Array(N).fill(0);            // {last, byte}, as 9 bits
  const rxm = new Array(N).fill(0);
  let txw = 0, rxw = 0, rxr = 0;
  let ctrl = 0;                                // the settings, commands aside
  let doneAt = 0, eopAt = Infinity, tmoAt = Infinity, replyAt = Infinity;
  let crcOk = false, error = false, frameCleared = 0, pendingCount = 0;
  let crcShown = false;                        // crc_ok, the last answer's, kept as the RTL's register is
  let dataCount = -1, ctrlLo = null, ctrlCount = -1;
  const resetFrom = [-1, -1];
  const quietFrom = [0, 0];                    // when each wire last saw traffic

  let seed = 1, turn = 0;
  const disturb = () => {
    if (!noise) return null;
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
    if (seed % noise) return null;
    port.noisy++;
    return ['lost', 'unheard', 'spoilt', 'unacked'][turn++ & 3];
  };

  const port = {
    devices, transactions: 0, noisy: 0,
    get ctrl() { return ctrl; },
  };

  const keepalive = () => (ctrl & 0x008) !== 0;
  const plugged = (k, t) => devices[k] !== null && (!devices[k].plugged || devices[k].plugged(t));
  const which = () => (ctrl & 0x040) ? 1 : 0;
  // A bit on connector k, in cycles.
  const bitOf = (k) => fullSpeed && (ctrl & (k ? 0x800 : 0x400)) ? HZ / 12e6 : BIT;

  // A wire with keep-alive on is never quiet; one without it has been
  // since its last packet or since keep-alive went off.
  function suspendCheck(k, t) {
    const d = devices[k];
    if (!d || keepalive()) return;
    if (t - quietFrom[k] > SUSPEND && !d.suspended) d.suspend();
  }

  function go(ack, t) {
    const k = which(), d = devices[k];
    // Behind a hub at low speed, bit 12: low speed's rate, and before each
    // packet out a PRE, its SYNC and PID and four bits of J at full speed.
    const pre = fullSpeed && (ctrl & 0x1000) !== 0;
    const BIT = pre ? HZ / 1.5e6 : bitOf(k);
    const PRE = pre ? 21 * HZ / 12e6 : 0;
    const s = Math.max(t, doneAt + 2 * BIT);
    eopAt = tmoAt = replyAt = Infinity;
    // The packets: entries to one with `last'; the last run out is spoilt.
    const packets = [];
    let cur = [];
    for (let i = 0; i < txw; i++) {
      cur.push(txm[i] & 0xff);
      if (txm[i] & 0x100) { packets.push(cur); cur = []; }
    }
    if (cur.length || !packets.length) { cur.spoilt = true; packets.push(cur); error = true; }
    let end = s;
    packets.forEach((p, i) => { end += PRE + packetBits(p) * BIT + (i ? 2 * BIT : 0); });
    port.transactions++;
    for (let j = 0; j < 2; j++) suspendCheck(j, s);
    if (keepalive()) quietFrom[0] = quietFrom[1] = s;
    quietFrom[k] = end;
    let reply = null;
    const fault = plugged(k, s) ? disturb() : null;
    if (plugged(k, s) && !(ctrl & (k ? 0x020 : 0x010)) && fault !== 'lost'
        && (fullSpeed || !d.fullSpeed)) {
      if (d.suspended) d.suspended = false;     // woken, and the packet missed
      else reply = d.transaction(packets, s, { pre });
    }
    const replyData = reply && ((reply[0] & 0x0f) === 0x03 || (reply[0] & 0x0f) === 0x0b);
    if (reply && fault === 'unheard') {
      if (replyData) d.endIn(false);
      reply = null;
    }
    if (replyData && fault === 'spoilt') {
      reply = reply.slice();
      reply[1] ^= 0x01;                         // a byte of the data, or of the CRC
    }
    if (!reply) {
      tmoAt = end + 17 * BIT;
      doneAt = tmoAt;
      return;
    }
    replyAt = end + 3 * BIT;
    eopAt = replyAt + (packetBits(reply) - 2) * BIT;
    const n = Math.min(reply.length, N - 1);
    for (let i = 0; i < n; i++) rxm[i] = reply[i];
    rxr = 0;                                    // read from the PID on
    if (reply.length > N - 1) error = true;
    pendingCount = n;
    crcOk = crcGood(reply);
    const isData = (reply[0] & 0x0f) === 0x03 || (reply[0] & 0x0f) === 0x0b;
    if (ack && crcOk) {
      doneAt = eopAt + 4 * BIT + PRE + packetBits([0xd2]) * BIT;
      if (isData) d.endIn(fault !== 'unacked');
    } else {
      doneAt = eopAt + 2 * BIT;
      if (isData) d.endIn(false);
    }
    quietFrom[k] = doneAt;
  }

  // A control word: its low byte stored alone, by st8, is in both lanes.
  function control(v, t) {
    const was = ctrl;
    ctrl = v & SETTINGS;
    for (let k = 0; k < 2; k++) {
      const bit = k ? 0x020 : 0x010;
      if (!(was & bit) && (ctrl & bit)) resetFrom[k] = t;
      if ((was & bit) && !(ctrl & bit)) {
        resetFrom[k] = -1;
        quietFrom[k] = t;
        if (devices[k]) { devices[k].suspended = false; devices[k].busReset(); }
      }
    }
    if ((was & 0x008) && !keepalive()) quietFrom[0] = quietFrom[1] = t;
    if (v & 0x200) txw = 0;
    if (v & 0x080) go((v & 0x100) !== 0, t);
  }
  function settle() {
    if (ctrlLo !== null && m.count !== ctrlCount) {
      const lo = ctrlLo;
      ctrlLo = null;
      control(lo | lo << 8, now());
    }
  }

  function status(t) {
    const busy = t < doneAt;
    const eop = t >= eopAt, tmo = t >= tmoAt;
    if (eop) crcShown = crcOk;
    if (t >= replyAt) rxw = pendingCount;
    const frame = Math.floor(t / FRAME_AT) > frameCleared;
    const line = (k) => {
      if (!plugged(k, t) || resetFrom[k] >= 0) return 0;
      return devices[k].fullSpeed ? 1 : 2;      // J: D+ high at full speed, D- at low
    };
    return (busy ? 1 : 0) | (eop ? 0x002 : 0) | (crcShown ? 0x004 : 0) | (tmo ? 0x008 : 0)
         | (frame ? 0x010 : 0) | (error ? 0x020 : 0) | line(0) << 6 | line(1) << 8 | Math.min(rxw, 15) << 10;
  }

  m.poke = (a, v) => {
    a &= 0xffff;
    settle();
    const t = now();
    if (a === DATA) {
      txm[txw] = v & 0xff;
      txw = (txw + 1) % N;
      dataCount = m.count;
    } else if (a === DATA + 1) {
      if (m.count === dataCount) txm[(txw + N - 1) % N] |= (v & 1) << 8;
    } else if (a === STAT) {
      const s = status(t);
      if ((v & 0x002) && (s & 0x002)) eopAt = Infinity;   // crc_ok stays
      if ((v & 0x008) && (s & 0x008)) tmoAt = Infinity;
      if (v & 0x010) frameCleared = Math.floor(t / FRAME_AT);
      if (v & 0x020) error = false;
    } else if (a === CTRL) {
      ctrlLo = v & 0xff;
      ctrlCount = m.count;
    } else if (a === CTRL + 1 && ctrlLo !== null && m.count === ctrlCount) {
      const lo = ctrlLo;
      ctrlLo = null;
      control(lo | (v & 0xff) << 8, t);
    }
    poke(a, v);
  };

  let hiStatus = null;
  m.peek = (a) => {
    a &= 0xffff;
    if (a < DATA || a >= CTRL || !late()) return peek(a);
    settle();
    const t = now();
    if (a === STAT) { const s = status(t); hiStatus = s >> 8; return s & 0xff; }
    if (a === STAT + 1) { const v = hiStatus ?? status(t) >> 8; hiStatus = null; return v; }
    if (a === DATA) {
      if (t >= replyAt) rxw = pendingCount;
      const v = rxm[rxr];
      rxr = (rxr + 1) % N;
      return v;
    }
    if (fullSpeed) {                            // DATA + 1: the count received
      if (t >= replyAt) rxw = pendingCount;
      return rxw;
    }
    return 0;                                   // DATA + 1
  };

  // The interrupt: [cpu.irq] usb, for fcc-run's m.irq.
  port.irq = () => {
    settle();
    const s = status(now());
    return ((ctrl & 0x001) && (s & 0x002)) || ((ctrl & 0x002) && (s & 0x008))
        || ((ctrl & 0x004) && (s & 0x010));
  };

  return port;
}
