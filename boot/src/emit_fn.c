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
        // a captured Shared cell rides the atomic keep (§27-1)
        e(em, OP_CALL, k_keep_of(ct));
    } else if (ty_is_managed_enum(em, ct)) {
        // the S1.3 conversion: the captured enum row reads out of
        // the box WITH its payload +1s — the row parks in temps,
        // pushes, and the walk retains over the parked copy
        u32 b = new_slots_for(em, ct);
        u32 bo = 0;
        for (u32 k = 0; k < ln; k++) {
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off + bo);
            e(em, OP_I32_ADD, 0);
            if (ls[k] == VT_I64) e(em, OP_I64_LOAD, 0);
            else if (ls[k] == VT_F64) e(em, OP_F64_LOAD, 0);
            else if (ls[k] == VT_F32) e(em, OP_F32_LOAD, 0);
            else e(em, OP_I32_LOAD, 0);
            e(em, OP_LOCAL_SET, b + k);
            bo += (u32)emit_lane_bytes(ls[k]);
        }
        for (u32 k = 0; k < ln; k++) e(em, OP_LOCAL_GET, b + k);
        emit_enum_ref_walk(em, ct, b, true);
    } else if (ty_agg_managed(em, ct)) {
        // the inline-aggregate conversion: the captured tuple/array
        // row reads out of the box WITH its managed +1s (the enum
        // arm's own shape — the walk over the parked copy)
        u32 b2 = new_slots_for(em, ct);
        u32 bo2 = 0;
        for (u32 k = 0; k < ln; k++) {
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off + bo2);
            e(em, OP_I32_ADD, 0);
            if (ls[k] == VT_I64) e(em, OP_I64_LOAD, 0);
            else if (ls[k] == VT_F64) e(em, OP_F64_LOAD, 0);
            else if (ls[k] == VT_F32) e(em, OP_F32_LOAD, 0);
            else e(em, OP_I32_LOAD, 0);
            e(em, OP_LOCAL_SET, b2 + k);
            bo2 += (u32)emit_lane_bytes(ls[k]);
        }
        for (u32 k = 0; k < ln; k++) e(em, OP_LOCAL_GET, b2 + k);
        emit_agg_ref_walk(em, ct, b2, true);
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
u32 sig_type_idx(Em *em, ValType *ps, usize np, ValType *rs,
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
        // the S1.3 conversion: a captured managed-payload enum
        // owns its payload +1s (the copy-in retains, the closure's
        // walker releases)
        if (ty_is_rc(em, ct) || ty_is_buf(ct) || ct->kind == TY_FN
            || ty_is_managed_enum(em, ct))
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
    // THE NESTED-MINT LAW (the for_over_container validate find,
    // session 154): a closure fn mints MID-EMISSION — at its
    // literal site inside the enclosing fn — and the em is that
    // fn's LIVE CURSOR. Every field this mint resets is saved and
    // restored around the body: without the restore, the mint's
    // em->locals = NULL dropped the enclosing fn's list mid-fn,
    // the fn's later slots pushed onto the CLOSURE's short list,
    // and its finalize shipped a locals list shorter than the
    // indices its own code had already handed out — an invalid
    // module the lenient interpreter ran green (the HashSet
    // [string] witness: Map.put's closure mint, local 64 of 64)
    WInstr *save_code = em->code;
    ValType *save_locals = em->locals;
    u32 save_nlocals = em->nlocals_alloc;
    u32 save_nframes = em->nframes;
    usize save_nscopes = em->nscopes;
    usize save_nfs = em->nfs;
    Map *save_slots = em->slots;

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
    em->nfs = 0;   // W.R3: the frame-slot table is per-fn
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

    // the enclosing fn's cursor resumes exactly where it stood
    em->code = save_code;
    em->locals = save_locals;
    em->nlocals_alloc = save_nlocals;
    em->nframes = save_nframes;
    em->nscopes = save_nscopes;
    em->nfs = save_nfs;
    em->slots = save_slots;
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
            // a captured Shared cell rides the atomic drop (§27-1)
            e(em, OP_CALL, k_drop_of(ct));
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
        } else if (ty_is_managed_enum(em, ct)) {
            // the S1.3 conversion: the captured enum row's payload
            // +1s die through the tag-dispatched walk (the row in
            // the box, the walker-family join)
            e(em, OP_LOCAL_GET, 0);
            e(em, OP_I32_CONST, K_HDR_BYTES + cl.offs[i]);
            e(em, OP_I32_ADD, 0);
            emit_enum_ref_walk_mem(em, ct, false);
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
        e(em, OP_I32_CONST, K_VT_BASE + K_VT_REC * walker);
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
        u32 off = K_HDR_BYTES + cl.offs[i];
        u32 coff = 0, cidx = 0;
        if (emit_capture_info(em, loc, &coff, &cidx)) {
            // the relay: the binding is itself a capture of the
            // closure being emitted (a nested literal) — read it
            // from THIS box (the read's +1 is the inner box's own)
            // and store the lanes back-to-front as popped
            emit_capture_read(em, loc, coff);
            u32 ln;
            ValType *ls = lanes_of_ty(em, ct, &ln);
            u32 bo = 0;
            for (u32 k = 0; k < ln; k++)
                bo += (u32)emit_lane_bytes(ls[k]);
            for (usize k = ln; k-- > 0;) {
                bo -= (u32)emit_lane_bytes(ls[k]);
                if (ls[k] == VT_I64 || ls[k] == VT_F64) {
                    u32 wide = new_slot(em, ty_new(ls[k] == VT_I64
                                                   ? TY_I64 : TY_F64));
                    e(em, OP_LOCAL_SET, wide);
                    e(em, OP_LOCAL_GET, box);
                    e(em, OP_I32_CONST, off + bo);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, wide);
                    e(em, ls[k] == VT_I64 ? OP_I64_STORE : OP_F64_STORE, 0);
                } else {
                    u32 t = new_slot(em, ty_new(ls[k] == VT_F32
                                                ? TY_F32 : TY_I32));
                    e(em, OP_LOCAL_SET, t);
                    e(em, OP_LOCAL_GET, box);
                    e(em, OP_I32_CONST, off + bo);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, t);
                    e(em, ls[k] == VT_F32 ? OP_F32_STORE : OP_I32_STORE, 0);
                }
            }
            continue;
        }
        u32 src = slot_of(em, loc);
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
            // a captured Shared cell rides the atomic keep (§27-1)
            e(em, OP_CALL, k_keep_of(ct));
            e(em, OP_LOCAL_SET, t1);
            e(em, OP_LOCAL_GET, box);
            e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0);
            e(em, OP_LOCAL_GET, t1);
            e(em, OP_I32_STORE, 0);
        } else if (ty_is_managed_enum(em, ct)) {
            // the S1.3 conversion: the captured row copies into the
            // box WITH its payload +1s (the walk over the source
            // slots), the closure's walker releases them at death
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
                    u32 t = new_slot(em, ty_new(ls[k] == VT_F32
                                                ? TY_F32 : TY_I32));
                    e(em, OP_LOCAL_SET, t);
                    e(em, OP_LOCAL_GET, box);
                    e(em, OP_I32_CONST, off + bo);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, t);
                    e(em, ls[k] == VT_F32 ? OP_F32_STORE : OP_I32_STORE, 0);
                    bo += 4;
                }
            }
            emit_enum_ref_walk(em, ct, src, true);
        } else if (ty_agg_managed(em, ct)) {
            // the inline-aggregate conversion: the captured tuple/
            // array row copies into the box WITH its managed +1s
            // (the enum arm's own law — a bare alias would dangle
            // the moment an escaping closure outlives the bind),
            // the closure's walker releasing them at death
            u32 ln2;
            ValType *ls2 = lanes_of_ty(em, ct, &ln2);
            u32 bo2 = 0;
            for (u32 k = 0; k < ln2; k++) {
                e(em, OP_LOCAL_GET, src + k);
                if (ls2[k] == VT_I64 || ls2[k] == VT_F64) {
                    u32 wide2 = new_slot(em, ty_new(ls2[k] == VT_I64
                                                    ? TY_I64 : TY_F64));
                    e(em, OP_LOCAL_SET, wide2);
                    e(em, OP_LOCAL_GET, box);
                    e(em, OP_I32_CONST, off + bo2);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, wide2);
                    e(em, ls2[k] == VT_I64 ? OP_I64_STORE : OP_F64_STORE, 0);
                    bo2 += 8;
                } else {
                    u32 t3 = new_slot(em, ty_new(ls2[k] == VT_F32
                                                 ? TY_F32 : TY_I32));
                    e(em, OP_LOCAL_SET, t3);
                    e(em, OP_LOCAL_GET, box);
                    e(em, OP_I32_CONST, off + bo2);
                    e(em, OP_I32_ADD, 0);
                    e(em, OP_LOCAL_GET, t3);
                    e(em, ls2[k] == VT_F32 ? OP_F32_STORE : OP_I32_STORE, 0);
                    bo2 += 4;
                }
            }
            emit_agg_ref_walk(em, ct, src, true);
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

