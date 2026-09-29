// emit_str.c — the string/slice layer (B7.3): counted buffer values,
// len, indexing, slicing, make (both forms), slice literals, content
// equality, concatenation, and the counting-law integration for
// buffer-typed values (the pure-local retain/release law of B7.1
// extended from struct references to buffers).
//
// Value model: a string/slice value is the pair (data_ptr, len).
// Literals point into the pool (immortal, header-less); heap buffers
// carry the block header at data-24 (rc@-24, wrc@-20, walker@-16,
// size@-12, len@-8, cap@-4). Every buffer-typed expression yields
// +1: literals ride the kernel's pool guard (no-op), heap blocks
// through k.sretain.

#include "emit_i.h"
#include "diag.h"

#define POOL_BASE K_POOL_BASE   // 8192: after the kernel state block

bool ty_is_buf(Ty *t) {
    return t && (t->kind == TY_STRING || t->kind == TY_SLICE);
}

// ---- the counting law for buffer values ---------------------------------------------

// release the +1 of a whole value parked at slots — kind-aware
void emit_value_release(Em *em, Ty *t, u32 slot) {
    if (ty_is_buf(t)) {
        e(em, OP_LOCAL_GET, slot);
        e(em, OP_CALL, k_ids.srelease);
        return;
    }
    if (t && t->kind == TY_FN) {
        // the box rides the pair's second slot (0 = capture-free)
        e(em, OP_LOCAL_GET, slot + 1);
        e(em, OP_CALL, k_ids.release);
        return;
    }
    if (ty_is_rc(em, t)) {
        e(em, OP_LOCAL_GET, slot);
        e(em, OP_CALL, k_ids.release);
        return;
    }
    if (t && t->kind == TY_WEAK) {
        e(em, OP_LOCAL_GET, slot);
        e(em, OP_CALL, k_ids.wrelease);
        return;
    }
    // enums with buffer payloads: tag-dispatched release of the
    // payload slots (the inline mini-walker; the full walker engine
    // rides B7.5)
    if (t && t->kind == TY_APP && enum_decl_of(em, t))
        emit_enum_row_release(em, t, slot);
}

// discard a value sitting on the stack (statement position, arm
// bodies): the shape decides drop vs release ordering
void emit_discard_value(Em *em, Ty *t) {
    if (!t || t->kind == TY_UNIT || t->kind == TY_ERR) return;
    if (ty_is_buf(t)) {
        e(em, OP_DROP, 0);   // top is len: drop it, release the ptr
        e(em, OP_CALL, k_ids.srelease);
        return;
    }
    if (t->kind == TY_FN) {
        e(em, OP_CALL, k_ids.release);   // the box (top)
        e(em, OP_DROP, 0);               // the fnidx
        return;
    }
    if (ty_is_rc(em, t)) {
        e(em, OP_CALL, k_ids.release);
        return;
    }
    if (t->kind == TY_WEAK) {
        e(em, OP_CALL, k_ids.wrelease);
        return;
    }
    if (t->kind == TY_APP && enum_decl_of(em, t)
        && slots_of_ty(em, t) > 1) {
        // a multi-slot enum row: park it, then release managed slots
        u32 b = new_slots_for(em, t);
        emit_store_local(em, b, t);
        emit_enum_row_release(em, t, b);
        return;
    }
    int n = slots_of_ty(em, t);
    for (int k = 0; k < n; k++) e(em, OP_DROP, 0);
}

// ---- element access ------------------------------------------------------------------

static u32 elem_size(Ty *t) {
    switch (t->kind) {
    case TY_I8: case TY_U8: return 1;
    case TY_I16: case TY_U16: return 2;
    case TY_I32: case TY_U32: case TY_F32: return 4;
    default: return 8;   // i64/u64/f64, refs
    }
}

// evaluate a pair-typed recv and park [ptr, len]; returns the base
static u32 park_pair(Em *em, Node *recv) {
    emit_expr(em, recv);
    u32 b = new_slots_for(em, sem_of(recv)->ty);
    e(em, OP_LOCAL_SET, b + 1);
    e(em, OP_LOCAL_SET, b);
    return b;
}

