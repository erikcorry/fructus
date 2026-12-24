#!/usr/bin/env node
// =============================================================================
// usb-keyboard-check.mjs - tools/usb-keyboard.js, and tools/usb.js with it
// =============================================================================
//
//   node tests/usb-keyboard-check.mjs
//
// THE KEYBOARD ALONE, its transactions made here: what it ignores - a token
// with a bad CRC5 or PID, another address, a DATA packet with a bad CRC16 or
// spoilt - and so leaves the host to time out; a SETUP it does not know
// ACKed and then STALLed, until the next SETUP; endpoint 1 STALLed before
// SET_CONFIGURATION, NAKing until a report is due, the same report with
// the same toggle when the host did not ACK it, and the next with the
// other when it did; SET_IDLE's default repeating the report after 500 ms.
//
// THE PORT AND THE KEYBOARD under tools/fcc-run.mjs: tests/usb-keyboard.c,
// through fructus/usb.h, waits for the device, resets the bus, enumerates
// it, sets the LEDs and prints what it types, which must be the text, and
// fcc-run's --stats the address and LEDs the keyboard ended with.
//
// THE DRIVER, crt/events-usb.c, under fcc-run: tests/usb-keys.c, an
// events_run program that prints the key events' characters, each after
// its connector's number, and checks the presses and releases pair up.  A
// keyboard on connector 0, on 1, and on both with --usb-noise - packets
// lost, answers lost, data spoilt, ACKs lost - must each have its line
// come out whole; unplugged while a key is down, and for a 1 ms glitch
// that only the unanswered polls show, it must be configured again and
// lose nothing.  Skipped when the compiler is not built.
// =============================================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync, rmSync } from 'node:fs';
import { UsbKeyboard, PID, crc5, DESCRIPTORS } from '../tools/usb-keyboard.js';
import { crc16 } from '../tools/usb.js';
import { X11Keys } from '../tools/x11-keys.js';
import { UsbHub } from '../tools/usb-hub.js';

let bad = 0;
const check = (what, ok, why = '') => {
  if (!ok) { bad++; console.log(`FAIL  ${what}${why ? `: ${why}` : ''}`); }
};
const MS = 25175;
const token = (pid, addr, endp) => {
  const bits = addr | endp << 7;
  const v = bits | crc5(bits) << 11;
  return [pid, v & 0xff, v >> 8];
};
const data = (pid, bytes) => { const c = crc16(bytes); return [pid, ...bytes, c & 0xff, c >> 8]; };
const show = (r) => (r ? r.map((b) => b.toString(16)).join(' ') : 'null');

