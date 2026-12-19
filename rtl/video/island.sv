// =============================================================================
// island.sv - HDMI's data islands: sound, and the InfoFrames it needs
// =============================================================================
//
// Hand written.  See ideas/hdmi-audio.md for the protocol, and
// tests/hdmi-audio-check.mjs, which decodes what this sends.
//
// IT MAKES A WORD TO XOR INTO tmds_rom's, not a word of its own: in blanking
// the ROM sends the control codes, lanes 1 and 2 idle and lane 0 the syncs,
// and this sends what HDMI wants instead, XORed with those.  rtl/video/tmds.sv
// does the XOR in the shifters' load LUT, which had an input to spare, so the
// choice costs no logic there.  With `on' clear the word is 0 and the stream
// is DVI, exactly as without this: sound off means no islands, no preambles,
// no guard bands, nothing a DVI monitor could mind.
//
// `on' FOLLOWS on_req AT EACH VSYNC, so a sink never sees half a frame of
// each.  on_req is the amplifier's enable bit at 0x043c, so one program turns
// sound on with either board.
//
// THE LINE, from the sync's start: 8 clocks of preamble (CTL 1010), 2 of guard,
// three packets of 32, 2 of guard.  Then control codes until the 10 clocks
// before a visible line, 8 of preamble (CTL 1000) and 2 of guard: `lead',
// from rtl/video/video.sv, delayed like the syncs.  640x480's sync and back
// porch are 144 clocks; this takes 108 + 10 of them, every line.  hsync and
// vsync go on in lane 0's TERC4 bits 0 and 1 through an island.
//
// THE PACKETS.  The second and third are audio sample packets of one sample
// each, or null packets (48 kHz is 1.52 a line).  The second sends the sample
// waiting here, the third the one waiting in rtl/decimate.sv, whose output
// holds for 432 clocks: so one register here is all the buffer there is.
// The first, by the line: an AVI InfoFrame, an audio
// InfoFrame, audio clock regeneration (N 6144, CTS 25200, exact at 25.2 MHz),
// then nulls, every 32 lines.  The constant packets are bytes here; every
// packet's BCH parity is made as it goes, two bits a clock for the four
// subpackets and one for the header, G(x) = 1 + x^6 + x^7 + x^8.
//
// Lane 0's bit 3 is 0 on each packet's first clock, by the spec as read;
// hdl-util/hdmi sends 1 throughout and works on TVs, so a sink that minds
// would be a surprise.
// =============================================================================

