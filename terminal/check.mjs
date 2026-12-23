#!/usr/bin/env node
// =============================================================================
// check.mjs - terminal/terminal.cc, bytes to cells, against cases by hand
// =============================================================================
//
//   node terminal/check.mjs
//
// The generated tables must be what their generators make, and font.h's
// glyphs() must give the codes gen-font.mjs's rule does, for every base with
// every mark.
//
// And main.cc itself, on the simulator with its display: bytes sent at
// 230400 baud, main.cc's rate, into its receive interrupt, the demo and a screenful scrolled
// many times over, none lost, and its last frame what terminal/preview.cc
// draws on the host from the same bytes, pixel for pixel.
//
// Each case is bytes in and what terminal/dump.cc should say: the first lines
// of the screen, the cursor, the answers sent, and for some lines of colour
// runs and lines as terminal/bidi.cc orders them for the display.  Every case runs on the host, built with g++, and on Fructus under
// tools/fcc-run.mjs, which is skipped when the compiler is not built.
//
// The dense terminal, -DTERMINAL_DENSE, has cases of its own, and main.cc
// built dense is held to its preview in the same way.
//
// The keyboard: keys.cc's bytes for each kind of key, on the host through
// terminal/keys-dump.cc, with cursor-key mode set and reset by what the host
// sends; and main.cc, normal and dense, typed on by tools/usb-keyboard.js on
// one connector each, sending what was typed on the line.
//
// The mouse: mouse.cc's reports on the host through terminal/mouse-dump.cc,
// and main.cc's, normal and dense, moved by tools/usb-mouse.js.
// =============================================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pngPixels } from '../tools/png.js';

const utf8 = (c) => Buffer.from(c, 'utf8').toString('latin1');
const SOURCES = ['terminal/dump.cc', 'terminal/terminal.cc', 'terminal/keys.cc', 'terminal/mouse.cc', 'terminal/decompose.cc', 'terminal/font.cc',
                 'terminal/bidi.cc'];
const DENSE = ['-DTERMINAL_DENSE'], DENSE_SOURCES = ['terminal/dump.cc', 'terminal/terminal.cc', 'terminal/keys.cc',
                                                      'terminal/mouse.cc', 'terminal/font5.cc'];
const E = '\x1b', CSI = E + '[';
const ROWS = 28, a80 = 'a'.repeat(80);
const right = (s) => s.padStart(80);   // a right-to-left row as shown
const SCP_RTL = `${CSI}2 k`;
const [SHALOM, OLAM, ABC] = ['\u05e9\u05dc\u05d5\u05dd', '\u05e2\u05d5\u05dc\u05dd', '\u05d0\u05d1\u05d2'];
const rev = (s) => [...s].reverse().join('');

