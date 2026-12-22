#!/usr/bin/env node
// =============================================================================
// usbfs-check.mjs - rtl/usbfs.sv's host role, alone
// =============================================================================
//
//   node tests/usbfs-check.mjs
//
// A full-speed device on connector 0 and a low-speed one on connector 1,
// written as behaviour, as tests/usb-check.mjs's: each its own bit time,
// which the runs set fast, exact and slow by the most a device may be off -
// 0.25% at full speed, 1.5% at low.  The system's clock is 25.2 MHz and
// clk12 12 MHz, unrelated in phase; each wire is sampled on both of the
// system clock's edges, as the pads' DDR input registers do.
//
//   - at full speed: an IN token, DATA1 back, the port's ACK inside the
//     turnaround; GO again and a NAK; a spoilt CRC and no ACK; a timeout
//     after 17 silent bits and not before 15; SETUP and DATA0 by one GO, at
//     least two bits apart, and the device's ACK; a packet run dry with
//     `error'; 64 bytes back, the whole count in the data word's high byte,
//     the status's stopping at 15;
//   - at low speed, on connector 1: an IN and its ACK;
//   - low speed behind a hub on connector 0, control bit 12: an IN, its
//     ACK, and SETUP and DATA0, each after a PRE at full speed and the
//     hub's four bits of J, at low speed but with full speed's J;
//   - the frames: an SOF on connector 0 a millisecond apart to 0.05%, with
//     the frame number counting and its CRC5 right, and the low-speed
//     keep-alive, two bits of SE0, on connector 1;
//   - each connector's reset its own.
//
// Needs iverilog.  Skips with a message when it is absent.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';

const have = (cmd) => {
  try { execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }); return true; }
  catch { return false; }
};
if (!have('iverilog')) {
  console.log('skip  tests/usbfs-check.mjs: iverilog not installed');
  process.exit(0);
}
mkdirSync('build', { recursive: true });
const DIR = process.env.FRUCTUS_RTL ?? 'rtl';
let bad = 0;
const check = (what, ok, why = '') => {
  if (!ok) { bad++; console.log(`FAIL  ${what}${why ? `: ${why}` : ''}`); }
};

const S = { busy: 0x001, eop: 0x002, crc_ok: 0x004, timeout: 0x008, frame: 0x010, error: 0x020,
            events: 0x03a };
const C = { ie_eop: 0x001, ie_tmo: 0x002, ie_frame: 0x004, keepalive: 0x008, reset0: 0x010,
            reset1: 0x020, port: 0x040, go: 0x080, ack: 0x100, clear: 0x200, fs0: 0x400, fs1: 0x800,
            lsh: 0x1000 };
const h3 = (n) => `16'h${n.toString(16).padStart(3, '0')}`;

