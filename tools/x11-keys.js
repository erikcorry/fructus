// =============================================================================
// x11-keys.js - an X11 window's keys as a USB keyboard's: tools/x11.js's
// onKey into tools/usb-keyboard.js's live reports
// =============================================================================
//
//   const keys = new X11Keys(keyboard);
//   openWindow({ ..., onKey: (down, keycode, time) => keys.key(down, keycode, time) });
//
// THE KEYS ARE PHYSICAL.  An X keycode is the Linux input layer's code + 8,
// and that code has one HID usage, the one the kernel's own HID driver took
// it from, so what is sent is the key that was pressed, whatever the host's
// layout: the Fructus driver's layout is the one that counts, as it is on
// the board.  Two keys that HID tells apart Linux does not: ISO's key by
// Enter, 0x32, is KEY_BACKSLASH as US's 0x31 is, and comes as 0x31.
//
// X REPEATS A KEY HELD as a KeyRelease and a KeyPress of the same time.  A
// release waits 20 ms, and a press of the same key at its time takes it
// back, so a key held stays down and the Fructus driver's repeat is the only
// one.  The focus lost releases everything, as a keyboard unplugged would.
// =============================================================================

// Linux input codes (linux/input-event-codes.h) to HID usages, from 1.
const EVDEV = new Map([
  [1, 0x29], [2, 0x1e], [3, 0x1f], [4, 0x20], [5, 0x21], [6, 0x22], [7, 0x23], [8, 0x24], [9, 0x25],
  [10, 0x26], [11, 0x27], [12, 0x2d], [13, 0x2e], [14, 0x2a], [15, 0x2b],
  [16, 0x14], [17, 0x1a], [18, 0x08], [19, 0x15], [20, 0x17], [21, 0x1c], [22, 0x18], [23, 0x0c],
  [24, 0x12], [25, 0x13], [26, 0x2f], [27, 0x30], [28, 0x28], [29, 0xe0],
  [30, 0x04], [31, 0x16], [32, 0x07], [33, 0x09], [34, 0x0a], [35, 0x0b], [36, 0x0d], [37, 0x0e],
  [38, 0x0f], [39, 0x33], [40, 0x34], [41, 0x35], [42, 0xe1], [43, 0x31],
  [44, 0x1d], [45, 0x1b], [46, 0x06], [47, 0x19], [48, 0x05], [49, 0x11], [50, 0x10], [51, 0x36],
  [52, 0x37], [53, 0x38], [54, 0xe5], [55, 0x55], [56, 0xe2], [57, 0x2c], [58, 0x39],
  [59, 0x3a], [60, 0x3b], [61, 0x3c], [62, 0x3d], [63, 0x3e], [64, 0x3f], [65, 0x40], [66, 0x41],
  [67, 0x42], [68, 0x43], [69, 0x53], [70, 0x47],
  [71, 0x5f], [72, 0x60], [73, 0x61], [74, 0x56], [75, 0x5c], [76, 0x5d], [77, 0x5e], [78, 0x57],
  [79, 0x59], [80, 0x5a], [81, 0x5b], [82, 0x62], [83, 0x63], [86, 0x64], [87, 0x44], [88, 0x45],
  [96, 0x58], [97, 0xe4], [98, 0x54], [99, 0x46], [100, 0xe6],
  [102, 0x4a], [103, 0x52], [104, 0x4b], [105, 0x50], [106, 0x4f], [107, 0x4d], [108, 0x51],
  [109, 0x4e], [110, 0x49], [111, 0x4c], [119, 0x48], [125, 0xe3], [126, 0xe7], [127, 0x65],
]);

export class X11Keys {
  constructor(keyboard) {
    this.keyboard = keyboard;
    this.down = [];                       // usages, in the order pressed
    this.mods = 0;
    this.pending = new Map();             // keycode -> { time, timer }, releases waiting
  }

  key(down, keycode, time) {
    if (down === null) {
      for (const p of this.pending.values()) clearTimeout(p.timer);
      this.pending.clear();
      if (this.down.length || this.mods) { this.down = []; this.mods = 0; this.send(); }
      return;
    }
    const usage = EVDEV.get(keycode - 8);
    if (usage === undefined) return;
    const p = this.pending.get(keycode);
    if (down && p && p.time === time) {   // X's repeat: the release taken back
      clearTimeout(p.timer);
      this.pending.delete(keycode);
      return;
    }
    if (!down) {
      if (p) clearTimeout(p.timer);
      this.pending.set(keycode, { time, timer: setTimeout(() => {
        this.pending.delete(keycode);
        this.set(usage, false);
      }, 20) });
      return;
    }
    this.set(usage, true);
  }

  set(usage, down) {
    if (usage >= 0xe0) {
      const bit = 1 << (usage - 0xe0), was = this.mods;
      this.mods = down ? this.mods | bit : this.mods & ~bit;
      if (this.mods !== was) this.send();
      return;
    }
    const i = this.down.indexOf(usage);
    if (down === (i >= 0)) return;
    if (down) this.down.push(usage); else this.down.splice(i, 1);
    this.send();
  }

  send() { this.keyboard.live(this.mods, this.down); }
}
