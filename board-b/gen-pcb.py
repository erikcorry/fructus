#!/usr/bin/env python3
"""Builds fructus-b.kicad_pcb from the schematic: outline, layers, parts placed.

For the placement stage: each run starts the board again from the schematic's
netlist, so it would throw away any routing.  Once routing starts, the board
file is edited in KiCad (or by the router) and this script is not run again.

The board: front edge (y = DEPTH) has the USB-A pair and the LEDs; the back
(y = 0) USB-C and HDMI; the Pmod socket on the right side with the power
header beside it.  Model B: Model A's layout with its VGA, audio, switches,
Qwiic socket and FT2232H taken out, and the flash kept clear for a test clip
(CLIP).
Parts on the top, but for the FPGA's and the FT2232H's decoupling capacitors,
on the back under the chips (BACK): JLC assembles both sides.  Units mm; x
right, y towards the front.
"""

import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

import pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
# The size: a Raspberry Pi 4's.  With the chips' decoupling on the back it
# routes at that; FRUCTUS_BOARD=100x70 (or any WxD) for a try at another.
WIDTH, DEPTH = (float(v) for v in os.environ.get('FRUCTUS_BOARD', '85x56').split('x'))
# Positions are given on the 85 x 56 board (P) or the 90 x 65 one before it
# (S), and scaled to the board's size.  The placement is chaotic, each small
# part taking the first free place, so they stay exact: rounding them to
# 0.01 mm moves parts by up to 28 mm.
PX, PY = WIDTH / 85, DEPTH / 56
SX, SY = PX * 85 / 90, PY * 56 / 65


def P(x, y):
    return x * PX, y * PY


def S(x, y):
    return x * SX, y * SY


ORIGIN = (100, 100)  # where the board's corner sits on KiCad's page
HOLE_INSET = 3.5     # M2.5 mounting holes, from each corner: a Raspberry Pi's size, and
                     # on the short edges a Pi 3's or 4's spacing (49 mm)
# The name on the silkscreen: (text, x, y of its centre, orientation, height),
# in the strip between the power header and the board's right edge.
LABEL = ('Fructus Model B\nV0.1 2026-12-18', *P(83.2, 12.3), 90, 0.8)

mm = pcbnew.FromMM


def at(x, y):
    return pcbnew.VECTOR2I(mm(ORIGIN[0] + x), mm(ORIGIN[1] + y))


# --- the netlist ------------------------------------------------------------------
def netlist():
    with tempfile.TemporaryDirectory() as d:
        out = f'{d}/n.net'
        subprocess.run(['kicad-cli', 'sch', 'export', 'netlist', '-o', out,
                        f'{HERE}/fructus-b.kicad_sch'], check=True, capture_output=True)
        s = open(out, encoding='utf-8').read()
    comps = {}
    for m in re.finditer(r'\(comp \(ref "([^"]+)"\).*?\(tstamps "[^"]+"\)\)', s, re.S):
        ref, body = m.group(1), m.group(0)
        fp = re.search(r'\(footprint "([^"]+)"\)', body)
        comps[ref] = {
            'value': re.search(r'\(value "([^"]*)"\)', body).group(1),
            'footprint': fp.group(1) if fp else '',
            'group': (re.search(r'\(field \(name "Group"\) "([^"]*)"\)', body) or [None, ''])[1],
            'uuid': re.search(r'\(tstamps "([^"]+)"\)', body).group(1),
            'dnp': '(property (name "dnp"))' in body,
        }
    nets = {}
    for chunk in re.split(r'\n\s*\(net ', s)[1:]:
        name = re.search(r'\(name "([^"]*)"\)', chunk).group(1)
        for ref, pin in re.findall(r'\(node \(ref "([^"]+)"\) \(pin "([^"]+)"\)', chunk):
            nets[(ref, pin)] = name
    return comps, nets


def load(footprint):
    lib, name = footprint.split(':')
    path = f'{HERE}/lib/fructus.pretty' if lib == 'fructus' else f'/usr/share/kicad/footprints/{lib}.pretty'
    fp = pcbnew.FootprintLoad(path, name)
    assert fp, footprint
    fp.SetFPID(pcbnew.LIB_ID(lib, name))
    return fp


# --- placement ----------------------------------------------------------------------
# Connectors at an edge: (edge, position along it, the footprint's mouth
# direction, the distance from its origin to the PCB edge along that direction).
# Edges are 'back', 'front', 'left', 'right'; along the back and front the
# position is x, along the sides y.
MOUTH = {'+y': (0, 1), '-y': (0, -1), '+x': (1, 0), '-x': (-1, 0)}
EDGE_NORMAL = {'back': (0, -1), 'front': (0, 1), 'left': (-1, 0), 'right': (1, 0)}
AT_EDGE = {
    # USB-C: power and the FPGA's USB; 1 mm short of 14, so a 23 mm HDMI plug
    # beside its (12.35 mm) plug has 1.5 mm to spare
    'J1': ('back', 14 * SX - 1, '+y', 4.2),
    'J6': ('back', 33 * SX, '+y', 3.5),     # HDMI, next to the FPGA
    'J2': ('front', 17 * SX, '-x', 13.01),  # USB-A pair
    'J7': ('right', 33.1 * PY, '-x', 12.57),  # Pmod
}


def hold():
    """Writes held.json from fructus-b.kicad_pcb."""
    board = pcbnew.LoadBoard(f'{HERE}/fructus-b.kicad_pcb')
    row = {p.GetParentFootprint().GetReference() for p in board.GetPads() if p.GetNetname() in HDMI}
    out = {}
    for fp in board.GetFootprints():
        ref, p = fp.GetReference(), fp.GetPosition()
        if (fp.GetLayer() == pcbnew.F_Cu and not fp.IsBoardOnly()
                and ref not in AT_EDGE and ref not in FIXED and ref not in row):
            out[ref] = [round(pcbnew.ToMM(p.x) - ORIGIN[0], 6), round(pcbnew.ToMM(p.y) - ORIGIN[1], 6),
                        fp.GetOrientationDegrees()]
    def xy(p):
        return [round(pcbnew.ToMM(p.x) - ORIGIN[0], 6), round(pcbnew.ToMM(p.y) - ORIGIN[1], 6)]

    # a track: net, layer, width, its ends; a via: net, size, drill, place
    lanes = []
    for t in board.GetTracks():
        if t.GetNetname() not in HDMI:
            continue
        if t.Type() == pcbnew.PCB_VIA_T:
            lanes.append([t.GetNetname(), pcbnew.ToMM(t.GetWidth(pcbnew.F_Cu)),
                          pcbnew.ToMM(t.GetDrillValue()), *xy(t.GetPosition())])
        else:
            lanes.append([t.GetNetname(), board.GetLayerName(t.GetLayer()), pcbnew.ToMM(t.GetWidth()),
                          *xy(t.GetStart()), *xy(t.GetEnd())])
    order = sorted(out, key=lambda r: (r.rstrip('0123456789'), int(re.search(r'\d+$', r)[0])))
    with open(HELD, 'w', encoding='utf-8') as f:
        f.write('{"parts": {\n' + ',\n'.join(f'  {json.dumps(r)}: {json.dumps(out[r])}' for r in order)
                + '\n},\n"lanes": [\n' + ',\n'.join('  ' + json.dumps(e) for e in lanes) + '\n]}\n')
    print(len(out), 'parts and', len(lanes), 'pieces of the HDMI lanes held')


def use_held():
    """Takes held.json's parts as FIXED, out of the tables that would place
    them again; its lanes."""
    if not os.path.exists(HELD):
        return []
    with open(HELD, encoding='utf-8') as f:
        held = json.load(f)
    FIXED.update({r: tuple(v) for r, v in held['parts'].items()})
    HELD_REFS.update(held['parts'])
    return held['lanes']


HELD_REFS = set()


def clip_box(fp):
    """The clip's keep-out round fp, board coordinates."""
    x0, y0, x1, y1 = box(fp)
    across, ends = CLIP[fp.GetReference()]
    if round(fp.GetOrientationDegrees()) % 180 == 0:  # pin rows left and right
        return x0 - across, y0 - ends, x1 + across, y1 + ends
    return x0 - ends, y0 - across, x1 + ends, y1 + across


def unhold_clip(comps):
    """Held parts in a clip's keep-out are placed afresh; then the tables
    lose what is held."""
    for ref in CLIP:
        fp = load(comps[ref]['footprint'])
        fp.SetReference(ref)
        x, y, r = FIXED[ref]
        fp.SetOrientationDegrees(r)
        fp.SetPosition(at(x, y))
        keep = clip_box(fp)
        for h in sorted(HELD_REFS & set(comps)):
            g = load(comps[h]['footprint'])
            g.SetOrientationDegrees(FIXED[h][2])
            g.SetPosition(at(*FIXED[h][:2]))
            if overlaps(box(g), keep):
                print(f'{h} is in the way of {ref}\'s clip: placed afresh')
                del FIXED[h]
                HELD_REFS.discard(h)
    for table in (NEAR, PROTECT, DECOUPLE):
        for ref in [r for r in table if r in FIXED]:
            del table[ref]


def lay_lanes(board, lanes):
    for net, *e in lanes:
        n = board.FindNet(net)
        if isinstance(e[0], str):
            layer, width, x0, y0, x1, y1 = e
            track(board, n, board.GetLayerID(layer), at(x0, y0), at(x1, y1), width)
        else:
            size, drill, x, y = e
            via = pcbnew.PCB_VIA(board)
            via.SetPosition(at(x, y))
            via.SetWidth(pcbnew.F_Cu, mm(size))
            via.SetDrill(mm(drill))
            via.SetNet(n)
            via.SetLocked(True)
            board.Add(via)


def angle(v):
    """Orientation, KiCad's degrees counterclockwise on screen (y down), that
    turns direction (0, 1) into v."""
    return {(0, 1): 0, (1, 0): 90, (0, -1): 180, (-1, 0): 270}[v]


def place_at_edge(fp, edge, along, mouth, offset):
    m, n = MOUTH[mouth], EDGE_NORMAL[edge]
    rot = (angle(n) - angle(m)) % 360
    if edge in ('back', 'front'):
        ex, ey = along, (0 if edge == 'back' else DEPTH)
    else:
        ex, ey = (0 if edge == 'left' else WIDTH), along
    # the origin sits `offset` inside the edge, along the inward normal
    fp.SetOrientationDegrees(rot)
    fp.SetPosition(at(ex - n[0] * offset, ey - n[1] * offset))


# Room for the HDMI lanes.  The resistors' row (0603: 10.9 mm wide, twice
# the socket's 5.5 mm of TMDS pins) needs about 2.7 mm of depth to fan out
# to from the socket, and as much again to gather in to the FPGA's corner
# past the escape vias.  With the FPGA 6 mm further back and the row 3.5 mm
# from the socket's pads, the router lays all 16 lanes, skews under 3 mm; at
# 0, 3 and 4.5 mm it left lanes open or 10-17 mm apart.  (No 270 ohm array
# or 0402 is a JLC basic part, to make the row narrower.)
FPGA_DY = 6
ROW_GAP = 3.5

# Single parts: (x, y, orientation).
FIXED = {
    'U1': (S(33, 21)[0], S(33, 21)[1] + FPGA_DY, 0),    # FPGA, behind HDMI's row
    'U9': (P(13.2, 11.5)[0] - 1, P(13.2, 11.5)[1], 0),    # USB-C ESD, in front of J1's pins
    'U3': (*P(25.2, 33.2), 0),    # flash, below the FPGA; 0.3 up from Model A's, for CLIP's room above J2
    'U4': (S(40, 34)[0], S(40, 34)[1] + 3, 0),    # 12 MHz, below the FPGA
    'U7': (*P(44.4, 23), 0),  # 1.2 V
    'D2': (*S(55, 62), 0), 'D3': (*S(59, 62), 0),
    # power for jumper wires, beside the Pmod socket, pins running frontwards:
    # where it was against Model A's VGA socket's flange, 4 mm in from the edge
    'J9': (*P(79.75, 9), 0),
}

