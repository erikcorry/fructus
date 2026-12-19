#!/usr/bin/env node
// =============================================================================
// hdmi-audio-check.mjs - sound over HDMI: rtl/audio.sv paced, rtl/decimate.sv,
// rtl/video/island.sv, decoded as a sink would
// =============================================================================
//
//   node tests/hdmi-audio-check.mjs
//
// The display (video.sv with FRUCTUS_HDMI and tmds_rom), the engine with PACE,
// the filter and the islands, simulated for three frames: the first with
// sound off, then on from its vsync.  The engine's direct PCM register is
// written with random words, so its samples are noise at half scale (that
// path's gain is a half): the filter never saturates here, and the model's
// saturation is checked only by agreeing.  Every clock's three symbols are recorded,
// the ROM's word XOR the island's, as tmds.sv sends them, and then:
//
// - WHILE OFF the island's word is 0: the stream is DVI, unchanged.
// - THE ENGINE gives four samples every 525 clocks, as 128, 128, 128, 141.
// - THE FILTER's every output is exactly this file's own 45-tap FIR of the
//   engine's samples, saturated, from rtl/audio-fir.hex.
// - EACH LINE, as a sink parses it: a data island preamble (CTL 1010) of 8,
//   a leading guard band of 2, two packets of 32 TERC4 symbols, a trailing
//   guard of 2; and before each visible line only, a video preamble (CTL 1000)
//   of 8 and a video guard band of 2, then pixels that are the ROM's own.
//   Lane 0 carries the syncs all through, as the ROM's control codes would.
// - EVERY PACKET's BCH parity is right, header and subpackets, and lane 0's
//   bit 3 is 0 on its first clock only.
// - THE FIRST PACKET goes AVI, audio InfoFrame, clock regeneration, then
//   nulls, every 32 lines; InfoFrames sum to 0; N 6144 and CTS 25200.
// - THE SECOND carries one or two samples, the filter's outputs in order, none
//   lost or repeated, 800 in a frame; parity even, B every 192 frames, and the
//   channel status over a block 48 kHz, its channel number 0.
//
// Needs iverilog and yosys's ice40 cell models (SB_MAC16).  Skips without.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';

const have = (cmd) => {
  try { execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }); return true; }
  catch { return false; }
};
const CELLS = (() => {
  try {
    const dir = execFileSync('yosys-config', ['--datdir'], { encoding: 'utf8' }).trim();
    return `${dir}/ice40/cells_sim.v`;
  } catch { return '/usr/share/yosys/ice40/cells_sim.v'; }
})();
if (!have('iverilog') || !existsSync(CELLS)) {
  console.log('skip  tests/hdmi-audio-check.mjs: iverilog or the ice40 cell models not installed');
  process.exit(0);
}

let failed = 0;
const fail = (msg) => { console.log(`FAIL  ${msg}`); failed++; };
const many = (() => { const seen = {}; return (key, msg) => { if ((seen[key] = (seen[key] ?? 0) + 1) <= 3) fail(msg); }; })();
const dir = 'build/hdmi-audio-check';
mkdirSync(dir, { recursive: true });

let seed = 0x0a0d10ff;
const rand = (n) => {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed % n;
};

const H = [16, 96, 48, 640], V = [10, 2, 33, 480];
const HTOT = 800, FRAME = 800 * 525;
writeFileSync(`${dir}/mem.hex`, Array.from({ length: 16384 }, () => rand(0x10000).toString(16)).join('\n') + '\n');
const pal = Array.from({ length: 64 }, () => { let v; do v = rand(256); while (v >= 4 && v < 8); return v; });
const CLOCKS = 3 * FRAME + 20000;

