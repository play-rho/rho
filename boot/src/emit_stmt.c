// emit_stmt.c — the statement and declaration emitters (the
// emit.c split): assignment targets, emit_stmt, blocks, walker
// assignment, and the per-fn/program emission tail. Pure move from
// emit.c — no law changes; the expression engine stays in emit.c.

#include "emit_i.h"
#include "emit.h"
#include "diag.h"

// ---- statements ------------------------------------------------------------------------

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

static void emit_assign_target(Em *em, Node *lhs) {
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

// A self tail call may reuse the frame only when the frame's scope
// exit leaves nothing observable behind. A live `defer` must run in
// unwind order — after the callee returns (syntax §5: defer runs on
// scope exit). Frame reuse would fire it before the callee, so any
// pending defer disables TCO for that return (the call then runs on
// its own frame, defers unwind correctly, and deep recursion meets
// the spec'd stack-overflow panic).
static bool frame_has_pending_defer(Em *em) {
    for (usize i = 0; i < em->nscopes; i++)
        if (ALEN(em->scopes[i].defers)) return true;
    return false;
}

// W.0.2.3b: bind a destructuring pattern's binders out of the parked
// tuple row at base+off — wildcards skip, nested tuples recurse at
// their lane offsets (the match-bind borrow law: lane copies, no
// retains, no scope tracking)
static void tuple_bind_pat(Em *em, Node *p, Ty *t, u32 base,
                           ValType *lanes, u32 off) {
    if (!p || !t || t->kind != TY_TUPLE) return;
    u32 j = off;
    for (usize i = 0; i < ALEN(p->u.elems)
                     && i < ALEN(t->u.tuple.elems); i++) {
        Node *sub = p->u.elems[i];
        Ty *et = t->u.tuple.elems[i];
        u32 ln;
        (void)lanes_of_ty(em, et, &ln);
        if (sub->kind == ND_PAT_BIND) {
            Local *loc = sem_of(sub)->loc;
            if (loc) {
                u32 bn;
                ValType *bl = lanes_of_ty(em, loc->ty, &bn);
                u32 bs = slot_of(em, loc);
                for (u32 k = 0; k < ln && k < bn; k++) {
                    emit_slot_load_conv(em, base + j + k, lanes[j + k],
                                        bl[k]);
                    e(em, OP_LOCAL_SET, bs + k);
                }
            }
        } else if (sub->kind == ND_PAT_TUPLE) {
            tuple_bind_pat(em, sub, et, base, lanes, j);
        }
        j += ln;
    }
}

void emit_stmt(Em *em, Node *n) {
    switch (n->kind) {
    case ND_LET: {
        Sem *s = sem_of(n);
        // W.0.2.3b: the destructuring let — park the initializer's
        // row, copy each binder's element lanes into its slots (the
        // match-bind borrow law: no retains, no scope tracking)
        if (n->u.let_.pat) {
            Ty *t = s ? s->ty : NULL;
            if (!t || t->kind != TY_TUPLE) {
                diag_err(n->span, "emit: destructuring let without a "
                         "tuple type");
                em->bad = true;
                return;
            }
            u32 ns;
            ValType *lanes = lanes_of_ty(em, t, &ns);
            emit_expr(em, n->u.let_.init);
            u32 base = new_slots_for(em, t);
            for (u32 k = ns; k > 0; k--) e(em, OP_LOCAL_SET, base + k - 1);
            u32 off = 0;
            tuple_bind_pat(em, n->u.let_.pat, t, base, lanes, off);
            return;
        }
        // W.R3: the frame-slot path — each field parks in its own
        // temp, the aggregate never allocates (the checker proved
        // every later use is a field read/store)
        if (n->no_alloc && n->u.let_.init
            && n->u.let_.init->kind == ND_STRUCT_LIT) {
            Sem *is = sem_of(n->u.let_.init);
            Node *decl = is ? is->item : NULL;
            Layout *L = decl && decl->kind == ND_STRUCT
                            ? layout_of(em, decl, is->home, is->ty) : NULL;
            if (decl && decl->kind == ND_STRUCT && L) {
                FrameSlot ent;
                memset(&ent, 0, sizeof ent);
                ent.name = n->u.let_.name;
                ent.decl = decl;
                usize nf = ALEN(decl->u.struct_.fields);
                for (usize i = 0; i < nf; i++) {
                    Field *hit = &decl->u.struct_.fields[i];
                    u32 fi = field_index(decl, hit);
                    Ty *hty = L->ftys ? L->ftys[fi] : hit->ty;
                    Node *val = NULL;
                    for (usize k = 0; k < ALEN(n->u.let_.init->u.agg.fvals); k++)
                        if (sym_eq(n->u.let_.init->u.agg.fnames[k], hit->name)) {
                            val = n->u.let_.init->u.agg.fvals[k];
                            break;
                        }
                    u32 t = new_slot(em, hty);
                    if (val) {
                        emit_expr(em, val);
                        emit_store_local(em, t, hty);
                    }
                    ent.temps[fi] = t;
                }
                ent.nfields = nf;
                APUSH(em->fs, ent);
                // the live count tracks the array (blocks restore it)
                em->nfs = (u32)ALEN(em->fs);
                return;
            }
        }
        // THE FROZEN-LITERAL WIDTH BRIDGE (the ring's wasm-mirror
        // find): an open bare-literal let FROZEN to a wide integer
        // at a demand site keeps its literal's default-i32 sem —
        // the freeze deliberately retypes only the local, the let,
        // and the demand operand, because the range-bounds law
        // reads the init literal's sem as the bound's own-width
        // evidence (0usize..5 refuses through it). The emitter
        // bridges the const to the SLOT's lane post-check, so a
        // frozen i64/u64 binding never takes an i32.const into
        // its i64 slot (an invalid module under a strict engine
        // the lenient interpreter ran anyway; macho_static's
        // compiled body was the first catch)
        {
            Local *l0 = s ? s->loc : NULL;
            Node *ini = n->u.let_.init;
            if (l0 && ini && (lane_of(l0->ty) == VT_I64)) {
                Node *lit = ini;
                if (ini->kind == ND_UNARY) lit = ini->u.unary.opnd;
                if (lit && lit->kind == ND_INT) {
                    Sem *ls = sem_of(lit);
                    if (!ls || lane_of(ls->ty) != VT_I64) {
                        if (ls) ls->ty = l0->ty;
                        Sem *us = ini->kind == ND_UNARY ? sem_of(ini) : NULL;
                        if (us) us->ty = l0->ty;
                    }
                }
            }
        }
        {
            Ty *ann0 = n->u.let_.ty;
            Local *loc0 = s ? s->loc : NULL;
            if (ann0 && ann0->kind == TY_DYN && loc0) {
                TypeSym *ts0 = ck_lookup_type_emit(g_ck, em->cur_mod,
                                                   ann0->u.dyn_.trait_);
                Node *tr0 = ts0 && ts0->decl->kind == ND_TRAIT
                            ? ts0->decl : NULL;
                Ty *tg0 = sem_of(n->u.let_.init)
                          ? sem_of(n->u.let_.init)->ty : NULL;
                if (!tr0 || !tg0) {
                    diag_err(n->span,
                             "emit: the dyn pair needs the trait and "
                             "the concrete target (type-system §32.1)");
                    em->bad = true;
                    return;
                }
                if (tg0->kind == TY_DYN) {
                    // the rebind, on the container cut's law: a dyn
                    // binding read owns +1 (ty_is_rc counts the kind
                    // now), so the ORDINARY let path below IS the
                    // rebind — emit_expr retains, the store binds,
                    // the scope's death releases. The check already
                    // proved the traits equal (ty_eq passed
                    // uncoerced)
                } else if (tg0->kind != TY_APP) {
                    diag_err(n->span,
                             "emit: the dyn pair needs the trait and "
                             "the concrete target (type-system §32.1)");
                    em->bad = true;
                    return;
                } else {
                    emit_dyn_pair_materialize(em, n, n->u.let_.init,
                                              tr0, tg0);
                    u32 base0 = slot_of(em, loc0);
                    e(em, OP_LOCAL_SET, base0);
                    scope_track(em, loc0, base0, true);
                    return;
                }
            }
        }
        emit_expr(em, n->u.let_.init);   // +1 owned if rc
        // bind the checker's Local to a fresh slot and store
        Local *loc = s ? s->loc : NULL;
        if (!loc) {
            diag_err(n->span, "emit: let without a bound local");
            em->bad = true;
            return;
        }
        u32 base = slot_of(em, loc);
        emit_store_local(em, base, loc->ty);
        scope_track(em, loc, base, ty_is_rc(em, loc->ty));
        return;
    }
    case ND_ASSIGN: {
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
    case ND_RETURN: {
        // self tail call (TCO): park the args, unwind, rebind the
        // params, branch to the fn's loop head — the call consumes
        // no stack (spec: the loop idiom is O(1) frames). Only when
        // no `defer` is live: frame reuse would reorder it.
        // W.0.2.3i3: a 'become' takes the same path WITHOUT the
        // defer guard — §28.1-4 makes the death path (defers
        // first) run before the jump the law's own order — and
        // refuses cross-function callees at emission (the wasm
        // tail-call proposal is a registered follow-up; the
        // checker accepted the shape so libraries can carry it).
        bool become_self = n->is_become
                           && n->u.expr1 && n->u.expr1->kind == ND_CALL
                           && sem_of(n->u.expr1)->fn == em->cur_fn;
        if (n->is_become && !become_self) {
            diag_err(n->span, "emit: 'become' across functions rides "
                     "the wasm tail-call proposal (a registered "
                     "follow-up); self-recursion only in this cut");
            em->bad = true;
            return;
        }
        if ((become_self
             || (n->u.expr1 && n->u.expr1->kind == ND_CALL
                 && sem_of(n->u.expr1) && sem_of(n->u.expr1)->fn
                 && sem_of(n->u.expr1)->fn == em->cur_fn
                 && !frame_has_pending_defer(em))) && n->u.expr1) {
            Node *call = n->u.expr1;
            usize na = ALEN(call->u.call.args);
            u32 *ab = NULL;
            for (usize i = 0; i < na; i++) {
                Ty *at = sem_of(call->u.call.args[i])
                         ? sem_of(call->u.call.args[i])->ty : NULL;
                emit_expr(em, call->u.call.args[i]);   // +1 moved in
                u32 b = new_slots_for(em, at);
                emit_store_local(em, b, at);
                u32 bb = b;
                APUSH(ab, bb);
            }
            emit_cleanup(em, 0);   // releases the old params
            // rebind: param slot regions in order
            extern Local **ck_param_locals_of(Node *fn);
            Local **tpl = ck_param_locals_of(em->cur_fn);
            u32 pslot = 0;
            for (usize i = 0; i < ALEN(em->cur_fn->u.fn.params); i++) {
                Ty *pt = em->cur_fn->u.fn.params[i].ty;
                if (!pt && tpl && ALEN(tpl) > i && tpl[i])
                    pt = tpl[i]->ty;   // defect 106: bare self
                if (em->cur_fn->u.fn.params[i].variadic
                    && i + 1 == ALEN(em->cur_fn->u.fn.params)) {
                    pslot += 2;
                    continue;
                }
                u32 ln;
                (void)lanes_of_ty(em, pt, &ln);
                if (i < na) {
                    for (u32 k = 0; k < ln; k++) {
                        e(em, OP_LOCAL_GET, ab[i] + k);
                        e(em, OP_LOCAL_SET, pslot + k);
                    }
                }
                pslot += ln;
            }
            e(em, OP_BR, em->nframes - 1);   // the TCO loop (frame 0)
            return;
        }
        if (n->u.expr1) emit_expr(em, n->u.expr1);   // +1 if rc, moved out
        // unwind every scope: defers LIFO + rc releases, innermost
        // first (the return value rides the value stack untouched)
        emit_cleanup(em, 0);
        e(em, OP_RETURN, 0);
        return;
    }
    case ND_EXPR_STMT:
        emit_expr(em, n->u.expr1);
        // value discarded: drop per value width; managed release
        emit_discard_value(em, sem_of(n->u.expr1)
                                  ? sem_of(n->u.expr1)->ty : NULL);
        return;
    case ND_IF: {
        // comptime pruning rides the checker's liveness mark
        Sem *s = sem_of(n);
        if (s && s->comptime_live == 1) {
            emit_block_void(em, n->u.if_.then_blk);
            return;
        }
        if (s && s->comptime_live == -1) {
            if (n->u.if_.else_blk) {
                if (n->u.if_.else_blk->kind == ND_IF) emit_stmt(em, n->u.if_.else_blk);
                else emit_block_void(em, n->u.if_.else_blk);
            }
            return;
        }
        emit_expr(em, n->u.if_.cond);
        ebtv(em, OP_IF);   // statement position: void blocks
        frame_open(em, 2, SYM_NONE);
        emit_block_void(em, n->u.if_.then_blk);
        if (n->u.if_.else_blk) {
            e(em, OP_ELSE, 0);
            if (n->u.if_.else_blk->kind == ND_IF) emit_stmt(em, n->u.if_.else_blk);
            else emit_block_void(em, n->u.if_.else_blk);
        }
        e(em, OP_END, 0);
        frame_close(em);
        return;
    }
    case ND_WHILE:
        emit_while(em, n);
        return;
    case ND_LOOP:
        emit_loop(em, n);
        return;
    case ND_BREAK: {
        Frame *tf = target_frame(em, n->u.label);
        if (tf) emit_cleanup(em, tf->scope_base);
        u32 d = break_depth(em, n->u.label);
        if (d) e(em, OP_BR, d);
        return;
    }
    case ND_CONTINUE: {
        Frame *tf = target_frame(em, n->u.label);
        if (tf) emit_cleanup(em, tf->scope_base);
        u32 d = continue_depth(em, n->u.label);
        if (d) e(em, OP_BR, d);
        return;
    }
    case ND_BLOCK:
        emit_block_void(em, n);
        return;
    case ND_UNSAFE:
        // W.R11: the window emits as its body — the gate is a
        // compile-time law, not a runtime one
        emit_block_void(em, n->u.expr1);
        return;
    case ND_MATCH:
        emit_match(em, n, false);
        return;
    case ND_DEFER:
        // runs at scope exit, LIFO (emit_cleanup)
        scope_defer(em, n);
        return;
    default:
        diag_err(n->span, "emit: statement form lands with a later wave");
        em->bad = true;
        return;
    }
}

void emit_block_res(Em *em, Node *b, u32 res, Ty *res_ty) {
    usize mark = em->nscopes;
    usize fsmark = em->nfs;   // W.R3: frame-slot bindings unwind here
    scope_push(em);
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++)
        emit_stmt(em, b->u.block.stmts[i]);
    if (b->u.block.tail) {
        emit_expr(em, b->u.block.tail);
        if (res != EM_NO_RES) emit_store_local(em, res, res_ty);
    }
    // tail values sit below the cleanup traffic — net stack zero
    emit_cleanup(em, mark);
    em->nscopes = mark;
    em->nfs = fsmark;
}

// a block in statement position (if branches, loop bodies, bare
// block statements, void match arms): the tail's VALUE dies here.
// emit_block_res with NO_RES leaves it for the caller's context —
// right when the context consumes it (expression blocks), wrong in
// void contexts, where it rode the stack out of the branch and
// failed wasm-validation (the if_tail_discard suite).
void emit_block_void(Em *em, Node *b) {
    usize mark = em->nscopes;
    usize fsmark = em->nfs;   // W.R3: frame-slot bindings unwind here
    scope_push(em);
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++)
        emit_stmt(em, b->u.block.stmts[i]);
    if (b->u.block.tail) {
        emit_expr(em, b->u.block.tail);
        emit_discard_value(em, sem_of(b->u.block.tail)
                                  ? sem_of(b->u.block.tail)->ty : NULL);
    }
    emit_cleanup(em, mark);
    em->nscopes = mark;
    em->nfs = fsmark;
}

