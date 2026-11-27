// emit_make.c — the make/slice-literal family cut from
// emit_str.c at a pure seam (session 164's size-law repayment):
// emit_make (the counted-block constructor), emit_slice_lit
// (literal rows), and emit_as_slice (the as-matrix's slice
// lane). Bodies moved VERBATIM; the shared emit leaves they call
// (elem_width/elem_store/emit_elem_addr) stay in emit_str.c and
// dropped static with prototypes in check_i.h.

#include "emit_i.h"
void emit_make(Em *em, Node *n) {
    Ty *el = n->u.make.elem;
    Sem *ms = sem_of(n->u.make.count);
    Ty *mct = ms ? ms->ty : NULL;
    ValType mlt = mct ? lane_of(mct) : VT_I32;
    // W.R19 C1 (type-system §20): any integer count converts to the
    // usize lane checked — a negative signed count, or a 64-lane
    // count past the target's usize, answers the defined panic (the
    // make count negative text retires; the comptime-known negative
    // still panics here — the 1/0 law: never a compile refusal)
    emit_expr(em, n->u.make.count);
    if (mlt == VT_I64) {
        u32 w = new_slot(em, ty_new(TY_I64));
        e(em, OP_LOCAL_SET, w);
        e(em, OP_LOCAL_GET, w);
        e(em, OP_I64_CONST, 0);
        e(em, OP_I64_LT_S, 0);
        e(em, OP_LOCAL_GET, w);
        e(em, OP_I64_CONST, 4294967295);
        e(em, OP_I64_GT_U, 0);
        e(em, OP_I32_OR, 0);
        ebtv(em, OP_IF);
        emit_panic(em, "index out of range");
        e(em, OP_END, 0);
        e(em, OP_LOCAL_GET, w);
        e(em, OP_I32_WRAP_I64, 0);
    } else {
        if (mlt == VT_F64) e(em, OP_I32_TRUNC_SAT_F64, 0);
        else if (mlt == VT_F32) e(em, OP_I32_TRUNC_SAT_F32, 0);
    }
    u32 cnt = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, cnt);
    // the guard rides the VALUE, not the static lane: a folded
    // comptime-negative count types usize (the literal adaptation)
    // and would wrap into a giant allocation — the 1/0 law makes
    // the panic defined whichever spelling computed it
    e(em, OP_LOCAL_GET, cnt);
    e(em, OP_I32_CONST, 0);
    e(em, OP_I32_LT_S, 0);
    ebtv(em, OP_IF);
    emit_panic(em, "index out of range");
    e(em, OP_END, 0);
    // buf_alloc takes BYTES: the count scales by the element width
    // (k.buf_alloc(len, cap) stamps a byte block; passing the raw
    // count under-allocates 4x/8x for wide elements and the fill
    // loop scribbles past the block)
    u32 sz = elem_width(em, el);
    u32 bytes = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_GET, cnt);
    e(em, OP_I32_CONST, sz);
    e(em, OP_I32_MUL, 0);
    e(em, OP_LOCAL_SET, bytes);
    if (!n->u.make.fill) {
        e(em, OP_LOCAL_GET, bytes);
        e(em, OP_LOCAL_GET, bytes);
        e(em, OP_CALL, k_ids.buf_alloc);
        e(em, OP_LOCAL_GET, cnt);
        return;
    }
    e(em, OP_LOCAL_GET, bytes);
    e(em, OP_LOCAL_GET, bytes);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    emit_stamp_slice_walker(em, d, el);
    emit_expr(em, n->u.make.fill);
    u32 v = new_slots_for(em, el);
    emit_store_local(em, v, el);
    u32 ln;
    ValType *ls = lanes_of_ty(em, el, &ln);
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
    // the cell: multi-slot elements (string/slice pairs, fn pairs,
    // enum rows) store lane by lane at the computed address;
    // scalars take one elem_store
    if (ln > 1) {
        u32 bo = 0;
        for (u32 j = 0; j < ln; j++) {
            emit_elem_addr(em, d, i, sz);
            if (bo) {
                e(em, OP_I32_CONST, bo);
                e(em, OP_I32_ADD, 0);
            }
            e(em, OP_LOCAL_GET, v + j);
            switch (ls[j]) {
            case VT_I64: e(em, OP_I64_STORE, 0); break;
            case VT_F64: e(em, OP_F64_STORE, 0); break;
            case VT_F32: e(em, OP_F32_STORE, 0); break;
            default: e(em, OP_I32_STORE, 0); break;
            }
            bo += (u32)emit_lane_bytes(ls[j]);
        }
    } else if (ln == 1) {
        emit_elem_addr(em, d, i, sz);
        e(em, OP_LOCAL_GET, v);
        e(em, elem_store(el), 0);
    }
    // ln == 0 (a `[]()` fill) writes NO cell: the address + store
    // would push an address nothing consumes (the session-154
    // validate find, the make twin of the element-store guards)
    // the fill's +1 covers cell 0; every further cell owns its own
    // (a shared value, per-cell release at death) — kind-aware:
    // struct refs retain the base, buffers sretain the data ptr,
    // fn values retain the box (slot 1), weak wretains. The S1.3
    // conversion: managed-payload enum rows take the tag-dispatched
    // retain per further cell (one fill +1 cannot serve N cells —
    // the copies-alias hole the conversion exists to close)
    if (ty_is_rc(em, el) || ty_is_buf(el) || el->kind == TY_WEAK
        || ty_is_managed_enum(em, el) || ty_agg_managed(em, el)) {
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, 0);
        e(em, OP_I32_GT_U, 0);
        ebtv(em, OP_IF);
        if (el->kind == TY_WEAK) {
            e(em, OP_LOCAL_GET, v);
            e(em, OP_CALL, k_ids.wretain);
            e(em, OP_DROP, 0);
        } else if (ty_is_buf(el)) {
            e(em, OP_LOCAL_GET, v);
            e(em, OP_CALL, k_ids.sretain);
            e(em, OP_DROP, 0);
        } else if (el->kind == TY_FN) {
            e(em, OP_LOCAL_GET, v + 1);
            e(em, OP_CALL, k_ids.retain);
            e(em, OP_DROP, 0);
        } else if (ty_is_managed_enum(em, el)) {
            emit_enum_ref_walk(em, el, v, true);
        } else if (ty_agg_managed(em, el)) {
            // the inline-aggregate conversion: the fill row's walk
            // retains every managed element (the parked fill row)
            emit_agg_ref_walk(em, el, v, true);
        } else {
            e(em, OP_LOCAL_GET, v);
            // a []Shared cell's element rides the atomic keep (§27-1)
            e(em, OP_CALL, k_keep_of(el));
            e(em, OP_DROP, 0);
        }
        e(em, OP_END, 0);
    }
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
    u32 cnt = (u32)ALEN(n->u.elems);
    u32 sz = el ? elem_width(em, el) : 4;
    // THE NULL EMPTY SLICE (self's memory-wall law, carried home —
    // the 48-byte Vec buffer divergence's seat): a zero-length
    // literal owns no block. The (0, 0) pair rides two const lanes
    // and every boundary's zero guard owns the null ptr —
    // sretain/srelease test the pooltop bound first (a pool ptr
    // no-ops), a length-0 walk loops zero times, a length-0 span
    // never reads its base. No buf_alloc, no walker stamp: no
    // block exists to carry one, and the walker TABLE stays
    // prescan-driven (a program with no empty literal builds the
    // exact bytes it always did). Every Vec.default()/Map.default()
    // field stops paying a counted block per construction.
    if (cnt == 0) {
        e(em, OP_I32_CONST, 0);
        e(em, OP_I32_CONST, 0);
        return;
    }
    // byte-sized allocation (buf_alloc takes bytes, not elements)
    u32 nbytes = cnt * sz;
    e(em, OP_I32_CONST, nbytes);
    e(em, OP_I32_CONST, nbytes);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    emit_stamp_slice_walker(em, d, el);
    for (u32 k = 0; k < cnt; k++) {
        emit_expr(em, n->u.elems[k]);   // +1 moves into the cell
        u32 v = new_slots_for(em, el);
        emit_store_local(em, v, el);
        if (slots_of_ty(em, el) > 1) {
            emit_row_store(em, d, k * sz, v, el);
        } else {
            e(em, OP_LOCAL_GET, d);
            e(em, OP_I32_CONST, k * sz);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, v);
            e(em, elem_store(el), 0);
        }
    }
    e(em, OP_LOCAL_GET, d);
    e(em, OP_I32_CONST, cnt);
}