writeFileSync(`${dir}/tb.sv`, `
module tb;
  reg clk = 0; always #1 clk = !clk;
  reg [15:0] mem [0:16383]; reg [15:0] q = 0;
  wire rd; wire [13:0] addr; wire hsync_n, vsync_n; wire [9:0] line; wire vblank;
  wire [7:0] tmds_addr; wire d_hs, d_vs, d_lead; wire [29:0] rom_w, isl_w;
  logic [3:0][9:0] h = {10'd${H[3]}, 10'd${H[2]}, 10'd${H[1]}, 10'd${H[0]}};
  logic [3:0][9:0] v = {10'd${V[3]}, 10'd${V[2]}, 10'd${V[1]}, 10'd${V[0]}};
  reg pal_we = 0; reg [5:0] pal_a = 0; reg [7:0] pal_d = 0;
  video u (.clk, .h_len(h), .v_len(v), .font(15'h6000),
    .pal_we, .pal_addr(pal_a), .pal_data(pal_d),
    .spr_pat_we(1'b0), .spr_pat_addr(10'd0), .spr_pat_data(16'd0),
    .spr_attr_we(1'b0), .spr_attr_addr(6'd0), .spr_attr_data(16'd0),
    .mem_rd(rd), .mem_addr(addr), .mem_rdata(q),
    .hsync_n, .vsync_n, .tmds_addr, .d_hs, .d_vs, .d_lead, .line, .vblank);
  always @(posedge clk) if (rd) q <= mem[addr];
  tmds_rom rom (.clk, .addr(tmds_addr), .word(rom_w));

  reg wr = 0; reg [15:0] wd = 0; reg on_req = 0;
  wire [15:0] pcm; wire pcm_we, au;
  audio #(.PACE(1'b1), .DAC(1'b0)) snd (.clk, .wr, .wr_addr(5'd30), .wr_data(wd), .pcm, .pcm_we, .audio_out(au));
  wire [15:0] smp; wire smp_ready, smp_ack;
  decimate fir (.clk, .in_we(pcm_we), .in(pcm), .out(smp), .ready(smp_ready), .ack(smp_ack));
  island isl (.clk, .on_req, .hs(d_hs), .vs(d_vs), .lead(d_lead), .smp, .smp_ready, .smp_ack, .word(isl_w));

  integer f, fp, fs, i, cyc = 0;
  reg [7:0] pv [0:63];
  initial begin
    $readmemh("${dir}/mem.hex", mem);
    ${pal.map((p, k) => `pv[${k}] = 8'h${p.toString(16)};`).join(' ')}
    f = $fopen("${dir}/words.txt", "w");
    fp = $fopen("${dir}/pcm.txt", "w");
    fs = $fopen("${dir}/fir.txt", "w");
    @(negedge clk);
    for (i = 0; i < 64; i++) begin pal_we = 1; pal_a = i; pal_d = pv[i]; @(negedge clk); end
    pal_we = 0;
  end
  // The PCM register, a new random word every 53 clocks; sound on after a frame.
  always @(negedge clk) begin
    wr <= cyc % 53 == 0; if (cyc % 53 == 0) wd <= $random;
    if (cyc == ${FRAME}) on_req <= 1;
  end
  always @(posedge clk) begin
    cyc <= cyc + 1;
    $fwrite(f, "%h %h\\n", rom_w, isl_w);
    if (pcm_we) $fwrite(fp, "%0d %h\\n", cyc, pcm);
    if (smp_ready && smp_ack) $fwrite(fs, "%0d %h\\n", cyc, smp);
    if (cyc == ${CLOCKS}) begin $fclose(f); $fclose(fp); $fclose(fs); $finish; end
  end
endmodule`);
const FILES = 'rtl/video/video.sv rtl/video/timing.sv rtl/video/background.sv rtl/video/foreground.sv '
  + 'rtl/video/sprites.sv rtl/video/tmds_rom.sv rtl/video/island.sv rtl/audio.sv rtl/decimate.sv';
execFileSync('rm', ['-f', `${dir}/tb`, `${dir}/words.txt`]);
execFileSync('sh', ['-c', `iverilog -g2012 -DFRUCTUS_HDMI -DNO_ICE40_DEFAULT_ASSIGNMENTS -o ${dir}/tb ${dir}/tb.sv ${FILES} ${CELLS} 2>&1 `
  + `| grep -v 'sorry\\|warning\\|Unable to elaborate\\|deprecated' ; vvp -n ${dir}/tb | grep -v finish; true`], { stdio: 'inherit' });

if (!existsSync(`${dir}/tb`) || !existsSync(`${dir}/words.txt`)) {
  console.log('FAIL  the testbench did not build or run');
  process.exit(1);
}
const hexw = (s) => parseInt(s, 16);
const words = readFileSync(`${dir}/words.txt`, 'utf8').trim().split('\n').map((l) => l.split(' '));
const pcm = readFileSync(`${dir}/pcm.txt`, 'utf8').trim().split('\n').map((l) => l.split(' ')).map(([c, x]) => [Number(c), hexw(x)]);
const firOut = readFileSync(`${dir}/fir.txt`, 'utf8').trim().split('\n').map((l) => l.split(' ')).map(([c, x]) => [Number(c), hexw(x)]);
if (words.length < CLOCKS) fail(`only ${words.length} clocks recorded`);

// --- the engine's pace --------------------------------------------------------------
{
  const gaps = pcm.slice(1).map(([c], k) => c - pcm[k][0]);
  const counts = {};
  for (const g of gaps.slice(8)) counts[g] = (counts[g] ?? 0) + 1;
  const keys = Object.keys(counts).map(Number).sort((a, b) => a - b);
  if (keys.join() !== '128,141' || Math.abs(counts[128] - 3 * counts[141]) > 3)
    fail(`samples' spacing ${JSON.stringify(counts)}, wanted three of 128 to one of 141`);
  else console.log(`ok    the engine: ${pcm.length} samples, four every 525 clocks`);
}

