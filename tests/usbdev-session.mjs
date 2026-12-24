// usbdev-session.mjs - what tests/usbdev-sim-check.mjs has a PC do to
// tests/usbdev.c, for tools/fcc-run.mjs --usb-host.
import { UsbError } from '../tools/usb-host.js';

const must = (ok, what) => { if (!ok) throw new Error(what); };

export default function* (host) {
  let sizes = 0;
  // A SETUP lost or a transfer that fails for noise is a PC's to try again.
  const again = function* (transfer) {
    for (let left = 5; ; left--)
      try { return yield* transfer(); } catch (e) { if (!(e instanceof UsbError) || e.stall || !left) throw e; }
  };
  for (const round of [5, 77]) {
    yield* host.enumerate(round);
    must(host.max0 === 64 && host.device.length === 18 && host.config.length === 18, 'the descriptors');
    for (const n of [0, 1, 63, 64, 65, 128, 300, 7]) {
      const data = Array.from({ length: n }, (_, k) => (k * 37 + n + round) & 0xff);
      yield* again(() => host.controlOut(0x40, 1, 0, 0, data));
      for (const ask of [n, 300]) {            // all of it, and more than there is
        const back = yield* again(() => host.controlIn(0xc0, 2, 0, 0, ask));
        must(back.length === n && data.every((b, k) => back[k] === b), `${n} bytes, ${ask} asked for: ${back.length} back`);
      }
      sizes++;
    }
    let refused = false;
    try { yield* again(() => host.controlIn(0xc0, 9, 0, 0, 4)); } catch (e) { refused = e.stall; if (!refused) throw e; }
    must(refused, 'an unknown request was not refused');
    // The next SETUP ends the STALL; and one ends a transfer half done.
    yield* again(() => host.controlIn(0x80, 6, 0x100, 0, 18));
    yield* again(function* () {
      const what = yield* host.setup(0xc0, 2, 0, 0, 300);
      return yield* host.in(0x4b, what);
    });
    must((yield* again(() => host.controlIn(0x80, 6, 0x100, 0, 8))).length === 8, 'a short read after half a transfer');
  }
  return `${sizes} sizes there and back`;
}
