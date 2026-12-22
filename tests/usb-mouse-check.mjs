#!/usr/bin/env node
// =============================================================================
// usb-mouse-check.mjs - crt/events-usb-mouse.c against tools/usb-mouse.js
// =============================================================================
//
//   node tests/usb-mouse-check.mjs
//
// tests/usb-mouse.c, an events_run program, prints what the mouse driver
// tells it, under tools/fcc-run.mjs, and that must be the movements the
// simulated mouse made: for every kind of mouse it can be, each laying its
// report out and describing it differently, down to one with no descriptor,
// whose wheel is lost; on either connector, beside a keyboard; with packets
// lost and spoilt on the wire; unplugged with a button down, which must be
// let go; and with the event ring full, when events merge but their sums
// must not change.  And a program that asked for keyboards alone must leave
// a mouse alone.  Skipped when the compiler is not built.
//
// And tools/x11-mouse.js: an X pointer's places as a live mouse's movements.
// =============================================================================

import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { MOUSE_KINDS, UsbMouse } from '../tools/usb-mouse.js';
import { X11Mouse } from '../tools/x11-mouse.js';

let bad = 0;
const check = (what, ok, why = '') => {
  if (!ok) { bad++; console.log(`FAIL  the mouse driver, ${what}${why ? `: ${why}` : ''}`); }
};
{
  const mouse = new UsbMouse({ kind: 'wide' }), pointer = new X11Mouse(mouse, { scale: 2 });
  const moves = () => mouse.schedule.slice(mouse.next).map((s) => s.move.join(' ')).join(', ');
  const take = () => { for (const s of mouse.schedule.slice(mouse.next)) s.report = []; mouse.next = mouse.schedule.length; };
  const step = (what, want, ...events) => {
    for (const e of events) pointer.event(...e);
    check(`an X pointer, ${what}`, moves() === want, moves());
    take();
  };
  step('the first place, by the corner', '0 -1280 -960 0, 0 100 50 0', ['move', 201, 100]);
  step('three movements added up', '0 30 -10 0', ['move', 220, 100], ['move', 240, 90], ['move', 260, 80]);
  step('no movement of a whole pixel', '', ['move', 261, 81]);
  step('a click where it moved to', '0 1 0 0, 1 0 0 0, 0 0 0 0', ['down', 262, 80, 1], ['up', 262, 80, 1]);
  step('a drag past the edge', '2 0 0 0, 2 508 439 0', ['down', 262, 80, 3], ['move', 1500, 2000]);
  step('and back', '2 -9 -9 0, 0 0 0 0', ['move', 1260, 940], ['up', 1260, 940, 3]);
  step('the wheel and the other buttons', '0 0 0 1, 4 0 0 0, 12 0 0 0, 28 0 0 0',
       ['down', 1260, 940, 4], ['up', 1260, 940, 4], ['down', 1260, 940, 4], ['down', 1260, 940, 5], ['down', 1260, 940, 6],
       ['down', 1260, 940, 2], ['down', 1260, 940, 8], ['down', 1260, 940, 9]);
  // Once offered to the host, a report is not added to: it may be sent again.
  pointer.event('move', 1258, 940);
  mouse.schedule.at(-1).report = [];
  pointer.event('move', 1256, 940);
  check('an X pointer, a report already offered', moves() === '28 -1 0 0, 28 -1 0 0', moves());
}
if (!existsSync('tools/fcc') || spawnSync('tools/fcc', ['--version']).status !== 0) {
  console.log('skip  crt/events-usb-mouse.c: no compiler');
  process.exit(0);
}

// Every bit of 8, both signs and both ends, buttons alone and together, and
// the wheel; the side buttons, which some kinds have; then past 8 bits, which the kinds with 8 clamp.
const MOVES = [[0, 1, 0, 0], [0, 0, 1, 0], [0, -1, -1, 0], [0, 85, -86, 0], [0, -127, 127, 0], [1, 0, 0, 0],
               [1, 5, -3, 0], [0, 0, 0, 0], [2, 0, 0, 0], [4, 0, 0, 0], [0, 0, 0, 1], [0, 0, 0, -1], [3, 2, 2, -3],
               [8, 0, 0, 0], [16, 0, 0, 0], [25, 4, 4, 0],
               [0, 1000, -1000, 0], [0, -1365, 1366, 0], [0, 2047, -2047, 0], [0, 20000, -30000, 0], [7, 0, 0, 0]];
const BITS = { wheel: 8, hp: 8, perixx: 12, stubborn: 8, boot: 8, id: 12, wide: 16 };
const SIDE = ['id', 'wide', 'perixx'];                            // with side buttons
const clamp = (v, kind) => { const m = (1 << (BITS[kind] - 1)) - 1; return Math.max(-m, Math.min(m, v)); };
const made = (kind) => MOVES.map(([b, x, y, w]) => [SIDE.includes(kind) ? b : b & 7, clamp(x, kind), clamp(y, kind), kind === 'boot' ? 0 : w]);
const events = (kind, port) => {
  let was = 0;
  return made(kind).filter(([b, x, y, w]) => { const say = x || y || w || b !== was; was = b; return say; })
    .map((m) => `m ${port} ${m.join(' ')}`).join('\n');
};

