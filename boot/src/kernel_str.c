// kernel_str.c — the kernel's string, counted-buffer and decimal
// text families (the kernel.c split): the decimal printer (the
// print/sprint pair over the number scratch), strequal, the counted
// buffer family (B7.3: buf_alloc/buf_fill/strcat2/append/append_ch/
// slice_copy — buf_fill's word lane is the PERF P5 cut-2 body) and
// the string-RC wrappers + sb_cat. Mirrors the self side's
// backends/wasm/kernel_buf.rho (+ kernel_core's print twins).
// Pure move from kernel.c — no byte of emitted kernel changes.

#include "kernel_i.h"

// ---- decimal printer -------------------------------------------------------------------

// print_i64(fd, v): signed decimal text of v into the number buffer,
// then one fd_write. Total on MIN: after the (wrapping) negation MIN
// stays negative, and the digit loop works on the negative value —
// digits come out as |v % 10| while v /= 10 truncates toward zero.
void build_print_i64(KFn *f, KCtx ctx, bool sprint) {
    (void)ctx;
    f->nparams = 2;
    f->params[0] = VT_I32;   // fd (unused in sprint mode)
    f->params[1] = VT_I64;   // v
    f->nresults = sprint ? 2 : 0;
    if (sprint) {
        f->results[0] = VT_I32;
        f->results[1] = VT_I32;
    }
    f->n = 0;
    f->nlocals = 5;
    f->locals[0] = VT_I64;   // local 2: v (stays <= 0 once negated)
    f->locals[1] = VT_I32;   // local 3: neg flag
    f->locals[2] = VT_I64;   // local 4: cursor
    f->locals[3] = VT_I64;   // local 5: digit
    f->locals[4] = VT_I64;   // local 6: start
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 2);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 3);
    k(f, OP_I64_CONST, 1280 + 20); k(f, OP_LOCAL_SET, 4);
    // if v < 0: neg = 1; v = 0 - v
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 3);
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_GET, 2); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_END, 0);
    // do { d = |v % 10|; v /= 10; buf[--cursor] = '0'+d } while (v)
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 10); k(f, OP_I64_REM_S, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_GET, 5); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 10); k(f, OP_I64_DIV_S, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_NE, 0);
    k(f, OP_BR_IF, 0);
    k(f, OP_END, 0);
    // if neg: buf[--cursor] = '-'
    k(f, OP_LOCAL_GET, 3);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 45); k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    // iovec at 1792 = (cursor, 1300-cursor); one write — or the
    // sprint form returns the scratch (ptr, len) pair
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_SET, 6);
    if (sprint) {
        k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_I32_CONST, 1280 + 20);
        k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_I32_SUB, 0);
        return;
    }
    k(f, OP_I32_CONST, 1792);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_I32_CONST, 1280 + 20);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_SUB, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
}

// print_u64(fd, bits): unsigned decimal — the same loop over div_u.
void build_print_u64(KFn *f, KCtx ctx, bool sprint) {
    (void)ctx;
    f->nparams = 2;
    f->params[0] = VT_I32;   // fd (unused in sprint mode)
    f->params[1] = VT_I64;
    f->nresults = sprint ? 2 : 0;
    if (sprint) {
        f->results[0] = VT_I32;
        f->results[1] = VT_I32;
    }
    f->n = 0;
    f->nlocals = 4;
    f->locals[0] = VT_I64;   // local 2: v
    f->locals[1] = VT_I64;   // local 3: cursor
    f->locals[2] = VT_I64;   // local 4: digit
    f->locals[3] = VT_I64;   // local 5: start
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 2);
    k(f, OP_I64_CONST, 1280 + 20); k(f, OP_LOCAL_SET, 3);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 10); k(f, OP_I64_REM_U, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 10); k(f, OP_I64_DIV_U, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_NE, 0);
    k(f, OP_BR_IF, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_SET, 5);
    if (sprint) {
        k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_I32_CONST, 1280 + 20);
        k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_I32_SUB, 0);
        return;
    }
    k(f, OP_I32_CONST, 1792);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_I32_CONST, 1280 + 20);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_SUB, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
}

