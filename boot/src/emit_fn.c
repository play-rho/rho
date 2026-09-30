// emit_fn.c — the fn-value layer (B7.4): closures as counted capture
// boxes, calls through fn-typed values (table dispatch), variadic
// call packing, and self tail calls rewritten to loops (TCO).
//
// Value model: a fn value is the pair [fnidx: i32, box: i32]. The
// box is a plain k.alloc block holding the captured values in slot
// order (base convention — retain/release take the box pointer);
// box == 0 marks a capture-free value, and the kernel's pool guard
// makes its retains and releases no-ops (spec §1.1: capture-free fn
// values count nothing). Closure bodies emit as wasm functions whose
// parameter 0 is the box; their table slots follow the walker table
// (a second element segment). Managed captures release through a
// per-closure walker appended after the struct walkers.

#include "emit_i.h"
#include "diag.h"

int emit_lane_bytes(ValType v);   // emit_enum.c

// ---- capture reads -----------------------------------------------------------------
//
// Inside a closure body, a path that resolves to a captured local
// loads from the box (param 0) at the capture's offset — the value
// read yields +1 for managed kinds like any expression.

// is loc captured by the closure being emitted? yields the byte
// offset (past the block header) and the capture index
bool emit_capture_info(Em *em, Local *loc, u32 *off, u32 *idx) {
    if (!em->cur_closure) return false;
    Sem *cs = sem_of(em->cur_closure);
    Local **caps = cs->captures;
    usize n = ALEN(caps);
    for (usize i = 0; i < n; i++) {
        if (caps[i] != loc) continue;
        // offsets: cumulative lane widths in capture order
        u32 acc = 0;
        for (usize k = 0; k < i; k++) {
            Ty *kt = caps[k]->ty;
            u32 ln;
            ValType *ls = lanes_of_ty(em, kt, &ln);
            for (u32 j = 0; j < ln; j++)
                acc += (u32)emit_lane_bytes(ls[j]);
        }
        *off = K_HDR_BYTES + acc;
        *idx = (u32)i;
        return true;
    }
    return false;
}

// the captured value read: [slots...] with managed +1s
void emit_capture_read(Em *em, Local *loc, u32 off) {
    Ty *ct = loc->ty;
    u32 box = 0;   // the box is always param slot 0 in a closure fn
    u32 ln;
    ValType *ls = lanes_of_ty(em, ct, &ln);
    if (ty_is_buf(ct)) {
        // (ptr, len) with the ptr's +1
        e(em, OP_LOCAL_GET, box);
        e(em, OP_I32_CONST, off);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.sretain);
        e(em, OP_LOCAL_GET, box);
        e(em, OP_I32_CONST, off + 4);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
    } else if (ct->kind == TY_FN) {
        // [fi, box] with the box's +1
        e(em, OP_LOCAL_GET, box);
        e(em, OP_I32_CONST, off);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_LOCAL_GET, box);
        e(em, OP_I32_CONST, off + 4);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.retain);
    } else if (ty_is_rc(em, ct)) {
        e(em, OP_LOCAL_GET, box);
        e(em, OP_I32_CONST, off);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.retain);
    } else {
        // an unmanaged row, lane widths in order
        u32 bo = 0;
        for (u32 k = 0; k < ln; k++) {
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off + bo);
            e(em, OP_I32_ADD, 0);
            if (ls[k] == VT_I64) e(em, OP_I64_LOAD, 0);
            else if (ls[k] == VT_F64) e(em, OP_F64_LOAD, 0);
            else if (ls[k] == VT_F32) e(em, OP_F32_LOAD, 0);
            else e(em, OP_I32_LOAD, 0);
            bo += (u32)emit_lane_bytes(ls[k]);
        }
    }
}

// ---- signature types ---------------------------------------------------------------

// find or register (box, param lanes) -> (ret lanes) in the module's
// type list; linear search (type counts stay small)
static u32 sig_type_idx(Em *em, ValType *ps, usize np, ValType *rs,
                        usize nr) {
    for (usize i = 0; i < ALEN(em->m->types); i++) {
        WType *t = &em->m->types[i];
        if (ALEN(t->params) != np || ALEN(t->results) != nr) continue;
        bool ok = true;
        for (usize k = 0; k < np && ok; k++)
            if (t->params[k] != ps[k]) ok = false;
        for (usize k = 0; k < nr && ok; k++)
            if (t->results[k] != rs[k]) ok = false;
        if (ok) return (u32)i;
    }
    WType t;
    memset(&t, 0, sizeof t);
    t.params = NULL;
    t.results = NULL;
    for (usize k = 0; k < np; k++) APUSH(t.params, ps[k]);
    for (usize k = 0; k < nr; k++) APUSH(t.results, rs[k]);
    APUSH(em->m->types, t);
    return (u32)ALEN(em->m->types) - 1;
}

