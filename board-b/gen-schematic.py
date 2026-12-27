#!/usr/bin/env python3
# =============================================================================
# gen-schematic.py - writes board-b/fructus-b.kicad_sch from the table below
# =============================================================================
#
#   python3 board-b/gen-schematic.py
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
#
# Model B: a copy of the Model A's, cut down.  No VGA, audio, speaker, boot
# switches, I2C socket or FT2232H, so no console: the USB-C socket's data lines
# go to the FPGA, for a USB bootloader in the chooser bitstream.  The flash is
# written in place with a SOIC-8 test clip, the FPGA held in reset by a jumper
# on J10's hard boot pins.
# The parts that stay keep their Model A references, so there are gaps.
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
        lines.append(f'(instances (project "fructus-b" (path "/{ROOT}" (reference "{ref}") (unit {unit})))))')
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
    '1.2k': (R0603, 'C22765'), '1.5k': (R0603, 'C22843'), '2k': (R0603, 'C22975'), '2.2k': (R0603, 'C4190'),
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
SMALL = {'FPGA supplies', 'Flash', 'HDMI'}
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

    def gone(self, pre, n=1):
        """Model A's parts that Model B hasn't: their references stay unused."""
        for _ in range(n):
            ref(pre)

    def flag(self, net):
        place(ref('#FLG'), 'power:PWR_FLAG', 'PWR_FLAG', self.x, self.y, {'1': net}, rot=0)
        self.y += 7.62


# =============================================================================
# THE CIRCUIT
# =============================================================================

W = 88.9  # a column of rows
SPARE_X, SPARE_Y = 420, 200  # an empty part of the sheet, for the late additions

# --- FPGA: pins as board/fructus.pcf, the Model A board's ------------------------------------------------
fpga = {
    '1': '+3V3', '22': '+3V3', '33': '+3V3', '5': '+1V2', '30': '+1V2', '29': 'VCCPLL',
    '24': 'VPP', '49': 'GND', '7': 'CDONE', '8': 'CRESET_N',
    '14': 'FLASH_DI', '15': 'FLASH_CLK', '16': 'FLASH_CS_N', '17': 'FLASH_DO', '20': 'CLK_FPGA',
    # HDMI, tools/fpga-hdmi.pcf.
    # Each pair is package neighbours; all eight are on the die's top edge.
    # In capitals, unlike the pcf's names: KiCad (and pcb-maker) take a
    # pair's nets as one only by _P and _N.
    # Lane by lane in the socket's order round the package, for traces that
    # don't cross.
    '35': 'TMDS_D0_P', '34': 'TMDS_D0_N', '37': 'TMDS_D1_P', '36': 'TMDS_D1_N',
    '43': 'TMDS_D2_P', '42': 'TMDS_D2_N', '32': 'TMDS_CLK_P', '31': 'TMDS_CLK_N',
    '6': 'din', '9': 'irq',
    '18': 'usb1_dp', '19': 'usb1_dm', '21': 'usb2_dp', '23': 'usb2_dm',
    # The SPI header, with a bus of its own: 'SPI header' below.  25-28 face
    # the socket, in its rows' order.  The irq pin is also the third data line.
    '28': 'spi_mosi', '27': 'spi_io3', '26': 'spi_miso', '25': 'spi_sck',
    '38': 'spi_cs0_n', '11': 'spi_cs1_n', '4': 'spi_cs2_n',
    # The USB-C socket's data, for the bootloader: Model A's serial pins, on
    # the side the socket is.  Pin 10 pulls D+ up, so the bootloader says when
    # the board joins the bus.
    '12': 'usbd_dp', '13': 'usbd_dm', '10': 'usbd_pu',
    # J11's jumpers, read by software: 'Jumpers' below.
    '2': 'slot0_wr_n', '3': 'updater_n',
}
title('FPGA', 20, 20)
place('U1', 'FPGA_Lattice:ICE40UP5K-SG48ITR', 'ICE40UP5K-SG48I', 50, 90, fpga,
      'Package_DFN_QFN:QFN-48-1EP_7x7mm_P0.5mm_EP5.6x5.6mm', 'C2678152', unit_dx=55.88)

# --- flash and clock -------------------------------------------------------------------
title('Flash', 380, 20)
# 16 MB, where Model A has the 4 MB W25Q32JV: a JLC basic part, so it costs
# less, and has no loading fee.
place('U3', 'Memory_Flash:W25Q128JVS', 'W25Q128JVSIQ', 410, 45,
      {'1': 'FLASH_CS_N', '2': 'FLASH_DO', '3': 'FLASH_WP_N', '4': 'GND', '5': 'FLASH_DI', '6': 'FLASH_CLK',
       '7': 'FLASH_HOLD_N', '8': '+3V3'}, 'Package_SO:SOIC-8_5.3x5.3mm_P1.27mm', 'C97521')
