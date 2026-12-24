# The updater: Model B's flash, written from a PC

Model B has no FT2232H, so without this its flash takes a test clip.  The
USB-C's data goes to the FPGA, and `b-updater` (`tools/builds.mjs`),
bitstream 3, is a USB device there.

## Decided

- **DFU, on endpoint 0 only**, so that the PC's side is `dfu-util`, an apt
  install, and the hardware needs no bulk endpoints.  No serial port.
- **An alt setting for each 128 KB section of the flash**, named by its number
  and what is there, as "6: Terminal" or "7: empty": a package is installed
  as one file into the section picked.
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

## A board that is only one thing: a booth

Planned, none of it built.  Fructus may be no more than what the board comes
with: its last use may be one program for people who are not developers, or a
bitstream without the Fructus core at all.  Two levels, by whether there is a
way back.

1. **Autostart.**  The chooser's program stays and is never seen.  Before it
   draws anything it looks, in this order, at J11's pins 3-4, which start the
   updater as now; at the autostart setting, which starts a section at once;
   and else shows the chooser.
   - A bitstream of another core is a new kind of package, one that runs by
     itself with no memory image: 104 KB, of the 120 a section has after its
     descriptor.  Its data may be in any other section.
   - The setting is a record in the chooser's own storage, section 4's.  The
     chooser, the updater or tools/flash-image.mjs writes it, without pins
     1-2, as pins 3-4 come first whatever it says.  Installing the chooser
     anew must keep it or say that it is gone.
   - The boot button goes to the chooser, which starts the section again: a
     reset, and no way out for a visitor.  Another core has to do as much
     with the button itself.
   - The FPGA is configured twice, so it starts later: to be measured.
   - The header's power-on record could name the booth's bitstream and save
     that, but nothing would then look at the jumpers, and it shares an
     erase sector with bitstream 0.
2. **Full replacement.**  One more alt setting, the whole 4 MB, only with
   pins 1-2 fitted.  The new bitstream is at address 0, and nothing of
   Fructus is left, the updater with it: on Model B the way back is the clip,
   unless the new one has an updater of its own; on Model A it is iceprog
   over the USB-C, as ever.

Model A has no J11, so there an autostart is undone with iceprog too.

## Done

- `rtl/usbfs.sv`, `ROLE = 1`: the engine; its header has the registers.
  `tests/usbdev-check.mjs` has a host talk to it, and
  `tests/updater-check.mjs` the whole system through its pins.
- 4939 cells of 5280 and 20 block RAMs; the engine is about 440 of the
  cells.  8 seeds, median 28.31 MHz, best 28.81, against 25.2.
- Its answers begin 4.7 to 6.1 bits after the host's packet, in simulation
  and without the pads' and the cable's delays; the limit is 6.5.

- **The simulator has the port**: `tools/usbdev.js`, held to the RTL by random
  sequences run on both in `tests/usbdev-check.mjs`, and
  `tools/usb-host.js`, a PC's side of endpoint 0.  `tools/fcc-run.mjs
  --usb-host FILE` runs a program against a session written with it.
  `crt/include/fructus/usbdev.h` is the program's side, and `tests/usbdev.c` a
  device that uses it.
- What that found: a PC that missed the ACK to a SETUP sends it again over the
  one being read, and the program could not tell.  The token now clears the
  old event, and the new one's sets the reading back to the first byte.

## To do

1. The program: descriptors, control transfers, DFU's states, and the
   flash's erases and page writes, two blocks deep as above, with what it
   is doing on the screen.
2. A vendor and product ID, from pid.codes; a udev rule in the .deb, and the
   Microsoft OS descriptors that let Windows bind WinUSB by itself.
3. On the board: the turnaround on a scope, and D+ idle, which the
   PC's 15k beside our own should leave near 2.75 V.
