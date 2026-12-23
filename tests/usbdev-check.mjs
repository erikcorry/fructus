#!/usr/bin/env node
// =============================================================================
// usbdev-check.mjs - rtl/usbfs.sv's device role, alone
// =============================================================================
//
//   node tests/usbdev-check.mjs
//
// A host written as behaviour, with its own bit time - fast, exact and slow by
// 0.25%, five times what a host may be off - and software's side as stores
// and loads of the three words.  The system's clock is 25.2 MHz and clk12 12,
// unrelated in phase.  Every answer must begin 2 to 6.5 bits after the end
// of the host's packet, as the specification has it for a device, and be
// NRZI, stuffed and ended as it should.
//
//   - nothing said before attach, nor to a spoilt CRC5 or CRC16, another
//     address, another endpoint, an SOF or a PRE, and the token after each heard;
//   - SETUP and its data: ACKed, the bytes and count right; GO and STALL do
//     nothing until `setup' is cleared;
//   - IN: NAK until GO, then the packet; again if the host's ACK is lost;
//     `sent' and NAK after it, the ACK coming as soon as it may, 2 bits on;
//   - OUT: ACK, NAK while the buffer is taken with its bytes left alone, and
//     a SETUP that comes then taken all the same;
//   - STALL to both, until a SETUP; CLEAR;
//   - 64 bytes each way of ones, of zeros and at random;
//   - the bus's reset, after 2.5 us of SE0 and not after a low-speed EOP's
//     1.33; it clears the address and the packet.
//
// Needs iverilog.  Skips with a message when it is absent.
// =============================================================================

import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { promisify } from 'node:util';

try { execFileSync('sh', ['-c', 'command -v iverilog'], { stdio: 'ignore' }); }
catch {
  console.log('skip  tests/usbdev-check.mjs: iverilog not installed');
  process.exit(0);
}
mkdirSync('build', { recursive: true });
const DIR = process.env.FRUCTUS_RTL ?? 'rtl';

