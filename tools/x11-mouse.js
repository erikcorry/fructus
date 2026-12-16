// =============================================================================
// x11-mouse.js - an X11 window's pointer as a USB mouse's: tools/x11.js's
// onMouse into tools/usb-mouse.js's live reports
// =============================================================================
//
//   const pointer = new X11Mouse(mouse, { scale });
//   openWindow({ ..., onMouse: (what, x, y, button) => pointer.event(what, x, y, button) });
//
// X SAYS WHERE THE POINTER IS AND A MOUSE HOW FAR IT MOVED.  crt/pointer.c
// adds the movements up, without acceleration, and keeps its arrow on the
// screen; so the first event here moves it further up and left than the
// screen is big, which leaves it in the corner wherever it was, and from
// there it is moved to X's place, and each time by the difference.  A place
// outside the window, which X gives while a button is held, is the edge's.
//
// THE WHEEL is buttons 4 and 5 in X, a press and a release a notch, and the
// side buttons 8 and 9.  6 and 7, the wheel tilted, are dropped.
// =============================================================================

// X's buttons to the report's bits.
const BITS = { 1: 1, 2: 4, 3: 2, 8: 8, 9: 16 };

export class X11Mouse {
  constructor(mouse, { scale = 1, width = 640, height = 480 } = {}) {
    Object.assign(this, { mouse, scale, width, height, x: null, y: null, buttons: 0 });
  }

  // what: 'move', 'down' or 'up', at (x, y) in the window.
  event(what, x, y, button = 0) {
    const on = (v, n) => Math.max(0, Math.min(n - 1, Math.floor(v / this.scale)));
    x = on(x, this.width); y = on(y, this.height);
    if (this.x === null) {
      this.mouse.live(0, -2 * this.width, -2 * this.height, 0);
      this.mouse.live(0, x, y, 0, false);             // not added to that one
    } else if (x !== this.x || y !== this.y) this.mouse.live(this.buttons, x - this.x, y - this.y, 0);
    this.x = x; this.y = y;
    if (what === 'move') return;
    if (what === 'down' && (button === 4 || button === 5)) this.mouse.live(this.buttons, 0, 0, button === 4 ? 1 : -1);
    const bit = BITS[button] ?? 0, now = what === 'down' ? this.buttons | bit : this.buttons & ~bit;
    if (now !== this.buttons) this.mouse.live(this.buttons = now, 0, 0, 0);
  }
}
