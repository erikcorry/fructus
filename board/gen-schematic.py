#!/usr/bin/env python3
# =============================================================================
# gen-schematic.py - writes board/fructus.kicad_sch from the table below
# =============================================================================
#
#   python3 board/gen-schematic.py
#
# The first draft of the board's schematic, as data, so that every net can be
# checked against the datasheets by reading one file: a part is a row, and each
# pin names its net.  Wires don't appear: pins with the same label are joined.
# Symbols come from KiCad's own libraries and are copied into the schematic, as
# KiCad does itself.  Once layout starts the .kicad_sch is the source and this
# script is retired.
#
# The FPGA, flash and FTDI circuit follows tinyVision.ai's UPduino v3.01 (MIT),
# with an FT2232H for its FT232H.
# =============================================================================

import copy
import csv
import os
import re
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
LIBS = '/usr/share/kicad/symbols'
NS = uuid.UUID('6f1e7b52-0d5c-4b57-9a59-1d2f3f0a7c11')
ROOT = str(uuid.uuid5(NS, 'root'))
serial = 0


def uid():
    global serial
    serial += 1
    return str(uuid.uuid5(NS, str(serial)))


# --- s-expressions --------------------------------------------------------------
def parse(s):
    st = [[]]
    for t in re.findall(r'"(?:[^"\\]|\\.)*"|[()]|[^\s()"]+', s):
        if t == '(':
            st.append([])
        elif t == ')':
            x = st.pop()
            st[-1].append(x)
        else:
            st[-1].append(t)
    return st[0][0]


def dump(x):
    return x if isinstance(x, str) else '(' + ' '.join(dump(i) for i in x) + ')'


def field(e, key):
    return next((k for k in e if isinstance(k, list) and k and k[0] == key), None)


# --- symbols: resolve `extends`, as a schematic's own copy must -------------------
files = {}
wanted = {}


def lib(name):
    if name not in files:
        path = f'{LIBS}/{name}.kicad_sym' if name != 'fructus' else f'{HERE}/lib/fructus.kicad_sym'
        r = parse(open(path, encoding='utf-8').read())
        files[name] = {e[1].strip('"'): e for e in r if isinstance(e, list) and e[0] == 'symbol'}
    return files[name]


def flat(libname, name):
    d = lib(libname)
    e = copy.deepcopy(d[name])
    ext = field(e, 'extends')
    if not ext:
        return e
    base = flat(libname, ext[1].strip('"'))
    props = [k for k in e if isinstance(k, list) and k[0] == 'property']
    out = [x for x in base if not (isinstance(x, list) and x[0] == 'property')]
    out[1] = f'"{name}"'
    i = next(n for n, x in enumerate(out) if isinstance(x, list) and x[0] == 'symbol')
    out[i:i] = props
    old = base[1].strip('"')
    for x in out:
        if isinstance(x, list) and x[0] == 'symbol':
            x[1] = '"' + name + x[1].strip('"')[len(old):] + '"'
    return out


def symbol(lib_id):
    if lib_id not in wanted:
        libname, name = lib_id.split(':')
        e = flat(libname, name)
        pins = {}
        for sub in e:
            if not (isinstance(sub, list) and sub[0] == 'symbol'):
                continue
            unit = int(sub[1].strip('"').rsplit('_', 2)[1])
            for p in sub:
                if isinstance(p, list) and p[0] == 'pin':
                    at = field(p, 'at')
                    pins.setdefault(field(p, 'number')[1].strip('"'), []).append(
                        (unit, float(at[1]), float(at[2]), int(at[3]), p[1]))
        named = copy.deepcopy(e)
        named[1] = f'"{lib_id}"'
        wanted[lib_id] = (named, pins)
    return wanted[lib_id]


# --- what the schematic holds ------------------------------------------------------
items = []
instances = []


def label(net, x, y, pin_angle):
    rot = {0: 180, 180: 0, 90: 270, 270: 90}[pin_angle]
    just = {180: 'right', 0: 'left', 270: 'right', 90: 'left'}[rot]
    items.append(f'(label "{net}" (at {x:.2f} {y:.2f} {rot}) (fields_autoplaced yes) '
                 f'(effects (font (size 1.27 1.27)) (justify {just} bottom)) (uuid "{uid()}"))')


def title(text, x, y):
    items.append(f'(text "{text}" (exclude_from_sim no) (at {x} {y} 0) '
                 f'(effects (font (size 2.54 2.54) (bold yes)) (justify left bottom)) (uuid "{uid()}"))')


parts = []  # (ref, value, footprint, LCSC, dnp, symbol, group), for the BOMs
# The schematic section a part is drawn in, as a hidden "Group" field: the
# layout script, gen-pcb.py, places each group's small parts together.
group = ''


