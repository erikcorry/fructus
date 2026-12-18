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


def cli(*args):
    subprocess.run(['kicad-cli', 'pcb', 'export', *args, PCB], check=True, stdout=subprocess.DEVNULL)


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
        fitted = {r.strip() for row in csv.DictReader(f) for r in row['Designator'].split(',')}
    pos = os.path.join(OUT, 'pos.csv')
    cli('pos', '-o', pos, '--format', 'csv', '--units', 'mm', '--side', 'both', '--exclude-dnp')
    rows = []
    with open(pos) as f:
        for row in csv.DictReader(f):
            if row['Ref'] in fitted:
                rows.append([row['Ref'], row['PosX'] + 'mm', row['PosY'] + 'mm',
                             'Top' if row['Side'] == 'top' else 'Bottom', row['Rot']])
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