// the closure body's wasm signature: (box, params...) -> ret
static u32 closure_sig_type(Em *em, Node *closure) {
    ValType *ps = NULL, *rs = NULL;
    ValType b = VT_I32;
    APUSH(ps, b);   // the box rides param 0
    for (usize i = 0; i < ALEN(closure->u.fn.params); i++) {
        Ty *pt = closure->u.fn.params[i].ty;
        u32 ln;
        ValType *ls = lanes_of_ty(em, pt, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(ps, ls[k]);
    }
    Ty *ret = closure->u.fn.ret;
    if (ret && ret->kind != TY_UNIT) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, ret, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(rs, ls[k]);
    }
    return sig_type_idx(em, ps, ALEN(ps), rs, ALEN(rs));
}

// ---- capture layout ------------------------------------------------------------------

typedef struct CapLayout {
    u32 nbytes;      // data bytes after the 16-byte header
    bool managed;    // any managed capture (walker needed)
    u32 *offs;       // per-capture byte offset
    Local **caps;    // the captures in order
    usize n;
} CapLayout;

static void cap_layout(Em *em, Node *closure, CapLayout *out) {
    memset(out, 0, sizeof *out);
    Sem *cs = sem_of(closure);
    out->caps = cs->captures;
    out->n = ALEN(cs->captures);
    u32 off = 0;
    for (usize i = 0; i < out->n; i++) {
        Ty *ct = out->caps[i]->ty;
        u32 ln;
        ValType *ls = lanes_of_ty(em, ct, &ln);
        APUSH(out->offs, off);
        for (u32 k = 0; k < ln; k++)
            off += (u32)emit_lane_bytes(ls[k]);
        if (ty_is_rc(em, ct) || ty_is_buf(ct) || ct->kind == TY_FN)
            out->managed = true;
    }
    out->nbytes = off;
}

// the table slot assigned by the pre-scan (emit_program); 0 when the
// pre-scan has not run (an emit without the program driver)
u32 emit_closure_slot(Em *em, Node *closure) {
    void *hit = map_get(em->closure_idx, ptr_key(closure));
    return hit ? (u32)(uintptr_t)hit : 0;
}

// ---- closure bodies ------------------------------------------------------------------

// like emit_fn, but param 0 is the box (untracked: the CALLER owns
// the box's +1 for the call's duration) and the body never emits as
// an ordinary function
void emit_closure_fn(Em *em, Node *closure) {
    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = closure_sig_type(em, closure);
    wf.name = "k.closure";
    wf.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    wf.code = NULL;
    wf.locals = NULL;

    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 0;
    em->nframes = 0;
    em->nscopes = 0;
    em->slots = map_new();
    Node *saved_closure = em->cur_closure;
    em->cur_closure = closure;
    APUSH(em->m->funcs, wf);

    scope_push(em);
    extern Local **ck_param_locals_of(Node *fn);
    Local **pl = ck_param_locals_of(closure);
    u32 pslot = 1;   // slot 0 is the box
    for (usize i = 0; i < ALEN(closure->u.fn.params); i++) {
        Ty *pt = closure->u.fn.params[i].ty;
        if (pl && ALEN(pl) > i && pl[i]) {
            map_put(em->slots, ptr_key(pl[i]),
                    (void *)(uintptr_t)(pslot + 1));
            scope_track(em, pl[i], pslot,
                        ty_is_rc(em, pt) || ty_is_buf(pt));
        }
        u32 ln;
        (void)lanes_of_ty(em, pt, &ln);
        pslot += ln;
    }
    em->nlocals_alloc = pslot;

    emit_block_res(em, closure->u.fn.body, EM_NO_RES, NULL);
    emit_cleanup(em, 0);
    em->nscopes = 0;
    em->cur_closure = saved_closure;
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
    map_put(em->closure_fnidx, ptr_key(closure),
            (void *)(uintptr_t)(wf.idx + 1));
}

