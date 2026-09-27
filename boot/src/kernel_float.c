// kernel_float.c — the float text printer: $w_ftoa(v: f64, sig: i32)
// -> packed, with %.17g/%.9g semantics (f-style keeps one digit
// after the point; e-style when the decimal exponent < -4 or >= sig).
//
// Exact integer arithmetic (deterministic, no libm):
//   value = mant * 2^e  (mant < 2^53)
//   e >= 0: integer A = mant << e; digits by repeated long division
//   e <  0: integer part = mant >> -e (fits u64); fraction digits by
//           r = r*10; d = r >> -e; r &= mask over u32 words
// Rounding on the (sig+1)th digit is half-even with a sticky bit.
//
// Emission discipline (keeps label math trivially right): loops are
// do-while with the continue test at the bottom (`br 0` only) and an
// entry guard `if` when the body must not run for an empty range;
// early exits use `return`, never `br` past the innermost label.
//
// Scratch (under the 0x1000 pool base):
//   0x200..0x29F  FL_BIG   40 u32 words
//   0x2A0..0x2AF  cells: nd, X, N, sticky
//   0x400..0x5FF  FL_OUT   assembled text (0x500 also stages u64 digits)
//   0x600         carry slot; digits at 0x601.. (to 0x7FF)

#include "kernel.h"

#define FL_BIG 0x200
#define FL_CELLS 0x2A0
#define FL_OUT 0x400
#define FL_S 0x600
#define FL_BIG_WORDS 40

static void cell_store(WFunc *f, int which, uint32_t local) {
  wop_i32(f, OP_I32_CONST, FL_CELLS + 4 * which);
  wget_local(f, local);
  wmem(f, OP_I32_STORE, 2, 0);
}
static void cell_load(WFunc *f, int which, uint32_t local) {
  wop_i32(f, OP_I32_CONST, FL_CELLS + 4 * which);
  wmem(f, OP_I32_LOAD, 2, 0);
  wset_local(f, local);
}

// $w_fl_zero(p, words)
static WFunc *fl_zero(WModule *m) {
  static ValType p2i[2] = {VT_I32, VT_I32};
  WFunc *f = wfunc_new(m, "$w_fl_zero", p2i, 2, NULL, 0);
  wlocal(f, VT_I32); // 2: i
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 2);
  wloop(f);
  wget_local(f, 0);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wop_i32(f, OP_I32_CONST, 0);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 2);
  wget_local(f, 2);
  wget_local(f, 1);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  return f;
}

// $w_fl_iszero(p, words) -> i32
static WFunc *fl_iszero(WModule *m) {
  static ValType p2i[2] = {VT_I32, VT_I32};
  static ValType r1i[1] = {VT_I32};
  WFunc *f = wfunc_new(m, "$w_fl_iszero", p2i, 2, r1i, 1);
  wlocal(f, VT_I32); // 2: i
  wlocal(f, VT_I32); // 3: acc
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 2);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 3);
  wloop(f);
  wget_local(f, 3);
  wget_local(f, 0);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop(f, OP_I32_OR);
  wset_local(f, 3);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 2);
  wget_local(f, 2);
  wget_local(f, 1);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wget_local(f, 3);
  wop(f, OP_I32_EQZ);
  wend(f);
  return f;
}

// $w_fl_slide(p, words): every word moves up one place, w[0] = 0
static WFunc *fl_slide(WModule *m) {
  static ValType p2i[2] = {VT_I32, VT_I32};
  WFunc *f = wfunc_new(m, "$w_fl_slide", p2i, 2, NULL, 0);
  wlocal(f, VT_I32); // 2: i
  wget_local(f, 1);
  wset_local(f, 2);
  wget_local(f, 2);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wloop(f);
  wget_local(f, 0);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wget_local(f, 0);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD, 2, 0);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 2);
  wget_local(f, 2);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 0);
  wop_i32(f, OP_I32_CONST, 0);
  wmem(f, OP_I32_STORE, 2, 0);
  wend(f);
  return f;
}

