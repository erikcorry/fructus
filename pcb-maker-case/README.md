# pcb-maker on the Fructus Model A: a case study

Fructus Model A is an iCE40UP5K computer board: FPGA (QFN-48, 0.5 mm
pitch), FT2232H (LQFP-64) for USB, flash, HDMI from the FPGA's pins,
VGA through resistor DACs, audio, a USB-A pair, Pmod, Qwiic.  178
footprints, 175 nets, four layers, 85 x 56 mm (a Raspberry Pi 4's size),
assembled by JLCPCB on one side.

The input is this branch's `board/`: `fructus.kicad_sch` (written by
`gen-schematic.py`) and the designer's board `fructus.kicad_pcb` (placed
by `gen-pcb.py`, routed by Freerouting 2.6.0 through `route-pcb.py`),
used as the mechanical brief.  The board files are KiCad 9's.

pcb-maker 2647b74ae30c (2026-11-30), built from source with Rust 1.100.1;
KiCad 10.0.8 from Flathub for `kicad-cli`.  Debian trixie, 8 cores, 6.4 GB
of memory with about 2.4 GB free.

## Results

Every board scored with `pcb-maker score-kicad-board`:

| | designer | run 1 | run 2 |
|---|---|---|---|
| KiCad unconnected | **0** | 1 (`/green0`) | 2 (`/blue1`, `/usb2_dp`) |
| vias | 324 | 246 | **230** |
| track | 3.69 m | 4.26 m | **3.58 m** |
| decoupling, median cap to pin | 9.25 mm | **4.3 mm** | 4.34 mm |
| supply pins with a cap within 3 mm | 8 % | **27 %** | 24 % |
| supply pins with a cap within 5 mm | 24 % | **55 %** | 52 % |
| orientation consistency | **0.79** | 0.46 | 0.54 |
| wall clock | 59 min (Freerouting) | 25 min | 31 min |

Renders: `designer-top.png`, `run1/top.png`, `run2/top.png`.  Scores:
`designer-score.json`, `run*/score.json`.

## The runs

Run 1, the defaults with the board's planes:

```sh
pcb-maker import-kicad-netlist board/fructus.kicad_sch import fructus \
  --mechanical-from board/fructus.kicad_pcb --footprints-from board/fructus.kicad_pcb \
  --layers 4 --near-decoupling
PCB_MAKER_MEMORY_MB=1500 pcb-maker layout-kicad-board import fructus layout router.json import/layout.json
```

Run 2: the FPGA held where the designer put it (by the HDMI socket, for
the TMDS pairs), the pairs on, twice the budget, more memory:

```sh
pcb-maker import-kicad-netlist ... --mechanical-hold U1    # as above, into import2
# layout.json: "total_seconds": 3000
# router.json: + "diff_pairs": true, "diff_pair_give_up": true
PCB_MAKER_MEMORY_MB=2200 pcb-maker layout-kicad-board import2 fructus layout2 router.json import2/layout.json
```

`run*/` holds the import report, the constraints and configs used, the
log, the verdict, and the result's board, project and reports.  The
result boards are KiCad 10's.

## What we noticed

1. **One or two nets short.**  Both runs end with exit 1.  Run 2 had
   more budget and got shorter copper but more opens; its verdict puts
   them at hot spots by the FPGA (`usb2_dp`, R46 to U1:21, 3.3 mm).
2. **The TMDS pairs did not couple.**  Each HDMI line runs FPGA ->
   series resistor -> socket.  The placer put the two resistors of a pair
   far apart (R69 and R70 for D2, 21 mm), so the pairs had no two parts
   with their pads side by side, and all fell back (`diff_pairs` in
   `run2/verdict.json`).  Something like "these parts side by side",
   inferred for the resistors of a pair's two nets, would help; the
   designer's `gen-pcb.py` does it for series and parallel resistor pairs.
3. **Run 1 moved the FPGA to the middle of the board**, away from the
   HDMI socket: nothing in the brief said they belong together.  Holding
   U1 (run 2) fixed it.
4. **Decoupling is far better than the designer's.**  The designer's
   keepout band round the fine-pitch chips (3.5 mm beyond the pin tips,
   for escape routing) pushed every capacitor away; pcb-maker's `near`
   entries are the better answer.
5. **Capacitors tied to a part not fitted.**  `--near-decoupling` gave
   three fitted 0.1 uF capacitors on +3V3 (C13, C14, C32) to pin 8 of
   U5, a DNP EEPROM, the IC the schematic draws them nearest to; three
   of run 1's seven misses are those.  They decouple the rail for the
   FPGA and the FT2232H; a DNP IC's pins seem the wrong target.
6. **`--stackup-from` refused the board**: "expected exactly one stackup
   form in setup".  The board has a layer count but no stackup section
   (as `pcbnew` writes a new board); `--layers 4` worked.
7. **Board text is dropped**: the designer's silkscreen label (a
   `gr_text`, "Fructus Model A V0.1") is not in the result.
8. **Parallelism**: the ladder ran one router at a time under 1500 MB
   ("two routers of about 961 MB each ... do not fit"); the negotiation
   ran 1639 single batches to 140 parallel ones.  On a machine with
   little memory the wall clock is set by memory, not cores.