// ---- closure values --------------------------------------------------------------------

// the walker fn body for a capture box with managed captures:
// releases each managed capture at its offset (fn values release
// their box slot, buffers srelease their data pointer, struct
// references release the base)
void emit_closure_walker(Em *em, Node *closure) {
    CapLayout cl;
    cap_layout(em, closure, &cl);
    WType wt;
    memset(&wt, 0, sizeof wt);
    ValType *wp = NULL;
    ValType w0 = VT_I32;
    APUSH(wp, w0);
    wt.params = wp;
    APUSH(em->m->types, wt);
    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = ALEN(em->m->types) - 1;
    wf.name = "k.walk.closure";
    wf.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 0;
    wf.code = NULL;
    wf.locals = NULL;
    APUSH(em->m->funcs, wf);
    for (usize i = 0; i < cl.n; i++) {
        Ty *ct = cl.caps[i]->ty;
        if (ty_is_rc(em, ct)) {
            e(em, OP_LOCAL_GET, 0);
            e(em, OP_I32_CONST, K_HDR_BYTES + cl.offs[i]);
            e(em, OP_I32_ADD, 0);
            e(em, OP_I32_LOAD, 0);
            e(em, OP_CALL, k_ids.release);
        } else if (ty_is_buf(ct)) {
            // the captured pair: release the data pointer (slot 0)
            e(em, OP_LOCAL_GET, 0);
            e(em, OP_I32_CONST, K_HDR_BYTES + cl.offs[i]);
            e(em, OP_I32_ADD, 0);
            e(em, OP_I32_LOAD, 0);
            e(em, OP_CALL, k_ids.srelease);
        } else if (ct->kind == TY_FN) {
            // the captured value's box rides the pair's slot 1
            e(em, OP_LOCAL_GET, 0);
            e(em, OP_I32_CONST, K_HDR_BYTES + cl.offs[i] + 4);
            e(em, OP_I32_ADD, 0);
            e(em, OP_I32_LOAD, 0);
            e(em, OP_CALL, k_ids.release);
        }
    }
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
}

