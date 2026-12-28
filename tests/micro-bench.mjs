// =============================================================================
// micro-bench.mjs - rtl/micro/cpu.sv against the simulator
// =============================================================================
//
// tests/cpu-check.mjs --micro makes the programs, the ones it runs on the
// pipelined core less the multiplies, and hands them here.  Each runs three
// ways: plainly, in blit mode with its loads' bytes a cycle late, and with
// interrupts raised at random.
//
// WHAT IS COMPARED.  At every dispatch the pc and the eight registers, as the
// instruction finds them, and the cycle: an instruction costs the words of
// microcode tools/micro.js counts for it, no more and no fewer.  Every data
// access, in order: a store's bytes, the first at an even address with the
// whole word beside it as the I/O registers want it, and mem_rld once a word
// loaded, with its first byte, since a device's byte is taken by it.  And the memory
// at the halt.
//
// THE SHADOWS ARE MEMORY in this core, and tools/sim.js keeps them apart, so
// its shadows are put where the core has them before the memories are
// compared, and the exceptions' own accesses to those words are left out.
//
// EVERY OPCODE IS RUN, or the check fails and names it; and one the core has
// no instruction for - an empty one, or a multiply - must stop it with
// `trapped', and only those.
//
// HALT WAKES FOR AN INTERRUPT, which the programs cannot show, since they end
// at theirs: a program of its own goes through two halts, each left by one,
// and a third after a cli, which is not.
//
// Under interrupts only the state is compared, not the cycles: whatever the
// handler did must be gone from the registers when the program goes on, and
// the line's own vector must have been the one entered.
// =============================================================================

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Machine } from '../tools/sim.js';
import { microprogram } from '../tools/micro.js';

const HEX = Array.from({ length: 256 }, (_, x) => `${x.toString(16).padStart(2, '0')}\n`);
const hex4 = (v) => (v & 0xffff).toString(16).padStart(4, '0');

const run = promisify(execFile);

