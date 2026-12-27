# Fructus Model B: bill of materials

Written by `gen-schematic.py`, from the schematic it writes: edit the
script, not this file.  JLC assembles from `jlc/fructus-b-jlc-bom.csv`, the same
parts.  LCSC is the parts' shop; JLC's page says whether a part is a basic
one (no loading fee) or extended.

## Fitted: 99 parts of 40 kinds

| qty | value | part | references | footprint | for | LCSC | JLC |
|---:|---|---|---|---|---|---|---|
| 1 | 10u 25V | capacitor | C1 | C_0805_2012Metric | Regulators | [C15850](https://www.lcsc.com/product-detail/C15850.html) | [part](https://jlcpcb.com/partdetail/C15850) |
| 1 | 22u | capacitor | C2 | C_0805_2012Metric | Regulators | [C45783](https://www.lcsc.com/product-detail/C45783.html) | [part](https://jlcpcb.com/partdetail/C45783) |
| 3 | 4.7u | capacitor | C3, C4, C52 | C_0603_1608Metric | Regulators; SPI header: four-bit | [C19666](https://www.lcsc.com/product-detail/C19666.html) | [part](https://jlcpcb.com/partdetail/C19666) |
| 3 | 4.7u | capacitor | C8, C10, C16 | C_0402_1005Metric | FPGA supplies | [C23733](https://www.lcsc.com/product-detail/C23733.html) | [part](https://jlcpcb.com/partdetail/C23733) |
| 7 | 0.1u | capacitor | C9, C11, C12, C13, C14, C15, C31 | C_0402_1005Metric | FPGA supplies; Flash | [C1525](https://www.lcsc.com/product-detail/C1525.html) | [part](https://jlcpcb.com/partdetail/C1525) |
| 4 | 0.1u | capacitor | C32, C34, C36, C51 | C_0603_1608Metric | Clock; USB-A ports; SPI header | [C14663](https://www.lcsc.com/product-detail/C14663.html) | [part](https://jlcpcb.com/partdetail/C14663) |
| 2 | 100u 16V | electrolytic capacitor | C33, C35 | CP_Elec_6.3x5.4 | USB-A ports | [C970684](https://www.lcsc.com/product-detail/C970684.html) | [part](https://jlcpcb.com/partdetail/C970684) |
| 1 | 1N4148W | diode | D1 | D_SOD-123 | FPGA supplies | [C81598](https://www.lcsc.com/product-detail/C81598.html) | [part](https://jlcpcb.com/partdetail/C81598) |
| 1 | KT-0603R | LED | D2 | LED_0603_1608Metric | Status | [C2286](https://www.lcsc.com/product-detail/C2286.html) | [part](https://jlcpcb.com/partdetail/C2286) |
| 1 | KT-0805Y | LED | D3 | LED_0805_2012Metric | Status | [C2296](https://www.lcsc.com/product-detail/C2296.html) | [part](https://jlcpcb.com/partdetail/C2296) |
| 1 | B5819W | Schottky diode | D6 | D_SOD-123 | HDMI | [C8598](https://www.lcsc.com/product-detail/C8598.html) | [part](https://jlcpcb.com/partdetail/C8598) |
| 1 | SMD1812P110TF | polyfuse | F1 | Fuse_1812_4532Metric | Power input | [C3102](https://www.lcsc.com/product-detail/C3102.html) | [part](https://jlcpcb.com/partdetail/C3102) |
| 2 | SMD1812P050TF | polyfuse | F2, F3 | Fuse_1812_4532Metric | USB-A ports | [C12558](https://www.lcsc.com/product-detail/C12558.html) | [part](https://jlcpcb.com/partdetail/C12558) |
| 1 | TYPE-C-31-M-12 | USB C Receptacle USB2.0 16P | J1 | USB_C_Receptacle_HRO_TYPE-C-31-M-12 |  | [C165948](https://www.lcsc.com/product-detail/C165948.html) | [part](https://jlcpcb.com/partdetail/C165948) |
| 1 | UJ2-ADH-1-TH | USB A Stacked | J2 | USB_A_CUI_UJ2-ADH-TH_Horizontal_Stacked |  | [C3197848](https://www.lcsc.com/product-detail/C3197848.html) | [part](https://jlcpcb.com/partdetail/C3197848) |
| 1 | 10029449-001RLF | HDMI A | J6 | HDMI_A_Amphenol_10029449-x01xLF_Horizontal |  | [C428493](https://www.lcsc.com/product-detail/C428493.html) | [part](https://jlcpcb.com/partdetail/C428493) |
| 1 | Pmod SPI | Conn 02x06 Odd Even | J7 | PinSocket_2x06_P2.54mm_Horizontal |  | [C2936003](https://www.lcsc.com/product-detail/C2936003.html) | [part](https://jlcpcb.com/partdetail/C2936003) |
| 1 | Power | Conn 01x04 | J9 | PinHeader_1x04_P2.54mm_Vertical |  | [C2691448](https://www.lcsc.com/product-detail/C2691448.html) | [part](https://jlcpcb.com/partdetail/C2691448) |
| 1 | Boot | Conn 01x04 | J10 | PinHeader_1x04_P2.54mm_Vertical |  | [C2691448](https://www.lcsc.com/product-detail/C2691448.html) | [part](https://jlcpcb.com/partdetail/C2691448) |
| 1 | Jumpers | Conn 01x04 | J11 | PinHeader_1x04_P2.54mm_Vertical |  | [C2691448](https://www.lcsc.com/product-detail/C2691448.html) | [part](https://jlcpcb.com/partdetail/C2691448) |
| 2 | 5.1k | resistor | R1, R2 | R_0603_1608Metric | Power input | [C23186](https://www.lcsc.com/product-detail/C23186.html) | [part](https://jlcpcb.com/partdetail/C23186) |
| 1 | 100 | resistor | R3 | R_0402_1005Metric | FPGA supplies | [C25076](https://www.lcsc.com/product-detail/C25076.html) | [part](https://jlcpcb.com/partdetail/C25076) |
| 5 | 10k | resistor | R9, R10, R11, R12, R13 | R_0402_1005Metric | Flash | [C25744](https://www.lcsc.com/product-detail/C25744.html) | [part](https://jlcpcb.com/partdetail/C25744) |
| 1 | 33 | resistor | R16 | R_0603_1608Metric | Clock | [C23140](https://www.lcsc.com/product-detail/C23140.html) | [part](https://jlcpcb.com/partdetail/C23140) |
| 1 | 2.2k | resistor | R17 | R_0603_1608Metric | Status | [C4190](https://www.lcsc.com/product-detail/C4190.html) | [part](https://jlcpcb.com/partdetail/C4190) |
| 6 | 1k | resistor | R18, R19, R21, R82, R93, R95 | R_0603_1608Metric | Status; Soft and hard boot; Boot buttons for a case; Jumpers | [C21190](https://www.lcsc.com/product-detail/C21190.html) | [part](https://jlcpcb.com/partdetail/C21190) |
| 9 | 10k | resistor | R20, R75, R76, R83, R84, R92, R94, R97, R98 | R_0603_1608Metric | Soft and hard boot; SPI header; SPI header: pins 7, 8 and 10; Jumpers; SPI header: four-bit | [C25804](https://www.lcsc.com/product-detail/C25804.html) | [part](https://jlcpcb.com/partdetail/C25804) |
| 6 | 22 | resistor | R39, R40, R43, R44, R87, R88 | R_0603_1608Metric | USB-A ports; USB-C data | [C23345](https://www.lcsc.com/product-detail/C23345.html) | [part](https://jlcpcb.com/partdetail/C23345) |
| 6 | 15k | resistor | R41, R42, R45, R46, R90, R91 | R_0603_1608Metric | USB-A ports; USB-C data | [C22809](https://www.lcsc.com/product-detail/C22809.html) | [part](https://jlcpcb.com/partdetail/C22809) |
| 11 | 270 | resistor | R62, R63, R64, R65, R66, R67, R68, R69, R73, R74, R86 | R_0603_1608Metric | HDMI; SPI header; SPI header: pins 7, 8 and 10 | [C22966](https://www.lcsc.com/product-detail/C22966.html) | [part](https://jlcpcb.com/partdetail/C22966) |
| 1 | 47 | resistor | R70 | R_0603_1608Metric | SPI header | [C23182](https://www.lcsc.com/product-detail/C23182.html) | [part](https://jlcpcb.com/partdetail/C23182) |
| 4 | 100 | resistor | R71, R72, R85, R96 | R_0603_1608Metric | SPI header; SPI header: pins 7, 8 and 10; SPI header: four-bit | [C22775](https://www.lcsc.com/product-detail/C22775.html) | [part](https://jlcpcb.com/partdetail/C22775) |
| 2 | 0 | resistor | R79, R80 | R_0603_1608Metric | Supply links | [C21189](https://www.lcsc.com/product-detail/C21189.html) | [part](https://jlcpcb.com/partdetail/C21189) |
| 1 | 1.5k | resistor | R89 | R_0603_1608Metric | USB-C data | [C22843](https://www.lcsc.com/product-detail/C22843.html) | [part](https://jlcpcb.com/partdetail/C22843) |
| 1 | ICE40UP5K-SG48I | ICE40UP5K-SG48ITR | U1 | QFN-48-1EP_7x7mm_P0.5mm_EP5.6x5.6mm |  | [C2678152](https://www.lcsc.com/product-detail/C2678152.html) | [part](https://jlcpcb.com/partdetail/C2678152) |
| 1 | W25Q128JVSIQ | W25Q128JVS | U3 | SOIC-8_5.3x5.3mm_P1.27mm |  | [C97521](https://www.lcsc.com/product-detail/C97521.html) | [part](https://jlcpcb.com/partdetail/C97521) |
| 1 | XLH736012.000000I | XLH736012 | U4 | Oscillator_SMD_IDT_JU6-6_7.0x5.0mm_P2.54mm |  | [C1988108](https://www.lcsc.com/product-detail/C1988108.html) | [part](https://jlcpcb.com/partdetail/C1988108) |
| 1 | AMS1117-3.3 | AMS1117-3.3 | U6 | SOT-223-3_TabPin2 |  | [C6186](https://www.lcsc.com/product-detail/C6186.html) | [part](https://jlcpcb.com/partdetail/C6186) |
| 1 | AP2127K-1.2TRG1 | AP2127K-1.2 | U7 | SOT-23-5 |  | [C151376](https://www.lcsc.com/product-detail/C151376.html) | [part](https://jlcpcb.com/partdetail/C151376) |
| 3 | USBLC6-2SC6 | USBLC6-2SC6 | U9, U10, U11 | SOT-23-6 |  | [C7519](https://www.lcsc.com/product-detail/C7519.html) | [part](https://jlcpcb.com/partdetail/C7519) |

## Not fitted: 0 parts

Footprints on the board, left off by JLC: options.

| qty | value | part | references | footprint | for | LCSC | JLC |
|---:|---|---|---|---|---|---|---|