// a closure value: allocate the box, copy the captures in (+1 each
// for managed kinds — the counting law), stamp the walker, and push
// [fnidx, box] (box 0 when nothing is captured)
void emit_closure_value(Em *em, Node *n) {
    CapLayout cl;
    cap_layout(em, n, &cl);
    u32 slot = emit_closure_slot(em, n);
    if (cl.n == 0) {
        e(em, OP_I32_CONST, slot);
        e(em, OP_I32_CONST, 0);
        return;
    }
    u32 walker = 0;
    if (cl.managed) {
        void *hit = map_get(em->closure_walker, ptr_key(n));
        walker = hit ? (u32)(uintptr_t)hit : 0;
    }
    // box = alloc(16 + nbytes); rc = 1 (this value's +1)
    e(em, OP_I32_CONST, K_HDR_BYTES + cl.nbytes);
    e(em, OP_CALL, k_ids.alloc);
    u32 box = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, box);
    e(em, OP_LOCAL_GET, box);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_STORE, 0);
    if (walker) {
        e(em, OP_LOCAL_GET, box);
        e(em, OP_I32_CONST, 8);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, walker);
        e(em, OP_I32_STORE, 0);
        e(em, OP_LOCAL_GET, box);
        e(em, OP_I32_CONST, 12);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, K_HDR_BYTES + cl.nbytes);
        e(em, OP_I32_STORE, 0);
    }
    // captures: read the outer binding (+1 for managed kinds — the
    // counting law) and store each slot into the box immediately
    for (usize i = 0; i < cl.n; i++) {
        Local *loc = cl.caps[i];
        Ty *ct = loc->ty;
        u32 src = slot_of(em, loc);
        u32 off = K_HDR_BYTES + cl.offs[i];
        u32 t1 = new_slot(em, ty_new(TY_I32));
        u32 t2 = new_slot(em, ty_new(TY_I32));
        (void)t2;
        if (ty_is_buf(ct)) {
            // (ptr, len): the ptr retains (data-pointer form)
            e(em, OP_LOCAL_GET, src);
            e(em, OP_CALL, k_ids.sretain);
            e(em, OP_LOCAL_SET, t1);
            u32 t2b = new_slot(em, ty_new(TY_I32));
            e(em, OP_LOCAL_GET, src + 1);
            e(em, OP_LOCAL_SET, t2b);
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, t1);
            e(em, OP_I32_STORE, 0);
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off + 4);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, t2b);
            e(em, OP_I32_STORE, 0);
        } else if (ct->kind == TY_FN) {
            // [fi, box]: the box retains; both slots copy
            e(em, OP_LOCAL_GET, src + 1);
            e(em, OP_CALL, k_ids.retain);
            e(em, OP_LOCAL_SET, t1);
            u32 t2c = new_slot(em, ty_new(TY_I32));
            e(em, OP_LOCAL_GET, src);
            e(em, OP_LOCAL_SET, t2c);
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, t2c);
            e(em, OP_I32_STORE, 0);
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off + 4);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, t1);
            e(em, OP_I32_STORE, 0);
        } else if (ty_is_rc(em, ct)) {
            e(em, OP_LOCAL_GET, src);
            e(em, OP_CALL, k_ids.retain);
            e(em, OP_LOCAL_SET, t1);
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, t1);
            e(em, OP_I32_STORE, 0);
        } else {
            // an unmanaged row: slot-by-slot, width per lane
            u32 ln;
            ValType *ls = lanes_of_ty(em, ct, &ln);
            u32 bo = 0;
            for (u32 k = 0; k < ln; k++) {
                e(em, OP_LOCAL_GET, src + k);
                if (ls[k] == VT_I64 || ls[k] == VT_F64) {
                    u32 wide = new_slot(em, ty_new(ls[k] == VT_I64
                                                   ? TY_I64 : TY_F64));
                    e(em, OP_LOCAL_SET, wide);
                    e(em, OP_LOCAL_GET, box);
                    e(em, OP_I32_CONST, off + bo);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, wide);
                    e(em, ls[k] == VT_I64 ? OP_I64_STORE : OP_F64_STORE, 0);
                    bo += 8;
                } else {
                    e(em, OP_LOCAL_SET, t1);
                    WOp st = ls[k] == VT_F32 ? OP_F32_STORE : OP_I32_STORE;
                    e(em, OP_LOCAL_GET, box);
                    e(em, OP_I32_CONST, off + bo);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, t1);
                    e(em, st, 0);
                    bo += 4;
                }
            }
        }
    }
    e(em, OP_I32_CONST, slot);
    e(em, OP_LOCAL_GET, box);
}

// ---- calls through fn values -------------------------------------------------------------

void emit_fn_value_call(Em *em, Node *n) {
    Sem *s = sem_of(n);
    Node *callee = n->kind == ND_CALL ? n->u.call.callee : NULL;
    if (!callee) {
        diag_err(n->span, "emit: fn-value call shape");
        em->bad = true;
        return;
    }
    Ty *ct = sem_of(callee) ? sem_of(callee)->ty : NULL;
    if (!ct || ct->kind != TY_FN) {
        diag_err(n->span, "emit: fn-value call without a fn type");
        em->bad = true;
        return;
    }
    // the callee value parks into [fi, box]
    emit_expr(em, callee);
    u32 v = new_slots_for(em, ct);
    emit_store_local(em, v, ct);
    // signature type: (box, params) -> ret
    ValType *ps = NULL, *rs = NULL;
    ValType b = VT_I32;
    APUSH(ps, b);
    for (usize i = 0; i < ALEN(ct->u.fn.params); i++) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, ct->u.fn.params[i], &ln);
        for (u32 k = 0; k < ln; k++) APUSH(ps, ls[k]);
    }
    if (ct->u.fn.ret && ct->u.fn.ret->kind != TY_UNIT) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, ct->u.fn.ret, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(rs, ls[k]);
    }
    u32 tidx = sig_type_idx(em, ps, ALEN(ps), rs, ALEN(rs));
    // [box, args..., fnidx] call_indirect
    e(em, OP_LOCAL_GET, v + 1);
    for (usize i = 0; i < ALEN(n->u.call.args); i++)
        emit_expr(em, n->u.call.args[i]);
    e(em, OP_LOCAL_GET, v);
    e(em, OP_CALL_INDIRECT, tidx);
    // the callee VALUE's +1 (the box) releases after the call
    e(em, OP_LOCAL_GET, v + 1);
    e(em, OP_CALL, k_ids.release);
    (void)s;
}

