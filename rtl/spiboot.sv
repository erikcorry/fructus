// =============================================================================
// spiboot.sv - the processor's memory, filled from the SPI flash at boot
// =============================================================================
//
// THE UP5K'S SPRAM COMES UP EMPTY.  Its block RAMs are loaded with the
// bitstream - rtl/ucode.sv is one - but the SPRAMs that are the processor's
// 64 KB have no initial contents.  So after configuration, and again whenever
// `start` is held, this reads BYTES bytes from the flash the bitstream came
// from, at OFFSET, and the processor stores them at 0, 1, 2 ... with its own
// sequencer: rtl/cpu.sv's `boot`, THE BOOT LOOP there.  Then it resets the
// processor without `boot`, and the processor starts at 0 with the image in
// place.  A chooser, or anything else bigger than one image, is a program
// that image runs.
//
// THE FLASH IS WOKEN FIRST.  The FPGA's own configuration ends by putting it
// in deep power-down, unless icepack is told -s, and there it hears nothing
// but 0xab; a program may have left it so too.  So every boot begins with a
// pass of the count, `wake', that sends 0xab - selected for 128 cycles, the
// flash answering its ID, which nothing reads - and then leaves it deselected
// for 128, some 5 us, where a W25Q32JV wants 3.  The count then starts again
// for the read, and the cycles below are counted from there.  One awake
// already takes 0xab as nothing.  tests/reboot-check.mjs.
//
// ONE READ COMMAND, 0x03 and a 24-bit address, and then the flash streams for
// as long as it is clocked.  SINGLE SPI AT THE PROCESSOR'S CLOCK: `sck_en` is
// the second half of a DDR output - tools/fpga-system.sv's SB_IO - so the
// clock is high in the low half of each cycle it is on.  The flash samples
// `mosi` on that rising edge, half a cycle after the flop changed it, and
// changes `miso` on the falling one, which is the processor's rising edge, so
// `miso` is sampled a whole cycle after it changed.  0x03 is good to 33 MHz
// on the common parts, above anything this system places at.
//
// EIGHT CYCLES A BYTE, AND THE PROCESSOR'S LOOP IS EIGHT STEPS, so neither
// waits for the other: the two are put in step once, by when the processor
// leaves reset, and stay so.  Counting cycles from the first after `start`
// as 0, the command goes out in cycles 1 .. 32 and bit 7 - j of byte m is on
// `miso` in cycle 33 + 8m + j.  So byte m is whole in `sr` in cycle 41 + 8m,
// and in `byte_q` from 42 + 8m to 49 + 8m.  The processor writes byte m at
// the edge ending its cycle 8m + 5, counting from its first cycle out of
// reset; leaving reset in cycle T0 = 40 puts that write in cycle 45 + 8m, the
// middle of the eight.  64 KB takes 8 x 65536 cycles, 17 ms at 30 MHz.
//
// A SOFT BOOT, `go', reads another image: the 64 KB from {page, 16'h2000}
// of the flash, the page `go' comes with.  The system strobes it for a
// cycle on a store to [cpu.io] spi_boot, which is how the chooser,
// crt/include/fructus/chooser.h, starts an entry.  From there it is `start'
// for that one cycle, and everything below is as at power-up.  `start' -
// the boot button - and power-up read OFFSET's image, the chooser's: the
// button always comes back to it.  The page is kept, not passed in, so that
// whatever drives `go' need hold nothing for the 32 cycles of the command.
//
// WARM, A BITSTREAM STARTED BY SB_WARMBOOT from the chooser's, bitstream 0
// (tools/builds.mjs's `warmboot').  In cycle 7 of its first wake after
// configuration it takes the memory's word 0, which is there under reset
// since the processor's address is 0.  The chooser left {~page, page} there:
// a good one is the page to read, and any other word sets `home', which goes
// back to bitstream 0.  Only the first boot looks, as by the next address 0
// is the program's.  ideas/warmboot.md.
//
// THE LIMITS ARE A FEW BITS OF THE COUNT AND NOT COMPARISONS.  BYTES is a
// power of two, so 8 BYTES is the count's top bit, and the count stops at
// END + 4: from there on a limit is the top bit and some of the low six.
// The one near the start, T0, is a flop, `early', as the low bits come round
// again.  And the command is picked bit by bit with the count, not shifted
// out of 32 flops.  Together 71 cells fewer beside the microcoded processor
// than with four comparisons of 20 bits and the shift register.
//
// THE END IS A RESET.  The processor's last byte is written in cycle
// T0 + 8 BYTES - 3, and it is reset in cycle T0 + 8 BYTES, before mar - which
// wraps at 64 KB - writes another; `boot` drops a cycle later, under the
// reset, and the reset lasts long enough for the processor to take that.
// =============================================================================

