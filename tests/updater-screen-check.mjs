#!/usr/bin/env node
// =============================================================================
// updater-screen-check.mjs - what updater/screen.cc shows, read off the screen
// =============================================================================
//
//   node tests/updater-screen-check.mjs
//
// The updater on tools/fcc-run.mjs with a PC that sends it files, its frames
// turned back into text by the font in terminal/font.cc, and the colours
// behind it.  Every cell of every frame must be a character of the font's, so
// that a picture half drawn or a buffer with something missing shows; the
// text must go through what happens in order; and the two buffers must end
// the same.
//
// THE WARNING COMES BEFORE THE COPY: stopped at moments about its start, a
// run whose section 2 has been touched has shown DO NOT UNPLUG.  And after a
// copy that failed it stays, through another section's update.
// =============================================================================

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { pngPixels } from '../tools/png.js';
import { ENTRY } from '../tools/chooser-entry.mjs';
import { packageOf, UPDATER } from './dfu-session.mjs';

const DIR = 'build/updater-screen-check', SECTION = 0x20000, sh = promisify(execFile);
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
let bad = 0, checks = 0;
const check = (what, ok, more = '') => { checks++; if (!ok) { bad++; console.log(`FAIL  tests/updater-screen-check.mjs: ${what} ${more}`); } };

// --- the font, by character ---------------------------------------------------
const source = readFileSync('terminal/font.cc', 'latin1');
const numbers = (name) => {
  const from = source.indexOf('{', source.indexOf(` ${name}[`));
  const body = source.slice(from, source.indexOf('};', from)).replace(/\/\*.*?\*\/|\/\/.*/g, '');
  return body.match(/0x[0-9a-f]+|\b\d+\b/g).map(Number);
};
const FONT = numbers('FONT'), GLYPH = numbers('GLYPH'), ZONES = numbers('ZONE_OF_LINE'), H = 17, ROWS = 28, COLS = 80, TOP = 2;
const DOTTED_I = Number(/DOTTED_I = (0x\w+)/.exec(source)[1]);
const CHARS = new Map();
for (let c = 32; c < 127; c++)
  CHARS.set(Array.from({ length: H }, (_, y) => FONT[256 * y + GLYPH[256 * ZONES[y] + (c === 105 ? DOTTED_I : c)]]).join(), String.fromCharCode(c));
check('the font is read', CHARS.size === 95 && FONT.length === H * 256 && ZONES.length === H, `${CHARS.size} ${FONT.length} ${ZONES.length}`);

// A frame's rows of text, and the paper's colour at a row and column: that of
// the cell's top line, which no character has ink on at its left.
const decode = (file) => {
  const p = pngPixels(file), rgb = p.rgb ?? p;
  const pixel = (x, y) => rgb[(y * 640 + x) * 3] << 16 | rgb[(y * 640 + x) * 3 + 1] << 8 | rgb[(y * 640 + x) * 3 + 2];
  const paper = (row, col) => pixel(col * 8, TOP + row * H);
  const rows = Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) => {
    const back = paper(r, c);
    const bits = Array.from({ length: H }, (_, y) => { let b = 0; for (let x = 0; x < 8; x++) if (pixel(c * 8 + x, TOP + r * H + y) !== back) b |= 1 << x; return b; });
    return CHARS.get(bits.join()) ?? '\u25a1';
  }).join('').trimEnd());
  return { rows, paper, text: rows.join('\n') };
};

// --- the runs --------------------------------------------------------------------
await sh('tools/fcc', ['-Os', '-Wall', ...UPDATER, '-o', `${DIR}/u`]);
const before = Buffer.alloc(0x400000, 0xff);
before.fill(0x5a, 0, 4 * SECTION);
Buffer.concat(Array(5).fill(Buffer.from('7eaa997e92000044030000a08200000108000000000000000000000000000000', 'hex'))).copy(before);
packageOf(ENTRY.DATA, ['Chooser'], 100, 1).copy(before, 2 * SECTION);
const old = packageOf(ENTRY.PROGRAM, ['Old', 'game'], 0x10000, 2);
old.write('1.2      ', ENTRY.at.version_text ?? 50, 'latin1');
old.copy(before, 6 * SECTION);
packageOf(ENTRY.PROGRAM, ['Nine char', 'long name'], 100, 3).copy(before, 31 * SECTION);
writeFileSync(`${DIR}/before.bin`, before);

