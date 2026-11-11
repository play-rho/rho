// kernel_flt.c — the kernel's float-text and format-directive
// families (the kernel.c split): the exact rational digit generator
// (bignum long division, 17 significant digits + guard, half-even)
// and the F1.5 render tails (sprint_bits, sprint_f64_fix, sb_fill,
// sb_zfill). Mirrors the self side's backends/wasm/kernel_flt.rho.
// Pure move from kernel.c — no byte of emitted kernel changes.

#include "kernel_i.h"

// ---- float text: exact rational digit generation --------------------------------------
//
// v = m × 2^e exactly (m odd after normalization). Long division of
// R/S (S scaled by powers of ten) yields the significant decimal
// digits exactly; 17 digits + one guard digit, round-half-even,
// trailing zeros trimmed — text that always round-trips. Bignums are
// K_FLT_LIMBS u32 limbs, little-endian base 2^32, zero padded.

// bn_set64(dst, v): v as limbs, rest zeroed
void build_bn_set64(KFn *f) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I64;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I64;   // 2: v
    f->locals[1] = VT_I32;   // 3: i
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 32); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 2); k(f, OP_LOCAL_SET, 3);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
}

// bn_shl(dst, bits): in-place shift left (bits ≤ ~1100)
void build_bn_shl(KFn *f) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->n = 0;
    f->nlocals = 5;
    f->locals[0] = VT_I32;   // 2: q
    f->locals[1] = VT_I32;   // 3: r
    f->locals[2] = VT_I32;   // 4: i
    f->locals[3] = VT_I64;   // 5: carry
    f->locals[4] = VT_I64;   // 6: t
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 5); k(f, OP_I32_SHR_U, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 31); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 3);
    // limb move: for i = 95 down to 0: dst[i] = i >= q ? dst[i-q] : 0
    k(f, OP_I32_CONST, K_FLT_LIMBS - 1); k(f, OP_LOCAL_SET, 4);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_GE_S, 0);
    k_t(f, OP_IF, VT_I32);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD, 0);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // bit shift within limbs
    k(f, OP_LOCAL_GET, 3);
    k_v(f, OP_IF);
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 5);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 4);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0);
    k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_SHL, 0);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_OR, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I64_CONST, 32); k(f, OP_I64_SHR_U, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);
}

// bn_mul10(dst): in place
void build_bn_mul10(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 1: i
    f->locals[1] = VT_I64;   // 2: carry
    f->locals[2] = VT_I64;   // 3: t
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 2);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 1);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0);
    k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_CONST, 10); k(f, OP_I64_MUL, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 32); k(f, OP_I64_SHR_U, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
}

// bn_cmp(a, b) -> i32 (-1 / 0 / 1), top limb first
void build_bn_cmp(KFn *f) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 2: i
    f->locals[1] = VT_I32;   // 3: x
    f->locals[2] = VT_I32;   // 4: y
    k(f, OP_I32_CONST, K_FLT_LIMBS - 1); k(f, OP_LOCAL_SET, 2);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0); k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0); k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, -1); k(f, OP_I32_CONST, 1);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_LT_U, 0);
    k(f, OP_SELECT, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, 0);
}

// bn_sub(a, b): a -= b (caller guarantees a >= b)
void build_bn_sub(KFn *f) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 2: i
    f->locals[1] = VT_I64;   // 3: borrow
    f->locals[2] = VT_I64;   // 4: t
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 3);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 2);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0);
    k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0);
    k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k(f, OP_I64_EXTEND_I32_S, 0);   // borrow = t < 0 ? 1 : 0
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
}

// bn_is_zero(a) -> i32
void build_bn_is_zero(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // 1: i
    f->locals[1] = VT_I32;   // 2: v
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 1);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0); k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, 1);
}

// One byte at the cursor (local 4), then cursor++.
#define KF_PUT(f, ch) do { \
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, (ch)); k(f, OP_I32_STORE8, 0); \
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 4); \
} while (0)

// '0' + dig[i] at the cursor (i = local 5), then cursor++.
#define KF_PUT_DIG(f) do { \
    k(f, OP_LOCAL_GET, 4); \
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_I32_ADD, 0); \
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); \
    k(f, OP_I32_STORE8, 0); \
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 4); \
} while (0)

// while (i < LIMIT) { PUT_DIG; i++ } — LIMIT_PUSH pushes the limit.
#define KF_DIG_LOOP(f, LIMIT_PUSH) do { \
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 5); \
    K_BLOCK_LOOP(f); \
    k(f, OP_LOCAL_GET, 5); LIMIT_PUSH; k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1); \
    KF_PUT_DIG(f); \
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 5); \
    k(f, OP_BR, 0); \
    K_END_BLOCK_LOOP(f); \
} while (0)

// while (i < LIMIT) { put('0'); i++ }
#define KF_ZERO_LOOP(f, LIMIT_PUSH) do { \
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 5); \
    K_BLOCK_LOOP(f); \
    k(f, OP_LOCAL_GET, 5); LIMIT_PUSH; k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1); \
    KF_PUT(f, '0'); \
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 5); \
    k(f, OP_BR, 0); \
    K_END_BLOCK_LOOP(f); \
} while (0)