// ---- functions -----------------------------------------------------------------------------

// walker ids for a struct decl: the decl itself when non-generic
// (or generic with no recorded instances — never allocated, but a
// bare decl layout keeps map lookups total), plus one per recorded
// instance of a generic decl
static void assign_walkers(Em *em, Node *d, Module *home) {
    if (d->u.struct_.gparams && ALEN(d->u.struct_.gparams)) {
        InstList *il = g_ck ? ck_struct_insts_of(g_ck, d) : NULL;
        if (il)
            for (usize i = 0; i < ALEN(il->items); i++) {
                Ty *inst = ty_app(d->u.struct_.name, il->items[i].args);
                Layout *L = layout_of(em, d, home, inst);
                if (L && L->walker) {
                    L->walker = (u32)ALEN(em->walkers) + 1;
                    APUSH(em->walkers, L);
                }
            }
        return;
    }
    Layout *L = layout_of(em, d, home, NULL);
    if (L && L->walker) {
        L->walker = (u32)ALEN(em->walkers) + 1;
        APUSH(em->walkers, L);
    }
}

static u32 emit_fn(Em *em, Node *fn) {
    WType t;
    memset(&t, 0, sizeof t);
    ValType *ps = NULL, *rs = NULL;
    // defect 106: a bare-self receiver's node type stays NULL (the
    // checker resolves it into the param LOCAL, never onto the
    // node — the pin-the-node law stops short of dump-visible
    // stamps); the emitter reads the resolved type from the local
    // so the receiver rides the counting law like any param
    extern Local **ck_param_locals_of(Node *fn);
    Local **pl106 = ck_param_locals_of(fn);
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        Ty *pt = fn->u.fn.params[i].ty;
        if (!pt && pl106 && ALEN(pl106) > i && pl106[i]) {
            // defect 106: the checker's resolved type (a variadic
            // rest local already rides its slice type)
            pt = pl106[i]->ty;
        } else if (fn->u.fn.params[i].variadic
                   && i + 1 == ALEN(fn->u.fn.params)) {
            pt = ty_slice(pt);   // the rest rides as a (ptr, len) pair
        }
        u32 ln;
        ValType *ls = lanes_of_ty(em, pt, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(ps, ls[k]);
    }
    Ty *ret = fn->u.fn.ret;
    if (ret && ret->kind != TY_UNIT) {
        u32 ln;
        ValType *ls = lanes_of_ty(em, ret, &ln);
        for (u32 k = 0; k < ln; k++) APUSH(rs, ls[k]);
    }
    t.params = ps;
    t.results = rs;
    APUSH(em->m->types, t);

    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = ALEN(em->m->types) - 1;
    wf.name = fn_display_name(fn);
    // pub top-level user fns (not the prelude's): the lib symbol
    // surface — the name section keeps exactly these (spec §7)
    wf.pub_name = fn->pub && !fn->u.fn.owner.id
                  && em->cur_mod && g_ck
                  && em->cur_mod != g_ck->prelude;
    // the pre-pass reserved user-fn indexes (forward calls resolve
    // before bodies emit); everything else — closures, walkers —
    // takes the next array position
    void *reserved = map_get(em->fn_idx, ptr_key(fn));
    wf.idx = reserved
        ? (u32)(uintptr_t)reserved
        : (u32)ALEN(em->m->imports) + (u32)ALEN(em->m->funcs);
    wf.code = NULL;
    wf.locals = NULL;

    // fresh emission state; params pre-bind to their slots
    em->code = NULL;
    em->locals = NULL;
    em->nlocals_alloc = 0;
    em->nframes = 0;
    em->nscopes = 0;
    if (em->slots) map_put(em->slots, "#next", NULL);
    em->slots = map_new();
    // register BEFORE the body: recursive calls resolve to this same
    // index while the body is in flight
    APUSH(em->m->funcs, wf);
    map_put(em->fn_idx, ptr_key(fn), (void *)(uintptr_t)wf.idx);
    // the parameter scope: callee-owned copies (arg reads moved
    // their +1 in), released at every exit
    scope_push(em);
    Local **pl = pl106;
    u32 pslot = 0;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        Ty *pt = fn->u.fn.params[i].ty;
        if (!pt && pl && ALEN(pl) > i && pl[i]) {
            pt = pl[i]->ty;   // defect 106: the bare-self receiver
        } else if (fn->u.fn.params[i].variadic
                   && i + 1 == ALEN(fn->u.fn.params)) {
            pt = ty_slice(pt);
        }
        if (pl && ALEN(pl) > i && pl[i]) {
            map_put(em->slots, ptr_key(pl[i]),
                    (void *)(uintptr_t)(pslot + 1));
            scope_track(em, pl[i], pslot,
                        ty_is_rc(em, pt) || ty_is_buf(pt));
        }
        // THE PARAM-LANE LAW (the for_over_container validate find,
        // session 154): the slot layout counts the param's LANES,
        // never slots_of_ty — a UNIT-typed param (HashSet's inner
        // Map[T, Unit] marker) rides NO lane in the signature (B3)
        // and must ride none in the layout either; slots_of_ty's
        // 1-shifted every later slot index past the signature's
        // space — an invalid module (local index out of range by
        // exactly one) the lenient interpreter ran green. The
        // closure walk already counted lanes; the type walk above
        // always did
        u32 pln;
        (void)lanes_of_ty(em, pt, &pln);
        pslot += pln;
    }
    em->nlocals_alloc = pslot;

    // the TCO loop: a self tail call in return position rebinds the
    // params and branches here (a bare fall-through exits normally)
    Node *saved_fn = em->cur_fn;
    em->cur_fn = fn;
    ebtv(em, OP_LOOP);
    frame_open(em, 1, SYM_NONE);
    emit_block_res(em, fn->u.fn.body, EM_NO_RES, NULL);
    // The body's normal completion (block-tail law, §17): a value fn
    // returns its tail expression; a unit fn discards a non-unit tail
    // and falls off; a body that always returns or diverges leaves
    // nothing here. (An earlier cut assumed value fns never fell
    // through — false once blocks gained tail values, so the tail
    // value sat on the void loop's stack as invalid wasm.)
    Node *tail = fn->u.fn.body->kind == ND_BLOCK
                 ? fn->u.fn.body->u.block.tail : NULL;
    bool value_fn = fn->u.fn.ret && fn->u.fn.ret->kind != TY_UNIT;
    bool tail_yields = tail && !sem_of(tail)->diverges;
    // fallthrough exit: param releases (body scopes already cleaned)
    emit_cleanup(em, 0);
    if (value_fn && tail_yields)
        e(em, OP_RETURN, 0);              // the tail IS the result
    else if (!value_fn && tail_yields)
        emit_discard_value(em, sem_of(tail)->ty);
    em->nscopes = 0;
    frame_close(em);
    e(em, OP_END, 0);
    em->cur_fn = saved_fn;
    // the fall-through past the TCO loop: unit fns just end; a value
    // fn that reached here returned above, so this is unreachable
    if (value_fn)
        e(em, OP_UNREACHABLE, 0);
    e(em, OP_END, 0);
    em->m->funcs[wf.idx - ALEN(em->m->imports)].code = em->code;
    em->m->funcs[wf.idx - ALEN(em->m->imports)].locals = em->locals;
    return wf.idx;
}

