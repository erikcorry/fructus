# Model B

A cheaper, cut-down copy of Model A (`board/`), started while Model A is
being made.  Out: VGA, audio (jack, speaker connector and the whole chain),
the boot switches, the Qwiic socket and the FT2232H, so there is no console.
USB-C's data goes to the FPGA, as a device (a bootloader) or, with the board
powered from J9, as a host; never J9's 5 V and a USB-C supply at once.  The
flash is written in place with a SOIC-8 test clip, the FPGA held in reset by
a jumper on J10's pins 3 and 4: `CLIP` in [`gen-pcb.py`](gen-pcb.py) keeps the top clear
round U3.  J11 has two jumpers for software, on FPGA pins 2 and 3, each
pulled up: 1-2 fitted lets the updater write slot 0, the chooser's
bitstream, and 3-4 fitted starts the updater from the chooser at power-on.

The flash is a W25Q128JVSIQ, 16 MB, where Model A's is 4 MB: it is a basic
part at JLC, and cheaper.  The software so far uses the first 4 MB.

The Pmod socket, J7, has a bus of its own, apart from the flash's, with all four
data lines and three selects, for the
[QSPI Pmod](https://github.com/mole99/qspi-pmod): a flash and two 8 MB PSRAMs.
The bitstreams don't drive these pins yet, and the socket does nothing until
they do: [`tools/fpga-system.sv`](../tools/fpga-system.sv) has the header on the flash's pins, as Model A.

| J7 | Pmod's | FPGA pin | net |
|---:|---|---:|---|
| 1 | flash select | 38 | `spi_cs0_n` |
| 2 | data 0, MOSI | 28 | `spi_mosi` |
| 3 | data 1, MISO | 26 | `spi_miso` |
| 4 | clock | 25 | `spi_sck` |
| 7 | data 2, or Digilent's interrupt | 9 | `irq` |
| 8 | data 3 | 27 | `spi_io3` |
| 9 | PSRAM A select | 11 | `spi_cs1_n` |
| 10 | PSRAM B select | 4 | `spi_cs2_n` |

Parts keep Model A's references, with gaps.  The layout is placed,
not routed; the rest of this file, and [`RUN-SIZE.md`](RUN-SIZE.md), are still Model A's.

# The board

[`gen-schematic.py`](gen-schematic.py) writes `fructus.kicad_sch` and `jlc/fructus-jlc-bom.csv`, the BOM
for JLC's assembly: fitted parts only, matched by LCSC number.  [`BOM.md`](BOM.md) is the
same list to read, with links to each part at LCSC and JLC, and the parts not
fitted.
[`RUN-SIZE.md`](RUN-SIZE.md) lists the choices made because the board is made a few at a time,
which a larger run would make differently.
`gen-footprints.py` writes `lib/fructus.pretty`, the footprints KiCad's library
doesn't have as the makers draw them.  Edit the scripts, not those files.

[`gen-pcb.py`](gen-pcb.py) builds a new `fructus.kicad_pcb` with the parts placed and no
tracks, so running it throws the routing away: only the supply links from the
chips to their decoupling on the back, and the USB-C socket's far VBUS pad to
the ESD chip, are laid.  It also places each part's
label on the silkscreen clear of pads, holes and the other labels, or, where
the parts are packed too tightly for one, on the fab layer (the assembly
drawing).  On the back's silkscreen it puts [`art/opcode-artwork.png`](art/opcode-artwork.png), a
stylised opcode map, 0.2 mm a pixel, where it covers no part, pad or hole: it
stops if a change of layout puts one under it.  [`held.json`](held.json) keeps the small
parts where the routed board has them, and the HDMI lanes' tracks: take the
parts in a change's way out of it and only they are placed afresh.
`gen-pcb.py hold` writes it again from the finished board.  [`route-pcb.py`](route-pcb.py) then routes it with Freerouting, about three minutes
at the Pi 4's 85 x 56 mm, balances the tracks into small parts' pads against
tombstoning, takes out the router's dead stubs and vias, splits tracks where
another ends on their middle (KiCad calls those dangling), and stitches the
back's ground fill to layer 2's plane with vias.

[`gen-jlc.py`](gen-jlc.py) then writes JLC's order files into `jlc/`: `fructus-gerbers.zip`
(gerbers and drill files) and `fructus-cpl.csv` (the placements of the BOM's
parts).  With `fructus-jlc-bom.csv` those are the three files an assembled
order takes.  They are committed, so ordering the board needs none of the
tools below: upload the zip, and the two CSV files for assembly.

JLC fits its own model of each part, by LCSC number, and its models don't all
agree with KiCad's footprints about where a part's origin is or which way is
0 degrees.  KiCad's own CPL put 18 of the first order's parts on wrong:
turned a quarter or a half turn, or off their pads by up to 2 mm.  Its 2D and
3D previews after the upload show that, and the fixes are in [`gen-jlc.py`](gen-jlc.py):
`TURN` turns a part by its LCSC number and `MIDDLE` places it at the middle of
its pads.  The purple dot there is pin 1 of JLC's footprint, the one to go by;
the white dot, where there is one, is only the model's.  A part with a
shape (a regulator's tab, a socket's mouth, a connector's leads) has to be
checked by the shape too: a half turn of an AMS1117 keeps its pin 1 in place.
A part not yet in those tables needs the same look after the upload.

The scripts need (`just install-board-deps` installs the first two):

| what | for | from |
|---|---|---|
| KiCad 9 | `kicad-cli` and Python's `pcbnew` module, in every script.  KiCad 9 cannot open a board KiCad 10 has saved | apt, `kicad` |
| Java 25 | Freerouting; [`route-pcb.py`](route-pcb.py) runs `/usr/lib/jvm/java-25-openjdk-amd64/bin/java` | apt, `openjdk-25-jre-headless` |
| Freerouting 2.6.0 | the router; [`route-pcb.py`](route-pcb.py) runs `~/bin/freerouting-2.6.0.jar` | <https://github.com/freerouting/freerouting/releases/tag/v2.6.0> |

Parts are chosen partly for their documentation: a full drawing from the
maker, ideally with a footprint in KiCad's library made from it.

`datasheets/` is not in git: the PDFs are the vendors' copyright.  They come from:

| file | what | source |
|---|---|---|
| `DS_FT2232H.pdf` | FT2232H | <https://ftdichip.com/wp-content/uploads/2024/09/DS_FT2232H.pdf> |
| `AN_184-FTDI-Device-Input-Output-Pin-States.pdf` | FT2232H pin states by mode | <https://ftdichip.com/wp-content/uploads/2020/07/AN_184-FTDI-Device-Input-Output-Pin-States.pdf> |
| `DS_FT2232H_Mini_Module-C27882.pdf` | FTDI's module, whose schematic is a working FT2232HL circuit; LCSC links it for the bare chip | <https://ftdichip.com/wp-content/uploads/2020/07/DS_FT2232H_Mini_Module.pdf> |
| `iCE40UP-C2678152.pdf` | FPGA, `ICE40UP5K-SG48I`; Lattice FPGA-DS-02008-1.9 | <https://www.lcsc.com/product-detail/C2678152.html> |
| `DS1038-15FBNSiA74-0CC-C75754.pdf` | VGA socket; our footprint is from its PCB hole pattern and side view | <https://lcsc.com/datasheet/lcsc_datasheet_2410141456_CONNFLY-Elec-DS1038-15FBNSiA74-0CC_C75754.pdf> |
| `XL-C1988108.pdf` | 12 MHz oscillator, Renesas `XLH736012.000000I`, 7 x 5 mm; a family sheet, the part name gives the frequency | <https://www.lcsc.com/product-detail/C1988108.html> |
| `SG-210STF-C17319711.pdf` | not on the board: the 12 MHz oscillator first chosen, sold by the 8, `SG-210STF 12.0000MS3`; a family sheet, the part name gives the frequency | <https://www.lcsc.com/product-detail/C17319711.html> |
| `W25Q32JV-DTR-C6000508.pdf` | Model A's flash | <https://www.lcsc.com/product-detail/C6000508.html> |
| `W25Q128JV-C97521.pdf` | flash, `W25Q128JVSIQ`; quad mode is fixed on, so no /WP or /HOLD | <https://www.lcsc.com/product-detail/C97521.html> |
| `AP2127-C156285.pdf` | 1.2 V regulator, `AP2127K-1.2TRG1` (C151376); the sheet covers the family | <https://www.lcsc.com/product-detail/C156285.html> |
| `AMS1117-C6186.pdf` | 3.3 V regulators, `AMS1117-3.3`, SOT-223; regulates above 10 mA (note 5), 22 µF on the output | <https://www.lcsc.com/product-detail/C6186.html> |
| `TYPE-C-31-M-12-C165948.pdf` | USB-C socket | <https://www.lcsc.com/product-detail/C165948.html> |
| `C428493.pdf` | HDMI socket, Amphenol `10029449-001RLF`, type A, SMD right angle; page 1 the part, page 3 the PCB layout.  KiCad's `HDMI_A_Amphenol_10029449-x01xLF_Horizontal` matches it | <https://www.lcsc.com/product-detail/C428493.html> |
| `C3197848.pdf` | dual USB-A socket, CUI `UJ2-ADH-1-TH`.  KiCad's `USB_A_CUI_UJ2-ADH-TH_Horizontal_Stacked` matches it | <https://www.lcsc.com/product-detail/C3197848.html> |
| `DW254W-C2936003.pdf` | SPI header, DEALON `DW254W-22-12-85`, 2x6 2.54 mm right-angle socket, used as a Pmod host | <https://www.lcsc.com/product-detail/C2936003.html> |
| `pmod-interface-specification-1_3_1.pdf` | Digilent's Pmod interface spec, revised 28 October 2020; figure 5 has the host socket's pin numbering | <https://digilent.com/reference/pmod/start> |
| `pmodamp3_sch.pdf` | not on the board: Digilent's PmodAMP3 schematic, an I2S module, as an example of what fits the SPI header | <https://digilent.com/reference/pmod/pmodamp3/start> |
| `SH-JST-C160404.pdf` | I2C socket, JST `SM04B-SRSS-TB`, 1 mm SMD side entry, Qwiic / STEMMA QT pinout; JST's SH catalogue | <https://www.lcsc.com/product-detail/C160404.html> |
| `PZ254V-11-04P-C2691448.pdf` | power header for jumper wires, XFCN `PZ254V-11-04P`, 1x4 2.54 mm vertical pins: 5 V, 3.3 V, GND, GND.  A generic part on KiCad's `PinHeader_1x04_P2.54mm_Vertical` | <https://www.lcsc.com/product-detail/C2691448.html> |
| `PH-JST-C160352.pdf` | speaker connector, JST `B2B-PH-SM4-TB`, 2 mm SMD vertical; JST's PH catalogue | <https://www.lcsc.com/product-detail/C160352.html> |
| `RVT-series-C970684.pdf` | DMBJ's RVT sheet: 100 µF 16 V, audio output and USB-A port rails, `RVT1C101M0605` | <https://www.lcsc.com/product-detail/C970684.html> |
| `74LVC1G34-C52140426.pdf` | audio buffer, MDD `74LVC1G34GW`, SOT353 | <https://www.lcsc.com/product-detail/C52140426.html> |
| `TLV9061.pdf` | audio op-amp; TI's Chinese-language sheet, Rev. N, English is SBOS839 | <https://www.ti.com/product/TLV9061> |
| `CGA-series-C2178075.pdf` | 10 nF C0G, audio filter; TDK's CGA catalogue, the part is `CGA3E2NP01H103J080AA` | <https://www.lcsc.com/product-detail/C2178075.html> |
| `CL-series-C1603.pdf` | 220 pF, speaker filter; Samsung's MLCC catalogue, the part is `CL10B221KB8NNNC` | <https://www.lcsc.com/product-detail/C1603.html> |
| `PAM8302A-C113367.pdf` | speaker amp, `PAM8302AASCR`, MSOP-8 | <https://www.lcsc.com/product-detail/C113367.html> |
| `C20182915.pdf` | 3.5 mm audio jack, CUI `SJ1-3525N`, tip and ring switches.  Our footprint keeps CUI's 0.8 mm slots where KiCad's has 0.4 | <https://www.lcsc.com/product-detail/C20182915.html> |
| `C4991936.pdf` | not on the board: the `SJ1-3525NG`, the same jack with its switches numbered 4 and 5 for 10 and 11, and a higher contact resistance | <https://www.lcsc.com/product-detail/C4991936.html> |
| `KT-0603R-C2286.pdf` | red LED | <https://www.lcsc.com/product-detail/C2286.html> |
| `KT-0603Y-C2287.pdf` | yellow LED | <https://www.lcsc.com/product-detail/C2287.html> |
| `TS-1187A-C318884.pdf` | the soft and hard boot buttons, `TS-1187A-B-A-B` | <https://www.lcsc.com/product-detail/C318884.html> |
| `USBLC6-2-C7519.pdf` | USB ESD protection, `USBLC6-2SC6` | <https://www.lcsc.com/product-detail/C7519.html> |
| `SMD1812-Ruilon-C12558.pdf` | polyfuses: Ruilon's SMD1812 sheet, `SMD1812P050TF` (C12558) for the USB-A ports | <https://www.lcsc.com/product-detail/C12558.html> |
| `SMD1812-C3102.pdf` | polyfuse for USB-C, `SMD1812P110TF` | <https://www.lcsc.com/product-detail/C3102.html> |
| `GZ-series-C1017.pdf` | ferrite beads: `GZ2012D601TF` (C1017) for VPHY, VPLL and A3V3, `GZ1608D600TF` (C35327) for the amp; Sunlord's GZ family catalogue | <https://www.lcsc.com/product-detail/C1017.html> |
