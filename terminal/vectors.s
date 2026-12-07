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
; into the event queue, and the display's line interrupt while main.cc's
; wait for a sync has it on.  It keeps what it uses, and ends in rti.
; ============================================================================

        .section .vectors,"ax"
        .rept   11              ; 0xffcc - 0xfff4: io_guard, irq0-7, nmi,
        jmp     stop            ; illegal_insn
        .byte   0
        .endr
        jmp     events_irq      ; 0xfff8 brk, and the interrupt line
        .byte   0
        jmp     _start          ; 0xfffc reset
        .byte   0

        .text
stop:
        cli
        halt
        jmp     stop