// $w_fl_shl(p, words, bits): whole-array left shift (one slide per
// 32 bits, then one carry pass for bits % 32)
static WFunc *fl_shl(WModule *m, WFunc *k_slide) {
  static ValType p3i[3] = {VT_I32, VT_I32, VT_I32};
  WFunc *f = wfunc_new(m, "$w_fl_shl", p3i, 3, NULL, 0);
  wlocal(f, VT_I32); // 3: i
  wlocal(f, VT_I64); // 4: t
  wlocal(f, VT_I32); // 5: carry
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 32);
  wop(f, OP_I32_GE_S);
  wif_void(f);
  wloop(f);
  wget_local(f, 0);
  wget_local(f, 1);
  wcall(f, k_slide);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 32);
  wop(f, OP_I32_SUB);
  wset_local(f, 2);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 32);
  wop(f, OP_I32_GE_S);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 2);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  welse(f);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 5);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 3);
  wloop(f);
  wget_local(f, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop(f, OP_I64_EXTEND_I32_U);
  wget_local(f, 2);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_SHL);
  wget_local(f, 5);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_OR);
  wset_local(f, 4);
  wget_local(f, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wget_local(f, 4);
  wop(f, OP_I32_WRAP_I64);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 4);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHR_U);
  wop(f, OP_I32_WRAP_I64);
  wset_local(f, 5);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 3);
  wget_local(f, 3);
  wget_local(f, 1);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wget_local(f, 0);
  wget_local(f, 1);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wget_local(f, 5);
  wmem(f, OP_I32_STORE, 2, 0);
  wend(f);
  wend(f);
  return f;
}

// $w_fl_divmod10(p, words) -> i32 digit (quotient in place); the
// long division walks from the MOST significant word down
static WFunc *fl_divmod10(WModule *m) {
  static ValType p2i[2] = {VT_I32, VT_I32};
  static ValType r1i[1] = {VT_I32};
  WFunc *f = wfunc_new(m, "$w_fl_divmod10", p2i, 2, r1i, 1);
  wlocal(f, VT_I64); // 2: rem
  wlocal(f, VT_I32); // 3: i
  wlocal(f, VT_I64); // 4: cur
  wop_i64(f, OP_I64_CONST, 0);
  wset_local(f, 2);
  wget_local(f, 1);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 3);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_GE_S);
  wif_void(f);
  wloop(f);
  wget_local(f, 2);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wget_local(f, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_OR);
  wset_local(f, 4);
  wget_local(f, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wget_local(f, 4);
  wop_i64(f, OP_I64_CONST, 10);
  wop(f, OP_I64_DIV_U);
  wop(f, OP_I32_WRAP_I64);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 4);
  wop_i64(f, OP_I64_CONST, 10);
  wop(f, OP_I64_REM_U);
  wset_local(f, 2);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 3);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_GE_S);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 2);
  wop(f, OP_I32_WRAP_I64);
  wend(f);
  return f;
}

// $w_fl_digit(p, words, fbits) -> i32: F = F*10 (carry lands in
// w[words]); digit = bits [fbits, fbits+4); F masked below 2^fbits
static WFunc *fl_digit(WModule *m) {
  static ValType p3i[3] = {VT_I32, VT_I32, VT_I32};
  static ValType r1i[1] = {VT_I32};
  WFunc *f = wfunc_new(m, "$w_fl_digit", p3i, 3, r1i, 1);
  wlocal(f, VT_I32); // 3: i
  wlocal(f, VT_I64); // 4: carry / digit
  wlocal(f, VT_I64); // 5: cur
  wlocal(f, VT_I32); // 6: wi
  wlocal(f, VT_I32); // 7: s
  wlocal(f, VT_I64); // 8: acc

  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 3);
  wop_i64(f, OP_I64_CONST, 0);
  wset_local(f, 4);
  wloop(f);
  wget_local(f, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 10);
  wop(f, OP_I64_MUL);
  wget_local(f, 4);
  wop(f, OP_I64_ADD);
  wset_local(f, 5);
  wget_local(f, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wget_local(f, 5);
  wop(f, OP_I32_WRAP_I64);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 5);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHR_U);
  wset_local(f, 4);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 3);
  wget_local(f, 3);
  wget_local(f, 1);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wget_local(f, 0);
  wget_local(f, 1);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wget_local(f, 4);
  wop(f, OP_I32_WRAP_I64);
  wmem(f, OP_I32_STORE, 2, 0);

  // digit = bits [fbits, fbits+4); wi+1 <= words (the carry slot)
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 5);
  wop(f, OP_I32_SHR_U);
  wset_local(f, 6);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 31);
  wop(f, OP_I32_AND);
  wset_local(f, 7);
  wget_local(f, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop(f, OP_I64_EXTEND_I32_U);
  wget_local(f, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wop(f, OP_I64_OR);
  wset_local(f, 8);
  wget_local(f, 8);
  wget_local(f, 7);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_SHR_U);
  wop_i64(f, OP_I64_CONST, 15);
  wop(f, OP_I64_AND);
  wset_local(f, 4);

  // mask back below 2^fbits
  wget_local(f, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wget_local(f, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop_i32(f, OP_I32_CONST, 1);
  wget_local(f, 7);
  wop(f, OP_I32_SHL);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_AND);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 3);
  wget_local(f, 3);
  wget_local(f, 1);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop(f, OP_I32_LT_U);
  wif_void(f);
  wloop(f);
  wget_local(f, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_SHL);
  wop(f, OP_I32_ADD);
  wop_i32(f, OP_I32_CONST, 0);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 3);
  wget_local(f, 3);
  wget_local(f, 1);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);

  wget_local(f, 4);
  wop(f, OP_I32_WRAP_I64);
  wend(f);
  return f;
}