// ---- string primitives ------------------------------------------------------------------

// k_strequal(a_ptr, a_len, b_ptr, b_len) -> i32: content equality.
void build_strequal(KFn *f) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 4;
    for (int i = 0; i < 4; i++) f->locals[i] = VT_I32;
    // local4? indices: params 0-3; locals 4-7 (i, ca, cb)
    // (params ARE locals 0..3; extra locals 4,5)
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // 4: i
    f->locals[1] = VT_I32;   // 5: scratch
    // lengths differ -> 0
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3);
    k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // i = 0
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 4);
    // loop { block { if i >= len break; if a[i] != b[i] return 0; i++ ; continue } }
    k_v(f, OP_LOOP);
    k_v(f, OP_BLOCK);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, 1);
}

// ---- counted buffers (B7.3) ---------------------------------------------------------
//
// A string/slice VALUE is (data_ptr, len). Literal data lives in the
// pool (ptr < K_HEAP_BASE, immortal, header-less). Heap buffers
// carry the standard block header at data-24: rc@-24, wrc@-20,
// walker@-16, size@-12, len@-8, cap@-4. cat results allocate
// half-again headroom; the append writes in place when the block is
// heap-resident, rc==1 (unaliased by the counting law), and the tail
// fits the slack.

// k_buf_alloc(len, cap) -> data: a zeroed block of cap bytes, len
// and cap stamped, rc = 1 (the +1 the producing expression owns).
void build_buf_alloc(KFn *f, KCtx ctx) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 1;
    f->locals[0] = VT_I32;
    // base = alloc(24 + cap)
    k(f, OP_I32_CONST, 24);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_ADD, 0);
    k(f, OP_CALL, ctx.alloc);
    k(f, OP_LOCAL_SET, 2);
    // rc = 1 (alloc zeroes; this block's +1 is the expression's)
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I32_CONST, 1);
    K_MEM_STORE();
    // vt@8 = the zero-record (§1.6): a recycled block carries its
    // previous life's stamp at +8, and a string/plain slice never
    // stamps — releasing it would dispatch the stale record's
    // drop seat through k.release's table hop (defect 78's
    // grandchild entry trap, carried forward)
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_VT_BASE); K_MEM_STORE();
    // len@16, cap@20 (size@12 is NOT written: the bump path's own
    // store — need - ptr, the TOTAL block bytes — is the classing
    // truth every death reads back as class_of(size-16), and the
    // reuse law keeps the word untouched for the block's next
    // death. The overwrite this replaced stored 24+cap, sixteen
    // under the truth: every freed slice block classed one rung
    // LOWER than its allocation, never to be handed to the same
    // shape again — a same-shape loop bumped fresh forever, 64
    // bytes a block, the pre-dyn-container find)
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I32_CONST, 24);
    k(f, OP_I32_ADD, 0);
}

// k_buf_fill(dst_data, dst_off, src_data, n): n bytes src -> dst+off.


void build_buf_fill(KFn *f) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 0;
    f->n = 0;
    f->nlocals = 1;
    f->locals[0] = VT_I32;   // local4: i
    // PERF (the fill's word lane): every string-append, builder cat,
    // slice copy and make fill rides this one body — the byte loop
    // was the measured term (the probe's word twin answered -16% on
    // the textparse wall, checksums identical). Eight bytes per
    // iteration over the i64 lane (align=0 hints — the addresses
    // are arbitrary by the block layout), then the byte tail; the
    // destination's offset folds once outside the loops.
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 0);
    k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_SET, 4);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_LE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I64_LOAD, 0);
    k(f, OP_I64_STORE, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
}

// k_strcat(a_data, a_len, b_data, b_len) -> data: a fresh counted
// block with half-again headroom.
void build_strcat2(KFn *f, KCtx ctx) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // local4: d
    f->locals[1] = VT_I32;   // local5: len
    // len = alen + blen; cap = len + len/2 + 1 (parked first —
    // buf_alloc takes [len, cap])
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 2); k(f, OP_I32_DIV_S, 0);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_CALL, ctx.buf_alloc);
    k(f, OP_LOCAL_SET, 4);
    // fill(a at 0), fill(b at alen), return d
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_LOCAL_GET, 4);
}

