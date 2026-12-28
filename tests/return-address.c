/* __builtin_return_address (0), in every shape of function that keeps lr
   somewhere different.  Returns 0, or the number of the check that failed.
   Run by tests/run.sh through tools/fcc.

   THE ADDRESS IS IN lr ON ENTRY, and fructus.h has to say so, as
   RETURN_ADDR_RTX.  Before it did, GCC read the word above the frame, where a
   call that pushes its return address leaves it.  In a function that saves lr
   that was often the saved lr, and right; in a leaf it was whatever the caller
   had there.  GCC's own tests noticed only at -O0: at -O2 they compare one
   wrong answer with another.

   SO THE ANSWER IS CHECKED AGAINST THE CALL ITSELF: `call #addr' is an opcode
   and the address, and the word before the return address is the function that
   was called.  Every caller here calls by name, for that, and does something
   with the result, so that it isn't a tail call.  */

#define NOIPA __attribute__ ((noipa))
#define CALLED(RET, FN) (((unsigned *) (RET))[-1] == (unsigned) (FN))

NOIPA void clobber (void) { }
NOIPA void use (void *p) { asm volatile ("" : : "r" (p) : "memory"); }

/* A leaf: lr is never saved.  */
NOIPA void *leaf (void) { return __builtin_return_address (0); }

/* A leaf with a frame, and its arguments in r0 to r3.  */
NOIPA void *
leaf_frame (int a, int b, int c, int d)
{
  volatile int v[20];
  v[a] = b;
  v[c] = d;
  return v[a] == b ? __builtin_return_address (0) : 0;
}

/* lr is saved, and has been written by a call before it is asked for.  */
NOIPA void *
after_call (void)
{
  clobber ();
  return __builtin_return_address (0);
}

/* The address has to live across a call.  */
NOIPA void *
before_call (void)
{
  void *p = __builtin_return_address (0);
  clobber ();
  return p;
}

/* A frame past the short offsets, and one whose size isn't known.  */
NOIPA void *
big_frame (void)
{
  char buf[600];
  use (buf);
  return __builtin_return_address (0);
}

NOIPA void *
dynamic_frame (int n)
{
  use (__builtin_alloca (n));
  return __builtin_return_address (0);
}

/* The caller's own caller can't be found: 0, not a word off the stack.  */
NOIPA void *level1 (void) { return __builtin_return_address (1); }

int
main (void)
{
  if (!CALLED (leaf (), leaf))
    return 1;
  if (!CALLED (leaf_frame (1, 2, 3, 4), leaf_frame))
    return 2;
  if (!CALLED (after_call (), after_call))
    return 3;
  if (!CALLED (before_call (), before_call))
    return 4;
  if (!CALLED (big_frame (), big_frame))
    return 5;
  if (!CALLED (dynamic_frame (30), dynamic_frame))
    return 6;
  if (level1 () != 0)
    return 7;
  return 0;
}