title('12 MHz clock', 380, 75)
place('U4', 'fructus:XLH736012', 'XLH736012.000000I', 410, 90,
      {'1': '+3V3', '3': 'GND', '4': 'CLK', '6': '+3V3'},
      'Oscillator:Oscillator_SMD_IDT_JU6-6_7.0x5.0mm_P2.54mm', 'C1988108')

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
c.gone('FB')  # the audio rail's bead and capacitors
c.gone('C', 3)
c = Column(x, 135, 'FPGA supplies')
c.row('D', 'Device:D', '1N4148W', 'VPP', '+3V3', 'Diode_SMD:D_SOD-123', 'C81598')
c.c('4.7u', 'VPP')
c.r('100', '+1V2', 'VCCPLL')
c.c('0.1u', 'VCCPLL')
c.c('4.7u', 'VCCPLL')
for n in ('+1V2', '+1V2', '+3V3', '+3V3', '+3V3'):
    c.c('0.1u', n)
c.c('4.7u', '+3V3')
c.gone('FB')  # Model A's FT2232H supplies
c.gone('C', 2)
c.gone('FB')
c.gone('C', 10)
c.gone('C', 2)
c.gone('R')

x += W
c = Column(x, 20, 'Flash')
c.gone('R', 4)  # Model A's FT2232H's lines into the flash
c.r('10k', '+3V3', 'FLASH_CS_N')
c.r('10k', '+3V3', 'FLASH_CLK')
c.r('10k', '+3V3', 'FLASH_WP_N')
c.r('10k', '+3V3', 'FLASH_HOLD_N')
c.c('0.1u', '+3V3')
c.r('10k', '+3V3', 'CRESET_N')
c.gone('R')  # Model A's CTS# pull-up
c = Column(x, 115, 'Clock')
c.gone('R')  # Model A's clock to the FT2232H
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
# Model B has no buttons, only J10's riser pins for a case's.
c.r('10k', 'din', 'GND')
c.r('1k', 'HARD_BOOT', 'CRESET_N')
ref('R')  # R22, irq's pull-down, is gone; the others keep their numbers
c.gone('R', 2)  # Model A's unfitted EEPROM parts

x += W
c.gone('R', 14)  # Model A's VGA
# 100 uF on each port's 5 V, after its fuse, carries the surge of a device
# plugged in: USB asks a host for 120 uF, and this is Model A's audio output's part.
c = Column(x, 170, 'USB-A ports')
for p, pre in [(1, 'USB1'), (2, 'USB2')]:
    c.fuse('SMD1812P050TF', '+5V', f'{pre}_VBUS', 'C12558')
    c.row('C', 'Device:C_Polarized', '100u 16V', f'{pre}_VBUS', 'GND', CP63, 'C970684')
    c.c('0.1u', f'{pre}_VBUS')
    c.r('22', f'{pre}_CONN_DP', f'usb{p}_dp')
    c.r('22', f'{pre}_CONN_DM', f'usb{p}_dm')
    c.r('15k', f'{pre}_CONN_DP', 'GND')
    c.r('15k', f'{pre}_CONN_DM', 'GND')

x += W
# Model A's audio: filter, output and amp
c.gone('R', 7)
c.gone('C', 6)
c.gone('R', 4)
c.gone('C', 2)
c.gone('D', 2)
c.gone('R', 4)
c.gone('C', 6)
c.gone('FB', 3)
c = Column(x, 210, 'Power flags, for the rule check')
for n in ('VBUS_IN', '+5V', 'GND', 'VPP', 'USB1_VBUS', 'USB2_VBUS', 'HDMI_5V'):
    c.flag(n)
# HDMI, docs/vga.md: each TMDS line is an FPGA pin through 270 ohms, a
# starting point, into the sink's 50 ohms to 3.3 V.  The resistors belong at
# the FPGA.  +5V through a Schottky, so a monitor can't feed the board; DDC,
# CEC and hot plug detect are not connected, as there are no pins for them:
# pin 41, which had hot plug, was Model A's serial line's CTS#.
c = Column(x, c.y + 10, 'HDMI')
# In the socket's pin order, which is the order of the board's row of them
# (gen-pcb.py's series_row()): their references read along it, under one label.
for n in ('D2_P', 'D2_N', 'D1_P', 'D1_N', 'D0_P', 'D0_N', 'CLK_P', 'CLK_N'):
    c.r('270', f'TMDS_{n}', f'HDMI_{n}')
