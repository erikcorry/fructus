#!/usr/bin/env python3
"""Routes fructus-b.kicad_pcb with Freerouting, then fills the planes.

    route-pcb.py [passes|quick [board.kicad_pcb [java options]]]

Exports the board as Specctra DSN, runs Freerouting without its window,
reads the routes back (Specctra SES), pours the planes and saves the board.  Needs Java 25 and
Freerouting's jar; the paths below are where they are on Erik's machine.
The DSN and SES are kept in build/route/ for a look in Freerouting's window.
"""

import math
import os
import subprocess
import sys

import pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
JAVA = '/usr/lib/jvm/java-25-openjdk-amd64/bin/java'
FREEROUTING = os.path.expanduser('~/bin/freerouting-2.6.0.jar')
WORK = os.path.join(HERE, '..', 'build', 'route')  # a folder per board
MARGIN = 0.01  # mm added to every clearance for the router
# No vias in SMD pads: an open via there drains the solder from the joint at
# reflow.  Freerouting decides by the board's own vias, and the thermal vias in
# the FPGA's exposed pad make it allow them everywhere; these say no (the
# DSN's (control (via_at_smd off)) is overruled by that guess).
SETTINGS = ['--router.autorouter.via_in_pad=false', '--router.autorouter.via_touching_pad=false']
# route-pcb.py quick: the default strategy alone, no fallbacks after it
# stalls.  About 10 minutes where the whole run takes an hour; its unrouted
# count has tracked the whole run's (6 to 2, 6 to 2, 3 to 0), for comparing
# placements before routing the best of them in full.
QUICK = ['--router.autorouter.fallback_strategies=']
# Net classes kept to some layers (Specctra's use_layer, which KiCad's export
# leaves out).  The HDMI lanes on the top only: their pins, resistors and
# socket are all there, over layer 2's ground, so each pair's two wires get
# the same layer and no vias, and stay matched in length and in speed (an
# outer layer's and an inner one's differ, and the outer's with humidity).
LAYERS = {}  # was {'HDMI': ['F.Cu']}: see the note above


def restrict_layers(dsn):
    s = open(dsn, encoding='utf-8').read()
    for name, layers in LAYERS.items():
        i = s.index(f'(class {name} ')
        j = s.index('(circuit', i) + len('(circuit')
        s = s[:j] + ''.join(f'\n        (use_layer {l})' for l in layers) + s[j:]
    open(dsn, 'w', encoding='utf-8').write(s)


# Tombstoning: a small two-pad part whose pads take very unequal copper heats
# unevenly at reflow, and the first joint to melt can stand the part on end.
# pcb-maker's check: the widths of the tracks that end on one pad (in its
# rectangle) more than twice the other's.  (It also counts other nets' tracks
# under the pad on inner layers; these count the pad's own net on its layer.)
# A power track (0.4 or 0.8 mm) meets a 0.15 mm signal or a ground track to
# its via at nearly every capacitor and pull-up: the wide one gets a neck, NECK
# beyond the pad's edge, as narrow as the balance needs.  Where the router
# went through a pad, three or four thin tracks on one side against one, the
# lone track widens instead, where its clearance lets it.
SMALL = ('0402', '0603')
NECK = 0.3
CLEARANCE = 0.15


def on_rect(pad, track, p):
    """Point p of the track in the pad's rectangle, on the pad's layer."""
    c, s = pad.GetPosition(), pad.GetSize()
    a = math.radians(pad.GetOrientation().AsDegrees())
    hx = (abs(math.cos(a)) * s.x + abs(math.sin(a)) * s.y) / 2
    hy = (abs(math.sin(a)) * s.x + abs(math.cos(a)) * s.y) / 2
    return pad.IsOnLayer(track.GetLayer()) and abs(p.x - c.x) <= hx and abs(p.y - c.y) <= hy


def on_pad(pad, track, p):
    """Point p of the track on the pad's copper."""
    return pad.IsOnLayer(track.GetLayer()) and pad.HitTest(p)


def new_track(board, like, a, b, width):
    t = pcbnew.PCB_TRACK(board)
    t.SetNet(like.GetNet())
    t.SetLayer(like.GetLayer())
    t.SetWidth(width)
    t.SetStart(a)
    t.SetEnd(b)
    board.Add(t)
    return t