// the []string buffer walker: n = len@base+16 is the block's BYTE
// length; cells = len >> 3 (each [ptr, len] pair is 8 bytes) — the
// loop bounds itself by the cell count, never the raw byte length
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
    em->nlocals_alloc = 1;   // param 0: the block base
    APUSH(em->m->funcs, wf);
    u32 i = new_slot(em, ty_new(TY_I32));
    u32 n = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, 16);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_I32_CONST, 3);
    e(em, OP_I32_SHR_U, 0);
    e(em, OP_LOCAL_SET, n);
    // loop: while i < n: srelease(mem[base + 24 + i*8])
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_LOCAL_GET, n);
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

// W.0.2.3h h4 (§27-1): the Shared[T] cell's drop walker — ONE fn
// for every Shared[T] (the shape is T-independent): the payload at
// +16 is the wrapped struct reference; its release is PLAIN (the
// wrapped object is ordinary — spec §1.4's amendment touches only
// the cell's own count lane)
void emit_shared_walker(Em *em) {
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
    wf.name = "k.walk.shared";
    wf.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 1;   // param 0: the cell
    APUSH(em->m->funcs, wf);
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, K_HDR_BYTES);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_CALL, k_ids.release);
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
}


// the SHARED dyn-pair walker (D1 §32.1): the body is (trait,
// target)-free — field 0 (the VT block) and field 1 (the concrete
// object) release plainly, the obj's own header self-dispatching
// its struct walker
void emit_dyn_pair_walker(Em *em) {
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
    wf.name = "k.walk.dynpair";
    wf.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 1;
    APUSH(em->m->funcs, wf);
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, K_HDR_BYTES);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_CALL, k_ids.release);
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, K_HDR_BYTES + 4);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_CALL, k_ids.release);
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
}