# Parts too big to pin by hand where they belong: each settles at the free
# place nearest its point, after the fixed parts and before the small ones,
# so its decoupling still gathers round it.  The 3.3 V regulator, an SOT-223.
NEAR = {'U6': P(44.4, 17),
        'J10': (8.5, 51),  # the boot buttons' riser pins, front left corner
        'J11': (4, 47)}  # the jumpers, on the left edge behind H3, beside J10

# held.json: what is kept from the routed board.  "parts" is {ref: [x, y,
# orientation]}, placed as FIXED ones are.  "lanes" is the HDMI lanes' copper,
# laid again and locked: the router's luck with them varies, 0 to 4 of the 8
# TMDS lines all on the top in 14 runs, where these have 7.  Without it one new or bigger part
# sends fifty others elsewhere, each small part taking the first free place,
# and the routing starts again from nothing known.  To change the board, take
# the parts in the way out of the file: they settle again, by the rules below,
# round those that stay.  `gen-pcb.py hold' writes it from fructus-b.kicad_pcb:
# every part on the top that the tables above don't place.  If the FPGA, the
# HDMI socket or the resistors between them move, empty "lanes".
HELD = f'{HERE}/held.json'

# Groups of small parts: each gathers round an anchor, every part at the
# nearest free place to it, so a chip's decoupling ends up round the chip.
ANCHORS = {
    'Power input': S(7, 12),
    'Flash': S(21, 33),
    'USB-C data': S(14, 25),  # where Model A's FT2232H was
    'Clock': S(40, 37),
    'HDMI': S(44, 9),  # beside the socket, off the TMDS pairs' way to the FPGA
    'FPGA supplies': (S(33, 21)[0], S(33, 21)[1] + FPGA_DY),
    'Regulators': S(47, 24),
    'Supply links': S(47, 24),
    # beside the FPGA and the oscillator, on the side away from the artwork
    'Test pads: 1.2 V': P(40, 27),
    'Test pads: clock': P(33, 37),
    'Boot buttons for a case': (12, 46),  # J10's 3.3 V link, beside it
    'Jumpers': (6, 37),  # J11's pull-ups and 1k, behind it
    'SPI header': S(72, 30),
    'SPI header: pins 7, 8 and 10': (72.6, 17.85),  # beside J7
    'SPI header: four-bit': (72.6, 17.85),
    'USB-A ports': S(20, 42),
    'Soft and hard boot': S(43, 55),
    'Status': S(56, 58),
}
EDGE_MARGIN = 0.5  # small parts keep this far inside the outline
# Fine-pitch chips: small parts keep this far beyond the pin tips, so every
# pin has room for its track and via out.  The corners, where there are no
# pins, are left open, and the nearest decoupling settles there.
FANOUT = {'U1': 3.5}  # of 2.5, 3.0 and 3.5 tried, 3.5 routed best
# Kept clear for a SOIC-8 test clip, which writes the flash in place (the
# FPGA held in reset): no part on the top within these margins of the
# chip's courtyard, mm across its pin rows and beyond its ends.  The clip's
# jaws close over the pins' feet, so even an 0402 there is in their way;
# its decoupling goes underneath (BACK).  Guesses until the clip is measured.
CLIP = {'U3': (2.5, 1.5)}
# On the silkscreen at the flash's end towards the FPGA, the step not to forget.
CLIP_NOTE = ('U3', 'flash: jumper J10 3-4', 0.8)
# Kept clear for tracks: (x0, y0, x1, y1).  The TMDS pairs' way from the
# FPGA to the HDMI socket behind it.
CORRIDORS = [(*S(27, 0), S(39, 18)[0], S(39, 18)[1] + FPGA_DY)]

# Decoupling: each capacitor at the supply pin it serves, placed before the
# groups, at the nearest free place to the pin.  A pin of a FANOUT chip gets
# a slot through the band in front of it, SLOT either side of the pin: a
# supply pin's track goes to its capacitor, not out, so the capacitor only
# takes the room that pin would have used.
#
# In the order they need to be near.  Where supply pins are neighbours (the
# FPGA's 29, 30 and 33) the first placed takes the place at the pins and
# pushes the next out, so the order is the priority:
#   1. cores and PLLs: the lowest voltages and the fastest current steps, or
#      analog, where supply noise is clock jitter;
#   2. fast I/O and clocks: the FPGA's banks (VCCIO_0 drives HDMI at 252
#      Mbit/s), the oscillator, the flash;
#   3. slow parts, and the regulators' own capacitors, which keep the LDOs
#      stable a few mm away as well;
#   4. bulk, near their pins where room is left.
DECOUPLE = {
    # 1: the FPGA's core at both its pins and its PLL
    'C11': ('U1', '5'), 'C12': ('U1', '30'), 'C9': ('U1', '29'),
    # 2: the FPGA's I/O banks, VCCIO_0 first; the oscillator, the flash
    'C15': ('U1', '33'), 'C13': ('U1', '1'), 'C14': ('U1', '22'),
    'C32': ('U4', '6'), 'C31': ('U3', '8'),
    # 3: the regulators' input and output; the USB-A ports' ESD
    'C4': ('U7', '5'), 'C3': ('U7', '1'), 'C2': ('U6', '2'), 'C1': ('U6', '3'),
    'C34': ('U10', '5'), 'C36': ('U11', '5'),
    # 4: bulk
    'C10': ('U1', '29'), 'C8': ('U1', '24'), 'C16': ('U1', '33'),
}
SLOT = 0.9

# Decoupling on the back, under the chip (as the UPduino does): the chip's
# capacitors in DECOUPLE go to the board's back, each on its supply pin's side
# of the chip, its axis pointing at the chip's centre, the supply pad out
# towards the pin's via and the ground pad in, on the back's ground fill.  The front's band round the pins is then the signals' alone.
# ref: (the capacitors' centres from the chip's centre, mm; ground vias
# under the chip where it has no exposed pad's: grid side, pitch).
BACK = {'U1': (3.0, None),
        'U3': (1.6, None)}  # the flash's, out of the clip's way: CLIP
BACK_ROW = 1.2   # mm further out for a second row, where the first is full
GND = '/GND'


def box_back(fp):
    """A back-side part's courtyard, board coordinates."""
    fp.BuildCourtyardCaches()
    c = fp.GetCourtyard(pcbnew.B_CrtYd)
    b = c.BBox() if not c.IsEmpty() else fp.GetBoundingBox(False)
    return (pcbnew.ToMM(b.GetLeft()) - ORIGIN[0], pcbnew.ToMM(b.GetTop()) - ORIGIN[1],
            pcbnew.ToMM(b.GetRight()) - ORIGIN[0], pcbnew.ToMM(b.GetBottom()) - ORIGIN[1])


def under(fp, chip, pad, r, taken):
    """Puts capacitor fp on the back under chip, on pad's side, r from the
    centre (a row further out if that is full), as near in line with the pad
    as the capacitors placed before it allow, ground pad inwards."""
    fp.Flip(fp.GetPosition(), pcbnew.FLIP_DIRECTION_LEFT_RIGHT)
    c, p = chip.GetPosition(), pad.GetPosition()
    cx, cy = pcbnew.ToMM(c.x) - ORIGIN[0], pcbnew.ToMM(c.y) - ORIGIN[1]
    dx, dy = pcbnew.ToMM(p.x - c.x), pcbnew.ToMM(p.y - c.y)
    n = ((1 if dx > 0 else -1), 0) if abs(dx) > abs(dy) else (0, (1 if dy > 0 else -1))
    t = (-n[1], n[0])
    s = dx * t[0] + dy * t[1]
    for row in range(3):
        radial = r + row * BACK_ROW
        for k in range(25):
            off = (k + 1) // 2 * 0.25 * (1 if k % 2 else -1)
            along = s + off
            if abs(along) > radial - 0.5:
                continue
            x, y = cx + n[0] * radial + t[0] * along, cy + n[1] * radial + t[1] * along
            for rot in (0, 90, 180, 270):
                fp.SetOrientationDegrees(rot)
                fp.SetPosition(at(x, y))
                g = [q for q in fp.Pads() if q.GetNetname() == GND][0].GetPosition()
                if (pcbnew.ToMM(g.x) - ORIGIN[0] - x) * n[0] + (pcbnew.ToMM(g.y) - ORIGIN[1] - y) * n[1] < -0.1:
                    break
            b = box_back(fp)
            if not any(overlaps(b, o) for o in taken):
                taken.append(b)
                return row
    print(f'no room under {chip.GetReference()} for {fp.GetReference()}')


# The link from a supply pin to its capacitor under the chip, laid before
# routing (locked, so the router keeps it): out from the pin on the front,
# STUB wide, to a via just past the pins' tips (or up to 1 mm further out or
# to the side, the nearest place that keeps clear),
# then on the back to the capacitor's supply pad: along the via's line and
# in, in and along, or straight, whichever keeps clear first.  A via in
# the band is the router's hardest small task; these are fixed by the
# placement anyway.  Second-row capacitors are left to the router: their
# ground pad lies between the via and their supply pad.
STUB, LINK = 0.25, 0.3   # track widths, front and back
LINK_VIA = (0.45, 0.2)
MASK_GAP = 0.05         # a via's edge to a pad it must not be in


def track(board, net, layer, a, b, width):
    t = pcbnew.PCB_TRACK(board)
    t.SetLayer(layer)
    t.SetNet(net)
    t.SetWidth(mm(width))
    t.SetStart(a)
    t.SetEnd(b)
    t.SetLocked(True)
    board.Add(t)


def clear(board, net, shapes, layers):
    """Whether shapes (on layers) keep 0.15 mm from every other net's
    copper there."""
    gap = mm(0.15)
    items = list(board.GetTracks()) + list(board.GetPads())
    for u in items:
        if u.GetNetCode() == net.GetNetCode():
            continue
        for layer in layers:
            if not u.IsOnLayer(layer):
                continue
            other = u.GetEffectiveShape(layer)
            if any(other.Collide(sh, gap) for sh in shapes):
                return False
    return True


def link(board, chip, pad, cap, vias):
    """Lays pad's link to cap's supply pad, if it keeps clear of what is
    there; vias holds the link vias placed so far (board units), which a new
    one keeps 0.6 mm from.  Whether it was laid."""
    c, p = chip.GetPosition(), pad.GetPosition()
    dx, dy = p.x - c.x, p.y - c.y
    n = ((1 if dx > 0 else -1), 0) if abs(dx) > abs(dy) else (0, (1 if dy > 0 else -1))
    pb = pad.GetBoundingBox()
    tip = (pb.GetRight() - p.x if n[0] > 0 else p.x - pb.GetLeft() if n[0] < 0
           else pb.GetBottom() - p.y if n[1] > 0 else p.y - pb.GetTop())
    net = pad.GetNet()
    q = [x for x in cap.Pads() if x.GetNetCode() == pad.GetNetCode()][0].GetPosition()
    first = tip + mm(0.15 + LINK_VIA[0] / 2)
    t = (-n[1], n[0])
    spots = sorted(((first + mm(o), mm(a)) for o in (0, 0.5, 1.0) for a in (0, 0.5, -0.5, 1.0, -1.0)),
                   key=lambda e: (e[0] - first) ** 2 + e[1] ** 2)
    for out, side in spots:
        v = pcbnew.VECTOR2I(p.x + n[0] * out + t[0] * side, p.y + n[1] * out + t[1] * side)
        if any((v - w).EuclideanNorm() < mm(LINK_VIA[0] + 0.15) for w in vias):
            continue
        if not (clear(board, net, [pcbnew.SHAPE_CIRCLE(v, mm(LINK_VIA[0] / 2))],
                      [pcbnew.F_Cu, pcbnew.In1_Cu, pcbnew.In2_Cu, pcbnew.B_Cu])
                and clear(board, net, [pcbnew.SHAPE_SEGMENT(p, v, mm(STUB))], [pcbnew.F_Cu])):
            continue
        # on the back: along the via's line (across the pins' direction) to
        # the pad's column and in; in to the pad's line and along; straight
        along = pcbnew.VECTOR2I(q.x, v.y) if n[0] == 0 else pcbnew.VECTOR2I(v.x, q.y)
        inward = pcbnew.VECTOR2I(v.x, q.y) if n[0] == 0 else pcbnew.VECTOR2I(q.x, v.y)
        for corner in (along, inward, None):
            straight = corner is None or corner == v or corner == q
            back = [(v, q)] if straight else [(v, corner), (corner, q)]
            if clear(board, net, [pcbnew.SHAPE_SEGMENT(a, b, mm(LINK)) for a, b in back],
                     [pcbnew.B_Cu]):
                break
        else:
            continue
        break
    else:
        return False
    vias.append(v)
    via = pcbnew.PCB_VIA(board)
    via.SetPosition(v)
    via.SetWidth(pcbnew.F_Cu, mm(LINK_VIA[0]))
    via.SetDrill(mm(LINK_VIA[1]))
    via.SetNet(net)
    via.SetLocked(True)
    board.Add(via)
    track(board, net, pcbnew.F_Cu, p, v, STUB)
    for a, b in back:
        track(board, net, pcbnew.B_Cu, a, b, LINK)
    return True


