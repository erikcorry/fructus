// =============================================================================
// fpga-system.sv - the processor, its 64 KB, the display and its frame buffers
// =============================================================================
//
// NOT YET THE DESIGN'S TOP LEVEL; a measuring and testing one, like
// tools/fpga-top.sv, but with everything the part will hold.  Written by hand.
// It needs rtl/*.sv built with FRUCTUS_BLIT defined, rtl/video/*.sv, and the
// floorplan in tools/fpga-system.py; tests/blit-check.mjs simulates it.
//
// FOUR SPRAMs.  ram_lo and ram_hi are the processor's 64 KB, split on address
// bit 15.  fba and fbb are frame buffers A and B, used alike: the display
// shows one, and the processor may reach the other.
//
// THE MODE is the register at 0x0480.  Bit 2 says which buffer is shown - 0
// B, 1 A - and bits 1:0 what happens to the OTHER one:
//
//     0  CPU        nothing: the processor's data is its own memory
//     1  COPY       every word the display reads is written into it too; only
//                   while A is shown - with B shown this is CPU
//     2  BLIT       the processor's data above 0x8000 is it
//     3  WRITETHRU  as CPU, but every write above 0x8000 is made to it instead
//
// COPY publishes A to B: held for a frame, it leaves in B every word the
// display fetches, which is all a shown buffer is ever read for (docs/vga.md,
// "Double buffering").  So a program may keep A as its latest image, draw
// each frame's change there, and copy it to B in one frame - or use the two
// alike, bringing each up from two frames ago itself, and never copy.  COPY
// ONLY RUNS ONE WAY because the other way buys nothing - either buffer can be
// the one kept latest - and cost 45 logic cells, for a 16-bit mux in front of
// A's data and a third arm on its address.
// WRITETHRU suits drawing that never reads back: the processor's loads above
// 0x8000 - its code, its constants - are its own, at full speed, and its
// stores there go to the buffer alone, so ram_hi above 0x8000 is read-only.
//
// THE SHOWN BUFFER AND THE COPY CHANGE ONLY IN VERTICAL SYNC, when the display
// reads nothing, so a copy is always of whole frames, vsync to vsync, and a
// change never cuts a read in two; hold COPY for two frame times to be sure of
// one.  The rest takes effect at once.  A processor write to a buffer being
// shown or copied into is dropped, so after a change of buffer, or after
// COPY, BLIT and WRITETHRU wait for the next vertical sync.  There is no
// status register to show it yet.
//
// THE MEMORY MAP.  The processor sees its own 64 KB, always, for instruction
// fetch.  Its data accesses do too, except in BLIT mode, when the top 32 KB of
// data - loads and stores, not fetches - is the buffer not shown, and in
// WRITETHRU, when the stores are:
//
//     0x0000 - 0x03ff   ram_lo, the zero page: [rb, #imm10] with rb = 0x200
//                       reaches all of it (isa/fructus.toml, [[reloc]])
//     0x0400 - 0x04ff   the I/O page, isa/fructus.toml's [cpu.io]: the GPU's
//                       registers at 0x0480 - 0x04ef, docs/vga.md "Registers",
//                       written through into ram_lo as well.  The shadows'
//                       words at 0x0410 are the processor's own, and ram_lo
//                       beneath them; the guards are ram_lo, which the
//                       processor traps on touching
//     0x0500 - 0x7fff   ram_lo
//     0x8000 - 0xffff   ram_hi; in blit mode, data is the buffer not shown,
//                       and in writethru, stores are
//
// So everything from 0x0500 up is one linear area for a program that never
// uses blit mode.
//
// So a program in blit mode keeps its code anywhere, and its data, its
// constants and its stack below 0x8000 - the stack because compiled code
// reaches its frame with ordinary loads and stores.  pop keeps its ordinary
// routine, and so would read the processor's own memory at any address,
// while a push's stores above 0x8000 would go to the buffer.  Nothing checks.
//
// THE REGISTERS ARE WRITTEN THROUGH INTO ram_lo, so a register reads back as
// what was last written to it from the memory itself, which is what keeps its
// address decode off the memory's write enable.  Only the words the hardware
// changes have a read path: the status register, the arrays' three
// addresses, and the UART's and the USB port's data and status.  They are
// chosen in the cycle a load's word arrives, from the processor's `mar',
// which then holds the address the word was read at, and reach the processor
// ONLY ON THE LATE PORT, `mem_late', through `held': so a load reads them
// only while the mode's LATE BIT, bit 3, is set - and blit mode sets it too.
// Without it a load of one of them is ram_lo's, what was last written there,
// and a load of a data register takes no byte.  On `mem_data' as well, the
// port loads read on time, the choice was on the load's bypass into decode
// once ld wrote its register as its word arrived (68fad41): every seed's
// critical path with the UART and USB, 24.04 MHz, against 29.05 with the
// late bit.  Decoded from the processor's address a cycle earlier instead,
// they were timed through the fetch's arms of its address mux: 28.59 MHz
// against 29.70 then.  An array's data register reads as the word last
// written to it, and moves nothing: the block RAMs' read ports are the
// display's.
//
// EVERY WRITE TO THE REGISTERS AND THE FRAME BUFFERS LANDS A CYCLE LATE, out of
// flops (`addr_w`, `wword_w`, `we_w`), so nothing combinational joins the
// processor's address to anything but its own two SPRAMs.  That was worth 3.9
// MHz in the whole system; see docs/vga.md, "The whole system on a UP5K".
//
// BLIT MODE'S LOADS COME BACK A CYCLE LATE - ld, ld8 and ldm, whose routines
// in rtl/ucode.sv say so - on the processor's `mem_late`: the
// buffer is addressed from `addr_w`, so its word is there two edges after
// the address, and a word from ram_lo is held a cycle to arrive with it.
// Which one is a flop too; the processor picks the byte itself.  rtl/cpu.sv's
// own header has why the word goes to a port of its own.
//
// A LOAD SEES A MODE WRITE FROM THE FOURTH INSTRUCTION AFTER IT: the register
// is written a cycle after the store's access, which can come four cycles
// after the store dispatches, and the processor samples it as a load
// dispatches.  Nearer, the load runs whole in the old mode or the new.  So
// the late bit's window is: set it, three instructions, the loads, clear it -
// crt/include/fructus/io.h; tests/boot-check.mjs --jumpers runs its sequence.
//
// THE EXCEPTION VECTORS ARE THE PROCESSOR'S IN EVERY MODE.  Each, at the top
// of memory, is a jump it fetches and executes rather than an address it
// loads, and entering an exception reads no memory at all - the registers it
// saves go to shadows.  So blit mode cannot redirect them.  The mode does
// stay set through an interrupt: a handler that touches memory above 0x8000
// saves, clears and restores it itself.  tests/blit-check.mjs takes both brk
// and the interrupt line in blit mode.
//
// THE TIMING COMES UP AS 640x480 at 60 Hz, so the display runs sensibly
// before software has written it.
//
// WITH FRUCTUS_UART, A SERIAL LINE: rtl/uart.sv, on ports uart_rx and
// uart_tx, and uart_cts_n, its `hold' for the converter's CTS#, open drain:
// the board's pin 41 is one of the RGB pins, which can be nothing else, and
// a pull-up there makes an unconfigured FPGA, or one that never pulls it
// low, a wait.  Its words at 0x0420 - 0x0429 in the processor's half of the I/O
// page, [cpu.io] in isa/fructus.toml.  Written and read like the GPU's
// registers; without the define, this file's netlist is what it was.
//
// WITH FRUCTUS_USB, A LOW-SPEED USB HOST PORT: rtl/usb.sv, two connectors on
// one engine, on ports usb_dp and usb_dm, and usb_dp2 and usb_dm2, which
// want 22 ohms in series and 15k to ground each; its words at 0x0430 -
// 0x0435.  With either option or both.
//
// WITH FRUCTUS_USBFS AS WELL, THE HOST IS FULL SPEED TOO: rtl/usbfs.sv in
// place of rtl/usb.sv, its registers a superset of that one's, on the same
// ports and words; it sends on clk12, so only with FRUCTUS_HDMI, and samples
// each wire twice a clock by its pad's DDR input registers.
//
// AND WITH FRUCTUS_USBDEV, A DEVICE AND NOT A HOST: the same module's other
// role, on Model B's USB-C, ports usbd_dp and usbd_dm, for a PC to write the
// flash through; usbd_pu is the 1.5k to D+, driven high to attach.  The
// USB-A sockets have no ports.  The same three words, with other meanings.
//
// WITH FRUCTUS_SPI, AN SPI PORT: rtl/spi.sv, on the flash's pins, which
// rtl/spiboot.sv has while it boots, and with ports spi_cs0_n and spi_cs1_n
// for a header's devices; its words at 0x0438 - 0x043b.  The header's third
// select is on the irq pin, which is then an output while it is selected.
//
// THE IRQ PIN IS ACTIVE LOW: the board pulls it high, and a device on the SPI
// header, whose pin 7 is the interrupt in Digilent's interface, pulls it low
// for as long as it wants service.
//
// WITH FRUCTUS_HDMI, THE DISPLAY LEAVES ON HDMI AND NOT THE DACS: rtl/video/tmds.sv
// and its ROM, on ports tmds_p and tmds_n, with a PLL on clk12 making every clock;
// tools/fpga-hdmi.pcf has the pins.  A palette entry may no longer be 252 - 255.
//
// WITH FRUCTUS_HDMI AND FRUCTUS_VGA, ON BOTH: the DACs' pins as well, with
// board/fructus.pcf's VGA pins, from the same pixel byte in the same cycle
// as HDMI's, at the PLL's 25.2 MHz - 0.1% over VGA's 25.175, which a monitor
// takes, as it does over HDMI.  Model A has both connectors, and
// a-chooser, tools/builds.mjs, uses them so.
//
// WITH FRUCTUS_JUMPERS, MODEL B'S J11: ports jmp_slot0_n and jmp_updater_n,
// read at [cpu.io] jumpers, 0x0436, a bit a jumper fitted.  Not on Model A,
// whose pins 2 and 3 are the sound's.  crt/include/fructus/jumpers.h.
//
// WITH FRUCTUS_HDMI AND FRUCTUS_AUDIO, THE SOUND GOES OVER HDMI: the engine
// paced to 4 x 48 kHz, rtl/decimate.sv to 48 kHz, rtl/video/island.sv into the
// blanking.  No audio_out, no amplifier: 0x043c bit 0, the amplifier's enable
// on the DAC board, turns the data islands on at the next vsync, and clear
// the stream is DVI.  ideas/hdmi-audio.md.
//
// AND WITH FRUCTUS_DAC AS WELL, IT LEAVES BY THE JACK: audio_out and the
// amplifier's enable, as without HDMI, no filter and no islands, and HDMI is
// DVI.  The engine keeps HDMI's pace, so that a program plays at the same
// pitch on a-game as on b-game, tools/builds.mjs.
//
// WITH FRUCTUS_BUZZER, AND NO SOUND ENGINE, A BUZZER on Model A's audio_out,
// the jack's and the speaker amplifier's: 0x043c bit 0 is the amplifier's
// enable, as with the engine, and bit 1 the tone.  It needs FRUCTUS_USB, whose
// frame counter is its pitch.
// =============================================================================

