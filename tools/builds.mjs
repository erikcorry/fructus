// =============================================================================
// builds.mjs - the ready-made bitstreams: what each one has
// =============================================================================
//
// Six builds, each named for the board it is for.  A bitstream has a clock
// of its own - the board's 12 MHz oscillator through the UP5K's one PLL,
// whose settings are in the bitstream - and the board only has to have the
// pins.  tools/bitstream.mjs builds one, tools/flash-image.mjs puts it and a
// program in a flash image, and README.md's "Builds" describes them.
//
// A build is `ready` when tools/bitstream.mjs can make it; until then
// `missing` says what it waits for.  `fpga` is the option set tools/fpga.mjs
// synthesises.  `mhz` is the processor's clock, which is also the pixel
// clock in a build with a display, and `serial` HDMI's, five times it.  With
// `raise`, a build with no display, mhz is a floor: tools/bitstream.mjs
// clocks it at the fastest of the PLL's steps, tools/fpga.mjs's PLL_STEPS,
// that its best seed clears by 3%.
//
// `provides' is the name and version a program asks for it by, a warmboot
// build's: up to 10 letters, and a number that goes up when the build has
// something new that a program may need.  Builds that run the same programs
// have the same name.  crt/include/fructus/chooser.h.
//
// BITSTREAM 0 IS A CHOOSER on both boards, a-chooser or b-chooser.  A build
// for another slot is `warmboot': SB_WARMBOOT starts it, and rtl/spiboot.sv
// takes the page of the program to load from the word the chooser left at
// address 0.  Its boot button goes back to bitstream 0.  A program
// that needs nothing else runs on bitstream 0 itself, soft-booted by the
// chooser: the terminal does, on a-chooser.  ideas/warmboot.md.
// =============================================================================

