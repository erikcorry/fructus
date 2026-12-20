// =============================================================================
// video.sv - the display, from line tables to DAC pins
// =============================================================================
//
// Hand written; see docs/vga.md for the design.
//
//     timing ─┬─ line tables ─┬─ background ─┐
//             │               └─ foreground ─┤
//             ├─ sprites ─────────────────────┴─ select ─ palette ─ decode ─ pins
//             └─ hsync, vsync, visible, delayed to match ─────────────────────┘
//
// THE LINE TABLES ARE READ AS THE FRONT PORCH ENDS.  For line n - counted from
// the first visible line - the four entries are background_color at word
// 0x3c00 + n, graphics_mode at 0x3e00 + n, character_data at 0x3800 + n and
// character_color at 0x3a00 + n: the top 4 KB of the buffer, with the text
// generator's two lowest, so that without it everything below 0x7800 is one
// linear area.  They are read on the first four cycles after the front
// porch, and each generator takes its fields from a word the cycle it arrives
// - there is no copy of the table here.  The front porch must be long enough
// for the background, which runs 4 cycles late, to finish the last line
// before the table reads begin (see docs/vga.md, "Top level").
//
// FINE SCROLL: THE GENERATORS START `scroll` COLUMNS EARLY.  scroll, 0-7, is
// the inverse of bit 15 of the background, character and colour pointers, its
// bits 0, 1 and 2, so that the processor's own addresses of the buffer, which
// have bit 15 set, mean 0.  A line with the text off - the background
// pointer's bit 0 - has scroll 0 and ignores all three, since its text
// tables may be pixels.  Both generators see a line that begins scroll
// cycles before column 0 and ends with it, so their reads keep their parity
// and the first scroll columns they make fall in the back porch, where
// `visible` blacks them out.  Column x shows their column x + scroll.  The
// sprites keep the screen's own `active`: their x is the screen's.  The
// table's last word arrives 4 cycles into the sync, and `gen` takes scroll a
// cycle before it starts, so SYNC AND BACK PORCH TOGETHER MUST BE AT LEAST
// 13 CYCLES, and the back porch alone at least 8, for the start to be found
// in it.  Standard timings are far longer.
//
// MEMORY.  One read port, shared on a fixed schedule: counting x from column
// 0, the text generator reads on even cycles and the background on odd, and
// the table reads fall in the blanking where neither reads.  A word arrives on
// `mem_rdata` the cycle after its read.
//
// THE PIXEL PATH.  The generators' outputs for column x arrive LATENCY cycles
// after it.  A sprite pixel p that is not 0 is palette entry 48 + p, in front
// of everything; otherwise the glyph's pixel picks the foreground colour or the
// background byte, and a byte below 40 is palette entry 0-39.  EVERY BYTE
// GOES THROUGH THE PALETTE'S BLOCK RAM, 512 bytes: the lower half is indexed
// by the byte, and holds 40-255 as their own value, preloaded, so a direct
// colour comes out as itself; the sprites' entries are in the upper half,
// at 256 + 48 + p.  The CPU's index, 0-63, writes 40-63 into the upper half,
// so no write reaches a direct colour and the sprites' are where it put them.
// The read is registered.  So the sprites' entries are reached by no byte.  The decode
// to pin encodings is registered once more, so the pins show column x at
// LATENCY + 2, and hsync, vsync and visible are delayed to the same.  The pins
// are 0 whenever the delayed visible is not set.
//
// DECODE, docs/vga.md "8-bit pixel format" and "Pin encodings": a direct
// colour is 40 + 8k + {r0, g0, b0}, with each channel's level 2q + its low bit
// and k = 9 q_red + 3 q_green + q_blue.  So byte[7:3] is 5 + k, and each
// channel's 2-2-1 ladder takes its weight-1 pin straight from byte[2:0] and
// its two weight-2 pins from a 32-entry table of byte[7:3], as a thermometer
// code of q: 00, 01, 11.  A byte below 40 - a palette entry that is itself
// one - is black.
// =============================================================================

