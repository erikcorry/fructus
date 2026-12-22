// =============================================================================
// usbfs.sv - a full- and low-speed USB engine, two connectors, host role
// =============================================================================
//
// AN OPTION OF THE SYSTEM'S, built with FRUCTUS_USBFS: tools/fpga-system.sv
// instantiates it in place of rtl/usb.sv, which stays the low-speed-only host,
// and maps its three words into the I/O page.  Written by hand.
//
// ROLE: 0 the host, which is what is written; 1 the device, a full-speed
// function for Model B's USB-C, to come.  A build names one, and gets only
// its logic.
//
// THE HOST'S REGISTERS ARE rtl/usb.sv'S, AND MORE, so crt/events-usb.c drives
// either: the same three words, the same buffers of {last, byte} to send and
// bytes received from the PID on, GO, ACK and CLEAR, the same status and
// interrupts.  What is new:
//
//   - control bits 10 and 11: connector 0's, 1's device is full speed, as
//     its idle line says - J is D+ high - which the driver reads at attach.
//     Clear, all is as rtl/usb.sv's;
//   - the buffers are 127 entries each way, as a full-speed packet's 64
//     bytes need: the status word's count, bits 10 - 13, stops at 15, and a
//     load of the data register has the whole count, 0 - 127, in bits 14:8;
//   - `keepalive', bit 3, marks every frame on both connectors, each as its
//     speed wants: an SOF, with an 11-bit frame number and its CRC5 made
//     here, to a full-speed one, and the bare EOP to a low-speed one;
//   - the frame is exact: 12000 clocks of the board's 12 MHz, 1.000 ms, as a
//     full-speed host must keep to 0.05%.  `frame' comes with it.
//
// TWO CLOCKS.  What goes out, goes out on clk12, the board's 12 MHz: a bit a
// clock at full speed, one in eight at low speed, so every edge is exact.
// That side has the transmitter, the transaction's steps - its packets, the
// wait for an answer and its timeout, the ACK - and the frame.  The system's
// clock has the registers, the received buffer, and the receiver, which
// samples each wire twice a clock, from the pads' DDR input registers: 4.2
// samples a full-speed bit at 25.2 MHz.  They tell each other things by
// toggles, a level that flips for an event, through two flops; and by
// levels that are steady by the time the other side looks.  The buffer to
// send is a block RAM written on the one clock and read on the other.
//
// THE RECEIVER STARTS AGAIN AT EVERY EDGE: it counts samples since the last
// edge on D+, and tables say where in the count the bits' middles fall.
// The edge's place, between which two samples it came, is in the count.
// No more than seven bits go without an edge, so a device off by its 0.25%,
// or a low-speed one by 1.5%, is a small part of a bit out by the next.
// It listens only while an answer is awaited, so its own packets are not
// taken for one; the SYNC's last bit, a 1, finds the PID, so a SYNC whose
// first edge it missed still lines up.
//
// A FRAME WAITS FOR THE BUS: its SOF or keep-alive goes once the transaction
// in hand is over, as GO's waits for them.  The frame number counts exactly.
//
// LOW-SPEED DEVICES BEHIND A FULL-SPEED HUB, with control bit 12: each
// packet to one, the ACK too, goes after a PRE - SYNC and PID at full speed,
// no EOP, then J for four bits, the hub's setup - at low speed, but with
// full speed's J, D+ high, as the wire to the hub has it; and the answer
// comes back so.
// =============================================================================