// idx < len or the bounds panic
static void emit_bounds_check(Em *em, u32 len_slot, u32 idx_slot) {
    e(em, OP_LOCAL_GET, idx_slot);
    e(em, OP_LOCAL_GET, len_slot);
    e(em, OP_I32_GE_U, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "index out of bounds");
    e(em, OP_END, 0);
}

// a lane-width load at (base + idx*scale); scale is 1/2/4/8
static void emit_elem_addr(Em *em, u32 base, u32 idx, u32 scale) {
    e(em, OP_LOCAL_GET, base);
    e(em, OP_LOCAL_GET, idx);
    if (scale == 8) {
        e(em, OP_I32_CONST, 3);
        e(em, OP_I32_SHL, 0);
    } else if (scale == 4) {
        e(em, OP_I32_CONST, 2);
        e(em, OP_I32_SHL, 0);
    } else if (scale == 2) {
        e(em, OP_I32_CONST, 1);
        e(em, OP_I32_SHL, 0);
    }
    e(em, OP_I32_ADD, 0);
}

static WOp elem_load(Ty *el) {
    switch (el->kind) {
    case TY_I64: case TY_U64: return OP_I64_LOAD;
    case TY_F64: return OP_F64_LOAD;
    case TY_F32: return OP_F32_LOAD;
    case TY_U8: return OP_I32_LOAD8_U;
    case TY_I16: return OP_I32_LOAD16_S;
    case TY_U16: return OP_I32_LOAD16_U;
    default: return OP_I32_LOAD;
    }
}

static WOp elem_store(Ty *el) {
    switch (el->kind) {
    case TY_I64: case TY_U64: return OP_I64_STORE;
    case TY_F64: return OP_F64_STORE;
    case TY_F32: return OP_F32_STORE;
    case TY_U8: return OP_I32_STORE8;
    case TY_I16: case TY_U16: return OP_I32_STORE16;
    default: return OP_I32_STORE;
    }
}

// s[i] — string bytes are u8; slice elements load per lane
void emit_index(Em *em, Node *n) {
    Sem *ss = sem_of(n->u.index.recv);
    Ty *st = ss ? ss->ty : NULL;
    u32 b = park_pair(em, n->u.index.recv);
    emit_expr(em, n->u.index.idx);
    u32 i = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, i);
    emit_bounds_check(em, b + 1, i);
    Ty *el = st->kind == TY_STRING ? NULL : st->u.elem;
    if (!el) {
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD8_U, 0);   // a u8 lane value
    } else if (ty_is_buf(el)) {
        // a buffer element: the (ptr, len) pair with the ptr's +1
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 3);
        e(em, OP_I32_SHL, 0);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.sretain);
        e(em, OP_LOCAL_GET, b);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 3);
        e(em, OP_I32_SHL, 0);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, 4);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
    } else if (el->kind == TY_APP && enum_decl_of(em, el)) {
        diag_err(n->span, "indexing enum-element slices rides B7.5");
        em->bad = true;
        return;
    } else if (ty_is_rc(em, el)) {
        diag_err(n->span, "indexing managed-element slices rides B7.5");
        em->bad = true;
        return;
    } else {
        emit_elem_addr(em, b, i, elem_size(el));
        e(em, elem_load(el), 0);
        emit_narrow_wrap(em, el);
    }
    emit_value_release(em, st, b);
}