def split(board, t, a, length):
    """The piece of t from its end a to length along it; the rest of t goes
    on as its own track."""
    b = t.GetEnd() if t.GetStart() == a else t.GetStart()
    d = b - a
    if length < d.EuclideanNorm():
        c = a + d.Resize(int(length))
        new_track(board, t, c, b, t.GetWidth())
        t.SetStart(a)
        t.SetEnd(c)
    return t


class Copper:
    """A board's tracks by their ends, and its other copper for clearance."""

    def __init__(self, board):
        self.board = board
        self.ends = {}
        self.vias = set()
        for t in board.GetTracks():
            if t.Type() == pcbnew.PCB_TRACE_T:
                for e in (t.GetStart(), t.GetEnd()):
                    self.ends.setdefault((e.x, e.y, t.GetLayer()), []).append(t)
            else:
                self.vias.add((t.GetPosition().x, t.GetPosition().y))

    def onward(self, t, b):
        """The one track that goes on from t's end b, if one does (not a via,
        not a fork)."""
        if (b.x, b.y) in self.vias:
            return None
        nxt = [u for u in self.ends.get((b.x, b.y, t.GetLayer()), []) if u is not t
               and u.GetStart() != u.GetEnd()]
        return nxt[0] if len(nxt) == 1 else None

    def clear(self, t, a, c, width):
        """Whether a track like t from a to c, width wide, keeps its clearance."""
        seg = pcbnew.SHAPE_SEGMENT(a, c, width)
        gap = pcbnew.FromMM(CLEARANCE)
        layer = t.GetLayer()
        items = [u for u in self.board.GetTracks()] + list(self.board.GetPads())
        for u in items:
            if u.GetNetCode() == t.GetNetCode() or not u.IsOnLayer(layer):
                continue
            if u.GetEffectiveShape(layer).Collide(seg, gap):
                return False
        return True


def leaving(pad, t, a):
    """How far t runs from its end a (on the pad) to the pad's edge."""
    b = t.GetEnd() if t.GetStart() == a else t.GetStart()
    d = b - a
    out, step = 0, pcbnew.FromMM(0.01)
    while out < d.EuclideanNorm() and on_rect(pad, t, a + d.Resize(out) if out else a):
        out += step
    return out


def neck(board, copper, pad, t, width):
    """Narrows t to width from the pad to NECK beyond its edge (and its
    wide cap's half), along the tracks that go on from it."""
    a = t.GetStart() if on_rect(pad, t, t.GetStart()) else t.GetEnd()
    left = leaving(pad, t, a) + pcbnew.FromMM(NECK) + t.GetWidth() // 2
    while t is not None and left > 0:
        b = t.GetEnd() if t.GetStart() == a else t.GetStart()
        n = (b - a).EuclideanNorm()
        if t.GetWidth() > width:
            split(board, t, a, left)
            t.SetWidth(width)
        left -= n
        t, a = copper.onward(t, b), b


def widen(board, copper, pad, t, width):
    """Widens t's first stretch from the pad, where it is clear."""
    a = t.GetStart() if on_rect(pad, t, t.GetStart()) else t.GetEnd()
    b = t.GetEnd() if t.GetStart() == a else t.GetStart()
    d = b - a
    length = min(d.EuclideanNorm(), leaving(pad, t, a) + pcbnew.FromMM(NECK))
    c = a + d.Resize(int(length)) if length < d.EuclideanNorm() else b
    if copper.clear(t, a, c, width):
        split(board, t, a, length).SetWidth(width)
        return True
    return False


def through(board, parts):
    """Splits each track that runs across one of the parts' pads, neither end
    on it, at the point nearest the pad's centre: the halves then end on the
    pad, where balance() sees them.  How many it split."""
    n = 0
    for fp in parts:
        for pad in fp.Pads():
            c = pad.GetPosition()
            for t in list(board.GetTracks()):
                if (t.Type() != pcbnew.PCB_TRACE_T or t.GetNetCode() != pad.GetNetCode()
                        or on_rect(pad, t, t.GetStart()) or on_rect(pad, t, t.GetEnd())):
                    continue
                a, b = t.GetStart(), t.GetEnd()
                d = b - a
                L = d.EuclideanNorm()
                if L == 0:
                    continue
                k = max(0, min(L, ((c.x - a.x) * d.x + (c.y - a.y) * d.y) / L))
                m = a + d.Resize(int(k)) if k else a
                if 0 < k < L and on_rect(pad, t, m):
                    split(board, t, a, k)
                    n += 1
    return n


