// =============================================================================
// flash.js - a model of the board's SPI flash, a W25Q32JV, a byte at a time
// =============================================================================
//
// For tools/spi.js, the SPI port's model, and through it tools/fcc-run.mjs's
// --flash.  It is the flash as a program sees it a byte at a time: select it,
// exchange bytes, deselect it.  xfer(b) returns the byte the flash sends while
// b goes in, which in mode 0 it decided before b arrived: so it depends only
// on the bytes before.  tests/spi-check.mjs holds an RTL test bench's model,
// a bit at a time on the pins, to the same commands and answers.
//
// THE COMMANDS, with a 24-bit address where they take one:
//
//   0x03 read            the bytes from the address on, wrapping at the end
//   0x0b fast read       the same after a dummy byte
//   0x9f JEDEC ID        0xef 0x40 0x16
//   0xab release         from power-down, which is never entered; after
//                        three dummies its ID, 0x15
//   0x05 0x35 0x15       status registers 1, 2 and 3, again and again; in 1,
//                        bit 0 busy, bit 1 write enable, and the protect bits
//   0x01 0x31 0x11       write them, a byte; 0x01 with two writes 1 and 2.
//                        After 0x06 for good, `saved'; after 0x50 until the
//                        power goes or a reset
//   0x66 then 0x99       reset
//   0x06 write enable    0x04 write disable
//   0x02 page program    the bytes from the address on, wrapping within its
//                        256-byte page, ANDed into the flash at deselect
//   0x20 0x52 0xd8       erase 4 KB, 32 KB, 64 KB to 0xff
//   0x60 0xc7            erase the whole chip
//
// As the part does, a program or an erase needs write enable first and
// clears it, and one deselected short of its address is ignored.
//
// PROTECTION is status register 1's SEC, TB and BP2 - 0 and 2's CMP, as the
// datasheet's tables have them, 7.1.  An erase or a program that touches
// a protected byte does nothing, and `refused' counts them.  Register 3's
// WPS, a lock for each block, is not modelled, nor is SRP: /WP is high on
// both boards.
//
// TIME, with `now', a function that gives the machine's cycles: an erase,
// a program or a status write for good is busy for its typical time in the
// datasheet, 9.6, during which the flash takes only the status reads.  What
// it does to the bytes it does at once.  Without `now' nothing takes time.
//
// powerCut() is the power going and coming: an erase or a program under way
// leaves what it was at half done, the lower half of its bytes, and the
// status registers are the saved ones.
//
// `worn' is the address of a byte worn out: after any change near it it is 0.
//
// Every other byte reads as 0xff, as the line does with nothing driving it.
// `log' has each command as it ends, for a test to look at.
// =============================================================================

export const FLASH_SIZE = 0x400000;
const HZ = 25.2e6;
// Typical times in ms, by command.
const TAKES = { 0x02: 0.4, 0x20: 45, 0x52: 120, 0xd8: 150, 0x60: 10000, 0xc7: 10000, 0x01: 10, 0x31: 10, 0x11: 10 };

// The bytes that status registers 1 and 2 protect, [from, to).
export function protectedRange(sr1, sr2, size = FLASH_SIZE) {
  const bp = sr1 >> 2 & 7, bottom = !!(sr1 & 0x20), sectors = !!(sr1 & 0x40), cmp = !!(sr2 & 0x40);
  let n;
  if (bp === 0) n = 0;
  else if (bp === 7) n = size;
  else if (sectors) n = 0x1000 << Math.min(bp - 1, 3);
  else n = 0x10000 << bp - 1;
  const [from, to] = bottom ? [0, n] : [size - n, size];
  if (!cmp) return [from, to];
  if (n === 0) return [0, size];
  if (n === size) return [0, 0];
  return bottom ? [n, size] : [0, size - n];
}

export class Flash {
  constructor(image = new Uint8Array(0), size = FLASH_SIZE, { now = null, status = [0, 0, 0] } = {}) {
    this.mem = new Uint8Array(size).fill(0xff);
    this.mem.set(image.subarray(0, size));
    this.saved = [...status];                  // the status registers for good
    this.sr = [...status];                     // and as they are
    this.now = now;
    this.busyTo = -1;
    this.undo = null;                          // of the change under way: from, the bytes before
    this.volatile = false;                     // 0x50 came last
    this.resetNext = false;                    // 0x66 did
    this.refused = 0;
    this.worn = -1;                            // the address of a byte that stays 0
    this.wel = false;
    this.cs = false;
    this.dirty = false;
    this.log = [];
  }

  get busy() { return this.now !== null && this.now() < this.busyTo; }