c.row('D', 'Device:D_Schottky', 'B5819W', 'HDMI_5V', '+5V', 'Diode_SMD:D_SOD-123', 'C8598')
# The SPI header: a Pmod socket, Digilent's extended SPI pinout, wired for the
# QSPI Pmod (github.com/mole99/qspi-pmod: a 16 MB flash and two 8 MB PSRAMs,
# APS6404L) with all four data lines.  Unlike Model A's it shares nothing with
# the boot flash, so a short on the header can't stop the board's boot, and
# both can be used at once.  A resistor in every line limits the current into
# a short or a clash at the socket.  Digilent has 200 ohms in their own hosts
# (interface spec 1.3.1, section 2), but three chips on a line are some 35 pF,
# whose edges through 270 would take 20 ns, all of a half cycle at 25 MHz: so
# 100 in the data lines, 8 ns, and 47 in the clock.  A select has one chip on
# it and stays at 270.  The selects are held high while the FPGA is
# unconfigured, so nothing on the header answers.
c = Column(x - 2 * W, 280, 'SPI header')
c.r('47', 'spi_sck', 'HDR_SCK')
c.r('100', 'spi_mosi', 'HDR_MOSI')
c.r('100', 'HDR_MISO', 'spi_miso')
c.r('270', 'spi_cs0_n', 'HDR_CS0_N')
c.r('270', 'spi_cs1_n', 'HDR_CS1_N')
c.r('10k', '+3V3', 'spi_cs0_n')
c.r('10k', '+3V3', 'spi_cs1_n')
c.c('0.1u', '+3V3')
c.gone('R', 2)  # Model A's I2C pull-ups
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
c.gone('R')  # Model A's audio rail load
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
# The irq pin, an ordinary I/O, goes to pin 7: Digilent's interrupt, or the
# third data line, as the bitstream has it.  Pin 10 is a third chip select, the
# QSPI Pmod's second PSRAM, on an FPGA pin of its own: on Model A it is the irq
# pin's too, which in four-bit mode would select that PSRAM with data.
c = Column(SPARE_X, c.y + 10, 'SPI header: pins 7, 8 and 10')
c.r('10k', '+3V3', 'HDR_IO2')
c.r('10k', '+3V3', 'HDR_IO3')
c.r('100', 'irq', 'HDR_IO2')
c.r('270', 'spi_cs2_n', 'HDR_CS2_N')
# The USB-C socket's data lines to the FPGA, through 22 ohms as the USB-A
# ports' are, for either end of the cable.  As a device, for a bootloader,
# D+ has its full-speed pull-up from pin 10.  As a host, a third connector
# on usb.sv's engine, the board is powered from J9 and its 5 V reaches the
# socket's VBUS back through F1, which limits it; the 15k pull-downs are a
# host's, as on the USB-A ports, and pin 10 floats.  The CC pins keep their
# 5.1k, a sink's, so the board takes power from USB-C alone: a C-to-A OTG
# adapter works, a C device that waits for a source on CC does not.  Never
# J9's 5 V and a USB-C supply at once: nothing stops them meeting.
c = Column(SPARE_X, c.y + 10, 'USB-C data')
c.r('22', 'USBC_DP', 'usbd_dp')
c.r('22', 'USBC_DM', 'usbd_dm')
c.r('1.5k', 'usbd_pu', 'USBC_DP')
c.r('15k', 'USBC_DP', 'GND')
c.r('15k', 'USBC_DM', 'GND')
# J11's two jumpers, each an FPGA pin to ground, read by software; nothing in
# the hardware acts on them.  Pins 1-2 fitted let the updater write slot 0,
# the chooser's bitstream: without the jumper it refuses, so a lost jumper
# leaves the board safe.  The protection is the updater's own: one with a
# bug could still write slot 0, and the flash's /WP can't lock it: quad mode is
# always on in the W25Q128JVSIQ, where that pin is a data line.  Its pull-up and
# /HOLD's only keep them from floating.  Pins 3-4 fitted make the chooser warm-boot straight into the updater at power-on, for a
# board whose chooser program is broken but its bitstream not.  Each pin has
# a 10k pull-up, so an open jumper reads high, and 1k on its way to the
# header, so a bitstream that drives the pin high into a fitted jumper costs
# 3 mA, as J10's pin 1 does.
c = Column(SPARE_X, c.y + 10, 'Jumpers')
c.r('10k', '+3V3', 'slot0_wr_n')
c.r('1k', 'slot0_wr_n', 'JMP_SLOT0')
c.r('10k', '+3V3', 'updater_n')
c.r('1k', 'updater_n', 'JMP_UPDATER')
# What the header has beyond Model A's, last so the others keep their numbers:
# the fourth data line; the third select held high and the clock low while the
# FPGA is unconfigured, as a PSRAM wants while it powers up; and some bulk for
# three memories.
c = Column(SPARE_X, c.y + 10, 'SPI header: four-bit')
c.r('100', 'spi_io3', 'HDR_IO3')
c.r('10k', '+3V3', 'spi_cs2_n')
c.r('10k', 'spi_sck', 'GND')
c.c('4.7u', '+3V3')

