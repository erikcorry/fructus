# Borrowed parts

Fructus is ISC, [`LICENSE`](LICENSE). These parts of the repository came from
others, or follow their work, and stay under their own licences.

| Part | From | Licence |
|---|---|---|
| the FPGA, flash and FTDI circuit of `board/` and `board-b/` | follows tinyVision.ai's [UPduino v3.01](https://github.com/tinyvision-ai-inc/UPduino-v3.0) | MIT, below |
| [`terminal/font5.cc`](terminal/font5.cc), the 5x8 font, also in the chooser | [Spleentt](https://github.com/tommythorn/spleentt-5x8-font), from Spleen; its Latin-1 from X11's misc-fixed | BSD 2-clause, below; X11's is public domain |
| [`terminal/font.cc`](terminal/font.cc), the terminal's font, also in the updater | X11's misc-fixed 9x15 | public domain |
| [`teletext/font.cc`](teletext/font.cc) | bedstead's SAA5050 glyphs | CC0 |
| [`crt/malloc.c`](crt/malloc.c), and so every C program that allocates | cmpctmalloc, by the Dartino project and Toitware | BSD 3-clause, [`crt/LICENSE.dartino`](crt/LICENSE.dartino) |
| the schematics' symbols and most of the boards' footprints | KiCad's libraries | CC-BY-SA 4.0, with KiCad's exception for designs that use them |
| `tests/coremark/` | EEMBC's CoreMark | Apache 2.0, and [`LICENSE.md`](tests/coremark/LICENSE.md) for the name |
| `tests/spec92/` | espresso, eqntott, compress and the Independent JPEG Group's libjpeg | each its own: [`tests/spec92/README.md`](tests/spec92/README.md) |
| [`vendor/gcc`](vendor/gcc), [`vendor/binutils-gdb`](vendor/binutils-gdb), submodules | GNU | GPL 3, and the GCC Runtime Library Exception for libgcc |

## UPduino

```
MIT License

Copyright (c) 2019 tinyvision-ai-inc

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Spleentt and Spleen

```
Copyright (c) 2018-2022, Frederic Cambus
Copyright (c) 2023, Tommy Thorn
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in the
    documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS
BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```