// $w_fl_round(sbase, nd, sig, N, sticky) -> newnd
static WFunc *fl_round(WModule *m) {
  static ValType p5i[5] = {VT_I32, VT_I32, VT_I32, VT_I32, VT_I32};
  static ValType r1i[1] = {VT_I32};
  WFunc *f = wfunc_new(m, "$w_fl_round", p5i, 5, r1i, 1);
  wlocal(f, VT_I32); // 5: i
  wlocal(f, VT_I32); // 6: up
  wlocal(f, VT_I32); // 7: d

  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_LT_S);
  wif_void(f);
  wget_local(f, 1);
  wret(f);
  wend(f);

  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 6);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 5);
  wop(f, OP_I32_GT_S);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, 1);
  wset_local(f, 6);
  wend(f);
  wget_local(f, 6);
  wop(f, OP_I32_EQZ);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 5);
  wop(f, OP_I32_EQ);
  wop(f, OP_I32_AND);
  wif_void(f);
  wget_local(f, 4);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, 1);
  wset_local(f, 6);
  welse(f);
  wget_local(f, 0);
  wget_local(f, 1);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_AND);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, 1);
  wset_local(f, 6);
  wend(f);
  wend(f);
  wend(f);
  wget_local(f, 6);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wget_local(f, 1);
  wret(f);
  wend(f);

  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 5);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_GE_S);
  wif_void(f);
  wloop(f);
  wget_local(f, 0);
  wget_local(f, 5);
  wop(f, OP_I32_ADD);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 47);
  wop(f, OP_I32_SUB);
  wset_local(f, 7);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 10);
  wop(f, OP_I32_LT_S);
  wif_void(f);
  wget_local(f, 0);
  wget_local(f, 5);
  wop(f, OP_I32_ADD);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 2);
  wret(f);
  wend(f);
  wget_local(f, 0);
  wget_local(f, 5);
  wop(f, OP_I32_ADD);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop_i32(f, OP_I32_CONST, 48);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 5);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_GE_S);
  wbr_if(f, 0);
  wend(f);
  wend(f);

  wget_local(f, 0);
  wop_i32(f, OP_I32_CONST, 49);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wend(f);
  return f;
}

// ------------------------------------------------------------ digits