def place(ref, lib_id, value, x, y, nets, fp='', lcsc='', rot=0, dnp=False, unit_dx=0, bom=True):
    """nets: pin number -> net; a pin not named gets a no-connect mark.  bom=False:
    copper only, nothing to buy or place (a test pad)."""
    if not ref.startswith('#') and bom:
        parts.append((ref, value, fp, lcsc, dnp, lib_id, group))
    _, pins = symbol(lib_id)
    x, y = round(x / 2.54) * 2.54, round(y / 2.54) * 2.54  # pins land on the connection grid
    assert all(n in pins for n in nets), (ref, [n for n in nets if n not in pins])
    if rot == 'auto':
        # two-pin parts lie flat, so a part is one row with a net at each end
        first = next(iter(pins.values()))[0]
        rot = 90 if first[1] == 0 else 0
    units = sorted({u for v in pins.values() for u, *_ in v} - {0}) or [1]
    for k, unit in enumerate(units):
        xu, yu = x + k * unit_dx, y
        for num, entries in pins.items():
            for u, px, py, ang, _ in entries:
                if u not in (0, unit):
                    continue
                c, s = {0: (1, 0), 90: (0, 1)}[rot]
                qx, qy = c * px - s * py, s * px + c * py
                sx, sy = xu + qx, yu - qy
                pa = (ang + rot) % 360
                if num in nets:
                    label(nets[num], sx, sy, pa)
                else:
                    items.append(f'(no_connect (at {sx:.2f} {sy:.2f}) (uuid "{uid()}"))')
        hide = '(hide yes)'
        def prop(name, val, dx=0, dy=0, h=''):
            return (f'(property "{name}" "{val}" (at {xu + dx:.2f} {yu + dy:.2f} {rot}) '
                    f'(effects (font (size 1.27 1.27)) {h}))')
        two = len(pins) == 2
        o = 3.81 if two else 0
        lines = [f'(symbol (lib_id "{lib_id}") (at {xu} {yu} {rot}) (unit {unit}) (exclude_from_sim no) '
                 f'(in_bom {"yes" if bom else "no"}) (on_board yes) (dnp {"yes" if dnp else "no"}) (uuid "{uid()}")',
                 prop('Reference', ref, 0, -o - 0.5 if two else -3),
                 prop('Value', value, 0, o - 1 if two else 3),
                 prop('Footprint', fp, h=hide), prop('Datasheet', '~', h=hide),
                 prop('Description', '', h=hide)]
        if lcsc:
            lines.append(prop('LCSC', lcsc, h=hide))
        if group:
            lines.append(prop('Group', group, h=hide))
        for num in pins:
            lines.append(f'(pin "{num}" (uuid "{uid()}"))')
        lines.append(f'(instances (project "fructus" (path "/{ROOT}" (reference "{ref}") (unit {unit})))))')
        instances.append(' '.join(lines))


# --- footprints --------------------------------------------------------------------
R0402 = 'Resistor_SMD:R_0402_1005Metric'
R0603 = 'Resistor_SMD:R_0603_1608Metric'
C0402 = 'Capacitor_SMD:C_0402_1005Metric'
C0603 = 'Capacitor_SMD:C_0603_1608Metric'
C0805 = 'Capacitor_SMD:C_0805_2012Metric'
CP63 = 'Capacitor_SMD:CP_Elec_6.3x5.4'
BEAD0805 = 'Inductor_SMD:L_0805_2012Metric'
BEAD0603 = 'Inductor_SMD:L_0603_1608Metric'
LED0603 = 'LED_SMD:LED_0603_1608Metric'
SC70 = 'Package_TO_SOT_SMD:SOT-353_SC-70-5'
SOT235 = 'Package_TO_SOT_SMD:SOT-23-5'
SOT236 = 'Package_TO_SOT_SMD:SOT-23-6'
FUSE = 'Fuse:Fuse_1812_4532Metric'

# value -> (footprint, LCSC).  All JLC basic parts, which need no loading fee:
# odd values are made from pairs of them.  Resistors are 0603.
RES = {
    '0': (R0603, 'C21189'), '22': (R0603, 'C23345'), '33': (R0603, 'C23140'),
    '47': (R0603, 'C23182'),
    '100': (R0603, 'C22775'), '200': (R0603, 'C8218'), '270': (R0603, 'C22966'),
    '560': (R0603, 'C23204'), '680': (R0603, 'C23228'), '1k': (R0603, 'C21190'),
    '1.2k': (R0603, 'C22765'), '2k': (R0603, 'C22975'), '2.2k': (R0603, 'C4190'),
    '5.1k': (R0603, 'C23186'), '5.6k': (R0603, 'C23189'), '8.2k': (R0603, 'C25981'),
    '10k': (R0603, 'C25804'), '12k': (R0603, 'C22790'), '15k': (R0603, 'C22809'),
    '18k': (R0603, 'C25810'), '20k': (R0603, 'C4184'), '22k': (R0603, 'C31850'),
    '100k': (R0603, 'C25803'),
}
CAP = {
    '0.1u': (C0603, 'C14663'), '4.7u': (C0603, 'C19666'), '1u': (C0603, 'C15849'),
    '10u': (C0603, 'C19702'), '10u 25V': (C0805, 'C15850'), '0.22u': (C0805, 'C5378'),
    '2.2n C0G': (C0805, 'C28260'), '22u': (C0805, 'C45783'), '220p': (C0603, 'C1603'), '1n': (C0603, ''),
}
# Round the 0.5 mm-pitch chips, where the decoupling has to reach the pins and
# the tracks crowd, these sections' small parts are 0402: the 0.1 uF, and
# each resistor whose value JLC has as a basic 0402 (270 it has not, as an
# extended part only).  The 4.7 uF stay 0603: the
# smaller the case, the more of its capacitance a ceramic loses at 3.3 V.
SMALL = {'FPGA supplies', 'FT2232H supplies', 'Flash and FT2232H', 'HDMI'}
RES_SMALL = {'100': (R0402, 'C25076'), '1k': (R0402, 'C11702'), '10k': (R0402, 'C25744'),
             '12k': (R0402, 'C25752'), '15k': (R0402, 'C25756')}
CAP_SMALL = {'0.1u': (C0402, 'C1525'), '4.7u': (C0402, 'C23733')}

counters = {}


def ref(prefix):
    counters[prefix] = counters.get(prefix, 0) + 1
    return f'{prefix}{counters[prefix]}'


