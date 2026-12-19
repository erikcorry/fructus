// =============================================================================
// decimate.sv - the sound engine's 192 kHz down to HDMI's 48 kHz
// =============================================================================
//
// Hand written; the coefficients are tools/gen-audio.js's, rtl/audio-fir.hex.
// See ideas/hdmi-audio.md, "The decimation filter".
//
// A 45-TAP FIR, ONE OUTPUT FOR EVERY FOUR INPUTS.  Clean to 16 kHz, 60 dB down
// from 32 kHz: what lies between 24 and 32 kHz folds into 16 - 24 and stays
// above the passband.  The TV can't filter what we alias; only this can.
//
// ONE BLOCK RAM HOLDS BOTH the history, a ring of 64 at 0 - 63, and the
// coefficients from 64, in an order that matches the ring's (below).  Its one read port alternates: a coefficient into the
// SB_MAC16's A register, then the sample into its B register, then the
// product into the accumulator.  So a run is 2 x 45 reads, some 95 clocks, and
// the four inputs that start the next one take 525: nothing waits on it.
//
// Q1.15 by Q1.15 into Q2.30; the output is Q1.15, saturated, held from
// `ready' until `ack'.  The next run starts some 430 clocks after a result,
// which rtl/video/island.sv takes within a line's blanking.
// =============================================================================

module decimate #(parameter int TAPS = 45) (
    input  logic        clk,
    input  logic        in_we,       // a sample at 192 kHz
    input  logic [15:0] in,          // signed
    output logic [15:0] out,         // signed, 48 kHz
    output logic        ready,
    input  logic        ack
);

    (* no_rw_check *) logic [15:0] mem [0:255];
    initial $readmemh("rtl/audio-fir.hex", mem);
    logic [5:0] wp = 6'd0;           // the next write
    always_ff @(posedge clk)
        if (in_we) begin
            mem[{2'b00, wp}] <= in;
            wp <= wp + 6'd1;
        end

    // --- the run: k even reads coefficient k/2, k odd sample k/2 back ----------
    wire start = in_we && wp[1:0] == 2'd3;
    logic run = 1'b0;
    logic [6:0] k = 7'd0;
    logic [3:0] newest = 4'd0;        // the newest sample's group of four
    always_ff @(posedge clk)
        if (start) begin
            run <= 1'b1;
            k <= 7'd0;
            newest <= wp[5:2];
        end else if (run) begin
            k <= k + 7'd1;
            if (k == 7'(2 * TAPS - 1)) run <= 1'b0;
        end
    // The newest sample ends a group of four, wp 3 mod 4, so sample j back is
    // at {newest - j[5:2], ~j[1:0]}, never borrowing from the low two bits.
    // The coefficients are laid out to match (tools/gen-audio.js): h[j] at
    // 64 + {j[5:2], ~j[1:0]}.  So the two addresses share their low bits, and
    // only the top four are subtracted and chosen between.
    wire [5:0] j = k[6:1];
    wire [7:0] raddr = {1'b0, !k[0], k[0] ? newest - j[5:2] : j[5:2], ~j[1:0]};
    logic [15:0] rd;
    always_ff @(posedge clk) rd <= mem[raddr];
`ifndef SYNTHESIS
    initial rd = 16'd0;
`endif

    // A word arrives a cycle after its read; the product of A and B is summed
    // the cycle after B takes its sample.  The accumulator is cleared, through
    // its reset from a flop, in the cycle after the start.
    logic v1 = 1'b0, odd1 = 1'b0, v2 = 1'b0, last1 = 1'b0, last2 = 1'b0, clr = 1'b0;
    always_ff @(posedge clk) begin
        v1 <= run; odd1 <= k[0];
        last1 <= run && k == 7'(2 * TAPS - 1);
        v2 <= v1 && odd1; last2 <= last1;
        clr <= start;
        // A result not taken by the next start is lost, not read as it clears.
        if (last2) ready <= 1'b1;
        else if (ack || start) ready <= 1'b0;
    end
    initial ready = 1'b0;

    wire [31:0] o;
    SB_MAC16 #(
        .A_REG(1'b1), .B_REG(1'b1), .C_REG(1'b0), .D_REG(1'b0),
        .TOP_8x8_MULT_REG(1'b0), .BOT_8x8_MULT_REG(1'b0),
        .PIPELINE_16x16_MULT_REG1(1'b0), .PIPELINE_16x16_MULT_REG2(1'b0),
        .TOPOUTPUT_SELECT(2'b01), .BOTOUTPUT_SELECT(2'b01),
        .TOPADDSUB_LOWERINPUT(2'b10), .TOPADDSUB_UPPERINPUT(1'b0), .TOPADDSUB_CARRYSELECT(2'b11),
        .BOTADDSUB_LOWERINPUT(2'b10), .BOTADDSUB_UPPERINPUT(1'b0), .BOTADDSUB_CARRYSELECT(2'b00),
        .MODE_8x8(1'b0), .A_SIGNED(1'b1), .B_SIGNED(1'b1)
    ) mac (
        .CLK(clk), .CE(1'b1), .A(rd), .B(rd), .C(16'd0), .D(16'd0),
        .AHOLD(!(v1 && !odd1)), .BHOLD(!(v1 && odd1)), .CHOLD(1'b0), .DHOLD(1'b0),
        .IRSTTOP(1'b0), .IRSTBOT(1'b0), .ORSTTOP(clr), .ORSTBOT(clr),
        .OLOADTOP(1'b0), .OLOADBOT(1'b0), .ADDSUBTOP(1'b0), .ADDSUBBOT(1'b0),
        .OHOLDTOP(!v2), .OHOLDBOT(!v2),
        .CI(1'b0), .ACCUMCI(1'b0), .SIGNEXTIN(1'b0),
        .O(o), .CO(), .ACCUMCO(), .SIGNEXTOUT()
    );
    assign out = o[31] != o[30] ? {o[31], {15{!o[31]}}} : o[30:15];

endmodule