`ifdef FRUCTUS_AUDIO
`ifdef FRUCTUS_HDMI
`ifndef FRUCTUS_DAC
`define FRUCTUS_ISLANDS                 // the sound over HDMI
`endif
`endif
`endif

module top #(parameter bit BOOT = 1)    // 0: memory is preloaded, as the tests do
           (
`ifdef FRUCTUS_HDMI
            input logic clk12, output wire [3:0] tmds_p, tmds_n,
`ifdef FRUCTUS_VGA
            output logic hsync_n, vsync_n, output logic [2:0] red, green, blue,
`endif
`else
            input logic clk,
            output logic hsync_n, vsync_n, output logic [2:0] red, green, blue,
`endif
            input logic din,
`ifdef FRUCTUS_SPI
            inout wire irq,             // and the header's third chip select
`else
            input logic irq,
`endif
            output wire flash_sck, flash_cs_n, flash_mosi, input logic flash_miso
`ifdef FRUCTUS_UART
            , input logic uart_rx, output logic uart_tx, inout wire uart_cts_n
`endif
`ifdef FRUCTUS_USB
`ifdef FRUCTUS_USBDEV
            , inout wire usbd_dp, usbd_dm, output wire usbd_pu
`else
            , inout wire usb_dp, usb_dm, usb_dp2, usb_dm2
`endif
`endif
`ifdef FRUCTUS_SPI
            , output wire spi_cs0_n, spi_cs1_n
`endif
`ifdef FRUCTUS_AUDIO
`ifndef FRUCTUS_ISLANDS
            , output logic audio_out, output logic amp_sd_n
`endif
`endif
`ifdef FRUCTUS_BUZZER
            , output logic audio_out, output logic amp_sd_n
`endif
`ifdef FRUCTUS_JUMPERS
            , input wire jmp_slot0_n, jmp_updater_n
`endif
           );

`ifdef FRUCTUS_HDMI
    // THE ONE PLL MAKES THE SERIAL CLOCK, 12 x 84 / 8 = 126 MHz, and rtl/video/tmds.sv
    // divides that by 5 for the pixel clock, which is everything else's: 25.2 MHz,
    // 0.1% over the 25.175 of 640x480.
    wire clk5, clk;
    SB_PLL40_CORE #(.FEEDBACK_PATH("SIMPLE"), .DIVR(4'd0), .DIVF(7'd83), .DIVQ(3'd3),
                    .FILTER_RANGE(3'd1))
        pll (.REFERENCECLK(clk12), .PLLOUTGLOBAL(clk5), .RESETB(1'b1), .BYPASS(1'b0));
    wire [7:0] tmds_addr;
    wire [29:0] isl_word;
    tmds hdmi (.ser(clk5), .pclk(clk), .addr(tmds_addr), .isl(isl_word), .tmds_p, .tmds_n);
`ifndef FRUCTUS_VGA
    wire hsync_n, vsync_n;