// [name, input, lines from the top, [x, y], sends, { line: runs }, { line: as shown }]
const cases = [
  ['pending wrap', a80 + 'b', [a80, 'b'], [1, 1]],
  ['no wrap after CR', a80 + '\rX', ['X' + 'a'.repeat(79), ''], [1, 0]],
  ['autowrap off', `${CSI}?7l${'a'.repeat(79)}bc`, ['a'.repeat(79) + 'c'], [79, 0]],
  ['region scroll', `0\r\n1\r\n2\r\n3\r\n4${CSI}2;4r${CSI}4;1H\n`, ['0', '2', '3', '', '4'], [0, 3]],
  ['insert line', `0\r\n1\r\n2\r\n3${CSI}2;1H${CSI}L`, ['0', '', '1', '2', '3'], [0, 1]],
  ['delete lines', `0\r\n1\r\n2\r\n3${CSI}2;1H${CSI}2M`, ['0', '3', ''], [0, 1]],
  ['reverse index', `a${CSI}1;1H${E}M`, ['', 'a'], [0, 0]],
  // BEL rings, and doesn't move the cursor; one that ends a string is silent.
  ['the bell', `a\x07b${E}]0;title\x07c`, ['abc'], [3, 0], ['\\a']],
  ['insert cells', `abcdef${CSI}1;3H${CSI}2@`, ['ab  cdef'], [2, 0]],
  ['delete cells', `abcdef${CSI}1;2H${CSI}2P`, ['adef'], [1, 0]],
  ['erase cells', `abcdef${CSI}1;2H${CSI}3X`, ['a   ef'], [1, 0]],
  ['erase below', `abc\r\ndef${CSI}1;2H${CSI}J`, ['a', ''], [1, 0]],
  ['erase line left', `abcdef${CSI}1;3H${CSI}1K`, ['   def'], [2, 0]],
  ['erase in the background', `${CSI}44m${CSI}2J`, [''], [0, 0], [], { 0: '0-79 fg 6f bg 09' }],
  ['insert mode', `abc\r${CSI}4hX`, ['Xabc'], [1, 0]],
  ['accents', 'iíįéíįÅǰľé̂',
    ['iı́įéı́įÅȷ̌ľé'], [10, 0]],
  ['mark after a pending wrap', a80 + '́', ['a'.repeat(79) + 'á'], [79, 0]],
  ['bad UTF-8', Buffer.from([0x61, 0xff, 0x62, 0xc3, 0x28, 0x63, 0xc0, 0xaf]),
    ['a�b�(c��'], [8, 0]],
  // Wide, and not in the font.
  ['wide at the edge', 'x'.repeat(79) + '中', ['x'.repeat(79), '�'], [2, 1]],
  ['past U+FFFF', '\u{1f600}!', ['� !'], [3, 0]],
  ['line drawing', `${E}(0lq\x0eq\x0fq${E}(Bq`, ['┌─q─q'], [5, 0]],
  ['tabs', `a\tb${CSI}3g\tc`, ['a       b' + ' '.repeat(70) + 'c'], [79, 0]],
  ['tab stop set', `${CSI}3g${CSI}1;5H${E}H\r\tX`, ['    X'], [5, 0]],
  ['repeat', `ab${CSI}3b`, ['abbbb'], [5, 0]],
  ['cursor report in origin mode', `${CSI}5;10r${CSI}?6h${CSI}2;3H${CSI}6n`, [], [2, 5], [`${E}[2;3R`]],
  ['device attributes', `${CSI}c${CSI}>c`, [], [0, 0], [`${E}[?1;2c`, `${E}[>0;0;0c`]],
  // xterm leaves the cursor where it was.
  ['alternate screen', `main${CSI}?1049halt`, ['    alt'], [7, 0]],
  ['back from it', `main${CSI}?1049halt${CSI}?1049l`, ['main'], [4, 0]],
  ['save and restore', `${CSI}31mab${E}7${CSI}0m${CSI}5;5Hx${E}8y`, ['aby', '', '', '', '    x'], [3, 0], [],
    { 0: '0-2 fg 4c bg 00 3-79 fg 6f bg 00' }],
  ['SGR', `${CSI}1mA${CSI}22;31mB${CSI}1mC${CSI}38;5;196mD${CSI}38;2;0;255;0mE${CSI}0;7mF${CSI}0;4mG`,
    ['ABCDEFG'], [7, 0], [],
    { 0: '0-0 fg d7 bg 00 1-1 fg 4c bg 00 2-2 fg b4 bg 00 3-3 fg 94 bg 00 4-4 fg 32 bg 00 5-5 fg 00 bg 6f 6-6 fg 6f bg 00 u 7-79 fg 6f bg 00' }],
  // Colon sub-parameters: 4:3 curly is underline, 4:0 is off, and 58's
  // colour, in either form, is dropped whole - its 0s are not resets.
  ['underline styles and colour', `${CSI}31;4:3mA${CSI}58:2::0:0:0mB${CSI}58;2;0;0;0mC${CSI}4:0mD${CSI}38:2::255:0:0mE`,
    ['ABCDE'], [5, 0], [], { 0: '0-2 fg 4c bg 00 u 3-3 fg 4c bg 00 4-4 fg 94 bg 00 5-79 fg 6f bg 00' }],
  // Spacing accents are a space and the mark; aliases are another's base.
  ['spacing accents and aliases', '\u02c7\u02db \u2212x \u2010y \u02bc\u2015\u2009z',
    [' \u030c \u0328 -x -y \u2019\u2014 z'], [13, 0]],
  // Claude Code's spinner: its stars are *, and · stays between them.
  ['spinner stars', '\u2722\u00b7\u2733\u2736\u273b\u273d \u22ef', ['*\u00b7**** \u2026'], [8, 0]],
  // What it writes before an insight and a recap.
  ['star and reference mark', '\u2605\u203b', ['**'], [2, 0]],
  // Greek and Cyrillic that look Latin, accented too; і has i's dot, and
  // takes an accent in its place.  Γ б в look like no Latin letter: their own.
  ['lookalikes', '\u0391\u0392\u0393 \u0410\u0431\u0432 \u0456\u0457\u0456\u0301 \u0401\u03cc',
    ['AB\u0393 A\u0431\u0432 i\u0131\u0308\u0131\u0301 E\u0308o\u0301'], [14, 0]],
  // A Greek capital's tonos is its own mark, at the letter's left; the dump
  // shows it as the acute it is in Unicode.
  ['tonos', '\u0386\u0389\u00c1', ['A\u0301H\u0301A\u0301'], [3, 0]],
  // Claude Code's others, aliases into the second set among them.
  ['Claude Code', '\u23fa \u23bf \u276f \u23f8 \u26a0 \u29c9 \u23f5 \u2714\u2718',
    ['\u25cf \u23bf \u276f \u23f8 \u26a0 \u29c9 \u25ba \u2713\u2717'], [16, 0]],
  // The second set: a symbol takes no accent, but is underlined.
  ['second set', `\u2713\u0301\u2200x\u2208${CSI}4m\u221e${CSI}0m\u0138`,
    ['\u2713\u2200x\u2208\u221e\u0138'], [6, 0], [], { 0: '0-3 fg 6f bg 00 4-4 fg 6f bg 00 u 5-79 fg 6f bg 00' }],
  ['second set past the x-height split', '\u211d\u2083\u2612\u21a6\u25b3', ['\u211d\u2083\u2612\u21a6\u25b3'], [5, 0]],
  // The third set, Hebrew: its points are dropped, and like the second set
  // it takes no accent.
  ['third set', '\u05e9\u05c1\u05b8\u05dc\u05d5\u05b9\u05dd \u05ea\u05dc\u05be\u05d0\u05d1\u05d9\u05d1\u0301 \u20aa5\u05f3',
    ['\u05e9\u05dc\u05d5\u05dd \u05ea\u05dc\u05be\u05d0\u05d1\u05d9\u05d1 \u20aa5\u05f3'], [16, 0]],
  // Right to left, terminal.h and bidi.h.  A left-to-right paragraph turns
  // its Hebrew round, numbers and all, but not the brackets about it.
  ['bidi in a left-to-right row', `abc ${SHALOM} def\r\n${SHALOM} 123 ${OLAM}\r\nabc (${SHALOM}) def`,
    [`abc ${SHALOM} def`, `${SHALOM} 123 ${OLAM}`, `abc (${SHALOM}) def`], [14, 2], [], {},
    { 0: `abc ${rev(SHALOM)} def`, 1: `${rev(OLAM)} 123 ${rev(SHALOM)}`, 2: `abc (${rev(SHALOM)}) def` }],
  // ₪ beside a number is part of it; the brackets in a right-to-left run are
  // mirrored.
  ['bidi in a right-to-left row', `${SCP_RTL}${SHALOM}, world\r\n\u05de\u05d7\u05d9\u05e8 \u20aa5\r\n\u05d0(\u05d1)`,
    [`${SHALOM}, world`, '\u05de\u05d7\u05d9\u05e8 \u20aa5', '\u05d0(\u05d1)'], [4, 2], [], {},
    { 0: right(`world ,${rev(SHALOM)}`), 1: right('\u20aa5 \u05e8\u05d9\u05d7\u05de'), 2: right('(\u05d1)\u05d0') }],
  // SCP mid-line waits for the next line; explicit mode is the cells as they
  // are, from the right.
  ['bidi properties', `ab${SCP_RTL}cd\r\nef\r\n${CSI}8l${CSI}1 kxy${CSI}2 k\r\nxyz`,
    ['abcd', 'ef', 'xy', 'xyz'], [3, 3], [], {}, { 1: right('ef'), 3: right('zyx') }],
  // Autodetection from the first strong letter, and box drawing mirrored in
  // 2500's mode.
  ['bidi autodetection and boxes', `${CSI}?2501h${SHALOM} abc\r\nabc ${ABC}\r\n${CSI}?2500h${SCP_RTL}\u250c\u2500\u05d0\u2500\u2510`,
    [`${SHALOM} abc`, `abc ${ABC}`, '\u250c\u2500\u05d0\u2500\u2510'], [5, 2], [], {},
    { 0: right(`abc ${rev(SHALOM)}`), 1: `abc ${rev(ABC)}`, 2: right('\u250c\u2500\u05d0\u2500\u2510') }],
  // Hawaiian's ʻokina as ‘, the dot and macron below, the third set's
  // letters that take no accent, and Cyrillic's lookalikes as Latin.
  ['marks below, lookalikes', 'Hawai\u02bbi \u1e0d\u1e25\u1e37 \u1e3b\u1e49\u1e6f \u0140\u013f\u017f\u028c\u0245 \u04bb\u04ae\u04c0\u04d5\u04ab\u04d9',
    ['Hawai\u2018i d\u0323h\u0323l\u0323 l\u0331n\u0331t\u0331 \u0140\u013f\u017f\u028c\u0245 hYI\u00e6c\u0327\u0259'], [28, 0]],
  // Yiddish's points make a pointed letter of the third set, as its
  // presentation form does; a point the font has no letter for is dropped.
  // Tatar's own letters.
  ['Yiddish and Tatar', '\u05d0\u05b7\ufb2e\u05e4\u05bf\u05f2\u05b7\u05d2\u05b7 \u0497\u04e8',
    ['\ufb2e\ufb2e\ufb4e\ufb1f\u05d2 \u0497\u04e8'], [8, 0]],
  // Braille, a mark on it dropped, and underlined; the third set's blocks and
  // box drawing, and mixed light and heavy as the light.
  ['Braille, blocks and boxes', `\u2813\u2811\u2807\u2807\u2815 \u28ff\u0301\u2800${CSI}4m\u2841${CSI}0m \u258f\u2595\u254c\u2506\u2574 \u251d\u2542\u257c`,
    ['\u2813\u2811\u2807\u2807\u2815 \u28ff\u2800\u2841 \u258f\u2595\u254c\u2506\u2574 \u251c\u253c\u2500'], [19, 0]],
  ['strings and CAN', `${E}]0;title\x07A${E}]2;t${E}\\B${CSI}3\x18C`, ['ABC'], [3, 0]],
  ['alignment', `x${E}#8`, ['E'.repeat(80), 'E'.repeat(80)], [0, 0]],
];

