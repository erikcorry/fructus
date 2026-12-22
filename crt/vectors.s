; ============================================================================
; vectors.s - the exception vectors, for ld/fructus-writethru.ld
; ============================================================================
;
; Thirteen four-byte slots from 0xffcc, each a three-byte jmp and a byte
; spare ([cpu.vectors] in isa/fructus.toml).  Each interrupt line has its
; own, irq0 + 4n, n its [cpu.irq] number, and the slot jumps to that line's
; handler: __irq_uart_rx, __irq_line, and so on, by [cpu.irq]'s names.
; Every other slot - and brk, which zeroed memory is - halts with
; interrupts off, the address after the fault in lr for a debugger to find.
;
; THE HANDLERS HERE ARE WEAK, AND HALT TOO.  A line is high only once its
; device's interrupt is enabled - every enable is off at reset, the irq
; pin's too - and the driver that enables it - a member
; of libc.a, fructus/events.h - defines the line's handler, which the linker
; then takes instead.  A weak definition doesn't make the linker look in
; libc.a for a strong one, which is the point: what brings a driver in is
; the program's call to its getter, events_uart_rx() say, and a program that
; calls none has none of the drivers' code, or the queue's.  One that turns
; on an interrupt without its driver stops here, rather than taking it
; forever: the lines are levels, so an rti that served nothing would only
; be entered again.
;
; IT IS IN libc.a, AND THE EVENT QUEUE ASKS FOR IT: crt/events.c names
; __vectors, so any program that uses the queue has the table, whatever its
; linker script, and ld/fructus-writethru.ld, whose image must have one,
; says EXTERN(__vectors) besides.  An archive member is linked only to
; define a symbol something wants, which nothing in a program would
; otherwise do for a table no code refers to.  A program with a table of its own defines
; __vectors in it, and then this one is never pulled in - two would be 104
; bytes, and the script's ASSERT on the size says so.
; ============================================================================

        .section .vectors,"ax"
        .globl  __vectors
__vectors:
        jmp     __vectors_stop  ; 0xffcc io_guard
        .byte   0
        jmp     __irq_uart_rx   ; 0xffd0 irq0
        .byte   0
        jmp     __irq_line      ; 0xffd4 irq1
        .byte   0
        jmp     __irq_uart_tx   ; 0xffd8 irq2
        .byte   0
        jmp     __irq_usb       ; 0xffdc irq3
        .byte   0
        jmp     __irq_pin       ; 0xffe0 irq4
        .byte   0
        .rept   6               ; 0xffe4 - 0xfff8: irq5 - irq7, nmi,
        jmp     __vectors_stop  ; illegal_insn and brk
        .byte   0
        .endr
        jmp     _start          ; 0xfffc reset
        .byte   0

        .text
        .weak   __irq_uart_rx, __irq_line, __irq_uart_tx, __irq_usb, __irq_pin
__irq_uart_rx:
__irq_line:
__irq_uart_tx:
__irq_usb:
__irq_pin:
__vectors_stop:                 ; interrupts are off, from the entry: no cli, which
        halt                    ; would lose r5 to the debugger
        jmp     __vectors_stop