# Pins boxed in on the top by the HDMI lanes: on the FPGA's top edge 38 to 41
# lie between D2 (43, 42) and D1 (37, 36), whose traces both fan out to the
# resistors' row.  Each gets a stub out and a via, laid before routing, so it
# leaves on another layer; the vias alternate near and far, the pins being
# 0.5 mm apart.  (No other pins can carry the lanes: 39 to 41 are the LED
# drivers' and every other pair on the die's top edge is used.)
ESCAPES = {'U1': ['38', '39', '40', '41']}


def escapes(board, placed, vias):
    for ref, nums in ESCAPES.items():
        chip = placed[ref]
        for k, num in enumerate(nums):
            pad = chip.FindPadByNumber(num)
            c, p = chip.GetPosition(), pad.GetPosition()
            dx, dy = p.x - c.x, p.y - c.y
            n = ((1 if dx > 0 else -1), 0) if abs(dx) > abs(dy) else (0, (1 if dy > 0 else -1))
            pb = pad.GetBoundingBox()
            tip = (pb.GetRight() - p.x if n[0] > 0 else p.x - pb.GetLeft() if n[0] < 0
                   else pb.GetBottom() - p.y if n[1] > 0 else p.y - pb.GetTop())
            out = tip + mm(0.15 + LINK_VIA[0] / 2 + (0.6 if k % 2 else 0))
            v = pcbnew.VECTOR2I(p.x + n[0] * out, p.y + n[1] * out)
            via = pcbnew.PCB_VIA(board)
            via.SetPosition(v)
            via.SetWidth(pcbnew.F_Cu, mm(LINK_VIA[0]))
            via.SetDrill(mm(LINK_VIA[1]))
            via.SetNet(pad.GetNet())
            via.SetLocked(True)
            board.Add(via)
            track(board, pad.GetNet(), pcbnew.F_Cu, p, v, STUB)
            vias.append(v)


# USB-C's second VBUS pad, the far side of the data pins from the fuse: a
# track straight down to the ESD chip's VBUS pin in front of it, with a via
# on the way, so the router joins the via to the fuse's side on the back
# rather than threading a power track between the data lines.  (pad, pin)
VBUS_LINK = (('J1', '/VBUS_IN'), ('U9', '5'))
VBUS_WIDTH = 0.5
VBUS_VIA = (0.8, 0.4)


def vbus_link(board, placed, vias):
    (conn, net), (chip, num) = VBUS_LINK
    pin = placed[chip].FindPadByNumber(num)
    q = pin.GetPosition()
    pads = [p for p in placed[conn].Pads() if p.GetNetname() == net]
    pad = min(pads, key=lambda p: abs(p.GetPosition().x - q.x))
    a = pad.GetPosition()
    bottom = pad.GetBoundingBox().GetBottom()
    corner = pcbnew.VECTOR2I(a.x, q.y)
    v = pcbnew.VECTOR2I(a.x, (bottom + q.y) // 2)
    n = pad.GetNet()
    shapes = [pcbnew.SHAPE_SEGMENT(a, corner, mm(VBUS_WIDTH)), pcbnew.SHAPE_SEGMENT(corner, q, mm(VBUS_WIDTH))]
    if not (clear(board, n, shapes, [pcbnew.F_Cu])
            and clear(board, n, [pcbnew.SHAPE_CIRCLE(v, mm(VBUS_VIA[0] / 2))],
                      [pcbnew.F_Cu, pcbnew.In1_Cu, pcbnew.In2_Cu, pcbnew.B_Cu])):
        print(f'{conn} to {chip}.{num} left to the router: no clear link')
        return
    track(board, n, pcbnew.F_Cu, a, v, VBUS_WIDTH)
    track(board, n, pcbnew.F_Cu, v, corner, VBUS_WIDTH)
    track(board, n, pcbnew.F_Cu, corner, q, VBUS_WIDTH)
    via = pcbnew.PCB_VIA(board)
    via.SetPosition(v)
    via.SetWidth(pcbnew.F_Cu, mm(VBUS_VIA[0]))
    via.SetDrill(mm(VBUS_VIA[1]))
    via.SetNet(n)
    via.SetLocked(True)
    board.Add(via)
    vias.append(v)


# USB-C's data pair to the FT2232H (480 Mbit/s), laid here rather than left
# to the router, which takes D+ and D- as two unrelated nets.  The socket has
# each line twice, interleaved (B6 D+, A7 D-, A6 D+, B7 D-), and the ESD
# chip each twice, joined inside it (D+ on 1 and 6, D- on 3 and 4): so D+
# stays on the top, its two pads joined under D-'s vias and run down to the
# middle of the chip's D+ row; D- takes vias at both its pads, joins them on
# the back and comes up below the chip's D- row.  From the chip's pins 1 and
# 3 the two run as a pair, USB_W wide and USB_GAP apart over layer 2's
# ground (about 90 ohm differential on JLC's 0.21 mm prepreg), round the
# FT2232H's band to its pins 7 and 8 from the side, at their own 0.5 mm.
USB_PAIR = ('J1', 'U9', 'U2', '/USBC_DP', '/USBC_DM')
USB_W, USB_GAP = 0.3, 0.2
USB_NECK = 0.2      # mm, the tracks among the socket's and the chip's pads
USB_VIA = (0.45, 0.2)
USB_CLEAR = 0.15


def usb_plan(placed):
    """The pair's copper, mm on KiCad's page: ([(layer, net, a, b, width)],
    [(net, centre)]), or None where the parts aren't laid out as assumed."""
    conn, esd, chip, dp, dm = USB_PAIR
    if chip not in placed:
        return None
    xy = lambda p: (pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y))
    jp = {p.GetNumber(): p for p in placed[conn].Pads()}
    b6, a7, a6, b7 = (xy(jp[n]) for n in ('B6', 'A7', 'A6', 'B7'))
    e = {n: placed[esd].FindPadByNumber(n) for n in '123456'}
    p1, p3, p4, p6 = (xy(e[n]) for n in '1346')
    q7, q8 = xy(placed[chip].FindPadByNumber('7')), xy(placed[chip].FindPadByNumber('8'))
    pitch = USB_W + USB_GAP
    xd = (p1[0] + p6[0]) / 2
    if not (b6[0] < a7[0] < a6[0] < b7[0] and a7[0] < xd < b7[0] and p1[0] < p6[0]
            and abs(p1[1] - p6[1]) < 1e-3 and abs(p3[1] - p4[1]) < 1e-3 and p1[1] < p3[1]
            and abs(q7[0] - q8[0]) < 1e-3 and abs(q8[1] - q7[1] - pitch) < 1e-3
            and q7[0] < pcbnew.ToMM(placed[chip].GetPosition().x)):
        return None
    F, B = pcbnew.F_Cu, pcbnew.B_Cu
    segs, vias = [], []

    def s(layer, net, a, b, w=USB_NECK):
        segs.append((layer, net, a, b, w))
    r = USB_VIA[0] / 2
    yb = pcbnew.ToMM(jp['A6'].GetBoundingBox().GetBottom())
    yv = yb + USB_CLEAR + r                     # D-'s vias
    yj = yv + r + USB_CLEAR + USB_NECK / 2      # D+'s join, under them
    y1, y3 = p1[1], p3[1]
    xm = (b6[0] + a6[0]) / 2
    for pad in (b6, a6):
        s(F, dp, pad, (pad[0], yj))
    s(F, dp, (b6[0], yj), (xm, yj))
    s(F, dp, (xm, yj), (a6[0], yj))
    s(F, dp, (xm, yj), (xm, y1))
    s(F, dp, p1, (xm, y1))
    s(F, dp, (xm, y1), p6)
    for pad in (a7, b7):
        s(F, dm, pad, (pad[0], yv))
        vias.append((dm, (pad[0], yv)))
    s(B, dm, (a7[0], yv), (xd, yv))
    s(B, dm, (xd, yv), (b7[0], yv))
    yu = pcbnew.ToMM(e['3'].GetBoundingBox().GetBottom()) + USB_CLEAR + r + 0.05
    s(B, dm, (xd, yv), (xd, yu))
    vias.append((dm, (xd, yu)))
    s(F, dm, (xd, yu), (xd, y3))
    s(F, dm, p3, (xd, y3))
    s(F, dm, (xd, y3), p4)
    # out: D- along its row from pin 3; D+ from pin 1 past pin 2's end and
    # down at 45 degrees to its place above D-
    y_dp = y3 - pitch
    xk = pcbnew.ToMM(e['1'].GetBoundingBox().GetLeft()) - 0.1
    x0 = xk - (y_dp - y1)
    s(F, dp, p1, (xk, y1))
    s(F, dp, (xk, y1), (x0, y_dp))
    s(F, dm, p3, (x0, y3), USB_W)
    # the pair's centre line: left, down outside the FT2232H's band, and in
    # to pins 7 and 8 from the side; D- on its left hand, so inside each turn
    band = pcbnew.ToMM(placed[chip].FindPadByNumber('7').GetBoundingBox().GetLeft()) - FANOUT[chip]
    cx = band - 0.1 - USB_W / 2 - pitch / 2
    yc, ye, k = (y_dp + y3) / 2, (q7[1] + q8[1]) / 2, 1.0
    centre = [(x0, yc), (cx, yc), (cx, ye - k), (cx + k, ye), (q7[0], ye)]

    def offset(d):
        heads = []
        for (ax, ay), (bx, by) in zip(centre, centre[1:]):
            n = ((bx - ax) ** 2 + (by - ay) ** 2) ** 0.5
            heads.append(((by - ay) / n, -(bx - ax) / n))   # the left hand's normal
        out = [(centre[0][0] + d * heads[0][0], centre[0][1] + d * heads[0][1])]
        for v, n1, n2 in zip(centre[1:-1], heads, heads[1:]):
            f = d / (1 + n1[0] * n2[0] + n1[1] * n2[1])
            out.append((v[0] + f * (n1[0] + n2[0]), v[1] + f * (n1[1] + n2[1])))
        out.append((centre[-1][0] + d * heads[-1][0], centre[-1][1] + d * heads[-1][1]))
        return out
    for net, d in ((dm, pitch / 2), (dp, -pitch / 2)):
        line = offset(d)
        for a, b in zip(line, line[1:]):
            s(F, net, a, b, USB_W)
    return segs, vias