// '0' + dig[0] at the cursor (scientific first digit)
#define KF_PUT_DIG0(f) do { \
    k(f, OP_LOCAL_GET, 4); \
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_I32_LOAD8_U, 0); \
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); \
    k(f, OP_I32_STORE8, 0); \
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 4); \
} while (0)

// fmt_f64_digits(fd, n, X, sign): text from the digit scratch into the
// number buffer; exp10 = X-1; fixed notation in [-4, 21), else
// scientific. Integral values keep a trailing ".0".
void build_fmt_f64_digits(KFn *f, KCtx ctx, bool sprint) {
    f->nparams = 4;
    f->nresults = sprint ? 2 : 0;
    if (sprint) {
        f->results[0] = VT_I32;
        f->results[1] = VT_I32;
    }
    f->params[0] = VT_I32;   // fd
    f->params[1] = VT_I32;   // n (significant digits)
    f->params[2] = VT_I32;   // X (integer-part digit count)
    f->params[3] = VT_I32;   // sign
    f->n = 0;
    f->nlocals = 4;
    f->locals[0] = VT_I32;   // 4: cursor
    f->locals[1] = VT_I32;   // 5: i
    f->locals[2] = VT_I32;   // 6: exp10
    f->locals[3] = VT_I32;   // 7: (spare)
    k(f, OP_I32_CONST, 1280); k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 3);
    k_v(f, OP_IF);
    KF_PUT(f, '-');
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 6);
    // fixed when -4 <= exp10 <= 20 (integral floats stay decimal)
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, -4); k(f, OP_I32_GE_S, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 21); k(f, OP_I32_LT_S, 0);
    k(f, OP_I32_AND, 0);
    k_v(f, OP_IF);
    // ---- fixed ----
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    // exp10 < 0: "0." zeros digits
    KF_PUT(f, '0'); KF_PUT(f, '.');
    // count = -exp10 - 1 (local 7)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0); k(f, OP_LOCAL_SET, 7);
    KF_ZERO_LOOP(f, (k(f, OP_LOCAL_GET, 7), (void)0));
    KF_DIG_LOOP(f, (k(f, OP_LOCAL_GET, 1), (void)0));
    k(f, OP_ELSE, 0);
    // exp10 >= n-1  (exp10 - n + 1 >= 0)
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // integral: digits, zeros, ".0"
    KF_DIG_LOOP(f, (k(f, OP_LOCAL_GET, 1), (void)0));
    // count = exp10 - (n-1) into local 7
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, 7);
    KF_ZERO_LOOP(f, (k(f, OP_LOCAL_GET, 7), (void)0));
    KF_PUT(f, '.'); KF_PUT(f, '0');
    k(f, OP_ELSE, 0);
    // split: digits[0..exp10], '.', digits[exp10+1..n)
    KF_DIG_LOOP(f, (k(f, OP_LOCAL_GET, 6), k(f, OP_I32_CONST, 1),
                  k(f, OP_I32_ADD, 0), (void)0));
    KF_PUT(f, '.');
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    KF_PUT_DIG(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_ELSE, 0);
    // ---- scientific: d[.ddd]e±X ----
    KF_PUT_DIG0(f);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_GT_S, 0);
    k_v(f, OP_IF);
    KF_PUT(f, '.');
    // i = 1; while i < n: put digit
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    KF_PUT_DIG(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);   // IF(n > 1)
    KF_PUT(f, 'e');
    // exponent: '-' then magnitude, 1-3 digits
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    KF_PUT(f, '-');
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 100);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // three digits: hundreds, tens, ones (308 -> "3", "0", "8")
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 100); k(f, OP_I32_DIV_U, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 100); k(f, OP_I32_REM_U, 0);
    k(f, OP_I32_CONST, 10); k(f, OP_I32_DIV_U, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 10); k(f, OP_I32_REM_U, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 10);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // two digits
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 10); k(f, OP_I32_DIV_U, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 10); k(f, OP_I32_REM_U, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // ones digit
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);   // IF(fixed) vs scientific
    // iovec + one write — or the sprint form returns the (ptr, len)
    if (sprint) {
        k(f, OP_I32_CONST, 1280);
        k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1280); k(f, OP_I32_SUB, 0);
        return;
    }
    k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1280); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1280); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
}


// R = R×10; d (local 7) = floor(R/S); R = remainder
#define KF_NEXT_DIG(f, ctx) do { \
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_CALL, (ctx).bn_mul10); \
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 7); \
    K_BLOCK_LOOP(f); \
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, K_FLT_S); \
    k(f, OP_CALL, (ctx).bn_cmp); k(f, OP_I32_CONST, 0); \
    k(f, OP_I32_LT_S, 0); k(f, OP_BR_IF, 1); \
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, K_FLT_S); \
    k(f, OP_CALL, (ctx).bn_sub); \
    k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 7); \
    k(f, OP_BR, 0); \
    K_END_BLOCK_LOOP(f); \
} while (0)

