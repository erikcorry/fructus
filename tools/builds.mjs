// =============================================================================
// builds.mjs - the ready-made bitstreams: what each one has
// =============================================================================
//
// Four builds, each named for the board it is for.  A bitstream has a clock
// of its own - the board's 12 MHz oscillator through the UP5K's one PLL,
// whose settings are in the bitstream - and the board only has to have the
// pins.  tools/bitstream.mjs builds one, tools/flash-image.mjs puts it and a
// program in a flash image, and README.md's "Builds" describes them.
//
// A build is `ready` when tools/bitstream.mjs can make it; until then
// `missing` says what it waits for.  `fpga` is the option set tools/fpga.mjs
// synthesises.  `mhz` is the processor's clock, which is also the pixel
// clock in a build with a display, and `serial` HDMI's, five times it.
// =============================================================================

export const BUILDS = {
  // GAMES: HDMI with its sound, both USB connectors for pads, keyboards and
  // mice, and the SPI port for the flash beyond the program's 64 KB - levels,
  // pictures, music.  No UART: Model B has no FT2232H.  Branches guessed
  // backward taken, with no table, which is what makes it fit (5228 cells of
  // 5280 against 5486) and makes a program's cycles a property of its code:
  // a frame's budget can be counted.  On Model A too, which has the same pins.
  'b-game': {
    board: 'Model B, and Model A',
    summary: 'HDMI with sound, two USB connectors, SPI; static branch prediction',
    fpga: { system: true, hdmi: true, audio: true, usb: true, spi: true, staticBp: true },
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
    summary: 'no display; UART, USB, SPI, sound on the jack; table predictor and the jmp ra table; 30 MHz',
    fpga: { uart: true, usb: true, spi: true, audio: true, btb: true },
    mhz: 30,
    ready: false,
    missing: [
      'a top level without the display: tools/fpga-system.sv always has it, and tools/fpga-top.sv is a measuring harness with no pins',
      'its PLL: 12 MHz x 80 / 32 = 30.000 MHz (DIVR 0, DIVF 79, DIVQ 5)',
      'the jmp ra table back as an option, FRUCTUS_BTB (af28add, removed in 51c29ac), with tools/sim.js to match',
      'Model A\'s pins for it: board/fructus.pcf, which nothing places with yet',
    ],
  },
  // THE TERMINAL: crt and terminal/, a VT100 on the UART for a host on the
  // USB-C, with a USB keyboard and mouse, and the screen on both connectors
  // at once.  No sound - a buzzer for BEL perhaps, later.  The table
  // predictor, and no jmp ra table: the terminal has no dynamic dispatch.
  'a-terminal': {
    board: 'Model A',
    summary: 'UART, USB, SPI; VGA and HDMI at once; table predictor',
    fpga: { system: true, uart: true, usb: true, spi: true, hdmi: true, vga: true },
    mhz: 25.2, serial: 126,
    ready: false,
    missing: [
      'VGA and HDMI at once: tools/fpga-system.sv drives one or the other, and VGA takes its clock from the pin, not the PLL',
      'board/fructus.pcf\'s VGA pins beside tools/fpga-hdmi.pcf\'s',
    ],
  },
  // THE CHOOSER: the power-on image, bitstream 0 - crt/include/fructus/chooser.h.
  // It shows what is in the flash on both screens, starts one, and writes
  // new ones into the flash from the host on the USB-C, through the UART,
  // which is its debugging line as well.  No sound.  The table predictor if
  // it fits.
  'a-chooser': {
    board: 'Model A',
    summary: 'UART, USB, SPI; VGA and HDMI at once; table predictor if it fits',
    fpga: { system: true, uart: true, usb: true, spi: true, hdmi: true, vga: true },
    mhz: 25.2, serial: 126,
    ready: false,
    missing: [
      'VGA and HDMI at once, as a-terminal',
      'the chooser program, and starting another bitstream: SB_WARMBOOT',
      'writing the flash from the host through the UART',
    ],
  },
};