// --- the filter ---------------------------------------------------------------------
// h[j] is at 64 + {j[5:2], ~j[1:0]}, matching the ring's order.
const firmem = readFileSync('rtl/audio-fir.hex', 'utf8').trim().split('\n').map(hexw);
const coef = [...Array(45)].map((_, j) => (firmem[64 + (j & ~3) + (3 - (j & 3))] << 16) >> 16);
{
  const s = pcm.map(([, x]) => (x << 16) >> 16);
  // Outputs follow every fourth sample, the ring's index 3 mod 4, from the first.
  const want = [];
  for (let n = 3; n < s.length; n += 4) {
    let acc = 0n;
    for (let k = 0; k < 45; k++) acc += BigInt(coef[k]) * BigInt(n - k >= 0 ? s[n - k] : 0);
    let a = Number(BigInt.asIntN(32, acc));
    const o31 = a < 0, o30 = (a >> 30 & 1) === 1;
    want.push(o31 !== o30 ? (o31 ? 0x8000 : 0x7fff) : (a >> 15) & 0xffff);
  }
  // The first results go before the island can take them, during the first line.
  const got = firOut.map(([, x]) => x);
  const off = want.findIndex((w, k) => want.slice(k, k + 20).every((x, j) => x === got[j]));
  let bad = 0;
  if (off < 0) fail(`the filter's outputs match no run of the model's: ${got.slice(0, 4).map((x) => x.toString(16))} against ${want.slice(0, 4).map((x) => x.toString(16))}`);
  else for (let k = 0; k < got.length && k + off < want.length; k++) if (got[k] !== want[k + off]) bad++;
  const sat = want.filter((x) => x === 0x7fff || x === 0x8000).length;
  if (off >= 0 && !bad) console.log(`ok    the filter: ${got.length} outputs as the model's, ${sat} of its outputs saturated`);
  else if (bad) fail(`${bad} filter outputs differ from the model's`);
}

// --- the stream -------------------------------------------------------------------
const lanes = words.map(([r, x]) => {
  const w = hexw(r) ^ hexw(x);
  return [w & 1023, w >> 10 & 1023, w >> 20 & 1023];
});
const islOn = words.map(([, x]) => hexw(x) !== 0);
const CTL = [0b1101010100, 0b0010101011, 0b0101010100, 0b1010101011];
const TERC4 = [0b1010011100, 0b1001100011, 0b1011100100, 0b1011100010, 0b0101110001, 0b0100011110,
  0b0110001110, 0b0100111100, 0b1011001100, 0b0100111001, 0b0110011100, 0b1011000110,
  0b1010001110, 0b1001110001, 0b0101100011, 0b1011000011];
const GUARD = 0b0100110011, VGUARD = 0b1011001100;
const t4 = (s) => TERC4.indexOf(s);