def usb_corridors(plan):
    """Room for the pair's top copper, kept from the small parts: boxes,
    board coordinates."""
    out = []
    for layer, _, a, b, w in plan[0]:
        if layer == pcbnew.F_Cu:
            m = w / 2 + 0.3
            out.append((min(a[0], b[0]) - m - ORIGIN[0], min(a[1], b[1]) - m - ORIGIN[1],
                        max(a[0], b[0]) + m - ORIGIN[0], max(a[1], b[1]) + m - ORIGIN[1]))
    return out


def usb_pair(board, plan, laid):
    """Lays the plan, all of it if all of it keeps clear, or none."""
    pt = lambda p: pcbnew.VECTOR2I(mm(p[0]), mm(p[1]))
    net = lambda n: board.FindNet(n)
    every = [pcbnew.F_Cu, pcbnew.In1_Cu, pcbnew.In2_Cu, pcbnew.B_Cu]
    for layer, n, a, b, w in plan[0]:
        if not clear(board, net(n), [pcbnew.SHAPE_SEGMENT(pt(a), pt(b), mm(w))], [layer]):
            return f'{n} at {a} blocked'
    for n, c in plan[1]:
        if not clear(board, net(n), [pcbnew.SHAPE_CIRCLE(pt(c), mm(USB_VIA[0] / 2))], every):
            return f'{n} via at {c} blocked'
    for layer, n, a, b, w in plan[0]:
        track(board, net(n), layer, pt(a), pt(b), w)
    for n, c in plan[1]:
        via = pcbnew.PCB_VIA(board)
        via.SetPosition(pt(c))
        via.SetWidth(pcbnew.F_Cu, mm(USB_VIA[0]))
        via.SetDrill(mm(USB_VIA[1]))
        via.SetNet(net(n))
        via.SetLocked(True)
        board.Add(via)
        laid.append(pt(c))
    return None


def ground_fill(board):
    """The back's spare copper as ground: the capacitors' ground pads on
    it, and through their vias and route-pcb.py's stitching, layer 2's
    plane.  Layer 2 stays the solid plane, 0.2 mm under the top's signals;
    this one is cut by the back's tracks and parts."""
    z = pcbnew.ZONE(board)
    z.SetLayer(pcbnew.B_Cu)
    z.SetNet(board.FindNet(GND))
    z.SetLocalClearance(mm(0.25))
    z.SetMinThickness(mm(0.2))
    # thermal reliefs (a solid joint would heat the ground pad far more than
    # the supply pad's track), narrow enough that two spokes reach every pad
    # between the tracks under the chips
    z.SetThermalReliefGap(mm(0.25))
    z.SetThermalReliefSpokeWidth(mm(0.3))
    z.SetZoneName('GND on the back')
    outline = z.Outline()
    outline.NewOutline()
    for x, y in [(0, 0), (WIDTH, 0), (WIDTH, DEPTH), (0, DEPTH)]:
        outline.Append(at(x, y).x, at(x, y).y)
    board.Add(z)


def ground_vias(board, placed, caps, vias):
    """Each capacitor's ground pad under a chip gets its own via to layer 2's
    plane, beside the pad, inwards first: its return current goes straight
    down, whatever the router runs across the pour.  Not in a pad on the top,
    ground's own neither: an open hole drains the solder from the joint.  With
    all the places beside the pad taken, the nearest clear one, by a track
    with a corner in it if need be.  vias as link()'s."""
    gnd = board.FindNet(GND)
    tops = [q.GetEffectiveShape(pcbnew.F_Cu) for q in board.GetPads()
            if q.GetAttribute() == pcbnew.PAD_ATTRIB_SMD and q.IsOnLayer(pcbnew.F_Cu)
            and min(q.GetSize().x, q.GetSize().y) < mm(2)]  # the FPGA's thermal pad is full of vias
    steps = [mm(0.1 * k) for k in range(-15, 16)]
    wide = sorted(((o, a) for o in steps for a in steps), key=lambda e: e[0] ** 2 + e[1] ** 2)
    for cap, chip in caps:
        g = [q for q in cap.Pads() if q.GetNetname() == GND][0]
        s = [q for q in cap.Pads() if q.GetNetname() != GND][0]
        p = g.GetPosition()
        d = p - s.GetPosition()  # along the capacitor, inwards
        n = (1 if d.x > 0 else -1, 0) if abs(d.x) > abs(d.y) else (0, 1 if d.y > 0 else -1)
        t = (-n[1], n[0])
        half = (g.GetBoundingBox().GetWidth() if n[0] else g.GetBoundingBox().GetHeight()) // 2
        first = half + mm(0.15 + LINK_VIA[0] / 2)
        spots = [(first, 0), (first + mm(0.3), 0), (0, first), (0, -first),
                 (first, mm(0.5)), (first, -mm(0.5)), (0, first + mm(0.3)), (0, -first - mm(0.3))]
        for o, a in spots + wide:
            v = pcbnew.VECTOR2I(p.x + n[0] * o + t[0] * a, p.y + n[1] * o + t[1] * a)
            if any((v - w).EuclideanNorm() < mm(LINK_VIA[0] + 0.15) for w in vias):
                continue
            ring = pcbnew.SHAPE_CIRCLE(v, mm(LINK_VIA[0] / 2))
            if any(q.Collide(ring, mm(MASK_GAP)) for q in tops):
                continue
            if g.GetEffectiveShape(pcbnew.B_Cu).Collide(ring, mm(MASK_GAP)):
                continue
            others = [w.GetPosition() for w in board.GetTracks() if w.Type() == pcbnew.PCB_VIA_T]
            if any((v - w).EuclideanNorm() < mm(0.6) for w in others):
                continue
            if not clear(board, gnd, [ring], [pcbnew.F_Cu, pcbnew.In1_Cu, pcbnew.In2_Cu, pcbnew.B_Cu]):
                continue
            ways = [[p, v]] + [[p, c, v] for c in (pcbnew.VECTOR2I(p.x, v.y), pcbnew.VECTOR2I(v.x, p.y))
                               if c != p and c != v]
            way = next((w for w in ways if clear(
                board, gnd, [pcbnew.SHAPE_SEGMENT(e, f, mm(LINK)) for e, f in zip(w, w[1:])],
                [pcbnew.B_Cu])), None)
            if way:
                via = pcbnew.PCB_VIA(board)
                via.SetPosition(v)
                via.SetWidth(pcbnew.F_Cu, mm(LINK_VIA[0]))
                via.SetDrill(mm(LINK_VIA[1]))
                via.SetNet(gnd)
                via.SetLocked(True)
                board.Add(via)
                for e, f in zip(way, way[1:]):
                    track(board, gnd, pcbnew.B_Cu, e, f, LINK)
                vias.append(v)
                break
        else:
            print(f'{cap.GetReference()}: no room for its ground via')


# Ground pins with a via of their own, close by, laid before routing: to the
# router ground is one net, and it joined the FT2232H's analog ground (10, its
# PLL's) to a digital one (11) by a millimetre of track to one via, so that
# the digital pin's current pulses moved the PLL's ground, and took U10's, the
# way out for a static spike, 4.8 mm through a capacitor's pad.  The most
# wanted first: each takes its room from the next.  Pin 13 is TEST, tied low.
PIN_VIAS = [('U10', '2'), ('U11', '2'), ('U7', '2')]
# A pin on a capacitor's ground via: the PLL's ground and its capacitor's.
PIN_JOINS = []
PIN_REACH = 2.5    # mm from the pin's centre to its via, at most


def pin_vias(board, placed, vias):
    gnd = board.FindNet(GND)
    smd = [q for q in board.GetPads() if q.GetAttribute() == pcbnew.PAD_ATTRIB_SMD]
    tops = [q for q in smd if q.IsOnLayer(pcbnew.F_Cu) and min(q.GetSize().x, q.GetSize().y) < mm(2)]
    backs = [q for q in smd if q.IsOnLayer(pcbnew.B_Cu)]

    def ways(a, b):
        corners = [pcbnew.VECTOR2I(b.x, a.y), pcbnew.VECTOR2I(a.x, b.y)]
        return [[a, b]] + [[a, c, b] for c in corners if c != a and c != b]

    def way(pad, v):
        """The shortest track from pad to v that keeps clear, of the other
        ground pads too; its corners, or None."""
        p = pad.GetPosition()
        for w in ways(p, v):
            segs = [pcbnew.SHAPE_SEGMENT(e, f, mm(STUB)) for e, f in zip(w, w[1:])]
            if any(q.GetEffectiveShape(pcbnew.F_Cu).Collide(x, mm(0.1)) for q in tops
                   if q.GetNetCode() == gnd.GetNetCode() and q.GetPosition() != p for x in segs):
                continue
            if clear(board, gnd, segs, [pcbnew.F_Cu]):
                return w
        return None

    def lay(w):
        for e, f in zip(w, w[1:]):
            track(board, gnd, pcbnew.F_Cu, e, f, STUB)

    for ref, num, cap in PIN_JOINS:
        pad = placed[ref].FindPadByNumber(num)
        q = [x for x in placed[cap].Pads() if x.GetNetname() == GND][0].GetPosition()
        v = min((t.GetPosition() for t in board.GetTracks() if t.Type() == pcbnew.PCB_VIA_T
                 and t.GetNetname() == GND), key=lambda g: (g - q).EuclideanNorm())
        w = way(pad, v)
        if w:
            lay(w)
        else:
            print(f'{ref}.{num} left to the router: no clear track to the via of {cap}')
    n = round(PIN_REACH / 0.1)
    grid = sorted(((mm(0.1 * i), mm(0.1 * j)) for i in range(-n, n + 1) for j in range(-n, n + 1)
                   if i * i + j * j <= n * n), key=lambda e: e[0] ** 2 + e[1] ** 2)
    for ref, num in PIN_VIAS:
        pad = placed[ref].FindPadByNumber(num)
        p = pad.GetPosition()
        holes = [t.GetPosition() for t in board.GetTracks() if t.Type() == pcbnew.PCB_VIA_T]
        for dx, dy in grid:
            v = pcbnew.VECTOR2I(p.x + dx, p.y + dy)
            if any((v - h).EuclideanNorm() < mm(0.6) for h in holes):
                continue
            ring = pcbnew.SHAPE_CIRCLE(v, mm(LINK_VIA[0] / 2))
            if (any(q.GetEffectiveShape(pcbnew.F_Cu).Collide(ring, mm(MASK_GAP)) for q in tops)
                    or any(q.GetEffectiveShape(pcbnew.B_Cu).Collide(ring, mm(MASK_GAP)) for q in backs)
                    or not clear(board, gnd, [ring], [pcbnew.F_Cu, pcbnew.In1_Cu, pcbnew.In2_Cu, pcbnew.B_Cu])):
                continue
            w = way(pad, v)
            if not w:
                continue
            lay(w)
            via = pcbnew.PCB_VIA(board)
            via.SetPosition(v)
            via.SetWidth(pcbnew.F_Cu, mm(LINK_VIA[0]))
            via.SetDrill(mm(LINK_VIA[1]))
            via.SetNet(gnd)
            via.SetLocked(True)
            board.Add(via)
            vias.append(v)
            break
        else:
            print(f'{ref}.{num}: no room for its ground via')


def vias_under(board, chip, n, pitch):
    c = chip.GetPosition()
    for i in range(n):
        for j in range(n):
            v = pcbnew.PCB_VIA(board)
            v.SetPosition(pcbnew.VECTOR2I(c.x + mm((i - (n - 1) / 2) * pitch),
                                          c.y + mm((j - (n - 1) / 2) * pitch)))
            v.SetWidth(pcbnew.F_Cu, mm(THERMAL_VIA[0]))
            v.SetDrill(mm(THERMAL_VIA[1]))
            v.SetNet(board.FindNet(GND))
            board.Add(v)

