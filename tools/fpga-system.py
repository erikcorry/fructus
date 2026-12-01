# =============================================================================
# fpga-system.py - the floorplan for tools/fpga-system.sv
# =============================================================================
#
#   nextpnr-ice40 --up5k --package sg48 --json top.json --pre-place tools/fpga-system.py
#
# The UP5K's four SPRAMs are two pairs at opposite bottom corners of the die.
# The processor's pair goes on the left, and the frame buffers on the right;
# the placer puts the processor and the display beside them.
#
# THERE WERE REGIONS TOO, one for the processor and its glue and one for the
# display, because left to itself the placer split them badly: the
# processor's read-to-address path crossed the die twice a cycle, and the
# system placed at 26.17 MHz against 27.82 pinned.  The processor's region
# had to widen twice as it grew, and at 4709 cells no longer placed.  What
# pulled the processor across was the system's logic decoded from the
# processor's address - its write enables and the I/O registers' read - which
# nextpnr timed through the fetch's arms of the address mux.  Decoded from
# the processor's flops instead, the regions buy nothing: with them 29.63 MHz
# (28.0 .. 30.6), with the SPRAMs alone 29.47 (28.5 .. 30.7), with nothing
# pinned 29.21 (27.7 .. 30.4), medians of sixteen.
# =============================================================================

BELS = {"ram_lo_RAM": "X0/Y0/spram_1", "ram_hi_RAM": "X0/Y0/spram_2",
        "fba_RAM": "X25/Y0/spram_3", "fbb_RAM": "X25/Y0/spram_4"}

for name, cell in ctx.cells:
    if name in BELS:
        cell.setAttr("BEL", BELS[name])

# THE HDMI LANES' SECOND BITS BESIDE THEIR PINS (FRUCTUS_HDMI).  A lane's d1
# and d1n reach their pin's D_OUT_1 in half a serial cycle, 4 ns at 126 MHz;
# from any tile but the one just inside the pad the route alone took 3 ns
# (two tiles across, or two rows in), and the serial clock failed at 110 MHz
# in some seeds (rtl/video/tmds.sv).  Each gets a cell of that tile, from
# the top (lc7) down, where carry chains, which start at lc0, are not; as a
# region of that one tile the placer sometimes found it full.
cells = {}
for name, cell in ctx.cells:  # (a comprehension can't iterate nextpnr's maps)
    cells[name] = cell
used = {}
for lane in "bgrc":
    for flop, pad in (("d1", "p_pad"), ("d1n", "n_pad")):
        io = cells.get(f"hdmi.{lane}.{pad}")
        if io is None or "BEL" not in io.attrs:
            continue
        x, y = (int(v[1:]) for v in str(io.attrs["BEL"]).split("/")[:2])
        x, y = (1 if x == 0 else 24 if x == 25 else x), (1 if y == 0 else 30 if y == 31 else y)
        for name, cell in cells.items():
            if cell.type == "ICESTORM_LC" and name.startswith(f"hdmi.{lane}.{flop}_"):
                k = used.get((x, y), 7)
                used[(x, y)] = k - 1
                cell.setAttr("BEL", f"X{x}/Y{y}/lc{k}")
                print(f"fpga-system.py: {name} at X{x}/Y{y}/lc{k}, beside {io.attrs['BEL']}")