// s[a..b] — a fresh OWNING copy (spec §5): a byte-range copy through
// the kernel; managed elements ride B7.5's per-element retain walk
void emit_slice(Em *em, Node *n) {
    Sem *ss = sem_of(n->u.range.recv);
    Ty *st = ss ? ss->ty : NULL;
    if (st && st->kind == TY_SLICE && ty_is_rc(em, st->u.elem)) {
        diag_err(n->span, "slicing managed elements rides B7.5 "
                 "(per-element retains)");
        em->bad = true;
        return;
    }
    u32 b = park_pair(em, n->u.range.recv);
    u32 sz = st->kind == TY_STRING ? 1 : elem_size(st->u.elem);
    u32 lo = new_slot(em, ty_new(TY_I32));
    u32 hi = new_slot(em, ty_new(TY_I32));
    if (n->u.range.lo) {
        emit_expr(em, n->u.range.lo);
        e(em, OP_LOCAL_SET, lo);
    } else {
        e(em, OP_I32_CONST, 0);
        e(em, OP_LOCAL_SET, lo);
    }
    if (n->u.range.hi) {
        emit_expr(em, n->u.range.hi);
        e(em, OP_LOCAL_SET, hi);
    } else {
        e(em, OP_LOCAL_GET, b + 1);
        e(em, OP_LOCAL_SET, hi);
    }
    // 0 <= lo <= hi <= len, else the panic (two void ifs)
    e(em, OP_LOCAL_GET, hi);
    e(em, OP_LOCAL_GET, lo);
    e(em, OP_I32_LT_U, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "slice out of bounds");
    e(em, OP_END, 0);
    e(em, OP_LOCAL_GET, hi);
    e(em, OP_LOCAL_GET, b + 1);
    e(em, OP_I32_GT_U, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "slice out of bounds");
    e(em, OP_END, 0);
    // slice_copy(src, lo*sz, hi*sz) -> data; the pair's len = hi-lo
    e(em, OP_LOCAL_GET, b);
    e(em, OP_LOCAL_GET, lo);
    if (sz > 1) {
        e(em, OP_I32_CONST, sz == 8 ? 3 : sz == 4 ? 2 : 1);
        e(em, OP_I32_SHL, 0);
    }
    e(em, OP_LOCAL_GET, hi);
    if (sz > 1) {
        e(em, OP_I32_CONST, sz == 8 ? 3 : sz == 4 ? 2 : 1);
        e(em, OP_I32_SHL, 0);
    }
    e(em, OP_CALL, k_ids.slice_copy);
    e(em, OP_LOCAL_GET, hi);
    e(em, OP_LOCAL_GET, lo);
    e(em, OP_I32_SUB, 0);
    emit_value_release(em, st, b);
}

// make([]T, n) zeroed / make([]T, n, fill) shared. The zeroed form
// requires a zero-safe element (the checker); the fill form shares
// the value into every slot (managed fills ride B7.5's walkers).
void emit_make(Em *em, Node *n) {
    Ty *el = n->u.make.elem;
    emit_expr(em, n->u.make.count);
    u32 cnt = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, cnt);
    if (!n->u.make.fill) {
        e(em, OP_LOCAL_GET, cnt);
        e(em, OP_LOCAL_GET, cnt);
        e(em, OP_CALL, k_ids.buf_alloc);
        e(em, OP_LOCAL_GET, cnt);
        return;
    }
    if (ty_is_rc(em, el) || (el->kind == TY_APP
                             && enum_decl_of(em, el))) {
        diag_err(n->span, "make with managed fills rides B7.5");
        em->bad = true;
        return;
    }
    e(em, OP_LOCAL_GET, cnt);
    e(em, OP_LOCAL_GET, cnt);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    emit_expr(em, n->u.make.fill);
    u32 v = new_slot(em, el);
    e(em, OP_LOCAL_SET, v);
    // loop i in 0..cnt: store v at d + i*sz
    u32 i = new_slot(em, ty_new(TY_I32));
    e(em, OP_I32_CONST, 0);
    e(em, OP_LOCAL_SET, i);
    ebtv(em, OP_BLOCK);   // $done
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_LOCAL_GET, cnt);
    e(em, OP_I32_GE_U, 0);
    e(em, OP_BR_IF, 1);
    emit_elem_addr(em, d, i, elem_size(el));
    e(em, OP_LOCAL_GET, v);
    e(em, elem_store(el), 0);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_SET, i);
    e(em, OP_BR, 0);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_LOCAL_GET, d);
    e(em, OP_LOCAL_GET, cnt);
}