  // A change to [from, to), unless a byte of it is protected.
  change(from, to, fn) {
    const [a, b] = protectedRange(this.sr[0], this.sr[1], this.mem.length);
    if (from < b && a < to) { this.refused++; return false; }
    this.undo = { from, before: this.mem.slice(from, to) };
    fn();
    if (this.worn >= from && this.worn < to) this.mem[this.worn] = 0;
    this.dirty = true;
    return true;
  }

  powerCut() {
    if (this.busy && this.undo) {
      const half = this.undo.before.length >> 1;
      this.mem.set(this.undo.before.subarray(half), this.undo.from + half);
    }
    this.sr = [...this.saved];
    this.wel = this.volatile = this.resetNext = this.cs = false;
    this.busyTo = -1;
  }

  select() {
    if (this.cs) return;
    this.cs = true;
    this.ignored = this.busy;                  // but for the status reads
    this.k = 0;
    this.cmd = -1;
    this.addr = 0;
    this.page = new Map();
    this.wrote = [0, 0];
  }

  deselect() {
    if (!this.cs) return;
    this.cs = false;
    const { cmd, k, addr } = this, mem = this.mem, mask = mem.length - 1;
    if (this.ignored) return;
    const erase = { 0x20: 0x1000, 0x52: 0x8000, 0xd8: 0x10000 }[cmd];
    const { volatile, resetNext } = this;
    if (cmd >= 0) this.volatile = this.resetNext = false;
    let done = false;
    if (cmd === 0x06) this.wel = true;
    else if (cmd === 0x04) this.wel = false;
    else if (cmd === 0x50) this.volatile = true;
    else if (cmd === 0x66) this.resetNext = true;
    else if (cmd === 0x99 && resetNext) { this.sr = [...this.saved]; this.wel = false; }
    else if (erase && k >= 4) {
      const from = addr & mask & ~(erase - 1);
      if (this.wel) done = this.change(from, from + erase, () => mem.fill(0xff, from, from + erase));
      this.wel = false;
    } else if ((cmd === 0x60 || cmd === 0xc7) && k >= 1) {
      if (this.wel) done = this.change(0, mem.length, () => mem.fill(0xff));
      this.wel = false;
    } else if (cmd === 0x02 && k >= 4) {
      const base = addr & mask & ~0xff;
      if (this.wel) done = this.change(base, base + 256, () => { for (const [off, v] of this.page) mem[base + off] &= v; });
      this.wel = false;
    } else if ((cmd === 0x01 || cmd === 0x31 || cmd === 0x11) && k >= 2) {
      const first = { 0x01: 0, 0x31: 1, 0x11: 2 }[cmd], n = cmd === 0x01 ? Math.min(k - 1, 2) : 1;
      if (this.wel || volatile) for (let i = 0; i < n; i++) {
        const v = this.wrote[i] & [0xfc, 0x7b, 0x64][first + i];
        this.sr[first + i] = v;
        if (this.wel) this.saved[first + i] = v;
      }
      if (this.wel) { this.undo = null; done = true; }
      this.wel = false;
    }
    if (done && this.now) this.busyTo = this.now() + TAKES[cmd] * HZ / 1000;
    if (cmd >= 0) this.log.push({ cmd, addr, bytes: k });
  }

  // The byte sent while b comes in.
  xfer(b) {
    if (!this.cs) return 0xff;
    const k = this.k++, { cmd, addr } = this, mem = this.mem, mask = mem.length - 1;
    let out = 0xff;
    if (cmd === 0x03 && k >= 4) out = mem[(addr + k - 4) & mask];
    else if (cmd === 0x0b && k >= 5) out = mem[(addr + k - 5) & mask];
    else if (cmd === 0x9f && k >= 1 && k <= 3) out = [0xef, 0x40, 0x16][k - 1];
    else if (cmd === 0xab && k >= 4) out = 0x15;
    else if (cmd === 0x05 && k >= 1) out = this.sr[0] | (this.wel ? 2 : 0) | (this.busy ? 1 : 0);
    else if (cmd === 0x35 && k >= 1) out = this.sr[1];
    else if (cmd === 0x15 && k >= 1) out = this.sr[2];
    if (this.ignored && ![0x05, 0x35, 0x15].includes(cmd)) out = 0xff;
    if (k === 0) this.cmd = b;
    else if (k <= 2 && (cmd === 0x01 || cmd === 0x31 || cmd === 0x11)) this.wrote[k - 1] = b;
    else if (k <= 3) this.addr = (this.addr << 8 | b) & 0xffffff;
    else if (cmd === 0x02) this.page.set((addr + k - 4) & 0xff, b);
    return out;
  }
}