// $w_fl_digits(mant: i64, e: i32, sig: i32): digit string at FL_S+1,
// results in the cells (nd, X, N, sticky)
static WFunc *fl_digits(WModule *m, WFunc *k_zero, WFunc *k_iszero,
                        WFunc *k_shl, WFunc *k_divmod, WFunc *k_digit) {
  static ValType p3[3] = {VT_I64, VT_I32, VT_I32};
  WFunc *f = wfunc_new(m, "$w_fl_digits", p3, 3, NULL, 0);
  wlocal(f, VT_I32); // 3: fbits
  wlocal(f, VT_I32); // 4: words
  wlocal(f, VT_I32); // 5: i
  wlocal(f, VT_I32); // 6: d
  wlocal(f, VT_I32); // 7: nd
  wlocal(f, VT_I32); // 8: X
  wlocal(f, VT_I32); // 9: N
  wlocal(f, VT_I32); // 10: sticky
  wlocal(f, VT_I64); // 11: integer part (u64)
  wlocal(f, VT_I32); // 12: p (backward cursor)
  wlocal(f, VT_I32); // 13: S (forward cursor)
  wlocal(f, VT_I32); // 14: done

  wop_i32(f, OP_I32_CONST, FL_S + 1);
  wset_local(f, 13);
  wop_i32(f, OP_I32_CONST, -1);
  wset_local(f, 9);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 10);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 7);

  wget_local(f, 1);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_GE_S);
  wif_void(f);
  // ---------------- integer path: A = mant << e
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wop_i32(f, OP_I32_CONST, FL_BIG_WORDS);
  wcall(f, k_zero);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wget_local(f, 0);
  wop(f, OP_I32_WRAP_I64);
  wmem(f, OP_I32_STORE, 2, 0);
  wop_i32(f, OP_I32_CONST, FL_BIG + 4);
  wget_local(f, 0);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHR_U);
  wop(f, OP_I32_WRAP_I64);
  wmem(f, OP_I32_STORE, 2, 0);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wop_i32(f, OP_I32_CONST, FL_BIG_WORDS - 1);
  wget_local(f, 1);
  wcall(f, k_shl);
  wop_i32(f, OP_I32_CONST, 0x7FF);
  wset_local(f, 12);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wop_i32(f, OP_I32_CONST, FL_BIG_WORDS - 1);
  wcall(f, k_iszero);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wloop(f);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wop_i32(f, OP_I32_CONST, FL_BIG_WORDS - 1);
  wcall(f, k_divmod);
  wset_local(f, 6);
  wget_local(f, 12);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 12);
  wget_local(f, 12);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 7);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wop_i32(f, OP_I32_CONST, FL_BIG_WORDS - 1);
  wcall(f, k_iszero);
  wop(f, OP_I32_EQZ);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 5);
  wget_local(f, 5);
  wget_local(f, 7);
  wop(f, OP_I32_LT_U);
  wif_void(f);
  wloop(f);
  wop_i32(f, OP_I32_CONST, FL_S + 1);
  wget_local(f, 5);
  wop(f, OP_I32_ADD);
  wget_local(f, 12);
  wget_local(f, 5);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 5);
  wget_local(f, 7);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 7);
  wset_local(f, 8); // X = nd
  wget_local(f, 7);
  wget_local(f, 2);
  wop(f, OP_I32_GT_U);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, FL_S + 1);
  wget_local(f, 2);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_SUB);
  wset_local(f, 9);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 10);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 5);
  wget_local(f, 7);
  wop(f, OP_I32_LT_U);
  wif_void(f);
  wloop(f);
  wop_i32(f, OP_I32_CONST, FL_S + 1);
  wget_local(f, 5);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_SUB);
  wget_local(f, 10);
  wop(f, OP_I32_OR);
  wset_local(f, 10);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 5);
  wget_local(f, 7);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wend(f);
  // nd = min(nd, sig)
  wget_local(f, 7);
  wget_local(f, 2);
  wop(f, OP_I32_GT_U);
  wif_void(f);
  wget_local(f, 2);
  wset_local(f, 7);
  wend(f);
  welse(f);
  // ---------------- fractional path
  wop_i32(f, OP_I32_CONST, 0);
  wget_local(f, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 3);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 5);
  wop(f, OP_I32_SHR_U);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 4);
  // integer part digits (u64) backward at 0x500
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 64);
  wop(f, OP_I32_GE_S);
  wif_void(f);
  wop_i64(f, OP_I64_CONST, 0); // mant < 2^53 < 2^fbits
  wset_local(f, 11);
  welse(f);
  wget_local(f, 0);
  wget_local(f, 3);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_SHR_U);
  wset_local(f, 11);
  wend(f);
  wop_i32(f, OP_I32_CONST, 0x500);
  wset_local(f, 12);
  wget_local(f, 11);
  wop(f, OP_I64_EQZ);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wloop(f);
  wget_local(f, 12);
  wget_local(f, 11);
  wop_i64(f, OP_I64_CONST, 10);
  wop(f, OP_I64_REM_U);
  wop(f, OP_I32_WRAP_I64);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 12);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 12);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 7);
  wget_local(f, 11);
  wop_i64(f, OP_I64_CONST, 10);
  wop(f, OP_I64_DIV_U);
  wtee_local(f, 11);
  wop(f, OP_I64_EQZ);
  wop(f, OP_I32_EQZ);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 5);
  wget_local(f, 5);
  wget_local(f, 7);
  wop(f, OP_I32_LT_U);
  wif_void(f);
  wloop(f);
  wget_local(f, 13);
  wget_local(f, 12);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wtee_local(f, 12);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 13);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 13);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 5);
  wget_local(f, 7);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 7);
  wset_local(f, 8); // X = digits(I); the I==0 case walks negative

  // remainder bigint = mant mod 2^fbits
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wop_i32(f, OP_I32_CONST, FL_BIG_WORDS);
  wcall(f, k_zero);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wget_local(f, 0);
  wop(f, OP_I32_WRAP_I64);
  wmem(f, OP_I32_STORE, 2, 0);
  wop_i32(f, OP_I32_CONST, FL_BIG + 4);
  wget_local(f, 0);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHR_U);
  wop(f, OP_I32_WRAP_I64);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 32);
  wop(f, OP_I32_LE_S);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, FL_BIG + 4);
  wop_i32(f, OP_I32_CONST, 0);
  wmem(f, OP_I32_STORE, 2, 0);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop_i32(f, OP_I32_CONST, 1);
  wget_local(f, 3);
  wop(f, OP_I32_SHL);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_AND);
  wmem(f, OP_I32_STORE, 2, 0);
  welse(f);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 64);
  wop(f, OP_I32_LE_S);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, FL_BIG + 4);
  wop_i32(f, OP_I32_CONST, FL_BIG + 4);
  wmem(f, OP_I32_LOAD, 2, 0);
  wop_i32(f, OP_I32_CONST, 1);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 32);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_SHL);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_AND);
  wmem(f, OP_I32_STORE, 2, 0);
  wend(f);
  wend(f);

  // fraction walk: while (F != 0 && nd < sig+1) pull a digit
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wget_local(f, 4);
  wcall(f, k_iszero);
  wop(f, OP_I32_EQZ);
  wget_local(f, 7);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop(f, OP_I32_LT_U);
  wop(f, OP_I32_AND);
  wif_void(f);
  wloop(f);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wget_local(f, 4);
  wget_local(f, 3);
  wcall(f, k_digit);
  wset_local(f, 6);
  wget_local(f, 7);
  wop(f, OP_I32_EQZ);
  wget_local(f, 6);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_AND);
  wif_void(f);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 8);
  welse(f);
  wget_local(f, 13);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 13);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 13);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 7);
  wend(f);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wget_local(f, 4);
  wcall(f, k_iszero);
  wop(f, OP_I32_EQZ);
  wget_local(f, 7);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop(f, OP_I32_LT_U);
  wop(f, OP_I32_AND);
  wbr_if(f, 0);
  wend(f);
  wend(f);

  // N from the (sig+1)th digit when the count stopped the walk;
  // sticky = a nonzero remainder beyond it
  wget_local(f, 7);
  wget_local(f, 2);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop(f, OP_I32_EQ);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, FL_S + 1);
  wget_local(f, 2);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_SUB);
  wset_local(f, 9);
  wop_i32(f, OP_I32_CONST, FL_BIG);
  wget_local(f, 4);
  wcall(f, k_iszero);
  wop(f, OP_I32_EQZ);
  wset_local(f, 10);
  wend(f);
  wget_local(f, 7);
  wget_local(f, 2);
  wop(f, OP_I32_GT_U);
  wif_void(f);
  wget_local(f, 2);
  wset_local(f, 7);
  wend(f);
  wend(f); // the e >= 0 path split

  cell_store(f, 0, 7);
  cell_store(f, 1, 8);
  cell_store(f, 2, 9);
  cell_store(f, 3, 10);
  wend(f);
  return f;
}

