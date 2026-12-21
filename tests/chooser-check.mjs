#!/usr/bin/env node
// =============================================================================
// chooser-check.mjs - the chooser, its entries and its flash, on the simulator
// =============================================================================
//
//   node tests/chooser-check.mjs
//
// tools/chooser-entry.mjs's layout against crt/include/fructus/chooser.h's,
// tools/qr.mjs against codes recorded when it was checked against another
// encoder, tools/flash-image.mjs's slots, and chooser/chooser.cc itself:
// nine entries in a flash image, run in tools/fcc-run.mjs with keys from the
// UART, each run's last frame read back.
//
//   - at power-up: the first seven icons, every pixel of the six with no
//     sprite; the first one's sprite; its yellow bars; and its QR code,
//     module for module, with the quiet zone;
//   - End: the last seven, the bars at the last place, no QR code;
//   - right and Enter on an entry for bitstream 1: "starting entry 1", a
//     warm boot whose record at word 0 names page 0x21, and
//     examples/hello.c's lines from it;
//   - Enter on the first: "starting entry 0", a soft boot into the 64 KB at
//     page 0x20, and examples/display.c's red bar at the top left.
//
// Skips when the compiler is not built.
// =============================================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { ENTRY, makeEntry, readPpm, direct } from '../tools/chooser-entry.mjs';
import { qr } from '../tools/qr.mjs';
import { pngPixels } from '../tools/png.js';
import { title, ORANGE } from '../chooser/logo.mjs';