// --- the keyboard alone -------------------------------------------------------------
{
  const k = new UsbKeyboard({ text: 'ab', start: 20, hold: 15, every: 30 });
  const setup = (bytes, addr = 0, t = 0) =>
    k.transaction([token(PID.SETUP, addr, 0), data(PID.DATA0, bytes)], t);
  const inp = (addr, ep, t = 0) => k.transaction([token(PID.IN, addr, ep)], t);

  const t = token(PID.IN, 0, 0);
  check('a bad CRC5 is ignored', k.transaction([[t[0], t[1], t[2] ^ 0x08]], 0) === null);
  check('a bad PID is ignored', k.transaction([[0x68, t[1], t[2]]], 0) === null);
  check('another address is ignored', inp(5, 0) === null);
  const s = data(PID.DATA0, [0x80, 6, 0, 1, 0, 0, 18, 0]);
  check('a bad CRC16 is ignored',
        k.transaction([token(PID.SETUP, 0, 0), [...s.slice(0, -1), s[s.length - 1] ^ 1]], 0) === null);
  const spoilt = s.slice(0, 4); spoilt.spoilt = true;
  check('a packet run out is ignored', k.transaction([token(PID.SETUP, 0, 0), spoilt], 0) === null);

  check('an unknown request is ACKed', show(setup([0x80, 6, 0, 7, 0, 0, 8, 0])) === 'd2');
  check('and STALLs', show(inp(0, 0)) === '1e');
  check('until the next SETUP', show(setup([0x80, 6, 0, 1, 0, 0, 18, 0])) === 'd2');
  const first = inp(0, 0);
  check('the device descriptor, DATA1 first, 8 bytes',
        first?.[0] === PID.DATA1 && first.length === 11 && first[1] === 18, show(first));
  k.endIn(true);
  const second = inp(0, 0);
  check('then DATA0', second?.[0] === PID.DATA0 && second[1] === DESCRIPTORS.DEVICE[8], show(second));
  k.endIn(true);
  inp(0, 0); k.endIn(true);
  check('the status stage, an OUT, ACKed',
        show(k.transaction([token(PID.OUT, 0, 0), data(PID.DATA1, [])], 0)) === 'd2');

  check('endpoint 1 STALLs before SET_CONFIGURATION', show(inp(0, 1)) === '1e');
  setup([0x00, 9, 1, 0, 0, 0, 0, 0]);
  const zl = inp(0, 0, 1000);
  check('a request without data: its status stage a zero-length DATA1', show(zl) === '4b 0 0', show(zl));
  k.endIn(true);
  check('configured from the status stage', k.configuration === 1 && k.configuredAt === 1000);
  check('NAK before the first key is due', show(inp(0, 1, 1000 + 19 * MS)) === '5a');
  const a = inp(0, 1, 1000 + 21 * MS);
  check('the first report, DATA0, an a', a?.[0] === PID.DATA0 && a[3] === 0x04, show(a));
  k.endIn(false);
  const again = inp(0, 1, 1000 + 22 * MS);
  check('not ACKed: the same report, the same toggle', show(again) === show(a), show(again));
  k.endIn(true);
  const up = inp(0, 1, 1000 + 40 * MS);
  check('ACKed: the next, DATA1, the release', up?.[0] === PID.DATA1 && up[3] === 0, show(up));
  k.endIn(true);
  check('two reports taken', k.typed === 2);
  const repeat = inp(0, 1, 1000 + 40 * MS + 501 * MS);
  check('SET_IDLE\'s default: the report again after 500 ms',
        repeat !== null && repeat[0] !== PID.NAK && k.next === 2, show(repeat));
}

