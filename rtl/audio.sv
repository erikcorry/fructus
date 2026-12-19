// =============================================================================
// audio.sv - a SID-like sound engine: three voices, envelopes, a filter, a DAC
// =============================================================================
//
// A PROTOTYPE, to measure what ideas/sid.md's engine costs; not yet in any
// build.  tools/gen-audio.js writes its program, rtl/audio-step.hex, and the
// tables beside it.
//
// ONE MULTIPLY-ACCUMULATE, A PROGRAM, AND BLOCK RAMS FOR EVERYTHING ELSE.  An
// SB_MAC16, `mac', does every sum and product: acc = C:D (a load), or acc +/-
// A * B.  Its operands are wired straight from block RAM outputs, so choosing
// one is choosing an address, and the addresses come from the program:
//
//     A  the wave flop `w': a regs word, a state word, a sine, or noise
//     B  state port 2's high half
//     C:D  state port 1, both halves
//
// and its output register is written back to the state, every bit of it.  So
// the logic here is the wave former and a few flops of control.
//
// THE PROGRAM is 128 steps, one a clock, so one sample is 128 clocks: 196.7
// kHz at 25.175 MHz.  Each row of rtl/audio-step.hex holds the fields of three
// stages: the addresses a step reads with, its operation a cycle later as the
// words arrive, and its write a cycle after that, when the accumulator holds
// the result.  The generator puts each field in the row of the cycle it acts
// in, so nothing here delays a control bit.
//
// THE NUMBERS.  A state word is 32 bits, Q1.31, read back by B as its high
// half, Q1.15.  A is Q0.16: a product adds A/65536 times B, so A's range is
// -0.5 .. 0.5 and two steps make a gain of one.
//
// PACE, FOR HDMI: FOUR SAMPLES IN 525 CLOCKS.  At HDMI's 25.2 MHz one 48 kHz
// sample is 525 clocks, 4 x 128 + 13, so after every fourth sample the step
// waits 13 clocks at row 126, which only holds (tools/gen-audio.js checks).
// The samples come out at exactly 192 kHz in the engine's own time, as a
// voice's phase steps once a sample, not once a clock: the pause distorts
// nothing.  A frequency word plays 192 / 196.875 as high as without, 2.5% flat
// (ideas/hdmi-audio.md).  `pcm' and `pcm_we' give each sample to
// rtl/decimate.sv.  DAC = 0 leaves out the sigma-delta and its SB_MAC16.
// =============================================================================
module audio #(parameter bit PACE = 1'b0, parameter bit DAC = 1'b1)
             (input  logic clk,
              input  logic wr,              // the processor writes a register
              input  logic [4:0] wr_addr,   // its word, 0x0440 + 2 * wr_addr
              input  logic [15:0] wr_data,
              output logic [15:0] pcm,      // a sample, signed, while pcm_we
              output logic pcm_we,
              output logic audio_out);      // the sigma-delta bitstream

    // --- the program ---------------------------------------------------------
    logic [6:0] step = 7'd0;
    logic [3:0] pause = 4'd0;
    logic [1:0] runs = 2'd0;
    always_ff @(posedge clk)
        if (PACE && pause != 4'd0)
            pause <= pause - 4'd1;
        else begin
            step <= step + 7'd1;
            if (PACE && step == 7'd125) begin
                runs <= runs + 2'd1;
                if (runs == 2'd3) pause <= 4'd13;
            end
        end
    logic [47:0] rom [0:127];
    initial $readmemh("rtl/audio-step.hex", rom);
    logic [47:0] c;
    always_ff @(posedge clk) c <= rom[step];

    // Addressing, for the words that arrive next cycle.
    wire [5:0] c_raddr = c[5:0], c_s1 = c[11:6], c_s2 = c[17:12];
    wire c_env = c[18], c_syncrst = c[19];
    // The operation, on the words arriving now.
    wire c_load = c[20], c_sub = c[21], c_hold = c[22];
    wire [3:0] c_gate = c[26:23];
    wire c_wl = c[27], c_wtri = c[28], c_wnoise = c[29], c_sine = c[30];
    wire c_ctl = c[31]; wire [1:0] c_voice = c[33:32];
    wire c_pload = c[34], c_dac = c[35];
    // The write, of the accumulator.
    wire [5:0] c_waddr = c[41:36];
    wire c_we = c[42]; wire [1:0] c_wcond = c[44:43];
    wire c_pwr = c[45], c_eupd = c[46], c_frame = c[47];

    // --- the voice being worked on: its control word and its envelope --------
    // ctl: 0 gate, 1 sync, 2 SID ring, 3 true ring, 4 saw, 5 triangle,
    // 6 pulse, 7 noise, 8 sine, 9 through the filter.
    logic [9:0] ctl = 10'd0;
    logic [1:0] v = 2'd0;
    logic [2:0] att = 3'd0, gp = 3'd0;   // in attack; the gate last tick
    wire a_v = att[v], gp_v = gp[v];
    // 0 attack, 1 decay or sustain, 2 release: the offset of its rate.
    wire [1:0] mode = !ctl[0] ? 2'd2 : a_v ? 2'd0 : 2'd1;

    // --- the memories -------------------------------------------------------
    logic [15:0] r;                         // regs, the processor's words
    logic [15:0] s1h, s1l, s2h;             // state ports 1 and 2
    // A read of the word being written in the same cycle is undefined; the
    // program never does it (tools/gen-audio.js checks), so yosys needn't
    // build logic to make it read the old word.
    (* no_rw_check *) logic [15:0] regs [0:63];
    (* no_rw_check *) logic [15:0] st1h [0:63];
    (* no_rw_check *) logic [15:0] st1l [0:63];
    (* no_rw_check *) logic [15:0] st2h [0:63];
    initial begin
        $readmemh("rtl/audio-regs.hex", regs);
        $readmemh("rtl/audio-state-hi.hex", st1h);
        $readmemh("rtl/audio-state-lo.hex", st1l);
        $readmemh("rtl/audio-state-hi.hex", st2h);
    end
    wire [31:0] o;                          // the accumulator
    logic we_s;
    always_ff @(posedge clk) begin
        if (wr) regs[{1'b1, wr_addr}] <= wr_data;
        r <= regs[c_raddr | {4'd0, c_env ? mode : 2'd0}];
    end
    always_ff @(posedge clk) begin
        if (we_s) begin st1h[c_waddr] <= o[31:16]; st1l[c_waddr] <= o[15:0]; end
        s1h <= st1h[c_s1]; s1l <= st1l[c_s1];
    end
    always_ff @(posedge clk) begin
        if (we_s) st2h[c_waddr] <= o[31:16];
        s2h <= st2h[c_s2];
    end
    // The sine, a whole cycle of 256, in one block RAM.  A step that doesn't
    // want it gets zeros by clearing `sine_q', not by reading a half of zeros,
    // which took a block RAM of its own: the AND fits the wave former's LUTs.
    logic [15:0] sine [0:255];
    initial $readmemh("rtl/audio-sine.hex", sine);
    logic [15:0] t;
    logic sine_q = 1'b0;
    always_ff @(posedge clk) begin t <= sine[s1h[15:8]]; sine_q <= c_sine; end
`ifndef SYNTHESIS
    // A block RAM's output starts at 0; iverilog's would start unknown.
    initial begin c = 48'd0; r = 16'd0; s1h = 16'd0; s1l = 16'd0; s2h = 16'd0; t = 16'd0; end
`endif

    // --- noise, one register shared by the voices ---------------------------
    // Advanced by each voice's noise clock, phase bit 27 rising; a voice
    // samples it then, into its own state word.
    logic [16:0] lfsr = 17'd0;
    logic old27 = 1'b0, old31 = 1'b0, ev = 1'b0, syncf = 1'b0;
    wire rise27 = o[27] & ~old27;
    always_ff @(posedge clk) begin
        if (c_pload) begin old27 <= s1h[11]; old31 <= s1h[15]; end
        if (c_pwr) begin ev <= rise27; syncf <= o[31] & ~old31; end
        if (c_pwr && rise27) lfsr <= {lfsr[15:0], ~(lfsr[16] ^ lfsr[13])};
    end

    // --- the wave former: A's flop --------------------------------------------
    // The OR of four sources, the program reading zeros from those it doesn't
    // want: regs, the sine, state port 1 as is or as a triangle, and noise.
    // The triangle's fold is the phase's top bit, or that XOR the voice
    // before's for the SID's ring.
    wire m = s1h[15] ^ (ctl[2] & old31);
    wire [15:0] tri_w = {~(s1h[14] ^ m), s1h[13:0] ^ {14{m}}, m};
    wire [15:0] pt = c_wtri ? tri_w : s1h;
    logic [15:0] w = 16'd0;
    always_ff @(posedge clk)
        if (c_wl) w <= r | (t & {16{sine_q}}) | pt | {{8{c_wnoise}} & lfsr[16:9], 8'd0};

    // --- the operation's condition ---------------------------------------------
    logic cond;
    always_comb
        case (c_gate)
            4'd1:  cond = ctl[4];
            4'd2:  cond = ctl[5];
            4'd3:  cond = ctl[6];
            4'd4:  cond = ctl[7];
            4'd5:  cond = ctl[8];
            4'd6:  cond = ctl[3];
            4'd7:  cond = ~ctl[3];
            4'd8:  cond = ctl[9];
            4'd9:  cond = ~ctl[9];
            4'd10: cond = mode == 2'd0;
            4'd11: cond = mode == 2'd1;
            4'd12: cond = mode != 2'd0;
            default: cond = 1'b1;
        endcase

    // --- envelopes, a tick every 32 samples ------------------------------------
    logic [4:0] frames = 5'd0;
    always_ff @(posedge clk) if (c_frame) frames <= frames + 5'd1;
    wire tick = frames == 5'd0;
    always_ff @(posedge clk) begin
        if (c_ctl) begin ctl <= r[9:0]; v <= c_voice; end
        if (c_eupd && tick) begin
            gp[v]  <= ctl[0];
            att[v] <= ctl[0] & (~gp_v | (a_v & ~o[30]));
        end
    end
    always_comb
        case (c_wcond)
            2'd1:    we_s = c_we & ev;
            2'd2:    we_s = c_we & tick;
            default: we_s = c_we;
        endcase

    // A voice's phase starts again from 0 when the voice before's top bit
    // rises, if its sync bit is set: the accumulator's reset, from a flop.
    logic rst_acc = 1'b0;
    always_ff @(posedge clk) rst_acc <= c_syncrst & syncf & ctl[1];

    // --- the multiply-accumulate -----------------------------------------------
    SB_MAC16 #(
        .A_REG(1'b0), .B_REG(1'b0), .C_REG(1'b0), .D_REG(1'b0),
        .TOP_8x8_MULT_REG(1'b0), .BOT_8x8_MULT_REG(1'b0),
        .PIPELINE_16x16_MULT_REG1(1'b0), .PIPELINE_16x16_MULT_REG2(1'b0),
        .TOPOUTPUT_SELECT(2'b01), .BOTOUTPUT_SELECT(2'b01),
        .TOPADDSUB_LOWERINPUT(2'b10), .TOPADDSUB_UPPERINPUT(1'b0), .TOPADDSUB_CARRYSELECT(2'b11),
        .BOTADDSUB_LOWERINPUT(2'b10), .BOTADDSUB_UPPERINPUT(1'b0), .BOTADDSUB_CARRYSELECT(2'b00),
        .MODE_8x8(1'b0), .A_SIGNED(1'b1), .B_SIGNED(1'b1)
    ) mac (
        .CLK(clk), .CE(1'b1), .A(w), .B(s2h), .C(s1h), .D(s1l),
        .AHOLD(1'b0), .BHOLD(1'b0), .CHOLD(1'b0), .DHOLD(1'b0),
        .IRSTTOP(1'b0), .IRSTBOT(1'b0), .ORSTTOP(rst_acc), .ORSTBOT(rst_acc),
        .OLOADTOP(c_load), .OLOADBOT(c_load), .ADDSUBTOP(c_sub), .ADDSUBBOT(c_sub),
        .OHOLDTOP(c_hold | ~cond), .OHOLDBOT(c_hold | ~cond),
        .CI(1'b0), .ACCUMCI(1'b0), .SIGNEXTIN(1'b0),
        .O(o), .CO(), .ACCUMCO(), .SIGNEXTOUT()
    );

    // --- the DAC: a first-order sigma-delta in a second SB_MAC16 ---------------
    // Its A register holds the sample, taken from state port 1 when the
    // program says; its top adder adds it to its accumulator every clock, and
    // the carry out is the bit.  The sample is offset binary: the program
    // adds 0x8000 0000.
    // The sample, as the DAC takes it, made signed.
    assign pcm = s1h ^ 16'h8000;
    assign pcm_we = c_dac;
    if (DAC) begin : g_dac
    wire co;
    SB_MAC16 #(
        .A_REG(1'b1), .B_REG(1'b0), .C_REG(1'b0), .D_REG(1'b0),
        .TOP_8x8_MULT_REG(1'b0), .BOT_8x8_MULT_REG(1'b0),
        .PIPELINE_16x16_MULT_REG1(1'b0), .PIPELINE_16x16_MULT_REG2(1'b0),
        .TOPOUTPUT_SELECT(2'b01), .BOTOUTPUT_SELECT(2'b00),
        .TOPADDSUB_LOWERINPUT(2'b00), .TOPADDSUB_UPPERINPUT(1'b0), .TOPADDSUB_CARRYSELECT(2'b00),
        .BOTADDSUB_LOWERINPUT(2'b00), .BOTADDSUB_UPPERINPUT(1'b0), .BOTADDSUB_CARRYSELECT(2'b00),
        .MODE_8x8(1'b0), .A_SIGNED(1'b0), .B_SIGNED(1'b0)
    ) dac (
        .CLK(clk), .CE(1'b1), .A(s1h), .B(16'd0), .C(16'd0), .D(16'd0),
        .AHOLD(~c_dac), .BHOLD(1'b0), .CHOLD(1'b0), .DHOLD(1'b0),
        .IRSTTOP(1'b0), .IRSTBOT(1'b0), .ORSTTOP(1'b0), .ORSTBOT(1'b0),
        .OLOADTOP(1'b0), .OLOADBOT(1'b0), .ADDSUBTOP(1'b0), .ADDSUBBOT(1'b0),
        .OHOLDTOP(1'b0), .OHOLDBOT(1'b0), .CI(1'b0), .ACCUMCI(1'b0), .SIGNEXTIN(1'b0),
        .O(), .CO(co), .ACCUMCO(), .SIGNEXTOUT()
    );
    always_ff @(posedge clk) audio_out <= co;
    end else begin : g_nodac
    assign audio_out = 1'b0;
    end
endmodule
