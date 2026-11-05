// emit_row.c — the emitter's layout family, carved from
// emit.c (the 2,000-line law's staged repayment, session 127):
// slots_of, ty_field_align, row_store_op, and emit_row_store —
// the row/layout seats the store arms reach through emit_i.h's
// existing seam. Zero cross-edges (the family shares nothing
// with the emitter's walk but the published surface). A pure
// move: the lines verbatim.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif
#include "emit_i.h"
#include "diag.h"

static int slots_of(Ty *t) {
    return ty_is_pair(t) ? 2 : 1;
}

u32 new_slot(Em *em, Ty *t) {
    u32 base = em->nlocals_alloc;
    for (int i = 0; i < slots_of(t); i++) {
        ValType v = i == 0 ? lane_of(t) : VT_I32;
        APUSH(em->locals, v);
    }
    em->nlocals_alloc += slots_of(t);
    return base;
}

u32 slot_of(Em *em, Local *loc) {
    // values store slot+1: slot 0 must not read as absent
    void *cur = map_get(em->slots, ptr_key(loc));
    if (cur) return (u32)(uintptr_t)cur - 1;
    u32 base = new_slots_for(em, loc->ty);
    map_put(em->slots, ptr_key(loc), (void *)(uintptr_t)(base + 1));
    return base;
}

// ---- the string pool ------------------------------------------------------------------


// Key by a full-content FNV-1a hash (hex) + length: two pooled strings
// sharing a 40-byte prefix must never collide into one entry.
u32 pool_add(Em *em, const char *bytes, usize len) {
    u64 h = 1469598103934665603ULL;
    for (usize i = 0; i < len; i++) {
        h ^= (u8)bytes[i];
        h *= 1099511628211ULL;
    }
    char key[64];
    snprintf(key, sizeof key, "%016llx:%zu", (unsigned long long)h, len);
    void *hit = map_get(em->pool_by_key, key);
    if (hit) return (u32)(uintptr_t)hit;
    u32 off = (u32)em->pool_top;
    em->pool_top += len + 1;
    map_put(em->pool_by_key, key, (void *)(uintptr_t)off);
    WData d;
    memset(&d, 0, sizeof d);
    d.bytes = (u8 *)bytes;
    d.len = len;
    d.offset = POOL_BASE + off;
    APUSH(em->pool_segs, d);
    return off;
}

// One fd_write of a (ptr, len) piece — the pair is on the value
// stack. iov/nwr are scratch addresses; fd is 1 or 2.
static u32 ty_field_align(Ty *t) {
    switch (t->kind) {
    case TY_I64: case TY_U64: case TY_F64: case TY_STRING: case TY_SLICE:
        return 8;
    default:
        return 4;
    }
}

// ---- multi-slot rows: a pair or an enum value in memory/locals -----------------------

// byte offset of slot k within a row laid out in lane order
u32 row_byte_offset(ValType *lanes, u32 n, u32 k) {
    u32 bo = 0;
    for (u32 i = 0; i < k && i < n; i++)
        bo += (u32)emit_lane_bytes(lanes[i]);
    return bo;
}

WOp row_load_op(ValType lane) {
    switch (lane) {
    case VT_I64: return OP_I64_LOAD;
    case VT_F64: return OP_F64_LOAD;
    case VT_F32: return OP_F32_LOAD;
    default: return OP_I32_LOAD;
    }
}

static WOp row_store_op(ValType lane) {
    switch (lane) {
    case VT_I64: return OP_I64_STORE;
    case VT_F64: return OP_F64_STORE;
    case VT_F32: return OP_F32_STORE;
    default: return OP_I32_STORE;
    }
}

// store the row parked in locals v..v+n-1 into obj ptr p at byte off
void emit_row_store(Em *em, u32 p, u32 off, u32 v, Ty *ft) {
    u32 ln;
    ValType *fl = lanes_of_ty(em, ft, &ln);
    for (u32 k = 0; k < ln; k++) {
        e(em, OP_LOCAL_GET, p);
        e(em, OP_I32_CONST, off + row_byte_offset(fl, ln, k));
        e(em, OP_I32_ADD, 0);
        e(em, OP_LOCAL_GET, v + k);
        e(em, row_store_op(fl[k]), 0);
    }
}

