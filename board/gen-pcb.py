#!/usr/bin/env python3
"""Builds fructus.kicad_pcb from the schematic: outline, layers, parts placed.

For the placement stage: each run starts the board again from the schematic's
netlist, so it would throw away any routing.  Once routing starts, the board
file is edited in KiCad (or by the router) and this script is not run again.

The board: front edge (y = DEPTH) has the USB-A pair, the headphone jack, the
buttons and LEDs; the back (y = 0) USB-C, HDMI and VGA; the Pmod socket on the
right side with the power header beside it, the Qwiic socket on the left.
Parts on the top side only, for JLC's single-sided assembly.  Units mm; x right,
y towards the front.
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
WIDTH, DEPTH = 85, 56  # a Raspberry Pi 4's size
# Most positions were set for a 90 x 65 board and are scaled from it.  The
# placement is chaotic, each small part taking the first free place, so these
# stay exact: rounding them to 0.01 mm moves parts by up to 28 mm.
SX, SY = 85 / 90, 56 / 65


def S(x, y):
    return x * SX, y * SY
ORIGIN = (100, 100)  # where the board's corner sits on KiCad's page
HOLE_INSET = 3.5     # M3 mounting holes, from each corner
# The name on the silkscreen: (text, x, y of its centre, orientation, height),
# in the strip between the VGA socket's flange and the power header.
LABEL = ('Fructus Model A\nV0.1', 78.9, 12.3, 90, 0.8)

mm = pcbnew.FromMM


def at(x, y):
    return pcbnew.VECTOR2I(mm(ORIGIN[0] + x), mm(ORIGIN[1] + y))


# --- the netlist ------------------------------------------------------------------
def netlist():
    with tempfile.TemporaryDirectory() as d:
        out = f'{d}/n.net'
        subprocess.run(['kicad-cli', 'sch', 'export', 'netlist', '-o', out,
                        f'{HERE}/fructus.kicad_sch'], check=True, capture_output=True)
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
    'J1': ('back', 14 * SX, '+y', 4.2),     # USB-C: power and the FT2232H
    'J6': ('back', 33 * SX, '+y', 3.5),     # HDMI, next to the FPGA
    'J3': ('back', 57.6, '+y', 13.71),  # VGA
    'J2': ('front', 17 * SX, '-x', 13.01),  # USB-A pair
    'J4': ('front', 74 * SX, '+y', 3.5),    # headphones
    'J7': ('right', 33.1, '-x', 12.57),  # Pmod
    'J8': ('left', 52 * SY, '+y', 3.275),   # Qwiic: its tabs 0.5 inside the edge
}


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


# Single parts: (x, y, orientation).
FIXED = {
    'U1': (*S(33, 21), 0),    # FPGA, behind HDMI
    'U2': (*S(14, 25), 0),    # FT2232H, behind USB-C
    'U9': (13.2, 11.5, 0),    # USB-C ESD
    'U3': (25.2, 30.5, 0),    # flash
    'U4': (*S(40, 34), 0),    # 12 MHz
    'U5': (*S(4, 44), 0),     # FT2232H EEPROM, not fitted
    'U6': (44.4, 19, 0), 'U7': (44.4, 23, 0),  # 3.3 V and 1.2 V
    'U8': (*S(58, 40), 0),    # the audio rail's 3.3 V
    'U10': (*S(33, 48), 0), 'U11': (*S(33, 54), 0),  # USB-A ESD
    'U12': (*S(56, 50), 0), 'U13': (*S(62, 50), 0), 'U14': (69, 40, 0),  # audio
    'J5': (80.2, 39.9, 0),    # speaker
    'SW1': (*S(39, 61), 0), 'SW2': (*S(48, 61), 0),
    'D2': (*S(55, 62), 0), 'D3': (*S(59, 62), 0),
    'J9': (82.5, 9, 0),  # power for jumper wires, beside the Pmod socket; pins run frontwards
}

# Groups of small parts: each gathers round an anchor, every part at the
# nearest free place to it, so a chip's decoupling ends up round the chip.
ANCHORS = {
    'Power input': S(7, 12),
    'FT2232H supplies': S(14, 25),
    'Flash and FT2232H': S(21, 33),
    'Unfitted: EEPROM parts': S(4, 40),
    'Clock': S(40, 37),
    'HDMI': S(44, 9),  # beside the socket, off the TMDS pairs' way to the FPGA
    'FPGA supplies': S(33, 21),
    'Regulators': S(47, 24),
    'VGA': S(52, 21),
    'SPI header': S(72, 30),
    'USB-A ports': S(20, 42),
    'Audio: filter': S(52, 44),
    'Audio: output': S(66, 52),
    'Audio: amp': (67, 36),
    'Soft and hard boot, and the unused irq input': S(43, 55),
    'Status': S(56, 58),
}
EDGE_MARGIN = 0.5  # small parts keep this far inside the outline
# Fine-pitch chips: small parts keep this far beyond the pin tips, so every
# pin has room for its track and via out.  The corners, where there are no
# pins, are left open, and the nearest decoupling settles there.
FANOUT = {'U1': 3.5, 'U2': 3.0}  # of 2.5, 3.0 and 3.5 tried, 3.5 routed best
# Kept clear for tracks: (x0, y0, x1, y1).  The TMDS pairs' way from the
# FPGA to the HDMI socket behind it.
CORRIDORS = [(*S(27, 0), *S(39, 18))]


def fanout_bands(fp, m):
    """Two boxes, board coordinates: the pin rows' bands m beyond the pads."""
    pads = [p.GetBoundingBox() for p in fp.Pads()]
    x0 = min(pcbnew.ToMM(p.GetLeft()) for p in pads) - ORIGIN[0]
    y0 = min(pcbnew.ToMM(p.GetTop()) for p in pads) - ORIGIN[1]
    x1 = max(pcbnew.ToMM(p.GetRight()) for p in pads) - ORIGIN[0]
    y1 = max(pcbnew.ToMM(p.GetBottom()) for p in pads) - ORIGIN[1]
    return [(x0, y0 - m, x1, y1 + m), (x0 - m, y0, x1 + m, y1)]


