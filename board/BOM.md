# Fructus Model A: bill of materials

Written by `gen-schematic.py`, from the schematic it writes: edit the
script, not this file.  JLC assembles from `fructus-jlc-bom.csv`, the same
parts.  LCSC is the parts' shop; JLC's page says whether a part is a basic
one (no loading fee) or extended.

## Fitted: 170 parts of 66 kinds

| qty | value | part | references | footprint | for | LCSC | JLC |
|---:|---|---|---|---|---|---|---|
| 6 | 4.7u | capacitor | C1, C2, C3, C4, C5, C6 | C_0603_1608Metric | Regulators | [C19666](https://www.lcsc.com/product-detail/C19666.html) | [part](https://jlcpcb.com/partdetail/C19666) |
| 7 | 0.1u | capacitor | C7, C32, C34, C36, C41, C42, C51 | C_0603_1608Metric | Regulators; Clock; USB-A ports; Audio: filter; SPI header | [C14663](https://www.lcsc.com/product-detail/C14663.html) | [part](https://jlcpcb.com/partdetail/C14663) |
| 7 | 4.7u | capacitor | C8, C10, C16, C17, C19, C29, C30 | C_0402_1005Metric | FPGA supplies; FT2232H supplies | [C23733](https://www.lcsc.com/product-detail/C23733.html) | [part](https://jlcpcb.com/partdetail/C23733) |
| 17 | 0.1u | capacitor | C9, C11, C12, C13, C14, C15, C18, C20, C21, C22, C23, C24, C25, C26, C27, C28, C31 | C_0402_1005Metric | FPGA supplies; FT2232H supplies; Flash and FT2232H | [C1525](https://www.lcsc.com/product-detail/C1525.html) | [part](https://jlcpcb.com/partdetail/C1525) |
| 2 | 22u 16V | electrolytic capacitor | C33, C35 | CP_Elec_5x5.4 | USB-A ports | [C970662](https://www.lcsc.com/product-detail/C970662.html) | [part](https://jlcpcb.com/partdetail/C970662) |
| 1 | 2.2n C0G | capacitor | C37 | C_0805_2012Metric | Audio: filter | [C28260](https://www.lcsc.com/product-detail/C28260.html) | [part](https://jlcpcb.com/partdetail/C28260) |
| 2 | 1u | capacitor | C38, C47 | C_0603_1608Metric | Audio: filter; Audio: amp | [C15849](https://www.lcsc.com/product-detail/C15849.html) | [part](https://jlcpcb.com/partdetail/C15849) |
| 1 | 10u | capacitor | C39 | C_0603_1608Metric | Audio: filter | [C19702](https://www.lcsc.com/product-detail/C19702.html) | [part](https://jlcpcb.com/partdetail/C19702) |
| 2 | 100u 16V | electrolytic capacitor | C43, C44 | CP_Elec_6.3x5.4 | Audio: output | [C970684](https://www.lcsc.com/product-detail/C970684.html) | [part](https://jlcpcb.com/partdetail/C970684) |
| 2 | 0.22u | capacitor | C45, C46 | C_0805_2012Metric | Audio: amp | [C5378](https://www.lcsc.com/product-detail/C5378.html) | [part](https://jlcpcb.com/partdetail/C5378) |
| 1 | 10u 25V | capacitor | C48 | C_0805_2012Metric | Audio: amp | [C15850](https://www.lcsc.com/product-detail/C15850.html) | [part](https://jlcpcb.com/partdetail/C15850) |
| 2 | 220p | capacitor | C49, C50 | C_0603_1608Metric | Audio: amp | [C1603](https://www.lcsc.com/product-detail/C1603.html) | [part](https://jlcpcb.com/partdetail/C1603) |
| 1 | 1N4148W | diode | D1 | D_SOD-123 | FPGA supplies | [C81598](https://www.lcsc.com/product-detail/C81598.html) | [part](https://jlcpcb.com/partdetail/C81598) |
| 1 | KT-0603R | LED | D2 | LED_0603_1608Metric | Status | [C2286](https://www.lcsc.com/product-detail/C2286.html) | [part](https://jlcpcb.com/partdetail/C2286) |
| 1 | KT-0805Y | LED | D3 | LED_0805_2012Metric | Status | [C2296](https://www.lcsc.com/product-detail/C2296.html) | [part](https://jlcpcb.com/partdetail/C2296) |
| 2 | PESD5V0S1BA | TVS diode | D4, D5 | D_SOD-323 | Audio: output | [C19224](https://www.lcsc.com/product-detail/C19224.html) | [part](https://jlcpcb.com/partdetail/C19224) |
| 1 | B5819W | Schottky diode | D6 | D_SOD-123 | HDMI | [C8598](https://www.lcsc.com/product-detail/C8598.html) | [part](https://jlcpcb.com/partdetail/C8598) |
| 1 | SMD1812P110TF | polyfuse | F1 | Fuse_1812_4532Metric | Power input | [C3102](https://www.lcsc.com/product-detail/C3102.html) | [part](https://jlcpcb.com/partdetail/C3102) |
| 2 | SMD1812P050TF | polyfuse | F2, F3 | Fuse_1812_4532Metric | USB-A ports | [C12558](https://www.lcsc.com/product-detail/C12558.html) | [part](https://jlcpcb.com/partdetail/C12558) |
| 3 | GZ2012D601TF | ferrite bead | FB1, FB2, FB3 | L_0805_2012Metric | Regulators; FT2232H supplies | [C1017](https://www.lcsc.com/product-detail/C1017.html) | [part](https://jlcpcb.com/partdetail/C1017) |
| 3 | BLM18PG121SN1D | ferrite bead | FB4, FB5, FB6 | L_0603_1608Metric | Audio: amp | [C14709](https://www.lcsc.com/product-detail/C14709.html) | [part](https://jlcpcb.com/partdetail/C14709) |
| 1 | TYPE-C-31-M-12 | USB C Receptacle USB2.0 16P | J1 | USB_C_Receptacle_HRO_TYPE-C-31-M-12 |  | [C165948](https://www.lcsc.com/product-detail/C165948.html) | [part](https://jlcpcb.com/partdetail/C165948) |
| 1 | UJ2-ADH-1-TH | USB A Stacked | J2 | USB_A_CUI_UJ2-ADH-TH_Horizontal_Stacked |  | [C3197848](https://www.lcsc.com/product-detail/C3197848.html) | [part](https://jlcpcb.com/partdetail/C3197848) |
| 1 | DS1038-15FBNSiA74-0CC | DE15 Socket HighDensity MountingHoles | J3 | DSUB-15-HD_Socket_Horizontal_CONNFLY_DS1038-15FBNSiA74 |  | [C75754](https://www.lcsc.com/product-detail/C75754.html) | [part](https://jlcpcb.com/partdetail/C75754) |
| 1 | SJ1-3525N | AudioJack3 SwitchTR | J4 | Jack_3.5mm_CUI_SJ1-3525N_Horizontal |  | [C20182915](https://www.lcsc.com/product-detail/C20182915.html) | [part](https://jlcpcb.com/partdetail/C20182915) |
| 1 | B2B-PH-SM4-TB | Conn 01x02 MountingPin | J5 | JST_PH_B2B-PH-SM4-TB_1x02-1MP_P2.00mm_Vertical |  | [C160352](https://www.lcsc.com/product-detail/C160352.html) | [part](https://jlcpcb.com/partdetail/C160352) |
| 1 | 10029449-001RLF | HDMI A | J6 | HDMI_A_Amphenol_10029449-x01xLF_Horizontal |  | [C428493](https://www.lcsc.com/product-detail/C428493.html) | [part](https://jlcpcb.com/partdetail/C428493) |
| 1 | Pmod SPI | Conn 02x06 Odd Even | J7 | PinSocket_2x06_P2.54mm_Horizontal |  | [C2936003](https://www.lcsc.com/product-detail/C2936003.html) | [part](https://jlcpcb.com/partdetail/C2936003) |
| 1 | Qwiic | Conn 01x04 MountingPin | J8 | JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal |  | [C160404](https://www.lcsc.com/product-detail/C160404.html) | [part](https://jlcpcb.com/partdetail/C160404) |
| 1 | Power | Conn 01x04 | J9 | PinHeader_1x04_P2.54mm_Vertical |  | [C2691448](https://www.lcsc.com/product-detail/C2691448.html) | [part](https://jlcpcb.com/partdetail/C2691448) |
| 2 | 5.1k | resistor | R1, R2 | R_0603_1608Metric | Power input | [C23186](https://www.lcsc.com/product-detail/C23186.html) | [part](https://jlcpcb.com/partdetail/C23186) |
| 1 | 100 | resistor | R3 | R_0402_1005Metric | FPGA supplies | [C25076](https://www.lcsc.com/product-detail/C25076.html) | [part](https://jlcpcb.com/partdetail/C25076) |
| 1 | 12k | resistor | R4 | R_0402_1005Metric | FT2232H supplies | [C25752](https://www.lcsc.com/product-detail/C25752.html) | [part](https://jlcpcb.com/partdetail/C25752) |
| 4 | 1k | resistor | R5, R6, R7, R8 | R_0402_1005Metric | Flash and FT2232H | [C11702](https://www.lcsc.com/product-detail/C11702.html) | [part](https://jlcpcb.com/partdetail/C11702) |
| 6 | 10k | resistor | R9, R10, R11, R12, R13, R73 | R_0402_1005Metric | Flash and FT2232H; HDMI | [C25744](https://www.lcsc.com/product-detail/C25744.html) | [part](https://jlcpcb.com/partdetail/C25744) |
| 5 | 33 | resistor | R14, R15, R50, R57, R59 | R_0603_1608Metric | Clock; Audio: filter; Audio: output | [C23140](https://www.lcsc.com/product-detail/C23140.html) | [part](https://jlcpcb.com/partdetail/C23140) |
| 4 | 2.2k | resistor | R16, R64, R82, R83 | R_0603_1608Metric | Status; Audio: amp; SPI header | [C4190](https://www.lcsc.com/product-detail/C4190.html) | [part](https://jlcpcb.com/partdetail/C4190) |
| 5 | 1k | resistor | R17, R18, R20, R31, R33 | R_0603_1608Metric | Status; Soft and hard boot, and the unused irq input; VGA | [C21190](https://www.lcsc.com/product-detail/C21190.html) | [part](https://jlcpcb.com/partdetail/C21190) |
| 6 | 10k | resistor | R19, R21, R58, R60, R80, R81 | R_0603_1608Metric | Soft and hard boot, and the unused irq input; Audio: output; SPI header | [C25804](https://www.lcsc.com/product-detail/C25804.html) | [part](https://jlcpcb.com/partdetail/C25804) |
| 3 | 680 | resistor | R24, R26, R34 | R_0603_1608Metric | VGA | [C23228](https://www.lcsc.com/product-detail/C23228.html) | [part](https://jlcpcb.com/partdetail/C23228) |
| 6 | 22 | resistor | R25, R27, R42, R43, R46, R47 | R_0603_1608Metric | VGA; USB-A ports | [C23345](https://www.lcsc.com/product-detail/C23345.html) | [part](https://jlcpcb.com/partdetail/C23345) |
| 3 | 1.2k | resistor | R28, R36, R38 | R_0603_1608Metric | VGA | [C22765](https://www.lcsc.com/product-detail/C22765.html) | [part](https://jlcpcb.com/partdetail/C22765) |
| 1 | 200 | resistor | R29 | R_0603_1608Metric | VGA | [C8218](https://www.lcsc.com/product-detail/C8218.html) | [part](https://jlcpcb.com/partdetail/C8218) |
| 2 | 560 | resistor | R30, R35 | R_0603_1608Metric | VGA | [C23204](https://www.lcsc.com/product-detail/C23204.html) | [part](https://jlcpcb.com/partdetail/C23204) |
| 1 | 5.6k | resistor | R32 | R_0603_1608Metric | VGA | [C23189](https://www.lcsc.com/product-detail/C23189.html) | [part](https://jlcpcb.com/partdetail/C23189) |
| 2 | 20k | resistor | R37, R39 | R_0603_1608Metric | VGA | [C4184](https://www.lcsc.com/product-detail/C4184.html) | [part](https://jlcpcb.com/partdetail/C4184) |
| 2 | 100 | resistor | R40, R41 | R_0603_1608Metric | VGA | [C22775](https://www.lcsc.com/product-detail/C22775.html) | [part](https://jlcpcb.com/partdetail/C22775) |
| 4 | 15k | resistor | R44, R45, R48, R49 | R_0603_1608Metric | USB-A ports | [C22809](https://www.lcsc.com/product-detail/C22809.html) | [part](https://jlcpcb.com/partdetail/C22809) |
| 1 | 22k | resistor | R51 | R_0603_1608Metric | Audio: filter | [C31850](https://www.lcsc.com/product-detail/C31850.html) | [part](https://jlcpcb.com/partdetail/C31850) |
| 1 | 8.2k | resistor | R52 | R_0603_1608Metric | Audio: filter | [C25981](https://www.lcsc.com/product-detail/C25981.html) | [part](https://jlcpcb.com/partdetail/C25981) |
| 4 | 100k | resistor | R53, R54, R55, R61 | R_0603_1608Metric | Audio: filter; Audio: amp | [C25803](https://www.lcsc.com/product-detail/C25803.html) | [part](https://jlcpcb.com/partdetail/C25803) |
| 1 | 0 | resistor | R56 | R_0603_1608Metric | Audio: filter | [C21189](https://www.lcsc.com/product-detail/C21189.html) | [part](https://jlcpcb.com/partdetail/C21189) |
| 2 | 18k | resistor | R62, R63 | R_0603_1608Metric | Audio: amp | [C25810](https://www.lcsc.com/product-detail/C25810.html) | [part](https://jlcpcb.com/partdetail/C25810) |
| 13 | 270 | resistor | R65, R66, R67, R68, R69, R70, R71, R72, R75, R76, R77, R78, R79 | R_0603_1608Metric | HDMI; SPI header | [C22966](https://www.lcsc.com/product-detail/C22966.html) | [part](https://jlcpcb.com/partdetail/C22966) |
| 1 | 15k | resistor | R74 | R_0402_1005Metric | HDMI | [C25756](https://www.lcsc.com/product-detail/C25756.html) | [part](https://jlcpcb.com/partdetail/C25756) |
| 2 | TS-1187A-B-A-B | SW Push | SW1, SW2 | SW_Push_1P1T_XKB_TS-1187A | Soft and hard boot, and the unused irq input | [C318884](https://www.lcsc.com/product-detail/C318884.html) | [part](https://jlcpcb.com/partdetail/C318884) |
| 1 | ICE40UP5K-SG48I | ICE40UP5K-SG48ITR | U1 | QFN-48-1EP_7x7mm_P0.5mm_EP5.6x5.6mm |  | [C2678152](https://www.lcsc.com/product-detail/C2678152.html) | [part](https://jlcpcb.com/partdetail/C2678152) |
| 1 | FT2232HL | FT2232HL | U2 | LQFP-64_10x10mm_P0.5mm |  | [C27882](https://www.lcsc.com/product-detail/C27882.html) | [part](https://jlcpcb.com/partdetail/C27882) |
| 1 | W25Q32JVSSIM | W25Q32JVSS | U3 | SOIC-8_5.3x5.3mm_P1.27mm |  | [C6000508](https://www.lcsc.com/product-detail/C6000508.html) | [part](https://jlcpcb.com/partdetail/C6000508) |
| 1 | XLH736012.000000I | XLH736012 | U4 | Oscillator_SMD_IDT_JU6-6_7.0x5.0mm_P2.54mm |  | [C1988108](https://www.lcsc.com/product-detail/C1988108.html) | [part](https://jlcpcb.com/partdetail/C1988108) |
| 2 | AP2127K-3.3TRG1 | AP2127K-3.3 | U6, U8 | SOT-23-5 |  | [C156285](https://www.lcsc.com/product-detail/C156285.html) | [part](https://jlcpcb.com/partdetail/C156285) |
| 1 | AP2127K-1.2TRG1 | AP2127K-1.2 | U7 | SOT-23-5 |  | [C151376](https://www.lcsc.com/product-detail/C151376.html) | [part](https://jlcpcb.com/partdetail/C151376) |
| 3 | USBLC6-2SC6 | USBLC6-2SC6 | U9, U10, U11 | SOT-23-6 |  | [C7519](https://www.lcsc.com/product-detail/C7519.html) | [part](https://jlcpcb.com/partdetail/C7519) |
| 1 | 74LVC1G34GW | 74LVC1G34 | U12 | SOT-353_SC-70-5 |  | [C52140426](https://www.lcsc.com/product-detail/C52140426.html) | [part](https://jlcpcb.com/partdetail/C52140426) |
| 1 | TLV9061IDCKR | TLV9061xDCK | U13 | SOT-353_SC-70-5 |  | [C398357](https://www.lcsc.com/product-detail/C398357.html) | [part](https://jlcpcb.com/partdetail/C398357) |
| 1 | PAM8302AASCR | PAM8302AAS | U14 | MSOP-8_3x3mm_P0.65mm |  | [C113367](https://www.lcsc.com/product-detail/C113367.html) | [part](https://jlcpcb.com/partdetail/C113367) |

## Not fitted: 4 parts

Footprints on the board, left off by JLC: options.

| qty | value | part | references | footprint | for | LCSC | JLC |
|---:|---|---|---|---|---|---|---|
| 1 | 1n | capacitor | C40 | C_0603_1608Metric | Audio: filter | - | - |
| 1 | 2k | resistor | R22 | R_0603_1608Metric | Unfitted: EEPROM parts | [C22975](https://www.lcsc.com/product-detail/C22975.html) | [part](https://jlcpcb.com/partdetail/C22975) |
| 1 | 10k | resistor | R23 | R_0603_1608Metric | Unfitted: EEPROM parts | [C25804](https://www.lcsc.com/product-detail/C25804.html) | [part](https://jlcpcb.com/partdetail/C25804) |
| 1 | 93LC56B | 93LCxxB | U5 | SOIC-8_3.9x4.9mm_P1.27mm |  | - | - |