// k_append(s_data, s_len, t_data, t_len) -> data: in place when the
// block is heap-resident, rc==1, and the tail fits the cap; a fresh
// headroom block otherwise. The caller releases the old block only
// when the returned pointer differs.
void build_append(KFn *f, KCtx ctx) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    // if s >= HEAP && rc(s-24) == 1 && cap(s-4) >= s_len + t_len:
    // len = s_len + t_len; fill at s_len; return s
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // len@-8 = s_len + t_len
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // fresh with headroom
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.strcat2);
}

// k_append_ch(s_data, s_len, ch, n) -> data: the fill twin of
// append — n copies of the byte ch under the same in-place/realloc
// law (a store loop instead of buf_fill; the F1.5 pad tails ride
// it — a (ptr, n) append would read a memory RANGE, not repeat
// one byte).
void build_append_ch(KFn *f, KCtx ctx) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 4: r
    f->locals[1] = VT_I32;   // 5: total
    f->locals[2] = VT_I32;   // 6: i
    // in place: heap && rc==1 && cap >= len + n
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // len@-8 = len + n; store ch at [len, len+n)
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // fresh with headroom: the old bytes, then the ch's
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5);   // len
    k(f, OP_LOCAL_GET, 5); k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 2);
    k(f, OP_I32_DIV_S, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_CALL, ctx.buf_alloc);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 4);
}

// k_slice_copy(src_data, a, b) -> data: a fresh counted block
// holding the bytes src[a..b).
void build_slice_copy(KFn *f, KCtx ctx) {
    f->nparams = 3;
    for (int i = 0; i < 3; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // local3: d
    f->locals[1] = VT_I32;   // local4: len
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 4);
    k(f, OP_CALL, ctx.buf_alloc);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_LOCAL_GET, 3);
}

// k_sretain(p) -> p / k_srelease(p): the data-pointer forms — pool
// pointers no-op, block pointers shift to the header's base. The
// count bump rides INLINE (the RHO_CALL_PROFILE census: json's
// string-RC wrappers were 29% of all interpreted calls, each paying
// a second nested call into retain/release that re-tested the same
// boundary — sretain's own pooltop test already covers the header,
// the block zone rides entirely above it, so the nested call bought
// nothing but a frame).
void build_sretain(KFn *f, KCtx ctx) {
    (void)ctx;
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    // mem[hdr] += 1 — the bump lane, inline (retain's own pool
    // no-op lane is unreachable here: the header sits above the
    // pool zone by the same boundary the test just passed)
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0);
}

void build_srelease(KFn *f, KCtx ctx) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // 1: hdr
    f->locals[1] = VT_I32;   // 2: rc
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    // hdr = p - 24; the last count hands the whole decrement back
    // to release's own seat (the death walk needs its decrement,
    // not a second one); the shared-count lane bumps inline
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 1); K_MEM_LOAD(); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_CALL, ctx.release);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 1); K_MEM_LOAD(); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_SUB, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);
    k(f, OP_END, 0);
}

// k_sb_cat(sb, p, l) -> sb: append bytes to a string-builder block;
// when the append moved, the old block releases here (its rc was 1
// — the caller's builder handle).
void build_sb_cat(KFn *f, KCtx ctx) {
    f->nparams = 3;
    for (int i = 0; i < 3; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->nlocals = 1;
    f->locals[0] = VT_I32;   // 3: r (the append result)
    f->n = 0;
    // r = append(sb, mem[sb-8], p, l)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_CALL, ctx.append);
    // the append may move: park r, retire the old block when the
    // pointers differ (its rc was 1 — the caller's handle), then
    // adopt r into the sb local
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 0); k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_CALL, ctx.srelease);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_LOCAL_SET, 0);
    k(f, OP_LOCAL_GET, 0);
}