const tb = (bit, phase) => `\`timescale 1ps/1ps
module tb;
    localparam real BIT = ${bit};
    reg clk = 0, clk12 = 0, rst = 1;
    always #19841 clk = !clk;
    initial begin #${phase}; forever #41667 clk12 = !clk12; end
    reg wd = 0, ws = 0, wc = 0, rdd = 0; reg [15:0] ww = 0;
    wire [15:0] rxw, st; wire irq, attach; wire [1:0] o_dp, o_dm, o_oe;
    reg h_oe = 0, h_dp = 0, h_dm = 0;
    // The host's pull-downs, the device's pull-up, and whoever drives.
    wire dp = o_oe[0] ? o_dp[0] : h_oe ? h_dp : attach;
    wire dm = o_oe[0] ? o_dm[0] : h_oe ? h_dm : 1'b0;
    reg pa = 0, pb = 0, ma = 0, mb = 0;
    always @(posedge clk) begin pa <= dp; ma <= dm; end
    always @(negedge clk) begin pb <= dp; mb <= dm; end
    usbfs #(.ROLE(1)) dut (.clk, .clk12, .rst, .wr_data(wd), .wr_status(ws), .wr_ctrl(wc), .wword(ww),
        .rd_data(rdd), .rx_word(rxw), .status(st), .irq, .dp_a({1'b0, pa}), .dp_b({1'b0, pb}),
        .dm_a({1'b0, ma}), .dm_b({1'b0, mb}), .dp_out(o_dp), .dm_out(o_dm), .oe(o_oe), .attach);

    integer bad = 0, checks = 0;
    task check(input ok, input [8*40-1:0] what); begin
        checks = checks + 1;
        if (!ok) begin bad = bad + 1; $display("FAIL %0s at %0t: status %b, answer %0d bytes, first %h", what, $time, st, rn, rb[0]); end
    end endtask
    always @(posedge clk) if (o_oe[0] && h_oe) begin $display("FAIL both drive at %0t", $time); bad = bad + 1; #1000000; end

    // --- the host ---
    reg [7:0] hb [0:80], rb [0:80]; integer rn; real turn, tend, minturn = 99, maxturn = 0;
    reg lvl; integer ones;
    task hbit(input b); begin
        if (!b) lvl = !lvl;
        h_dp = lvl; h_dm = !lvl; #(BIT);
        ones = b ? ones + 1 : 0;
        if (ones == 6) begin lvl = !lvl; h_dp = lvl; h_dm = !lvl; ones = 0; #(BIT); end
    end endtask
    task hsend(input integer n, input eop); integer i, k; begin
        lvl = 1; ones = 0; h_dp = 1; h_dm = 0; h_oe = 1;
        for (k = 0; k < 8; k = k + 1) hbit(k == 7);
        for (i = 0; i < n; i = i + 1) for (k = 0; k < 8; k = k + 1) hbit(hb[i][k]);
        if (eop) begin h_dp = 0; h_dm = 0; #(2 * BIT); end
        h_dp = 1; h_dm = 0; tend = $realtime; #(BIT); h_oe = 0;
    end endtask
    // An answer, or rn = 0 after 18 bits of none.
    task hrecv; integer k, n1; reg l, b, going; real t0; begin
        rn = 0; k = 0; n1 = 0; l = 1; going = 1;
        fork : w
            begin wait (dp === 0 && dm === 1); disable w; end
            begin #(18 * BIT); going = 0; disable w; end
        join
        if (going) begin
            turn = ($realtime - tend) / BIT;
            if (turn < minturn) minturn = turn;
            if (turn > maxturn) maxturn = turn;
            check(turn >= 2.0 && turn <= 6.5, "turnaround");
            #(BIT / 2);
            while (dp !== dm && k < 700) begin
                b = dp === l; l = dp;
                if (n1 == 6) begin check(!b, "stuffing"); n1 = 0; end
                else begin
                    n1 = b ? n1 + 1 : 0;
                    if (k < 8) check(b == (k == 7), "sync");
                    else rb[(k - 8) / 8][(k - 8) % 8] = b;
                    k = k + 1;
                end
                // The next bit's middle: half a bit after an edge, as a real
                // receiver has it, or a bit on.
                fork : m
                    begin @(dp); disable m; end
                    begin #(BIT * 0.8); disable m; end
                join
                #(dp === l ? BIT * 0.2 : BIT / 2);
            end
            check(dp === 0 && dm === 0 && k % 8 == 0, "eop"); rn = (k - 8) / 8;
            wait (dp === 1); tend = $realtime;
            check(rb[0][3:0] === ~rb[0][7:4], "its pid");
        end
    end endtask
    function [4:0] c5(input [10:0] d); integer i; reg [4:0] c; begin
        c = 5'h1f;
        for (i = 0; i < 11; i = i + 1) c = (c >> 1) ^ (c[0] ^ d[i] ? 5'h14 : 5'h0);
        c5 = ~c;
    end endfunction
    function [15:0] c16(input [15:0] c, input [7:0] d); integer i; begin
        for (i = 0; i < 8; i = i + 1) c = (c >> 1) ^ (c[0] ^ d[i] ? 16'ha001 : 16'h0);
        c16 = c;
    end endfunction
    task token(input [7:0] p, input [6:0] a, input [3:0] e); begin
        hb[0] = p; {hb[2], hb[1]} = {c5({e, a}), e, a}; hsend(3, 1); #(2 * BIT);
    end endtask
    // Data of n bytes by pattern: 0 zeros, 1 ones, else random; kept in pat.
    reg [7:0] pat [0:63]; reg [15:0] c;
    task fill(input integer n, input integer kind); integer i; begin
        for (i = 0; i < n; i = i + 1) pat[i] = kind == 0 ? 8'h00 : kind == 1 ? 8'hff : $urandom;
    end endtask
    task data(input [7:0] p, input integer n); integer i; begin
        hb[0] = p; c = 16'hffff;
        for (i = 0; i < n; i = i + 1) begin hb[i + 1] = pat[i]; c = c16(c, pat[i]); end
        {hb[n + 2], hb[n + 1]} = ~c; hsend(n + 3, 1);
    end endtask
    task hack; begin hb[0] = 8'hd2; #(BIT); hsend(1, 1); #(3 * BIT); end endtask  // 2 bits from the J's start
    task nothing(input [8*40-1:0] what); begin hrecv; check(rn == 0, what); end endtask
    task says(input [7:0] p, input [8*40-1:0] what); begin hrecv; check(rn == 1 && rb[0] == p, what); #(3 * BIT); end endtask
    localparam [7:0] OUT = 8'he1, IN = 8'h69, SETUP = 8'h2d, D0 = 8'hc3, D1 = 8'h4b, ACK = 8'hd2, NAK = 8'h5a, STALL = 8'h1e;

    // --- software ---
    reg [6:0] adr = 0; localparam ATT = 16'h0008;
    task wr(input integer r, input [15:0] v); begin
        @(posedge clk) #1; ww = v; wd = r == 0; ws = r == 1; wc = r == 2; @(posedge clk) #1; wd = 0; ws = 0; wc = 0;
    end endtask
    task ctl(input [15:0] v); wr(2, v | ATT | {1'b0, adr, 8'd0}); endtask
    // A packet of pat ready to send.
    task ready(input [7:0] p, input integer n); integer i; begin
        ctl(16'h20); c = 16'hffff; wr(0, p);
        for (i = 0; i < n; i = i + 1) begin wr(0, pat[i]); c = c16(c, pat[i]); end
        wr(0, ~c & 8'hff); wr(0, {7'd0, 1'b1, ~c[15:8]}); ctl(16'h80);
    end endtask
    // What has come is p and pat's n bytes.
    task got(input [7:0] p, input integer n, input [8*40-1:0] what); integer i; reg ok; begin
        repeat (3) @(posedge clk);
        ok = rxw[14:8] == n + 3 && rxw[7:0] == p;
        for (i = 0; i < n; i = i + 1) begin
            @(posedge clk) #1; rdd = 1; @(posedge clk) #1; rdd = 0; repeat (2) @(posedge clk); #1;
            ok = ok && rxw[7:0] == pat[i];
        end
        check(ok, what);
    end endtask
    task answered(input [7:0] p, input integer n, input [8*40-1:0] what); integer i; reg ok; begin
        hrecv; ok = rn == n + 3 && rb[0] == p; c = 16'hffff;
        for (i = 0; i < n; i = i + 1) begin ok = ok && rb[i + 1] == pat[i]; c = c16(c, pat[i]); end
        check(ok && {rb[n + 2], rb[n + 1]} == ~c, what);
    end endtask

    integer i, k;
    initial begin
        #500000 rst = 0; #3000000;
        token(IN, 0, 0); nothing("before attach");
        check(!st[4], "no reset before attach");
        ctl(16'h4); #1000000;
        // A low-speed EOP's length of SE0 is no reset; 10 us is.
        h_oe = 1; h_dp = 0; h_dm = 0; #1330000; h_dp = 1; #1000000; check(!st[4], "1.33 us, no reset");
        h_dp = 0; #10000000; check(st[4] && irq, "reset"); h_dp = 1; #1000000; h_oe = 0;
        wr(1, 16'h10); #100000; check(!st[4] && !irq, "reset cleared");

        token(IN, 0, 0); says(NAK, "IN with nothing ready");
        fill(8, 2); token(SETUP, 0, 0); data(D0, 8); says(ACK, "SETUP"); check(st[2], "setup set");
        ctl(16'h80); ctl(16'h10); token(IN, 0, 0); says(NAK, "GO and STALL held by setup");
        got(D0, 8, "SETUP's bytes"); wr(1, 16'h4); #100000; check(!st[2], "setup cleared");

        // IN, its ACK lost, then not
        fill(18, 2); ready(D1, 18);
        token(IN, 0, 0); answered(D1, 18, "IN"); #(20 * BIT); check(st[0] && !st[3], "unacked");
        token(IN, 0, 0); answered(D1, 18, "IN again"); hack; check(!st[0] && st[3], "sent");
        wr(1, 16'h8); token(IN, 0, 0); says(NAK, "IN after it");
        // The host's ACK of another's answer is not of ours
        ready(D0, 1); token(IN, 0, 0); answered(D0, 1, "IN, one byte"); #(20 * BIT);
        token(IN, 9, 0); nothing("another's IN"); hack; check(st[0] && !st[3], "another's ACK");
        ctl(16'h20); token(IN, 0, 0); says(NAK, "CLEAR");

        // The address
        adr = 7'h55; ctl(0);
        token(IN, 0, 0); nothing("the old address");
        token(IN, 7'h55, 1); nothing("another endpoint");
        token(IN, 7'h55, 8); nothing("endpoint 8");
        hb[0] = IN; {hb[2], hb[1]} = {c5({4'd0, 7'h55}) ^ 5'd4, 4'd0, 7'h55}; hsend(3, 1); nothing("a bad CRC5");
        hb[0] = 8'h61; {hb[2], hb[1]} = {c5({4'd0, 7'h55}), 4'd0, 7'h55}; hsend(3, 1); nothing("a bad PID");
        token(8'ha5, 7'h55, 0); nothing("an SOF");
        hb[0] = 8'h3c; hsend(1, 0); #(20 * BIT);
        token(IN, 7'h55, 0); says(NAK, "IN after a PRE");

        // OUT
        fill(64, 2); token(OUT, adr, 0); data(D1, 64); says(ACK, "OUT"); check(st[1], "out set");
        for (i = 0; i < 64; i = i + 1) pat[i] = ~pat[i];
        token(OUT, adr, 0); data(D0, 64); says(NAK, "OUT, no room");
        for (i = 0; i < 64; i = i + 1) pat[i] = ~pat[i];
        got(D1, 64, "OUT's bytes, left alone"); wr(1, 16'h2);
        token(OUT, 3, 0); fill(4, 2); data(D0, 4); nothing("another's OUT"); check(!st[1], "not taken");
        token(OUT, adr, 0); hb[0] = D0; hb[1] = 1; hb[2] = 2; hb[3] = 3; hsend(4, 1); nothing("a bad CRC16"); check(!st[1], "a bad CRC16 taken");
        fill(0, 0); token(OUT, adr, 0); data(D1, 0); says(ACK, "OUT of no bytes"); got(D1, 0, "no bytes");
        fill(8, 2); token(SETUP, adr, 0); data(D0, 8); says(ACK, "SETUP over OUT"); check(st[2] && !st[1], "setup, not out");
        got(D0, 8, "its bytes"); wr(1, 16'h4);

        // STALL
        ctl(16'h10); token(IN, adr, 0); says(STALL, "IN stalled");
        token(OUT, adr, 0); fill(3, 2); data(D1, 3); says(STALL, "OUT stalled"); check(!st[1], "stalled, not taken");
        fill(8, 2); token(SETUP, adr, 0); data(D0, 8); says(ACK, "SETUP while stalled"); wr(1, 16'h4);
        token(IN, adr, 0); says(NAK, "no longer stalled");

        // Back and forth, all sizes of trouble
        for (k = 0; k < 24; k = k + 1) begin
            i = k < 3 ? 64 : $urandom % 65; fill(i, k % 3);
            #($urandom % 100000);
            token(OUT, adr, 0); data(k[0] ? D1 : D0, i); says(ACK, "OUT, many"); got(k[0] ? D1 : D0, i, "OUT's bytes, many"); wr(1, 16'h2);
            ready(k[0] ? D1 : D0, i); #($urandom % 100000);
            token(IN, adr, 0); answered(k[0] ? D1 : D0, i, "IN, many"); hack; check(st[3] && !st[0], "sent, many"); wr(1, 16'h8);
        end

        ready(D1, 5); h_oe = 1; h_dp = 0; h_dm = 0; #10000000; h_dp = 1; #1000000; h_oe = 0;
        check(st[4] && !st[0], "reset forgets the packet"); wr(1, 16'h10);
        token(IN, adr, 0); nothing("reset forgets the address");
        token(IN, 0, 0); says(NAK, "address 0 after reset");
        wr(2, 0); #100000; check(!attach, "let go"); token(IN, 0, 0); nothing("detached");
        $display("DONE %0d %0d %0.2f %0.2f", bad, checks, minturn, maxturn);
        $finish;
    end
endmodule
`;

