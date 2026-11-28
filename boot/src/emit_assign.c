// emit_assign.c — the assignment emitters (the 2026-11-28
// file-size cut: emit_stmt.c crossed the 2,000-line cap when the
// I4 discard seat and the P3 borrow elision rode it; this seam
// takes the assign family whole — the target lowerer (lhs load,
// the index/field/deref target walk), the append fast paths and
// the compound-assign lanes, wrapped as emit_assign_stmt for the
// ND_ASSIGN case). Bodies moved VERBATIM (the case indentation
// aside); emit_stmt.c keeps emit_stmt, blocks, walker assignment
// and the per-fn/program emission tail.

#include "emit_i.h"
#include "emit.h"
#include "diag.h"

void emit_store_local(Em *em, u32 base, Ty *ty) {
    // the stack holds slot values in order [v0, v1, ...] — set pops
    // the TOP first, so store the LAST slot first
    int n = slots_of_ty(em, ty);
    for (int k = n - 1; k >= 0; k--) e(em, OP_LOCAL_SET, base + k);
}

// compound assigns read the lhs first: paths and fields ride the
// ordinary expression reader (receiver borrows included)
static void emit_lhs_load(Em *em, Node *lhs) {
    emit_expr(em, lhs);
}

void emit_assign_target(Em *em, Node *lhs) {
    // load address/pair parts and store back — scalars: plain set;
    // pairs: set both slots in reverse (len pushed last)
    // W.R3: a store into a frame-slotted field parks in its temp
    if (lhs->kind == ND_FIELD && lhs->u.field.recv
        && lhs->u.field.recv->kind == ND_PATH
        && ALEN(lhs->u.field.recv->u.path.segs) == 1) {
        FrameSlot *fse = fs_active(em, lhs->u.field.recv->u.path.segs[0]);
        Sem *fs2 = sem_of(lhs);
        if (fse && fs2 && fs2->field) {
            u32 fi = field_index(fse->decl, (Field *)fs2->field);
            if (fi < fse->nfields) {
                emit_store_local(em, fse->temps[fi], fs2->ty);
                return;
            }
        }
    }
    Sem *s = sem_of(lhs);
    if (lhs->kind == ND_PATH) {
        if (s && s->konst && s->konst->kind == ND_STATIC) {
            // S = v: the lanes park, the old string releases, the
            // globals set (scalars: the value converts to the lane)
            Node *d = s->konst;
            void *hit = map_get(em->static_globals, ptr_key(d));
            if (!hit) {
                diag_err(lhs->span, "emit: static '%s' has no storage",
                         sym_str(d->u.konst.name));
                em->bad = true;
                return;
            }
            u32 base = (u32)(uintptr_t)hit - 1;
            Ty *t = s->konst->u.konst.ty;
            if (t && t->kind == TY_STRING) {
                u32 p2 = new_slot(em, ty_new(TY_I32));
                u32 l2 = new_slot(em, ty_new(TY_I32));
                e(em, OP_LOCAL_SET, l2);
                e(em, OP_LOCAL_SET, p2);
                e(em, OP_GLOBAL_GET, base);
                e(em, OP_CALL, k_ids.srelease);   // pool guard inside
                e(em, OP_LOCAL_GET, p2);
                e(em, OP_GLOBAL_SET, base);
                e(em, OP_LOCAL_GET, l2);
                e(em, OP_GLOBAL_SET, base + 1);
            } else {
                ValType lane = lane_of(t);
                if (lane == VT_I64) {
                    e(em, OP_LOCAL_SET, new_slot(em, ty_new(TY_I64)));
                    e(em, OP_LOCAL_GET, em->nlocals_alloc - 1);
                    e(em, OP_GLOBAL_SET, base);
                } else if (lane == VT_F32 || lane == VT_F64) {
                    // the float value flows straight into the lane —
                    // parking it in the default i32 temp mis-typed
                    // every float-static store (type-invalid wasm the
                    // lenient interpreter executed happily)
                    e(em, OP_GLOBAL_SET, base);
                } else {
                    e(em, OP_LOCAL_SET, new_slot(em, ty_new(TY_I32)));
                    e(em, OP_LOCAL_GET, em->nlocals_alloc - 1);
                    e(em, OP_GLOBAL_SET, base);
                }
            }
            return;
        }
        if (!s || !s->loc) return;
        u32 base = slot_of(em, s->loc);
        Ty *ty = s->loc->ty;
        // the old binding's +1 dies (before the new value parks; a
        // self-assign's rhs already hold its own +1, so this is safe)
        emit_value_release(em, ty, base);
        int nsl = slots_of_ty(em, ty);
        for (int k = nsl - 1; k >= 0; k--) e(em, OP_LOCAL_SET, base + k);
        return;
    }
    if (lhs->kind == ND_INDEX) {
        // s[i] = v rides the bounds-checked element store
        emit_index_store_target(em, lhs);
        return;
    }
    if (lhs->kind == ND_FIELD) {
        // p.f = v: the value is on the stack (+1 owned if rc).
        // retain-new-then-release-old per the overwrite law; the
        // field stores through the receiver's reference.
        Sem *fs = sem_of(lhs);
        Ty *ft = fs ? fs->ty : NULL;
        Sem *rs = sem_of(lhs->u.field.recv);
        Node *decl = NULL;
        if (rs && rs->ty && rs->ty->kind == TY_APP) {
            // the annotation's stamp first: a payload type the
            // consumer never imported by name stores fields too
            decl = rs->ty->u.app.decl;
            if (!decl) {
                TypeSym *ts = ck_lookup_type(g_ck, em->cur_mod,
                                             rs->ty->u.app.name);
                decl = ts ? ts->decl : NULL;
            }
        }
        if (!decl || decl->kind != ND_STRUCT || !fs->field) {
            diag_err(lhs->span, "emit: field store without resolution");
            em->bad = true;
            return;
        }
        Layout *L = layout_of(em, decl, fs->home, rs ? rs->ty : NULL);
        if (!L) return;
        u32 fi = field_index(decl, (Field *)fs->field);
        u32 off = L->offs[fi];   // layouts already include the header
        // park the value
        u32 v = new_slots_for(em, ft ? ft : ty_new(TY_I32));
        emit_store_local(em, v, ft ? ft : ty_new(TY_I32));
        // receiver reference
        emit_expr(em, lhs->u.field.recv);
        u32 p = new_slot(em, ty_new(TY_I32));
        e(em, OP_LOCAL_SET, p);
        // managed overwrite: release the old, store the new (the +1
        // ownership moves into the field); fn-typed fields keep the
        // box at the pair's second slot; W.weak cut 1: a weak-typed
        // field's old VIEW dies through wrelease (§1.4 — every
        // destruction of a weak view releases wrc; the view it
        // replaces would else pin a dead block forever)
        if (ft && (ty_is_rc(em, ft) || ty_is_buf(ft)
                   || ft->kind == TY_WEAK)) {
            e(em, OP_LOCAL_GET, p);
            e(em, OP_I32_CONST,
              off + (ft->kind == TY_FN && !ty_is_buf(ft) ? 4 : 0));
            e(em, OP_I32_ADD, 0); e(em, OP_I32_LOAD, 0);
            // a Shared-typed field's old +1 dies atomically (§27-1)
            e(em, OP_CALL, ft->kind == TY_WEAK ? k_ids.wrelease
                     : ty_is_buf(ft) ? k_ids.srelease
                                     : k_drop_of(ft));
        } else if (ty_is_managed_enum(em, ft)) {
            // the S1.3 conversion: the old enum row dies through
            // the tag-dispatched walk (loaded from the field's
            // memory before the new row stores over it)
            e(em, OP_LOCAL_GET, p);
            e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0);
            emit_enum_ref_walk_mem(em, ft, false);
        } else if (ty_agg_managed(em, ft)) {
            // the inline-aggregate conversion: a tuple/array
            // field's old row owns its managed elements' +1s — the
            // memory-flavor walk before the new row stores over it
            e(em, OP_LOCAL_GET, p);
            e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0);
            emit_agg_ref_walk_mem(em, ft, 0, false);
        }
        if (ft && slots_of_ty(em, ft) > 1) {
            emit_row_store(em, p, off, v, ft);
        } else if (ft && ft->kind == TY_F64) {
            // the bit pattern, never a raw f64 through i64.store
            e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0); e(em, OP_LOCAL_GET, v);
            e(em, OP_I64_REINTERPRET_F64, 0);
            e(em, OP_I64_STORE, 0);
        } else if (ft && (ft->kind == TY_I64 || ft->kind == TY_U64)) {
            e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0); e(em, OP_LOCAL_GET, v);
            e(em, OP_I64_STORE, 0);
        } else if (ft && ft->kind == TY_F32) {
            e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0); e(em, OP_LOCAL_GET, v);
            e(em, OP_F32_STORE, 0);
        } else {
            e(em, OP_LOCAL_GET, p); e(em, OP_I32_CONST, off);
            e(em, OP_I32_ADD, 0); e(em, OP_LOCAL_GET, v);
            e(em, OP_I32_STORE, 0);
        }
        // the receiver's +1 was a temporary borrow
        if (rs && rs->ty && ty_is_rc(em, rs->ty)) {
            e(em, OP_LOCAL_GET, p);
            e(em, OP_CALL, k_ids.release);
        }
        return;
    }
    diag_err(lhs->span, "emit: assignment form lands with a later wave");
    em->bad = true;
}

