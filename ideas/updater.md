# The updater: Model B's flash, written from a PC

Model B has no FT2232H, so without this its flash takes a test clip.  The
USB-C's data goes to the FPGA, and `b-updater` ([`tools/builds.mjs`](../tools/builds.mjs)),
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
- **Bitstream 3, in section 1 of the flash, and its program in section 3**, with an entry the
  chooser shows like any program's: `CHOOSER_UPDATER` in
  [`crt/include/fructus/chooser.h`](../crt/include/fructus/chooser.h).  The chooser starts it when J11's pins 3-4
  are fitted.
- **A Model B's owner needs a clip once**, to put the first image in the
  flash, and a Model A's never.  That is what the rest of these are for.
- **The chooser and the updater only with J11's pins 1-2 fitted**: their
  bitstreams, sections 0 and 1, and their programs, 2 and 3, which are the
  flash's first 512 KB, below `CHOOSER_CRITICAL`.  Starting the updater takes
  all four, as it is the chooser's program that looks at pins
  3-4, so a write of any of them that failed would leave the clip.  The other
  sections never need the jumper.  The check is the updater's; the flash's
  own /WP is not used.
- **The flash's block-protect bits guard the same 512 KB** on Model B, against
  a program with an SPI driver and a bug.  The updater clears them when pins
  1-2 are fitted, and sets them again.  It clears the volatile copy alone, so
  that a power cut brings them back.  A flash that has none saved, as after
  the clip, gets them when the updater first starts: it runs on Model B
  alone.  They are no lock, and nothing here is
  to be one.  Model A leaves them clear, so that a plain iceprog writes
  everything; `iceprog -p` clears them if something has set them.
- **One of the four is replaced in two steps**, as the cable that brings it is
  the board's power too: it is received into an empty section and checked, and
  only then copied into place, without the PC.  With no section empty the
  update is refused: no installed program is written over for it.  A power cut in the copy, at
  most 0.65 s for the chooser in simulation, at the flash's typical times,
  or a chooser that is whole but broken, still
  takes the clip.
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

## Wiping a section

The updater has no keyboard and dfu-util no plain erase, so a section is wiped
by a file: `empty.pkg`, 4 KB of 0xff, which erases all 128 KB, the storage too,
in two 64 KB blocks, some 0.3 s.  Any other file without the magic number is
refused.  Sections 0 - 3 are replaced and never wiped, pins 1-2 or not.

## A board that is only one thing: a booth

Planned, none of it built.  Fructus may be no more than what the board comes
with: its last use may be one program for people who are not developers, or a
bitstream without the Fructus core at all.

- **Autostart.**  The chooser's program stays and is never seen.  Before it
   draws anything it looks, in this order, at J11's pins 3-4, which start the
   updater as now; at the autostart setting, which starts a section at once;
   and else shows the chooser.
   - A bitstream of another core is a new kind of package, one that runs by
     itself with no memory image: 104 KB, of the 120 a section has after its
     descriptor.  Its data may be in any other section.
   - The setting is a record that the chooser, the updater or
     tools/flash-image.mjs writes, without pins 1-2, as pins 3-4 come first
     whatever it says.  So it is above the first 512 KB; where is open.
   - The boot button goes to the chooser, which starts the section again: a
     reset, and no way out for a visitor.  Another core has to do as much
     with the button itself.
   - The FPGA is configured twice, so it starts later: to be measured.
   - The header's power-on record could name the booth's bitstream and save
     that, but nothing would then look at the jumpers, and it shares an
     erase sector with bitstream 0.
- **The whole flash replaced**, with nothing of Fructus left, is for Model A,
  with iceprog.  The updater doesn't offer it: it would go with the rest, and
  a Model B would need its clip again.  Autostart runs any bitstream there.

Model A has no J11, so there an autostart is undone with iceprog too.

## Done

- [`rtl/usbfs.sv`](../rtl/usbfs.sv), `ROLE = 1`: the engine; its header has the registers.
  [`tests/usbdev-check.mjs`](../tests/usbdev-check.mjs) has a host talk to it, and
  [`tests/updater-check.mjs`](../tests/updater-check.mjs) the whole system through its pins.
- 4943 cells of 5280 and 20 block RAMs; the engine is about 440 of the
  cells.  4 seeds, median 28.04 MHz, best 28.56, against 25.2.
- Its answers begin 4.7 to 6.1 bits after the host's packet, in simulation
  and without the pads' and the cable's delays; the limit is 6.5.

- **The simulator has the port**: [`tools/usbdev.js`](../tools/usbdev.js), held to the RTL by random
  sequences run on both in [`tests/usbdev-check.mjs`](../tests/usbdev-check.mjs), and
  [`tools/usb-host.js`](../tools/usb-host.js), a PC's side of endpoint 0.  `tools/fcc-run.mjs
  --usb-host FILE` runs a program against a session written with it.
  [`crt/include/fructus/usbdev.h`](../crt/include/fructus/usbdev.h) is the program's side, and [`tests/usbdev.c`](../tests/usbdev.c) a
  device that uses it.
- What that found: a PC that missed the ACK to a SETUP sends it again over the
  one being read, and the program could not tell.  The token now clears the
  old event, and the new one's sets the reading back to the first byte.

- **The program's USB side, and packages in any section**:
  [`updater/updater.c`](../updater/updater.c), and [`tests/dfu-check.mjs`](../tests/dfu-check.mjs), a PC's side as DFU 1.1 has
  it.  No real `dfu-util` has talked to it yet.  A section is erased whole
  before a package goes in, in two 64 KB blocks, so that it then holds the
  file and nothing else; but a program over one of the same name keeps the
  storage, but for the 4 KB sectors the file itself covers.  Its magic number is overwritten first
  and written last.  128 KB takes 1.2 s in simulation, at the flash's typical
  times.  Bitstreams go only in 4 and 5, where the header points, and nothing
  else does.
- **The first four sections in two steps**, with pins 1-2.  The file waits in
  the last empty section, without a magic number.  It must be the one for its
  section: a bitstream named `b-chooser` or `updater`, data named Chooser, or
  a program for the bitstream `updater`; and of exactly the length of one.
  The copy is read back, and tried three times.  Section 0 keeps the boot header
  it had.  That a file is the one that was meant, byte for byte, is for
  `dfu-util`, by the CRC in the file's DFU suffix.
- **The files**: [`tools/package.mjs`](../tools/package.mjs), `just packages`.  A build's bitstream whose
  commit had another boot address is refused.
- **The USB IDs**, 1209:fc75, from pid.codes, this updater's alone: a program
  that is a USB device needs its own.  The packages' suffix has them, so that
  `dfu-util` sends one to nothing else, and [`tools/udev/60-fructus.rules`](../tools/udev/60-fructus.rules), in
  the .deb, lets it run without root.
- **The screen**, [`updater/screen.cc`](../updater/screen.cc): the 32 sections by name, J11's pins 1-2,
  what is being done and how far, why a file was refused, and a red band
  while the board must not be unplugged.  A copy into place starts only once
  that is on the screen, and if it fails the band stays.  While a file is
  received the bar is of the section's 128 KB, as DFU doesn't say how long the
  file is.  It is drawn a row at a time between packets, and 128 KB still
  takes 1.2 s.  [`tests/updater-screen-check.mjs`](../tests/updater-screen-check.mjs) reads the text off the frames.

## To do

1. The Microsoft OS descriptors that let Windows bind WinUSB by itself.
2. On the board: the turnaround on a scope, and D+ idle, which the
   PC's 15k beside our own should leave near 2.75 V.
