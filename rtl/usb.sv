// =============================================================================
// usb.sv - a low-speed USB host port, two connectors, for keyboards and mice
// =============================================================================
//
// AN OPTION OF THE SYSTEM'S, built with FRUCTUS_USB: tools/fpga-system.sv
// instantiates it and maps its three words into the I/O page.  Written by
// hand.
//
// THE HARDWARE DOES A PACKET, AND SOFTWARE A TRANSACTION.  This does what
// happens once a bit - NRZI, bit stuffing, SYNC, the end of a packet, the 1
// ms keep-alive - and what has a deadline shorter than an interrupt: the
// packets of a transaction back to back, the turnaround to an ACK, and the
// CRC that decides whether to send it.  Tokens, their CRC5s, setup packets
// and their CRC16s, data toggles, retries, enumeration and the HID reports
// are the processor's, an interrupt a transaction.
//
// LOW SPEED: 1.5 Mbit/s, J is D- high, K is D+ high, and a byte goes low bit
// first.  A bit is a carry out of a phase accumulator, ACC bits wide, that
// adds INC every clock: 61 in 10 bits is 1.4997 Mbit/s at 25.175 MHz, and
// 1.4967 at 25.125.  The receiver sets the accumulator to half way at every
// edge it sees, so it samples each bit in its middle, whatever the device's
// clock.
//
// TWO CONNECTORS, ONE ENGINE.  The host starts every transaction and a device
// speaks only when spoken to, so one engine serves both: `port' in the
// control word says which it talks to, and only that one's line is
// listened to and driven.  Each has its own synchronisers, output enable
// and reset, and its line in the status word, for finding what is plugged
// in.  The keep-alive goes out on both.  Each wire is its own bus, so a
// device on each may have the same address.
//
// THE BUFFERS, a block RAM each way, so that neither's ports are shared: 15
// entries to send, {last, byte}, which stores to the data register append;
// and 15 received, from the PID on - the SYNC is not kept - which loads
// from it take in turn, and whose count is in the status word.  A byte past
// the fifteenth is dropped, with `error'; a low-speed packet is at most 11.
//
// GO SENDS THEM ALL, as packets: SYNC, from here, then the entries up to one
// with `last', then EOP; and the next packet two bits later, as a SETUP's
// token and its DATA0 must go.  An entry run out before a last one ends the
// packet there, with `error' - a packet the device will drop for its CRC.
// Then an answer is awaited.  It goes into the received buffer, and its EOP
// - `eop' - or 17 bits with nothing - `timeout' - ends the transaction:
// the interrupt.  GO again sends the same entries, for a retry or the next
// poll of an endpoint; CLEAR empties them for a new transaction.  Stores and
// loads of the buffers while the engine is busy are the program's mistake.
//
// THE ACK.  The host must start its ACK within 7.5 bit times of the device's
// EOP, which is shorter than an interrupt can promise.  So with ACK given
// with GO, an answer whose CRC16 was good - `crc_ok', which a handshake,
// with no CRC, never has - is ACKed here, two bits after its EOP, a packet
// of the port's own; one whose CRC was not is not, so the device sends the
// same data again with the same toggle, and nothing is lost.  `busy' stays
// set until the ACK has gone.
//
// TIME.  `frame_tick', a cycle about every millisecond, from outside: in
// tools/fpga-system.sv every 32 of the display's lines, 1.016 ms at 800
// clocks a line, as low speed needs no exact frame - only a keep-alive more
// often than 3 ms.  A system without a display would count the clock for
// it.  At each it sets `frame',
// and with `keepalive' on sends a bare EOP - the low-speed keep-alive,
// without which a device suspends after 3 ms - as soon as the bus is idle and
// no answer is awaited.  A GO meanwhile waits for it.  A connector's reset
// bit holds its line at SE0, which is a bus reset if held 10 ms - ten frames.
//
// THREE INTERRUPTS ON ONE LINE, each with its enable in the control word:
// `eop', `timeout' and `frame'.  All levels, cleared by writing 1s to them
// in the status word, as `error' is; GO clears `eop' and `timeout' itself.
//
// HALF DUPLEX, so the transmitter and receiver share the shift register, its
// bit count, the count of 1s and the line's last level; and the wait for an
// answer, when neither is busy, counts its 17 bits in the bit count and the
// count of 1s.
// =============================================================================