// --- the device ------------------------------------------------------------------
// FS says its speed: a full-speed device's J is D+ high.  HP is the host's
// bit as the device samples it, DP the device's own.  Every packet received is
// printed as "P<id> bytes", and `gap' is the bits since the one before ended.
const DEVICE = `
module dev #(parameter real DEVF = 1.0, parameter real DEVL = 1.0, parameter int ID = 0, parameter bit FS = 0) (
    input wire dp, dm, h_oe, output logic d_oe, d_dp, d_dm);
    localparam bit JDP = FS;                    // D+ in J
    initial begin d_oe = 0; d_dp = JDP; d_dm = !JDP; end
    real HP = 1e9 / (FS ? 12e6 : 1.5e6);
    real DP = HP / DEVF;
    // Behind a hub at low speed, with lowhub: each packet the host sends comes
    // after a PRE, SYNC and PID at full speed and J for at least four of its
    // bits, pre_gap the least seen; the packets themselves, and the device's
    // own, at low speed's rate, DEVL off, with full speed's J still.
    integer lowhub = 0;
    real FHP = 1e9 / 12e6, pre_gap = 1e9;
    task automatic be_low(input integer on);
        lowhub = on; HP = on ? 1e9 / 1.5e6 : 1e9 / (FS ? 12e6 : 1.5e6); DP = HP / (on ? DEVL : DEVF);
    endtask
    integer fails = 0;
    task automatic check(input bit ok, input string what);
        if (!ok) begin $display("FAIL device %0d: %s", ID, what); fails++; end
    endtask

    logic [7:0] pk [0:79]; integer plen = 0, npk = 0; real p_start, p_end = 0, gap;
    task automatic dev_recv;
        integer ones, nb, nbit; logic prev, b; logic [7:0] cur; string s;
        wait (dp === !JDP && dm === JDP);       // K: the SYNC's first bit
        p_start = $realtime;
        gap = (p_start - p_end) / HP;
        if (lowhub) begin : pre
            logic pv, bb; logic [15:0] w;
            pv = JDP; #(FHP / 2);
            for (int i = 0; i < 16; i++) begin bb = (dp == pv); pv = dp; w = {bb, w[15:1]}; #FHP; end
            check(w == 16'h3c80, $sformatf("a PRE at full speed, not %04x", w));
            check(dp === JDP && dm === !JDP, "J after the PRE");
            wait (dp === !JDP && dm === JDP);   // the packet's SYNC
            if (($realtime - p_start) / FHP - 16.5 < pre_gap) pre_gap = ($realtime - p_start) / FHP - 16.5;
        end
        prev = JDP; ones = 0; nb = 0; nbit = 0;
        #(HP / 2);
        while (!(dp === 0 && dm === 0)) begin
            b = (dp == prev); prev = dp;
            if (ones == 6) begin
                check(!b, "stuffing: a 1 where a stuffed 0 belongs");
                ones = 0;
            end else begin
                ones = b ? ones + 1 : 0;
                cur = {b, cur[7:1]}; nbit++;
                if (nbit == 8) begin pk[nb] = cur; nb++; nbit = 0; end
            end
            #HP;
        end
        check(nbit == 0, "a packet ended mid-byte");
        #HP; check(dp === 0 && dm === 0, "EOP's second bit is SE0");
        #HP; check(dp === JDP && dm === !JDP, "EOP ends in J");
        wait (!h_oe);
        p_end = $realtime;
        s = $sformatf("P%0d", ID);
        for (int i = 0; i < nb; i++) s = {s, $sformatf(" %02x", pk[i])};
        if (pk[1] != 8'ha5) $display("%s", s);
        plen = nb; npk++;
    endtask

    logic [7:0] tx [0:79]; integer tlen; real s_end = 0;
    task automatic drive(input logic k);
        d_dp = k ? !JDP : JDP; d_dm = !d_dp;
    endtask
    task automatic dev_send;
        integer ones; logic lvl;
        lvl = 0; ones = 0;
        d_oe = 1; drive(0);
        for (int i = 0; i < tlen; i++)
            for (int k = 0; k < 8; k++) begin
                if (!tx[i][k]) begin lvl = !lvl; ones = 0; end else ones++;
                drive(lvl); #DP;
                if (ones == 6) begin lvl = !lvl; ones = 0; drive(lvl); #DP; end
            end
        d_dp = 0; d_dm = 0; #(2 * DP);
        drive(0); #DP;
        d_oe = 0; s_end = $realtime;
    endtask

    function automatic [15:0] crc16(input integer n);
        logic [15:0] c; c = 16'hffff;
        for (int i = 0; i < n; i++) begin
            c ^= tx[2 + i];
            for (int k = 0; k < 8; k++) c = c[0] ? (c >> 1) ^ 16'ha001 : c >> 1;
        end
        return ~c;
    endfunction

    // 0 DATA1, 1 DATA1 with its CRC spoilt, 2 NAK, 3 silent, 4 sixty-four bytes.
    integer mode = 0;
    logic [7:0] got [0:79]; integer glen = 0;
    integer nsof = 0; real sof_t [0:7]; logic [7:0] sof [0:7][0:1];
    initial forever begin
        dev_recv;
        if (pk[1] == 8'ha5) begin
            if (nsof < 8) begin sof_t[nsof] = p_start; sof[nsof][0] = pk[2]; sof[nsof][1] = pk[3]; end
            nsof++;
        end else if (pk[1] == 8'h69) begin
            #(3 * DP);
            tx[0] = 8'h80;
            if (mode == 2) begin tx[1] = 8'h5a; tlen = 2; dev_send; end
            else if (mode == 4) begin
                tx[1] = 8'h4b;
                for (int i = 0; i < 64; i++) tx[2 + i] = i * 37;
                {tx[67], tx[66]} = crc16(64);
                tlen = 68; dev_send;
            end else if (mode != 3) begin
                tx[1] = 8'h4b;
                tx[2] = ID ? 8'h11 : 8'hff; tx[3] = 8'hff; tx[4] = 8'h00; tx[5] = 8'h7e;
                tx[6] = 8'h04; tx[7] = 8'hfc; tx[8] = 8'h3f; tx[9] = 8'h81;
                {tx[11], tx[10]} = crc16(8) ^ (mode == 1 ? 16'h0400 : 16'h0);
                tlen = 12; dev_send;
            end
        end else if (pk[1] == 8'h2d || pk[1] == 8'he1) begin
            dev_recv;                                   // the DATA packet
            glen = plen;
            for (int i = 0; i < plen; i++) got[i] = pk[i];
            #(3 * DP);
            tx[0] = 8'h80; tx[1] = 8'hd2; tlen = 2; dev_send;
        end
    end
endmodule
`;
const DATA = [0xff, 0xff, 0x00, 0x7e, 0x04, 0xfc, 0x3f, 0x81];
const SETUP = [0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 0x12, 0x00];
const crc16 = (bytes) => {
  let c = 0xffff;
  for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1; }
  return ~c & 0xffff;
};
const crc5 = (bits) => {
  let c = 0x1f;
  for (let i = 0; i < 11; i++, bits >>= 1) c = ((c ^ bits) & 1) ? (c >> 1) ^ 0x14 : c >> 1;
  return c ^ 0x1f;
};
// The CRC5 check of the SOFs the device saw, in Verilog: the same loop.
const SETUP_CRC = crc16(SETUP);
const SETUP_WORDS = [0x2d, 0x00, 0x110, 0xc3, ...SETUP, SETUP_CRC & 0xff, 0x100 | (SETUP_CRC >> 8)];
const BIG = Array.from({ length: 64 }, (_, i) => (i * 37) & 0xff);