// [a, b, c] — a fresh counted block (managed element literals ride
// B7.5: each slot needs its own +1)
void emit_slice_lit(Em *em, Node *n) {
    Sem *ss = sem_of(n);
    Ty *res = ss ? ss->ty : NULL;
    Ty *el = res ? res->u.elem : NULL;
    if (el && (ty_is_rc(em, el)
               || (el->kind == TY_APP && enum_decl_of(em, el)))) {
        diag_err(n->span, "slice literals of managed elements ride B7.5");
        em->bad = true;
        return;
    }
    u32 cnt = (u32)ALEN(n->u.elems);
    u32 sz = el ? elem_size(el) : 4;
    e(em, OP_I32_CONST, cnt);
    e(em, OP_I32_CONST, cnt);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    for (u32 k = 0; k < cnt; k++) {
        emit_expr(em, n->u.elems[k]);
        u32 v = new_slot(em, el);
        e(em, OP_LOCAL_SET, v);
        e(em, OP_LOCAL_GET, d);
        e(em, OP_I32_CONST, k * sz);
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_GET, v);
        e(em, elem_store(el), 0);
    }
    e(em, OP_LOCAL_GET, d);
    e(em, OP_I32_CONST, cnt);
}

// ---- equality and concatenation --------------------------------------------------------

// content ==/!= over (data,len) pairs — k.strequal
void emit_pair_eq(Em *em, Node *n, bool ne) {
    emit_expr(em, n->u.binary.l);
    emit_expr(em, n->u.binary.r);
    e(em, OP_CALL, k_ids.strequal);
    if (ne) e(em, OP_I32_EQZ, 0);
}

// Collect a left-spine + chain's leaf pieces (a + b + c flattens to
// [a, b, c]); non-ADD leaves ride as pieces themselves.
static void collect_cat_pieces(Node *n, Node **out, u32 *cnt) {
    if (n->kind == ND_BINARY && n->u.binary.op == OP_ADD
        && ty_is_buf(sem_of(n->u.binary.l)->ty)) {
        collect_cat_pieces(n->u.binary.l, out, cnt);
        out[(*cnt)++] = n->u.binary.r;
    } else {
        out[(*cnt)++] = n;
    }
}

