; ============================================================================
; vectors.s - the exception vectors, for ld/fructus-writethru.ld
; ============================================================================
;
; Thirteen four-byte slots from 0xffcc, each a three-byte jmp and a byte
; spare ([cpu.vectors] in isa/fructus.toml).  The interrupt line enters at
; brk, from the UART's receive interrupt and the display's line; every
; other slot halts with interrupts off, the address after the fault in lr
; for a debugger to find.
;
; THE INTERRUPT is crt/events.c's events_irq, which takes the UART's byte
; into the event queue, fructus/events.h, and the display's line interrupt
; when the program has it on.  It keeps what it uses, and ends in rti.  A
; program that never turns an interrupt on never enters it.
;
; IT IS IN libc.a, AND THE LINKER SCRIPT ASKS FOR IT: ld/fructus-writethru.ld
; says EXTERN(__vectors), and an archive member is linked only to define a
; symbol something wants, which nothing in a program would otherwise do for
; a table no code refers to.  A program with a table of its own defines
; __vectors in it, and then this one is never pulled in - two would be 104
; bytes, and the script's ASSERT on the size says so.
; ============================================================================

        .section .vectors,"ax"
        .globl  __vectors
__vectors:
        .rept   11              ; 0xffcc - 0xfff4: io_guard, irq0-7, nmi,
        jmp     __vectors_stop  ; illegal_insn
        .byte   0
        .endr
        jmp     events_irq      ; 0xfff8 brk, and the interrupt line
        .byte   0
        jmp     _start          ; 0xfffc reset
        .byte   0

        .text
__vectors_stop:
        cli
        halt
        jmp     __vectors_stop
