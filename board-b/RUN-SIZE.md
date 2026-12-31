# Decisions made for a small run

The board is made a few at a time by JLC, which charges a loading fee (about
$3 an order) for each different *extended* part, and none for its *basic*
parts.  At a few boards an order that fee outweighs the parts themselves, so
some choices here would come out differently at a larger run.  Each entry:
what we chose, what a larger run would choose instead, and why.

## The 3.3 V rails: linear regulators, not a buck

**Chosen:** AMS1117-3.3 (basic, C6186) for the main rail, U6.  It turns
1.7 V × about 170 mA, some 0.3 W, into heat: about 25 °C over ambient in
its SOT-223.

**At a larger run:** a buck, such as a TLV62569 with a 2.2 µH inductor, which
would lose about 0.05 W.  Its chip and inductor are both extended parts:
about $6 an order in fees, and a switching layout to get right near the
HDMI, VGA and USB lines.  0.3 W from a USB port doesn't justify that here.

## The audio rail: an AMS1117 and a load resistor

**Chosen:** the audio rail's regulator, U8, is the same AMS1117-3.3, only so
the order has no AP2127K-3.3 (extended, C156285) and its fee.  The AMS1117
regulates only above 10 mA and the audio parts draw a milliamp or two, so
R81, 270 Ω, loads the rail with the rest: 12 mA, 40 mW, one more part.

**At a larger run:** the AP2127K-3.3, which needs no minimum load, and no R81.

## Passives: JLC basic parts only

**Chosen:** every resistor and capacitor is a basic part; odd values are made
from two.  The VGA ladders' 2R is two 680 Ω in series (four parts a channel,
not three with a 1.36k).

**At a larger run:** the exact values as single parts.

## The HDMI series resistors: 0603, one by one

**Chosen:** eight 270 Ω 0603 resistors in a row.  No 270 Ω 0402, nor a
resistor array, is a basic part.  The row is twice as wide as the socket's
TMDS pins, which is why the FPGA sits 6 mm further back (`FPGA_DY` in
[`gen-pcb.py`](gen-pcb.py)), to give the lanes room to fan out.

**At a larger run:** 0402s or two 4-resistor arrays, and a tighter layout.

## The FT2232H's EEPROM: not fitted

**Chosen:** no EEPROM (its footprint and parts are there, not fitted).  The
FT2232H comes up with FTDI's default IDs, 0403:6010, which `iceprog` and
openFPGALoader expect, but with no serial number.

**At a larger run:** fit it (extended parts) for a serial number and product
name per board, so several plugged into one computer can be told apart.

## Diagnostics: test pads and 0 Ω supply links

**Chosen:** the 0 Ω links R79 and R80 between the regulators and their rails
(lift one to split a short, or measure the rail's current), and test pads for
1.2 V, the 12 MHz clock and ground.  For bringing up the first boards.

**At a larger run:** drop the links once the design is proven; keep test pads
where a production test fixture needs them.