`endif
    wire d_hs, d_vs, d_lead;
`endif

    // THE PROCESSOR'S MEMORY IS FILLED FROM THE FLASH AT POWER-UP, and again
    // whenever din is held: rtl/spiboot.sv.  While `boot` is set the
    // processor's stores - its boot loop, rtl/cpu.sv - write the flash's byte
    // and not their own, and the register block and the frame buffers take no
    // write, so an image's bytes in the I/O page set no mode.
    // A SOFT BOOT, with FRUCTUS_SPI: a store to [cpu.io] spi_boot reads the
    // image at its low byte's 64 KB page instead - the chooser's way to
    // start an entry, crt/include/fructus/spi.h's fructus_spi_boot.  A flop
    // here, `go', which spiboot keeps the page of.
    // A WARM BOOT, in a build that is not WARMBOOT - bitstream 0's, a
    // chooser's: a word stored there with bits 9:8 not 0 reconfigures the
    // FPGA, SB_WARMBOOT, from that bitstream, and leaves spiboot alone; the
    // new bitstream reads its page from the record the program left at word
    // 0, fructus_warm_boot.  A byte store has no high lane, so it is always a
    // soft boot.  S1:S0 are set a cycle before BOOT rises, and BOOT stays.
    logic rst_q = 1'b0, start = 1'b0;
    logic rst = 1'b0, boot = 1'b0;
    logic go = 1'b0; logic [7:0] go_page = 8'h00;
    wire go_d; wire [7:0] go_page_d;
    wire wb_d; wire [1:0] wb_sel_d;
    logic wb_go = 1'b0, wb_boot = 1'b0; logic [1:0] wb_sel = 2'd0;
    always_ff @(posedge clk) begin rst_q <= din; start <= rst_q; go <= go_d; go_page <= go_page_d; end
    always_ff @(posedge clk) begin
        wb_go <= wb_d;
        if (wb_d) wb_sel <= wb_sel_d;
        wb_boot <= wb_boot | wb_go;
    end
    wire [7:0] boot_byte; wire spi_on;
    wire [15:0] word0;                   // ram_lo's word, which is word 0 under reset
`ifdef FRUCTUS_WARMBOOT
    localparam bit WARM = 1;
`else
    localparam bit WARM = 0;
`endif
`ifdef FRUCTUS_SPI
    wire sb_mosi;                        // spiboot's, which the pin has while it reads
`endif
    if (BOOT) begin : g_boot
        // rst AND boot AGAIN, A CYCLE LATER, FROM FLOPS THAT START AT 0.
        // spiboot's start at 1, which an iCE40 flop cannot: yosys keeps them
        // inverted, with a LUT after, so the reset reached the processor as a
        // LUT's output out at spiboot's corner - 11 ns of the critical path in
        // 12 seeds of 16 before the processor's first cell.  Both a cycle
        // later keeps them in step with each other, and moves the processor's
        // write of byte m to cycle 46 + 8m, still inside byte_q's 42 .. 49 +
        // 8m.  At power-up the processor has a cycle out of reset with every
        // flop at 0, in which it does nothing.  The system measures the same,
        // 29.63 MHz (28.0 .. 30.6) against 29.70, and 4464 cells against 4489,
        // medians of sixteen, and no seed's critical path starts at the reset.
        wire sb_rst, sb_boot, sb_home;
        // WARMBOOT (a bitstream other than the chooser's): the button goes
        // back to bitstream 0, as does a boot with no record at word 0.
        // Otherwise SB_WARMBOOT is the warm boot's of spi_boot, above.
        wire sb_start = WARM ? 1'b0 : start;
        SB_WARMBOOT wb (.BOOT(WARM ? start | sb_home : wb_boot),
                        .S1(WARM ? 1'b0 : wb_sel[1]), .S0(WARM ? 1'b0 : wb_sel[0]));
`ifdef FRUCTUS_SPI
        spiboot #(.WARM(WARM)) sb (.clk, .start(sb_start), .go, .go_page, .rst(sb_rst), .boot(sb_boot), .on(spi_on), .mosi(sb_mosi),
                    .miso(flash_miso), .byte_q(boot_byte), .word0, .home(sb_home));
`else
        spiboot #(.WARM(WARM)) sb (.clk, .start(sb_start), .go, .go_page, .rst(sb_rst), .boot(sb_boot), .on(spi_on), .mosi(flash_mosi),
                    .miso(flash_miso), .byte_q(boot_byte), .word0, .home(sb_home));
`endif
        always_ff @(posedge clk) begin rst <= sb_rst; boot <= sb_boot; end
    end else begin : g_noboot
        always_ff @(posedge clk) rst <= start;
`ifdef FRUCTUS_SPI
        assign spi_on = 1'b0, boot_byte = 8'h00, sb_mosi = 1'b0;
`else
        assign spi_on = 1'b0, boot_byte = 8'h00, flash_mosi = 1'b0;