// Off until the first vsync after on_req: find it, from the ROM's syncs.  The
// ROM's lane 0 in blanking is ctl({vsync, hsync}) by level, low in a pulse.
const romSync = words.map(([r]) => CTL.indexOf(hexw(r) & 1023));     // -1 in pixels
const vsStarts = [];
for (let c = 1; c < romSync.length; c++) {
  const was = romSync[c - 1] >= 0 && !(romSync[c - 1] & 2), now = romSync[c] >= 0 && !(romSync[c] & 2);
  if (now && !was) vsStarts.push(c);
}
const onAt = vsStarts.find((c) => c > FRAME);
{
  const early = islOn.slice(0, onAt).filter(Boolean).length;
  if (early) fail(`${early} clocks of island word before sound was on`);
  else console.log(`ok    sound off: the island's word is 0 for all of the first ${onAt} clocks, plain DVI`);
}

// A sink's parse, line by line, from the first hsync after sound came on.
const ecc = (bits) => {
  let e = 0;
  for (const b of bits) e = (e >> 1) ^ (((e ^ b) & 1) ? 0x83 : 0);
  return e;
};
const bitsOf = (bytes) => bytes.flatMap((b) => [...Array(8)].map((_, k) => b >> k & 1));
const bytesOf = (bits) => [...Array(bits.length / 8)].map((_, k) => bits.slice(8 * k, 8 * k + 8).reduce((a, b, j) => a | b << j, 0));
const packets = [];
let islands = 0, videoLines = 0, wrongPix = 0;
const isPre = (c, l2) => lanes[c][1] === CTL[1] && lanes[c][2] === CTL[l2];
const syncOk = (c, d) => (d & 3) === romSync[c];
let c = onAt;
while (c < lanes.length - 2000 && !(isPre(c, 1))) c++;
const endAt = lanes.length - 2000;
while (c < endAt) {
  // A data island: 8 of preamble, then 2 of guard.
  for (let k = 0; k < 8; k++) if (!isPre(c + k, 1) || lanes[c + k][0] !== CTL[romSync[c + k]]) many('pre', `clock ${c + k}: not a data island preamble`);
  c += 8;
  const guard = (at, what) => {
    for (let k = 0; k < 2; k++) {
      const [l0, l1, l2] = lanes[at + k], d = t4(l0);
      if (l1 !== GUARD || l2 !== GUARD || d < 0 || (d & 12) !== 12 || !syncOk(at + k, d)) many('guard', `clock ${at + k}: not a ${what} guard band`);
    }
  };
  guard(c, 'leading'); c += 2;
  let n = 0;
  while (t4(lanes[c][1]) >= 0 && t4(lanes[c][2]) >= 0 && lanes[c][1] !== GUARD) {
    const hdr = [], sub = [[], [], [], []];
    for (let t = 0; t < 32; t++) {
      const [d0, d1, d2] = lanes[c + t].map(t4);
      if (d0 < 0 || d1 < 0 || d2 < 0) { many('terc', `clock ${c + t}: not TERC4 in a packet`); break; }
      if (!syncOk(c + t, d0)) many('sync', `clock ${c + t}: lane 0's syncs ${d0 & 3}, the ROM's ${romSync[c + t]}`);
      if ((d0 >> 3 & 1) !== (t === 0 ? 0 : 1)) many('bit3', `clock ${c + t}: lane 0 bit 3 is ${d0 >> 3 & 1} at packet clock ${t}`);
      hdr.push(d0 >> 2 & 1);
      for (let k = 0; k < 4; k++) sub[k].push(d1 >> k & 1, d2 >> k & 1);
    }
    if (ecc(hdr.slice(0, 24)) !== bytesOf(hdr.slice(24))[0]) many('ecch', `packet at ${c}: header parity wrong`);
    for (let k = 0; k < 4; k++) if (ecc(sub[k].slice(0, 56)) !== bytesOf(sub[k].slice(56))[0]) many('eccs', `packet at ${c}: subpacket ${k} parity wrong`);
    packets.push({ at: c, line: Math.floor((c - onAt) / HTOT), slot: n, hb: bytesOf(hdr.slice(0, 24)), sb: sub.map((s) => bytesOf(s.slice(0, 56))), sbits: sub });
    c += 32; n++;
  }
  if (n !== 2) many('npkt', `island at ${c}: ${n} packets`);
  guard(c, 'trailing'); c += 2;
  islands++;
  // Control until the next preamble: a video one before a visible line.
  while (c < endAt && lanes[c][1] === CTL[0] && lanes[c][2] === CTL[0]) {
    if (lanes[c][0] !== CTL[romSync[c]]) many('ctl', `clock ${c}: lane 0 not the ROM's control code`);
    c++;
  }
  if (c >= endAt) break;
  if (isPre(c, 0)) {
    for (let k = 0; k < 8; k++) if (!isPre(c + k, 0)) many('vpre', `clock ${c + k}: not a video preamble`);
    c += 8;
    for (let k = 0; k < 2; k++) if (lanes[c + k].join() !== [VGUARD, GUARD, VGUARD].join()) many('vg', `clock ${c + k}: not a video guard band`);
    c += 2;
    for (let k = 0; k < 640; k++) if (hexw(words[c + k][1]) !== 0 || romSync[c + k] >= 0) wrongPix++;
    c += 640;
    videoLines++;
    while (c < endAt && lanes[c][1] === CTL[0] && lanes[c][2] === CTL[0]) c++;
  }
  if (c < endAt && !isPre(c, 1)) { many('lost', `clock ${c}: neither preamble, lane 1 ${lanes[c][1].toString(2)}`); break; }
}
const lines = Math.floor((endAt - onAt) / HTOT);
if (Math.abs(islands - lines) > 2) fail(`${islands} islands in ${lines} lines`);
if (wrongPix) fail(`${wrongPix} visible clocks not the ROM's pixel`);
if (!failed) console.log(`ok    ${islands} lines parsed as a sink would: preambles, guard bands, ${packets.length} packets with good parity, ${videoLines} visible lines`);