# Protection at the connector it protects: ESD parts and TVS diodes, placed
# first of all, at the nearest free place to the connector's pins on their
# nets.  USB-C's, U9, is fixed beside its socket.
PROTECT = {'U10': 'J2', 'U11': 'J2'}


def fanout_bands(fp, m):
    """Two boxes, board coordinates: the pin rows' bands m beyond the pads."""
    pads = [p.GetBoundingBox() for p in fp.Pads()]
    x0 = min(pcbnew.ToMM(p.GetLeft()) for p in pads) - ORIGIN[0]
    y0 = min(pcbnew.ToMM(p.GetTop()) for p in pads) - ORIGIN[1]
    x1 = max(pcbnew.ToMM(p.GetRight()) for p in pads) - ORIGIN[0]
    y1 = max(pcbnew.ToMM(p.GetBottom()) for p in pads) - ORIGIN[1]
    return [(x0, y0 - m, x1, y1 + m), (x0 - m, y0, x1 + m, y1)]


def minus(b, hole):
    """Box b with hole taken out, as up to four boxes."""
    if not overlaps(b, hole):
        return [b]
    x0, y0, x1, y1 = b
    hx0, hy0, hx1, hy1 = max(hole[0], x0), max(hole[1], y0), min(hole[2], x1), min(hole[3], y1)
    out = [(x0, y0, x1, hy0), (x0, hy1, x1, y1), (x0, hy0, hx0, hy1), (hx1, hy0, x1, hy1)]
    return [o for o in out if o[2] - o[0] > 0.01 and o[3] - o[1] > 0.01]


def slot(fp, pad, m):
    """The band's box in front of fp's pad: m deep beyond the pad, SLOT
    either side of it."""
    c = fp.GetPosition()
    p = pad.GetPosition()
    pb = pad.GetBoundingBox()
    px, py = pcbnew.ToMM(p.x) - ORIGIN[0], pcbnew.ToMM(p.y) - ORIGIN[1]
    l, t = pcbnew.ToMM(pb.GetLeft()) - ORIGIN[0], pcbnew.ToMM(pb.GetTop()) - ORIGIN[1]
    r, b = pcbnew.ToMM(pb.GetRight()) - ORIGIN[0], pcbnew.ToMM(pb.GetBottom()) - ORIGIN[1]
    dx, dy = p.x - c.x, p.y - c.y
    if abs(dx) > abs(dy):  # a pin on the left or right side
        return (r, py - SLOT, r + m, py + SLOT) if dx > 0 else (l - m, py - SLOT, l, py + SLOT)
    return (px - SLOT, b, px + SLOT, b + m) if dy > 0 else (px - SLOT, t - m, px + SLOT, t)


def box(fp):
    """The courtyard, board coordinates: (x0, y0, x1, y1)."""
    fp.BuildCourtyardCaches()
    c = fp.GetCourtyard(pcbnew.F_CrtYd)
    b = c.BBox() if not c.IsEmpty() else fp.GetBoundingBox(False)
    return (pcbnew.ToMM(b.GetLeft()) - ORIGIN[0], pcbnew.ToMM(b.GetTop()) - ORIGIN[1],
            pcbnew.ToMM(b.GetRight()) - ORIGIN[0], pcbnew.ToMM(b.GetBottom()) - ORIGIN[1])


TOUCH = 0.0001  # mm: courtyards may touch, to rounding, but not overlap


def overlaps(a, b):
    return a[0] < b[2] - TOUCH and b[0] < a[2] - TOUCH and a[1] < b[3] - TOUCH and b[1] < a[3] - TOUCH


# Nets a part's pads need no track along the board for: ground, a via to the
# plane beside the pad.
UNROUTED = {'/GND'}
REACH = 6      # rings past the first free one that are tried too, 1.5 mm
PULL = 0.3     # mm of track worth one mm nearer the anchor


def pads_at(fp):
    """fp's routed pads as (net, x, y), board coordinates."""
    return [(p.GetNetname(), pcbnew.ToMM(p.GetPosition().x) - ORIGIN[0],
             pcbnew.ToMM(p.GetPosition().y) - ORIGIN[1])
            for p in fp.Pads() if p.GetNetname() and p.GetNetname() not in UNROUTED]


def settle(fp, anchor, taken, targets, step=0.25, accept=None):
    """Puts fp near anchor at the free place and rotation where its pads lie
    nearest the pads already placed on their nets: rings outwards from the
    anchor to the first free place, then REACH rings more, every place at
    each quarter turn.  targets maps net to placed pads' (x, y); fp's are added.
    accept(courtyard), with fp put there, may turn a place down.
    """
    cx, cy = anchor
    shapes = []  # per rotation: the courtyard's and the pads' offsets from the origin
    for rot in (0, 90, 180, 270):
        fp.SetOrientationDegrees(rot)
        fp.SetPosition(at(cx, cy))
        x0, y0, x1, y1 = box(fp)
        shapes.append((rot, (x0 - cx, y0 - cy, x1 - cx, y1 - cy),
                       [(n, x - cx, y - cy) for n, x, y in pads_at(fp)]))

    def track(pads, x, y):
        total = 0
        for n, px, py in pads:
            near = targets.get(n)
            if near:
                total += min(abs(x + px - tx) + abs(y + py - ty) for tx, ty in near)
        return total

    best, last = None, None
    for ring in range(0, 400):
        if last is not None and ring > last:
            break
        places = {(round(cx + i * step, 3), round(cy + j * step, 3))
                  for i in range(-ring, ring + 1) for j in (-ring, ring)} | \
                 {(round(cx + i * step, 3), round(cy + j * step, 3))
                  for i in (-ring, ring) for j in range(-ring, ring + 1)}
        for x, y in places:
            for rot, (dx0, dy0, dx1, dy1), pads in shapes:
                b = (x + dx0, y + dy0, x + dx1, y + dy1)
                if (b[0] < EDGE_MARGIN or b[1] < EDGE_MARGIN or b[2] > WIDTH - EDGE_MARGIN
                        or b[3] > DEPTH - EDGE_MARGIN):
                    continue
                if any(overlaps(b, t) for t in taken):
                    continue
                cost = track(pads, x, y) + PULL * ((x - cx) ** 2 + (y - cy) ** 2) ** 0.5
                if best is not None and cost >= best[0]:
                    continue
                if accept:
                    fp.SetOrientationDegrees(rot)
                    fp.SetPosition(at(x, y))
                    if not accept(b):
                        continue
                best = (cost, x, y, rot, b)
                if last is None:
                    last = ring + REACH
    if best is None:
        print(f'no room for {fp.GetReference()}')
        return
    _, x, y, rot, b = best
    fp.SetOrientationDegrees(rot)
    fp.SetPosition(at(x, y))
    taken.append(b)
    for n, px, py in pads_at(fp):
        targets.setdefault(n, []).append((px, py))


# Vias in a chip's exposed pad: its only ground, and the way its heat goes,
# down to the layer-2 plane.  Placed before routing, so the router keeps
# room for them and passes between them.  (ref, pad): grid side, pitch.
THERMAL_VIAS = {('U1', '49'): (3, 1.6)}
THERMAL_VIA = (0.6, 0.3)  # diameter, drill


def thermal_vias(board, placed):
    for (ref, num), (n, pitch) in THERMAL_VIAS.items():
        pad = placed[ref].FindPadByNumber(num)
        c = pad.GetPosition()
        for i in range(n):
            for j in range(n):
                v = pcbnew.PCB_VIA(board)
                v.SetPosition(pcbnew.VECTOR2I(c.x + mm((i - (n - 1) / 2) * pitch),
                                              c.y + mm((j - (n - 1) / 2) * pitch)))
                v.SetWidth(pcbnew.F_Cu, mm(THERMAL_VIA[0]))  # all layers: a plain padstack
                v.SetDrill(mm(THERMAL_VIA[1]))
                v.SetNet(pad.GetNet())
                board.Add(v)


# The HDMI lanes' series resistors as one row between the socket and the
# FPGA, in the order of the socket's pins (which tools/fpga-hdmi.pcf follows
# round the package), each its HDMI pad towards the socket: then the lanes'
# traces reach both ends without crossing, all on the top layer.
ROW = ('J6', 'U1')


def series_row(placed, taken, keep_out):
    """Places the row; the courtyards go into taken.  keep_out: taken's
    boxes the row may lie in (the FPGA's fan-out band, the TMDS corridor)."""
    sock, chip = placed[ROW[0]], placed[ROW[1]]
    pins = sorted((p for p in sock.Pads() if p.GetNetname() in HDMI),
                  key=lambda p: (p.GetPosition().x, p.GetPosition().y))
    res = {}
    for fp in placed.values():
        if re.fullmatch(r'R\d+', fp.GetReference()):
            for q in fp.Pads():
                res[q.GetNetname()] = fp
    row = [res[p.GetNetname()] for p in pins]
    sy = pcbnew.ToMM(pins[0].GetPosition().y) - ORIGIN[1]
    d = 1 if chip.GetPosition().y > pins[0].GetPosition().y else -1
    ends = [pcbnew.ToMM(p.GetPosition().x) - ORIGIN[0] for p in pins]
    ends += [pcbnew.ToMM(q.GetPosition().x) - ORIGIN[0] for q in chip.Pads() if q.GetNetname() in HDMI]
    cx = sum(ends) / len(ends)
    for fp in row:  # its axis across the row, the HDMI pad towards the socket
        for rot in (0, 90, 180, 270):
            fp.SetOrientationDegrees(rot)
            fp.SetPosition(at(cx, sy))
            h = [q for q in fp.Pads() if q.GetNetname() in HDMI and q.GetNetname().startswith('/HDMI')][0]
            o = [q for q in fp.Pads() if q is not h][0]
            if abs(h.GetPosition().x - o.GetPosition().x) < 10 and (o.GetPosition().y - h.GetPosition().y) * d > 0:
                break
    b = box(row[0])
    w, half = b[2] - b[0], (b[3] - b[1]) / 2
    rest = [t for t in taken if t not in keep_out]
    for k in range(80):
        y = sy + d * (ROW_GAP + half + k * 0.25)
        boxes = []
        for i, fp in enumerate(row):
            fp.SetPosition(at(cx + (i - (len(row) - 1) / 2) * w, y))
            boxes.append(box(fp))
        if not any(overlaps(a, t) for a in boxes for t in rest):
            taken += boxes
            return [fp.GetReference() for fp in row]
    print('no room for the HDMI resistors\' row')
    return []


def partner_net(n):
    """A differential pair's other net (_P for _N), or None."""
    m = re.fullmatch(r'(.*)_([PN])', n)
    return m and f'{m.group(1)}_{"N" if m.group(2) == "P" else "P"}'


# Resistor pairs standing in for one odd value (gen-schematic.py's dac()):
# in series, through a middle net named *_M, or in parallel, on the same two
# nets.  The second of a pair goes next to the first, as one part would sit:
# end to end along its axis, the middle pads facing, or side by side.  And
# a differential pair's series resistors (the TMDS lanes'), one in each wire:
# side by side the same way round, so the pair's two wires leave and reach
# them together, as a lane's pins on the FPGA and the socket lie.
def pairs(nets):
    pads = {}
    for (ref, pin), n in nets.items():
        if re.fullmatch(r'R\d+', ref):
            pads.setdefault(ref, {})[pin] = n
    out = {}
    for a, pa in pads.items():
        for b, pb in pads.items():
            if a >= b or len(pa) != 2 or len(pb) != 2:
                continue
            shared = set(pa.values()) & set(pb.values())
            if set(pa.values()) == set(pb.values()):
                out[a], out[b] = (b, 'parallel', None), (a, 'parallel', None)
            elif {partner_net(n) for n in pa.values()} == set(pb.values()):
                out[a], out[b] = (b, 'parallel', None), (a, 'parallel', None)
            elif len(shared) == 1 and shared.pop().endswith('_M'):
                m = (set(pa.values()) & set(pb.values())).pop()
                out[a], out[b] = (b, 'series', m), (a, 'series', m)
    # test pads come in twos, a signal and the ground beside it for a probe's
    # short ground lead, numbered so (gen-schematic.py's probe pairs)
    tps = sorted({int(ref[2:]) for ref, _ in nets if re.fullmatch(r'TP\d+', ref)})
    for k in tps:
        if k % 2 and k + 1 in tps:
            out[f'TP{k}'], out[f'TP{k + 1}'] = (f'TP{k + 1}', 'parallel', None), (f'TP{k}', 'parallel', None)
    return out


