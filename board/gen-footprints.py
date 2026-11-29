#!/usr/bin/env python3
"""Writes the board's own footprints into lib/fructus.pretty.

Each comes from its maker's drawing (see README.md for the datasheets), for
parts whose footprint is not in KiCad's library or not as the maker draws it.
All units mm; y grows towards the board edge the connector faces.
"""

import os

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = f'{HERE}/lib/fructus.pretty'


def f(v):
    return f'{v:.4f}'.rstrip('0').rstrip('.')


class Footprint:
    def __init__(self, name, descr):
        self.name, self.descr, self.items = name, descr, []

    def line(self, layer, x1, y1, x2, y2, w):
        self.items.append(f'(fp_line (start {f(x1)} {f(y1)}) (end {f(x2)} {f(y2)}) '
                          f'(stroke (width {w}) (type solid)) (layer "{layer}"))')

    def rect(self, layer, x1, y1, x2, y2, w):
        for a, b, c, d in [(x1, y1, x2, y1), (x2, y1, x2, y2), (x2, y2, x1, y2), (x1, y2, x1, y1)]:
            self.line(layer, a, b, c, d, w)

    def text(self, x, y, s, layer='Dwgs.User'):
        self.items.append(f'(fp_text user "{s}" (at {f(x)} {f(y)}) (layer "{layer}") '
                          f'(effects (font (size 1 1) (thickness 0.15))))')

    def pad(self, num, x, y, size, drill, shape='circle'):
        """A plated hole.  size and drill are numbers (round) or pairs (oval)."""
        if isinstance(size, tuple):
            sz = f'{f(size[0])} {f(size[1])}'
            dr = f'oval {f(drill[0])} {f(drill[1])}'
            shape = 'oval'
        else:
            sz, dr = f'{f(size)} {f(size)}', f(drill)
        self.items.append(f'(pad "{num}" thru_hole {shape} (at {f(x)} {f(y)}) (size {sz}) '
                          f'(drill {dr}) (layers "*.Cu" "*.Mask"))')

    def hole(self, x, y, d):
        """An unplated hole, for a plastic locating post."""
        self.items.append(f'(pad "" np_thru_hole circle (at {f(x)} {f(y)}) (size {f(d)} {f(d)}) '
                          f'(drill {f(d)}) (layers "*.Cu" "*.Mask"))')

    def write(self, ref_y, value_y):
        props = [f'(property "Reference" "REF**" (at 0 {f(ref_y)} 0) (layer "F.SilkS") '
                 '(effects (font (size 1 1) (thickness 0.15))))',
                 f'(property "Value" "{self.name}" (at 0 {f(value_y)} 0) (layer "F.Fab") '
                 '(effects (font (size 1 1) (thickness 0.15))))']
        body = '\n  '.join(props + self.items)
        text = (f'(footprint "{self.name}" (version 20241229) (generator "gen-footprints") '
                f'(layer "F.Cu")\n  (descr "{self.descr}")\n  (attr through_hole)\n  {body}\n)\n')
        with open(f'{OUT}/{self.name}.kicad_mod', 'w', encoding='utf-8') as fh:
            fh.write(text)


# --- 3.5 mm jack: CUI SJ1-3525N ----------------------------------------------------
# CUI's drawing, "Recommended PCB Layout, Top View".  From the connector edge
# (its body's front face): the outer pair of post holes at 1.00, pin 1 and the
# inner pair at 3.50, the row of pins 2, 10, 11, 3 and a post hole at 8.5.
# Five slots 1.5 x 0.8, five unplated holes 1.2.  Origin at pin 1 (sleeve),
# the edge at y = +3.5.  Pin names as KiCad's AudioJack3_SwitchTR symbol:
# S sleeve (1), T tip (2), R ring (3), TN tip switch (10), RN ring switch (11).
# KiCad's own footprint for this part has 0.4 mm slots for 1, 2 and 3; this
# keeps CUI's 0.8, nearer what a board house drills easily.
j = Footprint('Jack_3.5mm_CUI_SJ1-3525N_Horizontal',
              'CUI SJ1-3525N, 3.5 mm stereo jack, tip and ring switches, horizontal; '
              "CUI's recommended layout, slots 1.5 x 0.8")