module usbfs #(parameter int ROLE = 0,         // 0 the host; 1 the device, not yet
               parameter int CLK_KHZ = 25200)  // the system's clock
             (
    input  logic        clk,
    input  logic        clk12,        // the board's 12 MHz
    input  logic        rst,
    input  logic        wr_data,      // bits 7:0 a byte to send, bit 8: the last
    input  logic        wr_status,    // 1s clear eop, timeout, frame and error
    input  logic        wr_ctrl,      // enables, keepalive, resets, port, speeds; GO, ACK, CLEAR
    input  logic [15:0] wword,
    input  logic        rd_data,      // a load took the byte in rx_word
    output logic [15:0] rx_word,      // 7:0 the byte, 14:8 the count received
    output logic [15:0] status,
    output logic        irq,
    // Each wire twice a clock: [0] at the clock's rise, [1] at its fall
    // after, from an SB_IO's D_IN_0 and D_IN_1; bit c of each is connector c.
    input  logic  [1:0] dp_a, dp_b, dm_a, dm_b,
    output logic  [1:0] dp_out, dm_out, oe   // on clk12
);
    if (ROLE != 0) begin : device_role
        usbfs_device_role_is_not_written_yet nope ();
    end

    // =========================================================================
    // THE SYSTEM CLOCK'S SIDE: the registers, the receiver
    // =========================================================================

    // --- the control word ----------------------------------------------------
    // 0 eop, 1 timeout, 2 frame: the interrupts' enables.  3 keepalive.  4, 5
    // reset (SE0) on connector 0, 1.  6 the connector the engine talks to.
    // Commands: 7 GO, 8 ACK (with GO), 9 CLEAR.  10, 11 connector 0's, 1's
    // device is full speed.  12 the transaction's device is low speed behind
    // that full-speed hub: each packet out after a PRE, and the answer at low
    // speed, all with full speed's J.
    logic ie_eop = 1'b0, ie_tmo = 1'b0, ie_frame = 1'b0, ka_en = 1'b0, port = 1'b0, lsh = 1'b0;
    logic [1:0] force_se0 = 2'b00, fs = 2'b00;

    // --- toggles between the clocks --------------------------------------------
    logic go_t = 1'b0;                       // here: GO
    logic rxs_t = 1'b0, rxe_t = 1'b0;        // here: an answer has started, ended
    logic done_t, err_t, frame_t;            // there: the transaction over, a
                                             // packet run dry, a frame
    logic tmo12, arm12;                      // there: it ended by timeout;
                                             // an answer is awaited
    logic [2:0] done_s = 3'd0, err_s = 3'd0, frame_s = 3'd0;
    logic [1:0] tmo_s = 2'd0, arm_s = 2'd0;
    always_ff @(posedge clk) begin
        done_s <= {done_s[1:0], done_t}; err_s <= {err_s[1:0], err_t};
        frame_s <= {frame_s[1:0], frame_t};
        tmo_s <= {tmo_s[0], tmo12}; arm_s <= {arm_s[0], arm12};
    end
    wire done_e = done_s[2] ^ done_s[1], err_e = err_s[2] ^ err_s[1],
         frame_e = frame_s[2] ^ frame_s[1];

    // --- the lines -------------------------------------------------------------
    // A flop after the pad's for each sample, the pad's being the first of
    // the two a synchroniser wants.
    logic [1:0] dpa = 2'b00, dpb = 2'b00, dma = 2'b00, dmb = 2'b00;
    always_ff @(posedge clk) begin dpa <= dp_a; dpb <= dp_b; dma <= dm_a; dmb <= dm_b; end
    wire rfs = fs[port];                     // full speed's J
    wire rfast = rfs && !lsh;                // and its rate

    // THE RECEIVER'S SAMPLES, two a step.  At full speed a step is a clock,
    // and its samples the pad's two, at the rise and the fall after: 4.2 a
    // bit.  Low speed ignores the DDR registers: a step is eight clocks, and
    // its samples the later of every fourth clock's, so that its bit is 4.2
    // samples too, and all that follows is the same.
    logic [2:0] pre = 3'd0;
    logic       hp = 1'b0, hm = 1'b0;        // low speed's first sample of a step
    always_ff @(posedge clk) begin
        pre <= pre + 3'd1;
        if (pre == 3'd3) begin hp <= dpb[port]; hm <= dmb[port]; end
    end
    wire step = rfast || pre == 3'd7;
    // The step's samples, the earlier `0' and the later `1'.
    wire p0 = rfast ? dpa[port] : hp, m0 = rfast ? dma[port] : hm;
    wire p1 = dpb[port], m1 = dmb[port];
    logic pl = 1'b0;                         // the step before's later D+
    always_ff @(posedge clk) if (step) pl <= p1;
    // J and K by speed: full speed's J is D+ high, low speed's D- high.
    wire se0_both = !p0 && !m0 && !p1 && !m1;
    wire k_both = rfs ? !p0 && m0 && !p1 && m1 : p0 && !m0 && p1 && !m1;
    wire j_both = rfs ? p0 && !m0 && p1 && !m1 : !p0 && m0 && !p1 && m1;

    // --- the bit clock ---------------------------------------------------------
    // A COUNT OF SAMPLES SINCE THE LAST EDGE ON D+, and tables of where in it
    // the bits' middles fall: the k-th's at 4.2k + 2.1 samples after the edge,
    // as the device's clock may be off by only 0.25% (1.5% at low speed),
    // which over the seven bits at most between edges is a small part of a
    // sample.  An edge between the last step's later sample and this one's
    // earlier, `early', is half a sample before the earlier; one between this
    // step's two, `late', half a sample before the later.  So by this step's
    // later sample the count is 2 after an early edge, 1 after a late one,
    // and two more each step with none.  It stops at 31, past the longest
    // run, seven bits, and a run and an EOP's SE0: an idle line, or a long SE0,
    // where no middle is.
    //
    // A step's tick says a bit's middle came in it, for the bit before the
    // edge if it saw one: by the count the step began with, c, half a sample
    // before which the last step ended, the next middle m (in samples since
    // the edge, half a sample before the first one counted) is
    //   with no edge:   at most c + 1.5, at the later sample; the earlier, at
    //                   c + 0.5, the nearer if m < c + 1, and so the level's;
    //   a late edge:    at most c + 1, where the edge is - the level the
    //                   earlier sample's, from before it;
    //   an early edge:  at most c - the level the last step's later sample's.
    // Otherwise the bit before the edge had no middle left, and the step no
    // tick.  Not at a packet's first edge, after an idle line.
    function automatic [31:0] middles(input int upto);     // tenths past c
        middles = 32'd0;
        for (int c = 0; c < 31; c++)
            for (int k = 0; k < 16; k++)
                if (42 * k + 21 > 10 * c - 5 && 42 * k + 21 <= 10 * c + upto) middles[c] = 1'b1;
    endfunction
    localparam logic [31:0] MID_NONE = middles(15), MID_LATE = middles(10), MID_EARLY = middles(0);
    //
    // ALL OF IT IS ONE BLOCK RAM, a state machine: its output register holds
    // the count, and its address is the count with the step's samples and
    // whether the line was idle; what it reads is the next count, the tick,
    // the bit's level, and whether the count has stopped.
    function automatic [7:0] next_state(input int a);
        logic [4:0] c; logic idle, l, q0, q1, ee, el, t, r; logic [4:0] n;
        c = a[4:0]; q1 = a[5]; q0 = a[6]; l = a[7]; idle = a[8];
        ee = l != q0; el = q0 != q1;
        t = (ee ? MID_EARLY[c] : el ? MID_LATE[c] : MID_NONE[c]) && !((ee || el) && idle);
        r = ee ? l : el || MID_LATE[c] ? q0 : q1;
        n = ee ? 5'd2 : el ? 5'd1 : c >= 5'd29 ? 5'd31 : c + 5'd2;
        next_state = {n == 5'd31, r, t, n};
    endfunction
    (* ram_style = "block" *) logic [7:0] bitm [0:511];
    initial for (int a = 0; a < 512; a++) bitm[a] = next_state(a);
    logic [7:0] bq;                          // the RAM's own register
`ifndef SYNTHESIS
    initial bq = 8'd31;                      // the hardware's settles in 16 steps
`endif
    logic [1:0] rs;
    always_ff @(posedge clk) if (step) bq <= bitm[{rs == 2'd0, pl, p0, p1, bq[4:0]}];
    logic stepped = 1'b0, rse0 = 1'b0;
    always_ff @(posedge clk) begin
        stepped <= step;
        if (step) rse0 <= pl == p0 && p0 == p1 && se0_both;
    end
    wire [4:0] cnt = bq[4:0];
    wire tick = stepped && bq[5], rp = bq[6], stopped = bq[7];

    // --- the buffers -------------------------------------------------------------
    logic [6:0] tx_w = 7'd0, rx_w = 7'd0, rx_r = 7'd0;
    logic       rx_we = 1'b0;
    logic [7:0] sh;
    logic [6:0] tx_r;                        // clk12's
    // One block RAM each way; the one to send is read on clk12.
    (* ram_style = "block", no_rw_check *) logic [8:0] txm [0:127];
    (* ram_style = "block", no_rw_check *) logic [7:0] rxm [0:127];
    logic [8:0] q;
    logic [7:0] rq;
    always_ff @(posedge clk) begin
        if (wr_data) txm[tx_w] <= wword[8:0];
        rq <= rxm[rx_r];
        if (rx_we) rxm[rx_w] <= sh;
    end
    always_ff @(posedge clk12) q <= txm[tx_r];
    assign rx_word = {1'b0, rx_w, rq};

    // --- the registers and the receiver ----------------------------------------------
    localparam int R_IDLE = 0, R_SYNC = 1, R_DATA = 2, R_EOP = 3;
    initial rs = R_IDLE;
    logic        lvl = 1'b0, first = 1'b0;
    logic [2:0]  bc = 3'd0, ones = 3'd0;
    logic [15:0] crc = 16'hffff;
    logic        busy = 1'b0, ack_want = 1'b0, ack_flag = 1'b0;
    logic        eop = 1'b0, crc_ok = 1'b0, timeout = 1'b0, frame = 1'b0, error = 1'b0;
    wire  rbit = rp == lvl;
    wire  listen = arm_s[1];

    always_ff @(posedge clk) begin
        rx_we <= 1'b0;
        if (rst) begin
            rs <= R_IDLE; busy <= 1'b0; ack_want <= 1'b0; ack_flag <= 1'b0;
            eop <= 1'b0; timeout <= 1'b0; frame <= 1'b0; error <= 1'b0;
            tx_w <= 7'd0; rx_w <= 7'd0; rx_r <= 7'd0;
            ie_eop <= 1'b0; ie_tmo <= 1'b0; ie_frame <= 1'b0; ka_en <= 1'b0;
            force_se0 <= 2'b00; port <= 1'b0; fs <= 2'b00; lsh <= 1'b0;
        end else begin
            if (wr_data) tx_w <= tx_w + 7'd1;
            if (rd_data) rx_r <= rx_r + 7'd1;
            if (rx_we) rx_w <= rx_w + 7'd1;
            if (wr_status) begin
                if (wword[1]) eop <= 1'b0;
                if (wword[3]) timeout <= 1'b0;
                if (wword[4]) frame <= 1'b0;
                if (wword[5]) error <= 1'b0;
            end
            if (wr_ctrl) begin
                {port, force_se0, ka_en, ie_frame, ie_tmo, ie_eop} <= wword[6:0];
                fs <= wword[11:10]; lsh <= wword[12];
                if (wword[7]) begin
                    go_t <= !go_t; busy <= 1'b1; ack_want <= wword[8]; ack_flag <= 1'b0;
                    eop <= 1'b0; timeout <= 1'b0;
                end
                if (wword[9]) tx_w <= 7'd0;
            end
            if (done_e) begin busy <= 1'b0; if (tmo_s[1]) timeout <= 1'b1; end
            if (err_e) error <= 1'b1;
            if (frame_e) frame <= 1'b1;

            case (rs)
                R_IDLE:
                    if (step && listen && k_both) begin
                        rs <= R_SYNC; lvl <= rfs;   // the J before it, D+'s
                        rx_w <= 7'd0; rx_r <= 7'd0; rxs_t <= !rxs_t;
                    end
                R_SYNC:                              // to its last bit, a 1
                    if (tick) begin
                        lvl <= rp;
                        if (rse0) rs <= R_EOP;
                        else if (rbit) begin
                            rs <= R_DATA; ones <= 3'd1; bc <= 3'd0; first <= 1'b1;
                            crc <= 16'hffff;
                        end
                    end
                R_DATA:
                    if (tick) begin
                        if (rse0) begin
                            rs <= R_EOP; eop <= 1'b1;
                            crc_ok <= crc == 16'h800d;
                            ack_flag <= ack_want && crc == 16'h800d;
                        end else begin
                            lvl <= rp;
                            if (ones == 3'd6) ones <= 3'd0;     // a stuffed 0
                            else begin
                                ones <= rbit ? ones + 3'd1 : 3'd0;
                                sh <= {rbit, sh[7:1]};
                                bc <= bc + 3'd1;
                                if (!first)
                                    crc <= {crc[14:0], 1'b0} ^ (rbit ^ crc[15] ? 16'h8005 : 16'h0);
                                if (bc == 3'd7) begin
                                    first <= 1'b0;
                                    if (rx_w == 7'd127) error <= 1'b1;
                                    else rx_we <= 1'b1;
                                end
                            end
                        end
                    end
                R_EOP:                               // to its J, or 7.4 bits since an edge
                    if (step && j_both || stopped) begin
                        rs <= R_IDLE; rxe_t <= !rxe_t;
                    end
                default: rs <= R_IDLE;
            endcase
        end
    end

    assign status = {2'b0, rx_w[6:4] != 3'd0 ? 4'd15 : rx_w[3:0],
                     dmb[1], dpb[1], dmb[0], dpb[0],
                     error, frame, timeout, crc_ok, eop, busy};
    assign irq = ie_eop & eop | ie_tmo & timeout | ie_frame & frame;

    // =========================================================================
    // CLK12'S SIDE: the transmitter, the transaction, the frame
    // =========================================================================

    // What it takes from the other side: the toggles, through two flops; and
    // the control word's levels and the ACK's flag, through one, as each
    // changes only clocks before it is looked at - a flop gone metastable
    // has settled by then.  The resets' too, which go to the pins.
    logic [2:0] go_s = 3'd0, rxs_s = 3'd0, rxe_s = 3'd0;
    logic [1:0] rst_s = 2'b11;
    logic       ackf12 = 1'b0, ka12 = 1'b0, tport = 1'b0, lsh12 = 1'b0;
    logic [1:0] fs12 = 2'd0, force12 = 2'd0;
    always_ff @(posedge clk12) begin
        rst_s <= {rst_s[0], rst};
        go_s <= {go_s[1:0], go_t}; rxs_s <= {rxs_s[1:0], rxs_t}; rxe_s <= {rxe_s[1:0], rxe_t};
        ackf12 <= ack_flag; ka12 <= ka_en; tport <= port; fs12 <= fs; force12 <= force_se0;
        lsh12 <= lsh;
    end
    wire rst12 = rst_s[1];
    wire go_e = go_s[2] ^ go_s[1], rxs_e = rxs_s[2] ^ rxs_s[1], rxe_e = rxe_s[2] ^ rxe_s[1];

    // --- the frame: 12000 clocks, 1500 of `div', and its number ------------------
    // An SOF's eleven bits after its PID go out of `fnum' by their index, not
    // through the shift register, and its CRC5 is made as they go, in `c5',
    // which then goes out itself, inverted: as fructus_usb_crc5 makes it.
    logic [10:0] fcnt = 11'd0;
    logic [10:0] fnum = 11'd0;
    logic [2:0]  div = 3'd0;
    wire  fwrap = fcnt == 11'd1499 && div == 3'd7;

    // --- the transmitter -----------------------------------------------------------
    localparam int T_IDLE = 0, T_DATA = 1, T_SE0A = 2, T_SE0B = 3, T_J = 4;
    localparam int S_BUF = 0, S_ACK = 1, S_SOF = 2, S_KA = 3;
    localparam int X_IDLE = 0, X_SEND = 1, X_WAIT = 2, X_RX = 3, X_ACK = 4, X_DONE = 5;
    logic [2:0]  ts = T_IDLE, xs = X_IDLE;
    logic [1:0]  src = S_BUF, sofb = 2'd0, tmask = 2'b00, gap = 2'd0;
    logic        tfs = 1'b0, tlvl = 1'b0, tlast = 1'b0, ending = 1'b0;
    // The packet's rate, full speed's or not, apart from its J, tfs's; a
    // PRE going out; one gone, so that the packet after it goes.
    logic        trate = 1'b0, tp = 1'b0, pd = 1'b0;
    logic [7:0]  tsh = 8'd0;
    logic [4:0]  c5 = 5'h1f;
    logic [2:0]  tbc = 3'd0, tones = 3'd0;
    logic        go_req = 1'b0;
    logic [1:0]  job_ka = 2'b00, job_sof = 2'b00;   // the frame's, still to go
    initial begin done_t = 1'b0; err_t = 1'b0; frame_t = 1'b0; tmo12 = 1'b0; arm12 = 1'b0; tx_r = 7'd0; end

    wire be = trate || div == 3'd7;          // a bit, at the packet's speed
    // The bit going out: an SOF's from `fnum' and `c5' after its PID.
    wire [3:0] si = {sofb[0], tbc};          // which of the SOF's sixteen
    wire sof_bits = src == S_SOF && sofb[1];
    wire sof_bit = si < 4'd11 ? fnum[si] : !c5[0];
    wire tbit = sof_bits ? sof_bit : tsh[0];
    wire txing = ts != T_IDLE;
    // tx_w is the other clock's, and steady while a transaction is in hand.
    wire more = tx_r != tx_w;
    wire free = xs == X_IDLE && !txing && gap == 2'd0;
    wire [1:0] sof_next = job_sof[0] ? 2'b01 : 2'b10;

    // What goes next, when the bus is free: the frame's keep-alive - on a
    // low-speed bit's edge, for two whole bits of SE0 - and SOFs, then GO's
    // packets; and within a transaction, its next packet or the ACK.
    wire go_ka   = free && job_ka != 2'b00 && div == 3'd7;
    wire go_sof  = free && job_ka == 2'b00 && job_sof != 2'b00;
    wire go_buf  = free && job_ka == 2'b00 && job_sof == 2'b00 && go_req && !force12[tport];
    wire go_ack  = xs == X_ACK && !txing && gap == 2'd0;
    wire go_next = xs == X_SEND && !txing && gap == 2'd0;
    logic [1:0] st_src, st_mask;
    logic st_fs;
    always_comb begin
        st_src = S_BUF; st_mask = tmask; st_fs = tfs;
        if (go_ka) begin st_src = S_KA; st_mask = job_ka; st_fs = 1'b0; end
        else if (go_sof) begin st_src = S_SOF; st_mask = sof_next; st_fs = 1'b1; end
        else if (go_buf) begin st_mask = tport ? 2'b10 : 2'b01; st_fs = fs12[tport]; end
        else if (go_ack) st_src = S_ACK;
    end
    wire st = go_ka || go_sof || go_buf || go_ack || go_next;
    // Behind a hub at low speed, GO's packets and the ACK each go as two: a
    // PRE at full speed, then, after its J and three more bits, the packet
    // at low speed.
    wire st_low = lsh12 && !go_ka && !go_sof;

    always_ff @(posedge clk12) begin
        div <= div + 3'd1;
        if (rst12) begin
            ts <= T_IDLE; xs <= X_IDLE; gap <= 2'd0; go_req <= 1'b0; job_ka <= 2'b00;
            job_sof <= 2'b00; tmo12 <= 1'b0; arm12 <= 1'b0; fcnt <= 11'd0; tx_r <= 7'd0;
        end else begin
            if (go_e) go_req <= 1'b1;
            if (div == 3'd7) fcnt <= fwrap ? 11'd0 : fcnt + 11'd1;
            if (fwrap) begin
                frame_t <= !frame_t; fnum <= fnum + 11'd1;
                if (ka12) begin job_ka <= ~fs12 & ~force12; job_sof <= fs12 & ~force12; end
            end
            if (be && gap != 2'd0) gap <= gap - 2'd1;

            // --- a packet starts: SYNC, then from `src' ---
            if (st) begin
                src <= st_src; tmask <= st_mask; tfs <= st_fs; sofb <= 2'd0;
                tp <= st_low && !pd; trate <= st_fs && !(st_low && pd); pd <= 1'b0;
                ts <= st_src == S_KA ? T_SE0A : T_DATA;
                tlvl <= 1'b0; tsh <= 8'h80; tlast <= 1'b0; tbc <= 3'd0; tones <= 3'd0;
                ending <= 1'b0; c5 <= 5'h1f;
                if (go_ka) job_ka <= 2'b00;
                if (go_sof) job_sof <= job_sof & ~sof_next;
                if (go_buf) begin
                    go_req <= 1'b0; xs <= X_SEND; tx_r <= 7'd0; tmo12 <= 1'b0;
                end
            end else if (be) case (ts)
                T_DATA:
                    if (tones == 3'd6) begin tlvl <= !tlvl; tones <= 3'd0; end
                    else if (ending) begin             // a PRE has no EOP
                        ts <= tp ? T_J : T_SE0A; tlvl <= 1'b0;
                    end
                    else begin
                        if (!tbit) begin tlvl <= !tlvl; tones <= 3'd0; end
                        else tones <= tones + 3'd1;
                        tsh <= {1'b0, tsh[7:1]};
                        if (sof_bits) c5 <= si < 4'd11 && (c5[0] ^ sof_bit) ? (c5 >> 1) ^ 5'h14 : c5 >> 1;
                        tbc <= tbc + 3'd1;
                        if (tbc == 3'd7) begin
                            if (tlast) ending <= 1'b1;
                            else if (tp) begin tsh <= 8'h3c; tlast <= 1'b1; end
                            else case (src)
                                S_ACK: begin tsh <= 8'hd2; tlast <= 1'b1; end
                                S_SOF: begin            // the PID, then two bytes' time
                                    sofb <= sofb + 2'd1; tsh <= 8'ha5; tlast <= sofb == 2'd2;
                                end
                                default:
                                    if (more) begin
                                        tsh <= q[7:0]; tlast <= q[8]; tx_r <= tx_r + 7'd1;
                                    end else begin ending <= 1'b1; err_t <= !err_t; end
                            endcase
                        end
                    end
                T_SE0A: ts <= T_SE0B;
                T_SE0B: begin
                    ts <= T_J;
                    // The last of GO's packets: listen from its J on.
                    if (xs == X_SEND && src == S_BUF && !more) arm12 <= 1'b1;
                end
                T_J: begin
                    ts <= T_IDLE;
                    if (tp) begin gap <= 2'd3; pd <= 1'b1; end
                    else if (xs == X_SEND && src == S_BUF) begin
                        if (more) gap <= 2'd1;       // the next packet two bits on
                        else begin xs <= X_WAIT; {tones, tbc} <= 6'd0; end
                    end else if (xs == X_ACK) xs <= X_DONE;
                end
                default: ts <= T_IDLE;
            endcase

            // --- the transaction, once its packets are out ---
            case (xs)
                X_WAIT:
                    if (rxs_e) begin xs <= X_RX; arm12 <= 1'b0; end
                    else if (be) begin
                        // 17 bits from the J's end, in the transmitter's
                        // counters, idle until the ACK.
                        if ({tones, tbc} == 6'd17) begin xs <= X_DONE; tmo12 <= 1'b1; arm12 <= 1'b0; end
                        else {tones, tbc} <= {tones, tbc} + 6'd1;
                    end
                X_RX:
                    if (rxe_e) begin
                        // At full speed the crossing has taken two or three
                        // bits of the 7.5 an ACK may take: no more.
                        if (ackf12) begin xs <= X_ACK; gap <= trate ? 2'd0 : 2'd2; end
                        else xs <= X_DONE;
                    end
                X_DONE: begin xs <= X_IDLE; done_t <= !done_t; end
                default: ;
            endcase
        end
    end

    // The pins from flops, on clk12.  K is `tlvl' set; J and K by the packet's speed.
    wire se0_state = ts == T_SE0A || ts == T_SE0B;
    wire tdp = tfs ? !tlvl : tlvl;
    initial begin dp_out = 2'b00; dm_out = 2'b00; oe = 2'b00; end
    always_ff @(posedge clk12)
        for (int c = 0; c < 2; c++) begin
            oe[c]     <= force12[c] || txing && tmask[c];
            dp_out[c] <= !(force12[c] || se0_state) && tdp;
            dm_out[c] <= !(force12[c] || se0_state) && !tdp;
        end
endmodule