// THE MATERIALIZE (D1 §32.1): `val` is the CONCRETE value node —
// the let's init at the binding seat, the argument node at the
// call seat (the container cut's push lane)
void emit_dyn_pair_materialize(Em *em, Node *n, Node *val,
                               Node *trait, Ty *target) {
    Node **mems = NULL;
    for (usize i = 0; i < ALEN(trait->u.trait_.members); i++)
        if (trait->u.trait_.members[i]->kind == ND_FN)
            APUSH(mems, trait->u.trait_.members[i]);
    usize nm = ALEN(mems);
    u32 *fnidxs = NULL;
    for (usize k = 0; k < nm; k++) {
        const char *mk = arena_sprintf(g_ar, "%p@%s@%s",
                                       (void *)trait, ty_fmt(target),
                                       sym_str(mems[k]->u.fn.name));
        void *idx = map_get(em->dyn_pair_fn_slots, mk);
        if (!idx) {
            diag_err(n->span,
                     "emit: the dyn pair needs the impl's '%s' "
                     "(type-system §32.1)",
                     sym_str(mems[k]->u.fn.name));
            em->bad = true;
            return;
        }
        u32 one = (u32)(uintptr_t)idx;
        APUSH(fnidxs, one);
    }
    e(em, OP_I32_CONST, (u64)(K_HDR_BYTES + 8 * (u32)nm));
    e(em, OP_CALL, k_ids.alloc);
    u32 vt = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, vt);
    for (usize k = 0; k < nm; k++) {
        e(em, OP_LOCAL_GET, vt);
        e(em, OP_I32_CONST, K_HDR_BYTES + 8 * (u32)k);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, fnidxs[k]);
        e(em, OP_I32_STORE, 0);
        e(em, OP_LOCAL_GET, vt);
        e(em, OP_I32_CONST, K_HDR_BYTES + 8 * (u32)k + 4);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_CONST, 0);
        e(em, OP_I32_STORE, 0);
    }
    // the SHARED pair walker (the body is (trait, target)-free —
    // the obj field's own header self-dispatches its struct walk)
    u32 walker = em->dyn_pair_walker;
    e(em, OP_I32_CONST, K_HDR_BYTES + 8);
    e(em, OP_CALL, k_ids.alloc);
    u32 pr = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, pr);
    e(em, OP_LOCAL_GET, pr);
    e(em, OP_I32_CONST, 8);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_CONST, K_VT_BASE + K_VT_REC * walker);
    e(em, OP_I32_STORE, 0);
    e(em, OP_LOCAL_GET, pr);
    e(em, OP_I32_CONST, K_HDR_BYTES + 4);
    e(em, OP_I32_ADD, 0);
    emit_expr(em, val);
    e(em, OP_I32_STORE, 0);
    // the VT's +1 rides k.retain (an ordinary block — sretain is
    // the STRING pool's guard, a no-op off the pool: the second
    // flight's root)
    e(em, OP_LOCAL_GET, pr);
    e(em, OP_I32_CONST, K_HDR_BYTES);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_GET, vt);
    e(em, OP_CALL, k_ids.retain);
    e(em, OP_I32_STORE, 0);
    // the pair expression yields +1 (the literal's own law): the
    // binding's release dispatches the header's vt record (§1.6),
    // and the pair walker releases both fields — alloc's zero-
    // fresh rc needed this retain or the first release wrapped
    // the count negative and the block never died
    e(em, OP_LOCAL_GET, pr);
    e(em, OP_CALL, k_ids.retain);
}

