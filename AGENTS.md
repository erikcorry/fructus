# Fructus for agents

In this project we are making a fun little 16 bit ISA with an FPGA implementation
that has USB host, video out, audio out, and various other SOC style peripherals.
There's no network.  Programs are loaded from flash, which also holds up to 4
FPGA bitstreams.

## Principles

* We solve all problems at the layer that makes most sense.  That includes instruction set, implementation, compiler, microkernel, libraries.  Nothing is set in stone.
* This is about learning and having fun.  The user wants help from the agents, but wants to be the designer.  Suggestions welcome, but autonomous design decisions could be seen as excessive.
* The limitations and overcoming them are part of the attraction.  We won't be adding an ESP32 to the board, because it's too powerful and too deus ex machina.  We will prefer solutions that fit in the SOC and don't require powerful external hardware.
* On the tools side we are willing to use all modern tools including LLMs, naturally. That's why it's fine for the Smalltalk compiler to do heavy whole-program analysis, and it's also OK to run compilers like gcc that are not retro in any way.
* We try to apply modern software engineering to a retro platform. Eg the file format is ELF, making use of weak symbols, custom relocation modes, tree shaking, whatever. We are not against LTO if it helps. The calling convention is not retro. We are happy to avoid traditional embedded software design tropes like heavy use of ifdefs, no C++, static memory, old compiler revisions.
* We put a high value on correctness and can make use of testing frameworks, fuzzing, and proofs off-device.
* Everything is open source. We want others to be able and allowed to play with it.
* One off scripts in whatever language eg python. Remember awk is mawk, not gawk.
* Tools we are going to reuse should be in node.js or C++ for better performance.

## Names

* We have a SOM++ fork for Smalltalk (different repo)
* The ISA is called Fructus
* The board is called Fructus Model A
* The event loop based microkernel is FructOS
* We make use of open source components from Erik's past, like cmpctmalloc, the sliding GC, perhaps at some point a micro version of Toit
