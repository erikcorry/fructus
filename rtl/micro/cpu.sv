// =============================================================================
// cpu.sv - the microcoded processor: a sixth of the cells, half the speed
// =============================================================================
//
// THE SAME MACHINE AS rtl/cpu.sv TO A PROGRAM, but for two things:
//
//   a byte at a time  every access is of one byte, so a word that something
//                   else writes, or an interrupt's handler, is no more atomic
//                   than its instruction makes it.  A device's register is
//                   the exception: see THE DEVICES.
//   its cycles      two to five times an instruction's there; tools/micro.js
//                   counts them for tools/sim.js.
//
// It has rtl/cpu.sv's ports, but for mem_rmar and mem_data, which it has no
// use for, and mem_2nd, which is its own.  tools/fpga.mjs's `micro' option
// builds it into a system, with FRUCTUS_MICRO.
//
// EVERY CYCLE IS A WORD OF MICROCODE, from a ROM of 512 in block RAM.  The
// lower 256 are the opcodes' entry words, addressed by the byte on the bus,
// so a dispatch is a ROM read like any other.  A word says what its cycle
// does and what the three register ports read for the next.
// tools/micro.js has the microprogram; tools/gen-micro.js writes rom.sv, and
// with --list prints it.  The word is 84 bits, of which the ROM holds 32, in
// four block RAMs, and LUTs behind it make the rest from those: all 81 it had then took
// three more, which the builds with HDMI and sound have not got.  The entry word of an instruction of two bytes runs
// with byte 1 on the bus, and reads the operands byte 1 names straight from
// it, so `add rd, ra, rb' is two cycles.
//
// THE REGISTERS ARE THREE COPIES IN BLOCK RAM, all written at once: RA, the
// left-hand operand and a load's base; RC, a store's data; and bfile, the
// right-hand operand, which shares its RAM with every table of immediates and
// the microcode's constants, so choosing between a register and an immediate
// is choosing an address and takes no LUTs.  Beside the eight are a zero that
// nothing writes and two the microcode uses.  A port holds what it read when
// the word says so.
//
// THERE IS NO ADDRESS REGISTER.  A data address is the ALU's sum in the
// cycle it is made, base plus offset, and a word's second byte is the same
// sum with a carry in.  In the system that is the longest path, on to the
// SPRAMs' write enables.  The other address is the pc's: the pc, plus one if the
// byte on the bus was taken, or plus the displacement of a branch taken.  `d'
// holds that and is 0 in any other cycle, so the adder needs no mux.
//
// THE SHIFTER IS A FULL ONE, 16 places in a cycle, right; a left shift goes
// in and comes out reversed.  Reversed one way only is bitrev.  Doing it in
// passes would save some 40 cells, and cost about 5% of the speed.
//
// THE PRODUCT IS rtl/mul.sv's, two SB_MAC16s, and is OR'd into what is written.
// Their output registers are 0 but in the cycle after a word that asks for a
// half, so it needs no select, only a LUT a bit: 19 cells in all.
//
// THE VERDICT GOES INTO A FLOP, `t', and nothing else: a microcode branch, a
// taken branch's, or a carry in, which makes iseq, isset and ishi.  The
// longest path of the processor alone is the one to it, through the adder
// and the zero test.
//
// THE DEVICES see a word's load as one read.  mem_rld is with the first byte,
// and mem_2nd says the byte arriving is the same word's second, so that the
// system can answer it from the word it had for the first: a device that
// finished a byte between the two would otherwise show the old data and no
// longer busy.  A word's store at an even address likewise offers the whole
// word, both lanes, with its first byte, and its second byte again after it.
//
// EXCEPTIONS are routines, and the shadows are nothing but the words of
// memory at [cpu.io] shadow_sp on.  A guard's trap is taken at the next
// dispatch, never later, where rtl/cpu.sv's may be.
//
// THE CYCLE COUNTER'S BYTES each take the carry of the one below a cycle
// late, so that a load reading them a cycle apart reads one number.
//
// WHAT IT MEASURES, 2026-12-28, beside rtl/cpu.sv on the same tree; medians
// and best of sixteen seeds of tools/speed.mjs, and tests/fructusmark at equal
// clocks.  Each has two SB_MAC16s:
//
//                          this                     rtl/cpu.sv
//   alone                  522 cells, 8 RAMs        2904 cells, 8 RAMs
//                          27.98 MHz, best 29.4     30.13 MHz, best 31.0
//   --boot: 64 KB and      614 cells, 8 RAMs        2984 cells, 8 RAMs
//     rtl/spiboot.sv       27.88 MHz, best 28.9     29.79 MHz, best 30.6
//   in --system            2025 cells, 16 RAMs      4538 cells, 16 RAMs
//                          27.47 MHz, best 28.9     28.76 MHz, best 30.1
//   FructusMark -Os        71.3                     136.4
//     with -mno-mul        54.7                     99.9
// =============================================================================
`include "rtl/isa.svh"
module cpu (
    input  logic        clk,
    input  logic        rst,
    input  logic        boot,
    output logic [15:0] mem_addr,
    output logic        mem_whi,
    output logic        mem_rld,
    output logic        mem_2nd,
    input  logic [15:0] mem_rdata,
    output logic [15:0] mem_wdata,
    output logic [1:0]  mem_we,
`ifdef FRUCTUS_BLIT
    input  logic        blit,
    input  logic [15:0] mem_late,
    input  logic [15:0] mem_data,