// WITH FRUCTUS_HDMI THE PIXELS GO TO tmds_addr, rtl/video/tmds.sv's, and not
// to the DACs; with FRUCTUS_VGA as well, to both, the same byte in the same
// cycle, so the two connectors show one picture.  VIDEO_DACS says the DAC
// pins are built.
`ifndef FRUCTUS_HDMI
`define VIDEO_DACS
`elsif FRUCTUS_VGA
`define VIDEO_DACS
`endif

module video #(
    parameter int LATENCY = 8
) (
    input  logic        clk,

    input  logic [3:0][9:0] h_len,  // struct timing: [0] front porch, [1] pulse,
    input  logic [3:0][9:0] v_len,  // [2] back porch, [3] pixels
    input  logic [14:0] font,        // the font's address; even for a 16-pixel font

    input  logic        pal_we,      // the CPU's palette write port
    input  logic [5:0]  pal_addr,
    input  logic [7:0]  pal_data,

    input  logic        spr_pat_we,  // the CPU's write ports to the sprites
    input  logic [9:0]  spr_pat_addr,
    input  logic [15:0] spr_pat_data,
    input  logic        spr_attr_we,
    input  logic [5:0]  spr_attr_addr,
    input  logic [15:0] spr_attr_data,

    output logic        mem_rd,
    output logic [13:0] mem_addr,    // word address
    input  logic [15:0] mem_rdata,

    output logic        hsync_n,
    output logic        vsync_n,
`ifdef FRUCTUS_HDMI
    output logic [7:0]  tmds_addr,   // rtl/video/tmds.sv's: a byte, or blanking at 4 - 7
    output logic        d_hs,        // for rtl/video/island.sv, in step with tmds_addr:
    output logic        d_vs,        // in the sync pulses,
    output logic        d_lead,      // and the 10 clocks before a visible line's pixels
`endif
`ifdef VIDEO_DACS
    output logic [2:0]  red,
    output logic [2:0]  green,
    output logic [2:0]  blue,