// The dense terminal's, as cases above.
const a128 = 'a'.repeat(128);
const LATIN1 = [...Array(96).keys()].map((i) => String.fromCharCode(0xa0 + i)).join('');
const denseCases = [
  ['pending wrap', a128 + 'b', [a128, 'b'], [1, 1]],
  ['region scroll', `0\r\n1\r\n2\r\n3\r\n4${CSI}2;4r${CSI}4;1H\n`, ['0', '2', '3', '', '4'], [0, 3]],
  ['scrolled off the bottom', [...Array(70).keys()].join('\r\n'), ['10', '11'], [2, 59]],
  ['tabs', `a\tb${CSI}3g\tc`, ['a       b' + ' '.repeat(118) + 'c'], [127, 0]],
  // Latin-1 in UTF-8, every character of it; C1's controls, and bytes that
  // are Latin-1 but not UTF-8, are not.
  ['Latin-1', LATIN1, [LATIN1], [96, 0]],
  ['not Latin-1', Buffer.from('c29fe961', 'hex'), ['\ufffd\ufffda'], [3, 0]],
  // DEC's graphics that Latin-1 has: ° ± £ ·
  ['line drawing in Latin-1', `${E}(0fg}~`, ['°±£·'], [4, 0]],
  // GNU's messages quote names so in a UTF-8 locale.  … is a glyph.
  ['stand-ins', 'find: \u2018x\u2019: don\u2019t \u201cy\u201d 1\u20132\u20143 \u2022 wait\u2026',
    [`find: \`x': don't "y" 1-2-3 \u00b7 wait\u2026`], [34, 0]],
  // font5.h's SYMBOLS, and what is drawn as one of them or as >.
  ['symbols', '\u2190\u2191\u2192\u2193\u2594\u2026\u2194\u2195\u23bf\u2713\u2717\u25cf',
    ['\u2190\u2191\u2192\u2193\u2594\u2026\u2194\u2195\u23bf\u2713\u2717\u25cf'], [12, 0]],
  ['Claude Code', '\u23fa \u276f \u2714\u2718 \u21d2', ['\u25cf > \u2713\u2717 \ufffd'], [8, 0]],
  ['stars', '\u203b\u2605\u2722\u2733\u2736\u273b\u273d\u2606', ['*******\ufffd'], [8, 0]],
  // Wide is still two cells; marks and joiners are dropped.
  ['beyond Latin-1', 'éĀ中x\u0301\u200dy', ['é\ufffd\ufffd xy'], [6, 0]],
  // One weight: heavy, double, mixed, dashed and rounded as the light.
  ['box drawing', `${E}(0lqkx${E}(B \u2550\u2551\u256d\u254c\u254e\u254b\u2542\u2578\u2577\u2573\u2580`,
    ['\u250c\u2500\u2510\u2502 \u2500\u2502\u250c\u2500\u2502\u253c\u253c\u2574\u2577X\ufffd'], [16, 0]],
  // Neither does anything, nor leaves a mark.
  // The 16 colours only: xterm's 256 and RGB the nearest, 215 grey bright
  // white and 0;0;95 blue, 250;10;10 red; a background's bright 8 the first.
  ['the nearest of the 16', `${CSI}38;5;188mA${CSI}38;5;17mB${CSI}38;2;250;10;10mC${CSI}0;101mD`, ['ABCD'], [4, 0], [],
    { 0: '0-0 fg d7 bg 00 1-1 fg 09 bg 00 2-2 fg 4c bg 00 3-3 fg 6f bg 4c 4-127 fg 6f bg 00' }],
  ['underline and bidi', `${CSI}4mA${CSI}0m${CSI}2 k\u05d0B${CSI}?2501h`, ['A\ufffdB'], [3, 0], [], { 0: undefined }],
  ['bold is brighter', `${CSI}1mA${CSI}22;31mB${CSI}1mC${CSI}0;7mD`, ['ABCD'], [4, 0], [],
    { 0: '0-0 fg d7 bg 00 1-1 fg 4c bg 00 2-2 fg b4 bg 00 3-3 fg 00 bg 6f 4-127 fg 6f bg 00' }],
  ['alternate screen', `main${CSI}?1049halt`, ['    alt'], [7, 0]],
  // The primary comes back with its lines in their order, after the
  // alternate scrolled.
  ['back from it', `main\r\nline${CSI}?1049halt${'\r\n'.repeat(70)}x${CSI}?1049l`, ['main', 'line'], [4, 1]],
  ['alignment', `x${E}#8`, ['E'.repeat(128), 'E'.repeat(128)], [0, 0]],
];