// ------------------------------------------------------------ assemble

// $w_fl_assemble(sign, sig) -> packed
static WFunc *fl_assemble(WModule *m) {
  static ValType p2i[2] = {VT_I32, VT_I32};
  static ValType r1l[1] = {VT_I64};
  WFunc *f = wfunc_new(m, "$w_fl_assemble", p2i, 2, r1l, 1);
  wlocal(f, VT_I32); // 2: nd
  wlocal(f, VT_I32); // 3: X
  wlocal(f, VT_I32); // 4: exp (X-1)
  wlocal(f, VT_I32); // 5: len
  wlocal(f, VT_I32); // 6: p (write cursor)
  wlocal(f, VT_I32); // 7: i
  wlocal(f, VT_I32); // 8: end (stripped)
  wlocal(f, VT_I32); // 9: base (digit string)

  cell_load(f, 0, 2);
  cell_load(f, 1, 3);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 5);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wset_local(f, 6);
  // a rippled carry leaves sig+1 digits starting at FL_S (X grows)
  wop_i32(f, OP_I32_CONST, FL_S + 1);
  wset_local(f, 9);
  wget_local(f, 2);
  wget_local(f, 1);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop(f, OP_I32_EQ);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, FL_S);
  wset_local(f, 9);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 3);
  wend(f);

  wget_local(f, 0);
  wif_void(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x2D);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wset_local(f, 5);
  wend(f);

  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 4);

  wget_local(f, 4);
  wop_i32(f, OP_I32_CONST, -4);
  wop(f, OP_I32_LT_S);
  wget_local(f, 4);
  wget_local(f, 1);
  wop(f, OP_I32_GE_S);
  wop(f, OP_I32_OR);
  wif_void(f);
  // ---------------- e-style
  wget_local(f, 6);
  wget_local(f, 9);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wset_local(f, 5);
  // strip trailing zeros past the first digit
  wget_local(f, 2);
  wset_local(f, 8);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_GE_U);
  wget_local(f, 9);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_EQ);
  wop(f, OP_I32_AND);
  wif_void(f);
  wloop(f);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 8);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_GE_U);
  wget_local(f, 9);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_EQ);
  wop(f, OP_I32_AND);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  // fraction digits after '.'
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_GT_U);
  wif_void(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x2E);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wset_local(f, 7);
  wget_local(f, 7);
  wget_local(f, 8);
  wop(f, OP_I32_LT_U);
  wif_void(f);
  wloop(f);
  wget_local(f, 6);
  wget_local(f, 9);
  wget_local(f, 7);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 7);
  wget_local(f, 7);
  wget_local(f, 8);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wend(f);
  // 'e' + exponent
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x65);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 4);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_LT_S);
  wif_void(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x2D);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0);
  wget_local(f, 4);
  wop(f, OP_I32_SUB);
  wset_local(f, 4);
  welse(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x2B); // '+'
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wend(f);
  wop_i32(f, OP_I32_CONST, 0x500);
  wset_local(f, 7);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 8);
  wget_local(f, 4);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wloop(f);
  wget_local(f, 7);
  wget_local(f, 4);
  wop_i32(f, OP_I32_CONST, 10);
  wop(f, OP_I32_REM_U);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 7);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 8);
  wget_local(f, 4);
  wop_i32(f, OP_I32_CONST, 10);
  wop(f, OP_I32_DIV_U);
  wtee_local(f, 4);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_EQ);
  wif_void(f);
  // single exponent digit: prepend '0'
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x30);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wend(f);
  wget_local(f, 8);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wloop(f);
  wget_local(f, 6);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wtee_local(f, 7);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 8);
  wget_local(f, 8);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  welse(f);
  // ---------------- f-style (three disjoint guarded cases)
  // case 1: X <= 0 — "0." + (-X zeros) + stripped digits
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_GT_S);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x30);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x2E);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wop_i32(f, OP_I32_CONST, 2);
  wset_local(f, 5);
  wop_i32(f, OP_I32_CONST, 0);
  wget_local(f, 3);
  wop(f, OP_I32_SUB);
  wset_local(f, 7);
  wget_local(f, 7);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wloop(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x30);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 7);
  wget_local(f, 7);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 2);
  wset_local(f, 8);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_GT_U);
  wget_local(f, 9);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_EQ);
  wop(f, OP_I32_AND);
  wif_void(f);
  wloop(f);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 8);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_GT_U);
  wget_local(f, 9);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_EQ);
  wop(f, OP_I32_AND);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 7);
  wget_local(f, 7);
  wget_local(f, 8);
  wop(f, OP_I32_LT_U);
  wif_void(f);
  wloop(f);
  wget_local(f, 6);
  wget_local(f, 9);
  wget_local(f, 7);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 7);
  wget_local(f, 7);
  wget_local(f, 8);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wend(f);

  // case 2: 0 < X < nd — point inside, trailing zeros stripped
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 0);
  wop(f, OP_I32_GT_S);
  wget_local(f, 3);
  wget_local(f, 2);
  wop(f, OP_I32_LT_U);
  wop(f, OP_I32_AND);
  wif_void(f);
  wget_local(f, 2);
  wset_local(f, 8);
  wget_local(f, 8);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop(f, OP_I32_GT_U);
  wget_local(f, 9);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_EQ);
  wop(f, OP_I32_AND);
  wif_void(f);
  wloop(f);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 8);
  wget_local(f, 8);
  wget_local(f, 3);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wop(f, OP_I32_GT_U);
  wget_local(f, 9);
  wget_local(f, 8);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wop_i32(f, OP_I32_CONST, 48);
  wop(f, OP_I32_EQ);
  wop(f, OP_I32_AND);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 7);
  wget_local(f, 7);
  wget_local(f, 8);
  wop(f, OP_I32_LT_U);
  wif_void(f);
  wloop(f);
  wget_local(f, 7);
  wget_local(f, 3);
  wop(f, OP_I32_EQ);
  wif_void(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x2E);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wend(f);
  wget_local(f, 6);
  wget_local(f, 9);
  wget_local(f, 7);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 7);
  wget_local(f, 7);
  wget_local(f, 8);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wend(f);

  // case 3: X >= nd — all digits, zeros, then ".0"
  wget_local(f, 3);
  wget_local(f, 2);
  wop(f, OP_I32_GE_S);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, 7);
  wget_local(f, 7);
  wget_local(f, 2);
  wop(f, OP_I32_LT_U);
  wif_void(f);
  wloop(f);
  wget_local(f, 6);
  wget_local(f, 9);
  wget_local(f, 7);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_LOAD8_U, 0, 0);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 7);
  wget_local(f, 7);
  wget_local(f, 2);
  wop(f, OP_I32_LT_U);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 3);
  wget_local(f, 2);
  wop(f, OP_I32_SUB);
  wset_local(f, 7);
  wget_local(f, 7);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wloop(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x30);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wget_local(f, 7);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SUB);
  wset_local(f, 7);
  wget_local(f, 7);
  wop(f, OP_I32_EQZ);
  wop(f, OP_I32_EQZ);
  wbr_if(f, 0);
  wend(f);
  wend(f);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x2E);
  wmem(f, OP_I32_STORE8, 0, 0);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 0x30);
  wmem(f, OP_I32_STORE8, 0, 1);
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_ADD);
  wset_local(f, 6);
  wget_local(f, 5);
  wop_i32(f, OP_I32_CONST, 2);
  wop(f, OP_I32_ADD);
  wset_local(f, 5);
  wend(f);
  wend(f); // the style split

  // pack: len from the cursor (it tracked every write)
  wget_local(f, 6);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop(f, OP_I32_SUB);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wop(f, OP_I64_OR);
  wend(f);
  return f;
}

