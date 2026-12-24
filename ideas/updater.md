# The updater: Model B's flash, written from a PC

Model B has no FT2232H, so without this its flash takes a test clip.  The
USB-C's data goes to the FPGA, and `b-updater` (`tools/builds.mjs`),
bitstream 3, is a USB device there.

## Decided

- **DFU, on endpoint 0 only**, so that the PC's side is `dfu-util`, an apt
  install, and the hardware needs no bulk endpoints.  An alt setting for each
  region of the flash, as the iCEBreaker's bootloader has.  No serial port.
- **A bitstream of its own**, as it does not fit with the chooser.  HDMI, no
  VGA (Model B has none, and pin 10, its vsync, is the pull-up here), no
  sound, no host on the USB-A sockets, static branch prediction.
- **Bitstream 3, and section 5 of the flash, 0x0a0000**, with an entry the
  chooser shows like any program's: `CHOOSER_UPDATER` in
  `crt/include/fructus/chooser.h`.  The chooser starts it when J11's pins 3-4
  are fitted.
- **The chooser and the updater only with J11's pins 1-2 fitted**: their
  bitstreams, sections 0 and 3, and their programs, 4 and 5.  Starting the
  updater takes all four, as it is the chooser's program that looks at pins
  3-4, so a write of any of them that failed would leave the clip.  The other
  sections never need the jumper.  The check is the updater's; the flash's
  own /WP is not used.
- **Two blocks in memory, not two packets in the engine.**  The program
  takes a 4 KB block, says it is ready, and takes the next while the flash
  erases and writes the first; it says busy, with DFU's poll timeout, only
  when both are full.  A write that fails is so reported a block late, and
  the last block must be written and checked before the PC is told that the
  update is done.  The engine keeps its one packet's buffer and NAKs while
  it is full: a second bank would fit in the same block RAM, 128 of whose
  512 bytes are used, but save at most some 3 ms of a block's 55 or so (an
  estimate: about 50 us a packet sent again, against the flash's erase and
  writes).

## Done

- `rtl/usbfs.sv`, `ROLE = 1`: the engine; its header has the registers.
  `tests/usbdev-check.mjs` has a host talk to it, and
  `tests/updater-check.mjs` the whole system through its pins.
- 4939 cells of 5280 and 20 block RAMs; the engine is about 440 of the
  cells.  8 seeds, median 28.31 MHz, best 28.81, against 25.2.
- Its answers begin 4.7 to 6.1 bits after the host's packet, in simulation
  and without the pads' and the cable's delays; the limit is 6.5.

## To do

1. The program: descriptors, control transfers, DFU's states, and the
   flash's erases and page writes, two blocks deep as above, with what it
   is doing on the screen.
2. A device port in the simulator, `tools/usb.js`, to run it in `fcc-run`.
3. What the alt settings are: the four bitstreams, the updater's own image,
   the chooser's, and the entries, perhaps the whole flash as one.
4. A vendor and product ID, from pid.codes; a udev rule in the .deb, and the
   Microsoft OS descriptors that let Windows bind WinUSB by itself.
5. On the board: the turnaround on a scope, and D+ idle, which the
   PC's 15k beside our own should leave near 2.75 V.