void emit_dyn_dispatch(Em *em, Node *n, Ty *dt) {
    TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod,
                                      dt->u.dyn_.trait_);
    Node *tr = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
    if (!tr) {
        diag_err(n->span, "emit: the dyn names a visible trait");
        em->bad = true;
        return;
    }
    Node *mem = NULL;
    u32 slotk = 0;
    for (usize i = 0; i < ALEN(tr->u.trait_.members); i++) {
        Node *m = tr->u.trait_.members[i];
        if (m->kind != ND_FN) continue;
        if (sym_eq(m->u.fn.name, n->u.method.name)) { mem = m; break; }
        slotk++;
    }
    if (!mem) {
        diag_err(n->span, "'%s' has no method '%s' (type-system "
                 "§32.1)", ty_fmt(dt), sym_str(n->u.method.name));
        em->bad = true;
        return;
    }
    emit_expr(em, n->u.method.recv);
    u32 pr = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, pr);
    e(em, OP_LOCAL_GET, pr);
    e(em, OP_I32_CONST, K_HDR_BYTES);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    u32 vt = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_SET, vt);
    u32 fidx = new_slot(em, ty_new(TY_I32));
    e(em, OP_LOCAL_GET, vt);
    e(em, OP_I32_CONST, K_HDR_BYTES + 8 * slotk);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_LOCAL_SET, fidx);
    ValType *ps = NULL, *rs = NULL;
    ValType i3 = VT_I32;
    APUSH(ps, i3);
    for (usize i = 1; i < ALEN(mem->u.fn.params); i++) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, mem->u.fn.params[i].ty, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(ps, ls[k]);
    }
    if (mem->u.fn.ret && mem->u.fn.ret->kind != TY_UNIT) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, mem->u.fn.ret, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(rs, ls[k]);
    }
    u32 tidx = sig_type_idx(em, ps, ALEN(ps), rs, ALEN(rs));
    // the obj's +1 rides k.retain (the object's own rc — the
    // callee consumes it; sretain was the second flight's no-op
    // root)
    e(em, OP_LOCAL_GET, pr);
    e(em, OP_I32_CONST, K_HDR_BYTES + 4);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_CALL, k_ids.retain);
    for (usize i = 0; i < ALEN(n->u.method.args); i++)
        emit_expr(em, n->u.method.args[i]);
    e(em, OP_LOCAL_GET, fidx);
    e(em, OP_CALL_INDIRECT, tidx);
    // the container cut's receiver law: the dyn binding read above
    // owns the pair +1 (ty_is_rc counts the kind), and the dispatch
    // borrows it only — pr's +1 dies here, after the call
    e(em, OP_LOCAL_GET, pr);
    e(em, OP_CALL, k_ids.release);
}