// store byte (val) at K_FLT_DIG + (idx_local) — push val first
#define KF_STORE_DIG(f, IDX_LOCAL, VAL_PUSH) do { \
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, IDX_LOCAL); \
    k(f, OP_I32_ADD, 0); VAL_PUSH; k(f, OP_I32_STORE8, 0); \
} while (0)

// print_f64(fd, v): exact text of v, one fd_write.
void build_print_f64(KFn *f, KCtx ctx, bool sprint) {
    f->nparams = 2;
    f->params[0] = VT_I32;   // fd (unused in sprint mode)
    f->params[1] = VT_F64;
    f->nresults = sprint ? 2 : 0;
    if (sprint) {
        f->results[0] = VT_I32;
        f->results[1] = VT_I32;
    }
    f->n = 0;
    f->nlocals = 15;
    f->locals[0] = VT_I64;   // 2: bits
    f->locals[1] = VT_I64;   // 3: m (odd mantissa)
    f->locals[2] = VT_I64;   // 4: E (binary exponent)
    f->locals[3] = VT_I64;   // 5: X (decimal integer-digit count)
    f->locals[4] = VT_I32;   // 6: i
    f->locals[5] = VT_I32;   // 7: d
    f->locals[6] = VT_I32;   // 8: n
    f->locals[7] = VT_I32;   // 9: sign
    f->locals[8] = VT_I32;   // 10: round_up
    f->locals[9] = VT_I32;   // 11: j
    f->locals[10] = VT_I32;  // 12: expf
    // the integral fast path's seats (the exact-17 lane's bypass)
    f->locals[11] = VT_I64;  // 13: t (the integral value, then its magnitude)
    f->locals[12] = VT_I32;  // 14: d (integer digit count)
    f->locals[13] = VT_I32;  // 15: dig cursor (fills dig[d-1..0])
    f->locals[14] = VT_I64;  // 16: u (the digit-count walk's copy)

    // specials: exponent all ones -> inf / nan
    k(f, OP_LOCAL_GET, 1); k(f, OP_I64_REINTERPRET_F64, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x7FF0000000000000ULL); k(f, OP_I64_AND, 0);
    k(f, OP_I64_CONST, (u64)0x7FF0000000000000ULL); k(f, OP_I64_EQ, 0);
    k_v(f, OP_IF);
    {
        // frac != 0 -> "nan" (payload bits live in the HIGH half —
        // test the i64 for zero, not its wrapped low 32)
        k(f, OP_LOCAL_GET, 2);
        k(f, OP_I64_CONST, (u64)0x000FFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
        k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0);
        k_v(f, OP_IF);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, 'a'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        if (sprint) {
            k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, 3);
            k(f, OP_RETURN, 0);
        } else {
        k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1280); k(f, OP_I32_STORE, 0);
        k(f, OP_I32_CONST, 1796); k(f, OP_I32_CONST, 3); k(f, OP_I32_STORE, 0);
        k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
        k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
        k(f, OP_RETURN, 0);
        }
        k(f, OP_END, 0);
        // inf: "inf" at 1281..1283, '-' at 1280 when signed
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k_v(f, OP_IF);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '-'); k(f, OP_I32_STORE8, 0);
        k(f, OP_ELSE, 0);
        k(f, OP_END, 0);
        k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, 'i'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1283); k(f, OP_I32_CONST, 'f'); k(f, OP_I32_STORE8, 0);
        // ptr = signed ? 1280 : 1281; len = signed ? 4 : 3
        // (address first, then the value — i32.store pops [addr, value])
        if (sprint) {
            k(f, OP_I32_CONST, 1280);
            k(f, OP_I32_CONST, 1281);
            k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0);
            k(f, OP_I64_LT_S, 0);
            k(f, OP_SELECT, 0);
            k(f, OP_I32_CONST, 4);
            k(f, OP_I32_CONST, 3);
            k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0);
            k(f, OP_I64_LT_S, 0);
            k(f, OP_SELECT, 0);
            k(f, OP_RETURN, 0);
        }
        k(f, OP_I32_CONST, 1792);
        k(f, OP_I32_CONST, 1280);
        k(f, OP_I32_CONST, 1281);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0); k(f, OP_I32_STORE, 0);
        k(f, OP_I32_CONST, 1796);
        k(f, OP_I32_CONST, 4);
        k(f, OP_I32_CONST, 3);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0); k(f, OP_I32_STORE, 0);
        k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
        k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
        k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // zero -> "0.0" / "-0.0" (§5's integral law: integral values
    // keep '.0' — zero is integral; the bare-zero row was the
    // standing wart, found at the json encoder's fast lane)
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x7FFFFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
    k(f, OP_I64_EQZ, 0);
    k_v(f, OP_IF);
    // "0.0" at 1280; "-0.0" = '-' at 1280, "0.0" at 1281
    k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '0'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, '.'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, '0'); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '-'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, '0'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, '.'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1283); k(f, OP_I32_CONST, '0'); k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    if (sprint) {   // (1280, neg ? 4 : 3)
        k(f, OP_I32_CONST, 1280);
        k(f, OP_I32_CONST, 4);
        k(f, OP_I32_CONST, 3);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0);
        k(f, OP_RETURN, 0);
    } else {
    k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1280); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_I32_CONST, 4);
    k(f, OP_I32_CONST, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k(f, OP_SELECT, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
    k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // THE INTEGRAL FAST PATH — the exact-17 expansion is only needed
    // when the value's decimal tail is inexact. An integral value of
    // at most 17 digits IS its own exact expansion: no rounding, no
    // guard digit, no long division, no bignum. Render the integer
    // digits through the SAME tail (digits, zeros, ".0") and skip the
    // bignum walk whole — the text is byte-identical by construction,
    // the cost drops from ~5µs to ~50ns (the json bench's 40k values
    // are this class). The guard set, in order:
    //   t = trunc_sat(v); t != 0; (f64)t == v; |t| < 1e17
    // 1e17 and up carry 18+ digits, where the 17-significant-digit
    // round can move the last digit — those keep the exact lane.
    // Zero's text is "0.0"/"-0.0"; the branch above owns it.
    k(f, OP_LOCAL_GET, 1); k(f, OP_I64_TRUNC_SAT_F64, 0);
    k(f, OP_LOCAL_SET, 13);
    k(f, OP_LOCAL_GET, 13); k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0);
    k(f, OP_LOCAL_GET, 13); k(f, OP_F64_CONVERT_S_I64, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_F64_EQ, 0);
    k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_GET, 13); k(f, OP_I64_CONST, 100000000000000000ULL);
    k(f, OP_I64_LT_S, 0);
    k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_GET, 13); k(f, OP_I64_CONST, (u64)-100000000000000000LL);
    k(f, OP_I64_GT_S, 0);
    k(f, OP_I32_AND, 0);
    k_v(f, OP_IF);
    {
        // sign (local 9), then the magnitude (local 13)
        k(f, OP_LOCAL_GET, 13); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_LOCAL_SET, 9);
        k(f, OP_LOCAL_GET, 9);
        k_v(f, OP_IF);
        k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_GET, 13); k(f, OP_I64_SUB, 0);
        k(f, OP_LOCAL_SET, 13);
        k(f, OP_END, 0);
        // d (local 14) = the digit count
        k(f, OP_LOCAL_GET, 13); k(f, OP_LOCAL_SET, 16);
        k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 14);
        K_BLOCK_LOOP(f);
        k(f, OP_LOCAL_GET, 16); k(f, OP_I64_CONST, 10); k(f, OP_I64_LT_S, 0);
        k(f, OP_BR_IF, 1);
        k(f, OP_LOCAL_GET, 16); k(f, OP_I64_CONST, 10); k(f, OP_I64_DIV_S, 0);
        k(f, OP_LOCAL_SET, 16);
        k(f, OP_LOCAL_GET, 14); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_SET, 14);
        k(f, OP_BR, 0);
        K_END_BLOCK_LOOP(f);
        // dig[d-1 .. 0] = the integer's digits, most significant first
        k(f, OP_LOCAL_GET, 14); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
        k(f, OP_LOCAL_SET, 15);
        K_BLOCK_LOOP(f);
        k(f, OP_LOCAL_GET, 15); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
        k(f, OP_BR_IF, 1);
        k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 15); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 13); k(f, OP_I64_CONST, 10); k(f, OP_I64_REM_S, 0);
        k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE8, 0);
        k(f, OP_LOCAL_GET, 13); k(f, OP_I64_CONST, 10); k(f, OP_I64_DIV_S, 0);
        k(f, OP_LOCAL_SET, 13);
        k(f, OP_LOCAL_GET, 15); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
        k(f, OP_LOCAL_SET, 15);
        k(f, OP_BR, 0);
        K_END_BLOCK_LOOP(f);
        // trim trailing zeros (keep one digit) — the exact lane's law
        k(f, OP_LOCAL_GET, 14); k(f, OP_LOCAL_SET, 8);
        K_BLOCK_LOOP(f);
        k(f, OP_LOCAL_GET, 8); k(f, OP_I32_CONST, 1); k(f, OP_I32_LE_S, 0);
        k(f, OP_BR_IF, 1);
        k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 8);
        k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0); k(f, OP_I32_ADD, 0);
        k(f, OP_I32_LOAD8_U, 0);
        k(f, OP_BR_IF, 1);   // nonzero last digit — done
        k(f, OP_LOCAL_GET, 8); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
        k(f, OP_LOCAL_SET, 8);
        k(f, OP_BR, 0);
        K_END_BLOCK_LOOP(f);
        // X (local 5) = the integer digit count, then the shared tail
        k(f, OP_LOCAL_GET, 14); k(f, OP_I64_EXTEND_I32_S, 0);
        k(f, OP_LOCAL_SET, 5);
        k(f, OP_LOCAL_GET, 0);
        k(f, OP_LOCAL_GET, 8);
        k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_LOCAL_GET, 9);
        k(f, OP_CALL, sprint ? ctx.fmt_digits_sprint : ctx.fmt_digits);
        k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // decompose: sign, m, E
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k(f, OP_LOCAL_SET, 9);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x000FFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 52); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_CONST, 0x7FF); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 12);
    k(f, OP_LOCAL_GET, 12); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_I64_CONST, (u64)(i64)-1074); k(f, OP_LOCAL_SET, 4);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, (u64)1 << 52); k(f, OP_I64_OR, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 12); k(f, OP_I64_EXTEND_I32_S, 0);
    k(f, OP_I64_CONST, 1075); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);
    // normalize m odd
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_AND, 0);
    k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_SHR_U, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // R, S
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_I64_CONST, 1);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, 1);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_I64_CONST, 1);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_I32_CONST, K_FLT_S);
    k(f, OP_I64_CONST, 1); k(f, OP_LOCAL_GET, 4); k(f, OP_I64_SUB, 0);
    k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_END, 0);
    // X scaling: while R >= S: S×=10, X++
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, K_FLT_S);
    k(f, OP_CALL, ctx.bn_cmp); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_CALL, ctx.bn_mul10);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // skip leading zero fractional digits (X counts them down)
    K_BLOCK_LOOP(f);
    KF_NEXT_DIG(f, ctx);
    k(f, OP_LOCAL_GET, 7);
    k(f, OP_BR_IF, 1);   // first significant digit found — X unchanged
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 5);   // a skipped zero digit shifts X down
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 7);
    k(f, OP_I32_STORE8, 0);   // dig[0] = first significant digit
    // 16 more significant digits: dig[i] for i = 1..16
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 17); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    KF_NEXT_DIG(f, ctx);
    KF_STORE_DIG(f, 6, (k(f, OP_LOCAL_GET, 7), (void)0));
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // guard digit (local 7)
    KF_NEXT_DIG(f, ctx);
    // rounding to 17 significant digits, half-even
    k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 5); k(f, OP_I32_GT_S, 0);
    k(f, OP_LOCAL_SET, 10);
    k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 5); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_CALL, ctx.bn_is_zero);
    k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 10);
    k(f, OP_ELSE, 0);
    // exact tie: half-even on the 17th digit
    k(f, OP_I32_CONST, K_FLT_DIG + 16); k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 10);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, 17); k(f, OP_LOCAL_SET, 8);
    // round up with carry
    k(f, OP_LOCAL_GET, 10);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 16); k(f, OP_LOCAL_SET, 11);
    k_v(f, OP_BLOCK);
    k_v(f, OP_LOOP);
    // dig[j] == 9 ?
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 9); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    KF_STORE_DIG(f, 11, (k(f, OP_I32_CONST, 0), (void)0));
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 11);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_STORE8, 0);   // dig[0] = 1, X += 1
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    // depth from inside IF(j<0): 0 IF(j<0), 1 IF(==9), 2 LOOP,
    // 3 BLOCK — the exit targets the BLOCK (if frames carry
    // labels; BR 2 would re-enter the loop with j = -1)
    k(f, OP_BR, 3);   // out of block
    k(f, OP_END, 0);   // IF(j < 0)
    // depth here: 0 IF(==9), 1 LOOP — continue targets the LOOP
    // (BR 0 would only merge the IF and fall out of the loop
    // after zeroing one 9 — the F1.5 probe caught exactly that)
    k(f, OP_BR, 1);   // next j
    // else: dig[j] += 1, done
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // trim trailing zeros (keep one digit)
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 8); k(f, OP_I32_CONST, 1); k(f, OP_I32_LE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 8);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_BR_IF, 1);   // nonzero last digit — done
    k(f, OP_LOCAL_GET, 8); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 8);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // format + write (the sprint tail returns the digits fn's pair)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 8);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 9);
    k(f, OP_CALL, sprint ? ctx.fmt_digits_sprint : ctx.fmt_digits);
}


