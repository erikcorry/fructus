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
// The rest is tools/usb-device.js: what it checks and answers, the control
// transfers, the endpoint, unplugging.  Its report is 8 bytes every 10 ms,
// the idle rate 500 ms from a bus reset, as boot keyboards have it, and it
// takes the LEDs' SET_REPORT.
//
// Typing starts `start' ms after SET_CONFIGURATION, each key held `hold' ms,
// the next `every' ms on.  Unplugged with a key down, it goes on with that
// key's release.
// =============================================================================

import { UsbDevice, describe, MS } from './usb-device.js';
export { PID, crc5 } from './usb-device.js';

// The boot keyboard's report, HID 1.11 appendix B.1.
const REPORT = [0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x05, 0x07, 0x19, 0xe0, 0x29, 0xe7,
                0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02, 0x95, 0x01,
                0x75, 0x08, 0x81, 0x01, 0x95, 0x05, 0x75, 0x01, 0x05, 0x08, 0x19, 0x01,
                0x29, 0x05, 0x91, 0x02, 0x95, 0x01, 0x75, 0x03, 0x91, 0x01, 0x95, 0x06,
                0x75, 0x08, 0x15, 0x00, 0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65,
                0x81, 0x00, 0xc0];
export const DESCRIPTORS = describe({ protocol: 1, report: REPORT, size: 8 });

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

export class UsbKeyboard extends UsbDevice {
  constructor({ text = '', start = 20, hold = 15, every = 30, unplug = null, fullSpeed = false, max0 } = {}) {
    super({ descriptors: DESCRIPTORS, start, unplug, idleRate: 125, rest: report(0, 0), output: true,
            fullSpeed, max0 });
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
  }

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