const sh = promisify(execFile);
const runs = [[83333, 7000], [83125, 23000], [83541, 38000], [83333, 31000]];
const outs = await Promise.all(runs.map(async ([bit, phase], k) => {
  const f = `build/usbdev-${process.pid}-${k}`;
  writeFileSync(`${f}.sv`, tb(bit, phase));
  try {
    await sh('iverilog', ['-g2012', '-o', `${f}.vvp`, `${DIR}/usbfs.sv`, `${f}.sv`]);
    return (await sh('vvp', ['-n', `${f}.vvp`], { timeout: 120000 })).stdout;
  } catch (e) { return `FAIL the simulation: ${e.message}\n${e.stdout ?? ''}`; }
  finally { for (const x of ['sv', 'vvp']) rmSync(`${f}.${x}`, { force: true }); }
}));
let bad = 0, checks = 0, lo = 99, hi = 0;
outs.forEach((o, k) => {
  const d = /^DONE (\d+) (\d+) (\S+) (\S+)$/m.exec(o);
  if (!d || +d[1]) { bad++; console.log(`FAIL  tests/usbdev-check.mjs: a bit of ${runs[k][0]} ps:\n${o.split('\n').slice(0, 12).join('\n')}`); }
  if (d) { checks += +d[2]; lo = Math.min(lo, +d[3]); hi = Math.max(hi, +d[4]); }
});
if (bad) process.exit(1);
console.log(`ok    tests/usbdev-check.mjs: ${checks} checks at three host speeds; answers begin ${lo} to ${hi} bits after the packet, 2 to 6.5 allowed`);
