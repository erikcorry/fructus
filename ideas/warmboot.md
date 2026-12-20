# Warm boot: starting an entry for another bitstream

Where things stand (2026-12-20): **the receiving side is built.**
rtl/spiboot.sv's WARM reads the record at address 0 and goes home when there
is none; tools/fpga-system.sv's FRUCTUS_WARMBOOT puts the boot button on
SB_WARMBOOT to bitstream 0.  It is tools/builds.mjs's `warmboot', on for
b-game (5274 cells against 5260, median 28.28 MHz against 28.64 over seeds
1-8, best 29.37 against 29.48) and a-embedded.  Bitstream 0 is a chooser on
both boards: a-chooser, and b-chooser on Model B (5074 cells).

Still to do: the chooser's side (the SB_WARMBOOT register, the record, and
start() for `bitstream' 1-3), tools/flash-image.mjs with a bitstream a
slot, the simulator, and the board tests below.

## The problem

SB_WARMBOOT reconfigures the FPGA from one of the four bitstreams in the
flash.  It takes two bits, S1:S0, and nothing else.  The new bitstream's
`spiboot` then loads 64 KB from its OFFSET page and starts the processor.  So
the new bitstream has no way to know which entry the chooser picked.

What reconfiguration resets:

- **Block RAMs**: written by the bitstream (microcode, predecode, font...).
  Nothing in them survives.
- **The four SPRAMs, 128 KB**: never written by a bitstream, which is why
  `spiboot` exists.  They are the only way to pass a value across, if they keep
  their contents through a warm boot.  That is untested (see below).

## The record: one word at address 0

The chooser writes a record at address 0 of the processor's memory as the
last thing it does, then warm-boots.  Before `spiboot` in bitstreams 1–3
starts its load, it reads the record and takes the page from it.

Why address 0:

- **The address bus is already 0 under reset.**  rtl/cpu.sv resets `fp` to 0,
  and the other arms of `mem_addr` are idle in reset (still to confirm in
  every case), so `ram_lo`'s DATAOUT shows word 0 with no new address mux.
  `spiboot` only samples it.
- **It is in every build.**  It is the processor's own SPRAM, not a frame
  buffer, so it works for a-embedded, which has no display.
- **Overwriting it is harmless.**  The chooser never runs from 0 again.

Format: one word, **page in the low byte, its complement in the high byte**.
A random cold-boot SPRAM word passes by chance 1 time in 256.  A second word
with a magic value would be safer but costs more flops; this is to decide.

### In spiboot (bitstreams 1–3 only)

- The page goes out in cycles 9–16 of the read command (bits 8–15 of
  `{8'h03, page, 16'h0000}`).  Sample `ram_lo`'s word in the first few cycles
  after configuration, check it, and load `sh` with the page it gives before
  those bits shift out.  Or hold off the command by a few cycles, if that
  places better.
- Only the first boot after configuration samples.  Later `start`s don't, since
  by then address 0 holds the program's code.
- Measured: 10 LUT4, 14 cells in b-game.  A first version with a 3-bit
  counter of its own, holding rst, boot, n and sh, needed 23 and did not
  place (5283).  The one built counts in spiboot's own `n`: the first boot
  runs with the flash deselected and restarts at cycle 7.
- An option, so the chooser's bitstream doesn't pay for it: FRUCTUS_WARMBOOT
  or a parameter on spiboot, set per build in tools/builds.mjs.

**No valid record**, because the SPRAM lost it or the bitstream was entered
some other way: back to bitstream 0, so the result is "back in the chooser",
never a wrong program.  Safe because bitstream 0 is a chooser on both boards;
b-game on Model B alone, as bitstream 0, would reconfigure itself forever.

## The boot button: back to the chooser

Decided (2026-12-20): in bitstreams 1–3 the boot button goes back to the
chooser, not to a restart of the program.  Bitstreams without a UART or a
keyboard path, such as b-game, may have no other way home short of a power
cycle.

Today the button (`din` in tools/fpga-system.sv) goes through two flops to
`spiboot`'s `start`, which reloads OFFSET's image without reconfiguring.  In
bitstreams 1–3 it goes to SB_WARMBOOT instead:

```systemverilog
SB_WARMBOOT wb (.BOOT(start), .S1(1'b0), .S0(1'b0));
```

The primitive is a fixed block, so a few LUTs at most.  Bitstream 0 boots the
chooser's HOME image whatever address 0 holds, so the button needs no record.
In bitstream 0 the button stays as it is: a restart of the chooser.

## In the chooser's bitstream (0)

- A new [cpu.io] register, for example `warm_boot`: a store puts its low 2 bits
  on S1:S0 and pulses BOOT, like spi_boot does with its page.  The address in
  isa/fructus.toml is still to pick.  It shares bitstream 0's hardware with
  a-terminal, which then has it too.
- chooser.cc's `start()`, for `h.bitstream != 0`: `hand_over()`, the record
  `{~page, page}` to address 0, then the store.  A helper beside
  `fructus_spi_boot` in crt/include/fructus/spi.h, for example
  `fructus_warm_boot(bitstream, page)`.
- Deselect the flash first, as fructus_spi_boot does.

## Tools

- tools/flash-image.mjs: put a different bitstream in each slot, from the
  entries' `bitstream` fields or a list on the command line.
- tools/fcc-run.mjs and tools/sim.js: model the warm boot (keep the memory,
  start the new image from the record) so the chooser path can be tested
  without a board.  Which bitstream an image needs only affects its devices,
  so the sim can just keep going with the new page.
- tests/chooser-check.mjs: an entry for bitstream 1 starts its program, and
  the button comes back to the chooser.

## To test on a board first

1. **Does SPRAM keep its contents through SB_WARMBOOT?**  Lattice says the
   SPRAM isn't initialized at configuration but promises nothing about
   retention.  Test: write a pattern, warm-boot into a bitstream that dumps
   memory over the UART before `spiboot` overwrites it (or just checks the
   record and shows the result).  If retention fails, the fallback is a
   record in flash: a sector erase and write a launch, slower and with wear,
   but certain.
2. How long the warm boot takes, bitstream plus the 64 KB load.  Estimate: on
   the order of 100 ms.
