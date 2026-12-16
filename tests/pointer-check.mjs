#!/usr/bin/env node
// =============================================================================
// pointer-check.mjs - crt/pointer.c, the mouse pointer, as it shows
// =============================================================================
//
//   node tests/pointer-check.mjs
//
// tests/pointer.c, its pointer moved by tools/usb-mouse.js's mouse, under
// tools/fcc-run.mjs: it must say the places the movements make, held to the
// screen at each edge and corner, and every frame must be the blue screen
// with one whole arrow, drawn here apart, at one of those places and in
// their order, or with none before the mouse moves and while it is hidden -
// though the program moves the sprite late and in mid-picture, and never
// while the beam is on it.  Skipped when
// the compiler is not built.
// =============================================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { pngPixels } from '../tools/png.js';

if (!existsSync('tools/fcc') || spawnSync('tools/fcc', ['--version']).status !== 0) {
  console.log('skip  crt/pointer.c: no compiler');
  process.exit(0);
}
let bad = 0;
const check = (what, ok, why = '') => {
  if (!ok) { bad++; console.log(`FAIL  the mouse pointer, ${what}${why ? `: ${why}` : ''}`); }
};

const ARROW = ['X', 'XX', 'X.X', 'X..X', 'X...X', 'X....X', 'X.....X', 'X......X', 'X.......X', 'X........X',
               'X.....XXXXX', 'X..X..X', 'X.X X..X', 'XX  X..X', 'X    X..X', '     X..X', '      XX'];
const screen = (x, y, shown) => {
  const rgb = Buffer.alloc(640 * 480 * 3);
  for (let i = 2; i < rgb.length; i += 3) rgb[i] = 255;
  if (shown) ARROW.forEach((row, j) => [...row].forEach((c, i) => {
    if (c !== ' ' && x + i < 640 && y + j < 480) rgb.fill(c === 'X' ? 255 : 0, ((y + j) * 640 + x + i) * 3, ((y + j) * 640 + x + i) * 3 + 3);
  }));
  return rgb;
};

// Buttons alone, which show nothing; the edges and corners, past them by
// more than an int holds; hidden with the right button, and shown again; and
// down the screen and up in steps, short of and past the arrow's height.
const moves = [[1, 0, 0], [0, 0, 0], [0, 100, 50], [0, -32767, 0], [0, 0, -32767], [0, 32767, 32767], [0, 32767, 0],
               [0, 0, -32767], [0, -32767, 32767], [0, 300, -200], [2, 0, 0], [0, 0, 0], [0, 7, 3]];
for (let i = 0; i < 12; i++) moves.push([0, 3, 9], [0, -20, -60], [0, 30, 70]);
moves.push([7, 0, 0]);
let x = 320, y = 240, shown = 0;
const clamp = (v, n) => Math.max(0, Math.min(n - 1, v));
const places = moves.map(([b, dx, dy]) => {
  x = clamp(x + dx, 640); y = clamp(y + dy, 480);
  shown = b === 2 ? 0 : dx || dy ? 1 : shown;
  return [x, y, shown];
});

writeFileSync('build/_pmoves', moves.map((m) => m.join(' ')).join('\n'));
rmSync('build/_pframes', { recursive: true, force: true });
execFileSync('tools/fcc', ['-O2', '-T', 'ld/fructus-writethru.ld', 'tests/pointer.c', '-o', 'build/_ptr']);
const run = spawnSync('node', ['tools/fcc-run.mjs', 'build/_ptr.bin', '--usb-mouse', 'build/_pmoves', '--usb-mouse-kind', 'wide',
                               '--frames', 'build/_pframes', '--stats', '--max', '1e8'], { encoding: 'utf8' });
check('exits 0', run.status === 0, `exit ${run.status} ${run.stderr.trim()}`);
// The frames can't show a tear, tools/gpu.js drawing each at once, but it
// counts the writes that would make one.
check('never moved under the beam', !/tears it/.test(run.stderr), run.stderr.trim());
// The driver adds movements up only when the ring is full, so each has its line.
check('its places', run.stdout.trim() === places.map((p) => p.join(' ')).join('\n'), run.stdout);

const want = [screen(0, 0, 0), ...places.map((p) => screen(...p))];
const frames = existsSync('build/_pframes') ? readdirSync('build/_pframes').sort() : [];
let at = 0, seen = new Set(), started = false;
for (const f of frames) {
  const px = pngPixels(`build/_pframes/${f}`);
  if (!started && !px.equals(want[0])) continue;       // before the screen is made
  started = true;
  const n = want.findIndex((w, i) => i >= at && px.equals(w));
  check(`${f}: one whole arrow, or none, where it should be`, n >= 0, `not a place from ${at} on`);
  if (n < 0) break;
  at = n;
  seen.add(String(places[n - 1]));
}
check('the frames get to the last place', want[at]?.equals(want.at(-1)), `${at} of ${places.length}`);
check('most of the places are seen', seen.size > 15, `${seen.size}`);
for (const f of ['_pmoves', '_pframes', '_ptr', '_ptr.bin']) rmSync(`build/${f}`, { recursive: true, force: true });

if (bad) { console.log(`FAIL  the mouse pointer: ${bad} checks failed`); process.exit(1); }
console.log(`ok    crt/pointer.c: ${places.length} places, held to the screen, and ${seen.size} seen in ${frames.length} frames, `
          + 'each with one whole arrow or none');
