// =============================================================================
// mul.sv - a 16 x 16 product, either half, a cycle late
// =============================================================================
//
// WRITTEN BY HAND, and used by both processors.  It takes two of the
// UP5K's eight SB_MAC16s.
//
// THE SB_MAC16s MULTIPLY a BY b EVERY CYCLE into their own output registers,
// so the product is there a cycle after its operands.  In rtl/cpu.sv those
// are aq and bq in a mul's first ALU cycle, and the product goes through the
// result mux's op 14 in its second; the first writes a wrong one.  In
// rtl/micro/cpu.sv they are the register file's ports, and the next word
// writes the product.
//
// Their inputs in rtl/cpu.sv are the operand flops themselves, with nothing
// between: a bare wire from a flop is all that pulls toward the DSP's column,
// which is how it avoids what yosys's -dsp did to the byte-serial core's
// alu.sv - copy the flops in front of it into the DSP and drag their logic
// after them.  So they are instantiated, and nothing passes -dsp.
//
// mul, mulhu AND mulhs ARE ONE OPERATION HERE, and no mux chooses between
// their results.  Each output register is the DSP's accumulator, loading
// product + C (or D), with C and D tied to zero - and its OLOAD pin, which
// loads C or D instead, makes it zero.  `z' has one bit for each of the
// three halves, the low, the unsigned high and the signed high, and a 1
// zeroes it: rtl/classify.sv's lsel, a flop set with the operands, or the
// microcode's pl, pu and ps, inverted.  Two are always set, so the product is
// the three OR'd - one LUT level, where choosing would be two.  The
// microcoded core sets all three when no product is wanted, and ORs p with
// what else it may write.  The signed high half is a second SB_MAC16's, configured
// signed: the sign is a parameter, not a pin.
module mul (
    input  logic        clk,
    input  logic [15:0] a,
    input  logic [15:0] b,
    input  logic [2:0]  z,       // zero {signed high, unsigned high, low}
    output logic [15:0] p        // the half z kept, of the last edge's operands
);

    logic [15:0] lo, hu, hs;
    assign p = lo | hu | hs;

    // The DSPs themselves for synthesis, and for tests/cpu-check.mjs's pass
    // against yosys's model of them, which checks these parameters; plain
    // registered multiplies otherwise.
`ifdef SYNTHESIS
 `define CPU_MAC
`endif
`ifdef CPU_CELLS
 `define CPU_MAC
`endif
`ifdef CPU_MAC
    // Each 16-bit half through its adder, plus C or D - zero - and into the
    // output register: OUTPUT_SELECT 01.  The adders take no carry from each
    // other, and no pipeline register sits before them, so the product is the
    // operands' of the edge that loads it.
    wire [31:0] ou, os;
    SB_MAC16 #(
        .A_REG(1'b0), .B_REG(1'b0), .C_REG(1'b0), .D_REG(1'b0),
        .TOP_8x8_MULT_REG(1'b0), .BOT_8x8_MULT_REG(1'b0),
        .PIPELINE_16x16_MULT_REG1(1'b0), .PIPELINE_16x16_MULT_REG2(1'b0),
        .TOPOUTPUT_SELECT(2'b01), .BOTOUTPUT_SELECT(2'b01),
        .TOPADDSUB_LOWERINPUT(2'b10), .TOPADDSUB_UPPERINPUT(1'b1), .TOPADDSUB_CARRYSELECT(2'b00),
        .BOTADDSUB_LOWERINPUT(2'b10), .BOTADDSUB_UPPERINPUT(1'b1), .BOTADDSUB_CARRYSELECT(2'b00),
        .MODE_8x8(1'b0), .A_SIGNED(1'b0), .B_SIGNED(1'b0)
    ) macu (
        .CLK(clk), .CE(1'b1), .A(a), .B(b), .C(16'd0), .D(16'd0),
        .AHOLD(1'b0), .BHOLD(1'b0), .CHOLD(1'b0), .DHOLD(1'b0),
        .IRSTTOP(1'b0), .IRSTBOT(1'b0), .ORSTTOP(1'b0), .ORSTBOT(1'b0),
        .OLOADTOP(z[1]), .OLOADBOT(z[0]), .ADDSUBTOP(1'b0), .ADDSUBBOT(1'b0),
        .OHOLDTOP(1'b0), .OHOLDBOT(1'b0), .CI(1'b0), .ACCUMCI(1'b0), .SIGNEXTIN(1'b0),
        .O(ou), .CO(), .ACCUMCO(), .SIGNEXTOUT()
    );
    // The same, signed, for its high half alone; its low half would be macu's.
    SB_MAC16 #(
        .A_REG(1'b0), .B_REG(1'b0), .C_REG(1'b0), .D_REG(1'b0),
        .TOP_8x8_MULT_REG(1'b0), .BOT_8x8_MULT_REG(1'b0),
        .PIPELINE_16x16_MULT_REG1(1'b0), .PIPELINE_16x16_MULT_REG2(1'b0),
        .TOPOUTPUT_SELECT(2'b01), .BOTOUTPUT_SELECT(2'b01),
        .TOPADDSUB_LOWERINPUT(2'b10), .TOPADDSUB_UPPERINPUT(1'b1), .TOPADDSUB_CARRYSELECT(2'b00),
        .BOTADDSUB_LOWERINPUT(2'b10), .BOTADDSUB_UPPERINPUT(1'b1), .BOTADDSUB_CARRYSELECT(2'b00),
        .MODE_8x8(1'b0), .A_SIGNED(1'b1), .B_SIGNED(1'b1)
    ) macs (
        .CLK(clk), .CE(1'b1), .A(a), .B(b), .C(16'd0), .D(16'd0),
        .AHOLD(1'b0), .BHOLD(1'b0), .CHOLD(1'b0), .DHOLD(1'b0),
        .IRSTTOP(1'b0), .IRSTBOT(1'b0), .ORSTTOP(1'b0), .ORSTBOT(1'b0),
        .OLOADTOP(z[2]), .OLOADBOT(1'b1), .ADDSUBTOP(1'b0), .ADDSUBBOT(1'b0),
        .OHOLDTOP(1'b0), .OHOLDBOT(1'b0), .CI(1'b0), .ACCUMCI(1'b0), .SIGNEXTIN(1'b0),
        .O(os), .CO(), .ACCUMCO(), .SIGNEXTOUT()
    );
    assign lo = ou[15:0];
    assign hu = ou[31:16];
    assign hs = os[31:16];
`else
    wire [31:0] pu = a * b;
    wire [31:0] ps = $signed(a) * $signed(b);
    always_ff @(posedge clk) begin
        lo <= z[0] ? 16'd0 : pu[15:0];
        hu <= z[1] ? 16'd0 : pu[31:16];
        hs <= z[2] ? 16'd0 : ps[31:16];
    end
`endif

endmodule
