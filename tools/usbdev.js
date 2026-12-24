// =============================================================================
// usbdev.js - the USB device port, rtl/usbfs.sv with ROLE 1, on a machine
// =============================================================================
//
// b-updater's port: a full-speed function's endpoint 0.  Two layers:
//
// DeviceEngine is the engine alone, a packet at a time and no clock: the
// registers as rtl/usbfs.sv's header has them, and packetStart, packetByte
// and packetEnd, whose value is what the device answers.  It is held to the
// RTL by tests/usbdev-sim-check.mjs, which runs one random sequence on both.
//
// attachUsbDevice(m, { late, session }) puts it in a tools/sim.js machine's
// I/O page, `late' as tools/usb.js has it, with a PC on the other end of the
// cable: `session', a generator function that is given tools/usb-host.js's
// UsbHost and yields what the wire is to do.  THE WIRE HAS ITS TIMES: each
// packet's start, bytes and end come at the cycle they would, with its
// stuffing, at 12 Mbit/s of 25.2 MHz, so a program sees a SETUP arrive over
// one it is still reading, as on a board.  What has come is worked out when
// the program looks: at its loads and stores of the port and, with
// interrupts on, before every instruction.  SOFs are left out, as the
// engine ignores them.
//
// A session yields one of
//
//   { sleep: ms }      the value of the yield is undefined;
//   { attached: ms }   until D+ has been pulled up for ms;
//   { reset: ms }      SE0;
//   { packets }        a transaction: the host's packets, bytes from the PID
//                      on.  The value is the answer, from its PID on, or null
//                      for none; good data is ACKed;
//
// and what it returns, or throws, is the port's `result' or `failed', at
// which `onDone' is called.
//
// NOISE, with `noise: N': one transaction in N goes wrong, as in
// tools/usb.js: the device hears nothing, the host hears no answer, data is
// spoilt on its way to the host, or the host's ACK is lost.
// =============================================================================

import { loadSpec } from './isa.js';
import { crc16, packetBits } from './usb.js';

export const PID = { OUT: 0xe1, IN: 0x69, SETUP: 0x2d, SOF: 0xa5, DATA0: 0xc3, DATA1: 0x4b, ACK: 0xd2, NAK: 0x5a, STALL: 0x1e };
const HZ = 25.2e6, BIT = HZ / 12e6, MS = HZ / 1000;
const N = 128;                                 // a buffer's entries

export const isData = (p) => p[0] === PID.DATA0 || p[0] === PID.DATA1;
export const crcGood = (p) => p.length >= 3 && crc16(p.slice(1, -2)) === (p[p.length - 2] | p[p.length - 1] << 8);

// A token's address, endpoint and CRC5, after its PID.
export function token(pid, addr, endp = 0) {
  const v = addr | endp << 7;
  let c = 0x1f;
  for (let k = 0; k < 11; k++) c = c >> 1 ^ ((c ^ v >> k) & 1 ? 0x14 : 0);
  const w = v | (~c & 0x1f) << 11;
  return [pid, w & 0xff, w >> 8];
}
export function dataPacket(pid, bytes) {
  const c = crc16(bytes);
  return [pid, ...bytes, c & 0xff, c >> 8];
}

export class DeviceEngine {
  txm = new Array(N).fill(0); rxm = new Array(N).fill(0);
  txw = 0; rxw = 0; rxr = 0;
  attach = false; enables = 0; addr = 0;
  ready = false; out = false; setup = false; sent = false; breset = false; error = false;
  stall = false;
  // The packet before was this token, ours; or our answer to IN.
  tOut = false; tSetup = false; tIn = false;
  take = false; packet = [];
  se0 = false;                                 // the host holds the bus in reset

  // --- software's side ---
  writeData(w) { this.txm[this.txw] = w & 0x1ff; this.txw = (this.txw + 1) % N; }
  writeStatus(v) {
    if (v & 0x02) this.out = false;
    if (v & 0x04) this.setup = false;
    if (v & 0x08) this.sent = false;
    if (v & 0x10) this.breset = false;
    if (v & 0x20) this.error = false;
  }
  writeControl(v) {
    this.enables = v & 7;
    this.attach = !!(v & 8);
    this.addr = v >> 8 & 0x7f;
    if (v & 0x20) { this.txw = 0; this.ready = false; }
    if (!this.setup) {
      if (v & 0x10) this.stall = true;
      if (v & 0x80) this.ready = true;
    }
  }
  // The data word as it is, and the load's taking of its byte.
  get data() { return this.rxw << 8 | this.rxm[this.rxr]; }
  taken() { this.rxr = (this.rxr + 1) % N; }
  get status() {
    return (this.ready ? 1 : 0) | (this.out ? 2 : 0) | (this.setup ? 4 : 0) | (this.sent ? 8 : 0)
         | (this.breset ? 0x10 : 0) | (this.error ? 0x20 : 0) | (this.attach && !this.se0 ? 0x40 : 0);
  }
  get irq() {
    return !!(this.enables & 1 && (this.out || this.setup) || this.enables & 2 && this.sent
              || this.enables & 4 && this.breset);
  }