// --- the packets ----------------------------------------------------------------------
const sum = (bs) => bs.reduce((a, b) => a + b, 0) & 255;
const hex2 = (bs) => bs.map((b) => b.toString(16).padStart(2, '0')).join(' ');
const kinds = {};
for (const p of packets.filter((q) => q.slot === 0)) {
  const type = p.hb[0];
  kinds[type] = (kinds[type] ?? 0) + 1;
  if (type === 0x82) {
    if (p.hb[1] !== 2 || p.hb[2] !== 13) many('avi', `AVI header ${hex2(p.hb)}`);
    if (sum([...p.hb, ...p.sb[0], ...p.sb[1].slice(0, 7)]) !== 0) many('avis', 'AVI InfoFrame does not sum to 0');
    if (p.sb[0][4] !== 1 || (p.sb[0][1] >> 5 & 3) !== 0 || (p.sb[0][3] >> 2 & 3) !== 2) many('avif', `AVI ${hex2(p.sb[0])}: not RGB full range VIC 1`);
  } else if (type === 0x84) {
    if (p.hb[1] !== 1 || p.hb[2] !== 10) many('aif', `audio InfoFrame header ${hex2(p.hb)}`);
    if (sum([...p.hb, ...p.sb[0], ...p.sb[1].slice(0, 4)]) !== 0) many('aifs', 'audio InfoFrame does not sum to 0');
    if ((p.sb[0][1] & 7) !== 1) many('aifc', 'audio InfoFrame: not 2 channels');
  } else if (type === 0x01) {
    for (const s of p.sb) {
      const cts = (s[1] & 15) << 16 | s[2] << 8 | s[3], n = (s[4] & 15) << 16 | s[5] << 8 | s[6];
      if (cts !== 25200 || n !== 6144) many('acr', `ACR: N ${n} CTS ${cts}`);
    }
  } else if (type === 0) {
    if (p.hb.some(Boolean) || p.sb.some((s) => s.some(Boolean))) many('null', 'a null packet not all 0');
  } else many('type', `first packet of type ${type.toString(16)}`);
  // By the line, every 32: AVI, then the audio InfoFrame, then ACR.
  const at = packets.indexOf(p);
  if (at >= 32 * 2) {
    const before = packets[at - 64];
    if (before.hb[0] !== type) many('cycle', `first packet of type ${type} where 32 lines before was ${before.hb[0]}`);
  }
}
if (kinds[0x82] && kinds[0x84] && kinds[0x01] && kinds[0] > 20 * kinds[0x82])
  console.log(`ok    first packets: ${kinds[0x82]} AVI, ${kinds[0x84]} audio InfoFrames, ${kinds[0x01]} ACR (N 6144, CTS 25200), ${kinds[0]} null`);