function parse(out, rows) {
  const lines = out.split('\n');
  const sends = [];
  while (lines[0].startsWith('send ')) sends.push(lines.shift().slice(5).replaceAll('\\e', E));
  const [, x, y] = lines.shift().split(' ');
  const screen = lines.slice(0, rows).map((l) => l.slice(1));
  const runs = {}, shown = {};
  for (const l of lines.slice(rows))
    if (l.startsWith('>')) shown[parseInt(l.slice(1))] = l.slice(5);
    else if (l) runs[parseInt(l)] = l.slice(4);
  return { sends, cursor: [+x, +y], screen, runs, shown };
}

mkdirSync('build', { recursive: true });
const FRUCTUS = existsSync('build/gcc/gcc/xgcc') && existsSync('build/cross-bin/fructus-elf-as');
if (!FRUCTUS) console.log('skip  terminal/check.mjs on Fructus: the compiler is not built');

// dump.cc from sources, as build/NAME, on the host and on Fructus.
function dumpers(name, flags, sources) {
  const runners = [];
  execFileSync('g++', ['-std=c++17', '-O2', '-Wall', '-Iterminal', ...flags, ...sources, '-o', `build/${name}-host`]);
  runners.push(['host', (file) => execFileSync(`build/${name}-host`, { input: file.data })]);
  if (FRUCTUS) {
    execFileSync('tools/fcc', ['-Os', '-Iterminal', ...flags, ...sources, '-o', `build/${name}`], { stdio: 'inherit' });
    // fcc-run prints each byte the UART sends as one Latin-1 character.
    runners.push(['fructus', (file) => Buffer.from(execFileSync('node', ['tools/fcc-run.mjs',
      `build/${name}.bin`, '--input', file.path, '--max', '20000000'], { encoding: 'utf8' }), 'latin1')]);
  }
  return runners;
}
const runners = dumpers('_terminal', [], SOURCES);
const denseRunners = dumpers('_terminal-dense', DENSE, DENSE_SOURCES);

let fails = 0;

// The generated tables are what their generators make now, if 9x15 is here.
const NINE = '/usr/share/fonts/X11/misc/9x15.pcf.gz';
const FIVE = '/usr/share/fonts/X11/misc/5x8.pcf.gz';
const SPLEENTT = `${homedir()}/github/spleentt-5x8-font/SpleenttMedium-8.bdf`;
const generated = [['terminal/gen-decompose.mjs', 'terminal/decompose.cc']];
if (existsSync(NINE)) generated.push(['terminal/gen-font.mjs', 'terminal/font.cc']);
else console.log(`skip  terminal/check.mjs's font.cc: no ${NINE}`);
if (existsSync(SPLEENTT) && existsSync(FIVE)) generated.push(['terminal/gen-font5.mjs', 'terminal/font5.cc']);
else console.log(`skip  terminal/check.mjs's font5.cc: no ${SPLEENTT} or ${FIVE}`);
for (const [gen, file] of generated)
  if (execFileSync('node', [gen], { stdio: ['ignore', 'pipe', 'ignore'] }).toString() !== readFileSync(file, 'utf8')) {
    fails++;
    console.log(`  FAIL ${file} is not what ${gen} makes`);
  }