# --- regulators, ESD, audio ICs, connectors -------------------------------------------
group = ''  # placed one by one in the layout
x, dy = 50, 345
title('Regulators', x - 15, dy + 20)
reg = 'Regulator_Linear:AP2127K-'
# The 3.3 V rail on an AMS1117, a JLC basic part: Model A's 0.3 W (1.7 V
# across, about 170 mA, most of it the FT2232H's) would heat an SOT-23-5 by
# about 75 C, the SOT-223's tab by a third of that.  It wants 22 uF on its
# output.
AMS = ('Regulator_Linear:AMS1117-3.3', 'AMS1117-3.3')
SOT223 = 'Package_TO_SOT_SMD:SOT-223-3_TabPin2'
place('U6', *AMS, x, dy + 40, {'1': 'GND', '2': '3V3_REG', '3': '+5V'}, SOT223, 'C6186')
place('U7', reg + '1.2', 'AP2127K-1.2TRG1', x, dy + 65, {'1': '+5V', '2': 'GND', '3': '+5V', '5': '1V2_REG'}, SOT235, 'C151376')
x += 75
title('USB ESD', x - 15, dy + 20)
esd = 'Power_Protection:USBLC6-2SC6'
for k, (u, p, v) in enumerate([('U9', 'USBC', 'VBUS_IN'), ('U10', 'USB1_CONN', 'USB1_VBUS'), ('U11', 'USB2_CONN', 'USB2_VBUS')]):
    place(u, esd, 'USBLC6-2SC6', x, dy + 40 + k * 30,
          {'1': p + '_DP', '6': p + '_DP', '3': p + '_DM', '4': p + '_DM', '2': 'GND', '5': v}, SOT236, 'C7519')
x += 75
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
# Power for jumper wires: a plain 2.54 mm header with 5 V (after the USB-C
# polyfuse), 3.3 V and two grounds.  On Model B also the 5 V input, for the
# USB-C socket as a host: see 'USB-C data'.  3.3 V is U6's, which also feeds the
# flash and the FPGA's I/O: a sensor's worth, not a motor's.
place('J9', 'Connector_Generic:Conn_01x04', 'Power', x + 400, dy + 200,
      {'1': '+5V', '2': '+3V3', '3': 'GND', '4': 'GND'},
      'Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical', 'C2691448')
place('J10', 'Connector_Generic:Conn_01x04', 'Boot', x + 400, dy + 225,
      {'1': 'SOFT_BOOT_V', '2': 'din', '3': 'HARD_BOOT', '4': 'GND'},
      'Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical', 'C2691448')
# The jumpers, 'Jumpers': the same header as J9 and J10, so no new part in
# the order.  1-2 let slot 0 be written, 3-4 start the updater.
place('J11', 'Connector_Generic:Conn_01x04', 'Jumpers', x + 400, dy + 250,
      {'1': 'JMP_SLOT0', '2': 'GND', '3': 'JMP_UPDATER', '4': 'GND'},
      'Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical', 'C2691448')

# --- write ---------------------------------------------------------------------------
out = ['(kicad_sch (version 20250114) (generator "gen-schematic") (generator_version "9.0") '
       f'(uuid "{ROOT}") (paper "A1") (lib_symbols']
out += [dump(e) for e, _ in wanted.values()]
out.append(')')
out += items + instances
out.append('(sheet_instances (path "/" (page "1"))) (embedded_fonts no))')
with open(f'{HERE}/fructus-b.kicad_sch', 'w', encoding='utf-8') as f:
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
with open(f'{HERE}/jlc/fructus-b-jlc-bom.csv', 'w', encoding='utf-8', newline='') as f:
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
        '# Fructus Model B: bill of materials',
        '',
        'Written by `gen-schematic.py`, from the schematic it writes: edit the',
        'script, not this file.  JLC assembles from `jlc/fructus-b-jlc-bom.csv`, the same',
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