class Column:
    """A titled list of two-pin parts, one row each, with a net at each end."""

    def __init__(self, x, y, text):
        global group
        self.x, self.y = x, y + 7.62
        title(text, x - 35, y)
        group = text

    def row(self, pre, lib_id, value, a, b, fp, lcsc='', dnp=False):
        place(ref(pre), lib_id, value, self.x, self.y, {'1': a, '2': b}, fp, lcsc, 'auto', dnp)
        self.y += 7.62

    def r(self, value, a, b, dnp=False):
        part = RES_SMALL.get(value) if group in SMALL else None
        self.row('R', 'Device:R', value, a, b, *(part or RES[value]), dnp)

    def c(self, value, a, b='GND', dnp=False):
        part = CAP_SMALL.get(value) if group in SMALL else None
        self.row('C', 'Device:C', value, a, b, *(part or CAP[value]), dnp)

    def bead(self, a, b, big=True):
        self.row('FB', 'Device:FerriteBead', 'GZ2012D601TF' if big else 'BLM18PG121SN1D', a, b,
                 BEAD0805 if big else BEAD0603, 'C1017' if big else 'C14709')

    def fuse(self, value, a, b, lcsc):
        self.row('F', 'Device:Polyfuse', value, a, b, FUSE, lcsc)

    def probe(self, net):
        """A test pad: a plated 1 mm hole, for a probe's tip or hook or a wire."""
        place(ref('TP'), 'Connector:TestPoint', net.lstrip('+'), self.x, self.y, {'1': net},
              'TestPoint:TestPoint_THTPad_D2.0mm_Drill1.0mm', bom=False)
        self.y += 7.62

    def flag(self, net):
        place(ref('#FLG'), 'power:PWR_FLAG', 'PWR_FLAG', self.x, self.y, {'1': net}, rot=0)
        self.y += 7.62


# =============================================================================
# THE CIRCUIT
# =============================================================================

W = 88.9  # a column of rows
SPARE_X, SPARE_Y = 420, 200  # an empty part of the sheet, for the late additions

# --- FPGA: pins as board/fructus.pcf ------------------------------------------------
fpga = {
    '1': '+3V3', '22': '+3V3', '33': '+3V3', '5': '+1V2', '30': '+1V2', '29': 'VCCPLL',
    '24': 'VPP', '49': 'GND', '7': 'CDONE', '8': 'CRESET_N',
    '14': 'FLASH_DI', '15': 'FLASH_CLK', '16': 'FLASH_CS_N', '17': 'FLASH_DO', '20': 'CLK_FPGA',
    '25': 'red2', '26': 'red1', '27': 'red0', '47': 'green2', '48': 'green1', '4': 'green0',
    '44': 'blue2', '45': 'blue1', '46': 'blue0', '28': 'hsync_n', '10': 'vsync_n',
    # HDMI, tools/fpga-hdmi.pcf: a bitstream drives these or VGA's, never both.
    # Each pair is package neighbours; all eight are on the die's top edge.
    # In capitals, unlike the pcf's names: KiCad (and pcb-maker) take a
    # pair's nets as one only by _P and _N.
    # Lane by lane in the socket's order round the package, for traces that
    # don't cross.
    '35': 'TMDS_D0_P', '34': 'TMDS_D0_N', '37': 'TMDS_D1_P', '36': 'TMDS_D1_N',
    '43': 'TMDS_D2_P', '42': 'TMDS_D2_N', '32': 'TMDS_CLK_P', '31': 'TMDS_CLK_N',
    '6': 'din', '9': 'irq', '12': 'uart_rx', '13': 'uart_tx',
    '18': 'usb1_dp', '19': 'usb1_dm', '21': 'usb2_dp', '23': 'usb2_dm',
    '2': 'audio_out', '3': 'amp_sd_n', '38': 'spi_cs0_n', '11': 'spi_cs1_n',
    # The RGB pins, open-drain I/O when the LED drivers are unused.
    '39': 'i2c_sda', '40': 'i2c_scl', '41': 'uart_cts_n',
}
title('FPGA', 20, 20)
place('U1', 'FPGA_Lattice:ICE40UP5K-SG48ITR', 'ICE40UP5K-SG48I', 50, 90, fpga,
      'Package_DFN_QFN:QFN-48-1EP_7x7mm_P0.5mm_EP5.6x5.6mm', 'C2678152', unit_dx=55.88)

# --- FT2232H -------------------------------------------------------------------------
ft = {n: 'GND' for n in '1 5 10 11 13 15 25 35 47 51'.split()}
ft.update({n: 'VCORE' for n in '12 37 49 64'.split()})
ft.update({n: '+3V3' for n in '14 20 31 42 50 56'.split()})
ft.update({'2': 'CLK_FT', '4': 'VPHY', '9': 'VPLL', '6': 'FT_REF', '7': 'USBC_DM', '8': 'USBC_DP',
           '16': 'FT_CLK', '17': 'FT_DO', '18': 'FT_DI', '21': 'FT_CS', '23': 'CDONE', '24': 'CRESET_N',
           '38': 'uart_rx', '39': 'uart_tx', '41': 'uart_cts_n', '61': 'EEDATA', '62': 'EECLK', '63': 'EECS'})
title('USB to flash and serial', 255, 20)
place('U2', 'Interface_USB:FT2232HL', 'FT2232HL', 300, 100, ft, 'Package_QFP:LQFP-64_10x10mm_P0.5mm', 'C27882')

# --- flash and clock -------------------------------------------------------------------
title('Flash', 380, 20)
place('U3', 'Memory_Flash:W25Q32JVSS', 'W25Q32JVSSIM', 410, 45,
      {'1': 'FLASH_CS_N', '2': 'FLASH_DO', '3': 'FLASH_WP_N', '4': 'GND', '5': 'FLASH_DI', '6': 'FLASH_CLK',
       '7': 'FLASH_HOLD_N', '8': '+3V3'}, 'Package_SO:SOIC-8_5.3x5.3mm_P1.27mm', 'C6000508')