// font.h's glyphs() against the generator's rule, every base and mark.
if (existsSync(NINE)) {
  const want = execFileSync('node', ['terminal/gen-font.mjs', '--rules'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  execFileSync('g++', ['-std=c++17', '-O2', '-Wall', '-Iterminal', 'terminal/rules-check.cc',
    'terminal/font.cc', 'terminal/decompose.cc', '-o', 'build/_terminal-rules']);
  const got = execFileSync('build/_terminal-rules', { input: want }).toString();
  const w = want.split('\n'), g = got.split('\n');
  const bad = w.filter((l, i) => l !== g[i]);
  if (bad.length) {
    fails++;
    console.log(`  FAIL glyphs() and gen-font.mjs disagree on ${bad.length} pairs, first ${bad[0]}`);
  }
}

// main.cc, from the sources, played each input at its 230400 baud: none of it
// lost, and its last frame preview.cc's.  The sources' first is main.cc,
// which preview.cc stands in for on the host, and label.cc, the sprite's,
// is the hardware's alone.
function paced(name, flags, sources, inputs) {
  execFileSync('tools/fcc', ['-Os', '-T', 'ld/fructus-writethru.ld', '-Iterminal', ...flags, ...sources,
                             '-o', `build/${name}`], { stdio: 'inherit' });
  execFileSync('g++', ['-std=c++17', '-O2', '-Wall', '-Iterminal', ...flags, 'terminal/preview.cc',
                       ...sources.slice(1).filter((f) => !f.endsWith('label.cc')), '-o', `build/${name}-preview`]);
  for (const [input, data] of inputs) {
    writeFileSync(`build/${name}.in`, data);
    rmSync(`build/${name}-frames`, { recursive: true, force: true });
    const run = spawnSync('node', ['tools/fcc-run.mjs', `build/${name}.bin`, '--input', `build/${name}.in`,
                                   '--paced', '--stats', '--frames', `build/${name}-frames`,
                                   '--max', String(data.length * 2500 + 3e6)], { encoding: 'utf8' });
    const sent = run.stderr.match(/(\d+) of (\d+) bytes of input sent, (\d+) lost/);
    const last = readdirSync(`build/${name}-frames`).sort().at(-1);
    const want = execFileSync(`build/${name}-preview`, { input: data, maxBuffer: 1 << 21 });
    const got = pngPixels(`build/${name}-frames/${last}`);
    const wrong = [];
    if (!sent || sent[1] !== sent[2] || sent[3] !== '0') wrong.push(`the line: ${sent ? sent[0] : run.stderr.trim()}`);
    const px = want.subarray(want.length - got.length);
    let differ = 0;
    for (let i = 0; i < got.length; i += 3) if (got[i] !== px[i] || got[i + 1] !== px[i + 1] || got[i + 2] !== px[i + 2]) differ++;
    if (px.length !== got.length || differ) wrong.push(`${differ} pixels of the last frame differ from the preview's`);
    if (wrong.length) {
      fails++;
      console.log(`  FAIL ${flags.length ? 'dense ' : ''}main.cc, ${input}: ${wrong.join('; ')}`);
    }
  }
  rmSync(`build/${name}-frames`, { recursive: true, force: true });
}

if (FRUCTUS) {
  let scroll = '';
  for (let i = 0; i < 300; i++) scroll += `${String(i).padStart(3)} ${'the quick brown fox '.repeat(4)}\r\n`;
  // Right to left, every row through all of bidi.cc: Hebrew, numbers,
  // brackets and Latin in right-to-left paragraphs.
  let rtl = `${SCP_RTL}${CSI}?2500h`;
  for (let i = 0; i < 100; i++) rtl += `${String(i).padStart(3)} ${SHALOM} (${OLAM}) world \u20aa${i} `.repeat(2) + '\r\n';
  paced('_terminal-main', [], ['terminal/main.cc', 'terminal/terminal.cc', 'terminal/keys.cc', 'terminal/mouse.cc', 'terminal/label.cc', 'terminal/decompose.cc',
                                'terminal/font.cc', 'terminal/row.cc', 'terminal/bidi.cc'],
        [['the demo', execFileSync('node', ['terminal/demo.mjs'])],
         ['300 lines scrolled', Buffer.from(scroll)],
         ['100 right-to-left lines scrolled', Buffer.from(rtl)]]);

  // Dense: 200 wide lines scrolled, and a full screen on the alternate one
  // and back, which brings the primary back from main.cc's .upper.
  let wide = '';
  for (let i = 0; i < 200; i++) wide += `${String(i).padStart(3)} ${'the quick brown fox '.repeat(6)}${CSI}${31 + i % 7}mcolour${CSI}0m\r\n`;
  let alt = `${CSI}44mprimary${CSI}0m\r\n${CSI}?1049h`;
  for (let i = 0; i < 70; i++) alt += `${CSI}1;${31 + i % 7}m${String(i).padStart(3)}${CSI}0m ${'jumps over the lazy dog '.repeat(5)}\r\n`;
  alt += `${CSI}?1049lback`;
  paced('_terminal-dense-main', DENSE, ['terminal/main.cc', 'terminal/terminal.cc', 'terminal/keys.cc', 'terminal/mouse.cc', 'terminal/label.cc', 'terminal/font5.cc'],
        [['the demo', execFileSync('node', ['terminal/demo.mjs', '--dense'])],
         ['200 lines scrolled', Buffer.from(wide)],
         ['the alternate screen and back', Buffer.from(alt)]]);

  // BEL on the buzzer: a beep of 6 frames, less the part of the first gone by;
  // two together are one, begun again, and it is off at the end.
  writeFileSync('build/_terminal-bell.in', 'a\x07b\x07');
  for (const name of ['_terminal-main', '_terminal-dense-main']) {
    const run = spawnSync('node', ['tools/fcc-run.mjs', `build/${name}.bin`, '--input', 'build/_terminal-bell.in',
                                   '--paced', '--stats', '--max', '2000000'], { encoding: 'utf8' });
    const beep = run.stderr.match(/buzzer: (\d+) on, ([\d.]+) ms, now (on|off)/);
    if (!beep || beep[1] !== '1' || beep[2] < 82 || beep[2] > 103 || beep[3] !== 'off') {
      fails++;
      console.log(`  FAIL ${name.includes('dense') ? 'dense ' : ''}main.cc, two BELs: ${beep ? beep[0] : `no beep\n${run.stderr}`}`);
    }
  }

  // Typed on the USB keyboard, and sent: Enter CR, Backspace DEL, control-C
  // ETX, Escape ESC; then control-space twice, to DK, and the driver's
  // characters beyond ASCII sent in UTF-8.  Normal on connector 0, dense on 1.
  const typed = 'ls -l\n\x03vi\b\bx\t\x1b\n\0\0æé\n';
  const wanted = `ls -l\r\x03vi\x7f\x7fx\t\x1b\r${utf8('æé')}\r`;
  writeFileSync('build/_terminal-typed.txt', typed, 'utf8');
  for (const [name, flag] of [['_terminal-main', '--usb-keyboard'], ['_terminal-dense-main', '--usb-keyboard1']]) {
    const run = spawnSync('node', ['tools/fcc-run.mjs', `build/${name}.bin`, flag, 'build/_terminal-typed.txt',
                                   '--max', '16000000'], { encoding: 'utf8' });  // a char a byte
    if (run.stdout !== wanted) {
      fails++;
      console.log(`  FAIL ${name.includes('dense') ? 'dense ' : ''}main.cc typed on: sent ${JSON.stringify(run.stdout)}, ` +
                  `not ${JSON.stringify(wanted)}`);
    }
  }

  // Control-space once: label.cc's UK in the top right corner, its box blue
  // at (613, 5) and a letter white at (614, 8), and gone a second on.
  writeFileSync('build/_terminal-space.txt', '\0');
  for (const name of ['_terminal-main', '_terminal-dense-main']) {
    rmSync(`build/${name}-frames`, { recursive: true, force: true });
    spawnSync('node', ['tools/fcc-run.mjs', `build/${name}.bin`, '--usb-keyboard', 'build/_terminal-space.txt',
                       '--max', '40000000', '--frames', `build/${name}-frames`]);
    const frames = readdirSync(`build/${name}-frames`).sort().map((f) => pngPixels(`build/${name}-frames/${f}`));
    const at = (px, x, y) => [...px.subarray((y * 640 + x) * 3, (y * 640 + x) * 3 + 3)].join();
    const up = frames.some((px) => at(px, 613, 5) === '0,51,204' && at(px, 614, 8) === '255,255,255');
    const gone = at(frames.at(-1), 613, 5) === '0,0,0';
    if (!up || !gone) {
      fails++;
      console.log(`  FAIL ${name.includes('dense') ? 'dense ' : ''}main.cc, control-space: the label ` +
                  `${up ? 'stayed' : 'never came up'}`);
    }
    rmSync(`build/${name}-frames`, { recursive: true, force: true });
  }

  // The mouse, left past the top corner and out of it to (200, 100): the
  // arrow's tip there, white, and black inside it; and gone when a key is
  // typed after it.
  writeFileSync('build/_terminal-moves', '1 0 0\n0 0 0\n' + '0 -100 -100\n'.repeat(4) + '0 100 100\n0 100 0\n');
  writeFileSync('build/_terminal-keys.txt', 'a'.repeat(16));
  for (const name of ['_terminal-main', '_terminal-dense-main'])
    for (const keys of [false, true]) {
      rmSync(`build/${name}-frames`, { recursive: true, force: true });
      const run = spawnSync('node', ['tools/fcc-run.mjs', `build/${name}.bin`, '--usb-mouse1', 'build/_terminal-moves',
                                     ...(keys ? ['--usb-keyboard', 'build/_terminal-keys.txt'] : []),
                                     '--max', '20000000', '--frames', `build/${name}-frames`], { encoding: 'utf8' });
      const frames = readdirSync(`build/${name}-frames`).sort().map((f) => pngPixels(`build/${name}-frames/${f}`));
      const at = (px, x, y) => px[(y * 640 + x) * 3];
      const arrow = (px, x, y) => at(px, x, y) === 255 && at(px, x + 1, y + 3) === 0 && at(px, x + 9, y + 9) === 255;
      const any = (px) => { for (let i = 20 * 640 * 3; i < px.length; i++) if (px[i]) return true; return false; };
      const wrong = [];
      if (keys) {
        if (!frames.some(any)) wrong.push('the arrow never came up');
        if (any(frames.at(-1))) wrong.push('typing left the arrow there');
        if (run.stdout !== 'a'.repeat(16)) wrong.push(`sent ${JSON.stringify(run.stdout)}`);
      } else if (!arrow(frames.at(-1), 200, 100)) wrong.push('no arrow at (200, 100)');
      if (wrong.length) {
        fails++;
        console.log(`  FAIL ${name.includes('dense') ? 'dense ' : ''}main.cc, the mouse${keys ? ' and keys' : ''}: ${wrong.join('; ')}`);
      }
    }
  for (const name of ['_terminal-main', '_terminal-dense-main']) rmSync(`build/${name}-frames`, { recursive: true, force: true });

  // And what it sends the host, which has asked for all of it: from the
  // middle of the screen two cells right and one down, a click there, the
  // wheel, and a drag back with shift held, which types an A.
  writeFileSync('build/_terminal-ask', `${CSI}?1003h${CSI}?1006h`);
  writeFileSync('build/_terminal-keys.txt', 'A');
  for (const [name, w, h, cx, cy] of [['_terminal-main', 8, 17, 41, 15], ['_terminal-dense-main', 5, 8, 65, 31]]) {
    writeFileSync('build/_terminal-moves', `0 ${2 * w} ${h}\n1 0 0\n0 0 0\n0 1 0\n0 0 0 2\n0 0 0 -1\n2 0 0\n2 ${-w} 0\n0 0 0\n`);
    const [x, y] = [cx + 2, cy + 1];
    for (const shift of [false, true]) {
      const run = spawnSync('node', ['tools/fcc-run.mjs', `build/${name}.bin`, '--input', 'build/_terminal-ask',
                                     '--usb-mouse1', 'build/_terminal-moves',
                                     ...(shift ? ['--usb-keyboard', 'build/_terminal-keys.txt', '--usb-hold', '400'] : []),
                                     '--max', '16000000'], { encoding: 'latin1' });
      // With shift the first movement may come before the key or after.
      const s = shift ? 4 : 0, all = (first) => `${CSI}<${first};${x};${y}M`
        + [[s, 'M'], [s, 'm'], [64 + s, 'M'], [64 + s, 'M'], [65 + s, 'M'], [2 + s, 'M']].map(([b, f]) => `${CSI}<${b};${x};${y}${f}`).join('')
        + `${CSI}<${34 + s};${x - 1};${y}M${CSI}<${2 + s};${x - 1};${y}m`;
      const got = run.stdout.replace('A', '').replace(/^(\x1b\[<)39;/, shift ? '$135;' : '$139;');
      if (got !== all(35) || (shift && !run.stdout.includes('A'))) {
        fails++;
        console.log(`  FAIL ${name.includes('dense') ? 'dense ' : ''}main.cc, the mouse${shift ? ' with shift' : ''}: ` +
                    `sent ${JSON.stringify(run.stdout)}, not ${JSON.stringify(all(35))}`);
      }
    }
  }

  // The keypad: 7 with Num Lock on, then off, Home, and 5, nothing; on again, 5.
  writeFileSync('build/_terminal-keypad.txt', '\x1d\x1e\x1d\x1c\x1e\x1c\n');
  for (const name of ['_terminal-main', '_terminal-dense-main']) {
    const run = spawnSync('node', ['tools/fcc-run.mjs', `build/${name}.bin`, '--usb-keyboard', 'build/_terminal-keypad.txt',
                                   '--max', '12000000'], { encoding: 'latin1' });
    if (run.stdout !== `7${CSI}H5\r`) {
      fails++;
      console.log(`  FAIL ${name.includes('dense') ? 'dense ' : ''}main.cc, the keypad: sent ${JSON.stringify(run.stdout)}`);
    }
  }
}

// [name, what the host sent first, usage, modifiers, ch, the bytes sent]
const keyCases = [
  ['a', '', 0x04, 0, 'a', 'a'],
  ['shift-A', '', 0x04, 0x02, 'A', 'A'],
  ['Enter', '', 0x28, 0, '\n', '\r'],
  ['keypad Enter', '', 0x58, 0, '\n', '\r'],
  ['keypad 7', '', 0x5f, 0, '7', '7'],
  ['keypad 5, Num Lock off', '', 0x5d, 0, 0, ''],
  ['Backspace', '', 0x2a, 0, '\b', '\x7f'],
  ['control-Backspace', '', 0x2a, 0x01, '\b', '\b'],
  ['Escape', '', 0x29, 0, '\x1b', E],
  ['Tab', '', 0x2b, 0, '\t', '\t'],
  ['shift-Tab', '', 0x2b, 0x02, '\t', `${CSI}Z`],
  ['control-c', '', 0x06, 0x01, 'c', '\x03'],
  ['right control-shift-C', '', 0x06, 0x30, 'C', '\x03'],
  ['control-[', '', 0x2f, 0x01, '[', E],
  ['control-space', '', 0x2c, 0x01, ' ', '\0'],
  ['control-2', '', 0x1f, 0x01, '2', '\0'],
  ['control-7', '', 0x24, 0x01, '7', '\x1f'],
  ['control-8', '', 0x25, 0x01, '8', '\x7f'],
  ['control-1', '', 0x1e, 0x01, '1', '1'],
  ['alt-x', '', 0x1b, 0x04, 'x', `${E}x`],
  ['right alt-control-x', '', 0x1b, 0x41, 'x', `${E}\x18`],
  ['GUI-x', '', 0x1b, 0x08, 'x', 'x'],
  ['Up', '', 0x52, 0, 0, `${CSI}A`],
  ['Down', '', 0x51, 0, 0, `${CSI}B`],
  ['Right', '', 0x4f, 0, 0, `${CSI}C`],
  ['Left', '', 0x50, 0, 0, `${CSI}D`],
  ['Home', '', 0x4a, 0, 0, `${CSI}H`],
  ['End', '', 0x4d, 0, 0, `${CSI}F`],
  ['shift-Up', '', 0x52, 0x02, 0, `${CSI}1;2A`],
  ['control-Right', '', 0x4f, 0x10, 0, `${CSI}1;5C`],
  ['control-alt-shift-Left', '', 0x50, 0x07, 0, `${CSI}1;8D`],
  ['Insert', '', 0x49, 0, 0, `${CSI}2~`],
  ['Delete', '', 0x4c, 0, 0, `${CSI}3~`],
  ['control-Delete', '', 0x4c, 0x01, 0, `${CSI}3;5~`],
  ['Page Up', '', 0x4b, 0, 0, `${CSI}5~`],
  ['Page Down', '', 0x4e, 0, 0, `${CSI}6~`],
  ['F1', '', 0x3a, 0, 0, `${E}OP`],
  ['F4', '', 0x3d, 0, 0, `${E}OS`],
  ['shift-F1', '', 0x3a, 0x20, 0, `${CSI}1;2P`],
  ['F5', '', 0x3e, 0, 0, `${CSI}15~`],
  ['F6', '', 0x3f, 0, 0, `${CSI}17~`],
  ['F10', '', 0x43, 0, 0, `${CSI}21~`],
  ['F11', '', 0x44, 0, 0, `${CSI}23~`],
  ['alt-F12', '', 0x45, 0x40, 0, `${CSI}24;3~`],
  ['Pause', '', 0x48, 0, 0, ''],
  ['Caps Lock', '', 0x39, 0, 0, ''],
  ['left shift alone', '', 0xe1, 0x02, 0, ''],
  ['Up in cursor-key mode', `${CSI}?1h`, 0x52, 0, 0, `${E}OA`],
  ['End in cursor-key mode', `${CSI}?1h`, 0x4d, 0, 0, `${E}OF`],
  ['shift-Up in cursor-key mode', `${CSI}?1h`, 0x52, 0x02, 0, `${CSI}1;2A`],
  ['Page Up in cursor-key mode', `${CSI}?1h`, 0x4b, 0, 0, `${CSI}5~`],
  ['Up after cursor-key mode off', `${CSI}?1h${CSI}?1l`, 0x52, 0, 0, `${CSI}A`],
  ['Up after a soft reset', `${CSI}?1h${CSI}!p`, 0x52, 0, 0, `${CSI}A`],
  ['Up after a reset', `${CSI}?1h${E}c`, 0x52, 0, 0, `${CSI}A`],
  // Beyond ASCII, from UK and DK: UTF-8, ESC before it with alt.
  ['DK æ', '', 0x33, 0, 'æ', utf8('æ')],
  ['DK ´ then e', '', 0x08, 0, 'é', utf8('é')],
  ['UK AltGr-4, €', '', 0x21, 0, '€', utf8('€')],
  ['DK ´ then w, ẃ', '', 0x1a, 0, 'ẃ', utf8('ẃ')],
  ['alt-ø', '', 0x34, 0x04, 'ø', `${E}${utf8('ø')}`],
];
execFileSync('g++', ['-std=c++17', '-O2', '-Wall', '-Iterminal', 'terminal/keys-dump.cc',
                     ...SOURCES.slice(1), '-o', 'build/_keys-host']);
for (const [name, sent, usage, mods, ch, want] of keyCases) {
  const hex = (n) => n.toString(16);
  const got = execFileSync('build/_keys-host', [sent ? Buffer.from(sent, 'latin1').toString('hex') : '-', hex(usage),
                                                hex(mods), hex(ch ? ch.charCodeAt(0) : 0)]).toString('latin1');
  if (got !== want) {
    fails++;
    console.log(`  FAIL key ${name}: sent ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  }
}

// [name, what the host sent first, the mouse's events [x, y, buttons, wheel, modifiers], the bytes sent]
const B = `${CSI}?1000h`, D = `${CSI}?1002h`, A = `${CSI}?1003h`, SGR = `${CSI}?1006h`, ALT = `${CSI}?1049h`;
const m = (b, x, y, up) => `${CSI}<${b};${x};${y}${up ? 'm' : 'M'}`;
const old = (b, x, y) => `${CSI}M${String.fromCharCode(32 + b, 32 + x, 32 + y)}`;
const click = [[4, 2, 1, 0, 0], [4, 2, 0, 0, 0]];
const mouseCases = [
  ['not asked for', '', [...click, [5, 5, 0, 3, 0]], ''],
  ['a click', B + SGR, click, m(0, 5, 3) + m(0, 5, 3, true)],
  ['a click, the old way', B, click, old(0, 5, 3) + old(3, 5, 3)],
  ['a side button, the old way', B, [[0, 0, 8, 0, 4], [0, 0, 0, 0, 4]], old(136, 1, 1) + old(11, 1, 1)],
  ['every button', B + SGR, [2, 4, 8, 16].flatMap((b) => [[0, 0, b, 0, 0], [0, 0, 0, 0, 0]]),
    [2, 1, 128, 129].map((b) => m(b, 1, 1) + m(b, 1, 1, true)).join('')],
  ['two at once', B + SGR, [[0, 0, 3, 0, 0], [0, 0, 2, 0, 0], [0, 0, 0, 0, 0]],
    m(0, 1, 1) + m(2, 1, 1) + m(0, 1, 1, true) + m(2, 1, 1, true)],
  ['?1000 says nothing of movement', B + SGR, [[1, 1, 0, 0, 0], [1, 1, 1, 0, 0], [2, 1, 1, 0, 0], [3, 1, 0, 0, 0]],
    m(0, 2, 2) + m(0, 4, 2, true)],
  ['?1002 a drag', D + SGR, [[1, 1, 0, 0, 0], [1, 1, 1, 0, 0], [1, 1, 1, 0, 0], [2, 1, 1, 0, 0], [3, 1, 0, 0, 0], [4, 1, 0, 0, 0]],
    m(0, 2, 2) + m(32, 3, 2) + m(32, 4, 2) + m(0, 4, 2, true)],
  ['a drag, the old way', D, [[0, 0, 4, 0, 0], [0, 9, 4, 0, 0]], old(1, 1, 1) + old(33, 1, 10)],
  ['?1003 any movement, once a cell', A + SGR, [[1, 0, 0, 0, 0], [1, 0, 0, 0, 0], [1, 1, 0, 0, 0]], m(35, 2, 1) + m(35, 2, 2)],
  ['the wheel', B + SGR, [[0, 0, 0, 2, 0], [0, 0, 0, -1, 0]], m(64, 1, 1) + m(64, 1, 1) + m(65, 1, 1)],
  ['modifiers, left and right', A + SGR, [[0, 0, 1, 0, 0x02], [0, 0, 0, 0, 0x40], [1, 0, 0, 0, 0x10], [1, 0, 0, 1, 0x25]],
    m(4, 1, 1) + m(8, 1, 1, true) + m(51, 2, 1) + m(92, 2, 1)],
  ['the last column', A, [[127, 59, 0, 0, 0]], old(35, 128, 60)],
  ['the last mode set is in force', A + B + SGR, [[1, 0, 0, 0, 0]], ''],
  ['any reset is none', A + SGR + `${CSI}?1000l`, click, ''],
  ['two modes in one', `${CSI}?1002;1006h`, click, m(0, 5, 3) + m(0, 5, 3, true)],
  ['after a reset', B + SGR + `${E}c`, click, ''],
  ['after a soft reset', B + SGR + `${CSI}!p`, click, ''],
  ['the wheel on the alternate screen', ALT, [[0, 0, 0, 1, 0], [0, 0, 0, -2, 0]], `${CSI}A`.repeat(3) + `${CSI}B`.repeat(6)],
  ['and in cursor-key mode', ALT + `${CSI}?1h`, [[0, 0, 0, -1, 0]], `${E}OB`.repeat(3)],
  ['and asked for', ALT + B + SGR, [[0, 0, 0, 1, 0]], m(64, 1, 1)],
  ['and back on the primary', ALT + `${CSI}?1049l`, [[0, 0, 0, 1, 0]], ''],
];
execFileSync('g++', ['-std=c++17', '-O2', '-Wall', '-Iterminal', 'terminal/mouse-dump.cc', ...SOURCES.slice(1),
                     '-o', 'build/_mouse-host']);
for (const [name, sent, events, want] of mouseCases) {
  const got = execFileSync('build/_mouse-host', [sent ? Buffer.from(sent, 'latin1').toString('hex') : '-',
                                                 ...events.flat().map(String)]).toString('latin1');
  if (got !== want) {
    fails++;
    console.log(`  FAIL mouse ${name}: sent ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  }
}

for (const [variant, list, rows, run_with] of [['', cases, ROWS, runners], ['dense ', denseCases, 60, denseRunners]])
for (const [name, input, lines, cursor, sends = [], runs = {}, shown = {}] of list) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  const path = 'build/_terminal.in';
  writeFileSync(path, data);
  for (const [where, run] of run_with) {
    const got = parse(run({ data, path }).toString('utf8'), rows);
    const wrong = [];
    lines.forEach((l, i) => { if (got.screen[i] !== l) wrong.push(`line ${i} ${JSON.stringify(got.screen[i])}, not ${JSON.stringify(l)}`); });
    if (got.cursor.join() !== cursor.join()) wrong.push(`cursor ${got.cursor}, not ${cursor}`);
    if (JSON.stringify(got.sends) !== JSON.stringify(sends)) wrong.push(`sent ${JSON.stringify(got.sends)}, not ${JSON.stringify(sends)}`);
    for (const l in runs) if (got.runs[l] !== runs[l]) wrong.push(`runs of ${l} ${JSON.stringify(got.runs[l])}, not ${JSON.stringify(runs[l])}`);
    for (const l in shown) if (got.shown[l] !== shown[l]) wrong.push(`line ${l} shown ${JSON.stringify(got.shown[l])}, not ${JSON.stringify(shown[l])}`);
    if (wrong.length) {
      fails++;
      console.log(`  FAIL ${variant}${name} (${where}): ${wrong.join('; ')}`);
    }
  }
}
console.log(`${fails ? 'FAIL' : 'ok  '}  terminal/check.mjs: ${cases.length} cases and ${denseCases.length} dense on ` +
            runners.map((r) => r[0]).join(' and ') + `, ${keyCases.length} keys and ${mouseCases.length} of the mouse's on the host` +
            (FRUCTUS ? ', main.cc and dense main.cc paced at 230400 against the preview, typed on, labelled and pointed at' : ''));
process.exit(fails ? 1 : 0);
