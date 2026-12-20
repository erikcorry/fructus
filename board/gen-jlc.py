#!/usr/bin/env python3
"""Writes what JLC's order form takes, into board/jlc/: fructus-gerbers.zip
(the gerbers and drill files) and fructus-cpl.csv (the placements, for the
parts in fructus-jlc-bom.csv only).  With fructus-jlc-bom.csv, which
gen-schematic.py writes there, that is all three files of an assembled order,
committed so that the board can be ordered without KiCad.  Its working files
go in build/jlc/.  Run it after route-pcb.py."""
import csv
import os
import subprocess
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ORDER = os.path.join(HERE, 'jlc')
OUT = os.path.join(HERE, '..', 'build', 'jlc')
PCB = os.path.join(HERE, 'fructus.kicad_pcb')
LAYERS = 'F.Cu,In1.Cu,In2.Cu,B.Cu,F.Paste,B.Paste,F.Silkscreen,B.Silkscreen,F.Mask,B.Mask,Edge.Cuts'

# JLC places its own model of each part, by LCSC number, at the position and
# rotation the CPL gives, and its models don't all agree with KiCad's
# footprints.  Read off JLC's top-down preview of 2026-12-18 (its pin-1 dots
# against the footprints' pin 1), a rotation to add, in degrees
# counterclockwise:
TURN = {
    'C7519': -90,      # USBLC6-2SC6, U9-U11: pin 1 a quarter turn on
    'C1988108': -90,   # the 12 MHz oscillator, U4
    'C52140426': -90,  # 74LVC1G34GW, U12
    'C113367': -90,    # PAM8302, U14
    'C151376': 180,    # AP2127K-1.2, U7
    'C398357': 180,    # TLV9061, U13
    'C6186': 180,      # AMS1117-3.3, U6 and U8: tab and legs swapped
    'C3197848': -90,   # the USB-A socket, J2: its mouth to the board's edge
    'C2936003': -90,   # the Pmod socket, J7: its body over the edge
    'C2691448': -90,   # the 1x4 headers, J9 and J10: along the row, pin 1
                       # as JLC's engineer put J9's (the pins are alike)
    'C160352': 180,    # the speaker's JST PH, J5: leads to the long pads' ends
}
# JLC's model of a part has its origin in the middle of its pads, where a
# through-hole footprint's origin is its pin 1 (the audio jack's 1.25 mm off
# the middle), and the USB-C and HDMI
# sockets' the middle of their bodies, 1.5 and 2.1 mm nearer the board's edge:
# these are placed there.
MIDDLE = {'C3197848', 'C75754', 'C2936003', 'C2691448',
          'C20182915',  # the audio jack, J4
          'C165948',   # the USB-C socket, J1
          'C428493'}   # the HDMI socket, J6


def cli(*args):
    subprocess.run(['kicad-cli', 'pcb', 'export', *args, PCB], check=True, stdout=subprocess.DEVNULL)


def middles(refs):
    """The middle of each part's pads, in the CPL's coordinates (KiCad's, y up)."""
    import pcbnew
    board = pcbnew.LoadBoard(PCB)
    out = {}
    for ref in refs:
        fp = board.FindFootprintByReference(ref)
        box = None
        for pad in fp.Pads():
            b = pad.GetBoundingBox()
            if box is None:
                box = b
            else:
                box.Merge(b)
        c = box.GetCenter()
        out[ref] = (pcbnew.ToMM(c.x), -pcbnew.ToMM(c.y))
    return out


def main():
    gerbers = os.path.join(OUT, 'gerbers')
    os.makedirs(gerbers, exist_ok=True)
    cli('gerbers', '-o', gerbers, '--layers', LAYERS, '--subtract-soldermask')
    cli('drill', '-o', gerbers + '/', '--format', 'excellon', '--excellon-separate-th')
    zipped = os.path.join(ORDER, 'fructus-gerbers.zip')
    with zipfile.ZipFile(zipped + '.part', 'w', zipfile.ZIP_DEFLATED) as z:
        for name in sorted(os.listdir(gerbers)):
            if name.startswith('fructus-') and not name.endswith('.gbrjob'):
                z.write(os.path.join(gerbers, name), name)
    os.replace(zipped + '.part', zipped)

    # the parts JLC fits: those in the BOM, so no test pads or unfitted parts
    with open(os.path.join(ORDER, 'fructus-jlc-bom.csv')) as f:
        lcsc = {r.strip(): row['JLCPCB Part #'] for row in csv.DictReader(f)
                for r in row['Designator'].split(',')}
    fitted = set(lcsc)
    middle = middles([r for r, n in lcsc.items() if n in MIDDLE])
    pos = os.path.join(OUT, 'pos.csv')
    cli('pos', '-o', pos, '--format', 'csv', '--units', 'mm', '--side', 'both', '--exclude-dnp')
    rows = []
    with open(pos) as f:
        for row in csv.DictReader(f):
            ref = row['Ref']
            if ref in fitted:
                x, y = middle.get(ref, (float(row['PosX']), float(row['PosY'])))
                # 0 to 360: JLC's engineer re-entered every -90 of the first
                # order, 31 parts, as 270
                rot = (float(row['Rot']) + TURN.get(lcsc[ref], 0)) % 360
                rows.append([ref, f'{x:.6f}mm', f'{y:.6f}mm',
                             'Top' if row['Side'] == 'top' else 'Bottom', f'{rot:.6f}'])
    missing = fitted - {r[0] for r in rows}
    if missing:
        raise SystemExit(f'in the BOM but not on the board: {" ".join(sorted(missing))}')
    cpl = os.path.join(ORDER, 'fructus-cpl.csv')
    with open(cpl + '.part', 'w', newline='') as f:
        w = csv.writer(f)
        w.writerow(['Designator', 'Mid X', 'Mid Y', 'Layer', 'Rotation'])
        w.writerows(sorted(rows, key=lambda r: (r[0].rstrip('0123456789'), int(r[0].lstrip('ABCDEFGHIJKLMNOPQRSTUVWXYZ') or 0))))
    os.replace(cpl + '.part', cpl)
    print(f'{zipped}\n{cpl}: {len(rows)} parts')


if __name__ == '__main__':
    main()