def beside(first, fp, kind, mid, taken, commit=True, targets=None):
    """Places fp against first as the pair's kind has it; False if no room.
    Without commit, only says whether it would fit.  Of the places that fit,
    the one whose pads lie nearest targets (net: [(x, y)]) on their nets."""
    fb = box(first)
    rot = first.GetOrientationDegrees()
    fp.SetOrientationDegrees(rot)
    fp.SetPosition(first.GetPosition())
    ob = box(fp)
    horizontal = (fb[2] - fb[0]) >= (fb[3] - fb[1])
    w, h = ob[2] - ob[0], ob[3] - ob[1]
    if kind == 'parallel':  # alongside, the same way round, either side
        shifts = [(0, h), (0, -h)] if horizontal else [(w, 0), (-w, 0)]
        rots = [rot]
    else:  # end to end, on the side of first's middle pad
        mx = pcbnew.ToMM([p for p in first.Pads() if p.GetNetname() == mid][0].GetPosition().x)
        my = pcbnew.ToMM([p for p in first.Pads() if p.GetNetname() == mid][0].GetPosition().y)
        cx, cy = pcbnew.ToMM(first.GetPosition().x), pcbnew.ToMM(first.GetPosition().y)
        sign = (1 if mx > cx else -1) if horizontal else (1 if my > cy else -1)
        shifts = [(sign * (fb[2] - fb[0] + w) / 2, 0)] if horizontal else [(0, sign * (fb[3] - fb[1] + h) / 2)]
        rots = [rot, rot + 180]
    best = None
    for r in rots:
        for dx, dy in shifts:
            fp.SetOrientationDegrees(r)
            fp.SetPosition(first.GetPosition() + pcbnew.VECTOR2I(mm(dx), mm(dy)))
            b = box(fp)
            if (b[0] < EDGE_MARGIN or b[1] < EDGE_MARGIN or b[2] > WIDTH - EDGE_MARGIN
                    or b[3] > DEPTH - EDGE_MARGIN or any(overlaps(b, t) for t in taken)):
                continue
            gap = 0
            for n, px, py in pads_at(fp) if targets else []:
                gap += min((abs(px - tx) + abs(py - ty) for tx, ty in targets.get(n, [])), default=0)
            if mid:  # the middle pads as near as they go
                p = [q for q in fp.Pads() if q.GetNetname() == mid][0].GetPosition()
                gap = abs(pcbnew.ToMM(p.x) - mx) + abs(pcbnew.ToMM(p.y) - my)
            if best is None or gap < best[0]:
                best = (gap, r, fp.GetPosition(), b)
    if best is None or not commit:
        return best is not None
    _, r, pos, b = best
    fp.SetOrientationDegrees(r)
    fp.SetPosition(pos)
    taken.append(b)
    return True


# --- rules and planes --------------------------------------------------------------
# JLC's standard 4-layer process allows less; these leave margin.  0.15 mm
# tracks and gaps pass between the 0.5 mm-pitch pins of the FPGA, the
# FT2232H and the HDMI socket.
POWER_5V = ['/VBUS_IN', '/+5V', '/5V_A', '/USB1_VBUS', '/USB2_VBUS']  # up to 1.1 A
POWER = ['/+3V3', '/+1V2', '/3V3_REG', '/1V2_REG', '/A3V3', '/VCCPLL', '/VCORE', '/VPHY', '/VPLL', '/VPP',
         '/AMP_VDD', '/HDMI_5V', '/AMP_OUTP', '/AMP_OUTN', '/SPK_P', '/SPK_N']
# Layer 2 is all ground, a plane the router reaches with vias and does not
# route on: the return path under every signal.  Layer 3 carries signals as
# well, the third layer the router needs round the 0.5 mm-pitch chips, and
# +3V3 fills the rest of it.  The router doesn't see that fill (route-pcb.py
# takes it out for the export), so it routes +3V3 as a net like any other;
# the fill, poured round the tracks afterwards, joins up what it routed.
# The back is a ground fill the same way (ground_fill()), stitched to layer 2.
PLANES = {pcbnew.In1_Cu: '/GND'}
POURS = {pcbnew.In2_Cu: '/+3V3'}


RULES = {  # board setup, mm
    'min_clearance': 0.127, 'min_track_width': 0.127, 'min_via_diameter': 0.45,
    'min_through_hole_diameter': 0.2, 'min_hole_clearance': 0.25,
    'min_copper_edge_clearance': 0.3, 'min_hole_to_hole': 0.25,
    # One thermal spoke is enough: under the chips the router's tracks on the
    # back leave some capacitors' ground pads one way into the pour, and a
    # solid joint instead would heat the ground pad far more than the supply
    # pad at reflow.
    'min_resolved_spokes': 1,
}
# The HDMI lanes, FPGA to resistor to socket: Default's sizes, but a class
# of their own (route-pcb.py's LAYERS can keep it to the top layer).
HDMI = [f'/{side}_{lane}_{s}' for side in ('TMDS', 'HDMI') for lane in ('CLK', 'D0', 'D1', 'D2')
        for s in 'PN']
CLASSES = [  # name, track, clearance, via, via drill, nets
    ('Default', 0.15, 0.15, 0.45, 0.2, []),
    ('HDMI', 0.15, 0.15, 0.45, 0.2, HDMI),
    ('Power5V', 0.5, 0.15, 0.8, 0.4, POWER_5V),
    ('Power', 0.4, 0.15, 0.8, 0.4, POWER),
]


def rules(board):
    """The rules as the board holds them, for the router's export."""
    ds = board.GetDesignSettings()
    ds.m_TrackMinWidth = mm(RULES['min_track_width'])
    ds.m_MinClearance = mm(RULES['min_clearance'])
    ds.m_ViasMinSize = mm(RULES['min_via_diameter'])
    ds.m_MinThroughDrill = mm(RULES['min_through_hole_diameter'])
    ds.m_HoleClearance = mm(RULES['min_hole_clearance'])
    ds.m_CopperEdgeClearance = mm(RULES['min_copper_edge_clearance'])
    ns = ds.m_NetSettings
    for name, track, clear, via, drill, nets in CLASSES:
        nc = ns.GetDefaultNetclass() if name == 'Default' else pcbnew.NETCLASS(name)
        nc.SetTrackWidth(mm(track))
        nc.SetClearance(mm(clear))
        nc.SetViaDiameter(mm(via))
        nc.SetViaDrill(mm(drill))
        if name != 'Default':
            ns.SetNetclass(name, nc)
        for n in nets:
            ns.SetNetclassPatternAssignment(n, name)
    ns.RecomputeEffectiveNetclasses()
    for layer in PLANES:
        board.SetLayerType(layer, pcbnew.LT_POWER)


# Custom rules, which KiCad keeps beside the project in fructus-b.kicad_dru.
# The two wires of each HDMI pair within SKEW of each other's length, on
# each side of the series resistors.  At 640 x 480 (252 Mbit/s a lane) a
# source may skew a pair by 0.15 of a bit, about 90 mm of track: 10 mm is to
# catch a lopsided route, not a limit of the link.
SKEW = 10
PAIRS = [f'{side}_{lane}' for side in ('TMDS', 'HDMI') for lane in ('CLK', 'D0', 'D1', 'D2')]


def custom_rules():
    out = ['(version 1)', '']
    for name in PAIRS:
        out += [f'(rule "skew {name}"',
                f'  (condition "A.inDiffPair(\'/{name}\')")',
                f'  (constraint skew (max {SKEW}mm)))', '']
    with open(f'{HERE}/fructus-b.kicad_dru', 'w', encoding='utf-8') as f:
        f.write('\n'.join(out))


def project():
    """The same rules in the project file, which is where KiCad reads them."""
    path = f'{HERE}/fructus-b.kicad_pro'
    p = json.load(open(path, encoding='utf-8'))
    p['board']['design_settings']['rules'].update(RULES)
    template = p['net_settings']['classes'][0]
    classes, patterns = [], []
    for k, (name, track, clear, via, drill, nets) in enumerate(CLASSES):
        c = dict(template, name=name, track_width=track, clearance=clear,
                 via_diameter=via, via_drill=drill,
                 priority=2147483647 if name == 'Default' else k)
        classes.append(c)
        patterns += [{'netclass': name, 'pattern': n} for n in nets]
    p['net_settings']['classes'] = classes
    p['net_settings']['netclass_patterns'] = patterns
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(p, f, indent=2)
        f.write('\n')


def plane(board, layer, net):
    z = pcbnew.ZONE(board)
    z.SetLayer(layer)
    z.SetNet(board.FindNet(net))
    z.SetLocalClearance(mm(0.25))
    z.SetMinThickness(mm(0.2))
    z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
    outline = z.Outline()
    outline.NewOutline()
    for x, y in [(0, 0), (WIDTH, 0), (WIDTH, DEPTH), (0, DEPTH)]:
        outline.Append(at(x, y).x, at(x, y).y)
    board.Add(z)


def clip_note(board, placed):
    """CLIP_NOTE's text, 1 mm beyond the chip's courtyard's top, centred 1 mm
    right of it: clear of the electrolytic's + on the left."""
    ref, text, h = CLIP_NOTE
    x0, y0, x1, _ = box(placed[ref])
    t = pcbnew.PCB_TEXT(board)
    t.SetText(text)
    t.SetLayer(pcbnew.F_SilkS)
    t.SetPosition(at((x0 + x1) / 2 + 1.0, y0 - 1.0))
    t.SetTextSize(pcbnew.VECTOR2I(mm(h), mm(h)))
    t.SetTextThickness(mm(0.15))
    return t


def label(board):
    text, x, y, rot, h = LABEL
    t = pcbnew.PCB_TEXT(board)
    t.SetText(text)
    t.SetLayer(pcbnew.F_SilkS)
    t.SetPosition(at(x, y))
    t.SetTextAngleDegrees(rot)
    t.SetTextSize(pcbnew.VECTOR2I(mm(h), mm(h)))
    t.SetTextThickness(mm(0.15))
    return t