`endif
    end
`ifndef FRUCTUS_SPI
    assign go_d = 1'b0, go_page_d = 8'h00, wb_d = 1'b0, wb_sel_d = 2'd0;
    // The flash's clock, high in the low half of each cycle the read is on.
    // With FRUCTUS_SPI it is the SPI port's too, below.
    SB_IO #(.PIN_TYPE(6'b0100_01)) sck_pad (.PACKAGE_PIN(flash_sck), .OUTPUT_CLK(clk),
                                             .D_OUT_0(1'b0), .D_OUT_1(spi_on));
    assign flash_cs_n = ~spi_on;
`endif
    // ONE INTERRUPT LINE A SOURCE, each entered at a vector of its own,
    // [cpu.vectors] irq0 + 4n, n from [cpu.irq].  A flop says some line is
    // high and another which, the lowest, from the same edge, so that the
    // processor's dispatch sees a flop and nothing in front of it: as a LUT
    // after the flop, ie and rx_full were most seeds' critical path.
    logic irq_q, irq_s;
    logic [2:0] irq_n;
    logic pin_ie;                        // [cpu.io] irq_pin bit 0: below
    wire irq_in;                         // the pin, low to interrupt
    wire line_irq;                       // the display's: below
    wire uart_rx_irq, uart_tx_irq, usb_irq;
`ifndef FRUCTUS_SPI
    assign irq_in = irq;                 // else from its pad, with the SPI port
`endif
`ifndef FRUCTUS_UART
    assign uart_rx_irq = 1'b0; assign uart_tx_irq = 1'b0;
`endif
`ifndef FRUCTUS_USB
    assign usb_irq = 1'b0;
`endif
    logic [7:0] lines;
    logic [2:0] first;
    always_comb begin
        lines = 8'd0;
        lines[`FRUCTUS_IRQ_UART_RX] = uart_rx_irq;
        lines[`FRUCTUS_IRQ_LINE]    = line_irq;
        lines[`FRUCTUS_IRQ_UART_TX] = uart_tx_irq;
        lines[`FRUCTUS_IRQ_USB]     = usb_irq;
        lines[`FRUCTUS_IRQ_PIN]     = irq_q & pin_ie;
        first = 3'd0;
        for (int n = 7; n >= 0; n--) if (lines[n]) first = n[2:0];
    end
    always_ff @(posedge clk) begin irq_q <= ~irq_in; irq_s <= |lines; irq_n <= first; end

    wire [15:0] addr; wire [15:0] wdata; wire [1:0] lanes;
    wire we = |lanes;
    wire [3:0] mask = {lanes[1], lanes[1], lanes[0], lanes[0]};
    wire hi = addr[15];
    // WHICH SPRAM A WRITE GOES TO IS THE PROCESSOR'S mar[15], `whi`, and not
    // addr[15]: a write's address is always mar, but nextpnr cannot know that,
    // and timed the fetch's arms of the address mux - a predicted jump's
    // target, from the instruction buffer - into ram_hi's write enable, the
    // critical path of 14 seeds of 16.  From the flop the system measures
    // 28.59 MHz (27.7 .. 29.2), 4461 cells, against 26.48 (25.4 .. 26.9),
    // 4482, medians of sixteen.
    wire whi;

    // The mode, decoded as it is written, so that each use is one flop.
    // `want_a`: A is to be shown.  The others are what happens to the buffer
    // not shown.  `fb_st`: stores above 0x8000 go to it, and not to ram_hi -
    // BLIT and WRITETHRU, one flop so that ram_hi's write enable is one LUT.
    logic want_a = 1'b0, copy = 1'b0, blit = 1'b0, fb_st = 1'b0;
    // `late': every load takes its word on the late port - bit 3, or blit
    // mode.  It is the processor's `blit'.
    logic late_m = 1'b0;

    // --- the processor's own 64 KB ----------------------------------------------
    wire [15:0] lo_word, hi_word;
    assign word0 = lo_word;
    wire [15:0] mdata = boot ? {boot_byte, boot_byte} : wdata;
    SB_SPRAM256KA ram_lo (.ADDRESS(addr[14:1]), .DATAIN(mdata),
                          .MASKWREN(we && !whi ? mask : 4'h0), .WREN(we && !whi),
                          .CHIPSELECT(1'b1), .CLOCK(clk), .STANDBY(1'b0),
                          .SLEEP(1'b0), .POWEROFF(1'b1), .DATAOUT(lo_word));
    SB_SPRAM256KA ram_hi (.ADDRESS(addr[14:1]), .DATAIN(mdata),
                          .MASKWREN(we && whi && !fb_st ? mask : 4'h0), .WREN(we && whi && !fb_st),
                          .CHIPSELECT(1'b1), .CLOCK(clk), .STANDBY(1'b0),
                          .SLEEP(1'b0), .POWEROFF(1'b1), .DATAOUT(hi_word));

    // The SPRAM a read came from is chosen a cycle later, with the data.  The
    // processor takes the whole word and picks its own byte.
    logic src;
    always_ff @(posedge clk) src <= hi;
    // `io_q': the word arriving is one of the registers with a read path, and
    // `io_word' is it; see the registers below.  Both are decoded from `ra`,
    // the processor's mar, which in the cycle a load's word arrives is the
    // address it was read at.  They reach only the late port.
    // The microcoded processor, FRUCTUS_MICRO, has no mar, and `ra` is addr_w.
    wire [15:0] ra; wire rld;          // rld: a load's word arrives
    wire io_q; wire [15:0] io_word;
    wire [15:0] rdata = src ? hi_word : lo_word;
    wire [15:0] dword = rdata;         // a load's on time: the processor's mem_data

`ifdef FRUCTUS_JUMPERS
    // --- Model B's J11, with FRUCTUS_JUMPERS -------------------------------------
    // Two pins, each pulled up on the board (and here, should the board have
    // no J11) and to ground through a jumper: [cpu.io] jumpers, read-only,
    // bit 0 pins 1-2 fitted and bit 1 pins 3-4, 1 for fitted, so that where
    // the word is plain memory - other builds, the simulator - it reads none.
    // Synchronised, as a jumper moves whenever it likes.  Read beside the
    // other registers, in `held', so the decodes below are as they were.
    // fructus/jumpers.h.
    localparam [15:0] J_ADDR = `FRUCTUS_IO_JUMPERS;
    wire j_slot0, j_updater;
    SB_IO #(.PIN_TYPE(6'b0000_01), .PULLUP(1'b1)) jslot0_pad (.PACKAGE_PIN(jmp_slot0_n), .D_IN_0(j_slot0));
    SB_IO #(.PIN_TYPE(6'b0000_01), .PULLUP(1'b1)) jupd_pad (.PACKAGE_PIN(jmp_updater_n), .D_IN_0(j_updater));
    logic [1:0] jmp_meta = 2'd0, jumpers = 2'd0;
    always_ff @(posedge clk) begin jmp_meta <= ~{j_updater, j_slot0}; jumpers <= jmp_meta; end
    wire jmp_hit = ra[15:1] == J_ADDR[15:1];
`endif

    // --- the late reads: the late bit's, and blit mode's ------------------------
    // A word of the processor's own memory, or a register, held a cycle; or
    // in blit mode, above 0x8000, the buffer's.
    wire [15:0] fb_cpu_word;
    logic hi1, hi2, fbq;
    logic [15:0] held;
`ifdef FRUCTUS_MICRO
    // THE MICROCODED PROCESSOR TAKES A WORD A BYTE AT A TIME, and a register's
    // two must be of one moment: a device that finished between them would
    // show the old byte and no longer busy.  So `held' keeps the word read
    // for the first through the second, and `rld' is with the first.
    wire second;
`else
    wire second = 1'b0;
`endif
    always_ff @(posedge clk) begin
        hi1 <= hi;  hi2 <= hi1;
        if (!second)
`ifdef FRUCTUS_JUMPERS
        held <= jmp_hit ? {14'd0, jumpers} : io_q ? io_word : rdata;
`else
        held <= io_q ? io_word : rdata;
`endif
        fbq <= blit;
    end
    wire [15:0] late = (hi2 & fbq) ? fb_cpu_word : held;

    wire halted, trapped;               // nothing reads them but the tests
    // THE PROCESSOR IS SYNTHESISED AS A HIERARCHY OF ITS OWN.  Flattened into
    // the system, abc mapped its decode and register read deeper - ten and
    // eleven cells from the SPRAM to an operand flop, against seven for the
    // processor alone behind the same two SPRAMs - and the system placed at
    // 24.44 MHz, below the pixel clock; 25.38 without blit mode.  Kept apart
    // it maps as it does alone: eight cells, 27.70 MHz, 26.9 to 29.1 over
    // sixteen seeds, floorplanned.  The price is the optimisations across its
    // ports, which here are wiring.
    (* keep_hierarchy *)
    cpu u (.clk(clk), .rst(rst), .boot(boot), .mem_addr(addr), .mem_whi(whi), .mem_rld(rld),
`ifdef FRUCTUS_MICRO
                .mem_2nd(second),
`else
                .mem_rmar(ra),
`endif
                .mem_rdata(rdata),
                .mem_wdata(wdata), .mem_we(lanes), .blit(late_m), .mem_late(late), .mem_data(dword),
                .irq(irq_s), .irqn(irq_n),
                .halted(halted), .trapped(trapped), .result(),
                .retire(), .retire_pc());

    // --- the irq pin's enable, [cpu.io] irq_pin: off at reset, as every
    // interrupt's is, so a board whose pin floats low interrupts only a
    // program that asks.  Written through, so a load reads it back.
    always_ff @(posedge clk)
        if (rst) pin_ie <= 1'b0;
        else if (we_w && mask_w[0] && addr_w[15:1] == (`FRUCTUS_IO_IRQ_PIN >> 1)) pin_ie <= wword_w[0];

    // --- the registers, a cycle after the processor's write ----------------------
    // `to_a_w`: the processor's buffer, the one not to be shown, is A - with
    // the write, and a cycle later still for blit mode's late reads.
    // ONE REGISTER TO A WORD, at its even address, and a register is written
    // when that address's lane is - by an aligned `st', the whole word, or by
    // `st8', whose byte the processor puts in both lanes, so a register of 8
    // bits or fewer may take either.  A write to the odd byte alone is
    // dropped.  See [cpu.io] in isa/fructus.toml for why.
    logic [15:0] addr_w; logic [15:0] wword_w; logic [3:0] mask_w; logic we_w, fb_w, to_a_w, to_a_2;
    always_ff @(posedge clk) begin
        addr_w <= addr; wword_w <= wdata; we_w <= we & ~boot; mask_w <= mask;
        fb_w <= fb_st; to_a_w <= !want_a; to_a_2 <= to_a_w;
    end
`ifdef FRUCTUS_MICRO
    assign ra = addr_w;                // the address read at the last edge
`endif
    // [0] front porch, [1] sync, [2] back porch, [3] pixels or lines.
    logic [3:0][9:0] h_len = {10'd640, 10'd48, 10'd96, 10'd16};
    logic [3:0][9:0] v_len = {10'd480, 10'd33, 10'd2,  10'd10};
    // The arrays' addresses, each incremented by a write to its data register
    // and wrapping at its array's size.
    logic [8:0] pal_i; logic [9:0] pat_i; logic [5:0] attr_i;
    // The font's address: 0x6000, the 4 KB below the line tables, until
    // software says otherwise - room for 256 glyphs of 16 rows.  Its bit 15 is
    // ignored, like every pointer's.
    logic [14:0] font = 15'h6000;
    // The line interrupt's enable and pending flag: below, with the display.
    // The enable is off at reset as well as at configuration, so that a
    // program started by another's reset doesn't inherit it.
    logic line_ie = 1'b0, line_ip = 1'b0;
    // 0x0480 - 0x04ff, the GPU's half of the page and its top guard.
    wire rw = we_w && mask_w[0] && addr_w[15:7] == 9'h009;
    always_ff @(posedge clk)
        if (rst) line_ie <= 1'b0;
        else if (rw && addr_w[7:0] == 8'h86) line_ie <= wword_w[0];
    // 0x90 - 0x9e: timing - a block per length, since iverilog refuses a
    // variable index into a packed array on the left.
    for (genvar i = 0; i < 4; i++) begin : g_len
        wire sel = rw && addr_w[7:4] == 4'h9 && addr_w[2:1] == 2'(i);
        always @(posedge clk) if (sel) begin
            if (!addr_w[3]) h_len[i] <= wword_w[9:0];
            else            v_len[i] <= wword_w[9:0];
        end
    end
    wire pal_we  = rw && addr_w[7:0] == 8'ha2;
    wire pat_we  = rw && addr_w[7:0] == 8'ha6;
    wire attr_we = rw && addr_w[7:0] == 8'haa;
    // THE MODE IS CLEARED BY RESET, as at power-up, and the soft boot's reset
    // comes before its first byte: left in BLIT or WRITETHRU, `fb_st' kept the
    // image's top half out of ram_hi, and the program booted found a mode it
    // had not chosen.  The palette, the font's address and the timing stay
    // as they were.  tests/reboot-check.mjs.
    always_ff @(posedge clk)
        if (rst) {want_a, copy, blit, fb_st, late_m} <= 5'd0;
        else if (rw && addr_w[7:0] == 8'h80) begin
            want_a <= wword_w[2];
            fb_st <= wword_w[1];
            {blit, copy} <= wword_w[1:0] == 2'd1 ? {1'b0, wword_w[2]}
                          : wword_w[1:0] == 2'd2 ? 2'b10 : 2'b00;
            late_m <= wword_w[3] || wword_w[1:0] == 2'd2;
        end
    always_ff @(posedge clk) if (rw) begin
        if (addr_w[7:0] == 8'h82) font <= wword_w[14:0];
        if (addr_w[7:0] == 8'ha0) pal_i  <= wword_w[8:0];
        if (addr_w[7:0] == 8'ha4) pat_i  <= wword_w[9:0];
        if (addr_w[7:0] == 8'ha8) attr_i <= wword_w[5:0];
        if (pal_we)  pal_i  <= pal_i  + 9'd1;
        if (pat_we)  pat_i  <= pat_i  + 10'd1;
        if (attr_we) attr_i <= attr_i + 6'd1;
    end

    // --- the display and its two buffers ----------------------------------------
    // `on_a`: the display reads A.  `copy_on`: the buffer it does not read is
    // written with every word it does.  Both follow the mode only in vertical
    // sync, and the `_q` copies are them a cycle later, for the word that
    // arrives then and for the copy's write of it.
    wire vrd; wire [13:0] vaddr; wire [15:0] vdata;
    logic on_a = 1'b0, copy_on = 1'b0, on_a_q = 1'b0, copy_q = 1'b0, vrd_q = 1'b0;
    logic [13:0] vaddr_q;
    always_ff @(posedge clk) begin
        if (!vsync_n) begin on_a <= want_a; copy_on <= copy; end
        on_a_q  <= on_a;
        copy_q  <= copy_on;
        vrd_q   <= vrd;
        vaddr_q <= vaddr;
    end
    wire into_b = copy_q;                     // B takes the copy of A: COPY
                                              // is set only with A shown

    // A buffer the display neither reads nor copies into is the processor's,
    // addressed from its late address, for its writes and blit mode's reads
    // alike, so the two stay in the order the program made them.  A write to
    // either of the other two is dropped.
    wire [15:0] fba_word, fbb_word;
    wire cpu_w   = we_w && addr_w[15] && fb_w && !copy_on;
    wire cpu_w_a = cpu_w &&  to_a_w && !on_a;
    wire cpu_w_b = cpu_w && !to_a_w &&  on_a;
    wire copy_w_b = into_b && vrd_q;
    SB_SPRAM256KA fba (.ADDRESS(on_a ? vaddr : addr_w[14:1]), .DATAIN(wword_w),
                       .MASKWREN(cpu_w_a ? mask_w : 4'h0), .WREN(cpu_w_a),
                       .CHIPSELECT(1'b1), .CLOCK(clk), .STANDBY(1'b0),
                       .SLEEP(1'b0), .POWEROFF(1'b1), .DATAOUT(fba_word));
    SB_SPRAM256KA fbb (.ADDRESS(!on_a ? vaddr : into_b ? vaddr_q : addr_w[14:1]),
                       .DATAIN(into_b ? fba_word : wword_w),
                       .MASKWREN(copy_w_b ? 4'hf : cpu_w_b ? mask_w : 4'h0),
                       .WREN(copy_w_b || cpu_w_b),
                       .CHIPSELECT(1'b1), .CLOCK(clk), .STANDBY(1'b0),
                       .SLEEP(1'b0), .POWEROFF(1'b1), .DATAOUT(fbb_word));
    assign vdata       = on_a_q ? fba_word : fbb_word;
    assign fb_cpu_word = to_a_2 ? fba_word : fbb_word;

    wire [9:0] line; wire vblank, line_start, line_end;

    // --- the line interrupt ---------------------------------------------------------
    // `line_ip` is set as each line whose number is a multiple of 8 begins
    // (rtl/video/video.sv), and status bit 14 shows it; any write to 0x0486
    // clears it, and that word's bit 0, `line_ie`, lets it raise the
    // interrupt line.  So an interrupt every eighth line, 66 a frame: the
    // handler reads the status, writes 0x0486 with bit 0 set, and decides in
    // software what the line means.  A line that begins in the same cycle as
    // the write still sets it.
    always_ff @(posedge clk)
        line_ip <= line_start || line_ip && !(rw && addr_w[7:0] == 8'h86);
    assign line_irq = line_ip && line_ie;

    // --- the UART, with FRUCTUS_UART: rtl/uart.sv ---------------------------------
    // Its three words, [cpu.io] in isa/fructus.toml, written like the GPU's
    // registers, a cycle late; the data register takes st8 as well as st.
    // `u_rd': a load of the data register, decoded with io_q from the
    // processor's mar in the cycle its word arrives - `rld`, once per access -
    // takes the received byte.
`ifdef FRUCTUS_UART
    localparam [15:0] U_DATA = `FRUCTUS_IO_CONSOLE, U_STAT = `FRUCTUS_IO_UART_STATUS,
                      U_DIV  = `FRUCTUS_IO_UART_DIVISOR;
    wire uw = we_w && mask_w[0];
    wire [7:0] u_byte; wire [15:0] u_status; wire u_hold;
    wire u_rd = rld && late_m && ra[15:1] == U_DATA[15:1];   // only in the window
    uart ser (.clk, .rst, .wr_data(uw && addr_w[15:1] == U_DATA[15:1]),
              .wr_status(uw && addr_w[15:1] == U_STAT[15:1]),
              .wr_div(uw && addr_w[15:1] == U_DIV[15:1]), .wword(wword_w),
              .rd_data(u_rd), .rx_byte(u_byte), .status(u_status), .irq_rx(uart_rx_irq), .irq_tx(uart_tx_irq),
              .rx_pin(uart_rx), .tx_pin(uart_tx), .hold(u_hold));
    // Pulled low to let the host send, let go to ask it to wait: a 0 driven
    // while not holding.  A plain SB_IO, which nextpnr 0.7 places on an RGB
    // pin when no LED driver claims it; SB_IO_OD, Lattice's cell for these
    // pins, it does not know.
    SB_IO #(.PIN_TYPE(6'b1010_01)) cts_pad (.PACKAGE_PIN(uart_cts_n), .OUTPUT_ENABLE(!u_hold),
                                            .D_OUT_0(1'b0));
`endif

    // --- the USB port, with FRUCTUS_USB: rtl/usb.sv --------------------------------
    // Its data register's bit 8, the last byte, comes only with a whole word:
    // st8 puts its byte in both lanes, and must not set it.
`ifdef FRUCTUS_USB
    localparam [15:0] B_DATA = `FRUCTUS_IO_USB_DATA, B_STAT = `FRUCTUS_IO_USB_STATUS,
                      B_CTRL = `FRUCTUS_IO_USB_CTRL;
    wire bw = we_w && mask_w[0];
    wire [15:0] b_word, b_status;
    wire [1:0] b_dp_in, b_dm_in, b_dp_out, b_dm_out, b_oe;
    wire b_rd = rld && late_m && ra[15:1] == B_DATA[15:1];   // only in the window
    // Its frame, every 32 of the display's lines: 1.016 ms.
    logic [4:0] b_lines = 5'd0;
    always_ff @(posedge clk) if (line_end) b_lines <= b_lines + 5'd1;
`ifdef FRUCTUS_USBFS
`ifndef FRUCTUS_HDMI
    initial $fatal(1, "FRUCTUS_USBFS sends on clk12, which only FRUCTUS_HDMI has");
`endif
    // Each wire sampled at the clock's rise, D_IN_0, and its fall, D_IN_1:
    // the pads' DDR input registers.  Out on clk12, from the port's flops.
    wire [1:0] b_dp_b, b_dm_b;
    wire b_attach;
`ifdef FRUCTUS_USBDEV
    localparam int B_ROLE = 1;
`else
    localparam int B_ROLE = 0;
`endif
    usbfs #(.ROLE(B_ROLE), .CLK_KHZ(25200))
          port (.clk, .clk12, .rst, .wr_data(bw && addr_w[15:1] == B_DATA[15:1]),
                .wr_status(bw && addr_w[15:1] == B_STAT[15:1]),
                .wr_ctrl(bw && addr_w[15:1] == B_CTRL[15:1]),
                .wword({wword_w[15:9], wword_w[8] & mask_w[2], wword_w[7:0]}),
                .rd_data(b_rd), .rx_word(b_word), .status(b_status), .irq(usb_irq),
                .dp_a(b_dp_in), .dp_b(b_dp_b), .dm_a(b_dm_in), .dm_b(b_dm_b),
                .dp_out(b_dp_out), .dm_out(b_dm_out), .oe(b_oe), .attach(b_attach));
`ifdef FRUCTUS_USBDEV
    // Model B's USB-C, and pin 10, the 1.5k to D+: high to attach, else let go.
    assign b_dp_in[1] = 1'b0, b_dm_in[1] = 1'b0, b_dp_b[1] = 1'b0, b_dm_b[1] = 1'b0;
    SB_IO #(.PIN_TYPE(6'b1010_00)) ddp_pad (.PACKAGE_PIN(usbd_dp), .OUTPUT_ENABLE(b_oe[0]), .INPUT_CLK(clk),
                                            .D_OUT_0(b_dp_out[0]), .D_IN_0(b_dp_in[0]), .D_IN_1(b_dp_b[0]));
    SB_IO #(.PIN_TYPE(6'b1010_00)) ddm_pad (.PACKAGE_PIN(usbd_dm), .OUTPUT_ENABLE(b_oe[0]), .INPUT_CLK(clk),
                                            .D_OUT_0(b_dm_out[0]), .D_IN_0(b_dm_in[0]), .D_IN_1(b_dm_b[0]));
    SB_IO #(.PIN_TYPE(6'b1010_01)) dpu_pad (.PACKAGE_PIN(usbd_pu), .OUTPUT_ENABLE(b_attach), .D_OUT_0(1'b1));
`else
    SB_IO #(.PIN_TYPE(6'b1010_00)) dp_pad (.PACKAGE_PIN(usb_dp), .OUTPUT_ENABLE(b_oe[0]), .INPUT_CLK(clk),
                                           .D_OUT_0(b_dp_out[0]), .D_IN_0(b_dp_in[0]), .D_IN_1(b_dp_b[0]));
    SB_IO #(.PIN_TYPE(6'b1010_00)) dm_pad (.PACKAGE_PIN(usb_dm), .OUTPUT_ENABLE(b_oe[0]), .INPUT_CLK(clk),
                                           .D_OUT_0(b_dm_out[0]), .D_IN_0(b_dm_in[0]), .D_IN_1(b_dm_b[0]));
    SB_IO #(.PIN_TYPE(6'b1010_00)) dp2_pad (.PACKAGE_PIN(usb_dp2), .OUTPUT_ENABLE(b_oe[1]), .INPUT_CLK(clk),
                                            .D_OUT_0(b_dp_out[1]), .D_IN_0(b_dp_in[1]), .D_IN_1(b_dp_b[1]));
    SB_IO #(.PIN_TYPE(6'b1010_00)) dm2_pad (.PACKAGE_PIN(usb_dm2), .OUTPUT_ENABLE(b_oe[1]), .INPUT_CLK(clk),
                                            .D_OUT_0(b_dm_out[1]), .D_IN_0(b_dm_in[1]), .D_IN_1(b_dm_b[1]));
`endif
`else
    wire [7:0] b_byte;
    assign b_word = {8'd0, b_byte};
    usb port (.clk, .rst, .frame_tick(line_end && b_lines == 5'd31), .wr_data(bw && addr_w[15:1] == B_DATA[15:1]),
              .wr_status(bw && addr_w[15:1] == B_STAT[15:1]),
              .wr_ctrl(bw && addr_w[15:1] == B_CTRL[15:1]),
              .wword({wword_w[15:9], wword_w[8] & mask_w[2], wword_w[7:0]}),
              .rd_data(b_rd), .rx_byte(b_byte), .status(b_status), .irq(usb_irq),
              .dp_in(b_dp_in), .dm_in(b_dm_in), .dp_out(b_dp_out), .dm_out(b_dm_out), .oe(b_oe));
    SB_IO #(.PIN_TYPE(6'b1010_01)) dp_pad (.PACKAGE_PIN(usb_dp), .OUTPUT_ENABLE(b_oe[0]),
                                           .D_OUT_0(b_dp_out[0]), .D_IN_0(b_dp_in[0]));
    SB_IO #(.PIN_TYPE(6'b1010_01)) dm_pad (.PACKAGE_PIN(usb_dm), .OUTPUT_ENABLE(b_oe[0]),
                                           .D_OUT_0(b_dm_out[0]), .D_IN_0(b_dm_in[0]));
    SB_IO #(.PIN_TYPE(6'b1010_01)) dp2_pad (.PACKAGE_PIN(usb_dp2), .OUTPUT_ENABLE(b_oe[1]),
                                            .D_OUT_0(b_dp_out[1]), .D_IN_0(b_dp_in[1]));
    SB_IO #(.PIN_TYPE(6'b1010_01)) dm2_pad (.PACKAGE_PIN(usb_dm2), .OUTPUT_ENABLE(b_oe[1]),
                                            .D_OUT_0(b_dm_out[1]), .D_IN_0(b_dm_in[1]));
`endif
`endif

    // --- the SPI port, with FRUCTUS_SPI: rtl/spi.sv ---------------------------------
    // The flash's three pins are spiboot's while it reads - `spi_on' - and
    // the port's otherwise; reset, at the start of a boot, clears the port's
    // selects, and the boot loop's stores write no register, so the two never
    // drive the flash at once.  The clock's DDR output is either's.
`ifdef FRUCTUS_SPI
    localparam [15:0] S_DATA = `FRUCTUS_IO_SPI_DATA, S_CTRL = `FRUCTUS_IO_SPI_CTRL;
    wire sw = we_w && mask_w[0];
    wire [7:0] s_byte; wire s_busy, s_on, s_mosi; wire [3:0] s_sel;
    wire s_rd = rld && late_m && ra[15:1] == S_DATA[15:1];   // only in the window
    localparam [15:0] S_BOOT = `FRUCTUS_IO_SPI_BOOT;
    wire boot_st = sw && addr_w[15:1] == S_BOOT[15:1];
    wire warm_st = !WARM && boot_st && mask_w[2] && wword_w[9:8] != 2'd0;
    assign go_d = boot_st && !warm_st, go_page_d = wword_w[7:0];
    assign wb_d = warm_st, wb_sel_d = wword_w[9:8];
    spi sport (.clk, .rst, .wr_data(sw && addr_w[15:1] == S_DATA[15:1]),
               .wr_ctrl(sw && addr_w[15:1] == S_CTRL[15:1]), .wword(wword_w),
               .rd_data(s_rd), .rx_byte(s_byte), .busy(s_busy), .sel(s_sel),
               .sck_on(s_on), .mosi(s_mosi), .miso(flash_miso));
    SB_IO #(.PIN_TYPE(6'b0100_01)) sck_pad (.PACKAGE_PIN(flash_sck), .OUTPUT_CLK(clk),
                                             .D_OUT_0(1'b0), .D_OUT_1(spi_on | s_on));
    assign flash_cs_n = ~(spi_on | s_sel[0]);
    assign flash_mosi = spi_on ? sb_mosi : s_mosi;
    assign spi_cs0_n  = ~s_sel[1];
    assign spi_cs1_n  = ~s_sel[2];
    // THE HEADER'S THIRD SELECT IS THE IRQ PIN'S: board/gen-schematic.py has
    // it on the header's pins 7 and 10, with a 10k pull-up.  Driven low while
    // selected, then high for the one cycle after, `s_rel', and let go.  Not
    // held high, as a device's interrupt on pin 7 must be able to pull it low;
    // not just let go, as the pull-up takes half a microsecond to raise it,
    // and the device would hear the start of the next one's command.  A
    // program that selects it leaves the pin's interrupt off.
    logic s_rel = 1'b0;
    always_ff @(posedge clk) s_rel <= s_sel[3];
    SB_IO #(.PIN_TYPE(6'b1010_01)) irq_pad (.PACKAGE_PIN(irq), .OUTPUT_ENABLE(s_sel[3] | s_rel),
                                            .D_OUT_0(~s_sel[3]), .D_IN_0(irq_in));
`endif

`ifdef FRUCTUS_AUDIO
    // --- the sound engine, with FRUCTUS_AUDIO: rtl/audio.sv --------------------------
    // A PROTOTYPE.  Its registers are 0x0440 - 0x047f, write-only: a load
    // reads ram_lo's copy.  0x043c bit 0 is the amplifier's enable.
    wire aw = we_w && mask_w[0];
    wire [15:0] pcm; wire pcm_we;
`ifdef FRUCTUS_ISLANDS
    // Over HDMI: four samples in 525 clocks, filtered to one, into the islands.
    wire snd_unused;
    audio #(.PACE(1'b1), .DAC(1'b0))
          snd (.clk, .wr(aw && addr_w[15:6] == 10'h011), .wr_addr(addr_w[5:1]),
               .wr_data(wword_w), .pcm, .pcm_we, .audio_out(snd_unused));
    wire [15:0] smp; wire smp_ready, smp_ack;
    decimate fir (.clk, .in_we(pcm_we), .in(pcm), .out(smp), .ready(smp_ready), .ack(smp_ack));
    logic snd_on = 1'b0;
    always_ff @(posedge clk) if (aw && addr_w[15:1] == 15'h021e) snd_on <= wword_w[0];
    island isl (.clk, .on_req(snd_on), .hs(d_hs), .vs(d_vs), .lead(d_lead),
                .smp, .smp_ready, .smp_ack, .word(isl_word));
`else
`ifdef FRUCTUS_HDMI
    localparam bit PACE = 1;
`else
    localparam bit PACE = 0;
`endif
    audio #(.PACE(PACE))
          snd (.clk, .wr(aw && addr_w[15:6] == 10'h011), .wr_addr(addr_w[5:1]),
               .wr_data(wword_w), .pcm, .pcm_we, .audio_out);
    initial amp_sd_n = 1'b0;
    always_ff @(posedge clk) if (aw && addr_w[15:1] == 15'h021e) amp_sd_n <= wword_w[0];
`endif
`endif
`ifdef FRUCTUS_HDMI
`ifndef FRUCTUS_ISLANDS
    assign isl_word = 30'd0;
`endif
`endif

`ifdef FRUCTUS_BUZZER
    // --- the buzzer, with FRUCTUS_BUZZER ------------------------------------------
    // A square wave between nothing and a quarter of full scale: the pin is
    // high one clock in four, 6.3 MHz, which the board's filter makes a level
    // of, in every other sixteen of the display's lines - 984 Hz, from the
    // USB port's count of them, which runs on through the frame.  Low at rest,
    // as the board's coupling capacitor takes any level.  Off at reset, so that
    // the boot button silences it.
    logic buzz = 1'b0; logic [1:0] buzz_c = 2'd0;
    initial begin audio_out = 1'b0; amp_sd_n = 1'b0; end
    always_ff @(posedge clk) begin
        if (rst) {buzz, amp_sd_n} <= 2'b00;
        else if (we_w && mask_w[0] && addr_w[15:1] == 15'h021e) {buzz, amp_sd_n} <= wword_w[1:0];
        buzz_c    <= buzz_c + 2'd1;
        audio_out <= buzz & b_lines[4] & (buzz_c == 2'd0);
    end
`endif

    // --- the registers the hardware changes, read -------------------------------
    // 0x0484 status: bit 15 vertical blank, bit 14 the line interrupt pending,
    // bits 9:0 the line, signed (rtl/video/video.sv).  0x04a0, 0x04a4
    // and 0x04a8 the palette's, the patterns' and the attributes' addresses.
    // Either byte of each word; the processor picks its own.
    // With FRUCTUS_UART, the received byte at the data register and the
    // UART's status too.
    wire [15:0] status = {vblank, line_ip, 4'd0, line};
`ifdef FRUCTUS_SPI
    // The SPI port's data is the word at S_DATA, the USB port's with bit 3
    // set, which picks it from the UART's and the USB port's.
    wire [15:0] spi_word = {s_busy, 7'd0, s_byte};
    `ifdef FRUCTUS_USB
    wire [15:0] usb_word = ra[1] ? b_status : b_word;
        `ifdef FRUCTUS_UART
    wire [15:0] dev_word = ra[4] ? usb_word : ra[1] ? u_status : {8'd0, u_byte};
    wire        dev_hit  = ra[15:5] == B_DATA[15:5] && ra[3:2] == B_DATA[3:2]
                        || ra[15:1] == S_DATA[15:1];
        `else
    wire [15:0] dev_word = usb_word;
    wire        dev_hit  = ra[15:2] == B_DATA[15:2] || ra[15:1] == S_DATA[15:1];
        `endif
    `elsif FRUCTUS_UART
    wire [15:0] dev_word = ra[1] ? u_status : {8'd0, u_byte};
    wire        dev_hit  = ra[15:2] == U_DATA[15:2] || ra[15:1] == S_DATA[15:1];
    `else
    wire [15:0] dev_word = 16'd0;
    wire        dev_hit  = ra[15:1] == S_DATA[15:1];
    `endif
    wire [15:0] cpu_word = ra[3] ? spi_word : dev_word;
    assign io_q    = (ra[15:7] == 9'h009 && (ra[6:1] == 6'h02 || ra[6:1] == 6'h10
                                         || ra[6:1] == 6'h12 || ra[6:1] == 6'h14)
                   || dev_hit);
    assign io_word = !ra[7] ? cpu_word
                 : !ra[5] ? status : ra[3] ? {10'd0, attr_i}
                 : ra[2] ? {6'd0, pat_i} : {7'd0, pal_i};
`elsif FRUCTUS_USB
    // The USB port's are the four bytes at B_DATA, the UART's with bit 4
    // set, so bit 4 picks between the two.
    wire [15:0] usb_word = ra[1] ? b_status : b_word;
    // One compare for both, bit 4 either way: two of 14 bits each made
    // mal -> io_q a third of the seeds' critical path, 13 cells.
    `ifdef FRUCTUS_UART
    wire [15:0] cpu_word = ra[4] ? usb_word : ra[1] ? u_status : {8'd0, u_byte};
    wire        dev_hit  = ra[15:5] == B_DATA[15:5] && ra[3:2] == B_DATA[3:2];
    `else
    wire [15:0] cpu_word = usb_word;
    wire        dev_hit  = ra[15:2] == B_DATA[15:2];
    `endif
    assign io_q    = (ra[15:7] == 9'h009 && (ra[6:1] == 6'h02 || ra[6:1] == 6'h10
                                         || ra[6:1] == 6'h12 || ra[6:1] == 6'h14)
                   || dev_hit);
    assign io_word = !ra[7] ? cpu_word
                 : !ra[5] ? status : ra[3] ? {10'd0, attr_i}
                 : ra[2] ? {6'd0, pat_i} : {7'd0, pal_i};
`elsif FRUCTUS_UART
    // The UART's two words are the four bytes at U_DATA, and bit 7 of the
    // address - 0 there, 1 for the GPU's - and bit 1 choose the word, so only
    // io_q's one bit waits for the whole address.  Chosen by the compares
    // themselves, the word was every seed's critical path: 25.14 MHz.
    assign io_q    = (ra[15:7] == 9'h009 && (ra[6:1] == 6'h02 || ra[6:1] == 6'h10
                                         || ra[6:1] == 6'h12 || ra[6:1] == 6'h14)
                   || ra[15:2] == U_DATA[15:2]);
    assign io_word = !ra[7] ? (ra[1] ? u_status : {8'd0, u_byte})
                 : !ra[5] ? status : ra[3] ? {10'd0, attr_i}
                 : ra[2] ? {6'd0, pat_i} : {7'd0, pal_i};
`else
    assign io_q    = (ra[15:7] == 9'h009 && (ra[6:1] == 6'h02 || ra[6:1] == 6'h10
                                         || ra[6:1] == 6'h12 || ra[6:1] == 6'h14));
    assign io_word = !ra[5] ? status : ra[3] ? {10'd0, attr_i}
                 : ra[2] ? {6'd0, pat_i} : {7'd0, pal_i};
`endif
    video vid (.clk, .h_len, .v_len, .font,
               .pal_we, .pal_addr(pal_i), .pal_data(wword_w[7:0]),
               .spr_pat_we(pat_we), .spr_pat_addr(pat_i), .spr_pat_data(wword_w),
               .spr_attr_we(attr_we), .spr_attr_addr(attr_i), .spr_attr_data(wword_w),
               .mem_rd(vrd), .mem_addr(vaddr), .mem_rdata(vdata),
`ifdef FRUCTUS_HDMI
               .tmds_addr, .d_hs, .d_vs, .d_lead,
`ifdef FRUCTUS_VGA
               .red, .green, .blue,
`endif
`else
               .red, .green, .blue,
`endif
               .hsync_n, .vsync_n, .line, .line_start, .line_end, .vblank);
endmodule