export async function microBench(programs, { spec, NOP, RTI, HALT, VECTOR, GVECTOR, IVECTORS, CLOCKED, N_RANDOM }) {
  const SH = spec.cpu.io.shadow_sp, isShadow = (a) => a >= SH && a < SH + 6;
  const RTL = process.env.FRUCTUS_RTL ?? 'rtl';
  const P = programs.length;
  writeFileSync('build/micro-tb.sv', `module tb;
    logic clk = 0, rst = 1;
    logic [7:0] mem [0:65535];
    logic [15:0] rdata, late, regs [0:7];
    wire [15:0] addr, wdata, rpc;
    wire [1:0] we;
    wire halted, trapped, rld, second;
    logic irq = 0; logic [2:0] irqn = 0; logic on = 0;
    cpu u (.clk, .rst, .boot(1'b0), .mem_addr(addr), .mem_rdata(rdata), .mem_wdata(wdata), .mem_we(we),
           .mem_whi(), .mem_rld(rld), .mem_2nd(second), .irq, .irqn,
\`ifdef FRUCTUS_BLIT
           .blit(on), .mem_late(late), .mem_data(16'hxxxx),
\`endif
           .halted, .trapped, .result(), .retire(), .retire_pc(rpc));
    logic [15:0] was; logic data1 = 0;
    always @(posedge clk) begin
        rdata <= {mem[{addr[15:1], 1'b1}], mem[{addr[15:1], 1'b0}]};
        // The late port has a word only the cycle after a data address's.
        data1 <= u.data;
        // and a word's second byte is out of the first's, tools/fpga-system.sv's way.
        if (!second) late <= data1 ? rdata : 16'hxxxx;
        if (we[0]) mem[{addr[15:1], 1'b0}] <= wdata[7:0];
        if (we[1]) mem[{addr[15:1], 1'b1}] <= wdata[15:8];
        was <= addr;
    end
    integer p, k, cyc, mode, f, seed, tk;
    reg [8*64:1] name;
    initial begin
        seed = 1;
        if (!$value$plusargs("mode=%d", mode)) mode = 0;
        for (p = 0; p < ${P}; p = p + 1) begin
            $readmemh("build/cpu-zero.hex", mem);
            $sformat(name, "build/micro-prog-%0d.hex", p); $readmemh(name, mem);
            rst = 1; irq = 0; on = mode == 1;
            repeat (3) begin #1 clk = 1; #1 clk = 0; end
            $readmemh("build/micro-regs.hex", regs, 0, 7);
            $sformat(name, "build/micro-reg-%0d.hex", p); $readmemh(name, regs);
            for (k = 0; k < 8; k = k + 1) begin
                u.RA[k] = regs[k]; u.RC[k] = regs[k];
                {u.bf.hi[128 + 4*k], u.bf.lo[128 + 4*k]} = regs[k];
            end
            rst = 0; cyc = 0;
            if (mode == 2) u.ie = 1;
            while (!halted && !trapped && cyc < 60000) begin
                tk = u.take;
                if (rld) $display("RD %0d %h", p, was);
                if (we != 0) $display("WR %0d %h %0d %h", p, addr, we, wdata);
                if (u.go) $display("%0s %0d %0d %h", tk ? "TAKE" : "DISP", p, cyc, u.pc);
                k = u.go;
                #1 clk = 1; #1 clk = 0;
                if (k) $display("R %h %h %h %h %h %h %h %h", u.RA[0], u.RA[1], u.RA[2], u.RA[3], u.RA[4], u.RA[5], u.RA[6], u.RA[7]);
                if (tk && irq) begin $display("IRQ %0d", irqn); irq <= #40 0; end
                // Raised at random, and only the line's own handler lowers it.
                if (mode == 2 && !irq && $random(seed) % 23 == 0) begin irq = 1; irqn = $random(seed); #1; end
                cyc = cyc + 1;
            end
            k = u.RA[0];
            $sformat(name, "build/micro-mem-%0d-%0d.hex", mode, p); $writememh(name, mem);
            $display("END %0d %0d %0d %0d %h %h %h %h %h %h %h %h", p, halted, trapped, cyc,
                     u.RA[0], u.RA[1], u.RA[2], u.RA[3], u.RA[4], u.RA[5], u.RA[6], u.RA[7]);
        end
        $finish;
    end
endmodule
`);
  writeFileSync('build/micro-regs.hex', '0000\n'.repeat(8));
  const image = (m) => { m.mem[VECTOR] = RTI; m.mem[GVECTOR] = HALT; for (const v of IVECTORS) m.mem[v] = RTI; };
  programs.forEach(({ bytes, reg }, p) => {
    const m = new Machine(spec).load(bytes, 0); image(m);
    const lines = bytes.map((b) => b.toString(16)).join('\n');
    const at = (a) => `@${a.toString(16)} ${m.mem[a].toString(16)}`;
    writeFileSync(`build/micro-prog-${p}.hex`, `@0\n${lines}\n${[VECTOR, GVECTOR, ...IVECTORS].map(at).join('\n')}\n`);
    writeFileSync(`build/micro-reg-${p}.hex`, reg.map(hex4).join('\n') + '\n');
  });

  // The simulator's run: a line a dispatch, the accesses, and the end.
  const expect = ({ bytes, reg }, blit, ie) => {
    const m = new Machine(spec, { io: true, micro: true, blit }).load(bytes, 0);
    image(m); m.ie = ie;
    // A program long enough to lie over the shadows' words sets them.
    [m.shadow_sp, m.shadow_lr, m.shadow_isp] = [0, 2, 4].map((k) => m.mem[SH + k] | m.mem[SH + k + 1] << 8);
    reg.forEach((v, k) => { m.R[k] = v; });
    const acc = [], { rd8, rd16, wr8, wr16 } = Machine.prototype;
    let mine = [];
    m.rd8 = (a) => { mine.push([a & 0xffff, 'r']); return rd8.call(m, a); };
    m.rd16 = (a) => { mine.push([a & 0xffff, 'r']); return rd16.call(m, a); };
    m.wr8 = (a, v) => { mine.push([a & 0xffff, 'w', 1 << (a & 1), v & 0xff]); wr8.call(m, a, v); };
    m.wr16 = (a, v) => {
      mine.push(a & 1 ? [a & 0xffff, 'w', 2, v & 0xff] : [a & 0xffff, 'w', 3, v & 0xffff], [a + 1 & 0xffff, 'w', a & 1 ? 1 : 2, v >> 8 & 0xff]);
      wr16.call(m, a, v);
    };
    const trace = [];
    for (let n = 0; !m.halted && n < 5000; n++) {
      trace.push([1 + m.cycles(), m.pc, ...m.R]);
      seen.add(m.mem[m.pc]);
      m.step();
      // Upward in memory, from the lowest, which the wrap can make 0xffff.
      const lo = mine.find((x) => mine.every((y) => ((y[0] - x[0]) & 0xffff) < 16))?.[0] ?? 0;
      acc.push(...mine.sort((x, y) => ((x[0] - lo) & 0xffff) - ((y[0] - lo) & 0xffff)).filter((x) => !isShadow(x[0])));
      mine = [];
    }
    [m.shadow_sp, m.shadow_lr, m.shadow_isp].forEach((v, k) => { m.mem[SH + 2 * k] = v & 255; m.mem[SH + 2 * k + 1] = v >> 8; });
    return { trace, acc, m };
  };

  let bad = 0, checked = 0;
  let here = 0;                         // of this run's
  const fail = (what) => { bad++; if (here++ < 5) console.log(`FAIL  ${what}`); };
  const runs = [['plain', 0, []], ['blit mode', 1, ['-DFRUCTUS_BLIT']], ['interrupts', 2, ['-DFRUCTUS_BLIT']]];
  // The traps: each opcode at 0, in a memory otherwise nops, until it is over.
  const nop = NOP;
  writeFileSync('build/micro-trap-tb.sv', `module tb;
    logic clk = 0, rst = 1; logic [15:0] rdata; wire [15:0] addr;
    logic [7:0] op; integer k, n;
    wire trapped;
    cpu u (.clk, .rst, .boot(1'b0), .mem_addr(addr), .mem_rdata(rdata), .mem_wdata(), .mem_we(), .mem_whi(),
           .mem_rld(), .mem_2nd(), .irq(1'b0), .irqn(3'd0), .halted(), .trapped, .result(), .retire(), .retire_pc());
    always @(posedge clk) rdata <= addr[15:1] == 0 ? {8'd${nop}, op} : {2{8'd${nop}}};
    initial begin
        for (k = 0; k < 256; k = k + 1) begin
            op = k; rst = 1; repeat (3) begin #1 clk = 1; #1 clk = 0; end
            rst = 0; for (n = 0; n < 6; n = n + 1) begin #1 clk = 1; #1 clk = 0; end
            if (trapped === 1'b1) $display("T %0d", k);
        end
        $finish;
    end
endmodule
`);
  await run('iverilog', ['-g2012', '-o', 'build/micro-trap-tb.vvp', `${RTL}/micro/cpu.sv`, `${RTL}/micro/rom.sv`, `${RTL}/mul.sv`, 'build/micro-trap-tb.sv']);
  const stops = new Set([...(await run('vvp', ['build/micro-trap-tb.vvp'])).stdout.matchAll(/^T (\d+)$/gm)].map((x) => +x[1]));
  const none = microprogram(spec).traps, two = (v) => `0x${v.toString(16).padStart(2, '0')}`;
  const wrong = [...Array(256).keys()].filter((op) => stops.has(op) !== none.has(op));
  if (wrong.length) fail(`trapped is wrong for ${wrong.map(two).join(' ')}`);
  else console.log(`ok    the microcoded core traps on the ${none.size} opcodes it has no instruction for, and no others`);
  const seen = new Set();

  // Halts: 0 brk, whose rti sets ie; 1 halt; 2 nop; 3 halt; 4 cli; 5 halt.
  const one = (n) => parseInt(spec.insn.find((i) => i.mnemonic === n).form[0].encoding.replace(/[\s_]/g, ''), 2);
  const LINE = 3, prog = ['brk', 'halt', 'nop', 'halt', 'cli', 'halt'].map(one);
  writeFileSync('build/micro-wake-tb.sv', `module tb;
    logic clk = 0, rst = 1, irq = 0; logic [15:0] rdata; wire [15:0] addr, wdata, pc; wire [1:0] we;
    logic [7:0] mem [0:65535]; integer k, n; wire halted, go;
    cpu u (.clk, .rst, .boot(1'b0), .mem_addr(addr), .mem_rdata(rdata), .mem_wdata(wdata), .mem_we(we), .mem_whi(),
           .mem_rld(), .mem_2nd(), .irq, .irqn(3'd${LINE}), .halted, .trapped(), .result(), .retire(go), .retire_pc(pc));
    always @(posedge clk) begin
        rdata <= {mem[{addr[15:1], 1'b1}], mem[{addr[15:1], 1'b0}]};
        if (we[0]) mem[{addr[15:1], 1'b0}] <= wdata[7:0];
        if (we[1]) mem[{addr[15:1], 1'b1}] <= wdata[15:8];
    end
    initial begin
        for (k = 0; k < 65536; k = k + 1) mem[k] = 8'd${NOP};
        ${prog.map((b, i) => `mem[${i}] = 8'd${b};`).join(' ')} mem[${VECTOR}] = 8'd${RTI}; mem[${IVECTORS[LINE]}] = 8'd${RTI};
        repeat (3) begin #1 clk = 1; #1 clk = 0; end
        rst = 0;
        for (n = 0; n < 4; n = n + 1) begin
            for (k = 0; k < 60; k = k + 1) begin if (go) $display("G %0d", pc); #1 clk = 1; #1 clk = 0; end
            $display("G %0s", halted ? "halted" : "running");
            irq = 1; #1 clk = 1; #1 clk = 0; irq = 0;
        end
        $finish;
    end
endmodule
`);
  await run('iverilog', ['-g2012', '-o', 'build/micro-wake-tb.vvp', `${RTL}/micro/cpu.sv`, `${RTL}/micro/rom.sv`, `${RTL}/mul.sv`, 'build/micro-wake-tb.sv']);
  const woke = [...(await run('vvp', ['build/micro-wake-tb.vvp'])).stdout.matchAll(/^G (\w+)$/gm)].map((x) => x[1]).join(' ');
  const want = [0, VECTOR, 1, 'halted', IVECTORS[LINE], 2, 3, 'halted', IVECTORS[LINE], 4, 5, 'halted', 'halted'].join(' ');
  if (woke !== want) fail(`halt and interrupts: ran ${woke}, not ${want}`);
  else console.log('ok    the microcoded core wakes from halt for an interrupt, goes on after it, and with ie clear sleeps on');

  const outs = await Promise.all(runs.map(async ([, mode, defs]) => {
    const vvp = `build/micro-tb-${mode}.vvp`;
    await run('iverilog', ['-g2012', ...defs, '-o', vvp, `${RTL}/micro/cpu.sv`, `${RTL}/micro/rom.sv`, `${RTL}/mul.sv`, 'build/micro-tb.sv']);
    return (await run('vvp', [vvp, `+mode=${mode}`], { encoding: 'utf8', maxBuffer: 1 << 29 })).stdout;
  }));
  // AND AGAIN WITH THE SB_MAC16 THAT SYNTHESIS GETS, as tests/cpu-check.mjs
  // does: yosys's own model of it checks rtl/mul.sv's parameters.
  const CELLS = '/usr/share/yosys/ice40/cells_sim.v';
  await run('iverilog', ['-g2012', '-DCPU_CELLS', '-o', 'build/micro-tb-cells.vvp', CELLS, `${RTL}/micro/cpu.sv`, `${RTL}/micro/rom.sv`, `${RTL}/mul.sv`, 'build/micro-tb.sv']);
  const cells = (await run('vvp', ['build/micro-tb-cells.vvp', '+mode=0'], { encoding: 'utf8', maxBuffer: 1 << 29 })).stdout;
  const trace = (text) => text.split('\n').filter((l) => !/\$finish/.test(l)).join('\n');
  if (trace(cells) !== trace(outs[0])) fail("with yosys's SB_MAC16 it runs differently from the plain multiply");
  else console.log("ok    the microcoded core runs the same with yosys's SB_MAC16");
  for (const [title, mode] of runs) {
    here = 0;
    const got = programs.map(() => ({ disp: [], acc: [], end: null }));
    let cur = null, inside = 0, irqs = 0, line = -1;
    for (const text of outs[mode].split('\n')) {
      const f = text.trim().split(/\s+/), g = got[+f[1]];
      const h = (s) => parseInt(s, 16);
      switch (f[0]) {
        case 'RD': if (!isShadow(h(f[2]))) g.acc.push([h(f[2]), 'r']); break;
        case 'WR': {
          const a = h(f[2]), we = +f[3], d = h(f[4]);
          if (!isShadow(a)) g.acc.push([a, 'w', we, we === 3 ? d : we === 2 ? d >> 8 : d & 255]);
          break;
        }
        case 'DISP': case 'TAKE': cur = { g, take: f[0] === 'TAKE', cyc: +f[2], pc: h(f[3]) }; break;
        case 'IRQ': line = +f[1]; irqs++; break;
        case 'R': {
          const regs = f.slice(1).map(h);
          // The handler is a dispatch at the line's vector, its rti.
          if (cur.take && mode === 2) { inside = 1; break; }
          if (inside) {
            if (cur.pc !== IVECTORS[line] && cur.pc !== GVECTOR) fail(`${title}: line ${line} entered ${hex4(cur.pc)}`);
            inside = 0;
            if (cur.pc !== GVECTOR) break;
          }
          cur.g.disp.push([cur.cyc, cur.pc, ...regs]);
          break;
        }
        case 'END': g.end = { halted: +f[2], trapped: +f[3], cyc: +f[4], regs: f.slice(5).map(h) }; break;
      }
    }
    programs.forEach((prog, p) => {
      // Interrupts write the shadows, and a program that lies over them, in
      // the I/O page where none should be, loses its code.
      if (mode === 2 && prog.bytes.length > SH) return;
      const g = got[p], { trace, acc, m } = expect(prog, mode === 1, mode === 2);
      const name = `${title}: program ${p}${p >= N_RANDOM ? ` (source ${(p - N_RANDOM) >> 1})` : ''}`;
      if (!g.end?.halted) return fail(`${name}: did not halt: ${JSON.stringify(g.end)}, after pc ${hex4(g.disp.at(-1)?.[1] ?? 0)}`);
      // Interrupts move the cycle counter and write the shadows; a program
      // that reads the counter is held to its pcs there.
      const clocked = CLOCKED.has(p - N_RANDOM) && mode === 2;
      const from = mode === 2 ? 1 : 0;
      // Under interrupts a guard's own trap is a TAKE, dropped with the rest.
      const want = mode === 2 ? trace.filter((t, k) => !(t[1] !== GVECTOR && trace[k + 1]?.[1] === GVECTOR)) : trace;
      for (let k = 0; k < Math.max(want.length, g.disp.length); k++) {
        const a = want[k]?.slice(from, clocked ? 2 : undefined), b = g.disp[k]?.slice(from, clocked ? 2 : undefined);
        checked++;
        if (String(a) !== String(b))
          return fail(`${name}: instruction ${k}, [cycle,] pc, r0-r7\n   want ${a?.map(hex4)}\n   got  ${b?.map(hex4)}\n   after ${trace[k - 1]?.slice(1, 2).map(hex4)}: ${Array.from(m.mem.subarray(trace[k - 1]?.[1] ?? 0, (trace[k - 1]?.[1] ?? 0) + 3)).map((x) => x.toString(16))}`);
      }
      if (!clocked && String(g.end.regs) !== String(Array.from(m.R))) return fail(`${name}: registers at the halt: want ${Array.from(m.R, hex4)} got ${g.end.regs.map(hex4)}`);
      for (let k = 0; k < Math.max(acc.length, g.acc.length); k++)
        if (!clocked && String(acc[k]) !== String(g.acc[k]) && !(mode === 2 && isShadow(acc[k]?.[0])))
          return fail(`${name}: access ${k}: want ${acc[k]} got ${g.acc[k]}`);
      const text = readFileSync(`build/micro-mem-${mode}-${p}.hex`, 'latin1');
      if (text.endsWith(Array.from(m.mem, (x) => HEX[x]).join(''))) return;
      const mem = text.split('\n').filter((l) => l && l[0] !== '/');
      for (let a = 0; a < 65536; a++)
        if (parseInt(mem[a], 16) !== m.mem[a] && !(mode === 2 && isShadow(a)) && !clocked)
          return fail(`${name}: memory at ${hex4(a)}: want ${m.mem[a].toString(16)} got ${mem[a]}`);
    });
    console.log(`${here ? 'FAIL' : 'ok  '}  the microcoded core, ${title}: ${P} programs${mode === 2 ? `, ${irqs} interrupts` : ''}`);
  }
  const unrun = [...Array(256).keys()].filter((op) => !none.has(op) && !seen.has(op));
  if (unrun.length) fail(`no program runs ${unrun.map(two).join(' ')}`);
  console.log(`${checked} instructions checked, ${bad} programs wrong`);
  if (!process.env.CPU_KEEP) {
    const mine = [...programs.keys()].flatMap((p) => [`prog-${p}.hex`, `reg-${p}.hex`, ...[0, 1, 2].map((k) => `mem-${k}-${p}.hex`)]);
    for (const f of [...mine, 'regs.hex', 'tb.sv', 'trap-tb.sv', 'trap-tb.vvp', 'wake-tb.sv', 'wake-tb.vvp', 'tb-0.vvp', 'tb-1.vvp', 'tb-2.vvp']) rmSync(`build/micro-${f}`, { force: true });
    rmSync('build/cpu-zero.hex', { force: true });
  }
  return bad === 0;
}