title('12 MHz clock', 380, 75)
place('U4', 'fructus:XLH736012', 'XLH736012.000000I', 410, 90,
      {'1': '+3V3', '3': 'GND', '4': 'CLK', '6': '+3V3'},
      'Oscillator:Oscillator_SMD_IDT_JU6-6_7.0x5.0mm_P2.54mm', 'C1988108')
title('Unfitted: FT2232H EEPROM', 380, 115)
place('U5', 'Memory_EEPROM:93LCxxB', '93LC56B', 410, 135,
      {'1': 'EECS', '2': 'EECLK', '3': 'EEDATA', '4': 'EEPROM_DO', '5': 'GND', '8': '+3V3'},
      'Package_SO:SOIC-8_3.9x4.9mm_P1.27mm', dnp=True)

# --- rows ------------------------------------------------------------------------------
x, y = 500, 20
c = Column(x, y, 'Power input')
c.fuse('SMD1812P110TF', 'VBUS_IN', '+5V', 'C3102')
c.r('5.1k', 'USBC_CC1', 'GND')
c.r('5.1k', 'USBC_CC2', 'GND')
c = Column(x, 60, 'Regulators')
c.c('10u 25V', '+5V')
c.c('22u', '3V3_REG')
c.c('4.7u', '+5V')
c.c('4.7u', '1V2_REG')
c.bead('+5V', '5V_A')
c.c('10u 25V', '5V_A')
c.c('22u', 'A3V3')
c.c('0.1u', 'A3V3')
c = Column(x, 135, 'FPGA supplies')
c.row('D', 'Device:D', '1N4148W', 'VPP', '+3V3', 'Diode_SMD:D_SOD-123', 'C81598')
c.c('4.7u', 'VPP')
c.r('100', '+1V2', 'VCCPLL')
c.c('0.1u', 'VCCPLL')
c.c('4.7u', 'VCCPLL')
for n in ('+1V2', '+1V2', '+3V3', '+3V3', '+3V3'):
    c.c('0.1u', n)
c.c('4.7u', '+3V3')
c = Column(x, 240, 'FT2232H supplies')
c.bead('+3V3', 'VPHY')
c.c('4.7u', 'VPHY')
c.c('0.1u', 'VPHY')
c.bead('+3V3', 'VPLL')
c.c('4.7u', 'VPLL')
c.c('0.1u', 'VPLL')
for n in 4 * ['+3V3'] + 3 * ['VCORE'] + ['+3V3']:
    c.c('0.1u', n)
c.c('4.7u', 'VCORE')
c.c('4.7u', '+3V3')
c.r('12k', 'FT_REF', 'GND')

x += W
c = Column(x, 20, 'Flash and FT2232H')
c.r('1k', 'FT_CLK', 'FLASH_CLK')
c.r('1k', 'FT_DO', 'FLASH_DI')
c.r('1k', 'FT_DI', 'FLASH_DO')
c.r('1k', 'FT_CS', 'FLASH_CS_N')
c.r('10k', '+3V3', 'FLASH_CS_N')
c.r('10k', '+3V3', 'FLASH_CLK')
c.r('10k', '+3V3', 'FLASH_WP_N')
c.r('10k', '+3V3', 'FLASH_HOLD_N')
c.c('0.1u', '+3V3')
c.r('10k', '+3V3', 'CRESET_N')
# Channel B's CTS#, from pin 41, which is open drain: let go, the host waits,
# as it does while the FPGA is unconfigured.
c.r('10k', '+3V3', 'uart_cts_n')
c = Column(x, 115, 'Clock')
c.r('33', 'CLK', 'CLK_FT')
c.r('33', 'CLK', 'CLK_FPGA')
c.c('0.1u', '+3V3')
c = Column(x, 155, 'Status')
c.r('2.2k', '+3V3', 'CDONE')
c.r('1k', 'CDONE', 'LED_DONE')
c.row('D', 'Device:LED', 'KT-0603R', 'GND', 'LED_DONE', LED0603, 'C2286')
c.r('1k', '+3V3', 'LED_PWR')
c.row('D', 'Device:LED', 'KT-0805Y', 'GND', 'LED_PWR', 'LED_SMD:LED_0805_2012Metric', 'C2296')
# Soft boot, din: the system reloads its memory from the flash and restarts,
# in whichever bitstream is running.  Hard boot, CRESET_N: the FPGA
# reconfigures from the flash's power-on image, the chooser.  The 1k is for
# when the FT2232H is driving CRESET_N high while programming.
c = Column(x, 200, 'Soft and hard boot')
c.row('SW', 'Switch:SW_Push', 'TS-1187A-B-A-B', '+3V3', 'din',
      'Button_Switch_SMD:SW_Push_1P1T_XKB_TS-1187A', 'C318884')
c.r('10k', 'din', 'GND')
c.row('SW', 'Switch:SW_Push', 'TS-1187A-B-A-B', 'HARD_BOOT', 'GND',
      'Button_Switch_SMD:SW_Push_1P1T_XKB_TS-1187A', 'C318884')
c.r('1k', 'HARD_BOOT', 'CRESET_N')
ref('R')  # R22, irq's pull-down, is gone; the others keep their numbers
c = Column(x, 250, 'Unfitted: EEPROM parts')
c.r('2k', 'EEDATA', 'EEPROM_DO', dnp=True)
c.r('10k', '+3V3', 'EEDATA', dnp=True)