// s + t (+ u + ...): the left spine flattens at emission — one
// allocation with half-again headroom, then one fill per piece; an
// all-literal chain folds into the pool at compile time. Every
// piece's +1 releases after its bytes land in the block.
void emit_concat(Em *em, Node *n) {
    Node *pieces[64];
    u32 np = 0;
    collect_cat_pieces(n, pieces, &np);
    if (np > 64) np = 64;   // chains beyond 64 split at the parser's tree anyway
    // all-literal chains fold into the pool
    bool all_lit = np > 1;
    usize total_lit = 0;
    for (u32 i = 0; i < np && all_lit; i++) {
        if (pieces[i]->kind != ND_STRING) all_lit = false;
        else total_lit += pieces[i]->u.lit.slen;
    }
    if (all_lit) {
        char *joined = arena_alloc(g_ar, total_lit ? total_lit : 1, 8);
        usize off = 0;
        for (u32 i = 0; i < np; i++) {
            memcpy(joined + off, pieces[i]->u.lit.sval,
                   pieces[i]->u.lit.slen);
            off += pieces[i]->u.lit.slen;
        }
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, joined, total_lit));
        e(em, OP_I32_CONST, (u64)total_lit);
        return;
    }
    if (np == 2) {   // the pairwise shape through k.strcat2
        emit_expr(em, n->u.binary.l);
        u32 lp = new_slots_for(em, sem_of(n->u.binary.l)->ty);
        emit_store_local(em, lp, sem_of(n->u.binary.l)->ty);
        emit_expr(em, n->u.binary.r);
        u32 rp = new_slots_for(em, sem_of(n->u.binary.r)->ty);
        emit_store_local(em, rp, sem_of(n->u.binary.r)->ty);
        e(em, OP_LOCAL_GET, lp);
        e(em, OP_LOCAL_GET, lp + 1);
        e(em, OP_LOCAL_GET, rp);
        e(em, OP_LOCAL_GET, rp + 1);
        e(em, OP_CALL, k_ids.strcat2);
        e(em, OP_LOCAL_SET, lp);   // reuse lp's base for the result ptr
        e(em, OP_LOCAL_GET, rp);
        e(em, OP_CALL, k_ids.srelease);
        e(em, OP_LOCAL_GET, lp);
        e(em, OP_CALL, k_ids.srelease);
        e(em, OP_LOCAL_GET, lp);
        e(em, OP_LOCAL_GET, lp);
        e(em, OP_I32_CONST, 8);
        e(em, OP_I32_SUB, 0);
        e(em, OP_I32_LOAD, 0);
        return;
    }
    // N pieces: park every pair, total the lens, one block, fill each
    u32 *pb = NULL;   // pair bases
    for (u32 i = 0; i < np; i++) {
        emit_expr(em, pieces[i]);
        u32 b = new_slots_for(em, sem_of(pieces[i])->ty);
        emit_store_local(em, b, sem_of(pieces[i])->ty);
        APUSH(pb, b);
    }
    // total = sum of lens
    for (u32 i = 0; i < np; i++) {
        e(em, OP_LOCAL_GET, pb[i] + 1);
        if (i) e(em, OP_I32_ADD, 0);
    }
    // cap = total + total/2 + 1 (parked in fresh temps), then
    // buf_alloc(total, cap) — never reuse a piece's slots
    u32 tot = new_slot(em, ty_new(TY_I32));
    u32 cap = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, tot);
    e(em, OP_LOCAL_GET, tot);
    e(em, OP_I32_CONST, 2);
    e(em, OP_I32_DIV_S, 0);
    e(em, OP_LOCAL_GET, tot);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_SET, cap);
    e(em, OP_LOCAL_GET, tot);
    e(em, OP_LOCAL_GET, cap);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    // fill each piece at a running offset; the offsets ride the
    // piece bases' slots (off_0 = 0)
    u32 run = new_slot(em, ty_new(TY_I32));
    e(em, OP_I32_CONST, 0);
    e(em, OP_LOCAL_SET, run);
    for (u32 i = 0; i < np; i++) {
        e(em, OP_LOCAL_GET, d);
        e(em, OP_LOCAL_GET, run);
        e(em, OP_LOCAL_GET, pb[i]);
        e(em, OP_LOCAL_GET, pb[i] + 1);
        e(em, OP_CALL, k_ids.buf_fill);
        e(em, OP_LOCAL_GET, run);
        e(em, OP_LOCAL_GET, pb[i] + 1);
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_SET, run);
    }
    // every piece's +1 releases; the result pair = (d, total)
    for (u32 i = 0; i < np; i++) {
        e(em, OP_LOCAL_GET, pb[i]);
        e(em, OP_CALL, k_ids.srelease);
    }
    e(em, OP_LOCAL_GET, d);
    e(em, OP_LOCAL_GET, tot);
}