module usb #(parameter int ACC = 10, parameter logic [ACC-1:0] INC = 10'd61) (
    input  logic        clk,
    input  logic        frame_tick,   // about every millisecond: above
    input  logic        rst,
    input  logic        wr_data,      // bits 7:0 a byte to send, bit 8: the last
    input  logic        wr_status,    // 1s clear eop, timeout, frame and error
    input  logic        wr_ctrl,      // enables, keepalive, resets, port; GO, ACK, CLEAR
    input  logic [15:0] wword,
    input  logic        rd_data,      // a load took rx_byte
    output logic  [7:0] rx_byte,
    output logic [15:0] status,
    output logic        irq,
    input  logic  [1:0] dp_in, dm_in,
    output logic  [1:0] dp_out, dm_out, oe
);
    initial begin dp_out = 2'b00; dm_out = 2'b00; oe = 2'b00; end

    // --- the control word ----------------------------------------------------
    // 0 eop, 1 timeout, 2 frame: the interrupts' enables.  3 keepalive, on
    // both connectors.  4, 5 reset (SE0) on connector 0, 1.  6 the connector
    // the engine talks to.  Commands: 7 GO, 8 ACK (with GO), 9 CLEAR.
    logic ie_eop = 1'b0, ie_tmo = 1'b0, ie_frame = 1'b0, ka_en = 1'b0, port = 1'b0;
    logic [1:0] force_se0 = 2'b00;

    // --- the lines -------------------------------------------------------------
    logic [2:0] dps0 = 3'b000, dms0 = 3'b000, dps1 = 3'b000, dms1 = 3'b000;
    always_ff @(posedge clk) begin
        dps0 <= {dps0[1:0], dp_in[0]}; dms0 <= {dms0[1:0], dm_in[0]};
        dps1 <= {dps1[1:0], dp_in[1]}; dms1 <= {dms1[1:0], dm_in[1]};
    end
    wire [2:0] dps = port ? dps1 : dps0, dms = port ? dms1 : dms0;
    wire dp = dps[1], dm = dms[1];
    wire se0 = !dp && !dm;
    wire edge_seen = (dps[2] ^ dps[1]) | (dms[2] ^ dms[1]);

    // --- the bit clock ---------------------------------------------------------
    localparam int T_IDLE = 0, T_DATA = 1, T_SE0A = 2, T_SE0B = 3, T_J = 4;
    localparam int R_IDLE = 0, R_DATA = 1, R_EOP = 2;
    logic [2:0] ts = T_IDLE;
    logic [1:0] rs = R_IDLE;
    logic [ACC-1:0] acc = '0;
    logic tick = 1'b0;
    wire  txing = ts != T_IDLE;
    always_ff @(posedge clk)
        if (!txing && edge_seen) {tick, acc} <= {1'b0, 1'b1, {(ACC-1){1'b0}}};
        else                     {tick, acc} <= acc + INC;

    logic [7:0]  sh;                    // the byte going out, or coming in

    // --- the buffer --------------------------------------------------------------
    logic [3:0] tx_w = 4'd0, tx_r = 4'd0, rx_w = 4'd0, rx_r = 4'd0;
    logic       acking = 1'b0;          // the packet going is the hardware's ACK
    logic       rx_we;                  // a byte received is whole: in sh, which
                                        // holds it until the next tick
    // One block RAM each way.  `no_rw_check': nothing reads an entry in the
    // clock it is written, and without it yosys builds a bypass for that.
    (* ram_style = "block", no_rw_check *) logic [8:0] txm [0:15];
    (* ram_style = "block", no_rw_check *) logic [7:0] rxm [0:15];
    logic [8:0] q;
    logic [7:0] rq;
    always_ff @(posedge clk) begin
        q <= txm[tx_r];
        if (wr_data) txm[tx_w] <= wword[8:0];
        rq <= rxm[rx_r];
        if (rx_we) rxm[rx_w] <= sh;
    end
    assign rx_byte = rq;

    // --- the shared state --------------------------------------------------------
    logic [7:0]  sh_next;
    logic [2:0]  bc, ones;
    logic        lvl = 1'b0;
    logic        tlast, ending, kaq;
    logic        go = 1'b0, ack_want = 1'b0, ack_pend = 1'b0;
    logic        eop = 1'b0, crc_ok = 1'b0, timeout = 1'b0, frame = 1'b0, error = 1'b0;
    logic        ka_pend = 1'b0;
    logic [1:0]  nbyte;
    logic [15:0] crc;
    logic [1:0]  gap = 2'd0;
    logic        wt = 1'b0;          // an answer is awaited: {ones, bc} time it

    wire rbit = dp == lvl;
    assign sh_next = {rbit, sh[7:1]};
    wire more = tx_r != tx_w;
    wire quiet = !txing && rs == R_IDLE && gap == 2'd0 && !ka_pend;
    // On a bit's tick, as frame_tick comes at any clock: two whole bits of SE0.
    wire ka_go  = ka_pend && tick && !txing && rs == R_IDLE && !ack_pend && !wt;
    wire ack_go = ack_pend && quiet;
    wire tx_go  = go && quiet && !ack_pend && !wt && !force_se0[port];

    always_ff @(posedge clk) begin
        rx_we <= 1'b0;
        if (rst) begin
            ts <= T_IDLE; rs <= R_IDLE; go <= 1'b0; ack_want <= 1'b0; ack_pend <= 1'b0;
            eop <= 1'b0; timeout <= 1'b0; frame <= 1'b0; error <= 1'b0; ka_pend <= 1'b0;
            gap <= 2'd0; wt <= 1'b0; lvl <= 1'b0; acking <= 1'b0;
            tx_w <= 4'd0; tx_r <= 4'd0; rx_w <= 4'd0; rx_r <= 4'd0;
            ie_eop <= 1'b0; ie_tmo <= 1'b0; ie_frame <= 1'b0; ka_en <= 1'b0;
            force_se0 <= 2'b00; port <= 1'b0;
        end else begin
            if (wr_data) tx_w <= tx_w + 4'd1;
            if (rd_data) rx_r <= rx_r + 4'd1;
            if (rx_we) rx_w <= rx_w + 4'd1;
            if (wr_status) begin
                if (wword[1]) eop <= 1'b0;
                if (wword[3]) timeout <= 1'b0;
                if (wword[4]) frame <= 1'b0;
                if (wword[5]) error <= 1'b0;
            end
            if (wr_ctrl) begin
                {port, force_se0, ka_en, ie_frame, ie_tmo, ie_eop} <= wword[6:0];
                if (wword[7]) begin
                    go <= 1'b1; ack_want <= wword[8]; tx_r <= 4'd0;
                    eop <= 1'b0; timeout <= 1'b0;
                end
                if (wword[9]) tx_w <= 4'd0;
            end

            // The frame.
            if (frame_tick) begin frame <= 1'b1; ka_pend <= ka_en; end
            if (tick) begin
                if (gap != 2'd0) gap <= gap - 2'd1;
                // The wait for an answer, in the bit counters, idle until
                // one starts: from 0, the 17th tick finds 16.
                if (wt) begin
                    if (ones == 3'd2) begin wt <= 1'b0; timeout <= 1'b1; end
                    else {ones, bc} <= {ones, bc} + 6'd1;
                end
            end

            // --- the transmitter: SYNC from here, then the bytes -----------------
            if (ka_go) begin
                ts <= T_SE0A; kaq <= 1'b1; ka_pend <= 1'b0;
            end else if (ack_go || tx_go) begin
                ts <= T_DATA; kaq <= 1'b0; lvl <= 1'b0;
                sh <= 8'h80; tlast <= 1'b0; acking <= ack_go; ack_pend <= 1'b0;
                if (tx_go) go <= 1'b0;
                bc <= 3'd0; ones <= 3'd0; ending <= 1'b0;
            end else if (tick) case (ts)
                T_DATA:
                    if (ones == 3'd6) begin lvl <= !lvl; ones <= 3'd0; end
                    else if (ending) ts <= T_SE0A;
                    else begin
                        if (!sh[0]) begin lvl <= !lvl; ones <= 3'd0; end
                        else ones <= ones + 3'd1;
                        sh <= {1'b0, sh[7:1]};
                        bc <= bc + 3'd1;
                        if (bc == 3'd7) begin
                            if (tlast) ending <= 1'b1;
                            else if (acking) begin sh <= 8'hd2; tlast <= 1'b1; end
                            else if (more) begin
                                sh <= q[7:0]; tlast <= q[8]; tx_r <= tx_r + 4'd1;
                            end else begin ending <= 1'b1; error <= 1'b1; end
                        end
                    end
                T_SE0A: ts <= T_SE0B;
                T_SE0B: begin ts <= T_J; lvl <= 1'b0; end
                T_J: begin
                    ts <= T_IDLE; acking <= 1'b0;
                    if (!kaq && !acking) begin
                        if (more) begin go <= 1'b1; gap <= 2'd1; end    // the next packet
                        else begin wt <= 1'b1; {ones, bc} <= 6'd0; end   // an answer may follow
                    end
                end
                default: ts <= T_IDLE;
            endcase

            // --- the receiver: from the PID on into the buffer ----------------------
            if (!txing) case (rs)
                R_IDLE:
                    if (dp && !dm && !force_se0[port]) begin
                        rs <= R_DATA; lvl <= 1'b0; bc <= 3'd0; ones <= 3'd0;
                        nbyte <= 2'd0; crc <= 16'hffff; wt <= 1'b0;
                        rx_w <= 4'd0; rx_r <= 4'd0;
                    end
                R_DATA:
                    if (tick) begin
                        if (se0) begin
                            rs <= R_EOP; eop <= 1'b1;
                            crc_ok <= crc == 16'h800d;
                            if (ack_want && crc == 16'h800d) ack_pend <= 1'b1;
                            ack_want <= 1'b0;
                        end else begin
                            lvl <= dp;
                            if (ones == 3'd6) ones <= 3'd0;
                            else begin
                                ones <= rbit ? ones + 3'd1 : 3'd0;
                                sh <= sh_next;
                                bc <= bc + 3'd1;
                                if (nbyte == 2'd2)
                                    crc <= {crc[14:0], 1'b0} ^ (rbit ^ crc[15] ? 16'h8005 : 16'h0);
                                if (bc == 3'd7) begin
                                    if (nbyte != 2'd2) nbyte <= nbyte + 2'd1;
                                    if (nbyte != 2'd0) begin
                                        if (rx_w == 4'd15) error <= 1'b1;
                                        else rx_we <= 1'b1;
                                    end
                                end
                            end
                        end
                    end
                R_EOP:
                    if (dm && !dp) begin rs <= R_IDLE; gap <= 2'd2; end
                default: rs <= R_IDLE;
            endcase
        end
    end

    // The pins from flops.  Keep-alive on both connectors; packets on `port'.
    wire se0_state = ts == T_SE0A || ts == T_SE0B;
    always_ff @(posedge clk) begin
        oe[0]     <= force_se0[0] || txing && (kaq || !port);
        oe[1]     <= force_se0[1] || txing && (kaq ||  port);
        dp_out[0] <= !(force_se0[0] || se0_state) && lvl;
        dm_out[0] <= !(force_se0[0] || se0_state) && !lvl;
        dp_out[1] <= !(force_se0[1] || se0_state) && lvl;
        dm_out[1] <= !(force_se0[1] || se0_state) && !lvl;
    end

    wire busy = go || txing || wt || rs != R_IDLE || ack_pend;
    assign status = {2'b0, rx_w, dms1[1], dps1[1], dms0[1], dps0[1],
                     error, frame, timeout, crc_ok, eop, busy};
    assign irq = ie_eop & eop | ie_tmo & timeout | ie_frame & frame;
endmodule