const run = async (name, body, ...args) => {
  const frames = `${DIR}/${name}`;
  writeFileSync(`${frames}.mjs`, `import { download, CRITICAL, EMPTY, PACKAGES } from '../../tests/dfu-session.mjs';
export default function* (host) { const seen = 150; yield* host.sleep(seen); yield* host.enumerate(); const errors = [];
  const send = function* (...a) { errors.push(yield* download(host, ...a)); yield* host.sleep(seen); };
  ${body}
  return \`errors \${errors.join(' ')}\`; }\n`);
  let r;
  try { r = await sh('node', ['tools/fcc-run.mjs', `${DIR}/u.bin`, '--usb-host', `${frames}.mjs`, '--stats', '--flash', `${DIR}/before.bin`,
                              '--flash-save', `${frames}.bin`, '--frames', frames, '--max', '1e9', ...args]); }
  catch (e) { r = e; }
  return { stderr: r.stderr, files: readdirSync(frames).sort().map((f) => `${frames}/${f}`), flash: existsSync(`${frames}.bin`) ? readFileSync(`${frames}.bin`) : before };
};
// All its frames, and that they are whole; the first is what was there before.
const shown = async (name, errors, body, ...args) => {
  const { stderr, files } = await run(name, body, ...args);
  check(`${name}: the PC's side`, stderr.includes(`errors ${errors};`), stderr);
  const all = files.map(decode), begun = all.findIndex((f) => f.rows[0] === ' Fructus Model B updater');
  check(`${name}: a title`, begun >= 0 && begun < 6, `at frame ${begun}`);
  for (const [k, f] of all.entries()) if (k >= begun && f.text.includes('\u25a1')) { check(`${name}: frame ${k} is whole`, false, f.text); break; }
  checks++;
  return all.slice(begun);
};
const RED = 0xcc0000, GREEN = 0x00cc00, YELLOW = 0xffff00;
const DOING = 21, BAR = 22, WARNING = 24;
// Row 21 goes through these, in this order.
const goes = (name, frames, ...want) => {
  let at = 0;
  for (const w of want) {
    const k = frames.findIndex((f, i) => i >= at && f.rows[DOING] === ` ${w}`);
    check(`${name}: "${w}"`, k >= 0, `after frame ${at}: ${[...new Set(frames.slice(at).map((f) => f.rows[DOING]))].join(' / ')}`);
    if (k >= 0) at = k;
  }
};
const grows = (name, frames, colour, words) => {
  const lengths = frames.filter((f) => f.rows[DOING].startsWith(words)).map((f) => Array.from({ length: 64 }, (_, c) => f.paper(BAR, 8 + c)).filter((p) => p === colour).length);
  check(`${name}: the bar grows`, new Set(lengths).size > 10 && lengths.every((n, k) => !k || n >= lengths[k - 1]), lengths.join(' '));
  return Math.max(...lengths);
};
const warned = (f) => f.rows[WARNING].includes('DO NOT UNPLUG') && f.paper(WARNING, 0) === RED && f.paper(WARNING, 79) === RED;