// ---- variadic packing ----------------------------------------------------------------
//
// A call past a variadic fn's fixed params packs the extras into a
// FRESH counted buffer of element pairs ([ptr, len] for strings);
// the block stamps a walker releasing the elements at death.

// the []string buffer walker: n = len@base+16; release each pair
void emit_slicebuf_walker(Em *em) {
    WType wt;
    memset(&wt, 0, sizeof wt);
    ValType *wp = NULL;
    ValType w0 = VT_I32;
    APUSH(wp, w0);
    wt.params = wp;
    APUSH(em->m->types, wt);
    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = ALEN(em->m->types) - 1;
    wf.name = "k.walk.slicebuf";
    wf.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 0;
    APUSH(em->m->funcs, wf);
    u32 i = new_slot(em, ty_new(TY_I32));
    // loop: while i < n: srelease(mem[base + 24 + i*8])
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, 16);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_I32_GE_U, 0);
    e(em, OP_BR_IF, 1);
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, 24);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_I32_CONST, 3);
    e(em, OP_I32_SHL, 0);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_CALL, k_ids.srelease);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_I32_CONST, 1);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_SET, i);
    e(em, OP_BR, 0);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    frame_close(em);
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
}

// A managed-element slice walker: the block's data (param 0) with
// len@+16, elements from +24 — rc refs release per element (stride
// 4); enum elements park their lane row then row-release (stride =
// the row's byte width).
void emit_slice_elem_walker(Em *em, Ty *el) {
    WType wt;
    memset(&wt, 0, sizeof wt);
    ValType *wp = NULL;
    ValType w0 = VT_I32;
    APUSH(wp, w0);
    wt.params = wp;
    APUSH(em->m->types, wt);
    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = ALEN(em->m->types) - 1;
    wf.name = arena_sprintf(g_ar, "k.walk.slice.%s", ty_fmt(el));
    wf.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 1;   // param 0: the block data ptr
    em->nframes = 0;
    APUSH(em->m->funcs, wf);
    bool is_enum = el->kind == TY_APP && enum_decl_of(em, el) != NULL;
    u32 ln = 0;
    ValType *ls = NULL;
    if (is_enum) ls = lanes_of_ty(em, el, &ln);
    u32 stride = is_enum ? 0 : 4;
    if (is_enum)
        for (u32 k = 0; k < ln; k++)
            stride += (u32)emit_lane_bytes(ls[k]);
    u32 i = new_slot(em, ty_new(TY_I32));
    u32 eb = UINT32_MAX;
    if (is_enum) eb = new_slots_for(em, el);
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, 16);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_I32_GE_U, 0);
    e(em, OP_BR_IF, 1);
    if (is_enum) {
        // park the element's lanes, then the tag-dispatched release
        u32 bo = 0;
        for (u32 k = 0; k < ln; k++) {
            e(em, OP_LOCAL_GET, 0);
            e(em, OP_I32_CONST, 24);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, i);
            e(em, OP_I32_CONST, stride);
            e(em, OP_I32_MUL, 0);
            e(em, OP_I32_ADD, 0);
            e(em, OP_I32_CONST, bo);
            e(em, OP_I32_ADD, 0);
            if (ls[k] == VT_I64) e(em, OP_I64_LOAD, 0);
            else if (ls[k] == VT_F64) e(em, OP_F64_LOAD, 0);
            else if (ls[k] == VT_F32) e(em, OP_F32_LOAD, 0);
            else e(em, OP_I32_LOAD, 0);
            e(em, OP_LOCAL_SET, eb + k);
            bo += (u32)emit_lane_bytes(ls[k]);
        }
        emit_enum_row_release(em, el, eb);
    } else {
        e(em, OP_LOCAL_GET, 0);
        e(em, OP_I32_CONST, 24);
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, stride);
        e(em, OP_I32_MUL, 0);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_CALL, k_ids.release);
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
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
}