# --- build ------------------------------------------------------------------------
def main():
    """gen-pcb.py [out.kicad_pcb [U1=3.5,U2=3 ...]]: a variant elsewhere, with
    other fan-out bands; its project file is copied next to it.
    gen-pcb.py hold: writes held.json from the board."""
    if sys.argv[1:] == ['hold']:
        hold()
        return
    lanes = use_held()
    out = sys.argv[1] if len(sys.argv) > 1 else f'{HERE}/fructus-b.kicad_pcb'
    if len(sys.argv) > 2:
        FANOUT.update({r: float(m) for r, m in (kv.split('=') for kv in sys.argv[2].split(','))})
    comps, nets = netlist()
    unhold_clip(comps)
    board = pcbnew.CreateEmptyBoard()
    board.SetCopperLayerCount(4)

    outline = pcbnew.PCB_SHAPE(board)
    outline.SetShape(pcbnew.SHAPE_T_RECT)
    outline.SetStart(at(0, 0))
    outline.SetEnd(at(WIDTH, DEPTH))
    outline.SetLayer(pcbnew.Edge_Cuts)
    outline.SetWidth(mm(0.1))
    board.Add(outline)
    board.Add(label(board))

    netinfo = {}
    for name in sorted(set(nets.values())):
        netinfo[name] = pcbnew.NETINFO_ITEM(board, name)
        board.Add(netinfo[name])

    groups, placed = {}, {}
    for ref, c in comps.items():
        if not c['footprint']:
            continue
        fp = load(c['footprint'])
        fp.SetReference(ref)
        fp.SetValue(c['value'])
        fp.SetPath(pcbnew.KIID_PATH('/' + c['uuid']))
        if c['dnp']:  # not fitted: no paste, and left out of JLC's files
            fp.SetDNP(True)
            fp.SetExcludedFromPosFiles(True)
        for pad in fp.Pads():
            name = nets.get((ref, pad.GetNumber()))
            if name:
                pad.SetNet(netinfo[name])
        board.Add(fp)
        placed[ref] = fp
        if ref in AT_EDGE:
            place_at_edge(fp, *AT_EDGE[ref])
        elif ref in FIXED:
            x, y, r = FIXED[ref]
            fp.SetOrientationDegrees(r)
            fp.SetPosition(at(x, y))
        elif ref in NEAR:
            pass  # settled below, once the fixed parts are down
        else:
            groups.setdefault(c['group'], []).append(fp)

    def key(fp):
        m = re.match(r'([A-Z]+)(\d+)', fp.GetReference())
        return m.group(1), int(m.group(2))

    holes = []
    for k, (x, y) in enumerate([(HOLE_INSET, HOLE_INSET), (WIDTH - HOLE_INSET, HOLE_INSET),
                                (HOLE_INSET, DEPTH - HOLE_INSET), (WIDTH - HOLE_INSET, DEPTH - HOLE_INSET)]):
        h = load('MountingHole:MountingHole_2.7mm_M2.5')
        h.SetReference(f'H{k + 1}')
        h.Reference().SetVisible(False)  # a hole needs no label
        h.SetPosition(at(x, y))
        h.SetBoardOnly(True)
        board.Add(h)
        holes.append(h)

    taken = [box(fp) for fp in list(placed.values()) + holes if fp.GetReference() in AT_EDGE
             or fp.GetReference() in FIXED or fp in holes]
    bands = {ref: fanout_bands(placed[ref], m) for ref, m in FANOUT.items()}
    for b in bands.values():
        taken += b
    taken += CORRIDORS
    taken += [clip_box(placed[ref]) for ref in CLIP]
    usb = usb_plan(placed)
    if usb:
        taken += usb_corridors(usb)
    else:
        print('USB pair left to the router: the parts are not where usb_plan() expects')
    # the bigger parts first, while there is room near the anchors
    order = sorted(((g, fp) for g, fps in groups.items() for fp in fps),
                   key=lambda e: (-(lambda b: (b[2] - b[0]) * (b[3] - b[1]))(box(e[1])), key(e[1])))
    targets = {}
    for fp in placed.values():
        if fp.GetReference() in AT_EDGE or fp.GetReference() in FIXED:
            for n, x, y in pads_at(fp):
                targets.setdefault(n, []).append((x, y))
    # a pair with one of its parts held is two parts
    partner = {r: e for r, e in pairs(nets).items() if r not in FIXED and e[0] not in FIXED}
    done = set()
    for ref in series_row(placed, taken, [b for bs in bands.values() for b in bs] + CORRIDORS):
        for n, x, y in pads_at(placed[ref]):
            targets.setdefault(n, []).append((x, y))
        done.add(ref)
    for ref, conn in PROTECT.items():
        fp = placed[ref]
        mine = {n for n, _, _ in pads_at(fp)}
        pins = [(n, x, y) for n, x, y in pads_at(placed[conn]) if n in mine]
        near = {}
        for n, x, y in pins:
            near.setdefault(n, []).append((x, y))
        settle(fp, (sum(x for _, x, _ in pins) / len(pins), sum(y for _, _, y in pins) / len(pins)),
               taken, near)
        for n, x, y in pads_at(fp):
            targets.setdefault(n, []).append((x, y))
        done.add(ref)
    for ref, point in NEAR.items():
        view = taken + ([art_box()] if holed(placed[ref]) else [])
        n = len(view)
        settle(placed[ref], point, view, targets)
        taken += view[n:]
        for n, x, y in pads_at(placed[ref]):
            targets.setdefault(n, []).append((x, y))
        done.add(ref)
    back, links = [], []  # the back's courtyards; the supply links to lay
    for ref, (ic, num) in DECOUPLE.items():
        fp, pad = placed[ref], placed[ic].FindPadByNumber(num)
        if ic in BACK:
            if under(fp, placed[ic], pad, BACK[ic][0], back) == 0:
                links.append((placed[ic], pad, fp))
            for n_, px, py in pads_at(fp):
                targets.setdefault(n_, []).append((px, py))
            done.add(ref)
            continue
        x = pcbnew.ToMM(pad.GetPosition().x) - ORIGIN[0]
        y = pcbnew.ToMM(pad.GetPosition().y) - ORIGIN[1]
        view = list(taken)
        if ic in bands:  # the band, with the slot in front of this pin
            hole = slot(placed[ic], pad, FANOUT[ic])
            view = [t for t in taken if t not in bands[ic]]
            view += [piece for b in bands[ic] for piece in minus(b, hole)]
        n = len(view)
        settle(fp, (x, y), view, {pad.GetNetname(): [(x, y)]})
        if len(view) > n:
            taken.append(view[-1])
        for n_, px, py in pads_at(fp):
            targets.setdefault(n_, []).append((px, py))
        done.add(ref)
    for g, fp in order:
        ref = fp.GetReference()
        if ref in done:
            continue
        if g not in ANCHORS:
            print(f'no anchor for group {g!r}: {ref}')
            continue
        accept = None
        # a part with a hole (a test pad) stays out of the artwork: the hole
        # would go through it.  extra: what such a part, or pair, also avoids
        both = [fp] + ([placed[partner[ref][0]]] if ref in partner else [])
        extra = [art_box()] if any(holed(f) for f in both) else []
        if ref in partner:  # only where the pair's second fits beside it
            other, kind, mid = partner[ref]
            accept = lambda b, s=placed[other], k=kind, m=mid: beside(fp, s, k, m, taken + extra + [b], False)
        view = taken + extra
        n = len(view)
        settle(fp, ANCHORS[g], view, targets, accept=accept)
        taken += view[n:]
        done.add(ref)
        if ref in partner:
            second = placed[other]
            view = taken + extra
            n = len(view)
            if not beside(fp, second, kind, mid, view, targets=targets):
                print(f'{other} not beside {ref}: placed apart')
                settle(second, ANCHORS[g], view, targets)
            else:
                for n_, x, y in pads_at(second):
                    targets.setdefault(n_, []).append((x, y))
            taken += view[n:]
            done.add(other)

    thermal_vias(board, placed)
    ground_fill(board)
    for ref, (r, vias) in BACK.items():
        if vias:
            vias_under(board, placed[ref], *vias)
    laid = []
    ground_vias(board, placed, [(placed[ref], placed[ic]) for ref, (ic, _) in DECOUPLE.items()
                                if ic in BACK], laid)
    escapes(board, placed, laid)
    if usb:
        why = usb_pair(board, usb, laid)
        if why:
            print('USB pair left to the router:', why)
    vbus_link(board, placed, laid)
    lay_lanes(board, lanes)
    for chip, pad, cap in links:
        if not link(board, chip, pad, cap, laid):
            print(f'{cap.GetReference()} left to the router: no clear link')
    pin_vias(board, placed, laid)
    rules(board)
    for layer, net in {**PLANES, **POURS}.items():
        plane(board, layer, net)
    # planes are filled later, on the saved board: filling this one crashes
    check(board)
    art(board)
    board.Add(clip_note(board, placed))
    sent = labels(board)
    if sent:
        print(f'{len(sent)} labels on the fab layer, no room on the silkscreen:', ' '.join(sent))
    pcbnew.SaveBoard(out, board)
    project()
    custom_rules()
    if os.path.abspath(out) != f'{HERE}/fructus-b.kicad_pcb':
        for ext in ('.kicad_pro', '.kicad_dru'):
            shutil.copy(f'{HERE}/fructus-b{ext}', out[:-len('.kicad_pcb')] + ext)


# --- the parts' labels -------------------------------------------------------------
# Each reference on its side's silkscreen, at the first place clear of pads,
# holes, silkscreen lines, the other labels and the outline: inside the
# outline of a part big enough, else beside it, each side's middle first;
# off other parts' outlines where it can be (a label on a part is hidden
# once the part is on), then on them.  1 mm text, else 0.8.  With no such
# place the reference goes to the fab layer: in the assembly drawing, not on
# the board.
LABEL_SIZES = (1.0, 0.8)
LABEL_GAP = 0.15   # mm from what it must clear (JLC: 0.15 silk to pad)
LABEL_EDGE = 0.3   # mm inside the outline
CELL = 2.0         # mm, the obstacle grid's


# Artwork on the back's silkscreen: art/opcode-artwork.png, a stylised opcode
# map, 8 columns by 32 rows.  Its white is silkscreen; black and transparent
# are bare solder mask.  A pixel is 0.2 mm, JLC's least for a gap in
# silkscreen (its single-pixel holes); its top left corner, as seen from the
# back, is ART_AT from the board's corner that is then top left.  There it
# covers no back part, pad or hole: art() stops the build if a change of
# layout ever puts one under it.
ART = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'art', 'opcode-artwork.png')
ART_PIXEL = 0.2
ART_AT = (21.8, 15.8)
ART_CLEAR = 0.15   # mm from exposed copper and holes, as JLC trims it


def holed(fp):
    """Whether a part has a drilled pad, which would go through the art."""
    return any(p.GetDrillSizeX() for p in fp.Pads())


def art_box():
    """The artwork's rectangle, board coordinates: no part with a hole may
    be placed in it, for the hole would go through the art."""
    from PIL import Image
    w, h = Image.open(ART).size
    u0, v0 = ART_AT
    return (WIDTH - u0 - w * ART_PIXEL, v0, WIDTH - u0, v0 + h * ART_PIXEL)


def art(board):
    from PIL import Image
    im = Image.open(ART)
    w, h = im.size
    px = im.load()
    white = 2 if im.mode == 'P' else 255   # the palette's white, or a greyscale's
    u0, v0 = ART_AT
    p = ART_PIXEL
    shape = pcbnew.SHAPE_POLY_SET()
    for y in range(h):       # each row's runs of white, one rectangle each
        x = 0
        while x < w:
            if px[x, y] != white:
                x += 1
                continue
            x1 = x
            while x < w and px[x, y] == white:
                x += 1
            # seen from the back, so mirrored on the board: u from the right
            c = pcbnew.SHAPE_LINE_CHAIN()
            for bx, by in ((WIDTH - (u0 + x * p), v0 + y * p), (WIDTH - (u0 + x1 * p), v0 + y * p),
                           (WIDTH - (u0 + x1 * p), v0 + (y + 1) * p), (WIDTH - (u0 + x * p), v0 + (y + 1) * p)):
                c.Append(at(bx, by))
            c.SetClosed(True)
            shape.AddOutline(c)
    shape.Simplify()
    cut, under = pcbnew.SHAPE_POLY_SET(), []
    for fp in board.GetFootprints():
        mine = pcbnew.SHAPE_POLY_SET()
        if fp.GetLayer() == pcbnew.B_Cu:
            fp.BuildCourtyardCaches()
            mine.Append(fp.GetCourtyard(pcbnew.B_CrtYd))
        for pad in fp.Pads():
            if pad.IsOnLayer(pcbnew.B_Cu) or pad.GetDrillSizeX():
                pad.TransformShapeToPolygon(mine, pcbnew.B_Cu, 0, mm(0.01), pcbnew.ERROR_INSIDE)
                pad.TransformShapeToPolygon(cut, pcbnew.B_Cu, mm(ART_CLEAR), mm(0.01),
                                            pcbnew.ERROR_OUTSIDE)
        mine.Simplify()
        mine.BooleanIntersection(shape)
        if mine.Area() > 0:
            under.append(fp.GetReference())
    if under:
        sys.exit(f'the artwork covers {" ".join(sorted(under))} on the back: move ART_AT, '
                 f'or them')
    cut.Simplify()
    shape.BooleanSubtract(cut)
    shape.Fracture()
    for k in range(shape.OutlineCount()):
        s = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_POLY)
        s.SetLayer(pcbnew.B_SilkS)
        s.SetFilled(True)
        s.SetWidth(0)
        s.SetPolyShape(pcbnew.SHAPE_POLY_SET(shape.Outline(k)))
        board.Add(s)