`endif
    input  logic        irq,
    input  logic [2:0]  irqn,
    output logic        halted,
    output logic        trapped,
    output logic [15:0] result,
    output logic        retire,
    output logic [15:0] retire_pc
);
    // --- the microprogram -----------------------------------------------------
    wire [7:0] next;
    wire disp, brt, halt, trap, fetch, irl, dl, asel, data, we, hi, full;
    wire ah, a3, af, bh, b8, ch, cb, w3, w2, wlo, whi, lgc, c1, ct, ws, sh, srev, sleft, sfill, late, iel, pl, pu, ps;
    wire [2:0] cj, al;
    wire [5:0] br, wk;
    wire [9:0] bx;
    wire [1:0] op, mlo, mhi, cc;
    wire [3:0] ccl;
    wire  [8:0] uaddr;
    ucode u (.clk, .addr(uaddr), .next, .disp, .brt, .halt, .trap, .cj, .fetch, .irl, .dl, .asel, .data,
             .we, .hi, .full, .ah, .a3, .af, .al, .bh, .b8, .br, .bx, .ch, .cb, .w3, .wk, .w2,
             .wlo, .whi, .op, .lgc, .c1, .ct, .ws, .sh, .srev, .sleft, .sfill, .mlo, .mhi, .late,
             .cc, .ccl, .iel, .pl, .pu, .ps, .spare());

    logic t, ie, gq;
    logic [7:0] ir;
    wire  [7:0] d;
    logic op0;

    wire go   = disp & ~(brt & t);
    wire take = (go | halt) & (gq | (irq & ie));
    wire dispatch = go & ~take;

    // --- the byte on the bus ----------------------------------------------------
    logic lane;
    always_ff @(posedge clk) lane <= mem_addr[0];
    wire [7:0] cbyte; wire chit;
`ifdef FRUCTUS_BLIT
    logic lane2;
    always_ff @(posedge clk) lane2 <= lane;
    wire [7:0] mbyte = late ? (lane2 ? mem_late[15:8] : mem_late[7:0]) : (lane ? mem_rdata[15:8] : mem_rdata[7:0]);
    wire       bl = blit;