let fails = 0, checks = 0;
const check = (name, ok, detail = '') => {
  checks++;
  if (!ok && fails++ < 20) console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`);
};

// --- the layout, against the header's own static asserts -------------------
const h = readFileSync('crt/include/fructus/chooser.h', 'utf8');
for (const [, f, n] of h.matchAll(/CHOOSER_AT \((\w+), (\d+)\)/g))
  check(`chooser.h's ${f} at ${n}`, ENTRY.at[f] === +n, `chooser-entry.mjs has ${ENTRY.at[f]}`);
for (const [name, v] of [['ENTRY_SIZE', ENTRY.SIZE], ['ICON_W', ENTRY.ICON_W], ['ICON_H', ENTRY.ICON_H],
  ['LOOKS', ENTRY.LOOKS], ['STEPS', ENTRY.STEPS], ['FIELD', ENTRY.FIELD], ['LINE', ENTRY.LINE],
  ['LINES', ENTRY.LINES], ['QR_MAX', ENTRY.QR_MAX], ['URL', ENTRY.URL], ['RESTART', ENTRY.RESTART], ['VERSION', ENTRY.VERSION]]) {
  const m = new RegExp(`#define CHOOSER_${name}\\s+(0x[0-9a-f]+|\\d+)`).exec(h);
  check(`CHOOSER_${name}`, m && Number(m[1]) === v, m ? `${m[1]} against ${v}` : 'not in chooser.h');
}

// --- the QR encoder, against codes checked module for module (2026-12-19) ----
const hash = (q) => createHash('sha256').update(q.dark.map((r) => r.map((v) => (v ? 1 : 0)).join('')).join('\n'))
  .digest('hex').slice(0, 16);
for (const [text, version, level, mask, h16] of [
  ['https://github.com/erikcorry/fructus', 3, 'M', 3, '3c04eca0bed6d8b1'],
  ['HELLO', 1, 'M', 4, 'c346c75add569873'],
]) {
  const q = qr(text);
  check(`QR of ${text}`, q.version === version && q.level === level && q.mask === mask && hash(q) === h16,
        `${q.version}-${q.level} mask ${q.mask} ${hash(q)}`);
}

if (!existsSync('build/gcc/gcc/xgcc') || !existsSync('build/cross-bin/fructus-elf-as')) {
  console.log(`${fails ? 'FAIL' : 'ok  '}  tests/chooser-check.mjs: ${checks} checks of the layout and QR codes; `
            + 'the rest skipped, the compiler is not built');
  process.exit(fails ? 1 : 0);
}

// --- the programs and a flash of nine entries ----------------------------------
const DIR = 'build/chooser-check';
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
const fcc = (...args) => execFileSync('tools/fcc', args, { stdio: 'inherit' });
fcc('-Os', '-mmul', '-T', 'ld/fructus-writethru.ld', 'chooser/chooser.cc', 'terminal/font5.cc', '-o', `${DIR}/chooser`);
fcc('-O2', 'examples/display.c', '-o', `${DIR}/display`);
fcc('-O2', 'examples/hello.c', '-o', `${DIR}/hello`);

const ART = resolve('chooser/entries');
const URL = 'https://github.com/erikcorry/fructus';
const icons = ['terminal', 'teletext', 'embedded'];
const entries = Array.from({ length: 9 }, (_, k) => {
  const j = k === 0
    ? { name: ['Zero'], description: 'The first entry, with a sprite and a QR code.', url: URL,
        icon: `${ART}/display.ppm`, looks: `${ART}/display-looks.ppm`, timeline: [[0, 4, -10, 0]],
        program: resolve(`${DIR}/display.bin`) }
    : { name: ['Entry', String(k)], version: String(k), icon: `${ART}/${icons[k % 3]}.ppm`,
        bitstream: k === 1 ? 1 : 0, program: resolve(`${DIR}/hello.bin`) };
  const f = `${DIR}/e${k}.json`;
  writeFileSync(f, JSON.stringify(j));
  return f;
});
execFileSync('node', ['tools/flash-image.mjs', 'none', `${DIR}/chooser.bin`, '-o', `${DIR}/flash.bin`,
  ...entries.flatMap((e) => ['--entry', e])], { stdio: ['ignore', 'ignore', 'inherit'] });

const flash = readFileSync(`${DIR}/flash.bin`);
const chooser = readFileSync(`${DIR}/chooser.bin`);
check('the chooser at 0x100000', flash.subarray(0x100000, 0x100000 + chooser.length).equals(chooser));
entries.forEach((e, k) => {
  const { entry, program } = makeEntry(e), code = readFileSync(program);
  check(`entry ${k} in its slot`, flash.subarray(0x110000 + k * 0x2000, 0x112000 + k * 0x2000).equals(entry));
  check(`entry ${k}'s program at page 0x${(0x20 + k).toString(16)}`,
        flash.subarray(0x200000 + k * 0x10000, 0x200000 + k * 0x10000 + code.length).equals(code));
});

// --- the chooser, run -------------------------------------------------------
const run = (name, keys, max, extra = []) => {
  const frames = `${DIR}/${name}`;
  writeFileSync(`${DIR}/${name}.in`, keys);
  const r = spawnSync('node', ['tools/fcc-run.mjs', `${DIR}/chooser.bin`, '--flash', `${DIR}/flash.bin`,
    '--input', `${DIR}/${name}.in`, '--frames', frames, '--max', String(max), ...extra], { encoding: 'utf8' });
  const last = readdirSync(frames).sort().at(-1);
  return { out: r.stdout, err: r.stderr, px: last ? pngPixels(`${frames}/${last}`) : null };
};
const rgbOf = (b) => {
  const k = b >> 3, q = [Math.floor(k / 9), Math.floor(k / 3) % 3, k % 3], hb = [b >> 2 & 1, b >> 1 & 1, b & 1];
  return q.map((v, i) => 51 * (2 * v + hb[i]));
};
const at = (px, x, y) => [px[3 * (640 * y + x)], px[3 * (640 * y + x) + 1], px[3 * (640 * y + x) + 2]];
const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const YELLOW = [255, 255, 0], BLACK = [0, 0, 0], WHITE = [255, 255, 255], GREY = [153, 153, 153];
// The layout, from the chooser itself.
const source = readFileSync('chooser/chooser.cc', 'utf8');
const constant = (name) => {
  const m = source.match(new RegExp(`\\b${name} = (\\d+)`));
  if (!m) throw new Error(`chooser-check: no ${name} in chooser.cc`);
  return +m[1];
};
const STRIP_Y = constant('STRIP_Y'), QR_Y = constant('QR_Y'), KEYS_Y = constant('KEYS_Y');
const TITLE_Y = constant('TITLE_Y'), TITLE_X = 8 * constant('TITLE_CELL'), ICON_X = 22, PITCH = 90;

// The title, every pixel: chooser/logo.mjs's, orange in its ramp.
const titleCheck = (px) => {
  const t = title(), ramp = [BLACK, ...ORANGE.map((l) => l.map((v) => 51 * v))];
  let bad = 0;
  t.preview.forEach((line, y) => line.forEach((v, x) => { if (!same(at(px, TITLE_X + x, TITLE_Y + y), ramp[v])) bad++; }));
  return bad;
};

// The keys' line right of the middle, where the URL is: its grey pixels,
// and the rightmost, which is within a cell of the QR code's right edge.
const urlPixels = (px) => {
  let n = 0, right = -1;
  for (let y = KEYS_Y; y < KEYS_Y + 8; y++)
    for (let x = 320; x < 640; x++) if (same(at(px, x, y), GREY)) { n++; right = Math.max(right, x); }
  return { n, right };
};

const iconOf = (k) => {
  const p = readPpm(k === 0 ? `${ART}/display.ppm` : `${ART}/${icons[k % 3]}.ppm`);
  return (x, y) => rgbOf(direct(p.rgb[3 * (52 * y + x)], p.rgb[3 * (52 * y + x) + 1], p.rgb[3 * (52 * y + x) + 2]));
};
const iconAt = (px, place, k) => {
  const want = iconOf(k);
  let bad = 0;
  for (let y = 0; y < 39; y++)
    for (let x = 0; x < 52; x++) if (!same(at(px, ICON_X + PITCH * place + x, STRIP_Y + y), want(x, y))) bad++;
  return bad;
};
const barsAt = (px, place) => {
  const x = ICON_X + PITCH * place;
  return [x - 5, x - 4, x + 55, x + 56].every((bx) => same(at(px, bx, STRIP_Y), YELLOW) && same(at(px, bx, STRIP_Y + 38), YELLOW));
};

// At power-up.
{
  const { out, px } = run('first', '', 3e6);
  check('first run: ready', out.includes('chooser: ready'), out);
  if (px) {
    for (let p = 1; p < 7; p++) {
      const bad = iconAt(px, p, p);
      check(`first run: place ${p}'s icon, entry ${p}'s`, bad === 0, `${bad} pixels differ`);
    }
    const ballSeen = [...Array(21).keys()].some((y) => [...Array(24).keys()]
      .some((x) => same(at(px, ICON_X + 4 + x, STRIP_Y - 10 + y), [255, 204, 0])));
    check('first run: entry 0\'s sprite over its icon', ballSeen);
    const tb = titleCheck(px);
    check('first run: the title, every pixel', tb === 0, `${tb} pixels differ`);
    check('first run: the bars at place 0', barsAt(px, 0));
    check('first run: no bars at place 1', !barsAt(px, 1));
    const q = qr(URL), x0 = 160 - constant('QR_MARGIN') - q.size - 8;
    let bad = 0;
    for (let my = -4; my < q.size + 4; my++)
      for (let mx = -4; mx < q.size + 4; mx++) {
        const dark = my >= 0 && my < q.size && mx >= 0 && mx < q.size && q.dark[my][mx];
        const c = at(px, 4 * (x0 + 4 + mx) + 2, QR_Y + 4 * (4 + my) + 2);
        if (!same(c, dark ? BLACK : GREY)) bad++;
      }
    check('first run: the QR code, every module and the quiet zone', bad === 0, `${bad} modules differ`);
    const u = urlPixels(px);
    const edge = 4 * (160 - constant('QR_MARGIN'));       // the QR code's right, exclusive
    check('first run: its URL under it, right-justified', u.n > 0 && u.right < edge && u.right >= edge - 5,
          `${u.n} grey pixels, the rightmost at ${u.right}`);
  } else check('first run: a frame', false);
}

// End: the last seven.
{
  const { px } = run('end', '\x1b[F', 3e6);
  if (px) {
    for (let p = 0; p < 7; p++) {
      const bad = iconAt(px, p, p + 2);
      check(`after End: place ${p}'s icon, entry ${p + 2}'s`, bad === 0, `${bad} pixels differ`);
    }
    check('after End: the bars at place 6', barsAt(px, 6));
    check('after End: no URL', urlPixels(px).n === 0);
    check('after End: no QR code', same(at(px, 4 * (160 - constant('QR_MARGIN') - 20), QR_Y + 60), BLACK));
  } else check('after End: a frame', false);
}

// An entry for another bitstream: a warm boot, with the page in the record.
{
  const { out, err } = run('other', '\x1b[C\r', 6e6, ['--trace']);
  check('bitstream 1: "starting entry 1"', out.includes('chooser: starting entry 1'), out);
  check('bitstream 1: a warm boot, the record naming page 0x21',
        /warm boot into bitstream 1, its record page 0x21/.test(err), err.split('\n').filter((l) => /boot/.test(l)).join('\n'));
  check('bitstream 1: hello.c ran', out.includes('Hello 1\n'), out);
}

// Model B's updater jumper, J11 pins 3-4, --jumpers 2: with no updater in
// the flash - this image has no bitstreams, so no icemulti header - the
// chooser says so and carries on; with a header whose bitstream 3 is not
// bitstream 0's, it warm-boots into bitstream 3 at once, page 0x08, here
// hello.c.
{
  const { out, err } = run('jumper-none', '', 3e6, ['--jumpers', '2', '--trace']);
  check('updater jumper, no updater: said', out.includes('the updater jumper is fitted, but bitstream 3 is not an updater'), out);
  check('updater jumper, no updater: the chooser carries on', out.includes('chooser: ready') && !/warm boot/.test(err), out);
  const with3 = Buffer.from(flash);
  const record = (at, addr) => with3.set([0x7e, 0xaa, 0x99, 0x7e, 0x92, 0x00, 0x00, 0x44, 0x03,
                                          addr >> 16, addr >> 8 & 0xff, addr & 0xff, 0x82, 0x00, 0x00, 0x01, 0x08], at);
  [0x00, 0x20, 0x40, 0x60].forEach((at) => record(at, 0x0000a0));   // power-on and bitstreams 0 - 2: bitstream 0's
  record(0x80, 0x060000);                                             // bitstream 3: its own
  const hello = readFileSync(`${DIR}/hello.bin`);
  with3.set(hello, 0x080000);
  writeFileSync(`${DIR}/flash3.bin`, with3);
  const r = spawnSync('node', ['tools/fcc-run.mjs', `${DIR}/chooser.bin`, '--flash', `${DIR}/flash3.bin`,
    '--jumpers', '2', '--max', '3e6', '--trace'], { encoding: 'utf8' });
  check('updater jumper: a warm boot into bitstream 3, page 0x08',
        /warm boot into bitstream 3, its record page 0x8\b/.test(r.stderr), r.stderr.split('\n').filter((l) => /boot/.test(l)).join('\n'));
  check('updater jumper: before the chooser drew anything', !r.stdout.includes('chooser: ready'), r.stdout);
  check('updater jumper: the updater\'s program ran', r.stdout.includes('Hello'), r.stdout);
  const { out: plain } = run('jumper-slot0', '', 3e6, ['--jumpers', '1']);
  check('slot 0 jumper alone: the chooser as ever', plain.includes('chooser: ready') && !plain.includes('updater'), plain);
}

// Enter: a soft boot into examples/display.c.
{
  const { out, px } = run('start', '\r', 6e6);
  check('Enter: "starting entry 0"', out.includes('chooser: starting entry 0'), out);
  check('Enter: display.c\'s first bar, red, at the top left', px && same(at(px, 20, 20), [255, 0, 0]),
        px ? at(px, 20, 20).join(' ') : 'no frame');
}

rmSync(DIR, { recursive: true, force: true });
if (fails) {
  console.log(`FAIL  tests/chooser-check.mjs: ${fails} of ${checks} checks`);
  process.exit(1);
}
console.log(`ok    tests/chooser-check.mjs: ${checks} checks - the entry layout, QR codes, the flash's slots, `
          + 'and the chooser: icons, sprite, bars, QR modules, End, a warm boot, the updater jumper, a soft boot');