export const BUILDS = {
  // GAMES: HDMI with its sound, both USB connectors for pads, keyboards and
  // mice, and the SPI port for the flash beyond the program's 64 KB - levels,
  // pictures, music.  No UART: Model B has no FT2232H.  Branches guessed
  // backward taken, with no table, which is what makes it fit (5228 cells of
  // 5280 against 5486) and makes a program's cycles a property of its code:
  // a frame's budget can be counted.  On Model A too, which has the same pins.
  // Warm-booted from the chooser: 5239 cells, with the palette RAM doing
  // the direct colours too (ideas/lut-savings.md 2).
  'b-game': {
    board: 'Model B, and Model A',
    summary: 'HDMI with sound, two USB connectors, SPI; static branch prediction',
    provides: ['game', 1],
    fpga: { system: true, hdmi: true, audio: true, usb: true, spi: true, staticBp: true, warmboot: true },
    mhz: 25.2, serial: 126,
    ready: true,
  },
  // GAMES ON MODEL A: b-game, but its sound on the jack and the speaker, not
  // over HDMI, and the screen on VGA as well.  One program runs on both: the
  // same cycles, and the same pitch, as the engine keeps HDMI's pace; and
  // 0x043c bit 0 is the amplifier here where it is the data islands there.
  // No table predictor, so that a game runs the same on both boards, though
  // it would fit in place of full speed: 5225 cells.  What the islands and
  // their filter took goes to rtl/usbfs.sv, full-speed USB, which most
  // controllers are and b-game has no room for: 5187 cells of 5280, 28 block
  // RAMs, against 4977 and 27 with rtl/usb.sv.
  'a-game': {
    board: 'Model A',
    summary: 'VGA and HDMI at once, sound on the jack, two USB connectors at full and low speed, SPI; static branch prediction',
    provides: ['game', 1],
    fpga: { system: true, hdmi: true, vga: true, audio: true, dac: true, usb: true, usbfs: true, spi: true, staticBp: true, warmboot: true },
    mhz: 25.2, serial: 126,
    ready: true,
  },
  // EMBEDDED: no display, so the PLL is free for 30 MHz, the processor's own
  // speed, and the frame buffers' cells, block RAMs and two SPRAMs for
  // everything else: the UART, USB, SPI, sound through Model A's amplifier,
  // the predictor's table, and the jmp ra target table that went for UART
  // and USB room (51c29ac: 354 cells, five block RAMs, 0.8% of FructusMark).
  'a-embedded': {
    board: 'Model A',
    summary: 'no display; UART, USB, SPI, sound on the jack; table predictor and the jmp ra table; 30 MHz or more',
    provides: ['embedded', 1],
    fpga: { uart: true, usb: true, spi: true, audio: true, btb: true, warmboot: true },
    mhz: 30, raise: true,
    ready: false,
    missing: [
      'a top level without the display: tools/fpga-system.sv always has it, and tools/fpga-top.sv is a measuring harness with no pins',
      'its PLL from FRUCTUS_PLL_DIVF and FRUCTUS_PLL_DIVQ, which tools/bitstream.mjs sets from tools/fpga.mjs\'s PLL_STEPS: 30 MHz is DIVF 79, DIVQ 5',
      'software that knows its clock: the UART\'s divisor and anything timed in cycles',
      'the jmp ra table back as an option, FRUCTUS_BTB (af28add, removed in 51c29ac), with tools/sim.js to match',
      'Model A\'s pins for it: board/fructus.pcf, which nothing places with yet',
    ],
  },
  // MODEL B'S CHOOSER, its bitstream 0: chooser/chooser.cc as on Model A, on
  // HDMI only and with no UART - Model B has neither the DACs nor the
  // FT2232H - and no sound, which the chooser has no use for.  USB for the
  // keyboard, SPI to read the flash, and J11's jumpers, of which pins 3-4
  // start the updater, bitstream 3.  The table predictor.  The USB host is
  // rtl/usbfs.sv, full speed too, so that any keyboard will do, and a
  // full-speed hub with devices of either speed behind it, PRE and all:
  // 5252 cells of 5280, 21 block RAMs.
  'b-chooser': {
    board: 'Model B',
    summary: 'HDMI without sound, two USB connectors at full and low speed, SPI, J11; table predictor',
    fpga: { system: true, hdmi: true, usb: true, usbfs: true, spi: true, jumpers: true },
    mhz: 25.2, serial: 126,
    ready: true,
  },
  // MODEL B'S UPDATER, its bitstream 3: a PC on the USB-C writes the flash
  // through it, bitstreams and all, with dfu-util.  ideas/updater.md.  The
  // chooser starts it when J11's pins 3-4 are fitted, with its program from
  // 0x060000, CHOOSER_UPDATER_SECTION, and it writes the chooser and itself,
  // bitstreams and programs, only with pins 1-2.  rtl/usbfs.sv as a device, full speed, and so no host on
  // the USB-A sockets: the PC does the driving.  HDMI, as Model B has no
  // VGA, no sound, and no predictor's table: 4939 cells of 5280, 20 block
  // RAMs.
  'b-updater': {
    board: 'Model B',
    summary: 'HDMI without sound, a full-speed USB device on the USB-C, SPI, J11; static branch prediction',
    provides: ['updater', 1],
    fpga: { system: true, hdmi: true, usb: true, usbfs: true, usbdev: true, spi: true, jumpers: true, staticBp: true, warmboot: true },
    mhz: 25.2, serial: 126,
    ready: false,
    missing: [
      'the rest of its program, updater/updater.c: the first four sections, and the screen',
      'a USB vendor and product ID, from pid.codes',
    ],
  },
  // MODEL A'S CHOOSER, its bitstream 0, AND THE DEFAULT FOR PROGRAMS: an entry
  // that names no other bitstream runs on this one, soft-booted, as the
  // terminal does.  crt/include/fructus/chooser.h, chooser/chooser.cc: it
  // shows what is in the flash on both screens and starts one, by the soft
  // boot of [cpu.io] spi_boot; and it is to write new ones into the flash from
  // the host on the USB-C, through the UART, which is its debugging line too.
  // THE TERMINAL, terminal/, is why it has a buzzer, for BEL, and its UART
  // the host at the other end.  No sound engine.  The table predictor, and
  // no jmp ra table.  Both screens at once are FRUCTUS_VGA beside
  // FRUCTUS_HDMI, from the PLL's 25.2 MHz: 5233 cells of 5280, 20 block RAMs.
  'a-chooser': {
    board: 'Model A',
    summary: 'UART, USB, SPI; VGA and HDMI at once; buzzer; table predictor',
    fpga: { system: true, uart: true, usb: true, spi: true, hdmi: true, vga: true, buzzer: true },
    mhz: 25.2, serial: 126,
    ready: true,
    missing: [
      'writing the flash from the host through the UART',
    ],
  },
};