// The amortized append (spec §8, TODO B7.3): `s += e` and the
// single-tail `s = s + e`. k.append writes in place when the block is
// heap-resident, rc==1 (the counting law proves the binding's +1 the
// only reference), and the tail fits the slack; a fresh headroom
// block otherwise (the caller retires the old block only when the
// returned pointer differs). The tail's +1 releases after the copy.
void emit_append_stmt(Em *em, Local *loc, Node *tail) {
    u32 sp = slot_of(em, loc);   // the binding's [ptr, len] slots
    emit_expr(em, tail);
    u32 tp = new_slots_for(em, sem_of(tail)->ty);
    emit_store_local(em, tp, sem_of(tail)->ty);
    e(em, OP_LOCAL_GET, sp);
    e(em, OP_LOCAL_GET, sp + 1);
    e(em, OP_LOCAL_GET, tp);
    e(em, OP_LOCAL_GET, tp + 1);
    e(em, OP_CALL, k_ids.append);
    u32 np = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, np);
    // retire the replaced block (a differing pointer)
    e(em, OP_LOCAL_GET, np);
    e(em, OP_LOCAL_GET, sp);
    e(em, OP_I32_NE, 0);
    ebtv(em, OP_IF);
    frame_open(em, 2, SYM_NONE);
    e(em, OP_LOCAL_GET, sp);
    e(em, OP_CALL, k_ids.srelease);
    e(em, OP_END, 0);
    frame_close(em);
    // the new pair parks into the binding's slots
    e(em, OP_LOCAL_GET, np);
    e(em, OP_I32_CONST, 8);
    e(em, OP_I32_SUB, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_LOCAL_SET, sp + 1);
    e(em, OP_LOCAL_GET, np);
    e(em, OP_LOCAL_SET, sp);
    // the tail's +1 releases (the bytes were copied)
    e(em, OP_LOCAL_GET, tp);
    e(em, OP_CALL, k_ids.srelease);
}

// s[i] = v: bounds-checked element store (scalar elements this wave;
// managed elements ride B7.5's retain-per-slot law)
void emit_index_store(Em *em, Node *lhs, Node *rhs) {
    Sem *ss = sem_of(lhs->u.index.recv);
    Ty *st = ss ? ss->ty : NULL;
    Ty *el = st && st->kind == TY_SLICE ? st->u.elem : NULL;
    if (!el) {
        diag_err(lhs->span, "emit: string elements do not store");
        em->bad = true;
        return;
    }
    if (ty_is_rc(em, el) || ty_is_buf(el)
        || (el->kind == TY_APP && enum_decl_of(em, el))) {
        diag_err(lhs->span, "storing managed elements rides B7.5");
        em->bad = true;
        return;
    }
    u32 b = park_pair(em, lhs->u.index.recv);
    emit_expr(em, lhs->u.index.idx);
    u32 i = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, i);
    emit_bounds_check(em, b + 1, i);
    emit_expr(em, rhs);
    u32 v = new_slot(em, el);
    e(em, OP_LOCAL_SET, v);
    emit_elem_addr(em, b, i, elem_size(el));
    e(em, OP_LOCAL_GET, v);
    e(em, elem_store(el), 0);
    emit_value_release(em, st, b);
}

// the plain-assign flow: the value already sits on the stack
void emit_index_store_target(Em *em, Node *lhs) {
    Sem *ss = sem_of(lhs->u.index.recv);
    Ty *st = ss ? ss->ty : NULL;
    Ty *el = st && st->kind == TY_SLICE ? st->u.elem : NULL;
    if (!el) {
        diag_err(lhs->span, "emit: string elements do not store");
        em->bad = true;
        return;
    }
    if (ty_is_rc(em, el) || ty_is_buf(el)
        || (el->kind == TY_APP && enum_decl_of(em, el))) {
        diag_err(lhs->span, "storing managed elements rides B7.5");
        em->bad = true;
        return;
    }
    u32 v = new_slot(em, el);
    e(em, OP_LOCAL_SET, v);
    u32 b = park_pair(em, lhs->u.index.recv);
    emit_expr(em, lhs->u.index.idx);
    u32 i = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, i);
    emit_bounds_check(em, b + 1, i);
    emit_elem_addr(em, b, i, elem_size(el));
    e(em, OP_LOCAL_GET, v);
    e(em, elem_store(el), 0);
    emit_value_release(em, st, b);
}