// A managed-element slice walker: the block's data (param 0) with
// len@+16, elements from +24 — rc refs release per element (stride
// 4). The S1.3 conversion: a managed-payload enum element's rows
// walk tag-dispatched at the row stride (the tag loads per
// element; the live variant's payload lanes release).
void emit_slice_elem_walker(Em *em, Ty *el) {
    bool enum_el = el->kind == TY_APP && enum_decl_of(em, el) != NULL;
    // the inline-aggregate conversion: a managed tuple/array cell
    // walks the aggregate at the row stride (the enum arm's own
    // loop shape; the walk emits from the cell address on the
    // stack)
    bool agg_el = (el->kind == TY_TUPLE || el->kind == TY_ARRAY)
                  && ty_agg_managed(em, el);
    if (agg_el) {
        u32 stride = elem_width(em, el);
        WType wt2;
        memset(&wt2, 0, sizeof wt2);
        ValType *wp2 = NULL;
        ValType w02 = VT_I32;
        APUSH(wp2, w02);
        wt2.params = wp2;
        APUSH(em->m->types, wt2);
        WFunc wf2;
        memset(&wf2, 0, sizeof wf2);
        wf2.typeidx = ALEN(em->m->types) - 1;
        wf2.name = arena_sprintf(g_ar, "k.walk.slice.%s", ty_fmt(el));
        wf2.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
        em->code = NULL;
        em->locals = NULL;
        em->nlocals_alloc = 1;   // param 0: the block data ptr (i + n allocate after)
        em->nframes = 0;
        APUSH(em->m->funcs, wf2);
        u32 i2 = new_slot(em, ty_new(TY_I32));
        u32 n2 = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_GET, 0);
        e(em, OP_I32_CONST, 16);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_I32_CONST, stride);
        e(em, OP_I32_DIV_U, 0);
        e(em, OP_LOCAL_SET, n2);
        ebtv(em, OP_BLOCK);
        frame_open(em, 0, SYM_NONE);
        ebtv(em, OP_LOOP);
        frame_open(em, 1, SYM_NONE);
        e(em, OP_LOCAL_GET, i2);
        e(em, OP_LOCAL_GET, n2);
        e(em, OP_I32_GE_U, 0);
        e(em, OP_BR_IF, 1);
        e(em, OP_LOCAL_GET, 0);
        e(em, OP_I32_CONST, 24);
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_GET, i2);
        e(em, OP_I32_CONST, stride);
        e(em, OP_I32_MUL, 0);
        e(em, OP_I32_ADD, 0);
        emit_agg_ref_walk_mem(em, el, 0, false);
        e(em, OP_LOCAL_GET, i2);
        e(em, OP_I32_CONST, 1);
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_SET, i2);
        e(em, OP_BR, 0);
        e(em, OP_END, 0);
        frame_close(em);
        e(em, OP_END, 0);
        frame_close(em);
        e(em, OP_END, 0);
        em->m->funcs[wf2.idx - ALEN(em->m->imports)].code = em->code;
        em->m->funcs[wf2.idx - ALEN(em->m->imports)].locals = em->locals;
        return;
    }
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
    u32 i = new_slot(em, ty_new(TY_I32));
    u32 n = new_slot(em, ty_new(TY_I32));
    if (enum_el) {
        // cells = len@+16 / row_stride (the uniform row's byte
        // width — the elem_width law every element store rides)
        u32 stride = elem_width(em, el);
        e(em, OP_LOCAL_GET, 0);
        e(em, OP_I32_CONST, 16);
        e(em, OP_I32_ADD, 0);
        e(em, OP_I32_LOAD, 0);
        e(em, OP_I32_CONST, stride);
        e(em, OP_I32_DIV_U, 0);
        e(em, OP_LOCAL_SET, n);
        ebtv(em, OP_BLOCK);
        frame_open(em, 0, SYM_NONE);
        ebtv(em, OP_LOOP);
        frame_open(em, 1, SYM_NONE);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_LOCAL_GET, n);
        e(em, OP_I32_GE_U, 0);
        e(em, OP_BR_IF, 1);
        e(em, OP_LOCAL_GET, 0);
        e(em, OP_I32_CONST, 24);
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_GET, i);
        e(em, OP_I32_CONST, stride);
        e(em, OP_I32_MUL, 0);
        e(em, OP_I32_ADD, 0);
        emit_enum_ref_walk_mem(em, el, false);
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
        return;
    }
    // len@+16 is the block's BYTE length; cells = len >> 2 (rc
    // refs are one i32 lane each) — bounding the walk by the raw
    // byte length releases 4x the cells the buffer owns (defect 23)
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, 16);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_I32_CONST, 2);
    e(em, OP_I32_SHR_U, 0);
    e(em, OP_LOCAL_SET, n);
    ebtv(em, OP_BLOCK);
    frame_open(em, 0, SYM_NONE);
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_LOCAL_GET, n);
    e(em, OP_I32_GE_U, 0);
    e(em, OP_BR_IF, 1);
    e(em, OP_LOCAL_GET, 0);
    e(em, OP_I32_CONST, 24);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_GET, i);
    e(em, OP_I32_CONST, 2);
    e(em, OP_I32_SHL, 0);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I32_LOAD, 0);
    // a []Shared cell's element rides the atomic drop (§27-1)
    e(em, OP_CALL, k_drop_of(el));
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

static void scan_closures(Em *em, Node *n);

// may this fn ride as a VALUE (defect 18)? Plain fns only: anchors
// desugar at call sites, generics clone per instantiation, and a
// variadic's value type has no single trampoline signature.
bool emit_fn_is_valueable(Em *em, Node *fn) {
    if (map_get(em->anchors, ptr_key(fn))) return false;
    if (ALEN(fn->u.fn.gparams)) return false;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++)
        if (fn->u.fn.params[i].variadic) return false;
    return true;
}