`endif

    output logic [9:0]  line,        // for the status register: signed, below
    output logic        line_start,  // a cycle as a line of 8n begins, for its interrupt
    output logic        line_end,    // a cycle as every line ends
    output logic        vblank
);

    // --- timing ----------------------------------------------------------------
    logic [1:0] h_state, v_state;
    logic       h_wrap, v_wrap_unused;

    logic [9:0] h_count, v_count;

    timing h (.clk, .step(1'b1),   .len(h_len), .state(h_state), .count(h_count), .wrap(h_wrap));
    timing v (.clk, .step(h_wrap), .len(v_len), .state(v_state), .count(v_count),
              .wrap(v_wrap_unused));

    wire v_vis  = v_state == 2'd3;
    wire active = h_state == 2'd3 && v_vis;

    logic [9:0] n = 10'd0;           // the line, from the first visible one
    always_ff @(posedge clk)
        if (h_wrap)
            n <= v_vis ? n + 10'd1 : 10'd0;

    assign vblank = !v_vis;

    // THE STATUS REGISTER'S LINE IS SIGNED, and goes on counting through the
    // blank: the front porch's lines are 480, 481 ..., and the back porch's
    // ... -2, -1 before line 0, its first line minus the back porch's length,
    // loaded as the sync ends.  The sync's own lines go on from the front
    // porch's, and mean nothing.  Not n, which is 0 through the blank for the
    // line tables and the sprites.  It starts at 479 so that the first front
    // porch, which comes up first, is 480 as it is in tools/gpu.js.
    // `line_start` is the cycle the count changes to a multiple of 8: the end
    // of the previous line's pixels, a horizontal blank - 160 pixel clocks -
    // before its own.  Every eighth line, for its interrupt: one a line would
    // be some 9% of the processor.
    logic [9:0] sl = 10'd479;
    wire  [9:0] sl_next = v_state == 2'd1 && v_count == 10'd0 ? 10'd0 - v_len[2] : sl + 10'd1;
    always_ff @(posedge clk)
        if (h_wrap)
            sl <= sl_next;
    assign line       = sl;
    assign line_start = h_wrap && sl_next[2:0] == 3'd0;
    assign line_end   = h_wrap;

    // --- the line tables ---------------------------------------------------------
    // tc counts the cycles since the front porch ended.  Each word arrives the
    // cycle after its read, and the generators take their fields from it then.
    logic [2:0]  tc = 3'd7;

    always_ff @(posedge clk)
        tc <= h_state == 2'd0 ? 3'd0 : tc == 3'd7 ? 3'd7 : tc + 3'd1;

    wire        in_tables = v_vis && h_state != 2'd0 && h_state != 2'd3;
    wire        t_rd      = in_tables && tc < 3'd4;
    wire [13:0] t_addr    = {3'b111, ~tc[1], tc[0], n[8:0]};
    wire        ld_bg     = in_tables && tc == 3'd1;
    wire        ld_mode   = in_tables && tc == 3'd2;
    wire        ld_char   = in_tables && tc == 3'd3;
    wire        ld_color  = in_tables && tc == 3'd4;

    // --- fine scroll -----------------------------------------------------------
    // `gen` is the generators' `active`: the visible columns and the last
    // `scroll` cycles of the back porch, a flop set from the cycle before -
    // the count at most scroll in the back porch is the next cycle's at most
    // scroll - 1, or the first visible one.  With scroll 0 it is `active`.
    // The text off arrives first, with the background pointer, and clears
    // the bits as they arrive.
    logic [2:0] scroll = 3'd0;
    logic       no_text = 1'b0;
    logic       gen = 1'b0;
    always_ff @(posedge clk) begin
        if (ld_bg)    no_text   <= mem_rdata[0];
        if (ld_bg)    scroll[0] <= !mem_rdata[15] && !mem_rdata[0];
        if (ld_char)  scroll[1] <= !mem_rdata[15] && !no_text;
        if (ld_color) scroll[2] <= !mem_rdata[15] && !no_text;
        gen <= v_vis && (h_state == 2'd3 ? h_count != 10'd0
                                         : h_state == 2'd2 && h_count[9:3] == 7'd0
                                                         && h_count[2:0] <= scroll);
    end

    // --- the generators ------------------------------------------------------
    logic        bg_rd, fg_rd;
    logic [13:0] bg_addr, fg_addr;
    logic [7:0]  bg_pixel, fg_color;
    logic        fg_on, fg_turn;

    background #(.LATENCY(LATENCY)) bg (
        .clk, .ld_ptr(ld_bg), .ld_mode, .word(mem_rdata), .active(gen),
        .mem_rd(bg_rd), .mem_addr(bg_addr), .mem_rdata, .pixel(bg_pixel));

    foreground #(.LATENCY(LATENCY)) fg (
        .clk, .ld_bg, .ld_mode, .ld_char, .ld_color, .font, .word(mem_rdata), .active(gen),
        .mem_rd(fg_rd), .mem_addr(fg_addr), .mem_turn(fg_turn), .mem_rdata,
        .fg_on, .fg_color);

    // THE ADDRESS FOLLOWS THE SCHEDULE, NOT THE READS: the text generator's on
    // its even columns, the tables' on their four cycles - tc's bit 2 is
    // clear for them, and the generators may read later in the same back
    // porch - and the background's otherwise.  Choosing by fg_rd and bg_rd gave the same
    // address whenever anything was read, but put both generators' read logic
    // in front of the SPRAM's address pins; these selects are flops and a gate.
    assign mem_rd   = fg_rd || bg_rd || t_rd;
    assign mem_addr = fg_turn ? fg_addr : t_rd ? t_addr : bg_addr;

    // The sprites build the next line during this one: line n + 1, or line 0
    // during the vertical blanking before it.
    logic [3:0] spr_pixel;
    sprites #(.LATENCY(LATENCY)) spr (
        .clk, .pat_we(spr_pat_we), .pat_addr(spr_pat_addr), .pat_data(spr_pat_data),
        .attr_we(spr_attr_we), .attr_addr(spr_attr_addr), .attr_data(spr_attr_data),
        .wrap(h_wrap), .target(v_vis ? n + 10'd1 : 10'd0), .active, .pixel(spr_pixel));

    // --- sprites, fg/bg, then the palette ------------------------------------------
    wire       spr_on = spr_pixel != 4'd0;
    wire [7:0] sel    = fg_on ? fg_color : bg_pixel;

    // no_rw_check: a CPU write in the cycle the display reads the same entry
    // gives that one pixel undefined data, as the block RAM does, rather than
    // spending registers and comparators to make it the old value.  The whole
    // EBR, 512 x 8: 0-39 written, 40-255 themselves, 256 + 40-63 the CPU's
    // 40-63, of which 49-63 are the sprites'.
    (* no_rw_check *) logic [7:0] palette [512];
    initial for (int k = 0; k < 512; k++) palette[k] = k < 256 && k >= 40 ? 8'(k) : 8'd0;
    wire       pal_hi = pal_addr[5] & (pal_addr[4] | pal_addr[3]);   // 40-63
    logic [7:0] pal_q;
    always_ff @(posedge clk) begin
        if (pal_we)
            palette[{pal_hi, 2'b00, pal_addr}] <= pal_data;
        pal_q   <= palette[spr_on ? {3'b100, 2'b11, spr_pixel} : {1'b0, sel}];
    end

    wire [7:0] px = pal_q;

`ifdef VIDEO_DACS
    // --- decode ----------------------------------------------------------------
    // Each channel is a 2-2-1 ladder: {x[2], x[1]} the weight-2 pins as a
    // thermometer of q, x[0] the weight-1 pin, the channel's bit of byte[2:0].
    logic [5:0] hi;                  // {red, green, blue} thermometers
    always @* begin                  // not always_comb: iverilog rejects its part selects
        case (px[7:3])               // 5 + 9 q_red + 3 q_green + q_blue
            5'd5 : hi = 6'b00_00_00;
            5'd6 : hi = 6'b00_00_01;
            5'd7 : hi = 6'b00_00_11;
            5'd8 : hi = 6'b00_01_00;
            5'd9 : hi = 6'b00_01_01;
            5'd10: hi = 6'b00_01_11;
            5'd11: hi = 6'b00_11_00;
            5'd12: hi = 6'b00_11_01;
            5'd13: hi = 6'b00_11_11;
            5'd14: hi = 6'b01_00_00;
            5'd15: hi = 6'b01_00_01;
            5'd16: hi = 6'b01_00_11;
            5'd17: hi = 6'b01_01_00;
            5'd18: hi = 6'b01_01_01;
            5'd19: hi = 6'b01_01_11;
            5'd20: hi = 6'b01_11_00;
            5'd21: hi = 6'b01_11_01;
            5'd22: hi = 6'b01_11_11;
            5'd23: hi = 6'b11_00_00;
            5'd24: hi = 6'b11_00_01;
            5'd25: hi = 6'b11_00_11;
            5'd26: hi = 6'b11_01_00;
            5'd27: hi = 6'b11_01_01;
            5'd28: hi = 6'b11_01_11;
            5'd29: hi = 6'b11_11_00;
            5'd30: hi = 6'b11_11_01;
            5'd31: hi = 6'b11_11_11;
            default: hi = 6'b00_00_00;
        endcase
    end
    wire [2:0] r_pins = {hi[5:4], px[2]};
    wire [2:0] g_pins = {hi[3:2], px[1]};
    wire [2:0] b_pins = {hi[1:0], px[0]};

    wire black = px[7:3] < 5'd5;
