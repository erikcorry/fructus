// =============================================================================
// usb-host.js - a PC's side of endpoint 0, for tools/usbdev.js's sessions
// =============================================================================
//
// UsbHost's methods are generators, to be called with yield* from a session,
// which tools/fcc-run.mjs --usb-host FILE takes as FILE's default export:
//
//   export default function* (host) {
//     yield* host.enumerate();
//     const d = yield* host.controlIn(0xc0, 2, 0, 0, 100);
//     yield* host.controlOut(0x40, 1, 0, 0, [1, 2, 3]);
//     return 'what --stats says of it';
//   }
//
// A CONTROL TRANSFER is as Linux's host does one: a NAK is asked again,
// for 5 s, or 500 ms while it enumerates; no answer, or a spoilt one, three times running fails it; data
// whose toggle is the last one's again is ACKed and dropped; a short packet
// ends the data.  It throws a UsbError, whose `stall' says that the device
// refused.  ENUMERATION tries three times from the bus's reset, as a lost ACK
// to SET_ADDRESS leaves the two sides with different addresses.
// =============================================================================

import { PID, token, dataPacket, isData, crcGood } from './usbdev.js';

export class UsbError extends Error {
  constructor(what, stall = false) { super(what); this.stall = stall; }
}

export class UsbHost {
  constructor({ nakGap = 0.05, nakLimit = 5000 } = {}) {
    Object.assign(this, { nakGap, nakLimit, address: 0, max0: 8, device: null, config: null });
  }

  *sleep(ms) { yield { sleep: ms }; }

  // A transaction until it is answered with other than a NAK.
  *ask(packets, what) {
    for (let fails = 0, waited = 0; ;) {
      const a = yield { packets };
      if (a && a[0] === PID.STALL) throw new UsbError(`${what}: STALL`, true);
      if (a && a[0] === PID.NAK) {
        if (packets[0][0] === PID.SETUP) throw new UsbError(`${what}: a NAK to a SETUP`);
        fails = 0;
        if ((waited += this.nakGap) > this.nakLimit) throw new UsbError(`${what}: NAKs for ${this.nakLimit} ms`);
        yield { sleep: this.nakGap };
      } else if (a && (a[0] === PID.ACK || isData(a) && crcGood(a))) return a;
      else if (++fails === 3) throw new UsbError(`${what}: no good answer`);
    }
  }
  *setup(type, request, value, index, length) {
    const what = `request ${request} (0x${type.toString(16)})`;
    yield* this.ask([token(PID.SETUP, this.address),
      dataPacket(PID.DATA0, [type, request, value & 0xff, value >> 8, index & 0xff, index >> 8, length & 0xff, length >> 8])], what);
    return what;
  }
  // Data in with this toggle.
  *in(pid, what) {
    for (;;) {
      const a = yield* this.ask([token(PID.IN, this.address)], what);
      if (a[0] === pid) return a.slice(1, -2);
      if (!isData(a)) throw new UsbError(`${what}: 0x${a[0].toString(16)} to an IN`);
    }
  }
  *out(pid, bytes, what) {
    const a = yield* this.ask([token(PID.OUT, this.address), dataPacket(pid, bytes)], what);
    if (a[0] !== PID.ACK) throw new UsbError(`${what}: 0x${a[0].toString(16)} to an OUT`);
  }

  *controlIn(type, request, value, index, length) {
    const what = yield* this.setup(type, request, value, index, length), d = [];
    for (let pid = PID.DATA1; d.length < length; pid ^= PID.DATA0 ^ PID.DATA1) {
      const p = yield* this.in(pid, `${what}'s data`);
      if (p.length > this.max0 || d.length + p.length > length) throw new UsbError(`${what}: too much data`);
      d.push(...p);
      if (p.length < this.max0) break;
    }
    yield* this.out(PID.DATA1, [], `${what}'s status`);
    return Uint8Array.from(d);
  }
  *controlOut(type, request, value, index, data = []) {
    const what = yield* this.setup(type, request, value, index, data.length);
    let pid = PID.DATA1;
    for (let k = 0; k < data.length; k += this.max0, pid ^= PID.DATA0 ^ PID.DATA1)
      yield* this.out(pid, [...data.slice(k, k + this.max0)], `${what}'s data`);
    const s = yield* this.in(PID.DATA1, `${what}'s status`);
    if (s.length) throw new UsbError(`${what}: ${s.length} bytes for a status`);
  }

  *enumerate(address = 5) {
    const { nakLimit } = this;
    for (let left = 2; ; left--) {
      try {
        this.nakLimit = 500;                   // the specification's, for these
        yield { attached: 100 };
        Object.assign(this, { address: 0, max0: 8 });
        yield { reset: 15 };
        yield { sleep: 10 };
        this.max0 = (yield* this.controlIn(0x80, 6, 0x100, 0, 8))[7];
        yield* this.controlOut(0x00, 5, address, 0);
        yield { sleep: 2 };
        this.address = address;
        this.device = yield* this.controlIn(0x80, 6, 0x100, 0, 18);
        const head = yield* this.controlIn(0x80, 6, 0x200, 0, 9);
        this.config = yield* this.controlIn(0x80, 6, 0x200, 0, head[2] | head[3] << 8);
        yield* this.controlOut(0x00, 9, this.config[5], 0);
        return;
      } catch (e) {
        if (!(e instanceof UsbError) || !left) throw e;
      } finally { this.nakLimit = nakLimit; }
    }
  }
}