// --- tools/usb-hub.js alone ------------------------------------------------------------
{
  const fast = new UsbKeyboard({ text: 'a', fullSpeed: true }), slow = new UsbKeyboard({ text: 'b' });
  const hub = new UsbHub({ devices: [fast, slow], ports: 3 });
  const setup = (bytes, addr, t) => hub.transaction([token(PID.SETUP, addr, 0), data(PID.DATA0, bytes)], t);
  const inp = (addr, ep, t) => hub.transaction([token(PID.IN, addr, ep)], t);
  // A control transfer, its data in if any, which it returns.
  const control = (bytes, addr, t = 0) => {
    if (show(setup(bytes, addr, t)) !== 'd2') return null;
    const got = [];
    if (bytes[0] & 0x80) {
      for (;;) {
        const r = inp(addr, 0, t);
        if (!r || (r[0] !== PID.DATA0 && r[0] !== PID.DATA1)) return r && show(r);
        hub.endIn(true);
        got.push(...r.slice(1, -2));
        if (r.length - 3 < 64) break;
      }
      hub.transaction([token(PID.OUT, addr, 0), data(PID.DATA1, [])], t);
    } else {
      inp(addr, 0, t);
      hub.endIn(true);
    }
    return got;
  };
  const status = (port, addr = 5) => control([0xa3, 0, 0, 0, port, 0, 4, 0], addr);
  check('hub: a hub\'s device descriptor, class 9, 64-byte packets',
        control([0x80, 6, 0, 1, 0, 0, 18, 0], 0)?.slice(4, 8).join() === '9,0,0,64');
  control([0x00, 5, 5, 0, 0, 0, 0, 0], 0);
  control([0x00, 9, 1, 0, 0, 0, 0, 0], 5);
  check('hub: addressed and configured', hub.address === 5 && hub.configuration === 1);
  check('hub: its descriptor, 3 ports', control([0xa0, 6, 0, 0x29, 0, 0, 8, 0], 5)?.[2] === 3);
  check('hub: unpowered, nothing on a port', status(1)?.join() === '0,0,0,0');
  check('hub: no news, NAK', show(inp(5, 1, 0)) === '5a');
  for (const port of [1, 2, 3]) control([0x23, 3, 8, 0, port, 0, 0, 0], 5);
  const news = inp(5, 1, 0);
  check('hub: powered, news of ports 1 and 2', news?.[0] === PID.DATA0 && news[1] === 0x06, show(news));
  hub.endIn(true);
  check('hub: port 1 connected, its change bit set', status(1)?.join() === '1,1,1,0', String(status(1)));
  check('hub: port 2 low speed', status(2)?.join() === '1,3,1,0', String(status(2)));
  check('hub: port 3 empty', status(3)?.join() === '0,1,0,0', String(status(3)));
  check('hub: a port not enabled passes nothing on', inp(0, 0, 0) === null);
  control([0x23, 1, 16, 0, 1, 0, 0, 0], 5);
  check('hub: C_PORT_CONNECTION cleared', status(1)?.join() === '1,1,0,0', String(status(1)));
  control([0x23, 3, 4, 0, 1, 0, 0, 0], 5, 100);
  check('hub: port 1 in reset', status(1)?.join() === '17,1,0,0', String(status(1)));
  hub.transaction([token(PID.IN, 5, 1)], 100 + 11 * MS);
  check('hub: then enabled, C_PORT_RESET set', status(1)?.join() === '3,1,16,0', String(status(1)));
  check('hub: what it passes on, to the full-speed one',
        control([0x80, 6, 0, 1, 0, 0, 18, 0], 0)?.[7] === 64);
  control([0x00, 5, 3, 0, 0, 0, 0, 0], 0);
  check('hub: which takes its address', fast.address === 3);
  control([0x23, 3, 4, 0, 2, 0, 0, 0], 5, 200);
  hub.transaction([token(PID.IN, 5, 1)], 200 + 11 * MS);
  check('hub: port 2 enabled, but a low-speed device hears nothing without a PRE',
        status(2)?.[0] === 3 && inp(0, 0, 0) === null);
  const lowSetup = hub.transaction([token(PID.SETUP, 0, 0), data(PID.DATA0, [0x80, 6, 0, 1, 0, 0, 18, 0])], 0, { pre: true });
  check('hub: after a PRE, the low-speed one alone', show(lowSetup) === 'd2' && slow.log.length === 1 && fast.log.length === 2,
        `${show(lowSetup)} ${slow.log.length} ${fast.log.length}`);
  check('hub: and not the hub itself', hub.transaction([token(PID.IN, 5, 1)], 0, { pre: true }) === null);
  hub.busReset();
  check('hub: a bus reset unpowers its ports', status(1, 0)?.join() === '0,0,0,0');
}

// --- tools/x11-keys.js: an X window's keys as reports --------------------------------
{
  const got = [];
  const keys = new X11Keys({ live: (mods, usages) => got.push([mods, ...usages].join()) });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const A = 30 + 8, B = 48 + 8, SHIFT = 42 + 8, RALT = 100 + 8;   // evdev + 8
  keys.key(true, A, 100);
  keys.key(false, A, 600); keys.key(true, A, 600);               // X's repeat
  await wait(40);
  check('x11-keys: a press, X\'s repeat taken back', got.join(' ') === '0,4', got.join(' '));
  keys.key(true, SHIFT, 700); keys.key(true, B, 710); keys.key(false, A, 720);
  await wait(40);
  check('x11-keys: shift, a second key, a release', got.join(' ') === '0,4 2,4 2,4,5 2,5', got.join(' '));
  keys.key(true, RALT, 730); keys.key(true, 0x300, 731);         // no such key
  keys.key(null);
  check('x11-keys: right alt, an unknown key, the focus lost', got.slice(4).join(' ') === '66,5 0', got.join(' '));
  const k = new UsbKeyboard();
  k.live(0, [4, 5, 6, 7, 8, 9, 10]);
  check('a live keyboard: seven keys, ErrorRollOver', k.schedule[0].report.join() === '0,0,1,1,1,1,1,1');
}