// ---- the F1.5 directive render tails ----------------------------------------------

// k_sprint_bits(bits: i64, width: i32, base: i32, upper: i32) ->
// (ptr, len): the two's-complement bit pattern of the value's
// DECLARED width rendered unsigned in the base (2/8/16), no
// prefix, no leading zeros (zero prints "0"). The caller pushes
// the lane value zero-extended; the mask here normalizes any
// sign-extension. Digits run backward from the top of the number
// buffer (≤ 65 bytes, single-occupancy per render).
void build_sprint_bits(KFn *f) {
    f->nparams = 4;
    f->params[0] = VT_I64;   // bits (lane value, zext-extended)
    f->params[1] = VT_I32;   // width in bits (8/16/32/64)
    f->params[2] = VT_I32;   // base: 2, 8, 16
    f->params[3] = VT_I32;   // uppercase hex letters
    f->nresults = 2;
    f->results[0] = VT_I32;
    f->results[1] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I64;   // 4: v (masked)
    f->locals[1] = VT_I32;   // 5: cursor
    f->locals[2] = VT_I64;   // 6: digit

    // v = (width == 64) ? bits : bits & ((1 << width) - 1)
    // (wasm masks shift counts to 63 bits, so width 64 must not
    // go through the shift)
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 64); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_SET, 4);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I64_CONST, 1); k(f, OP_LOCAL_GET, 1);
    k(f, OP_I64_EXTEND_I32_S, 0); k(f, OP_I64_SHL, 0);
    k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_I64_AND, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);

    k(f, OP_I32_CONST, 1280 + 512); k(f, OP_LOCAL_SET, 5);

    // zero -> "0"; else digits backward until v drains
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 48); k(f, OP_I32_STORE8, 0);
    k(f, OP_ELSE, 0);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_REM_U, 0); k(f, OP_LOCAL_SET, 6);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_DIV_U, 0); k(f, OP_LOCAL_SET, 4);
    // '0'+d  vs  (upper?'A':'a') + d-10, picked by d < 10
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 10); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 65); k(f, OP_I32_CONST, 97);
    k(f, OP_LOCAL_GET, 3); k(f, OP_SELECT, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 10); k(f, OP_I32_LT_U, 0);
    k(f, OP_SELECT, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 0); k(f, OP_I64_NE, 0);
    k(f, OP_BR_IF, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);

    // (cursor, top - cursor)
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, 1280 + 512);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_SUB, 0);
}