x += W
c = Column(x, 20, 'VGA')
# The DAC, docs/vga.md: every channel 6 levels, its pins weighted 2 2 1:
# 680, 680 and 1.36k, the last two 680s in series, so the ratio is exactly
# 2 and the steps even.  All three high is 0.713 V into 75 ohms, 2% over the
# 0.7 V of 698/1.4k; one basic value, four parts a channel.
for colour, net in (('red', 'VGA_R'), ('green', 'VGA_G'), ('blue', 'VGA_B')):
    c.r('680', f'{colour}2', net)
    c.r('680', f'{colour}1', net)
    c.r('680', f'{colour}0', f'{colour.upper()}0_M')
    c.r('680', f'{colour.upper()}0_M', net)
c.r('100', 'hsync_n', 'VGA_HS')
c.r('100', 'vsync_n', 'VGA_VS')
# 100 uF on each port's 5 V, after its fuse, carries the surge of a device
# plugged in: USB asks a host for 120 uF, and this is the audio output's part.
c = Column(x, 170, 'USB-A ports')
for p, pre in [(1, 'USB1'), (2, 'USB2')]:
    c.fuse('SMD1812P050TF', '+5V', f'{pre}_VBUS', 'C12558')
    c.row('C', 'Device:C_Polarized', '100u 16V', f'{pre}_VBUS', 'GND', CP63, 'C970684')
    c.c('0.1u', f'{pre}_VBUS')
    c.r('22', f'{pre}_CONN_DP', f'usb{p}_dp')
    c.r('22', f'{pre}_CONN_DM', f'usb{p}_dm')
    c.r('15k', f'{pre}_CONN_DP', 'GND')
    c.r('15k', f'{pre}_CONN_DM', 'GND')
c = Column(x, 290, 'Audio: filter')
c.r('33', 'AUD_BUF', 'AUD_A')
c.r('22k', 'AUD_A', 'AUD_FILT')
c.r('8.2k', 'AUD_FILT', 'GND')
c.c('2.2n C0G', 'AUD_FILT')
c.c('1u', 'AUD_FILT', 'AUD_BIAS')
c.r('100k', 'AUD_BIAS', 'VMID')
c.r('100k', 'A3V3', 'VMID')
c.r('100k', 'VMID', 'GND')
c.c('10u', 'VMID')
c.r('0', 'AUD_BIAS', 'OP_IN')
c.c('1n', 'OP_IN', dnp=True)
c.c('0.1u', 'A3V3')
c.c('0.1u', 'A3V3')

x += W
c = Column(x, 20, 'Audio: output')
for s in ('TIP', 'RING'):
    c.r('33', 'OP_OUT', f'{s}_P')
    c.row('C', 'Device:C_Polarized', '100u 16V', f'{s}_P', s, CP63, 'C970684')
    c.r('10k', s, 'GND')
    # ESD at the jack, the connector plugged blind: bidirectional, as the
    # signal swings either side of 0 V past the capacitor; 5 V standoff
    c.row('D', 'Device:D_TVS', 'PESD5V0S1BA', s, 'GND', 'Diode_SMD:D_SOD-323', 'C19224')
c = Column(x, 95, 'Audio: amp')
c.r('100k', 'JACK_SW', 'GND')
c.c('0.22u', 'JACK_SW', 'AMP_A')
c.r('18k', 'AMP_A', 'AMP_INP')
c.c('0.22u', 'GND', 'AMP_B')
c.r('18k', 'AMP_B', 'AMP_INN')
c.r('2.2k', 'amp_sd_n', 'GND')
c.bead('+5V', 'AMP_VDD', big=False)
c.c('1u', 'AMP_VDD')
c.c('10u 25V', 'AMP_VDD')
c.bead('AMP_OUTP', 'SPK_P', big=False)
c.bead('AMP_OUTN', 'SPK_N', big=False)
c.c('220p', 'SPK_P')
c.c('220p', 'SPK_N')
c = Column(x, 210, 'Power flags, for the rule check')
for n in ('VBUS_IN', '+5V', '5V_A', 'GND', 'VPP', 'VPHY', 'VPLL', 'USB1_VBUS', 'USB2_VBUS', 'AMP_VDD', 'HDMI_5V'):
    c.flag(n)
# HDMI, docs/vga.md: each TMDS line is an FPGA pin through 270 ohms, a
# starting point, into the sink's 50 ohms to 3.3 V.  The resistors belong at
# the FPGA.  +5V through a Schottky, so a monitor can't feed the board; DDC,
# CEC and hot plug detect are not connected, as there are no pins for them:
# pin 41, which had hot plug, is the serial line's CTS#.
c = Column(x, c.y + 10, 'HDMI')
# In the socket's pin order, which is the order of the board's row of them
# (gen-pcb.py's series_row()): their references read along it, under one label.
for n in ('D2_P', 'D2_N', 'D1_P', 'D1_N', 'D0_P', 'D0_N', 'CLK_P', 'CLK_N'):
    c.r('270', f'TMDS_{n}', f'HDMI_{n}')