// --- the port and the keyboard under fcc-run ---------------------------------------
let ran = false, cycles = '', driverCycles = '';
if (existsSync('tools/fcc') && spawnSync('tools/fcc', ['--version']).status === 0) {
  const TEXT = 'Hello, World! 123 fructus_usb?\n';
  writeFileSync('build/_kin.txt', TEXT);
  execFileSync('tools/fcc', ['-O2', 'tests/usb-keyboard.c', '-o', 'build/_kbd']);
  const r = spawnSync('node', ['tools/fcc-run.mjs', 'build/_kbd.bin', '--usb-keyboard', 'build/_kin.txt',
                               '--stats', '--max', '2e8'], { encoding: 'utf8' });
  check('tests/usb-keyboard.c exits 0', r.status === 0, `exit ${r.status} ${r.stderr.trim()}`);
  check('and prints what was typed', r.stdout === TEXT, JSON.stringify(r.stdout));
  check('the keyboard at address 1, caps lock on', /address 1, LEDs 0x2/.test(r.stderr), r.stderr.trim());
  cycles = /(\d+) cycles/.exec(r.stderr)?.[1] ?? '?';
  ran = true;

  const TEXT1 = 'connector one\n';
  writeFileSync('build/_kin1.txt', TEXT1);
  execFileSync('tools/fcc', ['-O2', 'tests/usb-keys.c', '-o', 'build/_keys']);
  const drive = (what, args, lines, configured, leds = null) => {
    const r = spawnSync('node', ['tools/fcc-run.mjs', 'build/_keys.bin', ...args, '--stats', '--max', '2e8'],
                        { encoding: 'utf8' });
    // fcc-run writes a byte as the character of that number, so the UTF-8
    // tests/usb-keys.c prints is read back to bytes and decoded.
    const out = Buffer.from(r.stdout, 'latin1').toString('utf8');
    const got = [0, 1, 2, 3, 4, 5].map((k) => [...out.matchAll(/(\d)([\s\S])/gu)]
      .filter((m) => Number(m[1]) === k).map((m) => m[2]).join(''));
    const want = [0, 1, 2, 3, 4, 5].map((k) => lines[k] ?? '');
    const times = [...r.stderr.matchAll(/configured (\d+) times/g)].map((m) => Number(m[1]));
    check(`the driver, ${what}: exits 0`, r.status === 0, `exit ${r.status} ${r.stderr.trim()}`);
    check(`the driver, ${what}: the lines typed`, got.join('\0') === want.join('\0'), JSON.stringify(got));
    check(`the driver, ${what}: configured ${configured}`, times.join() === configured.join(), r.stderr.trim());
    if (leds) {
      const lit = [...r.stderr.matchAll(/LEDs 0x(\w+)/g)].map((m) => Number.parseInt(m[1], 16));
      check(`the driver, ${what}: the lights ${leds}`, lit.join() === leds.join(), r.stderr.trim());
    }
    return /(\d+) cycles/.exec(r.stderr)?.[1] ?? '?';
  };
  driverCycles = drive('connector 0', ['--usb-keyboard', 'build/_kin.txt'], [TEXT, ''], [1]);
  drive('connector 1', ['--usb-keyboard1', 'build/_kin1.txt'], ['', TEXT1], [1]);
  for (const n of [3, 5])
    drive(`both, noise 1 in ${n}`, ['--usb-keyboard', 'build/_kin.txt', '--usb-keyboard1', 'build/_kin1.txt',
                                    '--usb-noise', String(n)], [TEXT, TEXT1], [1, 1]);
  // Full speed, on rtl/usbfs.sv's port: a low-speed keyboard there as
  // before; full-speed ones, endpoint 0's packets 64 bytes, so that the
  // configuration comes in one answer of 37, or 16, in three; one of each
  // speed; and both, with noise.
  drive('low speed on usbfs', ['--usbfs', '--usb-keyboard', 'build/_kin.txt'], [TEXT, ''], [1]);
  drive('full speed', ['--usb-full-speed', '0', '--usb-keyboard', 'build/_kin.txt'], [TEXT, ''], [1]);
  drive('full speed, 16-byte packets', ['--usb-full-speed', '0', '--usb-max0', '16', '--usb-keyboard', 'build/_kin.txt'],
        [TEXT, ''], [1]);
  drive('full speed beside low', ['--usb-full-speed', '1', '--usb-keyboard', 'build/_kin.txt',
                                  '--usb-keyboard1', 'build/_kin1.txt'], [TEXT, TEXT1], [1, 1]);
  drive('both full speed, noise 1 in 3', ['--usb-full-speed', '01', '--usb-keyboard', 'build/_kin.txt',
                                           '--usb-keyboard1', 'build/_kin1.txt', '--usb-noise', '3'], [TEXT, TEXT1], [1, 1]);
  drive('full speed, unplugged 100 ms', ['--usb-full-speed', '0', '--usb-keyboard', 'build/_kin.txt',
                                          '--usb-unplug', '405,505'], [TEXT, ''], [2]);
  // On a port with low speed alone, rtl/usb.sv's, a full-speed one never
  // answers, and the program is told; not on rtl/usbfs.sv's, nor of a
  // low-speed one.
  execFileSync('tools/fcc', ['-O2', 'tests/usb-unsupported.c', '-o', 'build/_unsup']);
  for (const [what, args, want] of [
    ['full speed on a low-speed port', ['--usb-full-speed', '0', '--no-usbfs', '--usb-keyboard'], 'unsupported 0\n'],
    ['and on connector 1', ['--usb-full-speed', '1', '--no-usbfs', '--usb-keyboard1'], 'unsupported 1\n'],
    ['on usbfs', ['--usb-full-speed', '0', '--usb-keyboard'], 'key 0\n'],
    ['low speed', ['--usb-keyboard'], 'key 0\n']]) {
    const r = spawnSync('node', ['tools/fcc-run.mjs', 'build/_unsup.bin', ...args, 'build/_kin.txt', '--max', '4e7'], { encoding: 'utf8' });
    check(`EVENT_UNSUPPORTED, ${what}`, r.status === 0 && r.stdout === want, `exit ${r.status} ${JSON.stringify(r.stdout)} ${r.stderr.trim()}`);
  }
  // Behind a full-speed hub, tools/usb-hub.js, on connector 0: devices 2
  // and 3, its ports 1 and 2 in the order they were found; a low-speed one
  // there beside a full-speed one, its packets after a PRE; both low speed,
  // with noise; the keyboard unplugged from the hub, and the hub
  // from the connector, which takes its keyboard with it.
  drive('behind a hub', ['--usb-hub', '--usb-full-speed', '01', '--usb-keyboard', 'build/_kin.txt',
                         '--usb-keyboard1', 'build/_kin1.txt'], ['', '', TEXT, TEXT1], [1, 1]);
  drive('behind a hub, beside a low-speed one', ['--usb-hub', '--usb-full-speed', '0', '--usb-keyboard', 'build/_kin.txt',
                                                 '--usb-keyboard1', 'build/_kin1.txt'], ['', '', TEXT, TEXT1], [1, 1]);
  drive('behind a hub, both low speed, noise 1 in 3', ['--usb-hub', '--usb-keyboard', 'build/_kin.txt', '--usb-keyboard1',
                                                       'build/_kin1.txt', '--usb-noise', '3'], ['', '', TEXT, TEXT1], [1, 1]);
  drive('behind a hub at low speed, unplugged 100 ms', ['--usb-hub', '--usb-keyboard', 'build/_kin.txt',
                                                        '--usb-unplug', '405,505'], ['', '', TEXT], [2]);
  drive('behind a hub, noise 1 in 3', ['--usb-hub', '--usb-full-speed', '01', '--usb-keyboard', 'build/_kin.txt',
                                       '--usb-keyboard1', 'build/_kin1.txt', '--usb-noise', '3'], ['', '', TEXT, TEXT1], [1, 1]);
  drive('behind a hub, unplugged 100 ms', ['--usb-hub', '--usb-full-speed', '0', '--usb-keyboard', 'build/_kin.txt',
                                           '--usb-unplug', '405,505'], ['', '', TEXT], [2]);
  drive('behind a hub, the hub unplugged 100 ms', ['--usb-hub', '--usb-full-speed', '0', '--usb-keyboard', 'build/_kin.txt',
                                                   '--usb-hub-unplug', '405,505'], ['', '', TEXT], [2]);
  drive('unplugged 100 ms', ['--usb-keyboard', 'build/_kin.txt', '--usb-unplug', '405,505'], [TEXT, ''], [2]);
  drive('unplugged 1 ms', ['--usb-keyboard', 'build/_kin.txt', '--usb-unplug', '300,301'], [TEXT, ''], [2]);

  // The layouts, by control-space: UK, then DK with every dead key, a letter
  // only Unicode's extended blocks have, an accent before what it can't go
  // on, and space and itself after it; then US again.
  const UK = '\0£"@#~¬¦€á\\|\n', DK = '\0\0æøåÆØÅ½§ éèüêñ Ẽŵ ´x ¨ ^^ ~ @£$€{[]}| <>\\ +?*µ\0x@\n';
  writeFileSync('build/_kuk.txt', UK);
  writeFileSync('build/_kdk.txt', DK);
  drive('UK', ['--usb-keyboard', 'build/_kuk.txt'], [UK.replaceAll('\0', ''), ''], [1]);
  drive('DK', ['--usb-keyboard', 'build/_kdk.txt'], [DK.replaceAll('\0', ''), ''], [1]);
  // Caps Lock: letters, Latin-1's too, shifted, and shift unshifting them;
  // both keyboards lit; then off again.
  const CAPS = '\x1fab1 Ab\0\0æ\n', CAPS1 = '12345x\n', CAPS_OFF = '\x1fa\x1fb\n';
  writeFileSync('build/_kcaps.txt', CAPS);
  writeFileSync('build/_kcaps1.txt', CAPS1);
  writeFileSync('build/_kcapsoff.txt', CAPS_OFF);
  drive('Caps Lock', ['--usb-keyboard', 'build/_kcaps.txt'], ['AB1 aB\u00c6\n', ''], [1], [3]);
  // Num Lock, on from the start: keypad 7 types 7, and with it off, Home,
  // nothing; its light out.
  writeFileSync('build/_knum.txt', '\x1d\x1e\x1d\n');
  drive('Num Lock', ['--usb-keyboard', 'build/_knum.txt'], ['7\n', ''], [1], [0]);
  drive('Caps Lock on both', ['--usb-keyboard', 'build/_kcaps.txt', '--usb-keyboard1', 'build/_kcaps1.txt'],
        ['AB1 aB\u00c6\n', '12345X\n'], [1, 1], [3, 3]);
  drive('Caps Lock off', ['--usb-keyboard', 'build/_kcapsoff.txt'], ['Ab\n', ''], [1], [1]);
  // Each key held 650 ms: down at 0, again at 500, 533, 566, 599 and 632.
  writeFileSync('build/_krep.txt', 'ab\n');
  drive('keys held', ['--usb-keyboard', 'build/_krep.txt', '--usb-hold', '650'], ['aaaaaabbbbbb\n', ''], [1]);
  for (const f of ['_kin.txt', '_kin1.txt', '_kuk.txt', '_kdk.txt', '_krep.txt', '_kcaps.txt', '_kcaps1.txt', '_kcapsoff.txt', '_knum.txt', '_kbd', '_kbd.bin', '_keys', '_keys.bin'])
    rmSync(`build/${f}`, { force: true });
}

if (bad === 0)
  console.log(`ok    tools/usb-keyboard.js, usb-hub.js and x11-keys.js: what it ignores, STALL, NAK, toggles and retries; `
            + (ran ? `tests/usb-keyboard.c enumerates it and reads a line in ${cycles} cycles; `
                   + `crt/events-usb.c on either connector, both with noise, unplugged, at full speed too, behind a hub, UK, DK, repeat, Caps Lock and Num Lock: the line in ${driverCycles}`
                   : 'tests/usb-keyboard.c and crt/events-usb.c skipped, no compiler'));
else {
  console.log(`FAIL  tools/usb-keyboard.js: ${bad} checks failed`);
  process.exit(1);
}