// k_sprint_f64_fix(v: f64, prec: i32) -> (ptr, len): fixed-point
// text with exactly prec fractional digits (checker-capped at
// 99), rounded half-even on the value's EXACT decimal expansion —
// the same R/S long-division machinery as print_f64, extended
// past the significant window: the kept window (integer digits
// then prec fractional digits, zeros where the exact digits ran
// out) plus one guard digit decides the round; a full-window 9
// chain carries into a leading '1'. prec 0 prints no point;
// inf/-inf/nan print as-is (padding still applies at the call
// site); -0.0 keeps its sign.
void build_sprint_f64_fix(KFn *f, KCtx ctx) {
    f->nparams = 2;
    f->params[0] = VT_F64;
    f->params[1] = VT_I32;
    f->nresults = 2;
    f->results[0] = VT_I32;
    f->results[1] = VT_I32;
    f->n = 0;
    f->nlocals = 19;
    f->locals[0] = VT_I64;   // 2: bits
    f->locals[1] = VT_I64;   // 3: m (odd mantissa)
    f->locals[2] = VT_I64;   // 4: E (binary exponent)
    f->locals[3] = VT_I64;   // 5: X (integer-digit count)
    f->locals[4] = VT_I32;   // 6: i
    f->locals[5] = VT_I32;   // 7: d (KF_NEXT_DIG)
    f->locals[6] = VT_I32;   // 8: n (significant digits stored)
    f->locals[7] = VT_I32;   // 9: sign
    f->locals[8] = VT_I32;   // 10: round_up
    f->locals[9] = VT_I32;   // 11: idx (guard digit index)
    f->locals[10] = VT_I32;  // 12: expf (raw biased exponent)
    f->locals[11] = VT_I32;  // 13: needed
    f->locals[12] = VT_I32;  // 14: guard
    f->locals[13] = VT_I32;  // 15: intc (text integer digits)
    f->locals[14] = VT_I32;  // 16: total (intc + prec)
    f->locals[15] = VT_I32;  // 17: carry (beyond the first digit)
    f->locals[16] = VT_I32;  // 18: c (render cursor)
    f->locals[17] = VT_I32;  // 19: t (fill index)
    f->locals[18] = VT_I32;  // 20: j (carry walk)

    // put: mem[c] = ch; c++   (cursor = local 18)
    #define FX_PUT(f, ch) do { \
        k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, (ch)); \
        k(f, OP_I32_STORE8, 0); \
        k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1); \
        k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, 18); \
    } while (0)

    k(f, OP_LOCAL_GET, 0); k(f, OP_I64_REINTERPRET_F64, 0);
    k(f, OP_LOCAL_SET, 2);
    // specials: exponent all ones -> nan / inf (prec ignored)
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x7FF0000000000000ULL); k(f, OP_I64_AND, 0);
    k(f, OP_I64_CONST, (u64)0x7FF0000000000000ULL); k(f, OP_I64_EQ, 0);
    k_v(f, OP_IF);
    {
        // frac != 0 -> "nan"
        k(f, OP_LOCAL_GET, 2);
        k(f, OP_I64_CONST, (u64)0x000FFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
        k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0);
        k_v(f, OP_IF);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, 'a'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, 3); k(f, OP_RETURN, 0);
        k(f, OP_END, 0);
        // inf: sign at 1280, text at 1281..1283
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k_v(f, OP_IF);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '-'); k(f, OP_I32_STORE8, 0);
        k(f, OP_ELSE, 0);
        k(f, OP_END, 0);
        k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, 'i'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1283); k(f, OP_I32_CONST, 'f'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1280);
        k(f, OP_I32_CONST, 1281);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0);
        k(f, OP_I32_CONST, 4);
        k(f, OP_I32_CONST, 3);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0);
        k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // zero -> [−]0[.000…] (the sign of -0.0 is kept)
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x7FFFFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
    k(f, OP_I64_EQZ, 0);
    k_v(f, OP_IF);
    {
        k(f, OP_I32_CONST, 1280); k(f, OP_LOCAL_SET, 18);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k_v(f, OP_IF);
        FX_PUT(f, '-');
        k(f, OP_ELSE, 0);
        k(f, OP_END, 0);
        FX_PUT(f, '0');
        k(f, OP_LOCAL_GET, 1);
        k_v(f, OP_IF);
        FX_PUT(f, '.');
        k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
        K_BLOCK_LOOP(f);
        k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_GE_S, 0);
        k(f, OP_BR_IF, 1);
        FX_PUT(f, '0');
        k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_SET, 6);
        k(f, OP_BR, 0);
        K_END_BLOCK_LOOP(f);
        k(f, OP_ELSE, 0);
        k(f, OP_END, 0);
        k(f, OP_I32_CONST, 1280);
        k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1280); k(f, OP_I32_SUB, 0);
        k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // decompose: sign, m, E (same shape as print_f64)
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k(f, OP_LOCAL_SET, 9);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x000FFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 52); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_CONST, 0x7FF); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 12);
    k(f, OP_LOCAL_GET, 12); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_I64_CONST, (u64)(i64)-1074); k(f, OP_LOCAL_SET, 4);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, (u64)1 << 52); k(f, OP_I64_OR, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 12); k(f, OP_I64_EXTEND_I32_S, 0);
    k(f, OP_I64_CONST, 1075); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);
    // normalize m odd
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_AND, 0);
    k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_SHR_U, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // R, S
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_I64_CONST, 1);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, 1);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_I64_CONST, 1);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_I32_CONST, K_FLT_S);
    k(f, OP_I64_CONST, 1); k(f, OP_LOCAL_GET, 4); k(f, OP_I64_SUB, 0);
    k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_END, 0);
    // X scaling: while R >= S: S×=10, X++
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, K_FLT_S);
    k(f, OP_CALL, ctx.bn_cmp); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_CALL, ctx.bn_mul10);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // skip leading zero fractional digits (X counts them down)
    K_BLOCK_LOOP(f);
    KF_NEXT_DIG(f, ctx);
    k(f, OP_LOCAL_GET, 7);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // dig[0] = first significant digit; n = 1
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 7); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 8);
    // needed = (i32)X + prec + 1 — digits through the guard
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 13);
    // if needed >= 2: dig[1..needed) (NEXT_DIG on a drained R
    // yields zeros — the exact tail past exhaustion is all zero)
    k(f, OP_LOCAL_GET, 13); k(f, OP_I32_CONST, 2); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 13); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    KF_NEXT_DIG(f, ctx);
    KF_STORE_DIG(f, 6, (k(f, OP_LOCAL_GET, 7), (void)0));
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 13); k(f, OP_LOCAL_SET, 8);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    // idx = (i32)X + prec (the guard digit's index)
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 11);
    // guard = (0 <= idx < n) ? dig[idx] : 0
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 14);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k(f, OP_LOCAL_GET, 11); k(f, OP_LOCAL_GET, 8); k(f, OP_I32_LT_S, 0);
    k(f, OP_I32_AND, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_LOCAL_SET, 14);
    k(f, OP_END, 0);
    // round_up: g > 5, or g == 5 with a nonzero remainder or an
    // odd last kept digit (half-even; idx == 0's implicit last
    // kept digit is 0 — even)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 10);
    k(f, OP_LOCAL_GET, 14); k(f, OP_I32_CONST, 5); k(f, OP_I32_GT_S, 0);
    k(f, OP_LOCAL_GET, 14); k(f, OP_I32_CONST, 5); k(f, OP_I32_EQ, 0);
    k(f, OP_I32_OR, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 14); k(f, OP_I32_CONST, 5); k(f, OP_I32_GT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 10);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_CALL, ctx.bn_is_zero);
    k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 10);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 1); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 1); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 10);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // intc = max(X, 1); total = intc + prec
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 15);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 0); k(f, OP_I64_GT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0); k(f, OP_LOCAL_SET, 15);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 15); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 16);
    // A[k] = dig[t], t = (i32)X - intc + k, zeros outside [0, n)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 16); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 15); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 19);
    k(f, OP_LOCAL_GET, 19); k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k(f, OP_LOCAL_GET, 19); k(f, OP_LOCAL_GET, 8); k(f, OP_I32_LT_S, 0);
    k(f, OP_I32_AND, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 19); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // the round-up carry walk: A[j]==9 zeroes and walks left; a
    // non-9 bumps; past the front a '1' grows the integer part.
    // (Depths count if-frames: from inside IF(j<0) the loop is 2
    // and the done-block 3 — the F1.5 print_f64 fix pins this.)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 17);
    k(f, OP_LOCAL_GET, 10);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 16); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 20);
    k_v(f, OP_BLOCK);
    k_v(f, OP_LOOP);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 9); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 20); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 20);
    k(f, OP_LOCAL_GET, 20); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 17);
    k(f, OP_BR, 3);   // out of the done-block
    k(f, OP_END, 0);
    k(f, OP_BR, 1);   // next j (the LOOP)
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // render: [−][carry '1'] intc digits [. prec digits]
    k(f, OP_I32_CONST, 1280); k(f, OP_LOCAL_SET, 18);
    k(f, OP_LOCAL_GET, 9);
    k_v(f, OP_IF);
    FX_PUT(f, '-');
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 17);
    k_v(f, OP_IF);
    FX_PUT(f, '1');
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 15); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 18);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 18);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 1);
    k_v(f, OP_IF);
    FX_PUT(f, '.');
    k(f, OP_LOCAL_GET, 15); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 16); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 18);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 18);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    // (1280, c - 1280)
    k(f, OP_I32_CONST, 1280);
    k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1280); k(f, OP_I32_SUB, 0);
    #undef FX_PUT
}

