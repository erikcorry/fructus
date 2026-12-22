/* fructus/atomic.h - ATOMIC_BLOCK, a block with interrupts off.

       ATOMIC_BLOCK (ATOMIC_RESTORESTATE)
         {
           ...
         }

   under avr-libc's names and with its meaning, from <util/atomic.h>, for
   what an atomic operation is too small for.  Interrupts are off in the
   block, and at its end are

       ATOMIC_RESTORESTATE     as they were: right anywhere, in another
                               block or in an interrupt handler too
       ATOMIC_FORCEON          on, whatever they were: only where they are
                               known to be on, and no cheaper here

   HOWEVER THE BLOCK IS LEFT: at its end, or by a break, a continue, a
   return or a goto, since it is the end of a variable's scope that does it.
   A break or a continue is the block's own, though, not that of a loop
   around it, the block being a loop that goes round once.  Leaving by
   longjmp or exit restores nothing.

   KEEP IT SHORT: an interrupt that comes in it waits.  For one byte or word
   there are C's own, <stdatomic.h>'s, inline and shorter.  */
#ifndef _FRUCTUS_ATOMIC_H
#define _FRUCTUS_ATOMIC_H

#include <stdint.h>
#include <fructus/events.h>             /* events_cli and events_sei */

static inline __attribute__ ((always_inline)) void
__atomic_block_restore (const uint16_t *was)
{
  events_sei (*was);
}

static inline __attribute__ ((always_inline)) void
__atomic_block_on (const uint16_t *was)
{
  (void) was;
  events_sei (1);
}

#define ATOMIC_RESTORESTATE \
  uint16_t __was __attribute__ ((cleanup (__atomic_block_restore))) = events_cli ()
#define ATOMIC_FORCEON \
  uint16_t __was __attribute__ ((cleanup (__atomic_block_on))) = events_cli ()

#define ATOMIC_BLOCK(end) for (end, __once = 1; __once; __once = 0)

#endif