def box(fp):
    """The courtyard, board coordinates: (x0, y0, x1, y1)."""
    fp.BuildCourtyardCaches()
    c = fp.GetCourtyard(pcbnew.F_CrtYd)
    b = c.BBox() if not c.IsEmpty() else fp.GetBoundingBox(False)
    return (pcbnew.ToMM(b.GetLeft()) - ORIGIN[0], pcbnew.ToMM(b.GetTop()) - ORIGIN[1],
            pcbnew.ToMM(b.GetRight()) - ORIGIN[0], pcbnew.ToMM(b.GetBottom()) - ORIGIN[1])


def overlaps(a, b):
    return a[0] < b[2] - 0.01 and b[0] < a[2] - 0.01 and a[1] < b[3] - 0.01 and b[1] < a[3] - 0.01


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


# Resistor pairs standing in for one odd value (gen-schematic.py's dac()):
# in series, through a middle net named *_M, or in parallel, on the same two
# nets.  The second of a pair goes next to the first, as one part would sit:
# end to end along its axis, the middle pads facing, or side by side.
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
            elif len(shared) == 1 and shared.pop().endswith('_M'):
                m = (set(pa.values()) & set(pb.values())).pop()
                out[a], out[b] = (b, 'series', m), (a, 'series', m)
    return out


def beside(first, fp, kind, mid, taken, commit=True):
    """Places fp against first as the pair's kind has it; False if no room.
    Without commit, only says whether it would fit."""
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
POWER = ['/+3V3', '/+1V2', '/A3V3', '/VCCPLL', '/VCORE', '/VPHY', '/VPLL', '/VPP',
         '/AMP_VDD', '/HDMI_5V', '/AMP_OUTP', '/AMP_OUTN', '/SPK_P', '/SPK_N']
# Layer 2 is all ground, a plane the router reaches with vias and does not
# route on: the return path under every signal.  Layer 3 carries signals as
# well, the third layer the router needs round the 0.5 mm-pitch chips, and
# +3V3 fills the rest of it.  The router doesn't see that fill (route-pcb.py
# takes it out for the export), so it routes +3V3 as a net like any other;
# the fill, poured round the tracks afterwards, joins up what it routed.
PLANES = {pcbnew.In1_Cu: '/GND'}
POURS = {pcbnew.In2_Cu: '/+3V3'}