module island (
    input  logic        clk,
    input  logic        on_req,
    input  logic        hs, vs,        // in a pulse, as tmds_addr sees them
    input  logic        lead,          // the 10 clocks before a visible line's pixels
    input  logic [15:0] smp,           // rtl/decimate.sv's
    input  logic        smp_ready,
    output logic        smp_ack,
    output logic [29:0] word           // XORed into tmds_rom's, registered as it is
);

    localparam logic [9:0] IDLE = 10'b1101010100, PRE = 10'b0010101011;
    localparam logic [9:0] GUARD = 10'b0100110011, VGUARD = 10'b1011001100;
    function automatic logic [9:0] ctl(input logic [1:0] c);     // {c1, c0}
        case (c)
            2'b00: ctl = 10'b1101010100;
            2'b01: ctl = 10'b0010101011;
            2'b10: ctl = 10'b0101010100;
            default: ctl = 10'b1010101011;
        endcase
    endfunction
    function automatic logic [9:0] terc4(input logic [3:0] d);
        case (d)
            4'h0: terc4 = 10'b1010011100;  4'h1: terc4 = 10'b1001100011;
            4'h2: terc4 = 10'b1011100100;  4'h3: terc4 = 10'b1011100010;
            4'h4: terc4 = 10'b0101110001;  4'h5: terc4 = 10'b0100011110;
            4'h6: terc4 = 10'b0110001110;  4'h7: terc4 = 10'b0100111100;
            4'h8: terc4 = 10'b1011001100;  4'h9: terc4 = 10'b0100111001;
            4'ha: terc4 = 10'b0110011100;  4'hb: terc4 = 10'b1011000110;
            4'hc: terc4 = 10'b1010001110;  4'hd: terc4 = 10'b1001110001;
            4'he: terc4 = 10'b0101100011;  default: terc4 = 10'b1011000011;
        endcase
    endfunction
    function automatic logic [7:0] bch(input logic [7:0] e, input logic b);
        bch = (e >> 1) ^ ((e[0] ^ b) ? 8'h83 : 8'h00);
    endfunction

    function automatic logic [7:0] bch56(input logic [55:0] d);  // bch's, 56 times
        logic [7:0] e;
        e = 8'd0;
        for (int k = 0; k < 56; k++) e = (e >> 1) ^ ((e[0] ^ d[k]) ? 8'h83 : 8'h00);
        bch56 = e;
    endfunction

    // --- the packets that don't change -------------------------------------------
    // Header {HB2, HB1, HB0}; a subpacket {byte 6, ..., byte 0}.  InfoFrames'
    // byte 0 is the checksum, which makes all their bytes sum to 0.
    localparam logic [23:0] H_AVI = 24'h0d0282, H_AIF = 24'h0a0184, H_ACR = 24'h000001;
    // AVI: RGB, no bars or AFD; 4:3, as the picture; full range; VIC 1.
    localparam logic [55:0] S_AVI = 56'h00_00_01_08_18_00_4e;
    // Audio: coding and rate as the stream says, 2 channels.
    localparam logic [55:0] S_AIF = 56'h00_00_00_00_00_01_70;
    // N = 6144 and CTS = 25200, in every subpacket.
    localparam logic [55:0] S_ACR = 56'h00_18_00_70_62_00_00;
    // Subpackets 2 and 3 carry nothing else, so their parity is a constant.
    localparam logic [7:0] E_ACR = bch56(S_ACR);

    // --- where in the line -------------------------------------------------------
    // i from 22 at the sync's start: preamble 22 - 29, guard 30 and 31,
    // packets 32 - 63, 64 - 95 and 96 - 127 (the clock in a packet is i[4:0],
    // the sample packets i[6]), guard 128 and 129; it stops at 255.
    logic on = 1'b0, hs_q = 1'b0, vs_q = 1'b0;
    logic [7:0] i = 8'd255;
    logic [4:0] ln = 5'd0;
    logic [3:0] lc = 4'd0;           // clocks into lead
    wire [7:0] i_next = hs && !hs_q ? 8'd22 : i != 8'd255 ? i + 8'd1 : i;
    always_ff @(posedge clk) begin
        hs_q <= hs; vs_q <= vs;
        if (vs && !vs_q) on <= on_req;
        if (hs && !hs_q) ln <= ln + 5'd1;
        i <= i_next;
        lc <= lead ? lc + 4'd1 : 4'd0;
    end
    wire pre = i >= 8'd22 && i < 8'd30;
    wire guard = i == 8'd30 || i == 8'd31 || i == 8'd128 || i == 8'd129;
    wire in_pkt = !i[7] && i[6:5] != 2'b00;
    wire slot_b = i[6];
    wire [4:0] t = i[4:0];
    wire lead_p = lead && lc < 4'd8, lead_g = lead && !lead_p;

    // --- the samples -------------------------------------------------------------
    // Taken only outside an island, so none changes under one, but at i 95,
    // between the sample packets, when the second packet's is sent and the
    // third's loads from the decimator if it has one.  `fc' is the
    // IEC 60958 frame of the next sample, 0 - 191, counted as samples
    // arrive: frame 0 sets B, and the channel status is 0 but for 48 kHz
    // (bits 24 - 27 0010: bit 25).  The channel number is 0, "do not take
    // into account", which spares a channel a status of its own.
    wire busy = i < 8'd130;
    logic n = 1'b0;                  // s0 holds a sample to send
    wire push = smp_ready && !busy && !n;
    wire reload = smp_ready && i == 8'd95;
    wire load = push || reload;
    assign smp_ack = load;
    // The sample's register turns two bits a clock while it is sent, t 4 - 11
    // and again 16 - 23, so its bits are always s[1:0] and it is whole again
    // after; its parity is taken once, as it arrives.  Off, samples still
    // come and go, unsent.
    wire win = (t >= 5'd4 && t < 5'd12) || (t >= 5'd16 && t < 5'd24);
    wire turn = in_pkt && slot_b && win;
    logic [15:0] s0 = 16'd0;
    logic q0 = 1'b0;                 // parity of the sample and its C
    logic c0b = 1'b0;                // its C, the same left and right
    logic b0 = 1'b0;                 // its B
    logic [7:0] fc = 8'd0;
    wire cs = fc == 8'd25;
    always_ff @(posedge clk) begin
        if (load) begin s0 <= smp; q0 <= ^smp ^ cs; c0b <= cs; b0 <= fc == 8'd0; end
        else if (turn) s0 <= {s0[1:0], s0[15:2]};
        if (i == 8'd129 || i == 8'd95 && !smp_ready) n <= 1'b0;
        else if (load) n <= 1'b1;
        if (load) fc <= fc == 8'd191 ? 8'd0 : fc + 8'd1;
    end

    // A sample subpacket's two bits at clock t: the sample in the top 16 of
    // the left word (t 4 - 11) and of the right (16 - 23), then {P, C} of the
    // left at 25 and of the right at 27; U and V are 0.  Parity is even over
    // the word and V, U and C.
    function automatic logic [1:0] sbits(input logic [1:0] s, input logic q, c,
                                         input logic w, input logic [4:0] tt);
        sbits = w ? s : tt == 5'd25 || tt == 5'd27 ? {q, c} : 2'b00;
    endfunction

    // --- this clock's bits ---------------------------------------------------------
    // The constant packets as one table by {type, clock}: {header bit,
    // subpacket 0's two bits, subpackets 1 - 3's two}.  Type 3 is null.
    // Sample packets have only subpacket 0, so 1 - 3 are always these.
    function automatic logic [4:0] konst(input logic [1:0] ty, input logic [4:0] tt);
        logic [23:0] h; logic [55:0] a, x; logic [7:0] ex;
        h = ty == 2'd0 ? H_AVI : ty == 2'd1 ? H_AIF : ty == 2'd2 ? H_ACR : 24'd0;
        a = ty == 2'd0 ? S_AVI : ty == 2'd1 ? S_AIF : ty == 2'd2 ? S_ACR : 56'd0;
        x = ty == 2'd2 ? S_ACR : 56'd0;
        ex = ty == 2'd2 ? E_ACR : 8'd0;
        konst = {tt < 5'd24 && h[tt], a[2 * tt + 1], a[2 * tt],
                 tt < 5'd28 ? x[2 * tt + 1] : ex[2 * (tt - 28) + 1], tt < 5'd28 ? x[2 * tt] : ex[2 * (tt - 28)]};
    endfunction
    // In a block RAM, {not the first packet, type, clock}, the half zeros: its
    // read is registered, so it is addressed with the next clock's place.
    // The line doesn't change between the sync's start and a packet.
    (* rom_style = "block" *) logic [4:0] ktab [0:255];
    initial for (int k = 0; k < 256; k++) ktab[k] = k >= 128 ? 5'd0 : konst(2'(k >> 5), 5'(k));
    wire [1:0] ty = ln == 5'd0 ? 2'd0 : ln == 5'd1 ? 2'd1 : ln == 5'd2 ? 2'd2 : 2'd3;
    logic [4:0] kb;
    always_ff @(posedge clk) kb <= ktab[{i_next[6:5] != 2'b01, ty, i_next[4:0]}];
`ifndef SYNTHESIS
    initial kb = 5'd0;
`endif
    wire has0 = slot_b && n;
    wire data = t < 5'd28;
    wire [23:0] h_smp = {3'b000, has0 && b0, 4'd0, 7'd0, has0, 6'd0, has0, 1'b0};
    wire hdata = kb[4] || h_smp[t];
    wire [1:0] sm0 = sbits(s0[1:0], q0, c0b, win, t);
    wire [1:0] c0d = kb[3:2] | (has0 ? sm0 : 2'b00);
    wire [1:0] c2 = kb[1:0];

    logic [7:0] e0 = 8'd0, eh = 8'd0;
    wire hbit = t < 5'd24 ? hdata : eh[0];
    wire [1:0] c0 = data ? c0d : e0[1:0];
    wire [3:0] lo = {c2[0], c2[0], c2[0], c0[0]}, hi = {c2[1], c2[1], c2[1], c0[1]};
    // Each register shifts its parity out after the data, and is 0 again by
    // the packet's end.
    always_ff @(posedge clk)
        if (in_pkt) begin
            eh <= t < 5'd24 ? bch(eh, hdata) : eh >> 1;
            e0 <= data ? bch(bch(e0, c0d[0]), c0d[1]) : e0 >> 2;
        end

    // --- the word: what HDMI wants, XOR what the ROM sends -------------------------
    // Lane 0's video guard comes in a back porch, never in a sync pulse, so
    // XOR the ROM's no-sync control code.  Each lane's word is 0, by the
    // flops' reset, where it sends what the ROM does.
    wire [9:0] l0 = lead_g ? VGUARD ^ ctl(2'b11)
                  : terc4({guard || t != 5'd0, guard || hbit, !vs, !hs}) ^ ctl({!vs, !hs});
    wire [9:0] l1 = in_pkt ? terc4(lo) ^ IDLE : guard || lead_g ? GUARD ^ IDLE : PRE ^ IDLE;
    wire [9:0] l2 = in_pkt ? terc4(hi) ^ IDLE : guard ? GUARD ^ IDLE : lead_g ? VGUARD ^ IDLE : PRE ^ IDLE;
    wire z0 = !(in_pkt || guard || lead_g);
    wire z1 = !(in_pkt || guard || pre || lead);
    wire z2 = !(in_pkt || guard || pre || lead_g);
    initial word = 30'd0;
    always_ff @(posedge clk) begin
        word[9:0]   <= !on || z0 ? 10'd0 : l0;
        word[19:10] <= !on || z1 ? 10'd0 : l1;
        word[29:20] <= !on || z2 ? 10'd0 : l2;
    end

endmodule
