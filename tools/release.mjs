#!/usr/bin/env node
// =============================================================================
// release.mjs - the files of a release, but for the .debs
// =============================================================================
//
//   node tools/release.mjs v0.3.1            build/release/v0.3.1/  (just release v0.3.1)
//   node tools/release.mjs --try v0.3.1      the same from a tree with changes,
//                                            and whatever bitstreams there are
//   node tools/release.mjs --notes v0.3.1    the release's text, to stdout
//
// A RELEASE IS MADE IN TWO HALVES.  A v* tag has .github/workflows/deb.yml
// build the .debs, test them and publish the release, with its text from
// --notes.  This makes the rest, here, because the bitstreams want the yosys
// they were measured with; and then `gh release upload', or a browser, puts
// them beside the .debs:
//
//   every ready build of tools/builds.mjs, NAME.bin and NAME.txt, and as a
//     package, NAME.pkg, if a section can have it
//   the programs' packages, the chooser's, the updater's and empty.pkg
//   model-a-flash.bin, all that a new Model A needs
//   flash-section.sh, which writes a package to it, and SHA256SUMS
//
// THE TEXT is release/VERSION.md, what is new, and then release/files.md, how
// to use the files, with VERSION in it replaced.  A version without its file
// is an error, here and in CI.
//
// THE BITSTREAMS ARE THIS COMMIT'S, by their .txt, or are made again; and
// nothing is made from a tree with changes.  So commit first, then this, then
// the tag.  An entry of chooser/entries/ whose bitstream no ready build
// provides is left out, with its package, and that is said.
//
// Model B has no image here: what it has first is written with a clip, and its
// board is not made yet.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILDS } from './builds.mjs';

process.chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));
const fail = (msg) => { console.error(`release.mjs: ${msg}`); process.exit(1); };
const args = process.argv.slice(2), version = args.find((a) => !a.startsWith('-'));
if (!/^v\d+\.\d+\.\d+$/.test(version ?? '') || args.length > 2 || args.some((a) => a.startsWith('-') && !['--try', '--notes'].includes(a))) {
  console.error('usage: node tools/release.mjs [--try | --notes] vN.N.N');
  process.exit(2);
}

function notes() {
  const news = `release/${version}.md`;
  if (!existsSync(news)) fail(`no ${news}: write what is new in ${version} there`);
  return `${readFileSync(news, 'utf8').trimEnd()}\n\n${readFileSync('release/files.md', 'utf8').replaceAll('VERSION', version)}`;
}
const text = notes();
if (args.includes('--notes')) { process.stdout.write(text); process.exit(0); }

const trying = args.includes('--try');
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const run = (cmd, ...a) => execFileSync(cmd, a, { stdio: 'inherit' });
if (!trying && git('status', '--porcelain', '--untracked-files=no')) fail('the tree has changes: commit them first, or --try');
const head = git('rev-parse', 'HEAD');
const tagged = git('tag', '--list', version) && git('rev-parse', `${version}^{commit}`);
if (!trying && tagged && tagged !== head) fail(`${version} is already the tag of ${tagged.slice(0, 7)}, and this is ${head.slice(0, 7)}`);

// --- the bitstreams --------------------------------------------------------------
const builds = Object.keys(BUILDS).filter((b) => BUILDS[b].ready);
const stale = builds.filter((b) => {
  if (!existsSync(`build/bitstreams/${b}.bin`) || !existsSync(`build/bitstreams/${b}.txt`)) return true;
  const m = /^commit ([0-9a-f]+) \S+( \(modified\))?,/m.exec(readFileSync(`build/bitstreams/${b}.txt`, 'utf8'));
  return !trying && (!m || !!m[2] || !head.startsWith(m[1]));
});
if (stale.length) run('node', 'tools/bitstream.mjs', ...stale);

// --- the programs, and all of it in one place ------------------------------------
run('just', 'packages');
const out = `build/release/${version}`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const b of builds) {
  for (const x of ['bin', 'txt']) copyFileSync(`build/bitstreams/${b}.${x}`, `${out}/${b}.${x}`);
  // Bitstream 0 of a Model A is the image's: no package goes in section 0.
  if (b !== 'a-chooser') run('node', 'tools/package.mjs', '--bitstream', b, '-o', `${out}/${b}.pkg`);
}

const provided = new Set(builds.flatMap((b) => BUILDS[b].provides?.[0] ?? []));
const ORDER = ['terminal', 'teletext', 'display'];   // files.md's, sections 6 on; a new one goes after
const entries = readdirSync('chooser/entries').filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
  .sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
const shown = [];
for (const e of entries) {
  const { bitstream } = JSON.parse(readFileSync(`chooser/entries/${e}.json`, 'utf8'));
  if (bitstream && !provided.has(bitstream)) {
    console.log(`left out: ${e}, which needs the ${bitstream} bitstream, and no build that is ready provides it`);
    continue;
  }
  copyFileSync(`build/packages/${e}.pkg`, `${out}/${e}.pkg`);
  if (e !== 'updater') shown.push(e);          // section 3's, Model B's
}
for (const p of ['chooser', 'empty']) copyFileSync(`build/packages/${p}.pkg`, `${out}/${p}.pkg`);
run('node', 'tools/flash-image.mjs', 'a-chooser', 'build/chooser.bin', '-o', `${out}/model-a-flash.bin`,
    ...shown.flatMap((e) => ['--entry', `chooser/entries/${e}.json`]), '--slot', '1', 'a-game');
execFileSync('install', ['-m', '755', 'tools/flash-section.sh', out]);

// --- what the text speaks of is there ------------------------------------------------
const mine = new Set(['game.pkg']);            // files.md's example
for (const [f] of text.matchAll(/[\w-]+\.(?:pkg|sh)\b|model-[\w-]+\.bin/g))
  if (!mine.has(f) && !existsSync(`${out}/${f}`)) fail(`the text speaks of ${f}, which the release has not got`);

const files = readdirSync(out).sort();
writeFileSync(`${out}/SHA256SUMS`, files.map((f) =>
  `${createHash('sha256').update(readFileSync(`${out}/${f}`)).digest('hex')}  ${f}\n`).join(''));
console.log(`\n${out}: ${files.length + 1} files${trying ? ', a try: not for a release' : `, of ${head.slice(0, 7)}`}`);
if (!trying) console.log(`${tagged ? '' : `git tag -a ${version} && git push origin main ${version}   # CI publishes the .debs and the text\n`}`
                       + `gh release upload ${version} ${out}/*   # or attach them in a browser, once CI is done`);