// Whether a report comes while the ring is full, to be merged with the next,
// turns on some tens of cycles: about one wait in four has none.  So four
// waits, of which one must.
const WAITS = [29900, 30000, 30100, 30200];
const FILES = ['_mouse', '_mouse.bin', ...WAITS.flatMap((w) => [`_mfull${w}`, `_mfull${w}.bin`]), '_mkeys', '_mkeys.bin', '_moves', '_held', '_mtext'];
writeFileSync('build/_moves', '# buttons dx dy wheel\n' + MOVES.map((m) => m.join(' ')).join('\n') + '\n');
writeFileSync('build/_held', '1 3 4\n1 5 6\n' + '1 0 0\n'.repeat(10) + '7 0 0\n');
writeFileSync('build/_mtext', 'keys\n');
execFileSync('tools/fcc', ['-O2', 'tests/usb-mouse.c', '-o', 'build/_mouse']);
for (const w of WAITS) execFileSync('tools/fcc', ['-O2', '-DFULL', `-DWAIT=${w}`, 'tests/usb-mouse.c', '-o', `build/_mfull${w}`]);
execFileSync('tools/fcc', ['-O2', 'tests/usb-keys.c', '-o', 'build/_mkeys']);

const run = (prog, ...args) => new Promise((done) => {
  execFile('node', ['tools/fcc-run.mjs', `build/${prog}.bin`, '--stats', '--max', '1e8', ...args],
           (e, stdout, stderr) => done({ status: e ? e.code : 0, out: stdout.trim(), err: stderr.trim() }));
});
const same = (what, r, want) => {
  check(`${what}: exits 0`, r.status === 0, `exit ${r.status} ${r.err}`);
  check(what, r.out === want, `\n${r.out}\nwhere\n${want}\nwas made`);
};

const jobs = [];
for (const kind of MOUSE_KINDS)
  jobs.push(async () => same(`a ${kind} mouse`, await run('_mouse', '--usb-mouse', 'build/_moves', '--usb-mouse-kind', kind), events(kind, 0)));
for (const kind of MOUSE_KINDS)
  jobs.push(async () => same(`a full-speed ${kind} mouse`, await run('_mouse', '--usb-full-speed', '0', '--usb-mouse', 'build/_moves',
                                                                    '--usb-mouse-kind', kind), events(kind, 0)));
for (const n of [3, 5])
  jobs.push(async () => {
    const r = await run('_mouse', '--usb-mouse1', 'build/_moves', '--usb-mouse-kind', 'id', '--usb-noise', String(n));
    same(`connector 1, noise 1 in ${n}`, r, events('id', 1));
  });
jobs.push(async () => {
  const r = await run('_mouse', '--usb-keyboard', 'build/_mtext', '--usb-mouse1', 'build/_moves');
  const lines = (c) => r.out.split('\n').filter((l) => l[0] === c).join('\n');
  check('beside a keyboard: the movements', lines('m') === events('wheel', 1), r.out);
  check('beside a keyboard: the keys', lines('k').startsWith('k 0 k\nk 0 e\nk 0 y\nk 0 s'), r.out);
});
jobs.push(async () => {
  // A full-speed keyboard and a low-speed mouse on one hub, devices 2 and 3.
  const r = await run('_mouse', '--usb-hub', '--usb-full-speed', '0', '--usb-keyboard', 'build/_mtext',
                      '--usb-mouse1', 'build/_moves');
  const lines = (c) => r.out.split('\n').filter((l) => l[0] === c).join('\n');
  check('behind a hub: exits 0', r.status === 0, `exit ${r.status} ${r.err}`);
  check('behind a hub, beside a keyboard: the movements', lines('m') === events('wheel', 3), r.out);
  check('behind a hub, beside a keyboard: the keys', lines('k').startsWith('k 2 k\nk 2 e\nk 2 y\nk 2 s'), r.out);
});
jobs.push(async () => {
  // Configured at about 150 ms, and held from 170 on.
  const r = await run('_mouse', '--usb-mouse', 'build/_held', '--usb-unplug', '260,360');
  check('unplugged: configured twice', /configured 2 times/.test(r.err), r.err);
  same('unplugged with a button down', r, 'm 0 1 3 4 0\nm 0 1 5 6 0\nm 0 0 0 0 0\nm 0 1 0 0 0\nm 0 7 0 0 0');
});
jobs.push(async () => {
  // int is 16 bits there.
  const want = [1, 2, 3].map((i) => made('wide').reduce((a, m) => a + m[i], 0) << 16 >> 16);
  const rs = await Promise.all(WAITS.map((w) => run(`_mfull${w}`, '--usb-mouse', 'build/_moves', '--usb-mouse-kind', 'wide')));
  const ns = rs.map((r) => {
    const [, n, ...sums] = r.out.split(' ').map(Number);
    check('the ring full: exits 0', r.status === 0, `exit ${r.status} ${r.err}`);
    check('the ring full: the sums', sums.join() === want.join(), `${r.out} where ${want.join(' ')} was made`);
    return n;
  });
  check('the ring full: events merged', Math.min(...ns) < events('wide', 0).split('\n').length, `${ns.join(' ')} events`);
});
jobs.push(async () => {
  const r = await run('_mkeys', '--usb-keyboard', 'build/_mtext', '--usb-mouse1', 'build/_moves');
  check('keyboards alone asked for: the keys', r.status === 0 && r.out === '0k0e0y0s0', `exit ${r.status} ${JSON.stringify(r.out)}`);
  check('keyboards alone asked for: the mouse left alone', /mouse on connector 1: its reports, 0 of \d+ taken; address 2, .*configured 0 times/.test(r.err), r.err);
});
// A few at a time: each is a node of its own.
await Promise.all([...Array(4)].map(async () => { while (jobs.length) await jobs.shift()(); }));
for (const f of FILES) rmSync(`build/${f}`, { force: true });

if (bad) { console.log(`FAIL  the mouse driver: ${bad} checks failed`); process.exit(1); }
console.log(`ok    crt/events-usb-mouse.c: ${MOUSE_KINDS.join(', ')} mice, at both speeds, with noise, beside a keyboard, behind a hub, unplugged, `
          + 'with the ring full, and left alone; tools/x11-mouse.js');