c.row('D', 'Device:D_Schottky', 'B5819W', 'HDMI_5V', '+5V', 'Diode_SMD:D_SOD-123', 'C8598')
# The SPI header, rtl/spi.sv: a Pmod socket, Digilent's extended SPI pinout,
# on the flash's clock and data.  270 ohms in every line but the clock, near
# Digilent's 200 for their own hosts (interface spec 1.3.1, section 2): it
# limits the current into a short or a clash at the socket.  In the lines out
# it sits at the junction, so the header's wiring is a damped stub on the
# flash's; in MISO, a header device that drives it when it shouldn't loses to
# the flash.  The clock has 47: a module with three chips on it, as the QSPI
# Pmod with a flash and two PSRAMs, is some 33 pF, and through 270 its edges
# would take 20 ns, all of a half cycle.  So a short on the header's clock can
# stop the flash, and the board's boot, where one on the other lines should
# not.  The selects are held high while the FPGA is unconfigured, so
# nothing on the header answers while the flash is programmed or read.
c = Column(x - 2 * W, 280, 'SPI header')
c.r('47', 'FLASH_CLK', 'HDR_SCK')
c.r('270', 'FLASH_DI', 'HDR_MOSI')
c.r('270', 'HDR_MISO', 'FLASH_DO')
c.r('270', 'spi_cs0_n', 'HDR_CS0_N')
c.r('270', 'spi_cs1_n', 'HDR_CS1_N')
c.r('10k', '+3V3', 'spi_cs0_n')
c.r('10k', '+3V3', 'spi_cs1_n')
c.c('0.1u', '+3V3')
# I2C on a Qwiic / STEMMA QT socket: pins 39 and 40 are open-drain, so the
# bus's own pull-ups make its highs.
c.r('2.2k', '+3V3', 'i2c_sda')
c.r('2.2k', '+3V3', 'i2c_scl')
# For diagnosing a dead board.  Each regulator feeds its rail through a 0 ohm
# link: take the link off and a short shows on one side of it, the regulator's
# or the load's, and an ammeter across its pads reads the rail's current.
# Last of the resistors, so the others keep their numbers.
c = Column(SPARE_X, SPARE_Y, 'Supply links')
c.r('0', '3V3_REG', '+3V3')
c.r('0', '1V2_REG', '+1V2')
# Test pads, plated holes with no part in them, each with a ground beside it
# for a scope probe's short ground lead: the FPGA's core supply, which only
# its capacitors on the back reach otherwise, and the 12 MHz both chips run on.
c = Column(SPARE_X, c.y + 10, 'Test pads: 1.2 V')
c.probe('+1V2')
c.probe('GND')
c = Column(SPARE_X, c.y + 10, 'Test pads: clock')
c.probe('CLK')
c.probe('GND')
# The audio rail's AMS1117 regulates only above 10 mA (its sheet's note 5);
# the buffer and op-amp draw a milliamp or two, so this load makes up the rest:
# 12 mA, 40 mW.  RUN-SIZE.md.
c = Column(SPARE_X, c.y + 10, 'Audio rail load')
c.r('270', 'A3V3', 'GND')
# The boot buttons on riser pins, for a case's own buttons: pins 1-2 are soft
# boot, 3-4 hard boot.  Pin 1 is 3.3 V through 1k, so a wire to the case
# shorted to ground costs 3 mA, not the rail; pressed, din sees 3.0 V.  The
# same header as J9, so no new part in the order.
c = Column(SPARE_X, c.y + 10, 'Boot buttons for a case')
c.r('1k', '+3V3', 'SOFT_BOOT_V')
# The SPI header's other pins.  On the QSPI Pmod 7 and 8 are the memories'
# third and fourth data lines, and to a flash not set to quad mode, as a
# W25Q128JV-IM comes, the fourth is /HOLD: left floating it could stop the
# flash in the middle of a read, so both are held high.  Digilent has an
# interrupt and a reset on them, which rest high as well.
#
# The irq pin, an ordinary I/O, goes to pin 7, Digilent's interrupt, and to
# pin 10, a third chip select, which is the QSPI Pmod's second PSRAM: the
# bitstream says which it is.  As a chip select it moves that module's third
# data line too, which its memories don't read in single-bit mode (the flash's
# is /WP, for its status registers only).  The resistors limit the current
# should a module drive both.  Pin 7's pull-up holds all of it high, the chip
# select off, while the FPGA is unconfigured.
c = Column(SPARE_X, c.y + 10, 'SPI header: pins 7, 8 and 10')
c.r('10k', '+3V3', 'HDR_IO2')
c.r('10k', '+3V3', 'HDR_IO3')
c.r('270', 'irq', 'HDR_IO2')
c.r('270', 'irq', 'HDR_CS2_N')

# --- regulators, ESD, audio ICs, connectors -------------------------------------------
group = ''  # placed one by one in the layout
x, dy = 50, 345
title('Regulators', x - 15, dy + 20)
reg = 'Regulator_Linear:AP2127K-'
# The 3.3 V rails on AMS1117s, a JLC basic part: the main rail's 0.3 W
# (1.7 V across, about 170 mA, most of it the FT2232H's) would heat an
# SOT-23-5 by about 75 C, the SOT-223's tab by a third of that.  The audio
# rail's is the same part only to spare the AP2127K-3.3's extended-part fee:
# RUN-SIZE.md.  Each wants 22 uF on its output.
AMS = ('Regulator_Linear:AMS1117-3.3', 'AMS1117-3.3')
SOT223 = 'Package_TO_SOT_SMD:SOT-223-3_TabPin2'
place('U6', *AMS, x, dy + 40, {'1': 'GND', '2': '3V3_REG', '3': '+5V'}, SOT223, 'C6186')
place('U7', reg + '1.2', 'AP2127K-1.2TRG1', x, dy + 65, {'1': '+5V', '2': 'GND', '3': '+5V', '5': '1V2_REG'}, SOT235, 'C151376')
place('U8', *AMS, x, dy + 90, {'1': 'GND', '2': 'A3V3', '3': '5V_A'}, SOT223, 'C6186')
x += 75
title('USB ESD', x - 15, dy + 20)
esd = 'Power_Protection:USBLC6-2SC6'
for k, (u, p, v) in enumerate([('U9', 'USBC', 'VBUS_IN'), ('U10', 'USB1_CONN', 'USB1_VBUS'), ('U11', 'USB2_CONN', 'USB2_VBUS')]):
    place(u, esd, 'USBLC6-2SC6', x, dy + 40 + k * 30,
          {'1': p + '_DP', '6': p + '_DP', '3': p + '_DM', '4': p + '_DM', '2': 'GND', '5': v}, SOT236, 'C7519')