const UNIT = (fsf, lsf) => `\`timescale 1ns/1ps
module tb;
    logic clk = 0, clk12 = 0, rst = 1;
    always #19.841 clk = ~clk;                      // 25.2 MHz
    initial begin #7.3; forever #41.6667 clk12 = ~clk12; end
    logic wr_data = 0, wr_status = 0, wr_ctrl = 0, rd_data = 0;
    logic [15:0] wword = 0;
    wire [15:0] rx_word, status; wire irq;
    wire [1:0] h_dp, h_dm, h_oe;
    wire d0_oe, d0_dp, d0_dm, d1_oe, d1_dp, d1_dm;
    // Connector 0's device is full speed, its pull-up on D+; 1's low speed, on D-.
    wire dp0 = h_oe[0] ? h_dp[0] : d0_oe ? d0_dp : 1'b1;
    wire dm0 = h_oe[0] ? h_dm[0] : d0_oe ? d0_dm : 1'b0;
    wire dp1 = h_oe[1] ? h_dp[1] : d1_oe ? d1_dp : 1'b0;
    wire dm1 = h_oe[1] ? h_dm[1] : d1_oe ? d1_dm : 1'b1;
    // The pads' DDR registers: D_IN_0 at the rise, D_IN_1 at the fall.
    logic [1:0] dpa = 0, dpb = 0, dma = 0, dmb = 0;
    always @(posedge clk) begin dpa <= {dp1, dp0}; dma <= {dm1, dm0}; end
    always @(negedge clk) begin dpb <= {dp1, dp0}; dmb <= {dm1, dm0}; end
    usbfs u (.clk, .clk12, .rst, .wr_data, .wr_status, .wr_ctrl, .wword, .rd_data,
             .rx_word, .status, .irq, .dp_a(dpa), .dp_b(dpb), .dm_a(dma), .dm_b(dmb),
             .dp_out(h_dp), .dm_out(h_dm), .oe(h_oe));
    dev #(.DEVF(${fsf}), .DEVL(${lsf}), .ID(0), .FS(1)) d0 (.dp(dp0), .dm(dm0), .h_oe(h_oe[0]), .d_oe(d0_oe), .d_dp(d0_dp), .d_dm(d0_dm));
    dev #(.DEVF(${lsf}), .ID(1), .FS(0)) d1 (.dp(dp1), .dm(dm1), .h_oe(h_oe[1]), .d_oe(d1_oe), .d_dp(d1_dp), .d_dm(d1_dm));
    real FB = 1e9 / 12e6, LB = 1e9 / 1.5e6;
    integer fails = 0;
    task automatic check(input bit ok, input string what);
        if (!ok) begin $display("FAIL %s", what); fails++; end
    endtask

    task automatic poke(input int which, input [15:0] w);
        @(posedge clk) begin
            wword <= w; wr_data <= which == 0; wr_status <= which == 1; wr_ctrl <= which == 2;
        end
        @(posedge clk) begin wr_data <= 0; wr_status <= 0; wr_ctrl <= 0; end
    endtask
    task automatic put(input [15:0] w); poke(0, w); endtask
    task automatic ctrl(input [15:0] w); poke(2, w); endtask
    task automatic clear; poke(1, ${h3(S.events)}); endtask
    task automatic token(input [7:0] pid);          // address 1, endpoint 0
        ctrl(${h3(C.clear | C.fs0)}); put({8'h00, pid}); put(16'h001); put(16'h1e8);
    endtask
    task automatic wait_irq;
        @(negedge clk);
        while (!irq) @(negedge clk);
    endtask
    task automatic wait_idle;
        @(negedge clk);
        while (status[0]) @(negedge clk);
    endtask
    logic [7:0] got [0:127]; integer glen, wcount;
    task automatic take;                            // the count, and that many bytes
        @(negedge clk) glen = rx_word[14:8];
        for (int i = 0; i < glen; i++) begin
            @(negedge clk) got[i] = rx_word[7:0];
            @(posedge clk) rd_data <= 1;
            @(posedge clk) rd_data <= 0;
            @(posedge clk);
        end
    endtask
    function automatic [4:0] crc5(input [10:0] d);
        logic [4:0] c; c = 5'h1f;
        for (int i = 0; i < 11; i++) c = (c[0] ^ d[i]) ? (c >> 1) ^ 5'h14 : c >> 1;
        return c ^ 5'h1f;
    endfunction

    real eop_seen, per;
    integer n0, n1;
    localparam [15:0] FS0 = ${h3(C.fs0)};
    initial begin
        repeat (4) @(posedge clk); rst = 0;
        repeat (8) @(posedge clk);
        check(status[9:6] == 4'b1001, "connector 0 J at full speed, 1 J at low");

        // 1: an IN token at full speed, DATA1 back, the port's ACK.
        token(8'h69);
        ctrl(FS0 | ${h3(C.go | C.ack | C.ie_eop)});
        @(negedge clk);
        check(status[0], "busy from GO");
        wait_irq;
        eop_seen = $realtime;
        check(d0.npk == 1 && d0.plen == 4 && d0.pk[0] == 8'h80 && d0.pk[1] == 8'h69
              && d0.pk[2] == 8'h01 && d0.pk[3] == 8'he8, "the token, its SYNC the port's");
        check(status[1] && status[2], "eop and crc_ok on a good packet");
        check(status[13:10] == 11, "the status's count");
        take;
        check(glen == 11, $sformatf("the PID, eight bytes and the CRC: %0d bytes", glen));
        check(got[0] == 8'h4b, "DATA1's PID, the SYNC not delivered");
${DATA.map((b, i) => `        check(got[${1 + i}] == 8'h${b.toString(16)}, "data byte ${i}");`).join('\n')}
        wait (d0.npk == 2);
        check(d0.plen == 2 && d0.pk[0] == 8'h80 && d0.pk[1] == 8'hd2, "the ACK, SYNC and PID");
        $display("TURN %0.2f", (d0.p_start - d0.s_end) / FB);
        check(d0.p_start - d0.s_end < 6.5 * FB, "the ACK inside the turnaround");
        wait_idle;
        check(!d1.npk, "nothing on the other connector");

        // 2: GO again, the same token: a NAK, and no ACK.
        d0.mode = 2;
        ctrl(FS0 | ${h3(C.go | C.ack | C.ie_eop)});
        @(negedge clk);
        check(!status[1], "GO clears eop");
        wait_irq;
        take;
        check(glen == 1 && got[0] == 8'h5a, "the NAK, the same token sent again");
        check(!status[2], "no crc_ok for a handshake");
        wait_idle;
        #(30 * FB);
        check(d0.npk == 3, "no ACK for a NAK");

        // 3: the CRC spoilt: no ACK.
        d0.mode = 1;
        ctrl(FS0 | ${h3(C.go | C.ack | C.ie_eop)});
        wait_irq;
        check(!status[2], "crc_ok clear on a spoilt packet");
        wait_idle;
        #(30 * FB);
        check(d0.npk == 4, "no ACK after a spoilt CRC");

        // 4: a timeout.
        d0.mode = 3;
        ctrl(FS0 | ${h3(C.go | C.ack | C.ie_tmo)});
        wait (h_oe[0]); wait (!h_oe[0]);
        #(15 * FB); check(!status[3] && status[0], "no timeout after 15 bits, still busy");
        #(10 * FB); check(status[3] && irq, "a timeout by 25, and its interrupt");
        check(!status[0], "and the transaction over");
        clear;

        // 5: SETUP and DATA0 by one GO, and the device's ACK.
        ctrl(FS0 | ${h3(C.clear)});
${SETUP_WORDS.map((w) => `        put(${h3(w)});`).join('\n')}
        n0 = d0.npk;
        ctrl(FS0 | ${h3(C.go | C.ie_eop)});
        wait_irq;
        take;
        check(d0.npk == n0 + 2, "two packets from one GO");
        $display("GAP %0.2f", d0.gap + 1);
        check(d0.gap + 1 >= 2.0 && d0.gap + 1 < 6.5,
              $sformatf("the delay between them: %0.2f bits from the EOP's J", d0.gap + 1));
        check(d0.glen == 12 && d0.got[0] == 8'h80 && d0.got[1] == 8'hc3
${SETUP.map((b, i) => `              && d0.got[${2 + i}] == 8'h${b.toString(16)}`).join('\n')}
              && d0.got[10] == 8'h${(SETUP_CRC & 0xff).toString(16)} && d0.got[11] == 8'h${(SETUP_CRC >> 8).toString(16)},
              "DATA0, the setup packet and its CRC");
        check(glen == 1 && got[0] == 8'hd2, "the device's ACK received");
        wait_idle;

        // 6: a packet run dry before a last byte.
        ctrl(FS0 | ${h3(C.clear)}); put(16'h0c3);
        n0 = d0.npk;
        ctrl(FS0 | ${h3(C.go)});
        wait (d0.npk == n0 + 1);
        check(d0.plen == 2 && d0.pk[1] == 8'hc3, "the byte there was");
        wait_idle;
        check(status[5], "a packet run dry says error");
        clear;
        @(negedge clk);
        check(status[5:1] == 0, "and the write clears it");

        // 7: sixty-four bytes back.
        d0.mode = 4;
        token(8'h69);
        n0 = d0.npk;
        ctrl(FS0 | ${h3(C.go | C.ack | C.ie_eop)});
        wait_irq;
        check(status[2], "crc_ok on 64 bytes");
        check(status[13:10] == 15, "the status's count stops at 15");
        take;
        check(glen == 67, $sformatf("the data word's count: %0d", glen));
        check(got[0] == 8'h4b${BIG.map((b, i) => ` && got[${1 + i}] == 8'h${b.toString(16)}`).join('')},
              "the 64 bytes");
        wait (d0.npk == n0 + 2);
        check(d0.pk[1] == 8'hd2, "and they are ACKed");
        wait_idle;
        check(!status[5], "no error");
        d0.mode = 0;

        // 8: low speed, on connector 1.
        n0 = d0.npk; n1 = d1.npk;
        ctrl(FS0 | ${h3(C.port | C.go | C.ack | C.ie_eop)});
        wait_irq;
        take;
        check(glen == 11 && got[0] == 8'h4b && got[1] == 8'h11, "connector 1's low-speed device answers");
        wait (d1.npk == n1 + 2);
        check(d1.pk[1] == 8'hd2, "and is ACKed");
        $display("LTURN %0.2f", (d1.p_start - d1.s_end) / LB);
        check(d1.p_start - d1.s_end < 6.5 * LB, "the low-speed ACK inside the turnaround");
        wait_idle;
        check(d0.npk == n0, "connector 0's hears nothing");

        // 8b: low speed behind a hub on connector 0: an IN and its ACK, each
        // after a PRE; then SETUP and DATA0 by one GO, a PRE before each.
        d0.be_low(1);
        token(8'h69);
        n0 = d0.npk;
        ctrl(FS0 | ${h3(C.lsh | C.go | C.ack | C.ie_eop)});
        wait_irq;
        take;
        check(glen == 11 && got[0] == 8'h4b && got[1] == 8'hff, "behind a hub: the answer at low speed");
        check(status[2], "behind a hub: its CRC good");
        wait (d0.npk == n0 + 2);
        check(d0.pk[1] == 8'hd2, "behind a hub: ACKed, after a PRE");
        $display("HTURN %0.2f", (d0.p_start - d0.s_end) / LB);
        check(d0.p_start - d0.s_end < 6.5 * LB, "behind a hub: the ACK's PRE inside the turnaround");
        wait_idle;
        ctrl(FS0 | ${h3(C.clear)});
${SETUP_WORDS.map((w) => `        put(${h3(w)});`).join('\n')}
        n0 = d0.npk;
        ctrl(FS0 | ${h3(C.lsh | C.go | C.ie_eop)});
        wait_irq;
        take;
        check(d0.npk == n0 + 2, "behind a hub: two packets from one GO");
        check(d0.glen == 12 && d0.got[1] == 8'hc3 && d0.got[2] == 8'h80, "behind a hub: DATA0, after its own PRE");
        check(glen == 1 && got[0] == 8'hd2, "behind a hub: the device's ACK received");
        $display("PREGAP %0.2f", d0.pre_gap);
        check(d0.pre_gap >= 3.95, $sformatf("behind a hub: the hub's four bits after a PRE: %0.2f", d0.pre_gap));
        wait_idle;
        d0.be_low(0);

        // 9: the frames: SOFs on 0, the keep-alive on 1.
        clear;
        n0 = d0.nsof;
        ctrl(FS0 | ${h3(C.keepalive | C.ie_frame)});
        wait_irq;
        begin : ka
            real t0;
            wait (dp1 === 0 && dm1 === 0); t0 = $realtime;
            wait (dm1 === 1);
            $display("KA %0.2f", ($realtime - t0) / LB);
            check(($realtime - t0) / LB > 1.8 && ($realtime - t0) / LB < 2.3,
                  "the keep-alive is two bits of SE0");
        end
        wait (d0.nsof == n0 + 3);
        per = (d0.sof_t[n0 + 2] - d0.sof_t[n0 + 1]) / 1e6;
        $display("FRAME %0.6f ms", per);
        check(per > 0.9995 && per < 1.0005, "a millisecond between SOFs, to 0.05%");
        for (int i = n0; i < n0 + 3; i++)
            check(d0.sof[i][1][7:3] == crc5({d0.sof[i][1][2:0], d0.sof[i][0]}), "the SOF's CRC5");
        check({d0.sof[n0 + 1][1][2:0], d0.sof[n0 + 1][0]} == {d0.sof[n0][1][2:0], d0.sof[n0][0]} + 11'd1,
              "the frame number counts");
        poke(1, ${h3(S.frame)});
        @(negedge clk);
        check(!irq, "frame cleared by a write");
        ctrl(FS0);

        // 10: each connector's reset its own.
        ctrl(FS0 | ${h3(C.reset1)});
        repeat (8) @(negedge clk);
        check(dp1 === 0 && dm1 === 0 && status[9:6] == 4'b0001, "reset 1 holds connector 1 at SE0");
        check(dp0 === 1 && dm0 === 0, "and not connector 0");
        ctrl(FS0 | ${h3(C.reset0)});
        repeat (8) @(negedge clk);
        check(dp0 === 0 && dm0 === 0 && dm1 === 1, "reset 0 holds connector 0, only");
        ctrl(FS0);

        $display("FAILS %0d", fails + d0.fails + d1.fails);
        $finish;
    end
    initial begin #20ms; $display("FAIL the bench ran out of time"); $display("FAILS 1"); $finish; end
endmodule
${DEVICE}`;

const turns = [], lturns = [], hturns = [], pregaps = [], gaps = [], frames = [];
for (const [fsf, lsf] of (process.env.USBFS_F ? [process.env.USBFS_F.split(',')] : process.env.USBFS_ONE ? [['1.0', '1.0']] : [['0.9975', '0.985'], ['1.0', '1.0'], ['1.0025', '1.015']])) {
  const tb = `build/usbfs-check-tb.sv`, out = `build/usbfs-check.vvp`;
  writeFileSync(tb, UNIT(fsf, lsf));
  let log;
  try {
    execFileSync('iverilog', ['-g2012', '-o', out, tb, `${DIR}/usbfs.sv`], { stdio: ['ignore', 'pipe', 'pipe'] });
    log = execFileSync('vvp', ['-n', out], { encoding: 'utf8', maxBuffer: 1 << 26 });
  } catch (e) {
    check(`build at ${fsf}/${lsf}`, false, (e.stderr ?? e.message).toString().slice(0, 2000));
    continue;
  }
  for (const l of log.split('\n')) if (l.startsWith('FAIL ')) console.log(`FAIL  ${fsf}/${lsf}: ${l.slice(5)}`);
  const fails = /FAILS (\d+)/.exec(log);
  check(`the bench at ${fsf}/${lsf}`, fails && fails[1] === '0', fails ? `${fails[1]} failures` : 'no result');
  const grab = (re, a) => { const m = re.exec(log); if (m) a.push(m[1]); };
  grab(/^TURN (\S+)/m, turns); grab(/^LTURN (\S+)/m, lturns); grab(/^HTURN (\S+)/m, hturns); grab(/^PREGAP (\S+)/m, pregaps); grab(/^GAP (\S+)/m, gaps); grab(/^FRAME (\S+)/m, frames);
}
if (!process.env.USBFS_KEEP) { rmSync('build/usbfs-check-tb.sv', { force: true }); rmSync('build/usbfs-check.vvp', { force: true }); }
console.log(`usbfs: ACK turnaround ${turns.join(' ')} bits (FS), ${lturns.join(' ')} (LS), ${hturns.join(' ')} (LS behind a hub); `
  + `hub setup after PRE ${pregaps.join(' ')} FS bits; `
  + `SETUP-DATA gap ${gaps.join(' ')}; frame ${frames.join(' ')} ms`);
console.log(bad ? `FAIL  tests/usbfs-check.mjs: ${bad}` : 'ok    tests/usbfs-check.mjs');
process.exit(bad ? 1 : 0);