`else
    wire [7:0] mbyte = lane ? mem_rdata[15:8] : mem_rdata[7:0];
    wire       bl = 1'b0;
`endif
    wire [7:0] bus = mbyte;
    wire [7:0] dbus = chit ? cbyte : mbyte;      // a load's: the cycle counter's words too

    // --- the next word ------------------------------------------------------------
    wire [7:0] conds = {ie, ir[7:6], gq, boot, bl, t, 1'b0};
    wire       cond  = conds[cj];
    // 256 in reset and 511 for a take; else the opcode's or the next word.
    wire f1 = rst | take, f0 = ~rst & (take | go);
    assign uaddr = {f1 | ~f0, f1 ? {8{f0}} : f0 ? bus : next | {7'd0, cond}};

    always_ff @(posedge clk) begin
        if (irl) ir <= bus;
        if (go) op0 <= bus[0];
        if (rst) ie <= 1'b0; else if (iel) ie <= sum[0];
        gq <= ~rst & ~iel & (gq | ghit);
        t  <= taken;
    end

    // THE DISPLACEMENT, or 0 in every cycle but the one after a branch taken.
    // Its flops are cells by name, with the AND in the LUT in front of each:
    // left to itself yosys makes it a synchronous reset, whose routing was
    // five of the critical path's 38 ns.
    wire [7:0] dn = bus & {8{dl & taken}};
`ifdef SYNTHESIS
    SB_DFF dff [7:0] (.C(clk), .D(dn), .Q(d));
`else
    logic [7:0] dq;
    always_ff @(posedge clk) dq <= dn;
    assign d = dq;
`endif

    // --- the register file ----------------------------------------------------------
    (* ram_style = "block", no_rw_check *) logic [15:0] RA [0:15];
    (* ram_style = "block", no_rw_check *) logic [15:0] RC [0:15];
    initial for (int i = 0; i < 16; i++) begin RA[i] = 16'd0; RC[i] = 16'd0; end
    wire  [15:0] w;
    logic [15:0] a, bq, c;
    wire   [3:0] an, cn, wn;
    wire   [8:0] bn;
    wire   [2:0] top = {ir[7:6], op0};
    wire   [4:0] line = {irqn, 2'b00};
    genvar i;
    generate
        for (i = 0; i < 3; i = i + 1) begin : g3
            assign an[i] = af ? (al[i] ? bus[3 + i] : bus[i]) : al[i];
            assign wn[i] = (wk[2*i + 1] ? (wk[2*i] ? ir[3 + i] : ir[i]) : wk[2*i]) | (w2 & top[i]);
            assign cn[i] = cb ? bus[i] : wn[i];
            assign bn[5 + i] = br[2*i + 1] ? bus[i] : br[2*i];
        end
        for (i = 0; i < 5; i = i + 1) begin : g5
            assign bn[i] = bx[2*i + 1] ? (bx[2*i] ? line[i] : bus[3 + i]) : bx[2*i];
        end
    endgenerate
    assign an[3] = a3, wn[3] = w3, cn[3] = w3 & ~cb, bn[8] = b8;
    always_ff @(posedge clk) begin
        if (~ah) a <= RA[an];
        if (~ch) c <= RC[cn];
        if (wlo) begin RA[wn][7:0]  <= w[7:0];  RC[wn][7:0]  <= w[7:0];  end
        if (whi) begin RA[wn][15:8] <= w[15:8]; RC[wn][15:8] <= w[15:8]; end
    end
    bfile bf (.clk, .re(~bh), .ra(bn), .q(bq), .we({whi, wlo}), .wr(wn), .d(w));
    // imm10's low two bits are byte 1's top two.
    logic i10;
    always_ff @(posedge clk) if (~bh) i10 <= b8;
    wire [15:0] b = {bq[15:2], bq[1:0] | (ir[7:6] & {2{i10}})};

    // --- the ALU --------------------------------------------------------------------
    logic [15:0] l;
    always_comb case (op)
        2'd0: l = a;
        2'd1: l = ~a;
        2'd2: l = b & ~a;
        2'd3: l = a & ~b;
    endcase
    wire        cin = c1 | (ct & t);
    wire [16:0] add = {1'b0, b} + {1'b0, l} + {16'd0, cin};
    wire [15:0] sum = lgc ? b ^ l : add[15:0];
    wire        co  = add[16];

    // --- the shifter ------------------------------------------------------------------
    function automatic [15:0] flip(input [15:0] x);
        flip = {x[0], x[1], x[2], x[3], x[4], x[5], x[6], x[7], x[8], x[9], x[10], x[11], x[12], x[13], x[14], x[15]};
    endfunction
    wire        fill = sfill & a[15];
    wire [15:0] s0 = srev ? flip(a) : a;
    wire [15:0] s1 = b[0] ? {fill, s0[15:1]} : s0;
    wire [15:0] s2 = b[1] ? {{2{fill}}, s1[15:2]} : s1;
    wire [15:0] s4 = b[2] ? {{4{fill}}, s2[15:4]} : s2;
    wire [15:0] s8 = b[3] ? {{8{fill}}, s4[15:8]} : s4;
    wire [15:0] sr = {16{sh}} & (sleft ? flip(s8) : s8);

    // --- what is written ----------------------------------------------------------------
    logic [15:0] pc;
    wire  [15:0] m = {(mhi[0] ? dbus : 8'd0) | (mhi[1] ? pc[15:8] : 8'd0),
                      (mlo[0] ? dbus : 8'd0) | (mlo[1] ? pc[7:0]  : 8'd0)};
    wire  [15:0] prod;               // 0 but in the cycle after a word with pl, pu or ps
    mul mu (.clk, .a, .b, .z({~ps, ~pu, ~pl}), .p(prod));
    assign w = ws ? sum : sr | m | prod;

    // --- the verdict --------------------------------------------------------------------
    wire [3:0] tab;
    condtab ctab (.k(ir[7:3]), .tab);
    wire [3:0] cnd  = cc[1] ? ccl : cc[0] ? tab : {1'b0, ir[2:0]};
    wire       z    = ~|sum;
    wire       ov   = (b[15] ^ a[15]) & (b[15] ^ sum[15]);
    wire       ord  = cnd[0] ? ~co : sum[15] ^ ov;
    wire       base = cnd[2] ? (cnd[1] ? ov : z) : (ord | (cnd[1] & z));
    wire       taken = base ^ (cnd[2] & cnd[0]) ^ cnd[3];

    // --- the pc and the address ----------------------------------------------------------
    wire [15:0] pcn = pc + {{8{d[7]}}, d} + {15'd0, fetch | dispatch};
    assign mem_addr = asel ? sum : pcn;
    always_ff @(posedge clk) if (rst) pc <= 16'd0; else if (~data) pc <= mem_addr;
    assign mem_we   = {we & (mem_addr[0] | full), we & ~mem_addr[0]} & {2{~rst}};
    assign mem_whi  = mem_addr[15];
    assign mem_wdata = {(hi | (full & ~mem_addr[0])) ? c[15:8] : c[7:0], hi ? c[15:8] : c[7:0]};
    // A load's first byte, or its only one, is a read to a device, which has
    // the whole word on the bus; its second, at A + B + 1, is no other access
    // if it is the same word's.
    logic r1, r2;
    always_ff @(posedge clk) begin r1 <= data & ~we & ~c1; r2 <= data & c1; end
    assign mem_rld = r1, mem_2nd = r2 & lane;
    wire ghit = data & mem_addr[15:8] == `FRUCTUS_IO_PAGE & (mem_addr[7:4] == 4'h0 | mem_addr[7:4] == 4'hf);

    // --- the cycle counter ------------------------------------------------------------------
    // Each byte takes its carry a cycle late, so that a load, whose bytes are
    // a cycle apart, reads one count.
    logic [31:0] cycles; logic [2:0] cy;
    always_ff @(posedge clk)
        if (rst) begin cycles <= 32'd0; cy <= 3'd0; end
        else begin
            {cy[0], cycles[7:0]}   <= {1'b0, cycles[7:0]}   + 9'd1;
            {cy[1], cycles[15:8]}  <= {1'b0, cycles[15:8]}  + {8'd0, cy[0]};
            {cy[2], cycles[23:16]} <= {1'b0, cycles[23:16]} + {8'd0, cy[1]};
            cycles[31:24]          <= cycles[31:24]         + {7'd0, cy[2]};
        end
    localparam [15:0] CYC = `FRUCTUS_IO_CYCLES;
    logic ch1; logic [1:0] cs1;
    always_ff @(posedge clk) begin ch1 <= data & mem_addr[15:2] == CYC[15:2]; cs1 <= mem_addr[1:0]; end
`ifdef FRUCTUS_BLIT
    logic ch2; logic [1:0] cs2;
    always_ff @(posedge clk) begin ch2 <= ch1; cs2 <= cs1; end
    assign chit = late ? ch2 : ch1;
    wire [1:0] cs = late ? cs2 : cs1;
`else
    assign chit = ch1;
    wire [1:0] cs = cs1;
`endif
    assign cbyte = cycles[8*cs +: 8];

    assign halted = halt, trapped = trap, result = w;
    assign retire = dispatch, retire_pc = pc;
endmodule