module spiboot #(
    parameter logic [23:0] OFFSET = 24'h042000,  // where in the flash the image is
    parameter int          BYTES  = 65536,       // how much of it: from address 0; a power of two, 16 or more
    parameter bit          WARM   = 0            // entered by SB_WARMBOOT: the page from word 0
) (
    input  logic       clk,
    input  logic       start,      // held: boot again from the top, OFFSET's image
    input  logic       go,         // a cycle: boot again, the image in 64 KB page go_page
    input  logic [7:0] go_page,
    output logic       rst,        // -> the processor
    output logic       boot,       // -> the processor, and the memory's data pins
    output logic       on,         // -> the flash: chip select, active high, and
                                   //    the clock's falling-edge half
    output logic       mosi,
    input  logic       miso,
    output logic [7:0] byte_q,     // -> the memory's data pins, while `boot`
    input  logic [15:0] word0,     // <- the memory's word at 0, under reset: WARM's record
    output logic       home        // -> SB_WARMBOOT: no record, back to bitstream 0
);
    localparam int T0  = 40;               // the processor's first cycle out of reset
    // END = T0 + 8 BYTES is the first it is reset again, and SPI = 32 + 8 BYTES
    // the last the flash is clocked.
    localparam int END = T0 + 8 * BYTES;
    localparam int W   = $clog2(END + 4);
    localparam logic [7:0] HOME = OFFSET[23:16];
    localparam logic [15:0] SKIP = OFFSET[15:0];  // every image is as far into its page

    // Everything comes out of a flop, and so is visible the cycle after the
    // count that set it: each comparison is against the cycle wanted, less one.
    logic [W-1:0] n = '0;
    logic         done = 1'b0;
    logic [7:0]   page = HOME;
    // `go' only once a boot is done: no store reaches it before, and so in
    // simulation an unknown `go' in the first cycle, before the system's
    // write path has settled, starts nothing.
    wire          go_ok = go & done;
    // The first pass of a boot, waking the flash; `turn' ends it.
    logic         wake = 1'b1;
    wire          turn = wake & n[8];
    // WARM: in cycle 7 of the first wake after configuration the memory's
    // word 0, there under reset, is read as {~page, page}.  A good one is the
    // page to read; any other goes home, to bitstream 0.
    logic         first = WARM;
    wire          rec = WARM & first & (n[2:0] == 3'd7);
    wire          rec_ok = rec & (word0[15:8] == ~word0[7:0]);
    initial home = 1'b0;
    always_ff @(posedge clk) if (WARM) begin
        if (rec) first <= 1'b0;
        home <= home | (rec & ~rec_ok);
    end
    wire          fresh = start | go_ok;
    wire          again = fresh | turn;
    // The page is set as the wake begins, or during it, and so is there for
    // the read's command.  0xab and 0x03 differ in three bits, and what
    // follows 0xab is nothing to the flash.
    wire  [7:0]   next_page = start ? HOME : go_ok ? go_page : rec_ok ? word0[7:0] : page;
    wire  [31:0]  cmd = {wake ? 8'hab : 8'h03, page, SKIP};
    logic         early = 1'b1;             // before cycle T0 - 1
    wire          spi_end = n[W-1] & n[5];  // n >= SPI, 32 past the top bit
    logic [7:0]   sr;
    initial begin rst = 1'b1; boot = 1'b1; on = 1'b0; mosi = 1'b0; end

    always_ff @(posedge clk) begin
        page <= next_page;
        if (again)     begin n <= '0; done <= 1'b0; end
        else if (!done) begin n <= n + 1'b1; if (spi_end & n[3] & n[1] & n[0]) done <= 1'b1; end
        wake <= fresh | (wake & ~turn);
        on   <= ~again & ~(wake & n[7]) & ~done & ~spi_end;
        early <= again | (early & n[5:0] != 6'(T0 - 2));
        mosi <= early & cmd[~n[4:0]];
        sr   <= {sr[6:0], miso};
        if (n[2:0] == 3'd1) byte_q <= sr;  // cycles 41 + 8m
        rst  <= again | wake | (~done & (early | spi_end & (n[3] | &n[2:0])));
        boot <= again | (~done & ~(spi_end & n[3]));
    end
endmodule