`endif

    // --- syncs and blanking, delayed to the pixels ----------------------------------
    // Column x's pixel is registered into the pins at the end of cycle
    // x + LATENCY + 1, so the syncs and visible are delayed LATENCY + 1 cycles
    // to meet it there.
    logic [3 * (LATENCY + 1) - 1:0] dl = '0;
    always_ff @(posedge clk)
        dl <= (3 * (LATENCY + 1))'({dl, h_state == 2'd1, v_state == 2'd1, active});

    wire hs = dl[3 * LATENCY + 2];
    wire vs = dl[3 * LATENCY + 1];
    wire vis = dl[3 * LATENCY];

    always_ff @(posedge clk) begin
        hsync_n <= !hs;
        vsync_n <= !vs;
`ifdef VIDEO_DACS
        {red, green, blue} <= vis && !black ? {r_pins, g_pins, b_pins} : 9'd0;
`endif
    end
`ifdef FRUCTUS_HDMI
    // The ROM's register is where the pins' flops were, so it lines up the same.
    assign tmds_addr = vis ? px : {6'b000001, vs, hs};
    // HDMI's video preamble and guard band: the last 10 clocks of the back
    // porch before a visible line.  The vertical state has already moved on to
    // the coming line, at the end of the last one's pixels.
    logic [LATENCY:0] lead_dl = '0;
    always_ff @(posedge clk)
        lead_dl <= {lead_dl[LATENCY - 1:0], h_state == 2'd2 && h_count < 10'd10 && v_vis};
    assign d_hs = hs, d_vs = vs, d_lead = lead_dl[LATENCY];
`endif

endmodule