await Promise.all([
  (async () => {
    const f = await shown('plain', '0 0 3 1 2 9 0', `yield* send(6, PACKAGES[9]); yield* send(6, EMPTY); yield* send(2, CRITICAL[2]); yield* send(4, PACKAGES[6]);
      yield* send(12, Buffer.alloc(9000, 1)); yield* send(13, PACKAGES[6].subarray(0, 8192));
      errors.push(yield* download(host, 7, PACKAGES[8], 9)); yield* host.enumerate(9); yield* host.sleep(seen);`);
    goes('plain', f, 'Ready for a file from the PC', 'Installed: section 6, Same game', 'Wiped: section 6',
      'Refused: section 2, it needs J11 pins 1-2 fitted', 'Refused: section 4, this file does not belong there',
      'Refused: section 12, the file is not a package', 'Refused: section 13, the file is too short', 'Broken off: section 7, Full');
    const ready = f.filter((x) => x.rows[DOING] === ' Ready for a file from the PC').at(-1).rows;
    check('section 0', ready[2].startsWith("  0  Chooser's bitstream"), ready[2]);
    check('sections 1 and 17', ready[3] === `  1  empty${' '.repeat(31)}17  empty`, ready[3]);
    check('section 6, its version, and 22', ready[8] === `  6  Old game${' '.repeat(12)}1.2${' '.repeat(13)}22  empty`, ready[8]);
    check('section 31', ready[17].endsWith(' 31  Nine char long name'), ready[17]);
    check('no pins 1-2', ready[19] === ' J11 pins 1-2 are not fitted: sections 0-3 are safe');
    check('never told not to unplug', !f.some((x) => x.rows[WARNING]));
    check('section 6 wiped', f.at(-1).rows[8].startsWith('  6  empty'), f.at(-1).rows[8]);
    check('section 7 half there is empty', f.at(-1).rows[9].startsWith('  7  empty'), f.at(-1).rows[9]);
    grows('plain', f.slice(0, f.findIndex((x) => x.rows[DOING].includes('Installed'))), GREEN, ' Receiving: section 6, Same game, ');
    check('72 KB', f.some((x) => x.rows[DOING] === ' Receiving: section 6, Same game, 72 KB'));
  })(),
  (async () => {
    const f = await shown('pins', '0 3 0', 'yield* send(2, CRITICAL[2]); yield* send(2, EMPTY); yield* send(0, CRITICAL[0]);', '--jumpers', '1');
    goes('pins', f, 'Copying into place: section 2, Chooser', 'Installed: section 2, Chooser', 'Refused: section 2, it can be replaced, but not wiped',
      'Copying into place: section 0, Bitstream b-chooser', 'Installed: section 0, Bitstream b-chooser');
    check('pins 1-2', f.at(-1).rows[19] === ' J11 pins 1-2 are fitted: sections 0-3 can be replaced');
    for (const x of f) if (warned(x) !== x.rows[DOING].startsWith(' Copying')) { check('the warning with the copy, and only then', false, x.text); break; }
    check('plugged in until it is done', f.some((x) => x.rows[DOING].startsWith(' Receiving') && x.rows[WARNING].includes('Leave the board plugged in')));
    // The last of its 64 cells may be drawn too late to be seen.
    const most = grows('the copy', f.slice(0, f.findIndex((x) => x.rows[DOING].includes('Installed'))), YELLOW, ' Copying');
    check('the copy\'s bar nearly to its end', most >= 56, `${most}`);
  })(),
  (async () => {
    const f = await shown('broken', '7 0 0', 'yield* send(2, CRITICAL[2]); yield* send(1, CRITICAL[1]); yield* send(6, PACKAGES[9]);', '--jumpers', '1', '--flash-worn', String(2 * SECTION + 0x4321));
    goes('broken', f, 'Failed: section 2, the flash does not hold what was written', 'Installed: section 1, Bitstream updater', 'Installed: section 6, Same game');
    const from = f.findIndex((x) => x.rows[DOING].startsWith(' Failed'));
    check('section 2 broken, and the warning stays', from > 0 && f.slice(from).every((x) => warned(x) && x.rows[4].startsWith('  2  BROKEN')), f.at(-1).text);
  })(),
  // Changes at 60 moments of a frame: one taken for shown too soon would draw
  // into the buffer that still is, where the stores are lost.
  (async () => {
    const f = await shown('moments', Array(60).fill(2).join(' '),
      'for (let k = 0; k < 60; k++) { errors.push(yield* download(host, 8 + k % 24, Buffer.alloc(4096, 1))); yield* host.sleep((5 + k / 60) * 1000 / 60); }');
    goes('moments', f, ...Array.from({ length: 60 }, (_, k) => `Refused: section ${8 + k % 24}, the file is not a package`));
  })(),
]);

// Stopped about the copy's start.
const body = 'yield* send(2, CRITICAL[2]);', all = await run('all', body, '--jumpers', '1'), n = +/(\d+) instructions/.exec(all.stderr)[1];
const chooser = (flash) => flash.subarray(2 * SECTION, 3 * SECTION), touched = (flash) => !chooser(flash).equals(chooser(before));
let low = 0, high = n, lane = 0;
const at = async (max) => { const r = await run(`stop${lane++}`, body, '--jumpers', '1', '--max', String(max)); return { ...r, touched: touched(r.flash) }; };
check('the copy is made', touched(all.flash) && !all.stderr.includes('Error'), all.stderr);
while (high - low > 2000) {                                       // the first moment that section 2 is touched
  const probes = await Promise.all([1, 2, 3].map((k) => Math.round(low + (high - low) * k / 4)).map(async (m) => ({ m, r: await at(m) })));
  for (const { m, r } of probes) if (r.touched) { high = Math.min(high, m); break; } else low = m;
}
const { files } = await at(high);
check('the warning is on the screen before the copy starts', files.map(decode).some(warned), `at ${high} of ${n}`);

if (bad) process.exit(1);
rmSync(DIR, { recursive: true, force: true });
console.log(`ok    tests/updater-screen-check.mjs: ${checks} checks - the sections, what is done and how far, what is refused, and DO NOT UNPLUG before the copy starts and for as long as it matters`);
