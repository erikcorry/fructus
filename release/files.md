### Flashing a Model A

`model-a-flash.bin` is everything a new board needs: the chooser, a terminal, a
teletext viewer and a display demo, with the bitstream they run on, and
`a-game` ready for games to come. Connect the USB-C and, on Debian or Ubuntu:

```
sudo apt install fpga-icestorm
iceprog model-a-flash.bin
```

It replaces the first 1.2 MB of the flash. If `iceprog` may not open the
device, plug the board in again after installing it, or use `sudo`. Then a
screen on VGA or HDMI shows the chooser: left, right and Enter on a USB
keyboard, or on the serial line. The boot button always comes back to it.
The terminal and the teletext viewer have nothing to show until something is
sent to them on the USB-C's serial line, at 230400 baud for the terminal.

**None of this has run on a board yet**: the programs have run in simulation
and the bitstreams meet timing. A bad image does no lasting harm, as `iceprog`
can always write another.

### One section at a time

The flash is sections of 128 KB. A `.pkg` replaces one and leaves the others:

```
sh flash-section.sh 7 teletext.pkg      # or 2 chooser.pkg, 4 a-game.pkg, 6 terminal.pkg, 8 display.pkg
sh flash-section.sh 9 empty.pkg         # wipes a section
```

Programs go in sections 6 to 31. Add `--data` the first time a section is
used. With the toolchain installed `flash-section.sh` is
`fructus-flash-section`, and your own program goes the same way:

```
fructus-elf-gcc -Os game.c -o game
echo '{ "name": ["My game"], "program": "game.bin" }' > game.json
fructus-package game.json -o game.pkg
fructus-flash-section --data 9 game.pkg
```

`/usr/share/doc/fructus-toolchain/chooser.md` has what else `game.json` can
say: an icon, a description, the bitstream it needs. A Model B's updater takes
the same files from `dfu-util -a 9 -D game.pkg`.

### Toolchain

Debian 12, Ubuntu 24.04 or newer, amd64 and arm64:

```
curl -fsSL -o /tmp/fructus-toolchain.deb https://github.com/erikcorry/fructus/releases/download/VERSION/fructus-toolchain_$(dpkg --print-architecture).deb && sudo apt install /tmp/fructus-toolchain.deb
```

Then a program compiles, and runs on the simulator, in a window at the board's
speed or without one:

```
fructus-elf-gcc -O2 hello.c -o hello
fructus-run hello.bin
fructus-run game.bin --keyboard
```

[fructus-grav](https://github.com/erikcorry/fructus-grav) is a small demo to
start a project from, one C file and a Makefile, that needs only this package.

### Bitstreams alone

Each `.bin` with a `.txt` beside it is a bitstream, and the `.txt` has its
commit, clock and size. **They are not flash images**: one has no program with
it, and does nothing on an empty flash. They are for making images, with
`fructus-flash-image` or a checkout. docs/builds-and-performance.md says what
is in each.

`SHA256SUMS` covers all the files here but the `.deb`s.