else fail(`first packets by type: ${JSON.stringify(kinds)}`);

// The samples, in order, against the filter's outputs.
const sent = [];
const cs = { L: [], R: [] };
let bAt = [];
for (const p of packets.filter((q) => q.slot === 1)) {
  if (p.hb[0] === 0) continue;
  if (p.hb[0] !== 2) { many('stype', `second packet of type ${p.hb[0]}`); continue; }
  const present = p.hb[1] & 15;
  if (present !== 1 && present !== 3) many('pres', `sample packet present bits ${present}`);
  if (p.hb[1] & 0x10) many('layout', 'sample packet layout 1');
  for (let k = 0; k < 4; k++) {
    if (!(present >> k & 1)) { if (p.sb[k].some(Boolean)) many('empty', 'an absent sample not 0'); continue; }
    const b = p.sb[k], bits = p.sbits[k];
    const l = b[0] | b[1] << 8 | b[2] << 16, r = b[3] | b[4] << 8 | b[5] << 16;
    if (l !== r || (l & 255)) many('lr', `left ${l.toString(16)} and right ${r.toString(16)}`);
    const par = (from, to) => bits.slice(from, to).reduce((a, x) => a ^ x, 0);
    if (par(0, 24) ^ par(48, 52)) many('parl', 'left parity odd');
    if (par(24, 48) ^ par(52, 56)) many('parr', 'right parity odd');
    if (bits[48] || bits[52]) many('valid', 'a sample marked invalid');
    sent.push(l >> 8);
    cs.L.push(bits[50]); cs.R.push(bits[54]);
    if (p.hb[2] >> (4 + k) & 1) bAt.push(sent.length - 1);
  }
}
{
  const got = firOut.map(([, x]) => x);
  const off = got.findIndex((g, k) => sent.slice(0, 20).every((x, j) => x === got[k + j]));
  let bad = 0;
  if (off < 0) fail(`the samples sent match no run of the filter's: ${sent.slice(0, 4).map((x) => x.toString(16))}`);
  else for (let k = 0; k < sent.length; k++) if (sent[k] !== got[k + off]) bad++;
  if (bad) fail(`${bad} samples sent differ from the filter's, in order`);
  // Over one whole frame, from vsync to vsync, the frame's 800.
  const fA = vsStarts.find((x) => x > onAt + 2000), fB = vsStarts.find((x) => x > fA);
  const inFrame = packets.filter((p) => p.slot === 1 && p.hb[0] === 2 && p.at >= fA && p.at < fB)
    .reduce((a, p) => a + ((p.hb[1] & 1) + (p.hb[1] >> 1 & 1)), 0);
  if (fB && inFrame !== 800) fail(`${inFrame} samples in a frame, wanted 800`);
  const gaps = bAt.slice(1).map((x, k) => x - bAt[k]);
  if (bAt.length < 2 || gaps.some((g) => g !== 192)) fail(`B every ${[...new Set(gaps)]} frames`);
  const block = (ch) => cs[ch].slice(bAt[0], bAt[0] + 192);
  const want = () => [...Array(192)].map((_, k) => +(k === 25));
  const csOk = block('L').join() === want().join() && block('R').join() === want().join();
  if (!csOk)
    fail(`channel status: left bits ${block('L').map((x, k) => x ? k : -1).filter((k) => k >= 0)}, right ${block('R').map((x, k) => x ? k : -1).filter((k) => k >= 0)}`);
  if (off >= 0 && !bad && inFrame === 800 && csOk && !gaps.some((g) => g !== 192))
    console.log(`ok    ${sent.length} samples sent, the filter's in order; 800 in a frame; B every 192; channel status 48 kHz`);
}

if (failed) process.exit(1);
console.log('ok    hdmi-audio-check');