// ------------------------------------------------------------ entry

void kernel_float_emit(WModule *m, Kfns *k) {
  WFunc *k_zero = fl_zero(m);
  WFunc *k_iszero = fl_iszero(m);
  WFunc *k_slide = fl_slide(m);
  WFunc *k_shl = fl_shl(m, k_slide);
  WFunc *k_divmod = fl_divmod10(m);
  WFunc *k_digit = fl_digit(m);
  WFunc *k_round = fl_round(m);
  WFunc *k_digits =
      fl_digits(m, k_zero, k_iszero, k_shl, k_divmod, k_digit);
  WFunc *k_asm = fl_assemble(m);

  static ValType p_f64_i32[2] = {VT_F64, VT_I32};
  static ValType r1l[1] = {VT_I64};
  k->ftoa = wfunc_new(m, "$w_ftoa", p_f64_i32, 2, r1l, 1);
  WFunc *f = k->ftoa;
  wlocal(f, VT_I64); // 2: bits
  wlocal(f, VT_I32); // 3: sign
  wlocal(f, VT_I32); // 4: expb
  wlocal(f, VT_I64); // 5: mant
  wlocal(f, VT_I32); // 6: e (then nd)
  wlocal(f, VT_I32); // 7: len (specials; then sticky)

  wget_local(f, 0);
  wop(f, OP_I64_REINTERPRET_F64);
  wset_local(f, 2);
  wget_local(f, 2);
  wop_i64(f, OP_I64_CONST, 63);
  wop(f, OP_I64_SHR_U);
  wop(f, OP_I32_WRAP_I64);
  wset_local(f, 3);
  wget_local(f, 2);
  wop_i64(f, OP_I64_CONST, 52);
  wop(f, OP_I64_SHR_U);
  wop_i64(f, OP_I64_CONST, 0x7FF);
  wop(f, OP_I64_AND);
  wop(f, OP_I32_WRAP_I64);
  wset_local(f, 4);
  wget_local(f, 2);
  wop_i64(f, OP_I64_CONST, 0xFFFFFFFFFFFFF);
  wop(f, OP_I64_AND);
  wset_local(f, 5);

  // inf / nan
  wget_local(f, 4);
  wop_i32(f, OP_I32_CONST, 0x7FF);
  wop(f, OP_I32_EQ);
  wif_void(f);
  wget_local(f, 5);
  wop(f, OP_I64_EQZ);
  wif_void(f);
  wget_local(f, 3);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop_i32(f, OP_I32_CONST, 0x69); // 'i'
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 1);
  wop_i32(f, OP_I32_CONST, 0x6E); // 'n'
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 2);
  wop_i32(f, OP_I32_CONST, 0x66); // 'f'
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, 3);
  wset_local(f, 7);
  welse(f);
  wop_i32(f, OP_I32_CONST, FL_OUT + 1);
  wop_i32(f, OP_I32_CONST, 0x69);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 2);
  wop_i32(f, OP_I32_CONST, 0x6E);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 3);
  wop_i32(f, OP_I32_CONST, 0x66);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop_i32(f, OP_I32_CONST, 0x2D); // '-'
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, 4);
  wset_local(f, 7);
  wend(f);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wget_local(f, 7);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_OR);
  wret(f);
  welse(f);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop_i32(f, OP_I32_CONST, 0x6E); // 'n'
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 1);
  wop_i32(f, OP_I32_CONST, 0x61); // 'a'
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 2);
  wop_i32(f, OP_I32_CONST, 0x6E);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wop_i64(f, OP_I64_CONST, 3);
  wop(f, OP_I64_OR);
  wret(f);
  wend(f);
  wend(f);

  // zero
  wget_local(f, 4);
  wop(f, OP_I32_EQZ);
  wget_local(f, 5);
  wop(f, OP_I64_EQZ);
  wop(f, OP_I32_AND);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, FL_OUT + 2);
  wop_i32(f, OP_I32_CONST, 0x30); // '0'
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 1);
  wop_i32(f, OP_I32_CONST, 0x2E); // '.'
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop_i32(f, OP_I32_CONST, 0x30);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, 3);
  wset_local(f, 7);
  wget_local(f, 3);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  welse(f);
  wop_i32(f, OP_I32_CONST, FL_OUT + 3);
  wop_i32(f, OP_I32_CONST, 0x30);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 2);
  wop_i32(f, OP_I32_CONST, 0x2E);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT + 1);
  wop_i32(f, OP_I32_CONST, 0x30);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop_i32(f, OP_I32_CONST, 0x2D);
  wmem(f, OP_I32_STORE8, 0, 0);
  wop_i32(f, OP_I32_CONST, 4);
  wset_local(f, 7);
  wend(f);
  wop_i32(f, OP_I32_CONST, FL_OUT);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wget_local(f, 7);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_OR);
  wret(f);
  wend(f);

  // decompose
  wget_local(f, 4);
  wop(f, OP_I32_EQZ);
  wif_void(f);
  wop_i32(f, OP_I32_CONST, -1074);
  wset_local(f, 6);
  welse(f);
  wget_local(f, 4);
  wop_i32(f, OP_I32_CONST, 1075);
  wop(f, OP_I32_SUB);
  wset_local(f, 6);
  wget_local(f, 5);
  wop_i64(f, OP_I64_CONST, 0x10000000000000);
  wop(f, OP_I64_OR);
  wset_local(f, 5);
  wend(f);

  wget_local(f, 5);
  wget_local(f, 6);
  wget_local(f, 1);
  wcall(f, k_digits);
  wop_i32(f, OP_I32_CONST, FL_S);
  cell_load(f, 0, 6); // nd (local 6: e is dead)
  wget_local(f, 6);
  wget_local(f, 1);
  cell_load(f, 2, 4); // N (local 4: expb is dead)
  wget_local(f, 4);
  cell_load(f, 3, 7); // sticky (local 7: len is dead)
  wget_local(f, 7);
  wcall(f, k_round);
  wop_i32(f, OP_I32_CONST, FL_CELLS);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, 3);
  wget_local(f, 1);
  wcall(f, k_asm);
  wend(f);
}