edge = 3.5
j.pad('S', 0, 0, (2.3, 1.6), (1.5, 0.8))
for name, x in [('T', 5), ('TN', 2.5), ('RN', -2.5), ('R', -5)]:
    j.pad(name, x, -5, (1.6, 2.3), (0.8, 1.5))
for x, y in [(-5, 0), (5, 0), (-5, 2.5), (5, 2.5), (0, -5)]:
    j.hole(x, y, 1.2)
# body 12.0 wide, 11.0 deep behind the edge; the nose, 6.0 across, 3.3 in front
j.rect('F.Fab', -6, edge - 11, 6, edge, 0.1)
j.rect('F.Fab', -3, edge, 3, edge + 3.3, 0.1)
j.rect('F.SilkS', -6.1, edge - 11.1, 6.1, edge + 0.1, 0.12)
j.rect('F.CrtYd', -6.5, edge - 11.5, 6.5, edge + 3.8, 0.05)
j.line('Dwgs.User', -8, edge, 8, edge, 0.1)
j.text(0, edge + 1.5, 'PCB edge')
j.write(edge - 12.5, edge + 5)

# --- VGA: CONNFLY DS1038-15FBNSiA74-0CC, 15-pin high-density D-sub socket ---------
# CONNFLY's drawing, "PCB board hole sizes, reference": holes 1.00 in three rows
# 2.54 apart (5.08 in all) at 2.29 pitch, the middle row offset half a pitch;
# two 3.05 holes for the board locks, 24.99 apart, level with the middle row,
# their centre 0.25 from the outer rows' middle pin (pin 3) towards pin 1's side.
# The side view: the rows are 8.63, 11.17 and 13.71 behind the front plate,
# pins 11-15 nearest it.  Origin at pin 1, the plate at y = 5.08 + 8.63.
# Numbering as KiCad's DE15 symbols, the shell 0.
v = Footprint('DSUB-15-HD_Socket_Horizontal_CONNFLY_DS1038-15FBNSiA74',
              'CONNFLY DS1038-15FBNSiA74-0CC, 15-pin high-density D-sub socket (VGA), '
              "right angle; CONNFLY's PCB hole pattern")
p, row = 2.29, 2.54
for k in range(5):
    v.pad(str(1 + k), -k * p, 0, 1.6, 1.0, 'rect' if k == 0 else 'circle')
    v.pad(str(6 + k), p / 2 - k * p, row, 1.6, 1.0)
    v.pad(str(11 + k), -k * p, 2 * row, 1.6, 1.0)
mid = -2 * p + 0.25
for x in (mid - 24.99 / 2, mid + 24.99 / 2):
    v.pad('0', x, row, 4.2, 3.05)
plate = 2 * row + 8.63
# the front plate 30.84 wide; the body behind it 16.1 deep, its width taken
# as the board locks' span; in front, the D shell and the screw posts, 5.9
v.rect('F.Fab', mid - 30.84 / 2, plate - 1, mid + 30.84 / 2, plate, 0.1)
v.rect('F.Fab', mid - 12.5, plate - 16.1, mid + 12.5, plate - 1, 0.1)
v.rect('F.Fab', mid - 16.33 / 2, plate, mid + 16.33 / 2, plate + 5.9, 0.1)
# silkscreen round the body, its sides broken where the board locks' pads are
top, bottom, gap = plate - 16.2, plate - 1.1, 2.5
for x in (mid - 12.6, mid + 12.6):
    v.line('F.SilkS', x, top, x, row - gap, 0.12)
    v.line('F.SilkS', x, row + gap, x, bottom, 0.12)
v.line('F.SilkS', mid - 12.6, top, mid + 12.6, top, 0.12)
v.line('F.SilkS', mid - 12.6, bottom, mid + 12.6, bottom, 0.12)
v.rect('F.CrtYd', mid - 15.92, plate - 16.6, mid + 15.92, plate + 6.4, 0.05)
v.line('Dwgs.User', mid - 18, plate, mid + 18, plate, 0.1)
v.text(mid, plate + 1.5, 'PCB edge, front plate')
v.write(plate - 17.5, plate + 7.5)