x += 75
title('Audio', x - 15, dy + 20)
place('U12', '74xGxx:74LVC1G34', '74LVC1G34GW', x, dy + 40,
      {'2': 'audio_out', '3': 'GND', '4': 'AUD_BUF', '5': 'A3V3'}, SC70, 'C52140426')
place('U13', 'Amplifier_Operational:TLV9061xDCK', 'TLV9061IDCKR', x, dy + 75,
      {'1': 'OP_IN', '2': 'GND', '3': 'OP_OUT', '4': 'OP_OUT', '5': 'A3V3'}, SC70, 'C398357')
place('U14', 'Amplifier_Audio:PAM8302AAS', 'PAM8302AASCR', x, dy + 110,
      {'1': 'amp_sd_n', '3': 'AMP_INP', '4': 'AMP_INN', '5': 'AMP_OUTP', '6': 'AMP_VDD', '7': 'GND', '8': 'AMP_OUTN'},
      'Package_SO:MSOP-8_3x3mm_P0.65mm', 'C113367')

x += 95
title('Connectors', x - 15, dy + 20)
place('J1', 'Connector:USB_C_Receptacle_USB2.0_16P', 'TYPE-C-31-M-12', x, dy + 55,
      {'A1': 'GND', 'A12': 'GND', 'B1': 'GND', 'B12': 'GND', 'S1': 'GND',
       'A4': 'VBUS_IN', 'A9': 'VBUS_IN', 'B4': 'VBUS_IN', 'B9': 'VBUS_IN',
       'A5': 'USBC_CC1', 'B5': 'USBC_CC2', 'A6': 'USBC_DP', 'B6': 'USBC_DP', 'A7': 'USBC_DM', 'B7': 'USBC_DM'},
      'Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12', 'C165948')
place('J2', 'Connector:USB_A_Stacked', 'UJ2-ADH-1-TH', x + 95, dy + 55,
      {'1': 'USB1_VBUS', '2': 'USB1_CONN_DM', '3': 'USB1_CONN_DP', '4': 'GND',
       '5': 'USB2_VBUS', '6': 'USB2_CONN_DM', '7': 'USB2_CONN_DP', '8': 'GND', '9': 'GND'},
      'Connector_USB:USB_A_CUI_UJ2-ADH-TH_Horizontal_Stacked', 'C3197848')
place('J3', 'Connector:DE15_Socket_HighDensity_MountingHoles', 'DS1038-15FBNSiA74-0CC', x + 190, dy + 55,
      {'1': 'VGA_R', '2': 'VGA_G', '3': 'VGA_B', '13': 'VGA_HS', '14': 'VGA_VS',
       '5': 'GND', '6': 'GND', '7': 'GND', '8': 'GND', '10': 'GND', '0': 'GND'},
      'fructus:DSUB-15-HD_Socket_Horizontal_CONNFLY_DS1038-15FBNSiA74', 'C75754')
# The jack's tip rests on its tip switch, TN, while nothing is plugged in: so
# the amp's feed, JACK_SW, comes from TIP through it, and a plug breaks it.
place('J4', 'Connector_Audio:AudioJack3_SwitchTR', 'SJ1-3525N', x + 285, dy + 45,
      {'S': 'GND', 'T': 'TIP', 'R': 'RING', 'TN': 'JACK_SW'},
      'fructus:Jack_3.5mm_CUI_SJ1-3525N_Horizontal', 'C20182915')
place('J5', 'Connector_Generic_MountingPin:Conn_01x02_MountingPin', 'B2B-PH-SM4-TB', x + 285, dy + 80,
      {'1': 'SPK_P', '2': 'SPK_N', 'MP': 'GND'},
      'Connector_JST:JST_PH_B2B-PH-SM4-TB_1x02-1MP_P2.00mm_Vertical', 'C160352')
# Pmod numbering, Digilent's interface spec 1.3.1, figure 5: 1-6 the upper row,
# 7-12 the lower, and looking into the host's socket pin 1 is at the right.
# In KiCad's horizontal socket the odd pads are the upper row (the lower row's
# pads are next to the body), but pad 1 is at the left looking in: so pin n is
# pad 13 - 2n for n <= 6, pad 26 - 2n above.
pmod = {1: 'HDR_CS0_N', 2: 'HDR_MOSI', 3: 'HDR_MISO', 4: 'HDR_SCK', 5: 'GND', 6: '+3V3',
        7: 'HDR_IO2', 8: 'HDR_IO3', 9: 'HDR_CS1_N',
        10: 'HDR_CS2_N', 11: 'GND', 12: '+3V3'}
place('J7', 'Connector_Generic:Conn_02x06_Odd_Even', 'Pmod SPI', x + 400, dy + 130,
      {str(13 - 2 * n if n <= 6 else 26 - 2 * n): v for n, v in pmod.items()},
      'Connector_PinSocket_2.54mm:PinSocket_2x06_P2.54mm_Horizontal', 'C2936003')
place('J6', 'Connector:HDMI_A', '10029449-001RLF', x + 400, dy + 60,
      {'1': 'HDMI_D2_P', '3': 'HDMI_D2_N', '4': 'HDMI_D1_P', '6': 'HDMI_D1_N',
       '7': 'HDMI_D0_P', '9': 'HDMI_D0_N', '10': 'HDMI_CLK_P', '12': 'HDMI_CLK_N',
       '2': 'GND', '5': 'GND', '8': 'GND', '11': 'GND', '17': 'GND', 'SH': 'GND', '18': 'HDMI_5V'},
      'Connector_Video:HDMI_A_Amphenol_10029449-x01xLF_Horizontal', 'C428493')