// pack the extra args [from..nargs) into a rest slice; pushes the
// (ptr, len) pair with the elements' +1s moved in
void emit_pack_variadic(Em *em, Node *call, usize from, Ty *elem) {
    Node **args = call->kind == ND_CALL ? call->u.call.args
                                        : call->u.method.args;
    usize nargs = call->kind == ND_CALL ? ALEN(call->u.call.args)
                                        : ALEN(call->u.method.args);
    u32 n = (u32)(nargs - from);
    // the byte count first (buf_alloc takes bytes, not elements),
    // then the per-kind element walker, then per-element lane stores
    // at k*sz (the make-fill shape: scalars store plainly, managed
    // elements move their +1s in)
    u32 ln;
    ValType *ls = lanes_of_ty(em, elem, &ln);
    u32 sz = 0;
    for (u32 k = 0; k < ln; k++) sz += (u32)emit_lane_bytes(ls[k]);
    e(em, OP_I32_CONST, n * sz);
    e(em, OP_I32_CONST, n * sz);
    e(em, OP_CALL, k_ids.buf_alloc);
    u32 d = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, d);
    extern void emit_stamp_slice_walker(Em *em, u32 d, Ty *el);
    emit_stamp_slice_walker(em, d, elem);
    for (u32 k = 0; k < n; k++) {
        emit_expr(em, args[from + k]);   // managed +1s move into cells
        Ty *at = args[from + k] ? sem_of(args[from + k])->ty : NULL;
        u32 v = new_slots_for(em, at ? at : elem);
        emit_store_local(em, v, at ? at : elem);
        u32 bo = 0;
        for (u32 j = 0; j < ln; j++) {
            e(em, OP_LOCAL_GET, d);
            e(em, OP_I32_CONST, k * sz + bo);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, v + j);
            switch (ls[j]) {
            case VT_I64: e(em, OP_I64_STORE, 0); break;
            case VT_F64: e(em, OP_F64_STORE, 0); break;
            case VT_F32: e(em, OP_F32_STORE, 0); break;
            default: e(em, OP_I32_STORE, 0); break;
            }
            bo += (u32)emit_lane_bytes(ls[j]);
        }
    }
    e(em, OP_LOCAL_GET, d);
    e(em, OP_I32_CONST, n);
}

// ---- the pre-scan ------------------------------------------------------------------
//
// Walk every emitted function body (and closure bodies, recursively)
// in emission order, collecting ND_CLOSURE nodes. Managed-capture
// closures take walker ids after the struct walkers; every closure
// takes a table slot after the walker region. Deterministic: the
// same AST order as emission.

static void scan_closures(Node *n, Node **out, usize *cnt);

static void scan_expr(Node *n, Node **out, usize *cnt) {
    if (!n) return;
    switch (n->kind) {
    case ND_CLOSURE:
        if (*cnt < 512) out[(*cnt)++] = n;
        scan_closures(n->u.fn.body, out, cnt);
        return;
    case ND_BINARY:
        scan_expr(n->u.binary.l, out, cnt);
        scan_expr(n->u.binary.r, out, cnt);
        return;
    case ND_UNARY:
        scan_expr(n->u.unary.opnd, out, cnt);
        return;
    case ND_CALL:
        scan_expr(n->u.call.callee, out, cnt);
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            scan_expr(n->u.call.args[i], out, cnt);
        return;
    case ND_METHOD:
        scan_expr(n->u.method.recv, out, cnt);
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            scan_expr(n->u.method.args[i], out, cnt);
        return;
    case ND_FIELD:
        scan_expr(n->u.field.recv, out, cnt);
        return;
    case ND_INDEX:
        scan_expr(n->u.index.recv, out, cnt);
        scan_expr(n->u.index.idx, out, cnt);
        return;
    case ND_SLICE:
        scan_expr(n->u.range.recv, out, cnt);
        scan_expr(n->u.range.lo, out, cnt);
        scan_expr(n->u.range.hi, out, cnt);
        return;
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            scan_expr(n->u.elems[i], out, cnt);
        return;
    case ND_STRUCT_LIT:
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++)
            scan_expr(n->u.agg.fvals[i], out, cnt);
        return;
    case ND_IF:
        scan_expr(n->u.if_.cond, out, cnt);
        scan_closures(n->u.if_.then_blk, out, cnt);
        scan_closures(n->u.if_.else_blk, out, cnt);
        return;
    case ND_MATCH:
        scan_expr(n->u.match_.scrutinee, out, cnt);
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            scan_expr(n->u.match_.arms[i]->u.arm.guard, out, cnt);
            scan_closures(n->u.match_.arms[i]->u.arm.body, out, cnt);
        }
        return;
    case ND_Q:
    case ND_AS:
    case ND_PANIC:
        scan_expr(n->kind == ND_Q || n->kind == ND_AS
                  ? n->u.expr1 : n->u.expr1, out, cnt);
        if (n->kind == ND_AS) scan_expr(n->u.as_.expr, out, cnt);
        return;
    default:
        return;
    }
}

