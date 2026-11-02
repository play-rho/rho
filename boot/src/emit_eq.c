// emit_eq.c — the comparison layer (B7.5): per-type eq/hash STEP fns
// registered in table 0 after the closures, struct == through the
// kernel's iterative engine (scalar-only structs compare inline at
// the site), tag-dispatched enum == on the live variant's own lanes
// (a unified row would compare raw parked lanes — addresses must
// never enter ==), and the FNV byte-law folds shared by hash sites.
//
// Eq steps (a_block, b_block) compare inline slots themselves
// (failing through k.eq_fail) and push managed pairs (k.eq_push).
// Hash steps (block, phase) run ONE slot per phase call (phase 255 =
// "how many slots?", phase i = fold slot i into the top engine
// frame's FNV accumulator), so the kernel engine drives declaration
// order without consuming the call stack. Enum fields are ONE slot
// of each kind: tag first, then the live variant's payload fields,
// each compared/folded by its own type.

#include "emit_i.h"
#include "diag.h"

enum {
    CS_INT4,    // i32-lane integer
    CS_INT8,    // i64-lane integer
    CS_BOOL,    // one byte
    CS_F32,
    CS_F64,
    CS_STR,     // a (ptr, len) pair in memory
    CS_REF,     // a struct reference: engine dispatch by child step
    CS_ENUM,    // an enum field: tag + live-variant dispatch
};

typedef struct CSlot {
    u8 k;
    u32 off;    // byte offset from the struct block pointer
    Node *decl; // CS_REF: the payload struct decl
    Ty *ty;     // CS_REF/CS_ENUM: the field type (instance)
} CSlot;

// the layout of a struct DECL at an INSTANCE (inst NULL = the decl
// itself — non-generic); generic structs key by instance
static Layout *layout_for(Em *em, Node *decl, Ty *inst) {
    return layout_of(em, decl, NULL, inst);
}

extern int emit_lane_bytes(ValType v);          // emit_enum.c

static u32 lane_off(ValType *lanes, u32 j) {
    u32 bo = 0;
    for (u32 i = 0; i < j; i++)
        bo += (u32)emit_lane_bytes(lanes[i]);
    return bo;
}

static Layout *layout_pub(Em *em, Node *decl);
static CSlot *cmp_slots_of(Em *em, Node *decl, Ty *inst);

// defect 105: a type's leaf list through tuple nesting — the
// prescan's child closure walks struct refs hidden inside tuple
// fields and tuple-typed enum payloads
static void collect_leaf_tys(Ty *t, Ty ***out) {
    if (!t) return;
    if (t->kind == TY_TUPLE) {
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            collect_leaf_tys(t->u.tuple.elems[i], out);
        return;
    }
    if (t->kind == TY_ARRAY) {
        // W.0.2.3c: struct refs inside array-typed fields join too
        collect_leaf_tys(t->u.array.elem, out);
        return;
    }
    APUSH(*out, t);
}

static Node *struct_decl_of(Em *em, Ty *t) {
    if (!t || t->kind != TY_APP || !t->u.app.name.id) return NULL;
    TypeSym *ts = ck_lookup_type_emit(g_ck, em->cur_mod, t->u.app.name);
    return ts && ts->decl->kind == ND_STRUCT ? ts->decl : NULL;
}

// ---- the slot list ------------------------------------------------------------------

// defect 105 (W.0.2.3b tail): push the comparison slots of one
// tuple ELEMENT at its packed base — the flattening a tuple field
// needs to compare/hash elementwise through the struct engine
// (strings their adjacent pair, enums their row, struct refs the
// child step, nested tuples recurse at their lane offsets)
static void cmp_slots_push_ty(Em *em, CSlot **slots, Ty *ft, u32 off) {
    CSlot s;
    memset(&s, 0, sizeof s);
    s.off = off;
    s.ty = ft;
    if (ft->kind == TY_WEAK) return;
    if (ft->kind == TY_ARRAY) {
        // W.0.2.3c: N copies of the element's slots at their
        // strided offsets
        u32 eln;
        ValType *els = lanes_of_ty(em, ft->u.array.elem, &eln);
        u32 span = 0;
        for (u32 q = 0; q < eln; q++) span += (u32)emit_lane_bytes(els[q]);
        for (u32 i = 0; i < ft->u.array.n; i++)
            cmp_slots_push_ty(em, slots, ft->u.array.elem,
                              off + i * span);
        return;
    }
    if (ft->kind == TY_TUPLE) {
        u32 bo = 0;
        for (usize k = 0; k < ALEN(ft->u.tuple.elems); k++) {
            Ty *et = ft->u.tuple.elems[k];
            u32 eln;
            ValType *els = lanes_of_ty(em, et, &eln);
            if (et && et->kind != TY_WEAK)
                cmp_slots_push_ty(em, slots, et, off + bo);
            if (els)
                for (u32 q = 0; q < eln; q++)
                    bo += (u32)emit_lane_bytes(els[q]);
        }
        return;
    }
    if (ty_is_rc(em, ft)) {
        s.k = CS_REF;
        s.decl = struct_decl_of(em, ft);
        APUSH(*slots, s);
        return;
    }
    if (ft->kind == TY_STRING) {
        s.k = CS_STR;
        APUSH(*slots, s);
        return;
    }
    if (ft->kind == TY_APP && enum_decl_of(em, ft)) {
        s.k = CS_ENUM;
        APUSH(*slots, s);
        return;
    }
    switch (ft->kind) {
    case TY_I64: case TY_U64: s.k = CS_INT8; break;
    case TY_F64: s.k = CS_F64; break;
    case TY_F32: s.k = CS_F32; break;
    case TY_BOOL: s.k = CS_BOOL; break;
    default: s.k = CS_INT4; break;
    }
    APUSH(*slots, s);
}

static CSlot *cmp_slots_of(Em *em, Node *decl, Ty *inst) {
    CSlot *slots = NULL;
    Layout *L = layout_for(em, decl, inst);
    if (!L) return NULL;
    for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++) {
        Field *f = &decl->u.struct_.fields[i];
        Ty *ft = L->ftys && L->ftys[i] ? L->ftys[i] : f->ty;
        if (!ft) continue;
        CSlot s;
        memset(&s, 0, sizeof s);
        s.off = L->offs[i];
        s.ty = ft;
        if (ft->kind == TY_WEAK) continue;   // invisible to == and hash
        if (ft->kind == TY_TUPLE || ft->kind == TY_ARRAY) {
            // defect 105 + W.0.2.3c: a tuple or array field flattens
            // into its elements' slots at their packed lane offsets
            cmp_slots_push_ty(em, &slots, ft, L->offs[i]);
            continue;
        }
        if (ty_is_rc(em, ft)) {
            s.k = CS_REF;
            s.decl = struct_decl_of(em, ft);
            APUSH(slots, s);
            continue;
        }
        if (ft->kind == TY_STRING) {
            s.k = CS_STR;
            APUSH(slots, s);
            continue;
        }
        if (ft->kind == TY_APP && enum_decl_of(em, ft)) {
            s.k = CS_ENUM;
            APUSH(slots, s);
            continue;
        }
        switch (ft->kind) {
        case TY_I64: case TY_U64: s.k = CS_INT8; break;
        case TY_F64: s.k = CS_F64; break;
        case TY_F32: s.k = CS_F32; break;
        case TY_BOOL: s.k = CS_BOOL; break;
        default: s.k = CS_INT4; break;
        }
        APUSH(slots, s);
    }
    return slots;
}

// ---- the step pre-pass ---------------------------------------------------------------
//
// Step set: every struct the checker marked as comparison demand —
// == operands (W.R4 T2: including struct tops, whose admission now
// records them), hash receivers, and the payload graphs those
// reach (enum payloads compare through the child's step) — plus
// every struct referenced (as a field, or through enum payloads)
// by a step member: a pushed child needs a step even when it is
// scalar-only. Demand seeds, a fixpoint over the module graph
// closes the children, then ids in prelude-then-BFS decl order
// (deterministic).