  // --- the wire's ---
  busReset() {                                 // SE0 has lasted 2.5 us
    if (!this.attach) return;
    this.breset = true;
    this.addr = 0;
    this.ready = this.stall = this.out = this.setup = this.tOut = this.tSetup = this.tIn = false;
  }
  packetStart() {
    this.packet = [];
    this.take = this.attach && (this.tSetup || this.tOut && !this.out && !this.setup);
    if (this.take) this.rxw = this.rxr = 0;
  }
  packetByte(b) {
    this.packet.push(b);
    if (this.take && this.rxw < N - 1) this.rxm[this.rxw++] = b;
  }
  // The packet's end: the device's answer, bytes from the PID on, or null.
  packetEnd() {
    if (!this.attach) return null;
    const p = this.packet, { tOut, tSetup, tIn } = this;
    this.tOut = this.tSetup = this.tIn = false;
    const t = token(p[0], this.addr), ours = p.length === 3 && p[1] === t[1] && p[2] === t[2];
    switch (p[0]) {
      case PID.SETUP: if (ours) { this.tSetup = true; this.out = this.setup = false; } return null;
      case PID.OUT: if (ours) this.tOut = true; return null;
      case PID.IN:
        if (!ours) return null;
        if (this.stall) return [PID.STALL];
        if (!this.ready) return [PID.NAK];
        this.tIn = true;
        return this.toSend();
      case PID.DATA0: case PID.DATA1:
        if (!crcGood(p)) return null;
        if (tSetup) {
          this.setup = true;
          this.rxr = 0;
          this.ready = this.stall = false;
          return [PID.ACK];
        }
        if (!tOut) return null;
        if (this.stall) return [PID.STALL];
        if (!this.take) return [PID.NAK];
        this.out = true;
        this.rxr = 0;
        return [PID.ACK];
      case PID.ACK:
        if (tIn) { this.ready = false; this.sent = true; }
        return null;
      default: return null;
    }
  }
  toSend() {
    const p = [];
    for (let k = 0; k < this.txw; k++) {
      p.push(this.txm[k] & 0xff);
      if (this.txm[k] & 0x100) return p;
    }
    this.error = true;                         // run dry
    return p.length ? p : null;
  }
}