// a name in VALUE position resolving to a fn (not a call callee)
static void scan_fnref(Em *em, Node *n) {
    Sem *s = sem_of(n);
    if (!s || !s->fn || s->local || s->variant || s->konst) return;
    if (!s->ty || s->ty->kind != TY_FN) return;
    if (!emit_fn_is_valueable(em, s->fn)) return;
    if (map_get(em->fnref_slot, ptr_key(s->fn))) return;   // dedup
    if (em->nfnrefs >= 512) return;
    map_put(em->fnref_slot, ptr_key(s->fn), (void *)(uintptr_t)-1);
    em->fnrefs[em->nfnrefs++] = s->fn;
}

// W.0.2.3h h4 (the comptime-dead closure find): the pre-scans
// must walk only the LIVE branch of a comptime-pruned if — a
// closure inside a dead branch was collected and emitted while
// its body never checked (the callee sems empty: "call without
// resolution" on the FIRST call inside it). Latent since B5.1's
// pruning; found by the spawn anchor's have_threads gate row
static bool comptime_then_only(Node *n) {
    Sem *s = sem_of(n);
    return s && s->comptime_live == 1;
}
static bool comptime_else_only(Node *n) {
    Sem *s = sem_of(n);
    return s && s->comptime_live == -1;
}

static void scan_expr(Em *em, Node *n) {
    if (!n) return;
    switch (n->kind) {
    case ND_CLOSURE:
        if (em->nclosures < 512) em->closures[em->nclosures++] = n;
        scan_closures(em, n->u.fn.body);
        return;
    case ND_PATH:
        scan_fnref(em, n);
        return;
    case ND_BINARY:
        scan_expr(em, n->u.binary.l);
        scan_expr(em, n->u.binary.r);
        return;
    case ND_UNARY:
        scan_expr(em, n->u.unary.opnd);
        return;
    case ND_CALL: {
        // a bare name callee is the DIRECT call form — not a value
        Node *callee = n->u.call.callee;
        bool direct = callee && callee->kind == ND_PATH;
        if (direct) {
            Sem *cs = sem_of(callee);
            direct = cs && cs->fn && !cs->local && !cs->variant
                     && !cs->konst;
        }
        if (!direct) scan_expr(em, callee);
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            scan_expr(em, n->u.call.args[i]);
        return;
    }
    case ND_METHOD:
        scan_expr(em, n->u.method.recv);
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            scan_expr(em, n->u.method.args[i]);
        return;
    case ND_FIELD:
        scan_expr(em, n->u.field.recv);
        return;
    case ND_INDEX:
        scan_expr(em, n->u.index.recv);
        scan_expr(em, n->u.index.idx);
        return;
    case ND_SLICE:
        scan_expr(em, n->u.range.recv);
        scan_expr(em, n->u.range.lo);
        scan_expr(em, n->u.range.hi);
        return;
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            scan_expr(em, n->u.elems[i]);
        return;
    case ND_MAKE:
        scan_expr(em, n->u.make.count);
        if (n->u.make.fill) scan_expr(em, n->u.make.fill);
        return;
    case ND_STRUCT_LIT:
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++)
            scan_expr(em, n->u.agg.fvals[i]);
        return;
    case ND_IF:
        scan_expr(em, n->u.if_.cond);
        if (comptime_then_only(n)) {
            scan_closures(em, n->u.if_.then_blk);
            return;
        }
        if (comptime_else_only(n)) {
            scan_closures(em, n->u.if_.else_blk);
            return;
        }
        scan_closures(em, n->u.if_.then_blk);
        scan_closures(em, n->u.if_.else_blk);
        return;
    case ND_MATCH:
        scan_expr(em, n->u.match_.scrutinee);
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            scan_expr(em, n->u.match_.arms[i]->u.arm.guard);
            scan_closures(em, n->u.match_.arms[i]->u.arm.body);
        }
        return;
    case ND_Q:
    case ND_AS:
    case ND_PANIC:
        scan_expr(em, n->u.expr1);
        if (n->kind == ND_AS) scan_expr(em, n->u.as_.expr);
        return;
    default:
        // A statement-shaped node riding an EXPRESSION seat (the
        // block TAIL of a no-return fn body: a while/if/match as
        // the tail) must not fall silent — its fn refs and
        // closures were missed here ("fn value without a slot"
        // at emit; the E2 contention fixture's find). Route it
        // through the statement walker — ONLY the statement
        // kinds (scan_closures's own default routes back here;
        // an unknown EXPRESSION kind stays a silent no-op as
        // before, never a loop).
        switch (n->kind) {
        case ND_BLOCK: case ND_IF: case ND_WHILE: case ND_LOOP:
        case ND_MATCH: case ND_LET: case ND_ASSIGN:
        case ND_EXPR_STMT: case ND_RETURN: case ND_DEFER:
        case ND_FOR: case ND_BREAK: case ND_CONTINUE:
            scan_closures(em, n);
            break;
        default:
            break;
        }
        return;
    }
}