def labels(board):
    """Places them; the references sent to the fab layer."""
    gap = mm(LABEL_GAP)
    edge = board.GetBoardEdgesBoundingBox()
    edge.Inflate(-mm(LABEL_EDGE))
    sides = {pcbnew.F_Cu: (pcbnew.F_SilkS, pcbnew.F_CrtYd, pcbnew.F_Fab),
             pcbnew.B_Cu: (pcbnew.B_SilkS, pcbnew.B_CrtYd, pcbnew.B_Fab)}

    def cells(b):
        c = mm(CELL)
        for i in range(b.GetLeft() // c, b.GetRight() // c + 1):
            for j in range(b.GetTop() // c, b.GetBottom() // c + 1):
                yield i, j

    hard = {s: {} for s in sides}   # side: cell: [(bbox, shape)]
    soft = {s: [] for s in sides}   # side: [(courtyard bbox, ref)]

    def add(side, b, shape):
        b = pcbnew.BOX2I(b.GetPosition(), b.GetSize())
        b.Inflate(gap)
        for k in cells(b):
            hard[side].setdefault(k, []).append((b, shape))

    for fp in board.GetFootprints():
        fp.BuildCourtyardCaches()
        for side, (silk, crt, _) in sides.items():
            for pad in fp.Pads():
                if pad.IsOnLayer(side):
                    add(side, pad.GetBoundingBox(), pad.GetEffectiveShape(side))
                elif pad.GetDrillSize().x:  # a hole, plated or not
                    add(side, pad.GetBoundingBox(), pad.GetEffectiveHoleShape())
            if fp.GetLayer() == side:
                c = fp.GetCourtyard(crt)
                if not c.IsEmpty():
                    soft[side].append((c.BBox(), fp.GetReference()))
        for g in fp.GraphicalItems():
            for side, (silk, _, _) in sides.items():
                if g.GetLayer() == silk and g.Type() == pcbnew.PCB_SHAPE_T:
                    add(side, g.GetBoundingBox(), g.GetEffectiveShape(silk))
    for d in board.GetDrawings():
        for side, (silk, _, _) in sides.items():
            if d.GetLayer() == silk:
                add(side, d.GetBoundingBox(), None)

    def clear(side, b):
        if not edge.Contains(b.GetOrigin()) or not edge.Contains(b.GetEnd()):
            return False
        rect = pcbnew.SHAPE_RECT(b)
        for k in cells(b):
            for ob, shape in hard[side].get(k, []):
                if ob.Intersects(b) and (shape is None or shape.Collide(rect, gap)):
                    return False
        return True

    def spots(cb):
        """(angle, centre or (side, along, out)) to try, in order."""
        mid = cb.GetCenter()
        yield 0, mid
        yield 90, mid
        for out in (0, 0.5, 1.0):  # beside the outline, then a little off it
            for k in range(0, 13):  # slid along the side, 0.25 mm steps, both ways
                for s in ((0, 1, -1) if k == 0 else (1, -1)):
                    d = mm(0.25 * k) * s
                    yield 0, ('below', mid.x + d, out)
                    yield 0, ('above', mid.x + d, out)
                    yield 90, ('right', mid.y + d, out)
                    yield 90, ('left', mid.y + d, out)

    def outline(fp):
        c = fp.GetCourtyard(sides[side_of(fp)][1])
        return c.BBox() if not c.IsEmpty() else fp.GetBoundingBox(False)

    def to_fab(fp):
        f = fp.Reference()
        f.SetLayer(sides[side_of(fp)][2])
        f.SetTextSize(pcbnew.VECTOR2I(mm(0.8), mm(0.8)))
        f.SetTextThickness(mm(0.12))
        f.SetTextAngleDegrees(0)
        f.SetPosition(outline(fp).GetCenter())

    # the labels to place: (text item, side, outline, the parts it names);
    # a row's parts' own references go to the fab layer
    items = []
    named = set()
    for side, members in rows(board):
        first, last = members[0].GetReference(), members[-1].GetReference()
        t = pcbnew.PCB_TEXT(board)
        t.SetText(f'{first}-{re.sub(r"[A-Z]+", "", last)}')
        t.SetLayer(sides[side][0])
        if side == pcbnew.B_Cu:
            t.SetMirrored(True)
        board.Add(t)
        cb = outline(members[0])
        for fp in members[1:]:
            cb.Merge(outline(fp))
        items.append((t, side, cb, members))
        for fp in members:
            to_fab(fp)
            named.add(fp.GetReference())
    for fp in board.GetFootprints():
        f = fp.Reference()
        if not f.IsVisible() or fp.GetReference().startswith('H') or fp.GetReference() in named:
            continue
        if fp.GetReference().startswith('TP'):
            # a test pad is labelled with what it carries, its value ("1V2",
            # "CLK"), and its reference goes to the assembly drawing
            to_fab(fp)
            f = fp.Value()
            f.SetLayer(sides[side_of(fp)][0])
            f.SetVisible(True)
        items.append((f, side_of(fp), outline(fp), [fp]))

    # every clear place of every label, then the labels with the fewest
    # places first, each at its best: a part boxed in gets the one place it
    # has before a neighbour with many takes it
    places = {}
    for k, (f, side, cb, members) in enumerate(items):
        own = {fp.GetReference() for fp in members}
        found = []
        for z, size in enumerate(LABEL_SIZES):
            f.SetTextSize(pcbnew.VECTOR2I(mm(size), mm(size)))
            f.SetTextThickness(mm(0.15 if size >= 1 else 0.12))
            for n, (angle, where) in enumerate(spots(cb)):
                f.SetTextAngleDegrees(angle)
                f.SetPosition(cb.GetCenter())
                tb = f.GetBoundingBox()
                w, h = tb.GetWidth(), tb.GetHeight()
                if isinstance(where, tuple):
                    kind, along, out = where
                    o = gap + mm(out)
                    pos = {'below': pcbnew.VECTOR2I(along, cb.GetBottom() + o + h // 2),
                           'above': pcbnew.VECTOR2I(along, cb.GetTop() - o - h // 2),
                           'right': pcbnew.VECTOR2I(cb.GetRight() + o + w // 2, along),
                           'left': pcbnew.VECTOR2I(cb.GetLeft() - o - w // 2, along)}[kind]
                else:
                    pos = where
                f.SetPosition(pos)
                tb = f.GetBoundingBox()
                if not clear(side, tb):
                    continue
                on = any(ob.Intersects(tb) for ob, ref in soft[side] if ref not in own)
                tb = pcbnew.BOX2I(tb.GetPosition(), tb.GetSize())
                tb.Inflate(gap // 2)
                found.append(((on, z, n), size, angle, pos, tb))
        places[k] = sorted(found, key=lambda e: e[0])
    sent = []
    while places:
        k = min(places, key=lambda r: (len(places[r]), r))
        found = places.pop(k)
        f, side, cb, members = items[k]
        if not found:
            if f.Type() == pcbnew.PCB_TEXT_T:  # a row's: its parts stay on the fab layer
                board.Delete(f)
            elif members[0].GetReference().startswith('TP'):  # its value
                f.SetLayer(sides[side][2])
            else:
                to_fab(members[0])
            sent += [fp.GetReference() for fp in members]
            continue
        _, size, angle, pos, tb = found[0]
        f.SetTextSize(pcbnew.VECTOR2I(mm(size), mm(size)))
        f.SetTextThickness(mm(0.15 if size >= 1 else 0.12))
        f.SetTextAngleDegrees(angle)
        f.SetPosition(pos)
        for r in places:
            if items[r][1] == side:
                places[r] = [e for e in places[r] if not e[4].Intersects(tb)]
    return sorted(sent)


def side_of(fp):
    return pcbnew.B_Cu if fp.GetLayer() == pcbnew.B_Cu else pcbnew.F_Cu


def rows(board):
    """Runs of three or more like parts side by side in a line, outlines
    touching, the same way round, their references consecutive along it:
    [(side, [footprint, ...] in order)], labelled as one ("R67-74")."""
    out = []
    groups = {}
    for fp in board.GetFootprints():
        m = re.fullmatch(r'([A-Z]+)(\d+)', fp.GetReference())
        if m and fp.Reference().IsVisible():
            key = (side_of(fp), m.group(1), str(fp.GetFPID().GetUniStringLibItemName()),
                   round(fp.GetOrientationDegrees()) % 180)
            groups.setdefault(key, []).append((int(m.group(2)), fp))
    for (side, _, _, _), parts in groups.items():
        for axis in (0, 1):  # along x, then along y
            lines = {}
            for n, fp in parts:
                p = fp.GetPosition()
                lines.setdefault((p.y, p.x)[axis], []).append(((p.x, p.y)[axis], n, fp))
            for line in lines.values():
                line.sort(key=lambda e: e[0])
                run = [line[0]]
                for e in line[1:] + [None]:
                    prev = run[-1]
                    if e is not None:
                        a, b = prev[2].GetBoundingBox(False), e[2].GetBoundingBox(False)
                        a.Inflate(mm(0.3))
                        step = e[1] - prev[1]
                        if a.Intersects(b) and abs(step) == 1 and (len(run) == 1 or step == run[1][1] - run[0][1]):
                            run.append(e)
                            continue
                    if len(run) >= 3:
                        out.append((side, [fp for _, _, fp in run]))
                    if e is not None:
                        run = [e]
    return out


def check(board):
    """Reports parts whose courtyards overlap, and parts off the board.  A
    connector's mouth may stand past its edge."""
    boxes = []
    for fp in board.GetFootprints():
        fp.BuildCourtyardCaches()
        side = pcbnew.B_CrtYd if fp.GetLayer() == pcbnew.B_Cu else pcbnew.F_CrtYd
        c = fp.GetCourtyard(side)
        b = c.BBox() if not c.IsEmpty() else fp.GetBoundingBox(False)
        x0, y0 = pcbnew.ToMM(b.GetLeft()) - ORIGIN[0], pcbnew.ToMM(b.GetTop()) - ORIGIN[1]
        x1, y1 = pcbnew.ToMM(b.GetRight()) - ORIGIN[0], pcbnew.ToMM(b.GetBottom()) - ORIGIN[1]
        boxes.append((fp.GetReference(), side, x0, y0, x1, y1))
        if fp.GetReference() not in AT_EDGE and (x0 < 0 or y0 < 0 or x1 > WIDTH or y1 > DEPTH):
            print(f'{fp.GetReference()} is off the board')
    for ref in CLIP:
        keep = clip_box(next(fp for fp in board.GetFootprints() if fp.GetReference() == ref))
        for b, bside, *bb in boxes:
            if b != ref and bside == pcbnew.F_CrtYd and overlaps(keep, bb):
                print(f'{b} is in the way of {ref}\'s clip')
    for i, (a, aside, ax0, ay0, ax1, ay1) in enumerate(boxes):
        for b, bside, bx0, by0, bx1, by1 in boxes[i + 1:]:
            if aside == bside and overlaps((ax0, ay0, ax1, ay1), (bx0, by0, bx1, by1)):
                print(f'overlap: {a} {b}')


if __name__ == '__main__':
    main()