Layout *layout_of(Em *em, Node *decl, Module *home, Ty *inst) {
    // a NULL decl here is an unresolved type reaching emit (a
    // checker gap — e.g. a fn-typed struct field whose signature
    // carries generic payloads): refuse loudly, never deref
    if (!decl) {
        diag_err(SPAN_NONE, "emit: layout of an unresolved type");
        em->bad = true;
        return NULL;
    }
    // generic instances key by instance + decl: same-named instances
    // with different args size and walk differently
    const char *lkey;
    if (inst && decl->u.struct_.gparams
               && ALEN(inst->u.app.args) == ALEN(decl->u.struct_.gparams))
        lkey = arena_sprintf(g_ar, "%s@%p", ty_fmt(inst), (void *)decl);
    else
        lkey = ptr_key(decl);
    void *hit = map_get(em->layouts, lkey);
    if (hit) return hit;
    Layout *L = arena_alloc(g_ar, sizeof *L, 8);
    memset(L, 0, sizeof *L);
    L->decl = decl;
    L->inst = inst;
    Module *saved = em->cur_mod;
    em->cur_mod = home;   // field types resolve in the struct's home
    // the instance's substitution over the declaration's variables
    Subst *fsubs = NULL;
    if (inst && decl->u.struct_.gparams
               && ALEN(inst->u.app.args) == ALEN(decl->u.struct_.gparams)) {
        for (usize g = 0; g < ALEN(decl->u.struct_.gparams); g++) {
            Subst sb = { decl->u.struct_.gparams[g].name,
                         inst->u.app.args[g] };
            APUSH(fsubs, sb);
        }
    }
    u32 off = K_HDR_BYTES;
    usize nf = ALEN(decl->u.struct_.fields);
    for (usize i = 0; i < nf; i++) {
        Ty *ft = decl->u.struct_.fields[i].ty;
        if (ft && fsubs) ft = ck_subst_ty(g_ck, ft, fsubs);
        {
            Ty *t = ft;
            APUSH(L->ftys, t);
        }
        // enum-typed fields size by their uniform slot row (an 8-byte
        // slot widens both the field's size and its alignment); a
        // tuple field is the same row without the tag (W.0.2.3b)
        u32 ln = 0;
        ValType *fl = NULL;
        if (ft && ((ft->kind == TY_APP && ft->u.app.name.id
                    && enum_decl_of(em, ft))
                   || ft->kind == TY_TUPLE
                   || ft->kind == TY_ARRAY)) {
            fl = lanes_of_ty(em, ft, &ln);
        }
        u32 a = ty_field_align(ft), sz = a;
        if (fl) {
            a = 4;
            sz = 0;
            for (u32 k = 0; k < ln; k++) {
                u32 w = (u32)emit_lane_bytes(fl[k]);
                if (w > a) a = w;
                sz += w;
            }
        }
        off = (off + a - 1) & ~(a - 1);
        u32 o = off;
        APUSH(L->offs, o);
        off += sz;
        // a managed field needs the walker: rc refs, buffers, weak
        // views — and the S1.3 conversion's enum fields (the
        // tag-dispatched payload walk joins the death walker; a
        // no-payload enum field still borrows, emitting nothing)
        if (ty_is_rc(em, ft) || ty_is_buf(ft) || ft->kind == TY_WEAK
            || ty_is_managed_enum(em, ft) || ty_agg_managed(em, ft))
            L->walker = 1;   // needs a walker (id assigned later)
    }
    // §24: a Drop impl seats the walker even when no field needs
    // one (the hook is the only work); a generic impl rides the
    // instance (d2 — the check side pre-recorded the clone when
    // the instance was recorded; the bare template decl keeps no
    // hook of its own)
    if (g_ck && (!decl->u.struct_.gparams || inst))
        L->drop_fn = ck_drop_method_of(g_ck, decl, home, inst);
    if (L->drop_fn) L->walker = 1;
    L->size = (off + 7) & ~(u32)7;
    map_put(em->layouts, lkey, L);
    em->cur_mod = saved;
    return L;
}

u32 field_index(Node *decl, Field *f) {
    for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++)
        if (&decl->u.struct_.fields[i] == f) return (u32)i;
    return UINT32_MAX;
}

// ---- scopes -----------------------------------------------------------------------------