// ---- the program ------------------------------------------------------------------------------

// W.0.2.3h h4 (§27-6): does this fn's body call thread_spawn?
// The spawn import pre-pass walks every emitted fn's tree (the
// anchor name matches the prelude's; the checker resolved every
// callee, so the name alone cannot alias a user fn — a user fn
// with this name would have shadowed... no: the prelude's status
// law refuses the shadow, so the name IS the anchor)
static bool spawn_walk_expr(Node *n);

static bool spawn_walk_stmt(Node *n) {
    if (!n) return false;
    switch (n->kind) {
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            if (spawn_walk_stmt(n->u.block.stmts[i])) return true;
        return spawn_walk_expr(n->u.block.tail);
    case ND_LET: return spawn_walk_expr(n->u.let_.init);
    case ND_ASSIGN:
        if (n->u.assign.lhs)
            switch (n->u.assign.lhs->kind) {
            case ND_INDEX:
                if (spawn_walk_expr(n->u.assign.lhs->u.index.recv))
                    return true;
                if (spawn_walk_expr(n->u.assign.lhs->u.index.idx))
                    return true;
                break;
            case ND_FIELD:
                if (spawn_walk_expr(n->u.assign.lhs->u.field.recv))
                    return true;
                break;
            default: break;
            }
        return spawn_walk_expr(n->u.assign.rhs);
    case ND_EXPR_STMT: case ND_RETURN: case ND_DEFER:
        return spawn_walk_expr(n->u.expr1);
    case ND_IF: {
        // the comptime-dead branch never emits: no import rides it
        Sem *cs = sem_of(n);
        if (cs && cs->comptime_live == 1)
            return spawn_walk_stmt(n->u.if_.then_blk);
        if (cs && cs->comptime_live == -1)
            return n->u.if_.else_blk
                   ? spawn_walk_stmt(n->u.if_.else_blk) : false;
        return spawn_walk_expr(n->u.if_.cond)
               || spawn_walk_stmt(n->u.if_.then_blk)
               || spawn_walk_stmt(n->u.if_.else_blk);
    }
    case ND_WHILE: case ND_LOOP:
        return spawn_walk_expr(n->u.loop_.cond)
               || spawn_walk_stmt(n->u.loop_.body);
    case ND_MATCH:
        if (spawn_walk_expr(n->u.match_.scrutinee)) return true;
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            if (spawn_walk_expr(n->u.match_.arms[i]->u.arm.guard))
                return true;
            if (spawn_walk_stmt(n->u.match_.arms[i]->u.arm.body))
                return true;
        }
        return false;
    default: return spawn_walk_expr(n);
    }
}

static bool spawn_walk_expr(Node *n) {
    if (!n) return false;
    switch (n->kind) {
    case ND_CALL: {
        Node *c = n->u.call.callee;
        if (c && c->kind == ND_PATH && ALEN(c->u.path.segs) == 1
            && sym_eq(c->u.path.segs[0], intern("thread_spawn")))
            return true;
        if (c && c->kind == ND_PATH) {
            Sem *cs = sem_of(c);
            if (cs && cs->fn
                && sym_eq(cs->fn->u.fn.name, intern("thread_spawn")))
                return true;
        } else if (spawn_walk_expr(c)) return true;
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            if (spawn_walk_expr(n->u.call.args[i])) return true;
        return false;
    }
    case ND_METHOD:
        if (spawn_walk_expr(n->u.method.recv)) return true;
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            if (spawn_walk_expr(n->u.method.args[i])) return true;
        return false;
    case ND_CLOSURE: return spawn_walk_stmt(n->u.fn.body);
    case ND_BINARY:
        return spawn_walk_expr(n->u.binary.l)
               || spawn_walk_expr(n->u.binary.r);
    case ND_UNARY: return spawn_walk_expr(n->u.unary.opnd);
    case ND_FIELD: return spawn_walk_expr(n->u.field.recv);
    case ND_INDEX:
        return spawn_walk_expr(n->u.index.recv)
               || spawn_walk_expr(n->u.index.idx);
    case ND_SLICE:
        return spawn_walk_expr(n->u.range.recv)
               || spawn_walk_expr(n->u.range.lo)
               || spawn_walk_expr(n->u.range.hi);
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            if (spawn_walk_expr(n->u.elems[i])) return true;
        return false;
    case ND_STRUCT_LIT:
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++)
            if (spawn_walk_expr(n->u.agg.fvals[i])) return true;
        return false;
    case ND_MAKE:
        if (spawn_walk_expr(n->u.make.count)) return true;
        if (n->u.make.fill) return spawn_walk_expr(n->u.make.fill);
        return false;
    case ND_Q: case ND_AS: case ND_PANIC:
        if (spawn_walk_expr(n->u.expr1)) return true;
        return n->kind == ND_AS ? spawn_walk_expr(n->u.as_.expr) : false;
    default: return false;
    }
}

static bool fn_uses_thread_spawn(Node *fn) {
    return spawn_walk_stmt(fn->u.fn.body);
}

WModule *emit_program(ModGraph *g) {
    return emit_program_with_entry(g, NULL);
}