static void scan_closures(Em *em, Node *n) {
    if (!n) return;
    switch (n->kind) {
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            scan_closures(em, n->u.block.stmts[i]);
        scan_expr(em, n->u.block.tail);
        return;
    case ND_LET:
        scan_expr(em, n->u.let_.init);
        return;
    case ND_ASSIGN:
        if (n->u.assign.lhs)
            switch (n->u.assign.lhs->kind) {
            case ND_INDEX:
                scan_expr(em, n->u.assign.lhs->u.index.recv);
                scan_expr(em, n->u.assign.lhs->u.index.idx);
                break;
            case ND_FIELD:
                scan_expr(em, n->u.assign.lhs->u.field.recv);
                break;
            default:
                break;
            }
        scan_expr(em, n->u.assign.rhs);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
        scan_expr(em, n->u.expr1);
        return;
    case ND_IF:
        scan_expr(em, n->u.if_.cond);
        if (comptime_then_only(n)) {
            scan_closures(em, n->u.if_.then_blk);
            return;
        }
        if (comptime_else_only(n)) {
            scan_closures(em, n->u.if_.else_blk);
            return;
        }
        scan_closures(em, n->u.if_.then_blk);
        scan_closures(em, n->u.if_.else_blk);
        return;
    case ND_WHILE:
    case ND_LOOP:
        scan_expr(em, n->u.loop_.cond);
        scan_closures(em, n->u.loop_.body);
        return;
    case ND_MATCH:
        scan_expr(em, n->u.match_.scrutinee);
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            scan_expr(em, n->u.match_.arms[i]->u.arm.guard);
            scan_closures(em, n->u.match_.arms[i]->u.arm.body);
        }
        return;
    case ND_BREAK:
    case ND_CONTINUE:
        return;
    default:
        scan_expr(em, n);
        return;
    }
}