// k_sb_fill(sb, ch, n) -> sb: n copies of ch appended (n <= 0 is a
// no-op) — the space-padding tail over append_ch; the move-retire
// law matches sb_cat (r parked in a local, the old block released
// only on a differing pointer).
#define SB_APPEND_RETIRE(f, ctx, SB, R) do { \
    k(f, OP_CALL, (ctx).append); \
    k(f, OP_LOCAL_SET, (R)); \
    k(f, OP_LOCAL_GET, (R)); k(f, OP_LOCAL_GET, (SB)); \
    k(f, OP_I32_NE, 0); \
    k_v(f, OP_IF); \
    k(f, OP_LOCAL_GET, (SB)); \
    k(f, OP_CALL, (ctx).srelease); \
    k(f, OP_END, 0); \
    k(f, OP_LOCAL_GET, (R)); \
    k(f, OP_LOCAL_SET, (SB)); \
} while (0)

// append_ch + retire: same law, the fill twin
#define SB_APPEND_CH_RETIRE(f, ctx, SB, R) do { \
    k(f, OP_CALL, (ctx).append_ch); \
    k(f, OP_LOCAL_SET, (R)); \
    k(f, OP_LOCAL_GET, (R)); k(f, OP_LOCAL_GET, (SB)); \
    k(f, OP_I32_NE, 0); \
    k_v(f, OP_IF); \
    k(f, OP_LOCAL_GET, (SB)); \
    k(f, OP_CALL, (ctx).srelease); \
    k(f, OP_END, 0); \
    k(f, OP_LOCAL_GET, (R)); \
    k(f, OP_LOCAL_SET, (SB)); \
} while (0)

