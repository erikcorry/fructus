// =============================================================================
// alu.sv - the ALU
// =============================================================================
//
// WRITTEN BY HAND, as rtl/cpu.sv is.  The operation codes are
// tools/control.js's, so tools/predecode-rows.js's rows mean the same thing
// here.  The SB_MAC16s, rtl/mul.sv, deliver a cycle late: their product is
// op 14 - mul's low half, or mulhu's or mulhs's high half - and rtl/cpu.sv
// holds the instruction in the ALU stage a second cycle, as it does clz and
// popcount, so the second writes the right product.
//
// clz AND popcount ARE THE UNARY CODE, with `two` set, and take two cycles
// here: the first half's result goes into a flop of the ALU's own, q, and the
// second half works on q and reaches the result through the unary arm.  The
// first cycle's result is wrong - q from the cycle before - and rtl/cpu.sv
// holds the instruction a second cycle, whose result is right:
//
//     popcount  half1  each nibble's count, 0 to 4, in that nibble
//               half2  the four nibbles added
//     clz       half1  {z, z ? lhs[7:0] : lhs[15:8]}, z = the top byte is 0
//               half2  (q[8] ? 8 : 0) + the leading zeros of q[7:0], 8 for 0
//
// CODE 13 IS THE MEMORY SEQUENCER'S WORD, which is how a load's bytes and a
// block move's pointer reach the register file: through the ALU's result, as
// the byte-serial core's loads did through its pass-through, so the register
// file's write port has no second source in front of it.
//
// The fast unary operations are selected as the byte-serial core selected
// them - by bits 2:1 of the right-hand operand, which for a unary
// instruction is the imm3 value its encoding carries.  No separate select:
// rhs is a flop, and for a unary instruction it always holds that value.
// =============================================================================

// The unary select, from isa/fructus.toml.
`include "rtl/isa.svh"

module alu (
    input  logic        clk,
    input  logic [15:0] lhs,
    input  logic [15:0] rhs,
    input  logic [3:0]  op,
    input  logic [2:0]  lsel,    // with op 4: which of the fast group - flops of their own
    input  logic        two,     // with the unary code: clz or popcount, from q
    input  logic [15:0] prod,    // the SB_MAC16s' product, op 14: mul, mulhu, mulhs, held until it is right
    input  logic [15:0] mdata,   // the memory sequencer's word: what a load or a
                                 // block move's pointer writes: the fast group's member 5
    output logic [15:0] y,
    output logic [15:0] sum      // the adder alone, ahead of the result mux: a
                                 // load's first address, for the address pins
);

    // TWO ADDERS, NOT ONE THAT INVERTS FOR rsb.  Measured with the fast group
    // below, over 32 seeds: 31.29 MHz against 30.12 for one adder, and the ALU
    // loop left the critical paths altogether.  A load's first address is add.
    wire [15:0] addv = lhs + rhs;
    // rsb's subtractor is a bit wider for ishi, whose answer is its borrow.
    wire [16:0] rsbw = {1'b0, rhs} - {1'b0, lhs};
    wire [15:0] rsbv = rsbw[15:0];
    assign      sum  = addv;
    wire [15:0] xorv = lhs ^ rhs;
    wire [15:0] andv = lhs & rhs;
    wire [15:0] hiv  = {rhs[7:0], lhs[7:0]};
    wire [3:0]  amt  = rhs[3:0];

    // --- the fast unary pair, as the byte-serial core had them -------------------
    wire [15:0] a   = lhs;
    wire [15:0] sxt = {{8{a[7]}}, a[7:0]};
    wire [15:0] rev = { a[0],  a[1],  a[2],  a[3],  a[4],  a[5],  a[6],  a[7],
                        a[8],  a[9],  a[10], a[11], a[12], a[13], a[14], a[15] };
    // Which of rhs[2:1] chooses which is the spec's: tools/gen-isa.js.
    wire [1:0]  sel = rhs[2:1];
    wire [15:0] unf = `FRUCTUS_UNARY_FAST(sel, rev, sxt);

    // --- clz and popcount, a half a cycle ---------------------------------------
    function automatic [3:0] cnt4(input [3:0] n);
        cnt4 = {3'd0, n[0]} + {3'd0, n[1]} + {3'd0, n[2]} + {3'd0, n[3]};
    endfunction
    function automatic [3:0] clz8(input [7:0] b);
        clz8 = b[7] ? 4'd0 : b[6] ? 4'd1 : b[5] ? 4'd2 : b[4] ? 4'd3
             : b[3] ? 4'd4 : b[2] ? 4'd5 : b[1] ? 4'd6 : b[0] ? 4'd7 : 4'd8;
    endfunction
    wire        popsel = `FRUCTUS_UNARY_POP(sel);
    wire        ztop   = ~|lhs[15:8];
    wire [15:0] half1  = popsel ? {cnt4(lhs[15:12]), cnt4(lhs[11:8]), cnt4(lhs[7:4]), cnt4(lhs[3:0])}
                                : {7'd0, ztop, ztop ? lhs[7:0] : lhs[15:8]};
    logic [16:0] q;                   // {popcount, half1} of the cycle before
    always_ff @(posedge clk) q <= {popsel, half1};
    wire [4:0]  c8     = {1'b0, clz8(q[7:0])};
    wire [15:0] half2  = q[16] ? {11'd0, {2'd0, q[2:0]} + {2'd0, q[6:4]} + {2'd0, q[10:8]} + {2'd0, q[14:12]}}
                               : {11'd0, q[8] ? c8 + 5'd8 : c8};

    // THE FAST GROUP IS ONE ARM OF THE RESULT MUX.  Eight results that need
    // little or no logic - xor, or, and, the pass-through, movhi, the
    // sequencer's word, iseq and isset - are chosen by lsel, three flops of
    // their own set from rtl/classify.sv's `lsel` column, and the result mux
    // sees them as op 4: seven arms, where there were thirteen.
    logic [15:0] logv;
    always_comb case (lsel)
        3'd0: logv = xorv;
        3'd1: logv = lhs | rhs;
        3'd2: logv = andv;
        3'd3: logv = rhs;
        3'd4: logv = hiv;
        3'd5: logv = mdata;
        3'd6: logv = {15'd0, ~|xorv};
        3'd7: logv = {15'd0, |andv};
    endcase

    always_comb case (op)
        4'd0:       y = addv;
        // ishi IS op 1 WITH lsel[0] SET: the borrow, lhs > rhs, as 0 or 1.
        // lsel is a flop, so the select is settled before the carry chain
        // is.  An arm of its own, at the top of that chain, made the chain
        // every seed's critical path: 29.05 MHz against 30.07 like this.
        4'd1:       y = lsel[0] ? {15'd0, rsbw[16]} : rsbv;
        4'd4:       y = logv;
        4'd8:       y = lhs << amt;
        4'd9:       y = lhs >> amt;
        4'd11:      y = $signed(lhs) >>> amt;
        4'd12:      y = two ? half2 : unf;
        4'd14:      y = prod;
        // Capital X: no row that writes its result has these codes - the
        // fast group's are folded into 4.  tests/dontcare-check.mjs.
        default:    y = 16'hXXXX;
    endcase

endmodule