def balance(board):
    """Necks and widens the tracks at small parts' pads; the parts left
    unbalanced."""
    least = board.GetDesignSettings().m_TrackMinWidth
    pads = [p for p in board.GetPads() if p.GetAttribute() == pcbnew.PAD_ATTRIB_SMD]
    # A track with both ends on one pad of its net (the router leaves short
    # ones there) carries nothing the pad doesn't: everything at its ends
    # touches the pad anyway.
    gone = [t for t in board.GetTracks() if t.Type() == pcbnew.PCB_TRACE_T
            and any(p.GetNetCode() == t.GetNetCode() and on_pad(p, t, t.GetStart())
                    and on_pad(p, t, t.GetEnd()) for p in pads)]
    for t in gone:
        board.Delete(t)
    parts = [fp for fp in board.GetFootprints()
             if len(fp.Pads()) == 2 and any(s in fp.GetFPIDAsString() for s in SMALL)
             and all(p.GetAttribute() == pcbnew.PAD_ATTRIB_SMD for p in fp.Pads())]
    through(board, parts)

    def into(pad):
        """The tracks that leave the pad: one end on it.  A piece with both
        ends on it, left by a split, carries no heat away."""
        box = pad.GetBoundingBox()
        box.Inflate(pcbnew.FromMM(1))
        return [t for t in board.GetTracks() if t.Type() == pcbnew.PCB_TRACE_T
                and t.GetNetCode() == pad.GetNetCode() and box.Intersects(t.GetBoundingBox())
                and on_rect(pad, t, t.GetStart()) != on_rect(pad, t, t.GetEnd())]

    def sums(fp):
        ins = [into(p) for p in fp.Pads()]
        return ins, [sum(t.GetWidth() for t in ts) for ts in ins]

    unbalanced = []
    for fp in parts:
        ins, w = sums(fp)
        if min(w) == 0 or max(w) <= 2 * min(w):
            continue
        heavy = 0 if w[0] > w[1] else 1
        pad = list(fp.Pads())[heavy]
        # again while a neck brings more of the track's pieces onto the pad
        for _ in range(3):
            width = max(least, 2 * min(w) // len(ins[heavy]))
            copper = Copper(board)
            for t in ins[heavy]:
                neck(board, copper, pad, t, width)
            ins, w = sums(fp)
            if max(w) <= 2 * min(w):
                break
        if max(w) > 2 * min(w):
            light = 1 - heavy
            pad = list(fp.Pads())[light]
            want = -(-w[heavy] // (2 * len(ins[light])))
            copper = Copper(board)
            for t in ins[light]:
                if t.GetWidth() < want:
                    widen(board, copper, pad, t, want)
            ins, w = sums(fp)
        if max(w) > 2 * min(w):
            unbalanced.append(fp.GetReference())
    return unbalanced


# The back's ground fill, stitched to layer 2's plane on a grid: wherever a
# via clears the other nets' copper on every layer and every part's outline,
# and lands on the fill (else it would join nothing on the back).
STITCH = 4.0            # mm, the grid
STITCH_VIA = (0.45, 0.2)
GND = '/GND'


def stitch(board):
    """Adds the vias and fills the zones; how many it added."""
    gnd = board.FindNet(GND)
    mm = pcbnew.FromMM
    edge = board.GetBoardEdgesBoundingBox()
    parts = [fp.GetBoundingBox(False) for fp in board.GetFootprints()]
    vias = [t.GetPosition() for t in board.GetTracks() if t.Type() == pcbnew.PCB_VIA_T]
    copper = [u for u in list(board.GetTracks()) + list(board.GetPads())
              if u.GetNetCode() != gnd.GetNetCode() or u.Type() == pcbnew.PCB_PAD_T]
    layers = [pcbnew.F_Cu, pcbnew.In2_Cu, pcbnew.B_Cu]
    added = []
    margin = mm(1.0)
    y = edge.GetTop() + margin
    while y <= edge.GetBottom() - margin:
        x = edge.GetLeft() + margin
        while x <= edge.GetRight() - margin:
            v = pcbnew.VECTOR2I(int(x), int(y))
            x += mm(STITCH)
            if any(b.Contains(v) for b in parts):
                continue
            if any((v - w).EuclideanNorm() < mm(1.0) for w in vias):
                continue
            ring = pcbnew.SHAPE_CIRCLE(v, mm(STITCH_VIA[0] / 2))
            if any(u.IsOnLayer(l) and u.GetEffectiveShape(l).Collide(ring, mm(0.25))
                   for u in copper for l in layers):
                continue
            via = pcbnew.PCB_VIA(board)
            via.SetPosition(v)
            via.SetWidth(pcbnew.F_Cu, mm(STITCH_VIA[0]))
            via.SetDrill(mm(STITCH_VIA[1]))
            via.SetNet(gnd)
            board.Add(via)
            added.append(via)
        y += mm(STITCH)
    filler = pcbnew.ZONE_FILLER(board)
    filler.Fill(board.Zones())
    back = [z for z in board.Zones() if z.GetLayer() == pcbnew.B_Cu and z.GetNetname() == GND]
    loose = [v for v in added if not any(z.HitTestFilledArea(pcbnew.B_Cu, v.GetPosition(), 0)
                                         for z in back)]
    for v in loose:
        board.Delete(v)
    if loose:
        filler.Fill(board.Zones())
    return len(added) - len(loose)


def tees(board):
    """Splits a track where another of its net ends on its middle, on its
    centre line: KiCad counts that a connection but the end as dangling,
    its check wanting ends to meet.  How many it split."""
    n = 0
    again = True
    while again:
        again = False
        tracks = [t for t in board.GetTracks() if t.Type() == pcbnew.PCB_TRACE_T]
        for t in tracks:
            for p in (t.GetStart(), t.GetEnd()):
                for u in tracks:
                    if u is t or u.GetNetCode() != t.GetNetCode() or u.GetLayer() != t.GetLayer():
                        continue
                    a, b = u.GetStart(), u.GetEnd()
                    if min((p - a).EuclideanNorm(), (p - b).EuclideanNorm()) < pcbnew.FromMM(0.001):
                        continue
                    d = b - a
                    length = d.EuclideanNorm()
                    if not length:
                        continue
                    along = ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / length
                    off = abs((p.x - a.x) * d.y - (p.y - a.y) * d.x) / length
                    if 0 < along < length and off < pcbnew.FromMM(0.001):
                        locked = u.IsLocked()
                        split(board, u, a, along)
                        for w in board.GetTracks():  # the new piece keeps u's lock
                            if w.Type() == pcbnew.PCB_TRACE_T and w.GetStart() == u.GetEnd() and w.GetEnd() == b:
                                w.SetLocked(locked)
                        n += 1
                        again = True
                        break
                if again:
                    break
            if again:
                break
    return n


def prune(board):
    """Takes out what hangs after the route: an escape via gen-pcb.py laid
    that the router didn't use, the pin reached another way, and a stub the
    router left.  A via is hanging with track on one layer only (a track
    passing over it counts), a track with an end that touches nothing of its
    net.  Nets with a zone are left alone: the fill joins their vias and
    track ends.  What it took out."""
    tees(board)
    gone = []
    for t in list(board.GetTracks()):  # a split's leftover, a point long
        if t.Type() == pcbnew.PCB_TRACE_T and t.GetStart() == t.GetEnd():
            gone.append(f'track {t.GetNetname()}')
            board.Delete(t)
    zoned = {z.GetNetCode() for z in board.Zones()}  # a plane joins those vias
    while True:
        items = list(board.GetTracks())
        pads = list(board.GetPads())

        def touches(net, layer, p, skip):
            for t in items:
                if t is skip or t.GetNetCode() != net:
                    continue
                if t.Type() == pcbnew.PCB_VIA_T:
                    if t.HitTest(p):
                        return True
                elif t.IsOnLayer(layer) and t.HitTest(p, t.GetWidth() // 2):
                    return True
            return any(q.GetNetCode() == net and q.IsOnLayer(layer) and q.HitTest(p) for q in pads)

        dead = []
        for t in items:
            if t.GetNetCode() in zoned:
                continue
            if t.Type() == pcbnew.PCB_VIA_T:
                layers = {u.GetLayer() for u in items if u.Type() != pcbnew.PCB_VIA_T
                          and u.GetNetCode() == t.GetNetCode() and u.HitTest(t.GetPosition(), 0)}
                if len(layers) < 2 and not any(q.GetNetCode() == t.GetNetCode() and q.HitTest(t.GetPosition())
                                               for q in pads):
                    dead.append(t)
            elif not (touches(t.GetNetCode(), t.GetLayer(), t.GetStart(), t)
                      and touches(t.GetNetCode(), t.GetLayer(), t.GetEnd(), t)):
                dead.append(t)
        if not dead:
            return gone
        for t in dead:
            gone.append(f'{"via" if t.Type() == pcbnew.PCB_VIA_T else "track"} {t.GetNetname()}')
            board.Delete(t)


def drills(board, classes):
    """Each via the drill of the class whose via it is.  The router takes any
    class's via for a net (a 0.45 mm Default via on a power net), and the
    import drills it as its net's class does (0.4 mm in 0.45: a 0.025 mm
    ring)."""
    drill = {c.GetViaDiameter(): c.GetViaDrill() for c in classes}
    for v in board.GetTracks():
        if v.Type() == pcbnew.PCB_VIA_T and v.GetWidth() in drill:
            v.SetDrill(drill[v.GetWidth()])


def main():
    passes = sys.argv[1] if len(sys.argv) > 1 else '30'
    quick = passes == 'quick'
    if quick:
        passes = '60'
    pcb = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else f'{HERE}/fructus-b.kicad_pcb'
    java_opts = sys.argv[3].split() if len(sys.argv) > 3 else []
    stem = os.path.basename(pcb)[:-len('.kicad_pcb')]
    work = WORK if stem == 'fructus' else f'{WORK}/{stem}'
    os.makedirs(work, exist_ok=True)
    dsn, ses = f'{work}/{stem}.dsn', f'{work}/{stem}.ses'
    board = pcbnew.LoadBoard(pcb)
    # The pours on signal layers (layer 3's +3V3) go out of the export: the
    # router would take them for planes and route nothing through them.
    pours = [z for z in board.Zones()
             if board.GetLayerType(z.GetFirstLayer()) != pcbnew.LT_POWER]
    for z in pours:
        board.Remove(z)
    # The router rounds its geometry (a track's 45-degree corner by a few um):
    # it gets every clearance MARGIN wider than the rules, so what it lays
    # still passes them.  The rules as they were go back before the save.
    classes = [board.GetDesignSettings().m_NetSettings.GetDefaultNetclass()]
    classes += list(board.GetDesignSettings().m_NetSettings.GetNetclasses().values())
    kept = [(c, c.GetClearance()) for c in classes]
    for c, v in kept:
        c.SetClearance(v + pcbnew.FromMM(MARGIN))
    assert pcbnew.ExportSpecctraDSN(board, dsn)
    restrict_layers(dsn)
    for c, v in kept:
        c.SetClearance(v)
    if os.path.exists(ses):
        os.remove(ses)
    # -mt 0: no threads for the optimiser, so it stops when the routing is done
    subprocess.run([JAVA, *java_opts, '-jar', FREEROUTING, '-de', dsn, '-do', ses, '-mp', passes,
                    '-mt', '0', '--gui.enabled=false', *SETTINGS, *(QUICK if quick else [])],
                   check=True)
    assert pcbnew.ImportSpecctraSES(board, ses)
    for z in pours:
        board.Add(z)
    # Where the router necks a track down at a pin it can go under the
    # board's minimum (0.11 for 0.127); a sliver that short takes the minimum.
    least = board.GetDesignSettings().m_TrackMinWidth
    for t in board.GetTracks():
        if t.Type() == pcbnew.PCB_TRACE_T and t.GetWidth() < least:
            t.SetWidth(least)
    drills(board, classes)
    pruned = prune(board)
    if pruned:
        print('taken out, unused:', ', '.join(pruned))
    unbalanced = balance(board)
    if unbalanced:
        print('tombstone risks left:', ' '.join(unbalanced))
    pruned = prune(board)  # what the balancing's splits left hanging
    if pruned:
        print('taken out after balancing:', ', '.join(pruned))
    print('ground stitching vias:', stitch(board))
    pcbnew.SaveBoard(pcb, board)


if __name__ == '__main__':
    main()