// `entry` (the test verb, B8.2): a checked unit fn — the test
// wrapper — that becomes _start's callee instead of main. main (if
// present) still emits (a test may call it); nothing else differs.
WModule *emit_program_with_entry(ModGraph *g, Node *entry) {
    Em em;
    memset(&em, 0, sizeof em);
    em.g = g;
    em.m = wmod_new();
    em.fn_idx = map_new();
    em.anchors = map_new();
    em.layouts = map_new();
    em.elayouts = map_new();
    em.elayouts_inflight = map_new();
    em.closure_idx = map_new();
    em.closure_walker = map_new();
    em.closure_fnidx = map_new();
    em.fnref_slot = map_new();
    em.fnref_fnidx = map_new();
    em.fnrefs = NULL;
    em.nfnrefs = 0;
    em.pool_by_key = map_new();
    em.static_globals = map_new();

    // walker pre-pass: every struct in prelude-then-BFS module order
    // with rc fields gets the next walker id (0 = none). Generic
    // structs walk per REGISTERED INSTANCE — instances size and
    // release differently (layout_of keys them apart).
    Module *pre = g_ck ? g_ck->prelude : NULL;
    if (pre) {
        em.cur_mod = pre;
        for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
            Node *d = pre->pf->decls[di];
            if (d->kind != ND_STRUCT) continue;
            assign_walkers(&em, d, pre);
        }
    }
    for (usize mi = 0; mi < ALEN(g->modules); mi++) {
        Module *mod = g->modules[mi];
        em.cur_mod = mod;
        for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
            Node *d = mod->pf->decls[di];
            if (d->kind != ND_STRUCT) continue;
            assign_walkers(&em, d, mod);
        }
    }
    em.cur_mod = NULL;

    // closure pre-scan (B7.4): collect closures in emission order,
    // then assign walker ids (after the struct walkers) and table
    // slots (after the walker region)
    {
        em.closures = NULL;
        em.fnrefs = NULL;
        {
            Node *nil = NULL;
            for (usize i = 0; i < 512; i++) APUSH(em.closures, nil);
            for (usize i = 0; i < 512; i++) APUSH(em.fnrefs, nil);
        }
        em.nclosures = 0;
        em.nfnrefs = 0;
        if (pre) {
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind != ND_FN) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                if (d->u.fn.owner.id) continue;
                usize np = ALEN(d->u.fn.params);
                if (np > 0 && d->u.fn.params[np - 1].variadic
                    && sym_eq(d->u.fn.name, intern("printf"))) continue;
                if (np > 0 && d->u.fn.params[np - 1].variadic
                    && sym_eq(d->u.fn.name, intern("eprintf"))) continue;
                if (np > 0 && d->u.fn.params[np - 1].variadic
                    && sym_eq(d->u.fn.name, intern("format"))) continue;
                if (sym_eq(d->u.fn.name, intern("io_read"))
                    || sym_eq(d->u.fn.name, intern("io_write"))
                    || sym_eq(d->u.fn.name, intern("io_open"))
                    || sym_eq(d->u.fn.name, intern("io_close"))
                    || sym_eq(d->u.fn.name, intern("str_ptr"))
                    || sym_eq(d->u.fn.name, intern("slice_ptr"))
                    || sym_eq(d->u.fn.name, intern("str_from_bytes"))
                    // W.0.2.3h h4: the spawn anchors desugar at
                    // their call sites (§27-6)
                    || sym_eq(d->u.fn.name, intern("thread_spawn"))
                    || sym_eq(d->u.fn.name, intern("thread_join"))) continue;
                emit_closure_scan_into(&em, d);
            }
        }
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind != ND_FN) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                if (d->u.fn.owner.id) continue;
                if (sym_eq(d->u.fn.name, intern("main"))) continue;
                emit_closure_scan_into(&em, d);
            }
        }
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind == ND_IMPL) {
                    for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                        Node *m = d->u.impl_.methods[k];
                        if (m->kind == ND_TYPE_SEAT) continue;   // 2a: pins emit nothing
                        if (ALEN(m->u.fn.gparams)) continue;
                        emit_closure_scan_into(&em, m);
                    }
                    continue;
                }
                if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                emit_closure_scan_into(&em, d);
            }
        }
        if (pre) {
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                emit_closure_scan_into(&em, d);
            }
        }
        Node *main_fn2 = NULL;
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind == ND_FN && !d->u.fn.owner.id
                    && sym_eq(d->u.fn.name, intern("main")))
                    main_fn2 = d;
            }
        }
        if (main_fn2) emit_closure_scan_into(&em, main_fn2);
        if (entry) emit_closure_scan_into(&em, entry);
        // monomorphized generic fns (B7.5): their closures join the
        // same region, in instantiation order
        {
            Node **iclones;
            Module **ictxs;
            Module **ihomes;
            usize ninst = ck_inst_list(&iclones, &ictxs, &ihomes);
            for (usize i = 0; i < ninst; i++) {
                em.cur_mod = ictxs[i];
                g_ck->alt_home = ihomes[i];
                emit_closure_scan_into(&em, iclones[i]);
                g_ck->alt_home = NULL;
            }
        }
        emit_closure_prescan(&em);
    }

    // W.0.2.3g: the walker count is final here — the vtable
    // records region sizes the pool's base (the statics walk
    // below pools string constants, so this MUST precede it)
    em.pool_base = K_POOL_BASE_OF((u32)ALEN(em.walkers)
                                  + (u32)em.nclosure_walkers);

    // statics (B7.6): module state as mutable globals with
    // comptime-folded initializers (module privacy held at check)
    {
        Module *pre2 = g_ck ? g_ck->prelude : NULL;
        if (pre2)
            for (usize di = 0; di < ALEN(pre2->pf->decls); di++) {
                Node *d = pre2->pf->decls[di];
                if (d->kind != ND_STATIC) continue;
                if (!emit_static_global(&em, d, pre2)) return NULL;
            }
        for (usize mi = 0; mi < ALEN(g->modules); mi++)
            for (usize di = 0; di < ALEN(g->modules[mi]->pf->decls); di++) {
                Node *d = g->modules[mi]->pf->decls[di];
                if (d->kind != ND_STATIC) continue;
                if (!emit_static_global(&em, d, g->modules[mi]))
                    return NULL;
            }
    }

    // comparison steps (B7.5): the step set in deterministic order.
    // Table ids are assigned NOW — the base is fully determined by
    // the walker segment (dummy + walkers + slicebuf + closure
    // walkers) plus the closure bodies — because == sites resolve
    // their step ids while user fns emit, long before the segments
    // are appended.
    emit_cmp_prescan(&em);
    {
        // the eq/hash base must count the table EXACTLY as the
        // segments emit it: dummy + struct walkers + the whole
        // post-struct walker family (slicebuf + slice-elem walkers
        // + closure walkers — nclosure_walkers already includes
        // all of those, so nslice_walkers must NOT be added again:
        // double-counting shifted every step id right, defect 39)
        // + closure body slots + fnref trampolines
        u32 tbl = 0;
        if (ALEN(em.walkers) || em.nclosure_walkers || em.nclosures
            || em.nslice_walkers || em.ndyn_pair_fns)
            tbl = 1 + (u32)ALEN(em.walkers)
                  + (u32)em.nclosure_walkers
                  + (u32)em.nclosures + (u32)em.nfnrefs
                  + (u32)em.ndyn_pair_fns;
        emit_cmp_assign_ids(&em, tbl);
    }

    // W.R10: user host imports claim their func indices FIRST —
    // appended to the import section before any fn reserves, so
    // every later index accounts for them (the index law:
    // ALEN(imports) + ALEN(funcs) at append time)
    for (usize mi = 0; mi < ALEN(g->modules); mi++) {
        Module *mod = g->modules[mi];
        if (!mod->pf) continue;
        for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
            Node *d = mod->pf->decls[di];
            if (d->kind != ND_EXTERN || !d->u.konst.ext_mod) continue;
            // D2b: module "C" is the native FFI lane's selector —
            // boot's only backend is wasm, and the wasm road's
            // two-segment extern names a wasm module; a module
            // literally named "C" is never one
            if (strcmp(d->u.konst.ext_mod, "C") == 0) {
                diag_err(d->span, "extern \"C\" is the native FFI lane "
                         "(D2b) — the wasm road's two-segment extern names "
                         "a wasm module");
                em.bad = true;
                continue;
            }
            if (map_get(em.fn_idx, ptr_key(d))) continue;
            Ty *ct = d->u.konst.ty;
            // the FFI lane law (spec.md §1.6): every boundary
            // seat lowers to EXACTLY ONE lane — the checker's
            // kind pass refuses tuple/fn/weak; this walk is the
            // multi-lane backstop (a payload enum's tag+row or a
            // wide row must not silently drop its tail lanes).
            // string/[]T cross as the block POINTER (one seat;
            // len/cap readable through the published header)
            for (usize pi = 0; pi < ALEN(ct->u.fn.params); pi++) {
                Ty *pt = ct->u.fn.params[pi];
                u32 pln = 1;
                if (pt->kind != TY_STRING && pt->kind != TY_SLICE)
                    (void)lanes_of_ty(&em, pt, &pln);
                if (pln != 1) {
                    diag_err(d->span, "the FFI whitelist: extern '%s' "
                             "argument %zu lowers to %u lanes — one "
                             "lane per boundary seat (pass a pointer "
                             "or split the scalars)",
                             sym_str(d->u.konst.name), pi + 1, pln);
                    em.bad = true;
                }
            }
            if (ct->u.fn.ret && ct->u.fn.ret->kind != TY_UNIT) {
                Ty *rt = ct->u.fn.ret;
                u32 rln = 1;
                if (rt->kind != TY_STRING && rt->kind != TY_SLICE)
                    (void)lanes_of_ty(&em, rt, &rln);
                if (rln != 1) {
                    diag_err(d->span, "the FFI whitelist: extern '%s' "
                             "result lowers to %u lanes — no sret "
                             "lowering exists; return one lane",
                             sym_str(d->u.konst.name), rln);
                    em.bad = true;
                }
            }
            WType wt;
            memset(&wt, 0, sizeof wt);
            ValType *ps = NULL;
            for (usize pi = 0; pi < ALEN(ct->u.fn.params); pi++) {
                Ty *pt = ct->u.fn.params[pi];
                ValType v = pt->kind == TY_I64 || pt->kind == TY_U64
                                ? VT_I64
                            : pt->kind == TY_F32 ? VT_F32
                            : pt->kind == TY_F64 ? VT_F64
                                                 : VT_I32;
                APUSH(ps, v);
            }
            ValType *rs = NULL;
            if (ct->u.fn.ret && ct->u.fn.ret->kind != TY_UNIT) {
                Ty *rt = ct->u.fn.ret;
                ValType v = rt->kind == TY_I64 || rt->kind == TY_U64
                                ? VT_I64
                            : rt->kind == TY_F32 ? VT_F32
                            : rt->kind == TY_F64 ? VT_F64
                                                 : VT_I32;
                APUSH(rs, v);
            }
            wt.params = ps;
            wt.results = rs;
            // the import row rides the CALL, not the decl: an
            // extern declared for its check-time seats (the §31.4
            // crossing pins) but never called once imported with
            // its raw declared type — a strict host (wasmtime)
            // refuses the whole artifact at load, where the self
            // road emits imports for called externs only. The
            // whitelist backstop above still walks every decl.
            if (!d->u.konst.ext_called) continue;
            u32 tidx = (u32)ALEN(em.m->types);
            APUSH(em.m->types, wt);
            WImport wi = { .module = d->u.konst.ext_mod,
                           .name = sym_str(d->u.konst.name),
                           .typeidx = tidx };
            // store index+1: a 0 import index must not read as a
            // missing entry (the fn paths never store 0 — fns sit
            // after the whole import section)
            u32 imp_idx = (u32)ALEN(em.m->imports);
            APUSH(em.m->imports, wi);
            map_put(em.fn_idx, ptr_key(d),
                    (void *)(uintptr_t)(imp_idx + 1));
        }
    }

    // W.0.2.3h h4 (§27-6): the spawn import pre-pass — a walk for
    // thread_spawn call sites; the import claims its index BEFORE
    // the kernel (W.R10's law), under the threads profile only
    // (the plain profile's anchor is the §3 panic — no import)
    {
        bool used = false;
        for (usize mi = 0; mi < ALEN(g->modules) && !used; mi++)
            for (usize di = 0; di < ALEN(g->modules[mi]->pf->decls); di++) {
                Node *d = g->modules[mi]->pf->decls[di];
                if (d->kind == ND_FN && fn_uses_thread_spawn(d)) {
                    used = true;
                    break;
                }
            }
        if (g_emit_threads && used) {
            WType wt;
            memset(&wt, 0, sizeof wt);
            ValType *ps = NULL, *rs = NULL;
            ValType a = VT_I32, r = VT_I32;
            APUSH(ps, a);
            APUSH(rs, r);
            wt.params = ps;
            wt.results = rs;
            u32 tidx = (u32)ALEN(em.m->types);
            APUSH(em.m->types, wt);
            WImport wi = { .module = "wasi", .name = "thread-spawn",
                           .typeidx = tidx };
            em.thr_spawn_import = (u32)ALEN(em.m->imports) + 1;
            APUSH(em.m->imports, wi);
            em.thr_spawn_used = true;
        }
    }

    em.nkernel = kernel_install_f(em.m,
                                  (u32)ALEN(em.walkers)
                                  + (u32)em.nclosure_walkers,
                                  // defect 101: sprint_bits is an
                                  // integer render tail wrongly parked
                                  // behind the float gate — a no-float
                                  // module with a base directive still
                                  // calls it
                                  ck_saw_float() || ck_saw_base(),
                                  // W.0.2.3h h4: the Shared counting
                                  // twins ride the threads profile
                                  g_emit_threads);
    // (the pool base was set right after the prescan — the walker
    // count the records sizing rides is final there, before the
    // statics walk pools its constants)

    // fn-index pre-pass (B8.3): reserve every non-generic fn's
    // index in emission order BEFORE any body emits, so forward
    // calls between free fns and calls into monomorphized
    // instances resolve regardless of source order (the one-pass
    // form only worked when callers emitted after callees —
    // helpers after publics, generic calls outside main, all
    // failed "callee was not emitted"). The loops below MUST
    // mirror the body-emission order exactly.
    {
        // kernel fns are already in the array — reservations start
        // after them
        u32 next = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
        #define RESERVE(f) do { \
            if (!map_get(em.fn_idx, ptr_key(f))) \
                map_put(em.fn_idx, ptr_key(f), \
                        (void *)(uintptr_t)next); \
            next++; \
        } while (0)
        if (pre) {
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind != ND_FN) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                if (d->u.fn.owner.id) continue;
                usize np = ALEN(d->u.fn.params);
                if (np > 0 && d->u.fn.params[np - 1].variadic
                    && (sym_eq(d->u.fn.name, intern("printf"))
                        || sym_eq(d->u.fn.name, intern("eprintf"))
                        || sym_eq(d->u.fn.name, intern("format"))))
                    continue;
                // the syscall anchors desugar and never emit —
                // reserving them would skew every later index
                if (sym_eq(d->u.fn.name, intern("io_read"))
                    || sym_eq(d->u.fn.name, intern("io_write"))
                    || sym_eq(d->u.fn.name, intern("io_open"))
                    || sym_eq(d->u.fn.name, intern("io_close"))
                    || sym_eq(d->u.fn.name, intern("str_ptr"))
                    || sym_eq(d->u.fn.name, intern("slice_ptr"))
                    || sym_eq(d->u.fn.name, intern("str_from_bytes"))
                    // W.0.2.3h h4 (§27-6): the spawn anchors
                    || sym_eq(d->u.fn.name, intern("thread_spawn"))
                    || sym_eq(d->u.fn.name, intern("thread_join")))
                    continue;
                RESERVE(d);
            }
        }
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind == ND_IMPL) {
                    for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                        Node *m = d->u.impl_.methods[k];
                        if (m->kind == ND_TYPE_SEAT) continue;   // 2a: pins emit nothing
                        if (ALEN(m->u.fn.gparams)) continue;
                        RESERVE(m);
                    }
                    continue;
                }
                if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                RESERVE(d);
            }
        }
        for (usize mi = 0; mi < ALEN(g->modules); mi++) {
            Module *mod = g->modules[mi];
            for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
                Node *d = mod->pf->decls[di];
                if (d->kind != ND_FN) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                if (d->u.fn.owner.id) continue;
                if (sym_eq(d->u.fn.name, intern("main"))) continue;
                RESERVE(d);
            }
        }
        if (pre) {
            for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
                Node *d = pre->pf->decls[di];
                if (d->kind == ND_IMPL) {
                    for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                        Node *m = d->u.impl_.methods[k];
                        if (m->kind == ND_TYPE_SEAT) continue;   // 2a: pins emit nothing
                        if (ALEN(m->u.fn.gparams)) continue;
                        RESERVE(m);
                    }
                    continue;
                }
                if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
                if (ALEN(d->u.fn.gparams)) continue;
                RESERVE(d);
            }
        }
        {
            Node **iclones;
            Module **ictxs;
            Module **ihomes;
            usize ninst = ck_inst_list(&iclones, &ictxs, &ihomes);
            // the tvar-arg clones never emit (the emission loop's
            // own guard) — a reserved slot without emission is an
            // empty placeholder body, and the artifact dies at
            // validation; reserve exactly what emits
            for (usize i = 0; i < ninst; i++) {
                if (ALEN(iclones[i]->u.fn.gparams)) continue;
                RESERVE(iclones[i]);
            }
        }
        // the tail: main, then the test entry when under the verb
        {
            Node *tail_main = NULL;
            for (usize di = 0; di < ALEN(g->root->pf->decls); di++) {
                Node *d = g->root->pf->decls[di];
                if (d->kind == ND_FN && sym_eq(d->u.fn.name, intern("main"))
                    && !d->u.fn.owner.id)
                    tail_main = d;
            }
            if (tail_main) RESERVE(tail_main);
            if (entry) RESERVE(entry);
        }
        #undef RESERVE
    }

    // the prelude module first (its fns precede user code; the
    // printf-family anchors desugar at call sites and never emit)
    if (pre) {
        em.cur_mod = pre;
        for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
            Node *d = pre->pf->decls[di];
            if (d->kind != ND_FN) continue;
            if (ALEN(d->u.fn.gparams)) continue;   // generic: B7.5
            if (d->u.fn.owner.id) continue;        // methods: below
            usize np = ALEN(d->u.fn.params);
            if (np > 0 && d->u.fn.params[np - 1].variadic
                && (sym_eq(d->u.fn.name, intern("printf"))
                    || sym_eq(d->u.fn.name, intern("eprintf"))
                    || sym_eq(d->u.fn.name, intern("format")))) {
                map_put(em.anchors, ptr_key(d), (void *)(uintptr_t)1);
                continue;
            }
            if (sym_eq(d->u.fn.name, intern("io_read"))
                    || sym_eq(d->u.fn.name, intern("io_write"))
                    || sym_eq(d->u.fn.name, intern("io_open"))
                    || sym_eq(d->u.fn.name, intern("io_close"))
                    || sym_eq(d->u.fn.name, intern("str_ptr"))
                    || sym_eq(d->u.fn.name, intern("slice_ptr"))
                    || sym_eq(d->u.fn.name, intern("str_from_bytes"))
                    // W.0.2.3h h4 (§27-6): the spawn anchor family
                    || sym_eq(d->u.fn.name, intern("thread_spawn"))
                    || sym_eq(d->u.fn.name, intern("thread_join"))) {
                map_put(em.anchors, ptr_key(d), (void *)(uintptr_t)1);
                continue;
            }
            emit_fn(&em, d);
        }
    }

    // methods and impl methods FIRST — free fns dispatch to them
    // (operator impls above all); modules BFS, decls source
    for (usize mi = 0; mi < ALEN(g->modules); mi++) {
        Module *mod = g->modules[mi];
        em.cur_mod = mod;
        for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
            Node *d = mod->pf->decls[di];
            if (d->kind == ND_IMPL) {
                // impl methods are ordinary methods of the target
                for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                    Node *m = d->u.impl_.methods[k];
                    if (m->kind == ND_TYPE_SEAT) continue;   // 2a: pins emit nothing
                    if (ALEN(m->u.fn.gparams)) continue;
                    emit_fn(&em, m);
                }
                continue;
            }
            if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
            if (ALEN(d->u.fn.gparams)) continue;   // generic: B7.5
            emit_fn(&em, d);
        }
    }
    // user free fns in deterministic order: modules BFS, decls source
    for (usize mi = 0; mi < ALEN(g->modules); mi++) {
        Module *mod = g->modules[mi];
        em.cur_mod = mod;
        for (usize di = 0; di < ALEN(mod->pf->decls); di++) {
            Node *d = mod->pf->decls[di];
            if (d->kind != ND_FN) continue;
            if (d->kind == ND_FN && ALEN(d->u.fn.gparams)) continue;
            if (d->u.fn.owner.id) continue;
            if (sym_eq(d->u.fn.name, intern("main"))) continue;
            emit_fn(&em, d);
        }
    }
    // the prelude's methods (impl blocks), if any
    if (pre) {
        em.cur_mod = pre;
        for (usize di = 0; di < ALEN(pre->pf->decls); di++) {
            Node *d = pre->pf->decls[di];
            if (d->kind == ND_IMPL) {
                for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                    Node *m = d->u.impl_.methods[k];
                    if (m->kind == ND_TYPE_SEAT) continue;   // 2a: pins emit nothing
                    if (ALEN(m->u.fn.gparams)) continue;
                    emit_fn(&em, m);
                }
                continue;
            }
            if (d->kind != ND_FN || !d->u.fn.owner.id) continue;
            if (ALEN(d->u.fn.gparams)) continue;
            emit_fn(&em, d);
        }
    }

    // monomorphized generic fns (B7.5 part 2): first-use
    // instantiations recorded by the checker, in creation order.
    // The emit context mirrors the re-check: types resolve at the
    // instantiation site, declarations at the generic's home
    {
        Node **iclones;
        Module **ictxs;
        Module **ihomes;
        usize ninst = ck_inst_list(&iclones, &ictxs, &ihomes);
        for (usize i = 0; i < ninst; i++) {
            // a clone with gparams is a TVAR-ARG instantiation —
            // minted while checking some RAW generic body (whose
            // tvars rode the args; the impl's bounds grafted on,
            // §16.1). Raw bodies never emit, so the clone is dead
            // here: the concrete outer instantiation re-consults
            // and mints a fresh gparam-less clone that emits
            if (ALEN(iclones[i]->u.fn.gparams)) continue;
            em.cur_mod = ictxs[i];
            g_ck->alt_home = ihomes[i];
            emit_fn(&em, iclones[i]);
            g_ck->alt_home = NULL;
        }
    }

    // main + _start
    Node *main_fn = NULL;
    for (usize di = 0; di < ALEN(g->root->pf->decls); di++) {
        Node *d = g->root->pf->decls[di];
        if (d->kind == ND_FN && sym_eq(d->u.fn.name, intern("main"))
            && !d->u.fn.owner.id)
            main_fn = d;
    }
    u32 main_idx = UINT32_MAX;
    if (entry) {
        if (main_fn) {
            em.cur_mod = g->root;
            emit_fn(&em, main_fn);
        }
        em.cur_mod = g->root;
        main_idx = emit_fn(&em, entry);
        main_fn = entry;   // _start's shape: unit callee, exit 0
    } else if (main_fn) {
        em.cur_mod = g->root;
        main_idx = emit_fn(&em, main_fn);
    }
    // the artifact shape (the symbol policy, spec §7): an entry
    // without main (and not under the test verb) is a lib artifact
    em.m->lib_artifact = !main_fn && !entry;
    em.m->debug_names = g_emit_debug_names;

    // _start: call main; proc_exit(main() or 0)
    {
        WType t;
        memset(&t, 0, sizeof t);
        APUSH(em.m->types, t);
        WFunc wf;
        memset(&wf, 0, sizeof wf);
        wf.typeidx = ALEN(em.m->types) - 1;
        wf.name = "_start";
        wf.idx = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
        em.code = NULL;
        em.locals = NULL;
        em.nlocals_alloc = 0;
        em.nframes = 0;
        em.nscopes = 0;
        em.cur_mod = g->root;
        em.slots = map_new();
        // E2 (the spawn-state law): the threads profile's segments
        // are PASSIVE (a wasi-threads host re-instantiates the
        // module per child over the SHARED memory — active
        // segments would reset the kernel state words under the
        // parent's live heap at every child start; the allocator
        // then hands out addresses inside live blocks, the
        // "unaligned atomic" trap family). _start applies them
        // once, ahead of everything. The op is a MARKER: the
        // writer expands it against the FINAL segment table —
        // the literal pool grows in a late pass, so any count
        // snapshotted here would miss segments; the child's
        // instance never runs _start
        if (g_emit_threads)
            e(&em, OP_DATA_INIT_ALL, 0);
        if (main_idx != UINT32_MAX) {
            Ty *rt = main_fn->u.fn.ret;
            bool exits = rt && rt->kind != TY_UNIT;
            // B3 (module-system §5): the `Result[(), E]` protocol —
            // Ok exits 0; Err prints `error: ` + the Debug text to
            // stderr and exits 1 (the checker guarantees E: Error,
            // so a Debug member is visible from the root)
            bool proto = exits && rt->kind == TY_APP
                         && strcmp(sym_str(rt->u.app.name), "Result") == 0
                         && ALEN(rt->u.app.args) == 2
                         && rt->u.app.args[0]->kind == TY_UNIT;
            if (proto) {
                Node *dbg = ck_impl_method(g_ck, "Debug",
                                           rt->u.app.args[1], g->root,
                                           "debug");
                void *didx = dbg ? map_get(em.fn_idx, ptr_key(dbg))
                                 : NULL;
                if (!didx) {
                    diag_err(main_fn->span, "emit: main's error type "
                             "'%s' has no emitted Debug member",
                             ty_fmt(rt->u.app.args[1]));
                    em.bad = true;
                }
                u32 err_idx = 0;
                TypeSym *ts = ck_lookup_type(g_ck, g->root,
                                             intern("Result"));
                if (ts && ts->decl->kind == ND_ENUM) {
                    for (usize vi = 0;
                         vi < ALEN(ts->decl->u.enum_.variants); vi++)
                        if (sym_eq(ts->decl->u.enum_.variants[vi].name,
                                   intern("Err")))
                            err_idx = (u32)vi;
                }
                u32 rn = 0;
                (void)enum_lanes(&em, rt, &rn);
                if (!rn) em.bad = true;
                if (!em.bad) {
                    e(&em, OP_CALL, main_idx);
                    u32 rb = new_slots_for(&em, rt);
                    for (u32 k = rn; k > 0; k--)
                        e(&em, OP_LOCAL_SET, rb + k - 1);
                    e(&em, OP_LOCAL_GET, rb);
                    e(&em, OP_I32_CONST, err_idx);
                    e(&em, OP_I32_EQ, 0);
                    ebtv(&em, OP_IF);
                    frame_open(&em, 0, SYM_NONE);
                    // sb = buf_alloc(0, 64)
                    e(&em, OP_I32_CONST, 0);
                    e(&em, OP_I32_CONST, 64);
                    e(&em, OP_CALL, k_ids.buf_alloc);
                    u32 sb = new_slot(&em, ty_new(TY_I32));
                    e(&em, OP_LOCAL_SET, sb);
                    // sb_cat(sb, "error: ")
                    u32 lead = pool_add(&em, "error: ", 7);
                    e(&em, OP_LOCAL_GET, sb);
                    e(&em, OP_I32_CONST, em.pool_base + lead);
                    e(&em, OP_I32_CONST, 7);
                    e(&em, OP_CALL, k_ids.sb_cat);
                    e(&em, OP_DROP, 0);
                    // sb_cat(sb, debug(the Err payload))
                    u32 en = 0;
                    (void)payload_lanes(&em, rt->u.app.args[1], &en);
                    e(&em, OP_LOCAL_GET, sb);
                    for (u32 k = 0; k < en; k++)
                        e(&em, OP_LOCAL_GET, rb + 1 + k);
                    e(&em, OP_CALL, (u32)(uintptr_t)didx);
                    e(&em, OP_CALL, k_ids.sb_cat);
                    e(&em, OP_DROP, 0);
                    // sb_cat(sb, "\n")
                    u32 nl = pool_add(&em, "\n", 1);
                    e(&em, OP_LOCAL_GET, sb);
                    e(&em, OP_I32_CONST, em.pool_base + nl);
                    e(&em, OP_I32_CONST, 1);
                    e(&em, OP_CALL, k_ids.sb_cat);
                    e(&em, OP_DROP, 0);
                    // one write to fd 2, then the builder dies
                    e(&em, OP_LOCAL_GET, sb);
                    e(&em, OP_LOCAL_GET, sb);
                    e(&em, OP_I32_CONST, 8);
                    e(&em, OP_I32_SUB, 0);
                    e(&em, OP_I32_LOAD, 0);
                    // the fd_write pair (emit.c's own shape)
                    u32 l_len = new_slot(&em, ty_new(TY_I32));
                    u32 l_ptr = new_slot(&em, ty_new(TY_I32));
                    e(&em, OP_LOCAL_SET, l_len);
                    e(&em, OP_LOCAL_SET, l_ptr);
                    e(&em, OP_I32_CONST, 1808);
                    e(&em, OP_LOCAL_GET, l_ptr);
                    e(&em, OP_I32_STORE, 0);
                    e(&em, OP_I32_CONST, 1812);
                    e(&em, OP_LOCAL_GET, l_len);
                    e(&em, OP_I32_STORE, 0);
                    e(&em, OP_I32_CONST, 2);
                    e(&em, OP_I32_CONST, 1808);
                    e(&em, OP_I32_CONST, 1);
                    e(&em, OP_I32_CONST, 1820);
                    e(&em, OP_CALL, k_ids.fd_write);
                    e(&em, OP_DROP, 0);
                    e(&em, OP_LOCAL_GET, sb);
                    e(&em, OP_CALL, k_ids.srelease);
                    e(&em, OP_I32_CONST, 1);
                    e(&em, OP_CALL, k_ids.proc_exit);
                    e(&em, OP_END, 0);
                    frame_close(&em);
                    // Ok: the payload slots are the ctor's zeroed
                    // tail — nothing to release, exit 0
                    e(&em, OP_I32_CONST, 0);
                    e(&em, OP_CALL, k_ids.proc_exit);
                    e(&em, OP_UNREACHABLE, 0);
                }
            } else {
                if (exits && lane_of(rt) != VT_I32) {
                    diag_err(main_fn->span, "emit: main returns a "
                             "non-i32");
                    em.bad = true;
                }
                e(&em, OP_CALL, main_idx);
                if (!exits) e(&em, OP_I32_CONST, 0);   // unit main: exit 0
            }
        } else {
            e(&em, OP_I32_CONST, 0);
        }
        e(&em, OP_CALL, k_ids.proc_exit);   // the live import index
        e(&em, OP_UNREACHABLE, 0);
        e(&em, OP_END, 0);
        wf.code = em.code;
        wf.locals = em.locals;
        APUSH(em.m->funcs, wf);
        WExport ex = { .kind = EXP_FUNC, .name = "_start", .idx = wf.idx };
        APUSH(em.m->exports, ex);
    }

    // W.0.2.3h h4 (§27-6): the wasi_thread_start export — the
    // child's entry. Loads the parked [fnidx, box] pair (the slot
    // index rides the spawn arg), calls the closure through the
    // fn-value convention (box as param 0), releases the box (the
    // +1 the spawn moved in), ORs the tid's done bit into the
    // join mask. Emitted only when the program spawns under the
    // threads profile
    if (em.thr_spawn_used && em.thr_spawn_import) {
        WType wt2;
        memset(&wt2, 0, sizeof wt2);
        ValType *ps2 = NULL;
        ValType a2 = VT_I32;
        APUSH(ps2, a2);
        APUSH(ps2, a2);
        wt2.params = ps2;
        u32 et = (u32)ALEN(em.m->types);
        APUSH(em.m->types, wt2);
        // the closure call signature: (box) -> () — through the
        // DEDUPING type seat (an identical shape reuses the
        // closure's own type index; call_indirect's runtime check
        // is structural but the index must exist once, stably)
        ValType *cp2 = NULL;
        ValType cb2 = VT_I32;
        APUSH(cp2, cb2);
        u32 cit = sig_type_idx(&em, cp2, 1, NULL, 0);
        WFunc wf2;
        memset(&wf2, 0, sizeof wf2);
        wf2.typeidx = et;
        wf2.name = "wasi_thread_start";
        wf2.idx = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
        em.code = NULL;
        em.locals = NULL;
        em.nlocals_alloc = 2;   // params 0,1: tid, slot
        APUSH(em.m->funcs, wf2);
        // fi = mem[K_THR_BASE + slot*8]; box = mem[+4] — ATOMIC
        // loads (acquire): the parent's park stores release-pair
        // with them (plain loads on shared memory race)
        e(&em, OP_LOCAL_GET, 1);
        e(&em, OP_I32_CONST, 3);
        e(&em, OP_I32_SHL, 0);
        e(&em, OP_I32_CONST, K_THR_BASE);
        e(&em, OP_I32_ADD, 0);
        atomic(&em, 0x10, 0);
        u32 fi = new_slot(&em, ty_new(TY_I32));
        e(&em, OP_LOCAL_SET, fi);
        e(&em, OP_LOCAL_GET, 1);
        e(&em, OP_I32_CONST, 3);
        e(&em, OP_I32_SHL, 0);
        e(&em, OP_I32_CONST, K_THR_BASE + 4);
        e(&em, OP_I32_ADD, 0);
        atomic(&em, 0x10, 0);
        u32 bx = new_slot(&em, ty_new(TY_I32));
        e(&em, OP_LOCAL_SET, bx);
        // call_indirect (box) -> () at table[fi]
        e(&em, OP_LOCAL_GET, bx);
        e(&em, OP_LOCAL_GET, fi);
        e(&em, OP_CALL_INDIRECT, cit);
        // the spawn moved the closure's +1 in: the entry owns it
        e(&em, OP_LOCAL_GET, bx);
        e(&em, OP_CALL, k_ids.release);
        // done |= 1 << (tid & 63) — atomically
        e(&em, OP_I32_CONST, K_THR_DONE);
        e(&em, OP_I64_CONST, 1);
        e(&em, OP_LOCAL_GET, 0);
        e(&em, OP_I32_CONST, 63);
        e(&em, OP_I32_AND, 0);
        e(&em, OP_I64_EXTEND_I32_U, 0);
        e(&em, OP_I64_SHL, 0);
        emit_atomic_rmw_or64(&em);
        // W.0.2.3h h4 slice 8b: NOTIFY the mask's waiters — the
        // futex contract: an rmw does NOT wake a sleeping wait64
        // (wasmtime's -S threads proved it live on the self twin:
        // the parent slept forever while the bit stood set); wake
        // ALL (count -1)
        e(&em, OP_I32_CONST, K_THR_DONE);
        e(&em, OP_I32_CONST, (u64)(u32)(i32)-1);
        atomic(&em, 0x00, 0);
        e(&em, OP_DROP, 0);
        e(&em, OP_END, 0);
        em.m->funcs[wf2.idx - ALEN(em.m->imports)].code = em.code;
        em.m->funcs[wf2.idx - ALEN(em.m->imports)].locals = em.locals;
        WExport ex2 = { .kind = EXP_FUNC, .name = "wasi_thread_start",
                        .idx = wf2.idx };
        APUSH(em.m->exports, ex2);
    }

    // drop walkers: one fn per walker id; the table lists a dummy at
    // slot 0 (id 0 = no managed fields, never called) then the
    // walkers in id order — k.release dispatches through table 0.
    // Closure walkers (B7.4) append after the struct walkers, and
    // the segment always carries the dummy so id alignment holds.
    if (ALEN(em.walkers) || em.nclosure_walkers || em.nclosures) {
        WElem el;
        memset(&el, 0, sizeof el);
        u32 dummy0 = 0;
        APUSH(el.func_idxs, dummy0);   // patched to a real fn below
        for (usize i = 0; i < ALEN(em.walkers); i++) {
            Layout *L = em.walkers[i];
            WType wt;
            memset(&wt, 0, sizeof wt);
            ValType *wp = NULL;
            ValType w0 = VT_I32;
            APUSH(wp, w0);
            wt.params = wp;
            APUSH(em.m->types, wt);
            WFunc wf;
            memset(&wf, 0, sizeof wf);
            wf.typeidx = ALEN(em.m->types) - 1;
            wf.name = arena_sprintf(g_ar, "k.walk.%s",
                                    sym_str(L->decl->u.struct_.name));
            wf.idx = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
            em.code = NULL;
            em.locals = NULL;
            em.nlocals_alloc = 1;   // param 0: the block pointer
            em.nframes = 0;
            em.slots = map_new();
            APUSH(em.m->funcs, wf);
            // body: release each managed field — rc refs and bufs
            // directly; weak wreleases. Enum fields are borrows
            // (0.1.0) and release nothing. The layout's field list
            // is the INSTANCE's (substituted).
            // §24: the death hook rides first — the sentinel parks
            // rc at -2 while the body runs (transient retains never
            // re-fire the walker; weak reads see rc <= 0 as dead),
            // the call passes the raw block reference with NO
            // retain (the death path is the authority — the body's
            // own param release lands on the sentinel, and the
            // restore below rewrites rc to exactly 0)
            if (L->drop_fn) {
                void *didx = map_get(em.fn_idx, ptr_key(L->drop_fn));
                if (!didx) {
                    diag_err(L->drop_fn->span,
                             "emit: the drop method '%s' was not emitted",
                             fn_display_name(L->drop_fn));
                    em.bad = true;
                    return NULL;
                }
                e(&em, OP_LOCAL_GET, 0);
                e(&em, OP_I32_CONST, (u64)(u32)(i32)-2);
                e(&em, OP_I32_STORE, 0);
                e(&em, OP_LOCAL_GET, 0);
                e(&em, OP_CALL, (u32)(uintptr_t)didx);
                e(&em, OP_LOCAL_GET, 0);
                e(&em, OP_I32_CONST, 0);
                e(&em, OP_I32_STORE, 0);
            }
            for (usize fi = 0; fi < ALEN(L->decl->u.struct_.fields); fi++) {
                Ty *ft = L->ftys ? L->ftys[fi]
                                : L->decl->u.struct_.fields[fi].ty;
                if (ft->kind == TY_WEAK) {
                    e(&em, OP_LOCAL_GET, 0);
                    e(&em, OP_I32_CONST, L->offs[fi]);
                    e(&em, OP_I32_ADD, 0);
                    e(&em, OP_I32_LOAD, 0);
                    e(&em, OP_CALL, k_ids.wrelease);
                    continue;
                }
                // the S1.3 conversion: an enum-typed field's payload
                // +1s die through the tag-dispatched walk over the
                // field's row in the block (the walker-family join)
                if (ty_is_managed_enum(&em, ft)) {
                    e(&em, OP_LOCAL_GET, 0);
                    e(&em, OP_I32_CONST, L->offs[fi]);
                    e(&em, OP_I32_ADD, 0);
                    emit_enum_ref_walk_mem(&em, ft, false);
                    continue;
                }
                // the inline-aggregate conversion: a tuple/array
                // field's managed elements die through the
                // memory-flavor walk over the field's row
                if (ft->kind == TY_TUPLE || ft->kind == TY_ARRAY) {
                    if (ty_agg_managed(&em, ft)) {
                        e(&em, OP_LOCAL_GET, 0);
                        e(&em, OP_I32_CONST, L->offs[fi]);
                        e(&em, OP_I32_ADD, 0);
                        emit_agg_ref_walk_mem(&em, ft, 0, false);
                    }
                    continue;
                }
                if (!ty_is_rc(&em, ft) && !ty_is_buf(ft)) continue;
                e(&em, OP_LOCAL_GET, 0);
                e(&em, OP_I32_CONST, L->offs[fi]);
                e(&em, OP_I32_ADD, 0);
                e(&em, OP_I32_LOAD, 0);
                // a Shared-typed field's +1 dies atomically (§27-1)
                e(&em, OP_CALL, ty_is_buf(ft) ? k_ids.srelease
                                              : k_drop_of(ft));
            }
            e(&em, OP_END, 0);
            em.m->funcs[wf.idx - ALEN(em.m->imports)].code = em.code;
            em.m->funcs[wf.idx - ALEN(em.m->imports)].locals = em.locals;
            u32 widx = wf.idx;
            APUSH(el.func_idxs, widx);
        }

        // the []string rest-buffer walker (variadics) rides the
        // table right after the struct walkers
        emit_slicebuf_walker(&em);
        {
            u32 fi = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs) - 1;
            APUSH(el.func_idxs, fi);
        }

        // the managed-element slice walker family (B7.5), in the
        // same first-use order the ids were assigned — the
        // prescan's ONE-FILTER law skips a registered but
        // NON-managed aggregate kind here too (no id, no fn), and
        // a non-managed enum kind the same way (the S1.3 join)
        if (g_ck && g_ck->slice_elem_list)
            for (usize i = 0; i < ALEN(g_ck->slice_elem_list); i++) {
                Ty *sel = g_ck->slice_elem_list[i];
                if ((sel->kind == TY_TUPLE || sel->kind == TY_ARRAY)
                    && !ty_agg_managed(&em, sel)) continue;
                if (sel->kind == TY_APP && enum_decl_of(&em, sel)
                    && !ty_is_managed_enum(&em, sel)) continue;
                emit_slice_elem_walker(&em, sel);
                u32 fi = (u32)ALEN(em.m->imports)
                         + (u32)ALEN(em.m->funcs) - 1;
                APUSH(el.func_idxs, fi);
            }

        // W.0.2.3h h4: the Shared[T] cell's walker — one fn, the
        // id prescan reserved when the checker saw a Shared (the
        // same position: after the slice-elem family, before the
        // closure walkers)
        if (em.shared_walker) {
            emit_shared_walker(&em);
            u32 fi = (u32)ALEN(em.m->imports)
                     + (u32)ALEN(em.m->funcs) - 1;
            APUSH(el.func_idxs, fi);
        }
        // D1 §32.1: the dyn pair's walker — ONE fn (the Shared
        // cell's own law: the body is (trait, target)-free), the
        // id the prescan reserved when the checker recorded any
        // (trait, target) row
        if (em.has_dyn_pair_walker) {
            emit_dyn_pair_walker(&em);
            u32 fi = (u32)ALEN(em.m->imports)
                     + (u32)ALEN(em.m->funcs) - 1;
            APUSH(el.func_idxs, fi);
        }

        // closures (B7.4): bodies in pre-scan order; managed-capture
        // walker fns join this same segment (ids continue); closure
        // table slots form the second segment after the walkers
        emit_all_closures(&em);
        for (usize i = 0; i < em.nclosures; i++) {
            if (!map_get(em.closure_walker, ptr_key(em.closures[i])))
                continue;
            emit_closure_walker(&em, em.closures[i]);
            u32 fi = (u32)ALEN(em.m->imports)
                     + (u32)ALEN(em.m->funcs) - 1;
            APUSH(el.func_idxs, fi);
        }
        el.func_idxs[0] = (u32)ALEN(em.m->imports);   // dummy: any fn (kernel's)
        APUSH(em.m->elems, el);
        if (em.nclosures) {
            WElem cf;
            memset(&cf, 0, sizeof cf);
            for (usize i = 0; i < em.nclosures; i++) {
                void *hit = map_get(em.closure_fnidx,
                                    ptr_key(em.closures[i]));
                u32 fi = hit ? (u32)(uintptr_t)hit - 1 : 0;
                APUSH(cf.func_idxs, fi);
            }
            APUSH(em.m->elems, cf);
        }
    } else if (em.nclosures || em.nfnrefs) {
        emit_all_closures(&em);
    }
    // named-fn-reference trampolines (defect 18): the table region
    // after the closure slots, element segment in pre-scan order
    if (em.nfnrefs) {
        emit_all_fnrefs(&em);
        WElem fe;
        memset(&fe, 0, sizeof fe);
        for (usize i = 0; i < em.nfnrefs; i++) {
            void *hit = map_get(em.fnref_fnidx, ptr_key(em.fnrefs[i]));
            u32 fi = hit ? (u32)(uintptr_t)hit - 1 : 0;
            APUSH(fe.func_idxs, fi);
        }
        APUSH(em.m->elems, fe);
    }
    if (em.ndyn_pair_fns && g_ck && g_ck->dyn_pair_list) {
        WElem de;
        memset(&de, 0, sizeof de);
        for (usize i = 0; i < ALEN(g_ck->dyn_pair_list); i++) {
            DynPairRec *r = g_ck->dyn_pair_list[i];
            for (usize m = 0; m < ALEN(r->trait->u.trait_.members); m++) {
                Node *mm = r->trait->u.trait_.members[m];
                if (mm->kind != ND_FN) continue;
                Node *im = ck_find_dyn_impl_method(g_ck, NULL, r->trait,
                                                   r->target, mm);
                void *hit = im ? map_get(em.fn_idx, ptr_key(im)) : NULL;
                u32 fi = hit ? (u32)(uintptr_t)hit : 0;
                APUSH(de.func_idxs, fi);
            }
        }
        APUSH(em.m->elems, de);
    }

    // comparison steps (B7.5): two more element segments after the
    // walkers/closures — [eq steps][hash steps], ids continuing the
    // table space
    if (em.n_cmp_steps) {
        // the steps emit contiguously: eq fns then hash fns
        u32 eq0 = (u32)ALEN(em.m->imports) + (u32)ALEN(em.m->funcs);
        emit_cmp_steps(&em);
        {
            WElem es;
            memset(&es, 0, sizeof es);
            for (usize i = 0; i < ALEN(em.cmp_decls); i++) {
                u32 fi = eq0 + (u32)i;
                APUSH(es.func_idxs, fi);
            }
            APUSH(em.m->elems, es);
        }
        {
            WElem hs;
            memset(&hs, 0, sizeof hs);
            u32 h0 = eq0 + (u32)ALEN(em.cmp_decls);
            for (usize i = 0; i < ALEN(em.cmp_decls); i++) {
                u32 fi = h0 + (u32)i;
                APUSH(hs.func_idxs, fi);
            }
            APUSH(em.m->elems, hs);
        }
    }

    // the string pool rides the data segments (kernel state first)
    for (usize i = 0; i < ALEN(em.pool_segs); i++) {
        WData d = em.pool_segs[i];
        APUSH(em.m->data, d);
    }
    // the pool's budget ends at K_HEAP_BASE; a program whose
    // literals outgrow it would land pool bytes inside the
    // allocator's arena — the first allocations stamp them
    // (defect 78's pool-overflow leg). The heap start RELOCATES
    // past the pool top: the state segment's bump/end words
    // (data[0], written by kernel_install at K_HEAP_BASE) move to
    // the aligned pool top; the <K_HEAP_BASE literal guards stay
    // exact, and the first alloc's need covers the raised bump so
    // memory.grow still lands right
    {
        u32 pool_top = em.pool_base + (u32)em.pool_top;
        u32 base = K_HEAP_BASE;
        if (pool_top > K_HEAP_BASE) base = (pool_top + 7u) & ~7u;
        // words 0/1 = the heap's bump/end start, word 2 = the pool
        // top the retain/release guards load — all three move together
        u32 *state = (u32 *)(void *)em.m->data[0].bytes;
        state[K_OFF_BUMP / 4] = base;
        state[K_OFF_END / 4] = base;
        state[K_OFF_POOLTOP / 4] = base;
    }
    if (em.bad) return NULL;
    // W.0.2.3h h4 (§27-6): a SPAWNING module imports its shared
    // memory from the host — wasmtime's wasi-threads children
    // share only the host-provided memory (a defined memory gives
    // every thread its own copy: probed live, the child's atomic
    // store never became visible). The driver's threads post-pass
    // set the shared+max law already; the import rides the spawn
    // flag, never the bare atomics profile
    if (em.thr_spawn_used && g_emit_threads) {
        em.m->import_memory = true;
    }

    return em.m;
}