RULES = {  # board setup, mm
    'min_clearance': 0.127, 'min_track_width': 0.127, 'min_via_diameter': 0.45,
    'min_through_hole_diameter': 0.2, 'min_hole_clearance': 0.25,
    'min_copper_edge_clearance': 0.3, 'min_hole_to_hole': 0.25,
}
CLASSES = [  # name, track, clearance, via, via drill, nets
    ('Default', 0.15, 0.15, 0.6, 0.3, []),
    ('Power5V', 0.8, 0.15, 0.8, 0.4, POWER_5V),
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


def project():
    """The same rules in the project file, which is where KiCad reads them."""
    path = f'{HERE}/fructus.kicad_pro'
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
    other fan-out bands; its project file is copied next to it."""
    out = sys.argv[1] if len(sys.argv) > 1 else f'{HERE}/fructus.kicad_pcb'
    if len(sys.argv) > 2:
        FANOUT.update({r: float(m) for r, m in (kv.split('=') for kv in sys.argv[2].split(','))})
    comps, nets = netlist()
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
        else:
            groups.setdefault(c['group'], []).append(fp)

    def key(fp):
        m = re.match(r'([A-Z]+)(\d+)', fp.GetReference())
        return m.group(1), int(m.group(2))

    holes = []
    for k, (x, y) in enumerate([(HOLE_INSET, HOLE_INSET), (WIDTH - HOLE_INSET, HOLE_INSET),
                                (HOLE_INSET, DEPTH - HOLE_INSET), (WIDTH - HOLE_INSET, DEPTH - HOLE_INSET)]):
        h = load('MountingHole:MountingHole_3.2mm_M3')
        h.SetReference(f'H{k + 1}')
        h.SetPosition(at(x, y))
        h.SetBoardOnly(True)
        board.Add(h)
        holes.append(h)

    taken = [box(fp) for fp in list(placed.values()) + holes if fp.GetReference() in AT_EDGE
             or fp.GetReference() in FIXED or fp in holes]
    for ref, m in FANOUT.items():
        taken += fanout_bands(placed[ref], m)
    taken += CORRIDORS
    # the bigger parts first, while there is room near the anchors
    order = sorted(((g, fp) for g, fps in groups.items() for fp in fps),
                   key=lambda e: (-(lambda b: (b[2] - b[0]) * (b[3] - b[1]))(box(e[1])), key(e[1])))
    targets = {}
    for fp in placed.values():
        if fp.GetReference() in AT_EDGE or fp.GetReference() in FIXED:
            for n, x, y in pads_at(fp):
                targets.setdefault(n, []).append((x, y))
    partner, done = pairs(nets), set()
    for g, fp in order:
        ref = fp.GetReference()
        if ref in done:
            continue
        if g not in ANCHORS:
            print(f'no anchor for group {g!r}: {ref}')
            continue
        accept = None
        if ref in partner:  # only where the pair's second fits beside it
            other, kind, mid = partner[ref]
            accept = lambda b, s=placed[other], k=kind, m=mid: beside(fp, s, k, m, taken + [b], False)
        settle(fp, ANCHORS[g], taken, targets, accept=accept)
        done.add(ref)
        if ref in partner:
            second = placed[other]
            if not beside(fp, second, kind, mid, taken):
                print(f'{other} not beside {ref}: placed apart')
                settle(second, ANCHORS[g], taken, targets)
            else:
                for n, x, y in pads_at(second):
                    targets.setdefault(n, []).append((x, y))
            done.add(other)

    thermal_vias(board, placed)
    rules(board)
    for layer, net in {**PLANES, **POURS}.items():
        plane(board, layer, net)
    # planes are filled later, on the saved board: filling this one crashes
    check(board)
    pcbnew.SaveBoard(out, board)
    project()
    if os.path.abspath(out) != f'{HERE}/fructus.kicad_pcb':
        shutil.copy(f'{HERE}/fructus.kicad_pro', out[:-len('.kicad_pcb')] + '.kicad_pro')


def check(board):
    """Reports parts whose courtyards overlap, and parts off the board.  A
    connector's mouth may stand past its edge."""
    boxes = []
    for fp in board.GetFootprints():
        fp.BuildCourtyardCaches()
        c = fp.GetCourtyard(pcbnew.F_CrtYd)
        b = c.BBox() if not c.IsEmpty() else fp.GetBoundingBox(False)
        x0, y0 = pcbnew.ToMM(b.GetLeft()) - ORIGIN[0], pcbnew.ToMM(b.GetTop()) - ORIGIN[1]
        x1, y1 = pcbnew.ToMM(b.GetRight()) - ORIGIN[0], pcbnew.ToMM(b.GetBottom()) - ORIGIN[1]
        boxes.append((fp.GetReference(), x0, y0, x1, y1))
        if fp.GetReference() not in AT_EDGE and (x0 < 0 or y0 < 0 or x1 > WIDTH or y1 > DEPTH):
            print(f'{fp.GetReference()} is off the board')
    for i, (a, ax0, ay0, ax1, ay1) in enumerate(boxes):
        for b, bx0, by0, bx1, by1 in boxes[i + 1:]:
            if ax0 < bx1 - 0.01 and bx0 < ax1 - 0.01 and ay0 < by1 - 0.01 and by0 < ay1 - 0.01:
                print(f'overlap: {a} {b}')


if __name__ == '__main__':
    main()
