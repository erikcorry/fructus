// =============================================================================
// x11.js - a window that shows RGB frames, speaking X11 over its socket
// =============================================================================
//
//   const win = await openWindow({ title, width, height, scale });
//   win.show({ width, height, rgb });
//   await win.closed;            // the window was closed, or a key pressed in it
//
// With onKey, openWindow({ ..., onKey }), the keys are the caller's and do not
// close it: onKey(down, keycode, time) for each KeyPress and KeyRelease, the
// server's keycode - evdev's code + 8 where the server is XWayland or Xorg
// with evdev or libinput - and onKey(null) when the window loses the focus.
//
// With onMouse, onMouse('move' | 'down' | 'up', x, y, button) for the pointer
// moved over the window and its buttons, X's numbers, the wheel's being 4 and
// 5; x and y in the window's pixels, and past its edges while a button is
// held.  win.hideCursor() hides X's own cursor over the window.
//
// No Xlib, no libraries: the protocol is a few fixed-layout requests over the
// server's Unix socket, and this file sends a dozen of them - CreateWindow,
// ChangeProperty for the title, CreateGC, MapWindow, ConfigureWindow when the
// size changes, PutImage, and InternAtom, with a second ChangeProperty, for
// WM_DELETE_WINDOW, so that the close button closes the window, and for
// hideCursor those that make an empty cursor; FreeGC's
// absence is the server's business when the connection goes.  The machine
// this was written on is a Chromebook, where Linux programs reach the
// display through XWayland; anything with an X server at $DISPLAY will do.
//
// AUTHENTICATION is the MIT-MAGIC-COOKIE-1 in $XAUTHORITY or ~/.Xauthority for
// the display's number, or none.  Only local displays, ":N", are supported.
//
// THE IMAGE is sent as a ZPixmap at the root window's depth, in strips that
// each fit the server's maximum request length, and kept for Expose events;
// a new one sends only the rows that changed.
// =============================================================================

import { createConnection } from 'node:net';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const pad4 = (n) => (n + 3) & ~3;

function cookie(display) {
  let buf;
  try { buf = readFileSync(process.env.XAUTHORITY || `${homedir()}/.Xauthority`); }
  catch { return null; }
  let o = 0;
  const field = () => { const n = buf.readUInt16BE(o); const v = buf.subarray(o + 2, o + 2 + n); o += 2 + n; return v; };
  while (o + 2 <= buf.length) {
    o += 2;                                            // family
    field();                                           // address
    const number = field().toString('latin1'), name = field().toString('latin1'), data = field();
    if (number === String(display) && name === 'MIT-MAGIC-COOKIE-1') return { name, data };
  }
  return null;
}

// The server's setup reply: the id range, the request limit, the image byte
// order, and the root window with its depth, visual masks and bits per pixel.
function parseSetup(b) {
  const vendorLen = b.readUInt16LE(24), nFormats = b[29];
  const s = {
    idBase: b.readUInt32LE(12), maxReq: b.readUInt16LE(26) * 4, msbImage: b[30] === 1,
  };
  let o = 40 + pad4(vendorLen);
  const formats = [];
  for (let i = 0; i < nFormats; i++, o += 8) formats.push({ depth: b[o], bpp: b[o + 1] });
  // The first screen.
  s.root = b.readUInt32LE(o);
  s.black = b.readUInt32LE(o + 12);
  s.visual = b.readUInt32LE(o + 32);
  s.depth = b[o + 38];
  const nDepths = b[o + 39];
  o += 40;
  for (let d = 0; d < nDepths; d++) {
    const nVis = b.readUInt16LE(o + 2);
    o += 8;
    for (let v = 0; v < nVis; v++, o += 24)
      if (b.readUInt32LE(o) === s.visual)
        s.masks = [b.readUInt32LE(o + 8), b.readUInt32LE(o + 12), b.readUInt32LE(o + 16)];
  }
  s.bpp = formats.find((f) => f.depth === s.depth)?.bpp;
  if (!s.masks || (s.bpp !== 32 && s.bpp !== 24)) throw new Error(`x11: unsupported visual (depth ${s.depth}, ${s.bpp} bpp)`);
  return s;
}