void emit_assign_stmt(Em *em, Node *n) {
    // the append fast paths: `s += e` and the single-tail
    // `s = s + e` (spec §8) write in place through k.append
    {
        Sem *ls = sem_of(n->u.assign.lhs);
        Ty *lty = ls ? ls->ty : NULL;
        bool shape_compound = !n->u.assign.plain
                              && n->u.assign.op == OP_ADD
                              && ty_is_buf(lty);
        bool shape_plain = n->u.assign.plain
                           && n->u.assign.rhs->kind == ND_BINARY
                           && n->u.assign.rhs->u.binary.op == OP_ADD
                           && ty_is_buf(lty);
        if (shape_compound || shape_plain) {
            Local *loc = ls && ls->local ? ls->loc : NULL;
            Node *tail = shape_compound
                         ? n->u.assign.rhs
                         : NULL;
            if (shape_plain) {
                Node *l2 = n->u.assign.rhs->u.binary.l;
                Sem *l2s = l2->kind == ND_PATH ? sem_of(l2) : NULL;
                if (l2s && l2s->local && l2s->loc == loc
                    && ty_is_buf(sem_of(l2)->ty))
                    tail = n->u.assign.rhs->u.binary.r;
            }
            if (loc && tail) {
                emit_append_stmt(em, loc, tail);
                return;
            }
        }
    }
    if (n->u.assign.plain) {
        // D1 §32.1's ASSIGNMENT COERCION: a dyn-typed slot takes
        // a FRESH concrete value through the pair — the check's
        // ck_dyn_coerce registered the (trait, target) row; the
        // let seat's own law at the assignment. The old pair's
        // +1 dies through the target store's ordinary rc
        // overwrite (ty_is_rc counts the kind); a dyn RHS (a
        // rebind between slots) rides the plain +1 read
        Sem *ls0 = sem_of(n->u.assign.lhs);
        Ty *lt0 = ls0 ? ls0->ty : NULL;
        Ty *rt0 = sem_of(n->u.assign.rhs)
                  ? sem_of(n->u.assign.rhs)->ty : NULL;
        if (lt0 && lt0->kind == TY_DYN && rt0
            && rt0->kind == TY_APP) {
            TypeSym *ts0 = ck_lookup_type_emit(g_ck, em->cur_mod,
                                               lt0->u.dyn_.trait_);
            Node *tr0 = ts0 && ts0->decl->kind == ND_TRAIT
                        ? ts0->decl : NULL;
            if (tr0) {
                emit_dyn_pair_materialize(em, n, n->u.assign.rhs,
                                          tr0, rt0);
                emit_assign_target(em, n->u.assign.lhs);
                return;
            }
        }
        emit_expr(em, n->u.assign.rhs);
    } else {
        // compound: lhs = lhs <op> rhs (checker typed both sides)
        Sem *ls = sem_of(n->u.assign.lhs);
        Ty *lty = ls ? ls->ty : NULL;
        ValType lane = lane_of(lty);
        emit_lhs_load(em, n->u.assign.lhs);
        emit_expr(em, n->u.assign.rhs);
        if (ty_is_pair(lty)) {   // buf compound non-ADD: refuse
            diag_err(n->span, "this compound assignment does not "
                     "apply to buffers");
            em->bad = true;
            return;
        }
        bool int_lane = lane == VT_I32 || lane == VT_I64;
        bool uns = ty_is_unsigned(lty);
        if (int_lane && (n->u.assign.op == OP_DIV
                         || n->u.assign.op == OP_MOD)) {
            if (uns) emit_divmod_uns(em, n, n->u.assign.op, lane);
            else emit_divmod(em, n, n->u.assign.op, lane);
        } else {
            if (int_lane && (n->u.assign.op == OP_SHL
                             || n->u.assign.op == OP_SHR)
                && ty_int_bits(lty)) {
                e(em, OP_I32_CONST, ty_int_bits(lty) - 1);
                e(em, OP_I32_AND, 0);
            }
            e(em, bin_wop(n->u.assign.op, lane, uns), 0);
            if (int_lane) emit_narrow_wrap(em, lty);
        }
    }
    emit_assign_target(em, n->u.assign.lhs);
    return;
}