static void scan_closures(Node *n, Node **out, usize *cnt) {
    if (!n) return;
    switch (n->kind) {
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            scan_closures(n->u.block.stmts[i], out, cnt);
        scan_expr(n->u.block.tail, out, cnt);
        return;
    case ND_LET:
        scan_expr(n->u.let_.init, out, cnt);
        return;
    case ND_ASSIGN:
        if (n->u.assign.lhs)
            switch (n->u.assign.lhs->kind) {
            case ND_INDEX:
                scan_expr(n->u.assign.lhs->u.index.recv, out, cnt);
                scan_expr(n->u.assign.lhs->u.index.idx, out, cnt);
                break;
            case ND_FIELD:
                scan_expr(n->u.assign.lhs->u.field.recv, out, cnt);
                break;
            default:
                break;
            }
        scan_expr(n->u.assign.rhs, out, cnt);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
        scan_expr(n->u.expr1, out, cnt);
        return;
    case ND_IF:
        scan_expr(n->u.if_.cond, out, cnt);
        scan_closures(n->u.if_.then_blk, out, cnt);
        scan_closures(n->u.if_.else_blk, out, cnt);
        return;
    case ND_WHILE:
    case ND_LOOP:
        scan_expr(n->u.loop_.cond, out, cnt);
        scan_closures(n->u.loop_.body, out, cnt);
        return;
    case ND_MATCH:
        scan_expr(n->u.match_.scrutinee, out, cnt);
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            scan_expr(n->u.match_.arms[i]->u.arm.guard, out, cnt);
            scan_closures(n->u.match_.arms[i]->u.arm.body, out, cnt);
        }
        return;
    case ND_BREAK:
    case ND_CONTINUE:
        return;
    default:
        scan_expr(n, out, cnt);
        return;
    }
}

// scan one function's body into em->closures
void emit_closure_scan_into(Em *em, Node *fn) {
    usize cnt = em->nclosures;
    scan_closures(fn->u.fn.body, em->closures, &cnt);
    em->nclosures = cnt;
}

// assign walker ids and table slots over the scanned list; the
// caller keeps em->closures for emission in the same order
void emit_closure_prescan(Em *em) {
    usize nstruct = ALEN(em->walkers);
    u32 next_walker = (u32)nstruct;
    // the []string rest-buffer walker (variadics): one shared fn
    em->slicebuf_walker = ++next_walker;
    em->need_slicebuf_walker = true;
    // the managed-element slice walker family (B7.5): one walker per
    // recorded element kind, first-use order
    em->slice_walker_ids = map_new();
    em->nslice_walkers = 0;
    if (g_ck && g_ck->slice_elem_list)
        for (usize i = 0; i < ALEN(g_ck->slice_elem_list); i++) {
            Ty *el = g_ck->slice_elem_list[i];
            next_walker++;
            em->nslice_walkers++;
            map_put(em->slice_walker_ids, ty_fmt(el),
                    (void *)(uintptr_t)next_walker);
        }
    for (usize i = 0; i < em->nclosures; i++) {
        CapLayout cl;
        cap_layout(em, em->closures[i], &cl);
        if (cl.managed) {
            next_walker++;
            map_put(em->closure_walker, ptr_key(em->closures[i]),
                    (void *)(uintptr_t)next_walker);
        }
    }
    // table slots follow the walker region (slot 0 is the dummy)
    u32 base = next_walker + 1;
    for (usize i = 0; i < em->nclosures; i++)
        map_put(em->closure_idx, ptr_key(em->closures[i]),
                (void *)(uintptr_t)(base + i));
    em->nclosure_walkers = next_walker - (u32)nstruct;
}

// emit every closure body and walker in pre-scan order; the element
// segments list walkers then closure slots (emit.c appends them)
void emit_all_closures(Em *em) {
    for (usize i = 0; i < em->nclosures; i++)
        emit_closure_fn(em, em->closures[i]);
}