export function openWindow({ title = 'fructus', width = 640, height = 480, scale = 1, onKey = null, onMouse = null } = {}) {
  const m = /^(?:unix)?:(\d+)(?:\.\d+)?$/.exec(process.env.DISPLAY ?? '');
  if (!m) return Promise.reject(new Error(`x11: DISPLAY=${process.env.DISPLAY ?? ''} is not a local display`));
  const sock = createConnection(`/tmp/.X11-unix/X${m[1]}`);
  const auth = cookie(m[1]);

  return new Promise((resolve, reject) => {
    let inbuf = Buffer.alloc(0), setup = null, win = null;
    sock.on('error', (e) => (win ? win._close() : reject(new Error(`x11: ${e.message}`))));
    sock.on('connect', () => {
      const name = Buffer.from(auth ? auth.name : ''), data = auth ? auth.data : Buffer.alloc(0);
      const req = Buffer.alloc(12 + pad4(name.length) + pad4(data.length));
      req[0] = 0x6c;                                   // 'l': little-endian requests
      req.writeUInt16LE(11, 2);
      req.writeUInt16LE(name.length, 6);
      req.writeUInt16LE(data.length, 8);
      name.copy(req, 12);
      data.copy(req, 12 + pad4(name.length));
      sock.write(req);
    });
    sock.on('data', (chunk) => {
      inbuf = Buffer.concat([inbuf, chunk]);
      if (!setup) {
        if (inbuf.length < 8) return;
        const total = 8 + inbuf.readUInt16LE(6) * 4;
        if (inbuf.length < total) return;
        const reply = inbuf.subarray(0, total);
        inbuf = inbuf.subarray(total);
        if (reply[0] !== 1) {
          sock.destroy();
          return reject(new Error(`x11: connection refused: ${reply.subarray(8, 8 + reply[1]).toString('latin1')}`));
        }
        try { setup = parseSetup(reply); } catch (e) { sock.destroy(); return reject(e); }
        win = new Window(sock, setup, { title, width, height, scale, onKey, onMouse });
        resolve(win);
      }
      // Events, errors and replies: 32 bytes each, a reply longer by its length.
      while (inbuf.length >= 32) {
        const extra = inbuf[0] === 1 ? inbuf.readUInt32LE(4) * 4 : 0;
        if (inbuf.length < 32 + extra) break;
        win._event(inbuf.subarray(0, 32));
        inbuf = inbuf.subarray(32 + extra);
      }
    });
    sock.on('close', () => (win ? win._close() : reject(new Error('x11: the server closed the connection'))));
  });
}

class Window {
  constructor(sock, s, { title, width, height, scale, onKey, onMouse }) {
    this.sock = sock; this.s = s; this.scale = scale; this.onKey = onKey; this.onMouse = onMouse;
    this.id = s.idBase | 1; this.gc = s.idBase | 2;
    this.width = width * scale; this.height = height * scale;
    this.pic = null;
    this.closed = new Promise((r) => { this._resolve = r; });
    this.isClosed = false;
    const shifts = s.masks.map((mk) => [Math.clz32(mk & -mk) ^ 31, 32 - Math.clz32(mk) - (Math.clz32(mk & -mk) ^ 31)]);
    // A channel's 8 bits, cut or widened to its mask's width, in its place.
    this.chan = shifts.map(([sh, bits]) => (v) => ((bits >= 8 ? v << (bits - 8) : v >> (8 - bits)) << sh) >>> 0);

    const titleBuf = Buffer.from(title, 'latin1');
    this.req(1, s.depth, [this.id, s.root, 0 /* x | y */, this.width | this.height << 16, 0 | 1 << 16, 0,
                          0x2 | 0x800, s.black,
                          // KeyPress, Exposure, StructureNotify; KeyRelease and FocusChange for onKey;
                          // ButtonPress, ButtonRelease and PointerMotion for onMouse
                          0x1 | 0x8000 | 0x20000 | (onKey ? 0x2 | 0x200000 : 0) | (onMouse ? 0x4 | 0x8 | 0x40 : 0)]);
    this.req(18, 0, [this.id, 39 /* WM_NAME */, 31 /* STRING */, 8, titleBuf.length], titleBuf);
    this.req(55, 0, [this.gc, this.id, 0]);
    // The close button: InternAtom WM_PROTOCOLS and WM_DELETE_WINDOW, the
    // only requests here with replies, which come in order; then the window
    // says it takes WM_DELETE_WINDOW, which comes as a ClientMessage.
    this.atoms = [];
    for (const name of ['WM_PROTOCOLS', 'WM_DELETE_WINDOW']) {
      const b = Buffer.from(name, 'latin1');
      this.req(16, 0, [b.length], b);
    }
    this.req(8, 0, [this.id]);
  }

  // One request: its opcode, the byte after it, its 32-bit words, and any data.
  req(op, b1, words, data = null) {
    const n = 4 + words.length * 4 + (data ? pad4(data.length) : 0);
    const buf = Buffer.alloc(n);
    buf[0] = op; buf[1] = b1; buf.writeUInt16LE(n / 4, 2);
    words.forEach((w, i) => buf.writeUInt32LE(w >>> 0, 4 + 4 * i));
    if (data) data.copy(buf, 4 + words.length * 4);
    if (!this.isClosed) this.sock.write(buf);
  }

  // A cursor of one pixel that its mask leaves out: CreatePixmap, one bit
  // deep, CreateGC for it, whose foreground is 0, PolyFillRectangle,
  // CreateCursor, and the window's attribute.
  hideCursor() {
    const { s } = this, pixmap = s.idBase | 3, gc = s.idBase | 4, cursor = s.idBase | 5;
    this.req(53, 1, [pixmap, this.id, 1 | 1 << 16]);
    this.req(55, 0, [gc, pixmap, 0x4, 0]);
    this.req(70, 0, [pixmap, gc, 0, 1 | 1 << 16]);
    this.req(93, 0, [cursor, pixmap, pixmap, 0, 0, 0, 0]);
    this.req(2, 0, [this.id, 0x4000, cursor]);
  }

