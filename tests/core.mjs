// =============================================================================
// core.mjs - which processor the system's tests build
// =============================================================================
//
// FRUCTUS_CORE=micro in the environment runs a test of tools/fpga-system.sv
// with the microcoded processor, rtl/micro/cpu.sv, in rtl/cpu.sv's place.
// =============================================================================

import { core } from '../tools/fpga.mjs';

const want = process.env.FRUCTUS_CORE ?? 'pipelined';
if (want !== 'micro' && want !== 'pipelined') throw new Error(`FRUCTUS_CORE=${want}: micro or pipelined`);
export const MICRO = want === 'micro';
export const CORE = core(MICRO);
export const CORE_DEFS = MICRO ? ['-DFRUCTUS_MICRO'] : [];
