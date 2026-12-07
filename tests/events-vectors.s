; ============================================================================
; events-vectors.s - the exception vectors for tests/events.c, and a model
; for a program on fructus/events.h: the interrupt line enters at brk, and
; events_irq (crt/events.c) takes the line's and the UART's, keeping what it
; uses and ending in rti.  Every other slot halts.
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