  show(pic) {
    this.pic = pic;
    const w = pic.width * this.scale, h = pic.height * this.scale;
    let full = false;
    if (w !== this.width || h !== this.height) {
      this.width = w; this.height = h;
      this.req(12, 0, [this.id, 0x4 | 0x8, w, h]);    // ConfigureWindow: width, height
      full = true;
    }
    this.draw(full);
  }

  // The picture's rows that differ from those last drawn - all of them for
  // an Expose or a new size - scaled and sent.  A key typed changes a row
  // of text, a twentieth of the window or less.
  draw(full = true) {
    const pic = this.pic;
    if (!pic || this.isClosed) return;
    const { scale, s } = this, bypp = s.bpp / 8, pw = pic.width, rowBytes = pw * 3;
    const rgb = Buffer.from(pic.rgb.buffer, pic.rgb.byteOffset, pic.rgb.length);
    let top = 0, end = pic.height;
    const last = this.drawn;
    if (!full && last && last.length === rgb.length) {
      const same = (y) => rgb.compare(last, y * rowBytes, (y + 1) * rowBytes, y * rowBytes, (y + 1) * rowBytes) === 0;
      while (top < end && same(top)) top++;
      while (end > top && same(end - 1)) end--;
      if (top === end) return;
    }
    this.drawn = Buffer.from(rgb);
    const w = this.width, stride = pad4(w * bypp);
    const [r, g, b] = this.chan;
    const pixel = (p) => (r(rgb[p]) | g(rgb[p + 1]) | b(rgb[p + 2])) >>> 0;
    // Strips of whole source rows that each fit the server's request.
    const perStrip = Math.max(1, Math.floor((s.maxReq - 24) / (stride * scale)));
    for (let y0 = top; y0 < end; y0 += perStrip) {
      const n = Math.min(perStrip, end - y0), h = n * scale;
      const ab = new ArrayBuffer(h * stride), data = Buffer.from(ab);
      for (let y = 0; y < n; y++) {
        const src = (y0 + y) * rowBytes, o = y * scale * stride;
        if (bypp === 4 && !s.msbImage) {
          const row = new Uint32Array(ab, o, w);
          for (let x = 0; x < pw; x++) row.fill(pixel(src + x * 3), x * scale, x * scale + scale);
        } else {
          for (let x = 0; x < w; x++) {
            const v = pixel(src + Math.floor(x / scale) * 3), q = o + x * bypp;
            if (bypp === 4) data.writeUInt32BE(v, q);
            else if (s.msbImage) { data[q] = v >> 16; data[q + 1] = v >> 8; data[q + 2] = v; }
            else { data[q] = v; data[q + 1] = v >> 8; data[q + 2] = v >> 16; }
          }
        }
        for (let k = 1; k < scale; k++) data.copy(data, o + k * stride, o, o + stride);
      }
      // PutImage, ZPixmap: drawable, gc, width | height, x | y, left pad, depth.
      this.req(72, 2, [this.id, this.gc, w | h << 16, 0 | (y0 * scale) << 16, s.depth << 8], data);
    }
  }

  _event(e) {
    const code = e[0] & 0x7f;
    if (code === 0 && !this.warned) {
      this.warned = true;
      console.error(`x11: error ${e[1]} from request ${e[10]}`);
      if (e[10] === 1) this.close();                                    // no window made
    } else if (code === 1 && this.atoms.length < 2) {                   // InternAtom's reply
      this.atoms.push(e.readUInt32LE(8));
      if (this.atoms.length === 2) {
        const data = Buffer.alloc(4);
        data.writeUInt32LE(this.atoms[1]);
        // ChangeProperty WM_PROTOCOLS, type ATOM, format 32, one item.
        this.req(18, 0, [this.id, this.atoms[0], 4, 32, 1], data);
      }
    } else if (code === 33 && e.readUInt32LE(8) === this.atoms[0]
               && e.readUInt32LE(12) === this.atoms[1]) this.close();      // ClientMessage: the close button
    else if (code === 12 && e.readUInt16LE(16) === 0) this.draw();     // Expose, the last of a batch
    else if ((code === 2 || code === 3) && this.onKey) this.onKey(code === 2, e[1], e.readUInt32LE(4));
    else if (code >= 4 && code <= 6 && this.onMouse)
      this.onMouse(['down', 'up', 'move'][code - 4], e.readInt16LE(24), e.readInt16LE(26), code === 6 ? 0 : e[1]);
    else if (code === 10 && this.onKey) this.onKey(null);                // FocusOut
    else if (code === 2) this.close();                                    // KeyPress
    else if (code === 17) this._close();                                  // DestroyNotify
  }

  close() { if (!this.isClosed) { this.sock.end(); this._close(); } }
  _close() { if (!this.isClosed) { this.isClosed = true; this._resolve(); } }
}