export function attachUsbDevice(m, { late, session = null, host = null, io = loadSpec().cpu.io, noise = 0, onDone = () => {} } = {}) {
  const DATA = io.usb_data, STAT = io.usb_status, CTRL = io.usb_ctrl;
  const peek = m.peek.bind(m), poke = m.poke.bind(m);
  const engine = new DeviceEngine();
  const port = { engine, transactions: 0, noisy: 0, naks: 0, result: undefined, failed: null, done: false };

  // --- what the wire is to do, by time ---
  const queue = [];
  const at = (t, fn) => {
    let k = queue.length;
    while (k > 0 && queue[k - 1].t > t) k--;
    queue.splice(k, 0, { t, fn });
  };
  const advance = (t) => { while (queue.length && queue[0].t <= t) { const e = queue.shift(); e.fn(e.t); } };

  let seed = 1, turn = 0;
  const disturb = () => {
    if (!noise) return null;
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
    if (seed % noise) return null;
    port.noisy++;
    return ['lost', 'unheard', 'spoilt', 'unacked'][turn++ & 3];
  };

  // A packet to the device from s: when its J ends, and its end told to `end'.
  function send(bytes, s, end) {
    at(s, () => engine.packetStart());
    // Each byte is there once its last bit is; the end comes with the last,
    // and after it, being queued after it for the very same time.
    let t = s;
    bytes.forEach((b, k) => { t = s + (packetBits(bytes.slice(0, k + 1)) - 3) * BIT; at(t, () => engine.packetByte(b)); });
    at(t, (e) => end(engine.packetEnd(), e));
    return t + 3 * BIT;
  }
  function transaction(packets, s, then) {
    port.transactions++;
    const fault = disturb();
    let j = s;
    if (fault === 'lost') {
      for (const p of packets) j += (packetBits(p) + 2) * BIT;
      at(j + 18 * BIT, (t) => then(null, t));
      return;
    }
    packets.forEach((p, k) => {
      j = send(p, k ? j + 2 * BIT : s, k < packets.length - 1 ? () => {} : (answer, e) => {
        const jEnd = e + 3 * BIT;
        if (!answer || fault === 'unheard' ) { at(jEnd + 18 * BIT, (t) => then(null, t)); return; }
        if (answer[0] === PID.NAK) port.naks++;
        const done = jEnd + (5 + packetBits(answer)) * BIT;
        if (!isData(answer)) { at(done, (t) => then(answer, t)); return; }
        if (fault === 'spoilt') { answer = answer.slice(); answer[1] ^= 1; }
        if (!crcGood(answer) || fault === 'unacked') { at(done, (t) => then(answer, t)); return; }
        const acked = send([PID.ACK], done + 2 * BIT, () => {});
        at(acked, (t) => then(answer, t));
      });
    });
  }

  // --- the session, a step at a time ---
  let run = null, waiting = null;              // for D+: { ms, value }
  const finish = () => { port.done = true; onDone(port); };
  function resume(value, t) {
    let r;
    try { r = run.next(value); } catch (e) { port.failed = e; finish(); return; }
    if (r.done) { port.result = r.value; finish(); return; }
    const w = r.value;
    if (w.packets) transaction(w.packets, t + 2 * BIT, resume);
    else if (w.reset !== undefined) {
      engine.se0 = true;
      at(t + 2.54e-6 * HZ, () => engine.busReset());
      at(t + w.reset * MS, (e) => { engine.se0 = false; resume(undefined, e); });
    } else if (w.attached !== undefined) { waiting = { ms: w.attached }; pulled(t); }
    else at(t + w.sleep * MS, (e) => resume(undefined, e));
  }
  // D+ is up, or has changed: a wait for it starts, or starts again.
  function pulled(t) {
    if (!waiting) return;
    const w = waiting = { ms: waiting.ms };
    if (engine.attach) at(t + w.ms * MS, (e) => { if (waiting === w) { waiting = null; resume(undefined, e); } });
  }
  if (session) { run = session(host); at(m.cyc, (t) => resume(undefined, t)); }

  // --- the words, as tools/usb.js has them ---
  let dataLo = null, dataCount = -1, ctrlLo = null, ctrlCount = -1;
  const control = (v, t) => {
    const was = engine.attach;
    engine.writeControl(v);
    if (engine.attach !== was) pulled(t);
  };
  // A low byte stored alone, by st8: seen for what it is an instruction on.
  // In the control word it is in both lanes, as the processor drives it.
  const settle = () => {
    if (dataLo !== null && m.count !== dataCount) { const v = dataLo; dataLo = null; engine.writeData(v); }
    if (ctrlLo !== null && m.count !== ctrlCount) { const v = ctrlLo; ctrlLo = null; control(v | v << 8, m.cyc); }
    advance(m.cyc);
  };
  m.poke = (a, v) => {
    a &= 0xffff;
    if (a < DATA || a > CTRL + 1) return poke(a, v);
    settle();
    if (a === DATA) { dataLo = v & 0xff; dataCount = m.count; }
    else if (a === DATA + 1 && dataLo !== null) { const lo = dataLo; dataLo = null; engine.writeData(lo | (v & 1) << 8); }
    else if (a === STAT) engine.writeStatus(v);
    else if (a === CTRL) { ctrlLo = v & 0xff; ctrlCount = m.count; }
    else if (a === CTRL + 1 && ctrlLo !== null) { const lo = ctrlLo; ctrlLo = null; control(lo | (v & 0xff) << 8, m.cyc); }
    return poke(a, v);
  };
  let hi = 0;                                  // a word's high byte, with its low one
  m.peek = (a) => {
    a &= 0xffff;
    if (a < DATA || a >= CTRL || !late()) return peek(a);
    if (a & 1) return hi;
    settle();
    const w = a === STAT ? engine.status : engine.data;
    if (a === DATA) engine.taken();
    hi = w >> 8;
    return w & 0xff;
  };
  port.irq = () => { settle(); return engine.irq; };
  return port;
}
