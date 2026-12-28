// =============================================================================
// fpga-top.sv - the processor behind a real SPRAM, for measuring
// =============================================================================
//
// NOT PART OF THE DESIGN.  `node tools/speed.mjs` synthesises this, the
// processor with the least around it: one SPRAM, its first 32 KB.
// tools/fpga-system.sv is the whole system.
//
// WITH FRUCTUS_BOOT, --boot, IT IS THE LEAST THAT RUNS ON A BOARD: all 64 KB,
// two SPRAMs, and rtl/spiboot.sv to fill them from the flash at power-up,
// wired as in tools/fpga-system.sv.  It is what README.md quotes for either
// processor.  Neither has any I/O.
//
// THE SPRAM IS READ A WORD AT A TIME - there is no byte select behind it and
// no flop remembering which half was asked for.  A store writes the lanes
// mem_we names, a byte or an aligned word, and the nibble mask is those.
//
// Everything the core does is observed through `dout`, so nothing is
// optimised away.
// =============================================================================

module top (input logic clk, input logic din, input logic irq,
`ifdef FRUCTUS_BOOT
            output wire flash_sck, output wire flash_cs_n, output wire flash_mosi, input wire flash_miso,
`else
            input logic boot,
`endif
            output wire dout);

`ifdef FRUCTUS_BOOT
    logic rst_q = 1'b0, start = 1'b0, rst = 1'b0, boot_s = 1'b0;
    wire sb_rst, sb_boot, spi_on;
    wire [7:0] boot_byte;
    always_ff @(posedge clk) begin rst_q <= din; start <= rst_q; rst <= sb_rst; boot_s <= sb_boot; end
    spiboot sb (.clk, .start, .go(1'b0), .go_page(8'h00), .rst(sb_rst), .boot(sb_boot), .on(spi_on),
                .mosi(flash_mosi), .miso(flash_miso), .byte_q(boot_byte), .word0(16'h0000), .home());
    SB_IO #(.PIN_TYPE(6'b0100_01)) sck_pad (.PACKAGE_PIN(flash_sck), .OUTPUT_CLK(clk),
                                             .D_OUT_0(1'b0), .D_OUT_1(spi_on));
    assign flash_cs_n = ~spi_on;
`else
    logic rst_q, rst;
    always_ff @(posedge clk) begin rst_q <= din; rst <= rst_q; end
`endif

    // IRQ ARRIVES ON A REAL PIN, synchronised through two flops: tied to a
    // constant, yosys would
    // fold ie, the take and the whole interrupt path out of the design, and
    // the number would describe a processor that cannot be interrupted.
    logic irq_q, irq_s;
    always_ff @(posedge clk) begin irq_q <= irq; irq_s <= irq_q; end
`ifndef FRUCTUS_BOOT
    // And so does BOOT, for the same reason: the boot loop's reset arms.
    logic boot_q, boot_s;
    always_ff @(posedge clk) begin boot_q <= boot; boot_s <= boot_q; end
`endif

    wire [15:0] addr;
    wire [15:0] word;
    wire [15:0] wdata;
    wire [1:0]  we;

`ifdef FRUCTUS_BOOT
    wire whi;
    logic src;                         // which SPRAM the word arriving is from
    always_ff @(posedge clk) src <= whi;
    wire [15:0] lo_word, hi_word;
    wire [15:0] mdata = boot_s ? {boot_byte, boot_byte} : wdata;
    wire [3:0]  mask = {we[1], we[1], we[0], we[0]};
    assign word = src ? hi_word : lo_word;
    SB_SPRAM256KA ram_lo (.ADDRESS(addr[14:1]), .DATAIN(mdata), .MASKWREN(mask), .WREN(|we & ~whi),
                          .CHIPSELECT(1'b1), .CLOCK(clk), .STANDBY(1'b0),
                          .SLEEP(1'b0), .POWEROFF(1'b1), .DATAOUT(lo_word));
    SB_SPRAM256KA ram_hi (.ADDRESS(addr[14:1]), .DATAIN(mdata), .MASKWREN(mask), .WREN(|we & whi),
                          .CHIPSELECT(1'b1), .CLOCK(clk), .STANDBY(1'b0),
                          .SLEEP(1'b0), .POWEROFF(1'b1), .DATAOUT(hi_word));
`else
    SB_SPRAM256KA ram (.ADDRESS(addr[14:1]), .DATAIN(wdata),
                       .MASKWREN({we[1], we[1], we[0], we[0]}), .WREN(|we),
                       .CHIPSELECT(1'b1), .CLOCK(clk), .STANDBY(1'b0),
                       .SLEEP(1'b0), .POWEROFF(1'b1), .DATAOUT(word));
`endif

    wire halted, trapped;
    wire [15:0] result;
    cpu u (.clk(clk), .rst(rst), .boot(boot_s), .mem_addr(addr), .mem_rdata(word),
`ifdef FRUCTUS_BOOT
                .mem_whi(whi),
`endif
                .mem_wdata(wdata), .mem_we(we), .irq(irq_s), .irqn(3'd0),
                .halted(halted), .trapped(trapped), .result(result), .retire(), .retire_pc());

    logic [15:0] so;
    always_ff @(posedge clk) so <= rst ? result : {so[14:0], 1'b0};
    assign dout = so[15] ^ halted ^ trapped;

endmodule