place('J8', 'Connector_Generic_MountingPin:Conn_01x04_MountingPin', 'Qwiic', x + 400, dy + 175,
      {'1': 'GND', '2': '+3V3', '3': 'i2c_sda', '4': 'i2c_scl', 'MP': 'GND'},
      'Connector_JST:JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal', 'C160404')
# Power for jumper wires: a plain 2.54 mm header with 5 V (after the USB-C
# polyfuse), 3.3 V and two grounds.  3.3 V is U6's, which also feeds the
# FT2232H, the flash and the FPGA's I/O: a sensor's worth, not a motor's.
place('J9', 'Connector_Generic:Conn_01x04', 'Power', x + 400, dy + 200,
      {'1': '+5V', '2': '+3V3', '3': 'GND', '4': 'GND'},
      'Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical', 'C2691448')
place('J10', 'Connector_Generic:Conn_01x04', 'Boot', x + 400, dy + 225,
      {'1': 'SOFT_BOOT_V', '2': 'din', '3': 'HARD_BOOT', '4': 'GND'},
      'Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical', 'C2691448')

# --- write ---------------------------------------------------------------------------
out = ['(kicad_sch (version 20250114) (generator "gen-schematic") (generator_version "9.0") '
       f'(uuid "{ROOT}") (paper "A1") (lib_symbols']
out += [dump(e) for e, _ in wanted.values()]
out.append(')')
out += items + instances
out.append('(sheet_instances (path "/" (page "1"))) (embedded_fonts no))')
with open(f'{HERE}/fructus.kicad_sch', 'w', encoding='utf-8') as f:
    f.write('\n'.join(out) + '\n')

# --- JLC's BOM: one row per part, fitted parts only ---------------------------------
# JLC's assembly reads the columns by name and matches parts by "JLCPCB Part #".
missing = [r for r, v, fp, lcsc, dnp, *_ in parts if not dnp and not lcsc]
assert not missing, f'fitted parts with no LCSC number: {missing}'


def natural(ref):
    m = re.match(r'([A-Z]+)(\d+)', ref)
    return m.group(1), int(m.group(2))


# One line a part number: JLC matches a part to only one line, and leaves
# any other line with the same number (J9 and J10, say) unmatched.
groups = {}
for r, v, fp, lcsc, dnp, *_ in parts:
    if not dnp:
        g = groups.setdefault((fp.split(':')[-1], lcsc), ([], []))
        g[0].append(r)
        if v not in g[1]:
            g[1].append(v)
rows = sorted(groups.items(), key=lambda kv: natural(min(kv[1][0], key=natural)))
with open(f'{HERE}/jlc/fructus-jlc-bom.csv', 'w', encoding='utf-8', newline='') as f:
    w = csv.writer(f)
    w.writerow(['Comment', 'Designator', 'Footprint', 'JLCPCB Part #'])
    for (fp, lcsc), (refs, values) in rows:
        w.writerow(['/'.join(values), ','.join(sorted(refs, key=natural)), fp, lcsc])

# --- BOM.md: the same, to read, with links -------------------------------------------
KINDS = {'Device:R': 'resistor', 'Device:C': 'capacitor', 'Device:C_Polarized': 'electrolytic capacitor',
         'Device:LED': 'LED', 'Device:D': 'diode', 'Device:D_Schottky': 'Schottky diode',
         'Device:D_TVS': 'TVS diode', 'Device:L': 'inductor', 'Device:FerriteBead': 'ferrite bead',
         'Device:Polyfuse': 'polyfuse', 'Device:Fuse': 'fuse'}


def kind(lib_id):
    return KINDS.get(lib_id) or lib_id.split(':')[-1].replace('_', ' ')


def table(fitted):
    """Markdown rows: one per part, as in the CSV."""
    groups = {}
    for r, v, fp, lcsc, dnp, lib_id, grp in parts:
        if dnp != fitted:
            e = groups.setdefault((v, fp.split(':')[-1], lcsc, kind(lib_id)), ([], []))
            e[0].append(r)
            if grp and grp not in e[1]:
                e[1].append(grp)
    out = ['| qty | value | part | references | footprint | for | LCSC | JLC |',
           '|---:|---|---|---|---|---|---|---|']
    for (v, fp, lcsc, k), (refs, grps) in sorted(groups.items(),
                                                 key=lambda kv: natural(min(kv[1][0], key=natural))):
        refs = sorted(refs, key=natural)
        links = ((f'[{lcsc}](https://www.lcsc.com/product-detail/{lcsc}.html)',
                  f'[part](https://jlcpcb.com/partdetail/{lcsc})') if lcsc else ('-', '-'))
        out.append(f'| {len(refs)} | {v} | {k} | {", ".join(refs)} | {fp} | {"; ".join(grps)} '
                   f'| {links[0]} | {links[1]} |')
    return out, sum(len(refs) for refs, _ in groups.values()), len(groups)


fitted, n, kinds = table(True)
unfitted, m, _ = table(False)
with open(f'{HERE}/BOM.md', 'w', encoding='utf-8') as f:
    f.write('\n'.join([
        '# Fructus Model A: bill of materials',
        '',
        'Written by `gen-schematic.py`, from the schematic it writes: edit the',
        'script, not this file.  JLC assembles from `jlc/fructus-jlc-bom.csv`, the same',
        'parts.  LCSC is the parts\' shop; JLC\'s page says whether a part is a basic',
        'one (no loading fee) or extended.',
        '',
        f'## Fitted: {n} parts of {kinds} kinds',
        '',
        *fitted,
        '',
        f'## Not fitted: {m} parts',
        '',
        'Footprints on the board, left off by JLC: options.',
        '',
        *unfitted,
        '']))
