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
        // self-assign's rhs already hold its own +1, so this is
        // safe). The death-tail fold's overwrite seat (P8 lever 1,
        // stage 2): the old value's discard releases through the
        // folded value-release — the inline fast bodies at the
        // slot-borne death
        emit_value_release_f(em, ty, base, true);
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
        // PERF P8 lever 1 cut 3 — THE STORE RECEIVER'S BORROW-PAIR
        // ELISION (pair 1's store seat): a plain single-segment
        // local receiver's read keeps (+1) only so this store can
        // address it, and the tail's release (-1) returns it:
        // assignment is a statement and no user code runs between
        // the halves, so the binding cannot move or die while the
        // store addresses it — the pair nets zero and both skip
        // (emit_field_read's read-seat twin; the index lane's
        // borrow_pair). The receiver is a local alive to scope end,
        // so the borrow cannot strand a dead reference. Every other
        // receiver shape (capture reads, field chains, call
        // results) keeps its ordinary pair.
        bool borrow_recv = emit_recv_borrow_elidable(em, lhs->u.field.recv,
                                                     rs);
        // receiver reference
        if (borrow_recv) emit_recv_borrow_read(em, rs);
        else emit_expr(em, lhs->u.field.recv);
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
        // the receiver's +1 was a temporary borrow — already
        // skipped at the read under pair 1's elision
        if (rs && rs->ty && ty_is_rc(em, rs->ty) && !borrow_recv) {
            e(em, OP_LOCAL_GET, p);
            emit_release_fast(em);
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

// ---- PERF P3 cut 1: the net-zero borrow-pair elision -------------------
// `let x = self.f;` with every use in the borrow set and the field never
// reassigned here: the read's +1 and the scope-death -1 net zero and both
// skip (std's hoisted probe handles are the shape). Conservative: the walk
// descends a WHITELIST of shapes — anything else (a match arm, a closure,
// a spawn, a slice op) refuses the mark for the whole fn; the use allowlist
// IS the emitter's borrow set (the index receiver, len's operand); a field
// assignment anywhere refuses (the pair is load-bearing in a fn that swaps
// the field — rehash keeps its pairs).

static bool borrow_walk(Node *n, Sym x, Sym f, bool x_ok, Node *self_let,
                        bool *x_rebind, bool *field_assign) {
    if (!n) return true;
    if (n == self_let) return true;   // the binding itself is not a use
    switch (n->kind) {
    case ND_PATH:
        if (ALEN(n->u.path.segs) == 1 && sym_eq(n->u.path.segs[0], x))
            return x_ok;
        return true;
    case ND_INT: case ND_FLOAT: case ND_BOOL: case ND_STRING:
        return true;
    case ND_BLOCK: {
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            if (!borrow_walk(n->u.block.stmts[i], x, f, false, self_let, x_rebind,
                             field_assign))
                return false;
        return borrow_walk(n->u.block.tail, x, f, false, self_let, x_rebind,
                           field_assign);
    }
    case ND_LET:
        if (n->u.let_.name.id && sym_eq(n->u.let_.name, x)) {
            *x_rebind = true;
            return false;
        }
        if (!borrow_walk(n->u.let_.init, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        return borrow_walk(n->u.let_.else_blk, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_ASSIGN: {
        Node *lhs = n->u.assign.lhs;
        if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1
            && sym_eq(lhs->u.path.segs[0], x)) {
            *x_rebind = true;
            return false;
        }
        if (lhs && lhs->kind == ND_FIELD && lhs->u.field.name.id
            && sym_eq(lhs->u.field.name, f))
            *field_assign = true;
        // the lhs's own shape: an index store's receiver is a safe
        // seat (borrow_pair/park_pair), anything else disarms x
        bool lhs_ok = lhs && lhs->kind == ND_INDEX;
        if (lhs && !borrow_walk(lhs, x, f, lhs_ok, self_let,
                           x_rebind, field_assign))
            return false;
        return borrow_walk(n->u.assign.rhs, x, f, false, self_let, x_rebind,
                           field_assign);
    }
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_UNSAFE:
        return borrow_walk(n->u.expr1, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_IF:
        if (!borrow_walk(n->u.if_.cond, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        if (!borrow_walk(n->u.if_.then_blk, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        return borrow_walk(n->u.if_.else_blk, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_WHILE:
    case ND_LOOP:
        if (n->u.loop_.cond
            && !borrow_walk(n->u.loop_.cond, x, f, false, self_let, x_rebind,
                            field_assign))
            return false;
        return borrow_walk(n->u.loop_.body, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_INDEX:
        // the receiver: a borrow/park seat on both the read and the
        // store paths; the index expression disarms x
        if (!borrow_walk(n->u.index.recv, x, f, true, self_let, x_rebind,
                         field_assign))
            return false;
        return borrow_walk(n->u.index.idx, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_CALL: {
        Node *callee = n->u.call.callee;
        if (callee && callee->kind == ND_PATH
            && ALEN(callee->u.path.segs) == 1
            && sym_eq(callee->u.path.segs[0], intern("len"))
            && ALEN(n->u.call.args) == 1)
            return borrow_walk(n->u.call.args[0], x, f, true, self_let, x_rebind,
                               field_assign);
        if (!borrow_walk(callee, x, f, false, self_let, x_rebind, field_assign))
            return false;
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            if (!borrow_walk(n->u.call.args[i], x, f, false, self_let, x_rebind,
                             field_assign))
                return false;
        return true;
    }
    case ND_METHOD:
        // x.len() rides the same builtin seat (the method form's
        // receiver is the operand); every other method disarms x
        if (sym_eq(n->u.method.name, intern("len"))
            && ALEN(n->u.method.args) == 0)
            return borrow_walk(n->u.method.recv, x, f, true, self_let, x_rebind,
                               field_assign);
        if (!borrow_walk(n->u.method.recv, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            if (!borrow_walk(n->u.method.args[i], x, f, false, self_let, x_rebind,
                             field_assign))
                return false;
        return true;
    case ND_BINARY:
        if (!borrow_walk(n->u.binary.l, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        return borrow_walk(n->u.binary.r, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_VARIANT:
        // Option.Some(v) / Option.None — the ctor's args are OWNING
        // slots (x as a bare arg refuses through the disarmed walk);
        // the names are syms
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++)
            if (!borrow_walk(n->u.agg.fvals[i], x, f, false, self_let,
                             x_rebind, field_assign))
                return false;
        return true;
    case ND_UNARY:
        return borrow_walk(n->u.unary.opnd, x, f, false, self_let, x_rebind,
                           field_assign);
    case ND_AS:
        // a cast reads its operand and produces a scalar — the
        // operand walks disarmed (a bare handle cast refuses)
        return borrow_walk(n->u.as_.expr, x, f, false, self_let,
                           x_rebind, field_assign);
    case ND_FIELD:
        // x.f on a handle: excluded from cut 1's allowlist (the
        // emitter's field path has its own pair discipline; cut 1
        // keeps to the two proven borrow seats)
        if (!borrow_walk(n->u.field.recv, x, f, false, self_let, x_rebind,
                         field_assign))
            return false;
        return true;
    default:
        // match arms, closures, spawns, slices, struct literals,
        // tuples, the ?/as/panic family: any of these refuses the
        // mark for this fn (cut 1 stays to the proven shapes; a
        // wider walk rides a later cut with its own proofs)
        return false;
    }
}

// the let seat's predicate: the init is a direct field read of a
// one-segment local path, the field's type is a buffer pair, the
// binding is single-assignment with every use in the borrow set, and
// the fn never assigns the field nor holds a non-whitelisted construct
bool borrow_pair_elidable(Em *em, Node *let) {
    Node *init = let->u.let_.init;
    if (!init || init->kind != ND_FIELD) return false;
    if (!em->cur_fn || em->cur_fn->kind != ND_FN) return false;
    Node *body = em->cur_fn->u.fn.body;
    if (!body || body->kind != ND_BLOCK) return false;
    Node *recv = init->u.field.recv;
    if (!recv || recv->kind != ND_PATH || ALEN(recv->u.path.segs) != 1)
        return false;
    Sem *is = sem_of(init);
    Ty *it = is ? is->ty : NULL;
    if (!it || !ty_is_buf(it)) return false;
    if (!init->u.field.name.id) return false;
    Sem *ls = sem_of(let);
    Local *loc = ls ? ls->loc : NULL;
    if (!loc || !ty_is_buf(loc->ty)) return false;
    Sym x = let->u.let_.name;
    Sym f = init->u.field.name;
    bool x_rebind = false, field_assign = false;
    bool ok = borrow_walk(body, x, f, false, let, &x_rebind,
                          &field_assign);
    return ok && !x_rebind && !field_assign;
}