// the checker's demand marks (== sites' payload graphs; hash
// receivers join in part 2)
static bool decl_demanded(Node *decl) {
    return g_ck && g_ck->cmp_demand
           && map_get(g_ck->cmp_demand, ptr_key(decl)) != NULL;
}

void emit_cmp_prescan(Em *em) {
    // candidate decls (with their home modules and, for generic
    // structs, one candidate per RECORDED INSTANCE) in deterministic
    // order
    Node **cands = NULL;
    Module **homes = NULL;
    Ty **insts = NULL;
    Module *pre = g_ck ? g_ck->prelude : NULL;
    if (pre)
        for (usize i = 0; i < ALEN(pre->pf->decls); i++) {
            Node *d = pre->pf->decls[i];
            if (d->kind != ND_STRUCT) continue;
            InstList *il = g_ck ? ck_struct_insts_of(g_ck, d) : NULL;
            if (d->u.struct_.gparams && ALEN(d->u.struct_.gparams)) {
                if (il)
                    for (usize k = 0; k < ALEN(il->items); k++) {
                        Ty *inst = ty_app(d->u.struct_.name,
                                          il->items[k].args);
                        APUSH(cands, d);
                        APUSH(homes, pre);
                        APUSH(insts, inst);
                    }
                continue;
            }
            APUSH(cands, d);
            APUSH(homes, pre);
            {
                Ty *nil = NULL;
                APUSH(insts, nil);
            }
        }
    for (usize m = 0; m < ALEN(em->g->modules); m++)
        for (usize i = 0; i < ALEN(em->g->modules[m]->pf->decls); i++) {
            Node *d = em->g->modules[m]->pf->decls[i];
            if (d->kind != ND_STRUCT) continue;
            InstList *il = g_ck ? ck_struct_insts_of(g_ck, d) : NULL;
            if (d->u.struct_.gparams && ALEN(d->u.struct_.gparams)) {
                if (il)
                    for (usize k = 0; k < ALEN(il->items); k++) {
                        Ty *inst = ty_app(d->u.struct_.name,
                                          il->items[k].args);
                        APUSH(cands, d);
                        APUSH(homes, em->g->modules[m]);
                        APUSH(insts, inst);
                    }
                continue;
            }
            APUSH(cands, d);
            APUSH(homes, em->g->modules[m]);
            {
                Ty *nil = NULL;
                APUSH(insts, nil);
            }
        }

    Module *saved = em->cur_mod;
    bool *in_set = arena_alloc(g_ar, ALEN(cands) * sizeof(bool), 8);
    memset(in_set, 0, ALEN(cands) * sizeof(bool));
    for (usize i = 0; i < ALEN(cands); i++) {
        em->cur_mod = homes[i];
        in_set[i] = decl_demanded(cands[i]);
    }
    // fixpoint: referenced children join — struct fields, and struct
    // references reachable through enum payload graphs
    bool changed = true;
    while (changed) {
        changed = false;
        for (usize i = 0; i < ALEN(cands); i++) {
            if (!in_set[i]) continue;
            em->cur_mod = homes[i];
            Node *d = cands[i];
            Layout *cl = layout_for(em, d, insts[i]);
            for (usize f = 0; f < ALEN(d->u.struct_.fields); f++) {
                Ty *ft = cl && cl->ftys && cl->ftys[f] ? cl->ftys[f]
                        : d->u.struct_.fields[f].ty;
                Ty **leaves = NULL;
                collect_leaf_tys(ft, &leaves);
                for (usize li = 0; li < ALEN(leaves); li++) {
                    Ty *lt = leaves[li];
                    if (!lt || lt->kind != TY_APP || !lt->u.app.name.id)
                        continue;
                    TypeSym *ts = ck_lookup_type(g_ck, em->cur_mod,
                                                 lt->u.app.name);
                    if (!ts) continue;
                    if (ts->decl->kind == ND_STRUCT) {
                        for (usize j = 0; j < ALEN(cands); j++)
                            if (cands[j] == ts->decl && !in_set[j]
                                && (!lt->u.app.args
                                    || !insts[j]
                                    || ty_eq(lt, insts[j]))) {
                                in_set[j] = true;
                                changed = true;
                            }
                    } else if (ts->decl->kind == ND_ENUM) {
                        // walk the enum's payload graph: every struct
                        // reference joins the step set (tuple payloads
                        // recurse through their elements — defect 105)
                        for (usize vi = 0;
                             vi < ALEN(ts->decl->u.enum_.variants); vi++) {
                            VariantDef *v = &ts->decl->u.enum_.variants[vi];
                            usize nf = v->form == 1 ? ALEN(v->tuple_tys)
                                      : v->form == 2 ? ALEN(v->fields) : 0;
                            for (usize k = 0; k < nf; k++) {
                                Ty *pt = v->form == 1 ? v->tuple_tys[k]
                                        : v->fields[k].ty;
                                Ty **pleaves = NULL;
                                collect_leaf_tys(pt, &pleaves);
                                for (usize pi = 0; pi < ALEN(pleaves); pi++) {
                                    Node *pd = struct_decl_of(em, pleaves[pi]);
                                    if (!pd) continue;
                                    for (usize j = 0; j < ALEN(cands); j++)
                                        if (cands[j] == pd && !in_set[j]
                                            && (!pleaves[pi]->u.app.args
                                                || !insts[j]
                                                || ty_eq(pleaves[pi], insts[j]))) {
                                            in_set[j] = true;
                                            changed = true;
                                        }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    em->cmp_decls = NULL;
    em->cmp_homes = NULL;
    em->cmp_insts = NULL;
    for (usize i = 0; i < ALEN(cands); i++)
        if (in_set[i]) {
            APUSH(em->cmp_decls, cands[i]);
            APUSH(em->cmp_homes, homes[i]);
            APUSH(em->cmp_insts, insts[i]);
        }
    em->cur_mod = saved;
    em->n_cmp_steps = ALEN(em->cmp_decls);
}

// ---- step-local helpers ----------------------------------------------------------------

// push mem[base+off] by cell kind
static void emit_load(Em *em, u32 base, u32 off, u8 k) {
    e(em, OP_LOCAL_GET, base);
    e(em, OP_I32_CONST, off);
    e(em, OP_I32_ADD, 0);
    switch (k) {
    case CS_INT8: e(em, OP_I64_LOAD, 0); break;
    case CS_F64: e(em, OP_F64_LOAD, 0); break;
    case CS_F32: e(em, OP_F32_LOAD, 0); break;
    default: e(em, OP_I32_LOAD, 0); break;
    }
}

static void emit_eq_fail_if(Em *em, WOp cmp) {
    e(em, cmp, 0);
    ebtv(em, OP_IF);
    e(em, OP_CALL, k_ids.eq_fail);
    e(em, OP_END, 0);
}

// ---- the mem-mode enum compare (steps) ---------------------------------------------
//
// Tag first, then the live variant's fields each by its own type,
// from the two comparand blocks. Managed pairs go through the engine
// (eq_push inside steps); nothing here produces a value — a mismatch
// fails through k.eq_fail.

static void emit_mem_enum_fail(Em *em, Ty *inst, u32 ab, u32 bb, u32 off);

// step ids live on the LAYOUT (per instance for generic structs)
static u32 eq_step_id(Em *em, Node *decl, Ty *inst) {
    Layout *L = layout_for(em, decl, inst);
    void *hit = L ? map_get(em->eq_step_of, ptr_key(L)) : NULL;
    return hit ? (u32)(uintptr_t)hit : 0;
}
static u32 hash_step_id(Em *em, Node *decl, Ty *inst) {
    Layout *L = layout_for(em, decl, inst);
    void *hit = L ? map_get(em->hash_step_of, ptr_key(L)) : NULL;
    return hit ? (u32)(uintptr_t)hit : 0;
}

// compare one payload field of type st at byte offset off; off2 is
// the SECOND lane's offset — a managed pair's two lanes may sit in
// WIDER unified row slots (a string under an i64 slot parks its
// len at +8, not +4 — defect 49)
static void emit_mem_field_fail(Em *em, Ty *st, u32 ab, u32 bb, u32 off,
                                u32 off2) {
    if (st->kind == TY_STRING) {
        emit_load(em, ab, off, CS_INT4);
        emit_load(em, ab, off2, CS_INT4);
        emit_load(em, bb, off, CS_INT4);
        emit_load(em, bb, off2, CS_INT4);
        e(em, OP_CALL, k_ids.strequal);
        emit_eq_fail_if(em, OP_I32_EQZ);
        return;
    }
    if (st->kind == TY_TUPLE) {
        // defect 105: a tuple payload fails elementwise at its
        // packed lane offsets (strings pair-adjacent inside the row)
        u32 bo = 0;
        for (usize k = 0; k < ALEN(st->u.tuple.elems); k++) {
            Ty *et = st->u.tuple.elems[k];
            u32 eln;
            ValType *els = lanes_of_ty(em, et, &eln);
            if (et && et->kind != TY_WEAK)
                emit_mem_field_fail(em, et, ab, bb, off + bo,
                                    off + bo + 4);
            if (els)
                for (u32 q = 0; q < eln; q++)
                    bo += (u32)emit_lane_bytes(els[q]);
        }
        return;
    }
    if (st->kind == TY_ARRAY) {
        // W.0.2.3c: the positions fail through the element walker
        // at their strided offsets
        u32 eln;
        ValType *els = lanes_of_ty(em, st->u.array.elem, &eln);
        u32 span = 0;
        for (u32 q = 0; q < eln; q++) span += (u32)emit_lane_bytes(els[q]);
        for (u32 i = 0; i < st->u.array.n; i++)
            emit_mem_field_fail(em, st->u.array.elem, ab, bb,
                                off + i * span, off + i * span + 4);
        return;
    }
    if (ty_is_rc(em, st)) {
        u32 step = eq_step_id(em, struct_decl_of(em, st), st);
        if (!step) {
            diag_err(SPAN_NONE, "emit: no eq step for '%s'",
                     ty_fmt(st));
            em->bad = true;
            return;
        }
        e(em, OP_I32_CONST, step);
        emit_load(em, ab, off, CS_INT4);
        emit_load(em, bb, off, CS_INT4);
        e(em, OP_CALL, k_ids.eq_push);
        return;
    }
    if (st->kind == TY_APP && enum_decl_of(em, st)) {
        emit_mem_enum_fail(em, st, ab, bb, off);
        return;
    }
    u8 k = st->kind == TY_I64 || st->kind == TY_U64 ? CS_INT8
         : st->kind == TY_F64 ? CS_F64
         : st->kind == TY_F32 ? CS_F32 : CS_INT4;
    WOp ne = k == CS_INT8 ? OP_I64_NE
           : k == CS_F64 ? OP_F64_NE
           : k == CS_F32 ? OP_F32_NE : OP_I32_NE;
    emit_load(em, ab, off, k);
    emit_load(em, bb, off, k);
    emit_eq_fail_if(em, ne);
}

static void emit_mem_enum_fail(Em *em, Ty *inst, u32 ab, u32 bb, u32 off) {
    u32 nn;
    ValType *ls = enum_lanes(em, inst, &nn);
    if (!ls) {
        em->bad = true;
        return;
    }
    // tags
    emit_load(em, ab, off, CS_INT4);
    emit_load(em, bb, off, CS_INT4);
    emit_eq_fail_if(em, OP_I32_NE);
    // the live variant's fields
    u32 nv = enum_variant_count(em, inst);
    for (u32 vi = 0; vi < nv; vi++) {
        u32 nf = enum_row_nfields(em, inst, vi);
        if (!nf) continue;
        Ty **tys = enum_row_tys(em, inst, vi);
        emit_load(em, ab, off, CS_INT4);
        e(em, OP_I32_CONST, vi);
        e(em, OP_I32_EQ, 0);
        ebtv(em, OP_IF);
        u32 j = 1;
        for (u32 k = 0; k < nf; k++) {
            Ty *st = tys[k];
            u32 ln;
            (void)lanes_of_ty(em, st, &ln);
            if (st->kind == TY_WEAK) { j += ln; continue; }
            // the pair's len lane sits at the unified row's own
            // slot offset (lane_off), never off+4 (defect 49)
            u32 o1 = off + lane_off(ls, j);
            u32 o2 = st->kind == TY_STRING ? off + lane_off(ls, j + 1)
                                           : o1;
            emit_mem_field_fail(em, st, ab, bb, o1, o2);
            j += ln;
        }
        e(em, OP_END, 0);
    }
}

// ---- the mem-mode enum fold (hash steps) --------------------------------------------
//
// Fold the tag bytes, then the live variant's fields into the top
// engine frame's accumulator (one acc load/store cycle per fold;
// managed children push frames through k.h_push — scalar-only
// children fold inline from their blocks).

static void emit_mem_enum_fold(Em *em, Ty *inst, u32 base, u32 off,
                               u32 t_frame, u32 t_acc);

static void hash_acc_load(Em *em, u32 t_frame) {
    e(em, OP_I32_CONST, K_HASH_SP);
    e(em, OP_I32_LOAD, 0);
    e(em, OP_LOCAL_SET, t_frame);
    e(em, OP_LOCAL_GET, t_frame);
    e(em, OP_I32_CONST, K_HASH_ACC_OFF);
    e(em, OP_I32_ADD, 0);
    e(em, OP_I64_LOAD, 0);
}

static void hash_acc_store(Em *em, u32 t_frame, u32 t_acc) {
    e(em, OP_LOCAL_SET, t_acc);
    e(em, OP_LOCAL_GET, t_frame);
    e(em, OP_I32_CONST, K_HASH_ACC_OFF);
    e(em, OP_I32_ADD, 0);
    e(em, OP_LOCAL_GET, t_acc);
    e(em, OP_I64_STORE, 0);
}

// fold one field of type st at byte offset off (off2 = the pair's
// len lane offset — unified slots may widen it past off+4)
static void emit_mem_field_fold(Em *em, Ty *st, u32 base, u32 off,
                                u32 off2, u32 t_frame, u32 t_acc) {
    if (st->kind == TY_STRING) {
        hash_acc_load(em, t_frame);
        emit_load(em, base, off, CS_INT4);
        emit_load(em, base, off2, CS_INT4);
        e(em, OP_CALL, k_ids.fnv_str);
        hash_acc_store(em, t_frame, t_acc);
        return;
    }
    if (st->kind == TY_TUPLE) {
        // defect 105: a tuple payload folds elementwise at its
        // packed lane offsets (the eq face's twin)
        u32 bo = 0;
        for (usize k = 0; k < ALEN(st->u.tuple.elems); k++) {
            Ty *et = st->u.tuple.elems[k];
            u32 eln;
            ValType *els = lanes_of_ty(em, et, &eln);
            if (et && et->kind != TY_WEAK)
                emit_mem_field_fold(em, et, base, off + bo,
                                    off + bo + 4, t_frame, t_acc);
            if (els)
                for (u32 q = 0; q < eln; q++)
                    bo += (u32)emit_lane_bytes(els[q]);
        }
        return;
    }
    if (st->kind == TY_ARRAY) {
        // W.0.2.3c: the positions fold through the element walker
        u32 eln;
        ValType *els = lanes_of_ty(em, st->u.array.elem, &eln);
        u32 span = 0;
        for (u32 q = 0; q < eln; q++) span += (u32)emit_lane_bytes(els[q]);
        for (u32 i = 0; i < st->u.array.n; i++)
            emit_mem_field_fold(em, st->u.array.elem, base,
                                off + i * span, off + i * span + 4,
                                t_frame, t_acc);
        return;
    }
    if (ty_is_rc(em, st)) {
        Node *d = struct_decl_of(em, st);
        u32 step = hash_step_id(em, d, st);
        if (step) {
            e(em, OP_I32_CONST, step);
            emit_load(em, base, off, CS_INT4);
            e(em, OP_CALL, k_ids.h_push);
            return;
        }
        // scalar-only child: fold its fields inline from its block
        if (!d) return;
        Layout *L = layout_pub(em, d);
        if (!L) return;
        u32 rb = new_slot(em, ty_new(TY_I32));
        emit_load(em, base, off, CS_INT4);
        e(em, OP_LOCAL_SET, rb);
        for (usize i = 0; i < ALEN(d->u.struct_.fields); i++) {
            Ty *ft = d->u.struct_.fields[i].ty;
            if (!ft || ft->kind == TY_WEAK) continue;
            // struct string fields lay the pair adjacent (off+4)
            emit_mem_field_fold(em, ft, rb, L->offs[i], L->offs[i] + 4,
                                t_frame, t_acc);
        }
        return;
    }
    if (st->kind == TY_APP && enum_decl_of(em, st)) {
        emit_mem_enum_fold(em, st, base, off, t_frame, t_acc);
        return;
    }
    hash_acc_load(em, t_frame);
    if (st->kind == TY_I64 || st->kind == TY_U64) {
        emit_load(em, base, off, CS_INT8);
        e(em, OP_CALL, k_ids.fnv_i64);
    } else if (st->kind == TY_F64) {
        emit_load(em, base, off, CS_F64);
        e(em, OP_CALL, k_ids.fnv_f64);
    } else if (st->kind == TY_F32) {
        emit_load(em, base, off, CS_F32);
        e(em, OP_CALL, k_ids.fnv_f32);
    } else if (st->kind == TY_BOOL) {
        emit_load(em, base, off, CS_INT4);
        e(em, OP_CALL, k_ids.fnv_bool);
    } else {
        emit_load(em, base, off, CS_INT4);
        e(em, OP_CALL, k_ids.fnv_i32);
    }
    hash_acc_store(em, t_frame, t_acc);
}

static void emit_mem_enum_fold(Em *em, Ty *inst, u32 base, u32 off,
                               u32 t_frame, u32 t_acc) {
    u32 nn;
    ValType *ls = enum_lanes(em, inst, &nn);
    if (!ls) {
        em->bad = true;
        return;
    }
    // the tag bytes
    hash_acc_load(em, t_frame);
    emit_load(em, base, off, CS_INT4);
    e(em, OP_CALL, k_ids.fnv_i32);
    hash_acc_store(em, t_frame, t_acc);
    // the live variant's fields
    u32 nv = enum_variant_count(em, inst);
    for (u32 vi = 0; vi < nv; vi++) {
        u32 nf = enum_row_nfields(em, inst, vi);
        if (!nf) continue;
        Ty **tys = enum_row_tys(em, inst, vi);
        emit_load(em, base, off, CS_INT4);
        e(em, OP_I32_CONST, vi);
        e(em, OP_I32_EQ, 0);
        ebtv(em, OP_IF);
        u32 j = 1;
        for (u32 k = 0; k < nf; k++) {
            Ty *st = tys[k];
            u32 ln;
            (void)lanes_of_ty(em, st, &ln);
            if (st->kind == TY_WEAK) { j += ln; continue; }
            // the pair's len lane at the unified row's own offset
            u32 o1 = off + lane_off(ls, j);
            u32 o2 = st->kind == TY_STRING ? off + lane_off(ls, j + 1)
                                           : o1;
            emit_mem_field_fold(em, st, base, o1, o2,
                                t_frame, t_acc);
            j += ln;
        }
        e(em, OP_END, 0);
    }
}

// ---- the span compare (value mode, locals or memory) -------------------------------
//
// The == law (type-system §10): tag first, then the LIVE variant's
// payload slots, each as if by ==, in that variant's own lanes —
// never the unified row (a mixed slot would compare raw parked
// lanes, leaking addresses for parked string pairs). Produces a
// bool; used by top-level enum == (operands parked in locals) and
// by nested payloads (a span inside a wider span).

typedef struct CmpSide {
    bool mem;     // memory mode: lanes at block base+boff+lane bytes
    u32 base;     // locals: first lane local; mem: block local
    u32 boff;     // mem: byte offset of this span within the block
} CmpSide;

static CmpSide side_at(CmpSide s, ValType *lanes, u32 j) {
    if (s.mem) s.boff += lane_off(lanes, j);
    else s.base += j;
    return s;
}

// push lane j of the span (the STORAGE lane type lanes[j])
static void cmp_lane_get(Em *em, CmpSide s, ValType *lanes, u32 j) {
    if (!s.mem) {
        e(em, OP_LOCAL_GET, s.base + j);
        return;
    }
    emit_load(em, s.base, s.boff + lane_off(lanes, j),
              lanes[j] == VT_I64 ? CS_INT8
              : lanes[j] == VT_F64 ? CS_F64
              : lanes[j] == VT_F32 ? CS_F32 : CS_INT4);
}

// compare one payload field of type st whose first storage lane is j0
static void emit_enum_span_eq_m(Em *em, Ty *inst, CmpSide a, CmpSide b,
                                ValType *lanes);
static void emit_field_eq_v(Em *em, Ty *st, CmpSide a, CmpSide b,
                            ValType *lanes, u32 j0) {
    if (st->kind == TY_STRING) {
        // a (ptr, len) pair in lanes j0, j0+1
        cmp_lane_get(em, a, lanes, j0);
        emit_lane_conv(em, lanes[j0], VT_I32);
        cmp_lane_get(em, a, lanes, j0 + 1);
        emit_lane_conv(em, lanes[j0 + 1], VT_I32);
        cmp_lane_get(em, b, lanes, j0);
        emit_lane_conv(em, lanes[j0], VT_I32);
        cmp_lane_get(em, b, lanes, j0 + 1);
        emit_lane_conv(em, lanes[j0 + 1], VT_I32);
        e(em, OP_CALL, k_ids.strequal);
        return;
    }
    if (ty_is_rc(em, st)) {
        u32 ra = new_slot(em, ty_new(TY_I32));
        u32 rb = new_slot(em, ty_new(TY_I32));
        cmp_lane_get(em, a, lanes, j0);
        emit_lane_conv(em, lanes[j0], VT_I32);
        e(em, OP_LOCAL_SET, ra);
        cmp_lane_get(em, b, lanes, j0);
        emit_lane_conv(em, lanes[j0], VT_I32);
        e(em, OP_LOCAL_SET, rb);
        Node *d = struct_decl_of(em, st);
        if (!d) {
            em->bad = true;
            return;
        }
        emit_struct_refs_eq(em, d, ra, rb, st);
        return;
    }
    if (st->kind == TY_APP && enum_decl_of(em, st)) {
        emit_enum_span_eq_m(em, st, side_at(a, lanes, j0),
                            side_at(b, lanes, j0), lanes + j0);
        return;
    }
    if (st->kind == TY_TUPLE) {
        // W.0.2.3b: elementwise, no tag — the AND chain shape the
        // variant fields use, over the concatenated element lanes
        CmpSide ta = side_at(a, lanes, j0), tb = side_at(b, lanes, j0);
        u32 t = new_slot(em, ty_new(TY_BOOL));
        bool any = false;
        u32 j = 0;
        for (usize i = 0; i < ALEN(st->u.tuple.elems); i++) {
            Ty *et = st->u.tuple.elems[i];
            u32 ln;
            (void)lanes_of_ty(em, et, &ln);
            emit_field_eq_v(em, et, ta, tb, lanes + j0, j);
            if (!any) {
                e(em, OP_LOCAL_SET, t);
                any = true;
            } else {
                e(em, OP_LOCAL_GET, t);
                e(em, OP_I32_AND, 0);
                e(em, OP_LOCAL_SET, t);
            }
            j += ln;
        }
        if (any) e(em, OP_LOCAL_GET, t);
        else e(em, OP_I32_CONST, 1);
        return;
    }
    if (st->kind == TY_ARRAY) {
        // W.0.2.3c: positionwise, the element's own span walker at
        // every position (the tuple chain over one element type)
        CmpSide aa = side_at(a, lanes, j0), ab = side_at(b, lanes, j0);
        u32 t2 = new_slot(em, ty_new(TY_BOOL));
        bool any2 = false;
        u32 aln;
        ValType *aels = lanes_of_ty(em, st->u.array.elem, &aln);
        for (u32 i = 0; i < st->u.array.n; i++) {
            emit_field_eq_v(em, st->u.array.elem, aa, ab, aels, 0);
            if (!any2) {
                e(em, OP_LOCAL_SET, t2);
                any2 = true;
            } else {
                e(em, OP_LOCAL_GET, t2);
                e(em, OP_I32_AND, 0);
                e(em, OP_LOCAL_SET, t2);
            }
        }
        if (any2) e(em, OP_LOCAL_GET, t2);
        else e(em, OP_I32_CONST, 1);   // unreachable: n >= 1
        return;
    }
    ValType want = lane_of(st);
    cmp_lane_get(em, a, lanes, j0);
    emit_lane_conv(em, lanes[j0], want);
    cmp_lane_get(em, b, lanes, j0);
    emit_lane_conv(em, lanes[j0], want);
    WOp eq = want == VT_I64 ? OP_I64_EQ
           : want == VT_F64 ? OP_F64_EQ
           : want == VT_F32 ? OP_F32_EQ : OP_I32_EQ;
    e(em, eq, 0);
}

static void emit_enum_span_eq_m(Em *em, Ty *inst, CmpSide a, CmpSide b,
                                ValType *lanes) {
    // tags
    cmp_lane_get(em, a, lanes, 0);
    cmp_lane_get(em, b, lanes, 0);
    e(em, OP_I32_EQ, 0);
    ebt(em, OP_IF, VT_I32);
    {
        // the live variant's fields; variants without payload fields
        // fall through to the innermost else (true). The chain nests:
        // if v0 {..} else { if v1 {..} else {1} }
        u32 nv = enum_variant_count(em, inst);
        u32 *vs = NULL;
        for (u32 vi = 0; vi < nv; vi++)
            if (enum_row_nfields(em, inst, vi)) APUSH(vs, vi);
        u32 t = new_slot(em, ty_new(TY_BOOL));
        for (usize i = 0; i < ALEN(vs); i++) {
            u32 vi = vs[i];
            Ty **tys = enum_row_tys(em, inst, vi);
            cmp_lane_get(em, a, lanes, 0);
            e(em, OP_I32_CONST, vi);
            e(em, OP_I32_EQ, 0);
            ebt(em, OP_IF, VT_I32);
            bool any = false;
            u32 j = 1;
            u32 nf = enum_row_nfields(em, inst, vi);
            for (u32 k = 0; k < nf; k++) {
                Ty *st = tys[k];
                u32 ln;
                (void)lanes_of_ty(em, st, &ln);
                if (st->kind == TY_WEAK) { j += ln; continue; }
                emit_field_eq_v(em, st, a, b, lanes, j);
                if (!any) {
                    e(em, OP_LOCAL_SET, t);
                    any = true;
                } else {
                    e(em, OP_LOCAL_GET, t);
                    e(em, OP_I32_AND, 0);
                    e(em, OP_LOCAL_SET, t);
                }
                j += ln;
            }
            if (any) e(em, OP_LOCAL_GET, t);
            else e(em, OP_I32_CONST, 1);
            e(em, OP_ELSE, 0);
        }
        e(em, OP_I32_CONST, 1);   // the innermost else
        for (usize i = 0; i < ALEN(vs); i++) e(em, OP_END, 0);
    }
    e(em, OP_ELSE, 0);
    e(em, OP_I32_CONST, 0);   // tags differ: false
    e(em, OP_END, 0);
}

// ---- struct references == ------------------------------------------------------------

static bool decl_is_scalar_only(Em *em, Node *decl) {
    for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++) {
        Ty *ft = decl->u.struct_.fields[i].ty;
        if (!ft) continue;
        if (ft->kind == TY_WEAK) continue;
        if (ft->kind == TY_STRING || ft->kind == TY_SLICE
            || ty_is_rc(em, ft))
            return false;
        if (ft->kind == TY_APP && enum_decl_of(em, ft))
            return false;   // enum fields ride the engine dispatch
        if (ft->kind == TY_TUPLE)
            return false;   // defect 105: tuple fields flatten in the
                            // engine's step slots, not the inline loop
        if (ft->kind == TY_ARRAY)
            return false;   // W.0.2.3c: the positional twin
    }
    return true;
}

bool struct_is_scalar_only(Em *em, Ty *t) {
    if (!ty_is_rc(em, t)) return false;
    Node *d = struct_decl_of(em, t);
    if (!d) return false;
    return decl_is_scalar_only(em, d);
}

// a == b on two struct references parked in locals ra/rb (borrowed —
// their +1s, if any, are the caller's business): inline slotwise for
// scalar-only structs, the iterative engine otherwise
void emit_struct_refs_eq(Em *em, Node *decl, u32 ra, u32 rb, Ty *inst) {
    if (!decl) {
        em->bad = true;
        return;
    }
    if (decl_is_scalar_only(em, decl)) {
        Layout *L = layout_pub(em, decl);
        if (!L) {
            em->bad = true;
            return;
        }
        u32 t = new_slot(em, ty_new(TY_BOOL));
        bool any = false;
        for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++) {
            Ty *ft = decl->u.struct_.fields[i].ty;
            if (!ft || ft->kind == TY_WEAK) continue;
            u32 off = L->offs[i];
            u8 k = ft->kind == TY_I64 || ft->kind == TY_U64 ? CS_INT8
                 : ft->kind == TY_F64 ? CS_F64
                 : ft->kind == TY_F32 ? CS_F32 : CS_INT4;
            WOp eq = k == CS_INT8 ? OP_I64_EQ
                   : k == CS_F64 ? OP_F64_EQ
                   : k == CS_F32 ? OP_F32_EQ : OP_I32_EQ;
            emit_load(em, ra, off, k);
            emit_load(em, rb, off, k);
            e(em, eq, 0);
            if (!any) {
                e(em, OP_LOCAL_SET, t);
                any = true;
            } else {
                e(em, OP_LOCAL_GET, t);
                e(em, OP_I32_AND, 0);
                e(em, OP_LOCAL_SET, t);
            }
        }
        if (any) e(em, OP_LOCAL_GET, t);
        else e(em, OP_I32_CONST, 1);   // no fields: unit equality
        return;
    }
    // the engine path
    u32 step = eq_step_id(em, decl, inst);
    if (!step) {
        diag_err(SPAN_NONE, "emit: no comparison step for '%s'",
                 sym_str(decl->u.struct_.name));
        em->bad = true;
        return;
    }
    e(em, OP_I32_CONST, step);
    e(em, OP_LOCAL_GET, ra);
    e(em, OP_LOCAL_GET, rb);
    e(em, OP_CALL, k_ids.eq);
}

// the top-level enum == entry (operands parked in lane locals)
void emit_enum_span_eq(Em *em, Ty *inst, u32 a0, u32 b0,
                       ValType *lanes) {
    CmpSide a = { false, a0, 0 }, b = { false, b0, 0 };
    emit_enum_span_eq_m(em, inst, a, b, lanes);
}

// W.0.2.3b: the top-level tuple == entry — elementwise over the
// parked rows, no tag lane to compare first
void emit_tuple_span_eq(Em *em, Ty *t, u32 a0, u32 b0,
                        ValType *lanes) {
    CmpSide a = { false, a0, 0 }, b = { false, b0, 0 };
    u32 tmp = new_slot(em, ty_new(TY_BOOL));
    bool any = false;
    u32 j = 0;
    for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
        Ty *et = t->u.tuple.elems[i];
        u32 ln;
        (void)lanes_of_ty(em, et, &ln);
        emit_field_eq_v(em, et, a, b, lanes, j);
        if (!any) {
            e(em, OP_LOCAL_SET, tmp);
            any = true;
        } else {
            e(em, OP_LOCAL_GET, tmp);
            e(em, OP_I32_AND, 0);
            e(em, OP_LOCAL_SET, tmp);
        }
        j += ln;
    }
    if (any) e(em, OP_LOCAL_GET, tmp);
    else e(em, OP_I32_CONST, 1);
}

// W.0.2.3c: a == b on arrays — elementwise through the row lanes,
// the element's own span walker at each position (§23's law: the
// same values hash folds)
void emit_array_eq(Em *em, Node *n, bool ne) {
    Ty *t = sem_of(n->u.binary.l)
            ? sem_of(n->u.binary.l)->ty : NULL;
    if (!t || t->kind != TY_ARRAY) {
        em->bad = true;
        return;
    }
    u32 ns;
    (void)lanes_of_ty(em, t, &ns);
    emit_expr(em, n->u.binary.l);
    u32 lb = new_slots_for(em, t);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, lb + k - 1);
    emit_expr(em, n->u.binary.r);
    u32 rb = new_slots_for(em, t);
    for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, rb + k - 1);
    u32 tmp = new_slot(em, ty_new(TY_BOOL));
    bool any = false;
    u32 ln;
    ValType *els = lanes_of_ty(em, t->u.array.elem, &ln);
    for (u32 i = 0; i < t->u.array.n; i++) {
        CmpSide a = { false, lb + i * ln, 0 }, b = { false, rb + i * ln, 0 };
        emit_field_eq_v(em, t->u.array.elem, a, b, els, 0);
        if (!any) {
            e(em, OP_LOCAL_SET, tmp);
            any = true;
        } else {
            e(em, OP_LOCAL_GET, tmp);
            e(em, OP_I32_AND, 0);
            e(em, OP_LOCAL_SET, tmp);
        }
    }
    if (any) e(em, OP_LOCAL_GET, tmp);
    else e(em, OP_I32_CONST, 1);   // unreachable: n >= 1
    if (ne) e(em, OP_I32_EQZ, 0);
    // the inline-aggregate conversion: both operand rows own their
    // managed elements' +1s — the operand-park law (the enum/tuple
    // eq twin; the compare is a borrow off both rows)
    if (ty_agg_managed(em, t)) {
        emit_agg_ref_walk(em, t, lb, false);
        emit_agg_ref_walk(em, t, rb, false);
    }
}

// a == b on struct references: both operands are +1 expressions;
// their +1s die after the compare
void emit_struct_eq(Em *em, Node *n, bool ne) {
    Ty *t = sem_of(n->u.binary.l)->ty;
    Node *decl = struct_decl_of(em, t);
    if (!decl) {
        em->bad = true;
        return;
    }
    u32 a = new_slot(em, ty_new(TY_I32));
    u32 b = new_slot(em, ty_new(TY_I32));
    emit_expr(em, n->u.binary.l);
    e(em, OP_LOCAL_SET, a);
    emit_expr(em, n->u.binary.r);
    e(em, OP_LOCAL_SET, b);
    emit_struct_refs_eq(em, decl, a, b, t);
    e(em, OP_LOCAL_GET, a);
    e(em, OP_CALL, k_ids.release);
    e(em, OP_LOCAL_GET, b);
    e(em, OP_CALL, k_ids.release);
    if (ne) e(em, OP_I32_EQZ, 0);
}

static Layout *layout_pub(Em *em, Node *decl) {
    return layout_for(em, decl, NULL);
}

// ---- step emission --------------------------------------------------------------------

// step fn scaffolding: an (i32, i32) -> void eq step or an
// (i32, i32) -> i32 hash step for one struct decl
static WFunc *step_begin(Em *em, const char *pfx, Node *decl,
                         bool hash) {
    WType t;
    memset(&t, 0, sizeof t);
    ValType *ps = NULL, *rs = NULL;
    ValType v = VT_I32;
    APUSH(ps, v); APUSH(ps, v);
    t.params = ps;
    if (hash) {
        APUSH(rs, v);
        t.results = rs;
    }
    APUSH(em->m->types, t);
    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = ALEN(em->m->types) - 1;
    wf.name = arena_sprintf(g_ar, "%s.%s", pfx,
                            sym_str(decl->u.struct_.name));
    wf.idx = (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 2;   // the two params (block, phase)
    em->nframes = 0;
    em->nscopes = 0;
    em->slots = map_new();
    APUSH(em->m->funcs, wf);
    return &em->m->funcs[wf.idx - ALEN(em->m->imports)];
}

// the eq step for one struct decl (at an instance): (a_block, b_block) -> ()
static void emit_eq_step(Em *em, Node *decl, Ty *inst) {
    CSlot *slots = cmp_slots_of(em, decl, inst);
    step_begin(em, "k.cmp", decl, false);
    for (usize i = 0; i < ALEN(slots); i++) {
        CSlot *s = &slots[i];
        switch (s->k) {
        case CS_INT4: case CS_BOOL:
            emit_load(em, 0, s->off, CS_INT4);
            emit_load(em, 1, s->off, CS_INT4);
            emit_eq_fail_if(em, OP_I32_NE);
            break;
        case CS_INT8:
            emit_load(em, 0, s->off, CS_INT8);
            emit_load(em, 1, s->off, CS_INT8);
            emit_eq_fail_if(em, OP_I64_NE);
            break;
        case CS_F32:
            emit_load(em, 0, s->off, CS_F32);
            emit_load(em, 1, s->off, CS_F32);
            emit_eq_fail_if(em, OP_F32_NE);
            break;
        case CS_F64:
            emit_load(em, 0, s->off, CS_F64);
            emit_load(em, 1, s->off, CS_F64);
            emit_eq_fail_if(em, OP_F64_NE);
            break;
        case CS_STR: {
            emit_load(em, 0, s->off, CS_INT4);
            emit_load(em, 0, s->off + 4, CS_INT4);
            emit_load(em, 1, s->off, CS_INT4);
            emit_load(em, 1, s->off + 4, CS_INT4);
            e(em, OP_CALL, k_ids.strequal);
            emit_eq_fail_if(em, OP_I32_EQZ);
            break;
        }
        case CS_REF: {
            u32 child = eq_step_id(em, s->decl, s->ty);
            if (!child) {
                diag_err(SPAN_NONE, "emit: no eq step for field of "
                         "'%s'", sym_str(decl->u.struct_.name));
                em->bad = true;
                break;
            }
            e(em, OP_I32_CONST, child);
            emit_load(em, 0, s->off, CS_INT4);
            emit_load(em, 1, s->off, CS_INT4);
            e(em, OP_CALL, k_ids.eq_push);
            break;
        }
        case CS_ENUM:
            emit_mem_enum_fail(em, s->ty, 0, 1, s->off);
            break;
        default:
            break;
        }
    }
    e(em, OP_END, 0);
    WFunc *wf = &em->m->funcs[ALEN(em->m->funcs) - 1];
    wf->code = em->code;
    wf->locals = em->locals;
}

// the hash step for one struct decl (at an instance): (block, phase) -> i32
static void emit_hash_step(Em *em, Node *decl, Ty *inst) {
    CSlot *slots = cmp_slots_of(em, decl, inst);
    u32 nslots = (u32)ALEN(slots);
    step_begin(em, "k.hash", decl, true);
    u32 t_frame = new_slot(em, ty_new(TY_I32));
    u32 t_acc = new_slot(em, ty_new(TY_I64));

    // phase 255: the slot count
    e(em, OP_LOCAL_GET, 1);
    e(em, OP_I32_CONST, 255);
    e(em, OP_I32_EQ, 0);
    ebtv(em, OP_IF);
    e(em, OP_I32_CONST, nslots);
    e(em, OP_RETURN, 0);
    e(em, OP_END, 0);

    for (u32 i = 0; i < nslots; i++) {
        CSlot *s = &slots[i];
        e(em, OP_LOCAL_GET, 1);
        e(em, OP_I32_CONST, i);
        e(em, OP_I32_EQ, 0);
        ebtv(em, OP_IF);
        switch (s->k) {
        case CS_BOOL:
            hash_acc_load(em, t_frame);
            emit_load(em, 0, s->off, CS_INT4);
            e(em, OP_CALL, k_ids.fnv_bool);
            hash_acc_store(em, t_frame, t_acc);
            break;
        case CS_INT4:
            hash_acc_load(em, t_frame);
            emit_load(em, 0, s->off, CS_INT4);
            e(em, OP_CALL, k_ids.fnv_i32);
            hash_acc_store(em, t_frame, t_acc);
            break;
        case CS_INT8:
            hash_acc_load(em, t_frame);
            emit_load(em, 0, s->off, CS_INT8);
            e(em, OP_CALL, k_ids.fnv_i64);
            hash_acc_store(em, t_frame, t_acc);
            break;
        case CS_F32:
            hash_acc_load(em, t_frame);
            emit_load(em, 0, s->off, CS_F32);
            e(em, OP_CALL, k_ids.fnv_f32);
            hash_acc_store(em, t_frame, t_acc);
            break;
        case CS_F64:
            hash_acc_load(em, t_frame);
            emit_load(em, 0, s->off, CS_F64);
            e(em, OP_CALL, k_ids.fnv_f64);
            hash_acc_store(em, t_frame, t_acc);
            break;
        case CS_STR:
            hash_acc_load(em, t_frame);
            emit_load(em, 0, s->off, CS_INT4);
            emit_load(em, 0, s->off + 4, CS_INT4);
            e(em, OP_CALL, k_ids.fnv_str);
            hash_acc_store(em, t_frame, t_acc);
            break;
        case CS_REF: {
            u32 child = hash_step_id(em, s->decl, s->ty);
            if (!child) {
                diag_err(SPAN_NONE, "emit: no hash step for field of "
                         "'%s'", sym_str(decl->u.struct_.name));
                em->bad = true;
                break;
            }
            e(em, OP_I32_CONST, child);
            emit_load(em, 0, s->off, CS_INT4);
            e(em, OP_CALL, k_ids.h_push);
            break;
        }
        case CS_ENUM:
            emit_mem_enum_fold(em, s->ty, 0, s->off, t_frame, t_acc);
            break;
        default:
            break;
        }
        e(em, OP_I32_CONST, 0);
        e(em, OP_RETURN, 0);
        e(em, OP_END, 0);
    }
    e(em, OP_I32_CONST, 0);
    e(em, OP_END, 0);
    WFunc *wf = &em->m->funcs[ALEN(em->m->funcs) - 1];
    wf->code = em->code;
    wf->locals = em->locals;
}


// ---- the .hash() sites (locals mode) ---------------------------------------------
//
// x.hash() by receiver type: scalars/bool/string fold inline through
// the pure kernel helpers; struct references run the iterative
// engine (k.hash with the type's step); enums fold tag then the live
// variant's payload fields in that variant's own lanes — the same
// dispatch law as ==.

static void emit_enum_span_hash(Em *em, Ty *inst, u32 a0,
                                ValType *lanes, u32 acc);

// fold one payload field of type st whose first storage lane is j0
static void emit_span_field_hash(Em *em, Ty *st, u32 a0,
                                 ValType *lanes, u32 j0, u32 acc) {
    if (st->kind == TY_STRING) {
        e(em, OP_LOCAL_GET, acc);
        e(em, OP_LOCAL_GET, a0 + j0);
        emit_lane_conv(em, lanes[j0], VT_I32);
        e(em, OP_LOCAL_GET, a0 + j0 + 1);
        emit_lane_conv(em, lanes[j0 + 1], VT_I32);
        e(em, OP_CALL, k_ids.fnv_str);
        e(em, OP_LOCAL_SET, acc);
        return;
    }
    if (ty_is_rc(em, st)) {
        u32 ra = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_GET, a0 + j0);
        emit_lane_conv(em, lanes[j0], VT_I32);
        e(em, OP_LOCAL_SET, ra);
        Node *d = struct_decl_of(em, st);
        if (!d) {
            em->bad = true;
            return;
        }
        if (decl_is_scalar_only(em, d)) {
            // fold the child's fields straight from its block
            Layout *L = layout_for(em, d, st);
            if (!L) {
                em->bad = true;
                return;
            }
            for (usize i = 0; i < ALEN(d->u.struct_.fields); i++) {
                Ty *ft = d->u.struct_.fields[i].ty;
                if (!ft || ft->kind == TY_WEAK) continue;
                e(em, OP_LOCAL_GET, acc);
                u8 k = ft->kind == TY_I64 || ft->kind == TY_U64 ? CS_INT8
                     : ft->kind == TY_F64 ? CS_F64
                     : ft->kind == TY_F32 ? CS_F32 : CS_INT4;
                emit_load(em, ra, L->offs[i], k);
                if (k == CS_INT8) e(em, OP_CALL, k_ids.fnv_i64);
                else if (k == CS_F64) e(em, OP_CALL, k_ids.fnv_f64);
                else if (k == CS_F32) e(em, OP_CALL, k_ids.fnv_f32);
                else if (ft->kind == TY_BOOL)
                    e(em, OP_CALL, k_ids.fnv_bool);
                else e(em, OP_CALL, k_ids.fnv_i32);
                e(em, OP_LOCAL_SET, acc);
            }
            return;
        }
        // the engine: fold the child's subhash into acc
        u32 step = hash_step_id(em, d, st);
        if (!step) {
            diag_err(SPAN_NONE, "emit: no hash step for '%s'",
                     ty_fmt(st));
            em->bad = true;
            return;
        }
        u32 tmp = new_slot(em, ty_new(TY_I64));
        e(em, OP_I32_CONST, step);
        e(em, OP_LOCAL_GET, ra);
        e(em, OP_CALL, k_ids.hash);
        e(em, OP_LOCAL_SET, tmp);
        e(em, OP_LOCAL_GET, acc);
        e(em, OP_LOCAL_GET, tmp);
        e(em, OP_CALL, k_ids.fnv_i64);
        e(em, OP_LOCAL_SET, acc);
        return;
    }
    if (st->kind == TY_APP && enum_decl_of(em, st)) {
        emit_enum_span_hash(em, st, a0 + j0, lanes + j0, acc);
        return;
    }
    if (st->kind == TY_TUPLE) {
        // W.0.2.3b: fold the elements in order (no tag — §22's law:
        // the same values == compares)
        u32 j = 0;
        for (usize i = 0; i < ALEN(st->u.tuple.elems); i++) {
            Ty *et = st->u.tuple.elems[i];
            u32 ln;
            (void)lanes_of_ty(em, et, &ln);
            emit_span_field_hash(em, et, a0, lanes, j0 + j, acc);
            j += ln;
        }
        return;
    }
    if (st->kind == TY_ARRAY) {
        // W.0.2.3c: fold the positions in order (§23's law: the
        // same values == compares)
        u32 aln;
        (void)lanes_of_ty(em, st->u.array.elem, &aln);
        for (u32 i = 0; i < st->u.array.n; i++)
            emit_span_field_hash(em, st->u.array.elem, a0, lanes,
                                 j0 + i * aln, acc);
        return;
    }
    // scalar: fold by the field's own width
    e(em, OP_LOCAL_GET, acc);
    e(em, OP_LOCAL_GET, a0 + j0);
    emit_lane_conv(em, lanes[j0], lane_of(st));
    if (st->kind == TY_I64 || st->kind == TY_U64)
        e(em, OP_CALL, k_ids.fnv_i64);
    else if (st->kind == TY_F64) e(em, OP_CALL, k_ids.fnv_f64);
    else if (st->kind == TY_F32) e(em, OP_CALL, k_ids.fnv_f32);
    else if (st->kind == TY_BOOL) e(em, OP_CALL, k_ids.fnv_bool);
    else e(em, OP_CALL, k_ids.fnv_i32);
    e(em, OP_LOCAL_SET, acc);
}

static void emit_enum_span_hash(Em *em, Ty *inst, u32 a0,
                                ValType *lanes, u32 acc) {
    // the tag bytes first
    e(em, OP_LOCAL_GET, acc);
    e(em, OP_LOCAL_GET, a0);
    e(em, OP_CALL, k_ids.fnv_i32);
    e(em, OP_LOCAL_SET, acc);
    // the live variant's fields
    u32 nv = enum_variant_count(em, inst);
    for (u32 vi = 0; vi < nv; vi++) {
        u32 nf = enum_row_nfields(em, inst, vi);
        if (!nf) continue;
        Ty **tys = enum_row_tys(em, inst, vi);
        e(em, OP_LOCAL_GET, a0);
        e(em, OP_I32_CONST, vi);
        e(em, OP_I32_EQ, 0);
        ebtv(em, OP_IF);
        u32 j = 1;
        for (u32 k = 0; k < nf; k++) {
            Ty *st = tys[k];
            u32 ln;
            (void)lanes_of_ty(em, st, &ln);
            if (st->kind == TY_WEAK) { j += ln; continue; }
            emit_span_field_hash(em, st, a0, lanes, j, acc);
            j += ln;
        }
        e(em, OP_END, 0);
    }
}

void emit_builtin_hash(Em *em, Node *n) {
    Node *recv = n->u.method.recv;
    Ty *t = sem_of(recv) ? sem_of(recv)->ty : NULL;
    if (!t) {
        em->bad = true;
        return;
    }
    switch (t->kind) {
    case TY_I64: case TY_U64:
        e(em, OP_I64_CONST, K_FNV_OFFSET);
        emit_expr(em, recv);
        e(em, OP_CALL, k_ids.fnv_i64);
        return;
    case TY_F64:
        e(em, OP_I64_CONST, K_FNV_OFFSET);
        emit_expr(em, recv);
        e(em, OP_CALL, k_ids.fnv_f64);
        return;
    case TY_F32:
        e(em, OP_I64_CONST, K_FNV_OFFSET);
        emit_expr(em, recv);
        e(em, OP_CALL, k_ids.fnv_f32);
        return;
    case TY_BOOL:
        e(em, OP_I64_CONST, K_FNV_OFFSET);
        emit_expr(em, recv);
        e(em, OP_CALL, k_ids.fnv_bool);
        return;
    case TY_STRING:
        e(em, OP_I64_CONST, K_FNV_OFFSET);
        emit_expr(em, recv);
        e(em, OP_CALL, k_ids.fnv_str);
        return;
    case TY_ARRAY: {
        // W.0.2.3c: park the row, fold the positions (§23)
        u32 ns;
        ValType *ls = lanes_of_ty(em, t, &ns);
        if (!ls) {
            em->bad = true;
            return;
        }
        emit_expr(em, recv);
        u32 b = new_slots_for(em, t);
        for (u32 k2 = ns; k2 > 0; k2--)
            e(em, OP_LOCAL_SET, b + k2 - 1);
        u32 acc = new_slot(em, ty_new(TY_I64));
        e(em, OP_I64_CONST, K_FNV_OFFSET);
        e(em, OP_LOCAL_SET, acc);
        emit_span_field_hash(em, t, b, ls, 0, acc);
        e(em, OP_LOCAL_GET, acc);
        return;
    }
    case TY_APP: {
        if (ty_is_rc(em, t)) {
            Node *d = struct_decl_of(em, t);
            u32 step = d ? hash_step_id(em, d, t) : 0;
            if (!step) {
                diag_err(n->span, "emit: no hash step for '%s'",
                         ty_fmt(t));
                em->bad = true;
                return;
            }
            u32 a = new_slot(em, ty_new(TY_I32));
            emit_expr(em, recv);
            e(em, OP_LOCAL_SET, a);
            e(em, OP_I32_CONST, step);
            e(em, OP_LOCAL_GET, a);
            e(em, OP_CALL, k_ids.hash);
            e(em, OP_LOCAL_GET, a);
            e(em, OP_CALL, k_ids.release);
            return;
        }
        if (enum_decl_of(em, t)) {
            u32 ns;
            ValType *ls = enum_lanes(em, t, &ns);
            if (!ls) {
                em->bad = true;
                return;
            }
            emit_expr(em, recv);
            u32 b = new_slots_for(em, t);
            for (u32 k2 = ns; k2 > 0; k2--)
                e(em, OP_LOCAL_SET, b + k2 - 1);
            u32 acc = new_slot(em, ty_new(TY_I64));
            e(em, OP_I64_CONST, K_FNV_OFFSET);
            e(em, OP_LOCAL_SET, acc);
            emit_enum_span_hash(em, t, b, ls, acc);
            e(em, OP_LOCAL_GET, acc);
            return;
        }
        diag_err(n->span, "emit: cannot hash '%s'", ty_fmt(t));
        em->bad = true;
        return;
    }
    case TY_TUPLE: {
        // W.0.2.3b: fold the parked row's elements in order
        u32 ns;
        ValType *ls = lanes_of_ty(em, t, &ns);
        emit_expr(em, recv);
        u32 b = new_slots_for(em, t);
        for (u32 k2 = ns; k2 > 0; k2--)
            e(em, OP_LOCAL_SET, b + k2 - 1);
        u32 acc = new_slot(em, ty_new(TY_I64));
        e(em, OP_I64_CONST, K_FNV_OFFSET);
        e(em, OP_LOCAL_SET, acc);
        u32 j = 0;
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            Ty *et = t->u.tuple.elems[i];
            u32 ln;
            (void)lanes_of_ty(em, et, &ln);
            emit_span_field_hash(em, et, b, ls, j, acc);
            j += ln;
        }
        e(em, OP_LOCAL_GET, acc);
        return;
    }
    default:
        if (t->kind != TY_I8 && t->kind != TY_I16 && t->kind != TY_I32
            && t->kind != TY_U8 && t->kind != TY_U16
            && t->kind != TY_U32 && t->kind != TY_USIZE) {
            diag_err(n->span, "emit: cannot hash '%s'", ty_fmt(t));
            em->bad = true;
            return;
        }
        e(em, OP_I64_CONST, K_FNV_OFFSET);
        emit_expr(em, recv);
        e(em, OP_CALL, k_ids.fnv_i32);
        return;
    }
}

// ---- step fn + table wiring -----------------------------------------------------------

// emit every eq step then every hash step; ids were assigned by
// emit_cmp_assign_ids (the caller knows the table base).
void emit_cmp_steps(Em *em) {
    Module *saved = em->cur_mod;
    for (usize i = 0; i < ALEN(em->cmp_decls); i++) {
        em->cur_mod = em->cmp_homes[i];
        emit_eq_step(em, em->cmp_decls[i], em->cmp_insts[i]);
    }
    for (usize i = 0; i < ALEN(em->cmp_decls); i++) {
        em->cur_mod = em->cmp_homes[i];
        emit_hash_step(em, em->cmp_decls[i], em->cmp_insts[i]);
    }
    em->cur_mod = saved;
}

// assign table ids for the steps (base = entries that will precede
// them: the walker segment [dummy + walkers + slicebuf + closure
// walkers] plus the closure bodies, when any of those exist)
void emit_cmp_assign_ids(Em *em, u32 base) {
    if (!em->eq_step_of) em->eq_step_of = map_new();
    if (!em->hash_step_of) em->hash_step_of = map_new();
    for (usize i = 0; i < ALEN(em->cmp_decls); i++) {
        Layout *L = layout_for(em, em->cmp_decls[i],
                               em->cmp_insts[i]);
        if (L) map_put(em->eq_step_of, ptr_key(L),
                       (void *)(uintptr_t)(base + (u32)i));
    }
    u32 hbase = base + (u32)ALEN(em->cmp_decls);
    for (usize i = 0; i < ALEN(em->cmp_decls); i++) {
        Layout *L = layout_for(em, em->cmp_decls[i],
                               em->cmp_insts[i]);
        if (L) map_put(em->hash_step_of, ptr_key(L),
                       (void *)(uintptr_t)(hbase + (u32)i));
    }
}
