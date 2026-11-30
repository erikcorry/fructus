#!/usr/bin/env python3
"""Routes fructus.kicad_pcb with Freerouting, then fills the planes.

    route-pcb.py [passes [board.kicad_pcb [java options]]]

Exports the board as Specctra DSN, runs Freerouting without its window,
reads the routes back (Specctra SES), pours the planes and saves the board.  Needs Java 25 and
Freerouting's jar; the paths below are where they are on Erik's machine.
The DSN and SES are kept in build/route/ for a look in Freerouting's window.
"""

import os
import subprocess
import sys

import pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
JAVA = '/usr/lib/jvm/java-25-openjdk-amd64/bin/java'
FREEROUTING = os.path.expanduser('~/bin/freerouting-2.6.0.jar')
WORK = os.path.join(HERE, '..', 'build', 'route')  # a folder per board
MARGIN = 0.01  # mm added to every clearance for the router


def main():
    passes = sys.argv[1] if len(sys.argv) > 1 else '30'
    pcb = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else f'{HERE}/fructus.kicad_pcb'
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
    for c, v in kept:
        c.SetClearance(v)
    if os.path.exists(ses):
        os.remove(ses)
    # -mt 0: no threads for the optimiser, so it stops when the routing is done
    subprocess.run([JAVA, *java_opts, '-jar', FREEROUTING, '-de', dsn, '-do', ses, '-mp', passes,
                    '-mt', '0', '--gui.enabled=false'], check=True)
    assert pcbnew.ImportSpecctraSES(board, ses)
    for z in pours:
        board.Add(z)
    # Where the router necks a track down at a pin it can go under the
    # board's minimum (0.11 for 0.127); a sliver that short takes the minimum.
    least = board.GetDesignSettings().m_TrackMinWidth
    for t in board.GetTracks():
        if t.Type() == pcbnew.PCB_TRACE_T and t.GetWidth() < least:
            t.SetWidth(least)
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard(pcb, board)


if __name__ == '__main__':
    main()