// format(fmt, args...) -> string: the printf walk over a string
// builder — literal runs and value text append through k.sb_cat
// (in place when the builder block has slack, grown with headroom
// otherwise); numbers and floats render through the sprint family.
void emit_format(Em *em, Node *call) {
    Node **args = call->kind == ND_CALL ? call->u.call.args
                                        : call->u.method.args;
    Node *fmt = args[0];
    // sb = buf_alloc(0, 64): a builder block with slack to start
    e(em, OP_I32_CONST, 0);
    e(em, OP_I32_CONST, 64);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 sb = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, sb);

    const char *s = fmt->u.lit.sval;
    usize slen = fmt->u.lit.slen, seg = 0, ai = 1;
    while (seg < slen) {
        if (seg + 1 < slen && s[seg] == '{' && s[seg + 1] == '}') {
            Node *arg = args[ai++];
            Sem *as = sem_of(arg);
            Ty *at = as ? as->ty : NULL;
            switch (at ? at->kind : TY_ERR) {
            case TY_BOOL: {
                emit_expr(em, arg);   // the bool's value picks the text
                ebtv(em, OP_IF);
                frame_open(em, 2, SYM_NONE);
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST, POOL_BASE + pool_add(em, "true", 4));
                e(em, OP_I32_CONST, 4);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                e(em, OP_ELSE, 0);
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST, POOL_BASE + pool_add(em, "false", 5));
                e(em, OP_I32_CONST, 5);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                e(em, OP_END, 0);
                frame_close(em);
                break;
            }
            case TY_I8: case TY_I16: case TY_I32:
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST, 0);
                emit_expr(em, arg);
                e(em, OP_I64_EXTEND_I32_S, 0);
                e(em, OP_CALL, k_ids.sprint_i64);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                break;
            case TY_I64:
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST, 0);
                emit_expr(em, arg);
                e(em, OP_CALL, k_ids.sprint_i64);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                break;
            case TY_U8: case TY_U16: case TY_U32: case TY_USIZE:
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST, 0);
                emit_expr(em, arg);
                e(em, OP_I64_EXTEND_I32_U, 0);
                e(em, OP_CALL, k_ids.sprint_u64);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                break;
            case TY_U64:
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST, 0);
                emit_expr(em, arg);
                e(em, OP_CALL, k_ids.sprint_u64);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                break;
            case TY_F64:
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST, 0);
                emit_expr(em, arg);
                e(em, OP_CALL, k_ids.sprint_f64);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                break;
            case TY_F32:
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_I32_CONST, 0);
                emit_expr(em, arg);
                e(em, OP_F64_PROMOTE_F32, 0);
                e(em, OP_CALL, k_ids.sprint_f64);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                break;
            case TY_STRING: {
                emit_expr(em, arg);
                u32 b = new_slots_for(em, at);
                emit_store_local(em, b, at);
                e(em, OP_LOCAL_GET, sb);
                e(em, OP_LOCAL_GET, b);
                e(em, OP_LOCAL_GET, b + 1);
                e(em, OP_CALL, k_ids.sb_cat);
                e(em, OP_LOCAL_SET, sb);
                e(em, OP_LOCAL_GET, b);
                e(em, OP_CALL, k_ids.srelease);   // the arg's +1
                break;
            }
            default:
                diag_err(arg->span, "a '{}' argument must be printable");
                em->bad = true;
                break;
            }
            seg += 2;
            continue;
        }
        // a literal run up to the next '{}'
        usize start = seg;
        while (seg < slen
               && !(seg + 1 < slen && s[seg] == '{' && s[seg + 1] == '}'))
            seg++;
        e(em, OP_LOCAL_GET, sb);
        e(em, OP_I32_CONST, POOL_BASE + pool_add(em, s + start, seg - start));
        e(em, OP_I32_CONST, seg - start);
        e(em, OP_CALL, k_ids.sb_cat);
        e(em, OP_LOCAL_SET, sb);
    }
    // the value: (sb, len@sb-8) — one +1 held by the block
    e(em, OP_LOCAL_GET, sb);
    e(em, OP_LOCAL_GET, sb);
    e(em, OP_I32_CONST, 8);
    e(em, OP_I32_SUB, 0);
    e(em, OP_I32_LOAD, 0);
}