// a.as_slice() — the array's dynamic view (W.0.2.3c): a heap
// slice COPY of the parked row. The row is a borrow, so EVERY
// managed cell retains (unlike make-with-fill, whose cell 0 rides
// the fill's own +1); enum-row elements are borrows (0.1.0) — no
// retains, the make law
void emit_as_slice(Em *em, Node *n) {
    Sem *rs = sem_of(n->u.method.recv);
    Ty *at = rs ? rs->ty : NULL;
    if (!at || at->kind != TY_ARRAY) {
        em->bad = true;
        return;
    }
    Ty *el = at->u.array.elem;
    u32 cnt = at->u.array.n;
    u32 sz = elem_width(em, el);
    u32 nbytes = cnt * sz;
    e(em, OP_I32_CONST, nbytes);
    e(em, OP_I32_CONST, nbytes);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    emit_stamp_slice_walker(em, d, el);
    emit_expr(em, n->u.method.recv);
    u32 ns;
    (void)lanes_of_ty(em, at, &ns);
    u32 base = new_slots_for(em, at);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, base + k - 1);
    u32 ln;
    ValType *els = lanes_of_ty(em, el, &ln);
    for (u32 i = 0; i < cnt; i++) {
        for (u32 j = 0; j < ln; j++) e(em, OP_LOCAL_GET, base + i * ln + j);
        u32 v = new_slots_for(em, el);
        emit_store_local(em, v, el);
        if (ln > 1) {
            u32 bo = 0;
            for (u32 j = 0; j < ln; j++) {
                e(em, OP_LOCAL_GET, d);
                e(em, OP_I32_CONST, i * sz + bo);
                e(em, OP_I32_ADD, 0);
                e(em, OP_LOCAL_GET, v + j);
                switch (els[j]) {
                case VT_I64: e(em, OP_I64_STORE, 0); break;
                case VT_F64: e(em, OP_F64_STORE, 0); break;
                case VT_F32: e(em, OP_F32_STORE, 0); break;
                default: e(em, OP_I32_STORE, 0); break;
                }
                bo += (u32)emit_lane_bytes(els[j]);
            }
        } else {
            e(em, OP_LOCAL_GET, d);
            e(em, OP_I32_CONST, i * sz);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, v);
            e(em, elem_store(el), 0);
        }
        if (el->kind == TY_WEAK) {
            e(em, OP_LOCAL_GET, v);
            e(em, OP_CALL, k_ids.wretain);
            e(em, OP_DROP, 0);
        } else if (ty_is_buf(el)) {
            e(em, OP_LOCAL_GET, v);
            e(em, OP_CALL, k_ids.sretain);
            e(em, OP_DROP, 0);
        } else if (el->kind == TY_FN) {
            e(em, OP_LOCAL_GET, v + 1);
            e(em, OP_CALL, k_ids.retain);
            e(em, OP_DROP, 0);
        } else if (ty_is_rc(em, el)) {
            e(em, OP_LOCAL_GET, v);
            // a []Shared cell's element rides the atomic keep (§27-1)
            e(em, OP_CALL, k_keep_of(el));
            e(em, OP_DROP, 0);
        }
    }
    e(em, OP_LOCAL_GET, d);
    e(em, OP_I32_CONST, cnt);
}
