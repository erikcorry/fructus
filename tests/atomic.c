/* atomic.c - GCC's atomic operations, each a function on globals, for
   tests/atomic-check.mjs to call with an interrupt at every instruction.

   A function is t_NAME_BYTES.  It works on x, with v the operand and e the
   value a compare and swap expects, and leaves what the operation gave in r,
   a compare and swap's success in ok.  t_plain_2 is the control: an add with
   nothing round it, which the test must catch.  */
#include <stdint.h>
#include <fructus/atomic.h>

typedef uint8_t T1;
typedef uint16_t T2;
typedef uint32_t T4;
typedef uint64_t T8;

#define F __attribute__ ((noinline, used)) void
#define SC __ATOMIC_SEQ_CST

#define OPS(N)								\
  struct { T##N before, x, after; } m##N;				\
  T##N v##N, e##N, r##N;						\
  static T##N blockret##N (void)	\
  {	\
    ATOMIC_BLOCK (ATOMIC_RESTORESTATE)	\
      {	\
        T##N old = m##N.x;	\
        m##N.x = old + v##N;	\
        return old;	\
      }	\
    return 0;	\
  }	\
  F t_load_##N (void) { r##N = __atomic_load_n (&m##N.x, SC); }		\
  F t_store_##N (void) { __atomic_store_n (&m##N.x, v##N, SC); }	\
  F t_xchg_##N (void) { r##N = __atomic_exchange_n (&m##N.x, v##N, SC); } \
  F t_cas_##N (void)							\
  {									\
    T##N e = e##N;							\
    ok = __atomic_compare_exchange_n (&m##N.x, &e, v##N, 0, SC, SC);	\
    r##N = e;								\
  }									\
  /* The success only branched on, and a constant with its top bit set.  */ \
  F t_casff_##N (void)							\
  {									\
    T##N e = (T##N) -1;							\
    if (__atomic_compare_exchange_n (&m##N.x, &e, v##N, 0, SC, SC))	\
      ok = 1;								\
    r##N = e;								\
  }									\
  F t_add_##N (void) { r##N = __atomic_fetch_add (&m##N.x, v##N, SC); }	\
  F t_sub_##N (void) { r##N = __atomic_fetch_sub (&m##N.x, v##N, SC); }	\
  F t_and_##N (void) { r##N = __atomic_fetch_and (&m##N.x, v##N, SC); }	\
  F t_or_##N (void) { r##N = __atomic_fetch_or (&m##N.x, v##N, SC); }	\
  F t_xor_##N (void) { r##N = __atomic_fetch_xor (&m##N.x, v##N, SC); }	\
  F t_nand_##N (void) { r##N = __atomic_fetch_nand (&m##N.x, v##N, SC); } \
  F t_addf_##N (void) { r##N = __atomic_add_fetch (&m##N.x, v##N, SC); } \
  F t_subf_##N (void) { r##N = __atomic_sub_fetch (&m##N.x, v##N, SC); } \
  F t_andf_##N (void) { r##N = __atomic_and_fetch (&m##N.x, v##N, SC); } \
  F t_orf_##N (void) { r##N = __atomic_or_fetch (&m##N.x, v##N, SC); }	\
  F t_xorf_##N (void) { r##N = __atomic_xor_fetch (&m##N.x, v##N, SC); } \
  F t_nandf_##N (void) { r##N = __atomic_nand_fetch (&m##N.x, v##N, SC); } \
  F t_addv_##N (void) { __atomic_fetch_add (&m##N.x, v##N, SC); }	\
  /* Constants: in an instruction, in a mask table, and in neither.  */	\
  F t_sub5_##N (void) { r##N = __atomic_fetch_sub (&m##N.x, 5, SC); }	\
  F t_or64_##N (void) { r##N = __atomic_or_fetch (&m##N.x, 64, SC); }	\
  F t_xork_##N (void) { r##N = __atomic_fetch_xor (&m##N.x, (T##N) 0x5a3c, SC); }	\
  /* GCC's older names for them.  */	\
  F t_sadd_##N (void) { r##N = __sync_fetch_and_add (&m##N.x, v##N); }	\
  F t_saddf_##N (void) { r##N = __sync_add_and_fetch (&m##N.x, v##N); }	\
  F t_ssub_##N (void) { r##N = __sync_fetch_and_sub (&m##N.x, v##N); }	\
  F t_ssubf_##N (void) { r##N = __sync_sub_and_fetch (&m##N.x, v##N); }	\
  F t_sand_##N (void) { r##N = __sync_fetch_and_and (&m##N.x, v##N); }	\
  F t_sandf_##N (void) { r##N = __sync_and_and_fetch (&m##N.x, v##N); }	\
  F t_sor_##N (void) { r##N = __sync_fetch_and_or (&m##N.x, v##N); }	\
  F t_sorf_##N (void) { r##N = __sync_or_and_fetch (&m##N.x, v##N); }	\
  F t_sxor_##N (void) { r##N = __sync_fetch_and_xor (&m##N.x, v##N); }	\
  F t_sxorf_##N (void) { r##N = __sync_xor_and_fetch (&m##N.x, v##N); }	\
  F t_snand_##N (void) { r##N = __sync_fetch_and_nand (&m##N.x, v##N); }	\
  F t_snandf_##N (void) { r##N = __sync_nand_and_fetch (&m##N.x, v##N); }	\
  F t_scas_##N (void)	\
  {	\
    r##N = __sync_val_compare_and_swap (&m##N.x, e##N, v##N);	\
    ok = r##N == e##N;	\
  }	\
  F t_sbool_##N (void) { ok = __sync_bool_compare_and_swap (&m##N.x, e##N, v##N); }	\
  F t_stas_##N (void) { r##N = __sync_lock_test_and_set (&m##N.x, v##N); }	\
  F t_srel_##N (void) { __sync_lock_release (&m##N.x); }	\
  /* fructus/atomic.h's blocks: to the end, out by a return, out by a break,	\
     and one in another, after which interrupts are to be off still.  */	\
  F t_block_##N (void)	\
  {	\
    ATOMIC_BLOCK (ATOMIC_RESTORESTATE)	\
      {	\
        r##N = m##N.x;	\
        m##N.x = r##N + v##N;	\
      }	\
  }	\
  F t_blockret_##N (void) { r##N = blockret##N (); }	\
  F t_blockbrk_##N (void)	\
  {	\
    ATOMIC_BLOCK (ATOMIC_RESTORESTATE)	\
      {	\
        r##N = m##N.x;	\
        if (r##N == e##N)	\
          break;	\
        m##N.x = r##N + v##N;	\
      }	\
  }	\
  F t_blockin_##N (void)	\
  {	\
    ATOMIC_BLOCK (ATOMIC_RESTORESTATE)	\
      {	\
        ATOMIC_BLOCK (ATOMIC_RESTORESTATE)	\
          r##N = m##N.x;	\
        m##N.x = r##N + v##N;	\
      }	\
  }	\
  F t_blockon_##N (void)	\
  {	\
    ATOMIC_BLOCK (ATOMIC_FORCEON)	\
      {	\
        r##N = m##N.x;	\
        m##N.x = r##N + v##N;	\
      }	\
  }

/* A struct, which libgcc's any-size routines copy a byte at a time.  */
typedef struct { uint8_t b[6]; } T6;
struct { T6 before, x, after; } m6;
T6 v6, e6, r6;
uint8_t ok;
F t_load_6 (void) { __atomic_load (&m6.x, &r6, SC); }
F t_store_6 (void) { __atomic_store (&m6.x, &v6, SC); }
F t_xchg_6 (void) { __atomic_exchange (&m6.x, &v6, &r6, SC); }
F t_cas_6 (void)
{
  T6 e = e6;
  ok = __atomic_compare_exchange (&m6.x, &e, &v6, 0, SC, SC);
  r6 = e;
}

OPS (1)
OPS (2)
OPS (4)
OPS (8)

F t_plain_2 (void) { r2 = m2.x; m2.x = r2 + v2; }

int
main (void)
{
  return 0;
}