// scan one function's body into em->closures / em->fnrefs
void emit_closure_scan_into(Em *em, Node *fn) {
    scan_closures(em, fn->u.fn.body);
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
    // recorded element kind, first-use order (the checker records
    // no enum kinds — the S1.3 CUT-3 deferral; when they join, the
    // enum_has_managed predicate here and at the emission-side walk
    // must stay ONE filter so the family the table counts is
    // exactly the family the segments emit)
    em->slice_walker_ids = map_new();
    em->nslice_walkers = 0;
    if (g_ck && g_ck->slice_elem_list)
        for (usize i = 0; i < ALEN(g_ck->slice_elem_list); i++) {
            Ty *el = g_ck->slice_elem_list[i];
            // the ONE-FILTER law: a registered but NON-managed
            // aggregate kind (the checker's probe over-registers)
            // takes no id and no fn — this walk and the emission
            // loop below skip the same kinds, so the ids the map
            // assigns are exactly the walkers the table emits. The
            // S1.3 enum join: a non-managed enum kind (all-scalar
            // payloads) skips the same way — its walk would emit
            // nothing but the fn would shift every later id
            if ((el->kind == TY_TUPLE || el->kind == TY_ARRAY)
                && !ty_agg_managed(em, el)) continue;
            if (el->kind == TY_APP && enum_decl_of(em, el)
                && !ty_is_managed_enum(em, el)) continue;
            next_walker++;
            em->nslice_walkers++;
            map_put(em->slice_walker_ids, ty_fmt(el),
                    (void *)(uintptr_t)next_walker);
        }
    // W.0.2.3h h4: the Shared[T] cell's walker — ONE fn for every
    // Shared[T] (the shape is T-independent), reserved when the
    // checker saw a Shared annotation or a Shared.from (the
    // whole-program bool; before the closure walkers so their ids
    // stay what this same walk assigned)
    if (g_ck && g_ck->saw_shared) {
        next_walker++;
        em->shared_walker = next_walker;
    }
    // D1 §32.1: the dyn pair's walker — ONE fn for every pair (the
    // body is (trait, target)-independent: the obj field's own
    // header self-dispatches its struct walker, so the pair walker
    // only releases the two plain refs), reserved when the checker
    // recorded any (trait, target) row (the Shared cell's own law)
    em->has_dyn_pair_walker = false;
    em->dyn_pair_walker = 0;
    if (g_ck && g_ck->dyn_pair_list && ALEN(g_ck->dyn_pair_list)) {
        next_walker++;
        em->has_dyn_pair_walker = true;
        em->dyn_pair_walker = next_walker;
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
    // table slots follow the walker region (slot 0 is the dummy):
    // closures first, then the named-fn-reference trampolines
    u32 base = next_walker + 1;
    for (usize i = 0; i < em->nclosures; i++)
        map_put(em->closure_idx, ptr_key(em->closures[i]),
                (void *)(uintptr_t)(base + i));
    for (usize i = 0; i < em->nfnrefs; i++)
        map_put(em->fnref_slot, ptr_key(em->fnrefs[i]),
                (void *)(uintptr_t)(base + em->nclosures + i));
    em->dyn_pair_fn_slots = map_new();
    em->ndyn_pair_fns = 0;
    if (g_ck && g_ck->dyn_pair_list)
        for (usize i = 0; i < ALEN(g_ck->dyn_pair_list); i++) {
            DynPairRec *r = g_ck->dyn_pair_list[i];
            for (usize m = 0; m < ALEN(r->trait->u.trait_.members); m++) {
                Node *mm = r->trait->u.trait_.members[m];
                if (mm->kind != ND_FN) continue;
                const char *mk = arena_sprintf(g_ar, "%p@%s@%s",
                                               (void *)r->trait,
                                               ty_fmt(r->target),
                                               sym_str(mm->u.fn.name));
                map_put(em->dyn_pair_fn_slots, mk,
                        (void *)(uintptr_t)(base + (u32)em->nclosures
                                            + (u32)em->nfnrefs
                                            + em->ndyn_pair_fns));
                em->ndyn_pair_fns++;
            }
        }
    em->nclosure_walkers = next_walker - (u32)nstruct;
}

// the table slot of a fn referenced as a value (defect 18)
u32 emit_fnref_slot(Em *em, Node *fn) {
    void *hit = map_get(em->fnref_slot, ptr_key(fn));
    if (!hit || (uintptr_t)hit == (uintptr_t)-1) return 0;
    return (u32)(uintptr_t)hit;
}

// one trampoline per referenced fn: (box, params...) -> ret that
// forwards to the fn — the fn-value call convention passes the box
// as parameter 0 (capture-free values carry 0)
static void emit_fnref_tramp(Em *em, Node *fn) {
    ValType *ps = NULL, *rs = NULL;
    ValType b = VT_I32;
    APUSH(ps, b);   // the box
    u32 pslot = 1;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, fn->u.fn.params[i].ty, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(ps, ls[k]);
        pslot += ln;
    }
    (void)pslot;
    if (fn->u.fn.ret && fn->u.fn.ret->kind != TY_UNIT) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, fn->u.fn.ret, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(rs, ls[k]);
    }
    WType wt;
    memset(&wt, 0, sizeof wt);
    wt.params = ps;
    wt.results = rs;
    APUSH(em->m->types, wt);
    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = ALEN(em->m->types) - 1;
    wf.name = "k.fnref";
    wf.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 0;
    APUSH(em->m->funcs, wf);
    // forward: params (skipping the box), call, return
    u32 slot = 1;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        u32 ln;
        (void)lanes_of_ty(em, fn->u.fn.params[i].ty, &ln);
        for (u32 k = 0; k < ln; k++) {
            e(em, OP_LOCAL_GET, slot + k);
        }
        u32 l2;
        (void)lanes_of_ty(em, fn->u.fn.params[i].ty, &l2);
        slot += l2;
    }
    void *idx = map_get(em->fn_idx, ptr_key(fn));
    if (!idx) {
        diag_err(fn->span, "emit: fn-value target '%s' was not emitted",
                 fn_display_name(fn));
        em->bad = true;
    } else {
        e(em, OP_CALL, (u64)(u32)(uintptr_t)idx);
    }
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
    map_put(em->fnref_fnidx, ptr_key(fn),
            (void *)(uintptr_t)(wf.idx + 1));
}

// emit every fnref trampoline in pre-scan order
void emit_all_fnrefs(Em *em) {
    for (usize i = 0; i < em->nfnrefs; i++)
        emit_fnref_tramp(em, em->fnrefs[i]);
}

// emit every closure body and walker in pre-scan order; the element
// segments list walkers then closure slots (emit.c appends them)
void emit_all_closures(Em *em) {
    for (usize i = 0; i < em->nclosures; i++)
        emit_closure_fn(em, em->closures[i]);
}