// debug hook: hand out the $w_fl_digits handle
void kernel_float_debug_digits(WModule *m, WFunc **out) {
  WFunc *k_zero = fl_zero(m);
  WFunc *k_iszero = fl_iszero(m);
  WFunc *k_slide = fl_slide(m);
  WFunc *k_shl = fl_shl(m, k_slide);
  WFunc *k_divmod = fl_divmod10(m);
  WFunc *k_digit = fl_digit(m);
  *out = fl_digits(m, k_zero, k_iszero, k_shl, k_divmod, k_digit);
}

// debug hook: hand out the $w_fl_round handle
void kernel_float_debug_round(WModule *m, WFunc **out) { *out = fl_round(m); }

// debug hook: hand out shl + slide handles
void kernel_float_debug_shl(WModule *m, WFunc **shl, WFunc **slide) {
  WFunc *sd = fl_slide(m);
  *slide = sd;
  *shl = fl_shl(m, sd);
}

// debug hook: hand out the digit helper
void kernel_float_debug_digit(WModule *m, WFunc **out) { *out = fl_digit(m); }

// debug hook: hand out divmod + iszero
void kernel_float_debug_divmod(WModule *m, WFunc **dm, WFunc **iz) {
  *dm = fl_divmod10(m);
  *iz = fl_iszero(m);
}