void build_sb_fill(KFn *f, KCtx ctx) {
    f->nparams = 3;
    for (int i = 0; i < 3; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->nlocals = 1;
    f->locals[0] = VT_I32;   // 3: r
    f->n = 0;
    // n <= 0: no-op
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 0); k(f, OP_I32_LE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2);
    SB_APPEND_CH_RETIRE(f, ctx, 0, 3);
    k(f, OP_LOCAL_GET, 0);
}

// k_sb_zfill(sb, p, l, w) -> sb: the zero-flag render — when the
// text (p, l) is shorter than w, a leading '-' stays first, then
// '0' padding, then the rest of the text; at l >= w it is a plain
// cat. Numbers only (the checker's law); the total text length
// counts toward w.
void build_sb_zfill(KFn *f, KCtx ctx) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 4: pad
    f->locals[1] = VT_I32;   // 5: the '-' probe
    f->locals[2] = VT_I32;   // 6: r
    f->n = 0;
    // pad = w - l; pad <= 0: plain cat
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 0); k(f, OP_I32_LE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2);
    SB_APPEND_RETIRE(f, ctx, 0, 6);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // sign = (l > 0 && mem[p] == '-')
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 0); k(f, OP_I32_GT_S, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 45);
    k(f, OP_I32_EQ, 0);
    k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5);
    k_v(f, OP_IF);
    // '-' first (a one-byte append_ch)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_I32_CONST, 45);
    k(f, OP_I32_CONST, 1);
    SB_APPEND_CH_RETIRE(f, ctx, 0, 6);
    // p++, l--
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    // '0' × pad
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_I32_CONST, 48);
    k(f, OP_LOCAL_GET, 4);
    SB_APPEND_CH_RETIRE(f, ctx, 0, 6);
    // the remaining text
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2);
    SB_APPEND_RETIRE(f, ctx, 0, 6);
    k(f, OP_LOCAL_GET, 0);
}

