// check_stmt.c — the statement/block walk, function bodies, the
// §17 definite-exit law, the mut/handle laws, and the param-
// local registry. CUT INTO THREE SIBLINGS at pure seams (the
// file-size law's staged repayment, 2026-11-06): call resolution
// → check_call.c, patterns/match/desugar → check_pat.c, the
// W.R5/W.R3 passes + the oin freeze family → check_wr5.c; the
// contract that crossed the cuts rides check_i.h's split block.

#include "check_i.h"
#include "fmtdir.h"

static Local *lvalue_root_local(Ck *c, Node *lhs, bool *through_handle);
void ck_record_param_locals(Node *fn, Local **locals);

// ---- scopes ------------------------------------------------------------------

Local *push_local(Ck *c, Sym name, Ty *ty, bool is_mut, Node *let) {
    Local *l = arena_alloc(g_ar, sizeof *l, 16);
    memset(l, 0, sizeof *l);
    l->name = name;
    l->ty = ty;
    l->is_mut = is_mut;
    l->let = let;
    l->up = c->cur->locals;
    c->cur->locals = l;
    if (let) sem_of(let)->loc = l;   // the emitter binds slots per Local
    return l;
}

// ---- zero-safety (spec §1.3) ---------------------------------------------------

bool ck_zero_safe(Ck *c, Ty *t) {
    if (!t) return false;
    if (t->kind == TY_ARRAY) {
        // W.0.2.3c: an array is zero-safe exactly when its element
        // is (N zeroed positions)
        return ck_zero_safe(c, t->u.array.elem);
    }
    if (t->kind == TY_ATOMIC) {
        // W.0.2.3h §27-4: the atomic slot is zero-safe exactly
        // when its scalar is; Shared never (a reference)
        return ck_zero_safe(c, t->u.elem);
    }
    if (t->kind == TY_SHARED) return false;
    switch (t->kind) {
    case TY_BOOL: case TY_F32: case TY_F64:
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
    case TY_V128:   // W.0.2.3j §19.1: zeroed lanes are legal
        return true;
    case TY_APP: {
        const char *n = sym_str(t->u.app.name);
        if (strcmp(n, "Option") == 0) return true;   // None-first, any T
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        if (ts && ts->decl->kind == ND_ENUM) {
            if (ALEN(ts->decl->u.enum_.variants) == 0) return true;
            VariantDef *v0 = &ts->decl->u.enum_.variants[0];
            if (v0->form == 0) return true;
            if (v0->form == 1) {
                for (usize i = 0; i < ALEN(v0->tuple_tys); i++)
                    if (!ck_zero_safe(c, v0->tuple_tys[i])) return false;
                return true;
            }
            for (usize i = 0; i < ALEN(v0->fields); i++)
                if (!ck_zero_safe(c, v0->fields[i].ty)) return false;
            return true;
        }
        return false;
    }
    default:
        return false;
    }
}

// ---- the ? channel law (§12) ------------------------------------------------------

// kind: 'N' Option, 'E' Result; op is the ?-operand's type (the
// Result's error payload must be EXACTLY the propagated type)
bool ck_q_channel_ok(Ck *c, Node *e, char kind, Ty *op) {
    Ty *ret = c->cur ? c->cur->ret : NULL;
    if (!ret || ret->kind != TY_APP) goto bad;
    if (kind == 'N') {
        if (strcmp(sym_str(ret->u.app.name), "Option") != 0) goto bad;
        return true;
    }
    if (strcmp(sym_str(ret->u.app.name), "Result") != 0) goto bad;
    if (op && ALEN(op->u.app.args) == 2 && ALEN(ret->u.app.args) == 2
        && !ty_eq(op->u.app.args[1], ret->u.app.args[1])) {
        // B1 (§12): the From ring — the failure converts through
        // exactly ONE visible impl From[E] for F, never chained;
        // the emit calls the member in the failure arm
        Node *fm = ck_from_method(c, ret->u.app.args[1],
                                  op->u.app.args[1], c->cur_mod);
        if (!fm) {
            diag_err(e->span, "'?' on Result[%s, %s] propagates out "
                     "of a function whose error type is '%s' — no "
                     "visible From[%s] for %s (§12)",
                     ty_fmt(op->u.app.args[0]),
                     ty_fmt(op->u.app.args[1]),
                     ty_fmt(ret->u.app.args[1]),
                     ty_fmt(op->u.app.args[1]),
                     ty_fmt(ret->u.app.args[1]));
            return false;
        }
        sem_of(e)->q_from = fm;
    }
    return true;
bad:
    diag_err(e->span, "'?' on %s propagates out of a function returning "
             "the same channel", kind == 'N' ? "Option" : "Result");
    return false;
}

// the W.D7b path equality: same segment count, each Sym equal
// (a non-path on either side is never the target)
static bool stradv_same_path(Node *a, Node *t) {
    if (a->kind != ND_PATH || t->kind != ND_PATH) return false;
    usize na = ALEN(a->u.path.segs), nt = ALEN(t->u.path.segs);
    if (na != nt) return false;
    for (usize i = 0; i < na; i++)
        if (!sym_eq(a->u.path.segs[i], t->u.path.segs[i]))
            return false;
    return true;
}

// the W.D7b subtree scan: does the target path occur anywhere in
// the rebind's rhs? Binaries walk both operands (the parser
// folds parens — no paren nodes reach the checker); everything
// else is a leaf for this lint
static bool stradv_mentions(Node *n, Node *t) {
    if (!n) return false;
    if (n->kind == ND_PATH) return stradv_same_path(n, t);
    if (n->kind == ND_BINARY)
        return stradv_mentions(n->u.binary.l, t)
               || stradv_mentions(n->u.binary.r, t);
    return false;
}

static void ck_stmt(Ck *c, Node *s) {
    switch (s->kind) {
    case ND_LET: {
        if (s->u.let_.pat) {
            // W.0.2.3b: the destructuring let — the initializer types
            // the tuple, the pattern binds its elements (irrefutable)
            if (s->u.let_.ty) check_annotation_pub(c, s, s->u.let_.ty);
            Ty *ann = s->u.let_.ty;
            Ty *t = ck_expr(c, s->u.let_.init, ann);
            if (ann && !ty_eq(ann, t) && !ty_is_err(t)) {
                diag_err(s->span, "let is annotated '%s' but the "
                         "initializer has type '%s'", ty_fmt(ann),
                         ty_fmt(t));
                t = ann;
            }
            if (t->kind == TY_UNIT) {
                diag_err(s->span, "unit cannot be bound");
                t = ty_err();
            }
            if (t->kind != TY_TUPLE && !ty_is_err(t)) {
                diag_err(s->span, "a destructuring 'let' needs a tuple "
                         "initializer, found '%s'", ty_fmt(t));
                t = ty_err();
            }
            sem_of(s)->ty = t;
            // irrefutability + binder-name laws + the bindings
            check_binder_laws(c, s->u.let_.pat);
            if (!pattern_is_irrefutable_tuple(c, s->u.let_.pat)) {
                diag_err(s->u.let_.pat->span, "a destructuring 'let' "
                         "pattern must be irrefutable (binders, '_', or "
                         "nested irrefutable tuple patterns)");
                c->ok = false;
            }
            // same-scope collisions with prior names (the pattern's
            // own duplicates are check_binder_laws' error above);
            // syntactic — the bindings do not exist yet
            Sym *names = binder_set(s->u.let_.pat);
            for (Local *l = c->cur->locals; l && l->scope_marker != 1;
                 l = l->up)
                for (usize i = 0; i < ALEN(names); i++)
                    if (sym_eq(l->name, names[i])) {
                        diag_err(s->span, "'%s' is declared twice in "
                                 "this scope", sym_str(names[i]));
                        break;
                    }
            bool save = c->let_pat;
            c->let_pat = true;
            bind_pattern(c, s->u.let_.pat, t, NULL);
            c->let_pat = save;
            return;
        }
        if (s->u.let_.ty) check_annotation_pub(c, s, s->u.let_.ty);
        Ty *ann = s->u.let_.ty;
        Ty *t = ck_expr(c, s->u.let_.init, ann);
        if (ann && !ty_eq(ann, t) && !ty_is_err(t)) {
            // D1 §32.1: the annotation-driven pair coercion — a dyn
            // pin takes a concrete initializer with a visible impl
            // (the local seats at the dyn type; the pair rides the
            // emit cut)
            if (ann->kind == TY_DYN && ck_dyn_coerce(c, s->span, ann, t)) {
                t = ann;
            } else {
                diag_err(s->span, "let '%s' is annotated '%s' but the initializer "
                         "has type '%s'", sym_str(s->u.let_.name),
                         ty_fmt(ann), ty_fmt(t));
                t = ann;
            }
        }
        if (!ann) t = t->kind == TY_ERR ? ty_err() : t;
        if (t->kind == TY_UNIT) {
            diag_err(s->span, "unit cannot be bound");
            t = ty_err();
        }
        // same-scope double let (inner shadowing is legal)
        for (Local *l = c->cur->locals; l && l->scope_marker != 1; l = l->up)
            if (sym_eq(l->name, s->u.let_.name)) {
                diag_err(s->span, "'%s' is declared twice in this scope",
                         sym_str(s->u.let_.name));
                break;
            }
        // W.D7b lint: a binding named like a prelude variant —
        // the bare name reads as a constructor to pattern readers
        if (sym_is_prelude_variant(s->u.let_.name)) {
            diag_warn(s->span, "let '%s' shares a prelude variant's name; "
                      "readers will misread the bare name as a constructor",
                      sym_str(s->u.let_.name));
        }
        Local *nl = push_local(c, s->u.let_.name, t, s->u.let_.is_mut, s);
        // W.0.2.4a: a bare-literal let with no annotation stays
        // OPEN — a later use site may freeze the width
        {
            bool neg = false;
            if (!ann && oin_open_init(s->u.let_.init, &neg))
                nl->open_lit = true;
        }
        sem_of(s)->ty = t;
        return;
    }
    case ND_ASSIGN: {
        ck_assign_mut_law(c, s);
        // lvalue type
        Node *lhs = s->u.assign.lhs;
        // §28.2-2: a store rebinds the slot — a consumed Iterator
        // binding is usable again once a fresh value lands in it
        if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1) {
            bool through = false;
            Local *root = lvalue_root_local(c, lhs, &through);
            if (root) root->consumed = false;
        }
        // W.0.2.3c: an array element store targets the binding's
        // own slots — the receiver must be a local path (a row
        // read through a field or element would store into the
        // copy and vanish)
        if (lhs->kind == ND_INDEX) {
            Sem *as0 = sem_of(lhs->u.index.recv);
            if (as0 && as0->ty && as0->ty->kind == TY_ARRAY
                && !(lhs->u.index.recv->kind == ND_PATH
                     && ALEN(lhs->u.index.recv->u.path.segs) == 1)) {
                diag_err(lhs->span, "an array element store targets a "
                         "local binding in 0.2.x (the receiver here is "
                         "not one; load it into a local first)");
            }
        }
        Ty *lt = ck_expr(c, lhs, NULL);
        Ty *rt = ck_expr(c, s->u.assign.rhs, lt);
        // 11a-r2's review: the rhs check may itself have frozen
        // an open lhs binding (s = s + u froze s inside the binop
        // before this pair compared) — re-read the local before
        // comparing, so the assignment demand agrees with the
        // freeze the operator already made
        if (lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1
            && !ty_eq(lt, rt) && !ty_is_err(lt) && !ty_is_err(rt)) {
            bool through = false;
            Local *rl = lvalue_root_local(c, lhs, &through);
            if (rl && rl->ty && !ty_eq(rl->ty, lt)) {
                lt = rl->ty;
                sem_of(lhs)->ty = lt;
            }
        }
        if (!ty_eq(lt, rt) && !ty_is_err(lt) && !ty_is_err(rt)) {
            // W.0.2.4a: an OPEN bare-literal binding on the lhs
            // freezes to the typed rhs — the re-check agrees
            if (oin_bin_freeze(c, lhs, s->u.assign.rhs, lt, rt)) {
                Ty *lt2 = ck_expr(c, lhs, NULL);
                Ty *rt2 = ck_expr(c, s->u.assign.rhs, lt2);
                if (ty_eq(lt2, rt2)) {
                    sem_of(lhs)->ty = lt2;
                    // fall through the mut-law path below with the
                    // frozen type (lt unused further — rebind)
                    lt = lt2;
                }
            } else if (lt->kind == TY_DYN && rt->kind == TY_APP
                       && ck_dyn_coerce(c, s->u.assign.rhs->span, lt, rt)) {
                // D1 §32.1's ASSIGNMENT COERCION: a dyn-typed slot
                // rebinds to a fresh CONCRETE value through the pair
                // (the let seat's own law at the assignment seat; the
                // emit materializes at the store, the old pair's +1
                // dies through the ordinary rc overwrite path)
            } else {
            // the named refusal (the self twin's law): a 1-seg
            // path lhs names the binding; a store-through names
            // its root; anything else keeps the generic pair
            Node *lh = s->u.assign.lhs;
            if (lh->kind == ND_PATH && ALEN(lh->u.path.segs) == 1)
                diag_err(s->span, "the assignment to '%s' wants '%s', "
                         "got '%s'", sym_str(lh->u.path.segs[0]),
                         ty_fmt(lt), ty_fmt(rt));
            else {
                bool thr = false;
                Local *rl = lvalue_root_local(c, lh, &thr);
                if (rl)
                    diag_err(s->span, "the store through '%s' wants '%s', "
                             "got '%s'", sym_str(rl->name),
                             ty_fmt(lt), ty_fmt(rt));
                else
                    diag_err(s->span, "assignment types differ ('%s' vs '%s')",
                             ty_fmt(lt), ty_fmt(rt));
            }
            }
        }
        // W.D7b lint (retargeted 2026-12-04 on the A/B/D bench):
        // the plain self-rebind's fast shapes stay silent — the
        // compound 'x += …' (~1.1 ms/pass) and the single
        // 'x = x + …' (~1.5 ms/pass: the store lane consumes the
        // left operand's block) both ride kernel build_append's
        // in-place law (heap-resident, rc==1, tail fits the cap).
        // The CHAIN is the quadratic shape ('x = x + a + b', or
        // 'x = small + x'): the chain's intermediate holds rc>1
        // and breaks the in-place law, so strcat2 fresh-allocates
        // and recopies the whole string every step — measured
        // ~300-600 ms/pass against the append lane at the 468KB,
        // 8962-row manifest scale under wasmtime (the ByteBuf
        // per-byte fold: ~1.8 ms/pass)
        if (s->u.assign.plain && lt->kind == TY_STRING) {
            Node *slh = s->u.assign.lhs;
            Node *srh = s->u.assign.rhs;
            // the fast single-concat shape 'x = x + …' — the
            // store consumes the left operand's block
            bool fast = srh->kind == ND_BINARY
                        && srh->u.binary.op == OP_ADD
                        && stradv_same_path(srh->u.binary.l, slh);
            if (!fast && stradv_mentions(srh, slh)) {
                diag_warn(s->span, "string rebuilt from itself "
                          "across 'x = x + …' recopies the whole "
                          "string every step (quadratic); a "
                          "compound 'x += …' append rides the "
                          "in-place lane");
            }
        }
        return;
    }
    case ND_RETURN: {
        Ty *ret = c->cur->ret;
        if (s->is_become) {
            // §28.1-1: the operand is a call
            if (!s->u.expr1 || (s->u.expr1->kind != ND_CALL
                                && s->u.expr1->kind != ND_METHOD)) {
                diag_err(s->span, "a 'become' operand is a call "
                         "('become f(args);')");
                c->ok = false;
            }
            // §28.1-5: tail position only — the last statement of
            // the fn's value path
            bool in_tail = false;
            for (usize i = 0; i < ALEN(c->cur->tail_stmts); i++)
                if (c->cur->tail_stmts[i] == s) { in_tail = true; break; }
            if (!in_tail) {
                diag_err(s->span, "a 'become' is legal only in tail "
                         "position (the last statement of the fn's "
                         "value path — where a 'return' could stand "
                         "as the fn's answer)");
                c->ok = false;
            }
        }
        if (s->u.expr1) {
            Ty *t = ck_expr(c, s->u.expr1, ret);
            if (!ty_eq(t, ret) && !ty_is_err(t))
                diag_err(s->span, "return type '%s' does not match '%s'",
                         ty_fmt(t), ty_fmt(ret));
        } else if (ret->kind != TY_UNIT) {
            diag_err(s->span, "this function returns '%s'; return needs a value",
                     ty_fmt(ret));
        }
        return;
    }
    case ND_DEFER: {
        if (s->u.expr1 && s->u.expr1->kind == ND_ASSIGN) {
            ck_stmt(c, s->u.expr1);   // the defer lvalue op= form
            return;
        }
        ck_expr(c, s->u.expr1, NULL);
        return;
    }
    case ND_BREAK:
    case ND_CONTINUE: {
        bool is_brk = s->kind == ND_BREAK;
        // B3 (W.R19): the target resolves on the loop stack — the
        // innermost entry, or the labeled one. Sibling labels and
        // enclosing-fn labels (through a closure body, whose stack
        // starts empty) refuse here; the old flat per-fn label set
        // passed both, and the emitter's missing frame made the
        // break fall through as a silent no-op.
        LoopCk *target = NULL;
        for (usize i = ALEN(c->cur->loops); i > 0; i--) {
            LoopCk *le = &c->cur->loops[i - 1];
            if (s->u.br.label.id == 0 || sym_eq(le->label, s->u.br.label)) {
                target = le;
                break;
            }
        }
        if (!target) {
            if (s->u.br.label.id)
                diag_err(s->span, "unknown label '%s'", sym_str(s->u.br.label));
            else
                diag_err(s->span, is_brk ? "'break' outside a loop"
                                         : "'continue' outside a loop");
            return;
        }
        if (is_brk && s->u.br.expr) {
            Ty *vt = ck_expr(c, s->u.br.expr, NULL);
            if (!target->is_loop) {
                diag_err(s->u.br.expr->span,
                         "a break targeting 'while'/'for' carries no value "
                         "(they are unit)");
            } else if (target->ty && !ty_eq(target->ty, vt)
                       && !ty_is_err(vt) && !ty_is_err(target->ty)) {
                diag_err(s->u.br.expr->span,
                         "the loop's break values disagree ('%s' vs '%s')",
                         ty_fmt(target->ty), ty_fmt(vt));
            } else if (!target->ty) {
                if (target->has_unit) {
                    diag_err(s->u.br.expr->span,
                             "the loop's break values disagree (unit vs '%s')",
                             ty_fmt(vt));
                } else {
                    target->ty = vt;
                    target->has_val = true;
                }
            }
        } else if (is_brk && !s->u.br.expr) {
            // the unit break against a value-carrying loop (the law:
            // every break that targets it must agree, in either order)
            if (target->has_val)
                diag_err(s->span,
                         "a break targeting this loop must carry a value");
            else
                target->has_unit = true;
        }
        return;
    }
    case ND_IF:
        ck_expr(c, s, NULL);
        return;
    case ND_WHILE: {
        // B3: while joins the stack as a unit target (a value-break
        // against it refuses; plain/labeled bare breaks resolve)
        LoopCk le = { s->u.loop_.label, NULL, false, false, false };
        APUSH(c->cur->loops, le);
        Ty *cond = ck_expr(c, s->u.loop_.cond, ty_new(TY_BOOL));
        if (cond->kind != TY_BOOL)
            diag_err(s->u.loop_.cond->span, "the condition must be bool");
        // W.R5 cut 2: a `i < len(s)` guard proves `s[i]` for the
        // iteration prefix before any write to i or rebinding of
        // s — mark what proves, leave everything else checked.
        // The signed (cast) form proves nothing HERE — cut 3's
        // block-level pass owns it (the sign induction needs the
        // anchor and the write region of the enclosing block).
        // W.R19 C1: the marking walks AFTER the body's check — the
        // identity-keyed walk reads the index's resolved binding
        // (a shadow binder named alike is a different local and
        // never inherits the proof), and the sems exist only once
        // the body has been checked
        ck_stmt(c, s->u.loop_.body);
        {
            GuardPair gp;
            if (guard_pair_of(s->u.loop_.cond, &gp) && !gp.signed_form) {
                Sym *written = NULL;
                mark_guarded_stmts(s->u.loop_.body, &gp, 1, &written);
            }
        }
        arr_pop_(c->cur->loops);
        return;
    }
    case ND_LOOP: {
        // B3: the loop joins the break-resolution stack; its type
        // fills from the body's breaks (the entry stays addressable
        // through the whole body check)
        LoopCk le = { s->u.loop_.label, NULL, false, false, true };
        APUSH(c->cur->loops, le);
        ck_stmt(c, s->u.loop_.body);
        arr_pop_(c->cur->loops);
        return;
    }
    case ND_FOR: {
        // W.R6: desugar re-checks every piece exactly once through
        // the rewritten block; validation reads the temps' sems
        // (stmts[0] = the sequence / lo bound, stmts[1] = the hi)
        bool range_mode = s->u.for_.hi != NULL;
        Span iter_span = s->u.for_.iter ? s->u.for_.iter->span : SPAN_NONE;
        bool iter_mode = false;
        Local *moved = NULL;
        if (!range_mode && s->u.for_.iter) {
            // §28.2-1: an Iterator operand takes the protocol
            // desugar. The mode rides a probe of the operand's
            // type with diagnostics HELD — the real check through
            // the temp reports each error exactly once (the probe
            // is side-effect-idempotent: sems set, instantiations,
            // instance records and captures all dedupe)
            diag_hold_begin();
            Ty *st = ck_expr(c, s->u.for_.iter, NULL);
            diag_hold_end();
            Node *it_trait = prelude_trait(c, "Iterator");
            if (st && st->kind == TY_APP && it_trait
                && ck_impl_visible(c, it_trait, st, c->cur_mod)) {
                iter_mode = true;
                if (s->u.for_.iter->kind == ND_PATH
                    && ALEN(s->u.for_.iter->u.path.segs) == 1) {
                    Sem *r = sem_of(s->u.for_.iter);
                    if (r && r->local && r->loc) moved = r->loc;
                }
            }
            // F4: a CONTAINER operand — a receiver whose items()
            // answers a slice — takes the index-loop desugar over
            // that slice (R6's own law: no iterator machinery).
            // The probe rides the same side-effect-idempotent
            // hold (the Iterator probe's law); on a hit the
            // operand REWRITES to the method call and the slice
            // desugar below owns it whole. Vec rides this seat
            // directly; a container whose items() answers a Vec
            // (HashSet) composes through its own `for x in
            // c.items()` — one hop, never a hidden chain
            if (!iter_mode && s->u.for_.iter && !ty_is_err(st)) {
                Node *mc = node_new(ND_METHOD, s->u.for_.iter->span);
                mc->u.method.recv = s->u.for_.iter;
                mc->u.method.name = intern("items");
                diag_hold_begin();
                Ty *pt = ck_expr(c, mc, NULL);
                diag_hold_end();
                if (pt && pt->kind == TY_SLICE) {
                    s->u.for_.iter = mc;
                }
            }
            // W.0.4.0 §30.5 (2d): a TVAR operand bounded by the
            // prelude's Iterator takes the protocol desugar too —
            // the bound copy types from the impl's pin at the
            // instantiation; inside the abstract body the loop
            // variable rides the symbolic projection (operators
            // refuse per §30.3 until the clone's re-check)
            if (st && st->kind == TY_VAR && it_trait && !iter_mode) {
                Node *cfn = c->cur ? c->cur->fn : NULL;
                if (cfn) {
                    for (usize g = 0;
                         g < ALEN(cfn->u.fn.gparams) && !iter_mode; g++) {
                        if (!sym_eq(cfn->u.fn.gparams[g].name,
                                    st->u.var)) continue;
                        for (usize b = 0;
                             b < ALEN(cfn->u.fn.gparams[g].bounds); b++) {
                            TypeSym *bts = ck_lookup_type(
                                c, c->cur_mod,
                                cfn->u.fn.gparams[g].bounds[b]);
                            if (bts && bts->decl == it_trait)
                                iter_mode = true;
                        }
                    }
                }
                if (iter_mode
                    && s->u.for_.iter->kind == ND_PATH
                    && ALEN(s->u.for_.iter->u.path.segs) == 1) {
                    Sem *r = sem_of(s->u.for_.iter);
                    if (r && r->local && r->loc) moved = r->loc;
                }
            }
        }
        // CUT 11a: a BARE LITERAL range bound adapts to the other
        // bound's type — the §20 want-adaptation granted at index
        // sites, extended to the range position (`0..n` with n:
        // usize types 0 as usize; both-literal ranges keep the i32
        // default). The temp's let annotation carries the want into
        // the desugared bound; the probe is side-effect-idempotent
        // (the iter-mode probe's own law — sems set, instantiations,
        // instance records and captures all dedupe).
        Ty *lo_ann = NULL, *hi_ann = NULL;
        if (range_mode) {
            bool lo_lit = range_bound_is_literal(s->u.for_.iter);
            bool hi_lit = range_bound_is_literal(s->u.for_.hi);
            if (lo_lit != hi_lit) {
                diag_hold_begin();
                Ty *other = ck_expr(c, lo_lit ? s->u.for_.hi
                                              : s->u.for_.iter, NULL);
                diag_hold_end();
                if (ty_is_int(other)) {
                    // CUT 11c law 3's adaptive arm: a NEGATED literal
                    // cannot adopt an unsigned type at the range
                    // position (11a's window is hours old — no legacy
                    // program sits here; make's count rides 0.3.0)
                    Node *lit_side = lo_lit ? s->u.for_.iter : s->u.for_.hi;
                    bool neg = lit_side->kind == ND_UNARY
                               && lit_side->u.unary.op == UN_NEG;
                    if (neg && (other->kind == TY_U8
                                || other->kind == TY_U16
                                || other->kind == TY_U32
                                || other->kind == TY_U64
                                || other->kind == TY_USIZE)) {
                        diag_err(lit_side->span,
                                 "a negated literal cannot be '%s'",
                                 ty_fmt(other));
                    } else {
                        if (lo_lit) lo_ann = other;
                        else hi_ann = other;
                    }
                }
            } else if (lo_lit && hi_lit
                       && range_bound_is_bare_lit(s->u.for_.iter)
                       && range_bound_is_bare_lit(s->u.for_.hi)) {
                // CUT 11a-r2 (0.3.0's breaking window, the range
                // tail): BOTH bounds bare literals — the range
                // defaults to USIZE, not i32 (§20; a suffixed
                // bound keeps the old no-adapt path, so `1..10i32`
                // is the registered escape). A NEGATED bound refuses
                // by name — the default is an unsigned site
                // (syntax §2.2 law 3's arm)
                Node *neg_side = NULL;
                if (s->u.for_.iter->kind == ND_UNARY
                    && s->u.for_.iter->u.unary.op == UN_NEG)
                    neg_side = s->u.for_.iter;
                if (!neg_side && s->u.for_.hi->kind == ND_UNARY
                    && s->u.for_.hi->u.unary.op == UN_NEG)
                    neg_side = s->u.for_.hi;
                if (neg_side) {
                    diag_err(neg_side->span,
                             "a negated literal cannot be 'usize'");
                } else {
                    lo_ann = ty_new(TY_USIZE);
                    hi_ann = lo_ann;
                }
            }
        }
        desugar_for(s, iter_mode, lo_ann, hi_ann);
        // re-run the statement as its desugared block (the pieces
        // each get checked exactly once, through the temps)
        ck_stmt(c, s);
        if (iter_mode) {
            // §28.2-2: the operand's value moved into the loop —
            // the binding it named reads-after-refuses (a store
            // rebinds and clears the mark)
            if (moved) moved->consumed = true;
            return;
        }
        Ty *st = sem_of(s->u.block.stmts[0]->u.let_.init)->ty;
        if (range_mode) {
            Ty *ht = sem_of(s->u.block.stmts[1]->u.let_.init)->ty;
            bool int_ok = st->kind == TY_I8 || st->kind == TY_I16
                          || st->kind == TY_I32 || st->kind == TY_I64
                          || st->kind == TY_U8 || st->kind == TY_U16
                          || st->kind == TY_U32 || st->kind == TY_U64
                          || st->kind == TY_USIZE;
            if (!int_ok && !ty_is_err(st))
                diag_err(iter_span,
                         "a range's bounds must be integers, got '%s'",
                         ty_fmt(st));
            if (!ty_eq(st, ht) && !ty_is_err(ht) && !ty_is_err(st))
                diag_err(s->u.block.stmts[1]->u.let_.init->span,
                         "a range's bounds must have the same type "
                         "('%s' vs '%s')", ty_fmt(st), ty_fmt(ht));
        } else {
            if (st->kind != TY_SLICE && !ty_is_err(st))
                diag_err(iter_span,
                         "'for' iterates a slice (or a range with '..'); "
                         "'%s' is not one", ty_fmt(st));
        }
        return;
    }
    case ND_MATCH:
        ck_match(c, s, NULL);   // exhaustiveness is B4.3's law
        return;
    case ND_BLOCK:
        ck_block(c, s, NULL);
        return;
    case ND_UNSAFE: {
        // W.R11: the unsafe window — the body checks as a block
        // with the intrinsic gate open; the flag is lexical (a
        // closure inside still sees it — UB discipline is the
        // programmer's, not the checker's job to intersect)
        bool save = c->in_unsafe;
        c->in_unsafe = true;
        ck_block(c, s->u.expr1, NULL);
        c->in_unsafe = save;
        return;
    }
    case ND_EXPR_STMT:
        ck_expr(c, s->u.expr1, NULL);
        return;
    default:
        return;
    }
}

Ty *ck_block(Ck *c, Node *b, Ty *want) {
    Sem *s = sem_of(b);
    Local marker;
    memset(&marker, 0, sizeof marker);
    marker.scope_marker = 1;
    marker.up = c->cur->locals;
    c->cur->locals = &marker;
    // W.0.2.4a: the statement tail rides the checker while the
    // block iterates — an open bare-literal let reads it
    Node **save_blk = c->cur_blk;
    usize save_n = c->cur_blk_n, save_i = c->cur_blk_i;
    // 11a-r2's nested-demand reach: the frame chain entry this
    // block rides (cur_blk trio stays the top frame's mirror —
    // every pre-chain reader sees no change). The push reuses
    // high-water slots; the matching pop is a depth drop
    OinFrame *save_chain = c->oin_chain;
    usize save_depth = c->oin_depth;
    OinFrame fr = { .blk = b, .stmts = b->u.block.stmts,
                    .n = ALEN(b->u.block.stmts), .i = 0 };
    if (c->oin_depth == ALEN(c->oin_chain)) APUSH(c->oin_chain, fr);
    else c->oin_chain[c->oin_depth] = fr;
    c->oin_depth++;
    c->cur_blk = b->u.block.stmts;
    c->cur_blk_n = ALEN(b->u.block.stmts);
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++) {
        c->cur_blk_i = i;
        c->oin_chain[c->oin_depth - 1].i = i;
        ck_stmt(c, b->u.block.stmts[i]);
    }
    // W.0.2.4a: the TAIL checks one past the last statement — a
    // demand site there must read let_idx < cur_blk_i (a unit
    // body's trailing while rides the tail, not the stmt list)
    if (b->u.block.tail) c->cur_blk_i = c->cur_blk_n;
    c->cur_blk = save_blk;
    c->cur_blk_n = save_n;
    c->cur_blk_i = save_i;
    c->oin_chain = save_chain;
    c->oin_depth = save_depth;
    Ty *t = ty_unit();
    if (b->u.block.tail) {
        c->cur_blk = b->u.block.stmts;
        c->cur_blk_n = ALEN(b->u.block.stmts);
        c->cur_blk_i = c->cur_blk_n;
        // the tail re-entry rides its own frame (position one
        // past the last statement)
        OinFrame tf = { .blk = b, .stmts = b->u.block.stmts,
                        .n = ALEN(b->u.block.stmts),
                        .i = ALEN(b->u.block.stmts) };
        if (c->oin_depth == ALEN(c->oin_chain)) APUSH(c->oin_chain, tf);
        else c->oin_chain[c->oin_depth] = tf;
        c->oin_depth++;
        t = ck_expr(c, b->u.block.tail, want);
        c->oin_chain = save_chain;
        c->oin_depth = save_depth;
        c->cur_blk = save_blk;
        c->cur_blk_n = save_n;
        c->cur_blk_i = save_i;
        if (s->diverges == false && b->u.block.tail)
            s->diverges = sem_of(b->u.block.tail)->diverges;
    }
    // a block never continues when a statement in it never continues
    if (!s->diverges) {
        for (usize i = 0; i < ALEN(b->u.block.stmts); i++)
            if (ck_never_continues(c, b->u.block.stmts[i])) {
                s->diverges = true;
                break;
            }
    }
    // W.R5 cut 3: the signed idiom's proof runs here, where the
    // block's statement list (the anchor + the write region) is
    // in hand
    wr5_signed_block_pass(b);
    // W.R5 cut 6: the const-width window sweep — the block's
    // fixed-length bindings prove their constant-index accesses
    wr5_const_width_pass(b);
    c->cur->locals = marker.up;
    return sem_set(b, t)->ty;
}

// ---- the definite-exit law (§17) --------------------------------------------------

static bool block_never_continues(Ck *c, Node *b) {
    Sem *s = sem_of(b);
    if (s->diverges) return true;
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++)
        if (ck_never_continues(c, b->u.block.stmts[i])) return true;
    return false;
}

bool ck_never_continues(Ck *c, Node *stmt) {
    if (!stmt) return false;
    switch (stmt->kind) {
    case ND_RETURN:
        return true;
    case ND_EXPR_STMT:
        return sem_of(stmt->u.expr1)->diverges;
    case ND_UNSAFE:
        // W.R11: the window's exit-ness IS its body's
        return block_never_continues(c, stmt->u.expr1);
    case ND_LET:
        return stmt->u.let_.init && sem_of(stmt->u.let_.init)->diverges;
    case ND_ASSIGN:
        return sem_of(stmt->u.assign.rhs)->diverges;
    case ND_DEFER:
        return sem_of(stmt->u.expr1)->diverges;
    case ND_IF: {
        if (!stmt->u.if_.else_blk) return false;
        bool t = stmt->u.if_.then_blk->kind == ND_BLOCK
                     ? block_never_continues(c, stmt->u.if_.then_blk)
                     : ck_never_continues(c, stmt->u.if_.then_blk);
        bool e = stmt->u.if_.else_blk->kind == ND_IF
                     ? ck_never_continues(c, stmt->u.if_.else_blk)
                     : block_never_continues(c, stmt->u.if_.else_blk);
        return t && e;
    }
    case ND_MATCH: {
        // exhaustive with every arm never continuing (exhaustiveness
        // itself is B4.3; here we require a `_` arm or all-variant
        // coverage reported by the pattern layer — conservative: an
        // arm set containing `_`)
        bool has_catch_all = false;
        for (usize i = 0; i < ALEN(stmt->u.match_.arms); i++)
            if (stmt->u.match_.arms[i]->u.arm.pat->kind == ND_PAT_WILD)
                has_catch_all = true;
        if (!has_catch_all) return false;
        for (usize i = 0; i < ALEN(stmt->u.match_.arms); i++) {
            Node *body = stmt->u.match_.arms[i]->u.arm.body;
            if (body->kind == ND_BLOCK) {
                if (!block_never_continues(c, body)) return false;
            } else if (!sem_of(body)->diverges) {
                return false;
            }
        }
        return true;
    }
    case ND_LOOP: {
        // conservatively: any break inside makes it continue
        return !loop_has_break(stmt);
    }
    default:
        return false;
    }
}

// A break binds its label's loop, or the innermost when unlabeled.
static bool walk_has_break(Node *n, Sym target, bool any) {
    if (!n) return false;
    switch (n->kind) {
    case ND_BREAK:
        return any ? true : (!n->u.br.label.id || sym_eq(n->u.br.label, target));
    case ND_CLOSURE:
        return false;   // breaks never cross function boundaries
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            if (walk_has_break(n->u.block.stmts[i], target, any)) return true;
        return walk_has_break(n->u.block.tail, target, any);
    case ND_UNSAFE:
        return walk_has_break(n->u.expr1, target, any);
    case ND_IF:
        return walk_has_break(n->u.if_.cond, target, any)
               || walk_has_break(n->u.if_.then_blk, target, any)
               || walk_has_break(n->u.if_.else_blk, target, any);
    case ND_WHILE:
    case ND_LOOP: {
        // nested loop: its own breaks bind IT, not us — but a labeled
        // break naming our label inside it still binds us
        Sym inner = n->u.loop_.label;
        if (inner.id && walk_has_break(n->u.loop_.body, target, any)) return true;
        if (!inner.id) return false;   // unlabeled inner swallows all breaks
        return false;
    }
    case ND_FOR: {
        Sym inner = n->u.for_.label;
        if (inner.id && walk_has_break(n->u.for_.body, target, any)) return true;
        return false;   // unlabeled inner swallows all breaks
    }
    case ND_MATCH:
        if (walk_has_break(n->u.match_.scrutinee, target, any)) return true;
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            if (n->u.match_.arms[i]->u.arm.guard
                && walk_has_break(n->u.match_.arms[i]->u.arm.guard, target, any))
                return true;
            if (walk_has_break(n->u.match_.arms[i]->u.arm.body, target, any))
                return true;
        }
        return false;
    default:
        return false;
    }
}

bool loop_has_break(Node *loop) {
    return walk_has_break(loop->u.loop_.body, loop->u.loop_.label, false);
}

// ---- function bodies -----------------------------------------------------------------

// W.0.2.3i3 (§28.1-5): the tail-position set — the statements a
// 'become' may occupy. The fn body's last statement is one; the
// tail-transparent statements (if/else blocks, match arms, plain
// blocks, unsafe windows) pass it to their own last statements.
// A block with a tail expression marks nothing (its value
// speaks); loop and defer bodies never carry it (a become there
// is mid-flight, not the fn's tail); closures establish their
// own frame and their own set at their own ck_fn_body.
static void tail_set_walk(Node *n, Node ***out) {
    if (!n) return;
    switch (n->kind) {
    case ND_BLOCK: {
        if (n->u.block.tail) {
            // the block's value: an if/match EXPRESSION's branch
            // blocks still carry the fn's tail (a become-ending
            // branch never yields — the other arm's type IS the
            // value; anything else speaks for itself)
            Node *t = n->u.block.tail;
            if (t->kind == ND_IF || t->kind == ND_MATCH)
                tail_set_walk(t, out);
            return;
        }
        if (!ALEN(n->u.block.stmts)) return;
        Node *last = n->u.block.stmts[ALEN(n->u.block.stmts) - 1];
        APUSH(*out, last);
        tail_set_walk(last, out);
        return;
    }
    case ND_IF:
        tail_set_walk(n->u.if_.then_blk, out);
        tail_set_walk(n->u.if_.else_blk, out);
        return;
    case ND_MATCH:
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            Node *b = n->u.match_.arms[i]->u.arm.body;
            // statement-led arms (W.R7): the bare statement IS the
            // tail; only a return can be a become among them
            if (b && b->kind == ND_RETURN) APUSH(*out, b);
            else tail_set_walk(b, out);
        }
        return;
    case ND_UNSAFE:
        tail_set_walk(n->u.expr1, out);
        return;
    default:
        return;
    }
}

void ck_fn_body(Ck *c, Node *fn, Ty **param_tys, Ty *ret, Param *params,
                bool inherit_locals) {
    CkFn cf;
    memset(&cf, 0, sizeof cf);
    cf.fn = fn;
    cf.ret = ret;
    CkFn *saved = c->cur;
    cf.parent = saved;
    c->cur = &cf;
    // 11a-r2's nested-demand reach: a fn body starts its own
    // frame chain — a closure body (whose locals reach the outer
    // scope through the capture frame) must never freeze an outer
    // open binding: the capture copies the value at one width,
    // a mid-body freeze would emit the binding at two
    Node **save_blk = c->cur_blk;
    usize save_n = c->cur_blk_n, save_i = c->cur_blk_i;
    OinFrame *save_chain = c->oin_chain;
    usize save_depth = c->oin_depth;
    c->cur_blk = NULL;
    c->cur_blk_n = c->cur_blk_i = 0;
    c->oin_chain = NULL;
    c->oin_depth = 0;
    if (inherit_locals) {
        // closures see the enclosing chain (through the capture frame)
        cf.locals = saved->locals;
        cf.loops = NULL;   // B3: a closure body's loop stack starts empty
        cf.closure = fn;
    } else {
        c->cur->loops = NULL;   // B3: the fn body's own loop stack
    }
    c->cur->tail_stmts = NULL;
    tail_set_walk(fn->u.fn.body, &c->cur->tail_stmts);

    for (usize i = 0; i < ALEN(params); i++) {
        Ty *t = param_tys ? param_tys[i] : params[i].ty;
        if (!t) t = ty_err();
        // the variadic rest rides its callee side as a slice
        if (params[i].variadic && i + 1 == ALEN(params))
            t = ty_slice(t);
        Local *pl = push_local(c, params[i].name, t, params[i].is_mut, NULL);
        APUSH(cf.param_locals, pl);
    }

    Ty *tail = ck_block(c, fn->u.fn.body, ret);
    // W.R3 boot sync: the frame-slot marking runs once the whole
    // body is checked (every mention is in hand)
    wr3_frame_slot_pass(fn->u.fn.body, params, ALEN(params));
    bool diverges = sem_of(fn->u.fn.body)->diverges;
    if (ret->kind != TY_UNIT && !ty_eq(tail, ret) && !diverges
        && !ty_is_err(tail)) {
        diag_err(fn->u.fn.body->span, "the body must return '%s' but its tail "
                 "has type '%s'", ty_fmt(ret), ty_fmt(tail));
    }
    ck_record_param_locals(fn, cf.param_locals);
    c->cur_blk = save_blk;
    c->cur_blk_n = save_n;
    c->cur_blk_i = save_i;
    c->oin_chain = save_chain;
    c->oin_depth = save_depth;
    c->cur = saved;
}


// ---- B4.3: the mut view law (§14) ----------------------------------------------
//
// Stores go through handles (struct references, slices, strings) and
// require the ROOT binding to be mut; the view is shallow per binding.

static Local *lvalue_root_local(Ck *c, Node *lhs, bool *through_handle) {
    Node *n = lhs;
    *through_handle = false;
    while (n) {
        switch (n->kind) {
        case ND_PATH: {
            if (ALEN(n->u.path.segs) != 1) return NULL;
            Sem *r = ck_resolve_path(c, c->cur_mod, n->u.path.segs);
            if (r && r->local) return r->loc;
            return NULL;
        }
        case ND_FIELD:
        case ND_INDEX:
            *through_handle = true;
            n = n->kind == ND_FIELD ? n->u.field.recv : n->u.index.recv;
            continue;
        default:
            return NULL;
        }
    }
    return NULL;
}

void ck_assign_mut_law(Ck *c, Node *s) {
    bool through = false;
    Node *lh = s->u.assign.lhs;
    Local *root = lvalue_root_local(c, lh, &through);
    if (root && !root->is_mut) {
        if (lh->kind == ND_PATH && ALEN(lh->u.path.segs) == 1)
            diag_err(lh->span, "assignment to '%s' requires a mut "
                     "binding ('let mut')", sym_str(root->name));
        else
            diag_err(lh->span, "storing through '%s' requires a mut "
                     "binding ('let mut' or a mut parameter)",
                     sym_str(root->name));
        return;
    }
    // F3a (§6.4's rebind law): an assignment to a CAPTURED
    // binding writes the closure's copy — the write's visibility
    // is a lie (the captured handle is the shared view; through-
    // handle mutation is the visible path, a rebind never is).
    // Every closure boundary (marker 2) between the assignment
    // and the binding's home frame makes it a capture
    if (root) {
        for (Local *l = c->cur->locals; l; l = l->up) {
            if (l == root) break;
            if (l->scope_marker == 2) {
                diag_err(lh->span, "assignment to the captured "
                         "binding '%s' writes the closure's copy — "
                         "mutate through the handle or return a "
                         "value", sym_str(root->name));
                return;
            }
        }
    }
    // a const root is not a local — the mut law above cannot see
    // it (spec: a const is immutable and folded at compile time;
    // the assignment once fell through unchecked and the emitter
    // dropped the store silently)
    if (!root && lh->kind == ND_PATH && ALEN(lh->u.path.segs) == 1) {
        Sem *r = ck_resolve_path(c, c->cur_mod, lh->u.path.segs);
        if (r && r->item && r->item->kind == ND_CONST)
            diag_err(lh->span, "cannot assign to const '%s'",
                     sym_str(lh->u.path.segs[0]));
    }
}

// A receiver used for a mut-self method must itself be mut.
void ck_recv_mut_law(Ck *c, Node *recv, Node *method_call, Node *fn) {
    if (!ALEN(fn->u.fn.params)) return;
    Param *self = &fn->u.fn.params[0];
    if (!self->is_mut) return;
    bool through = false;
    Local *root = lvalue_root_local(c, recv, &through);
    (void)through;
    if (root && !root->is_mut) {
        diag_err(method_call->span,
                 "'%s' takes a mut receiver; the binding '%s' is not mut",
                 fn_display_name(fn), sym_str(root->name));
    }
}

bool ck_is_handle_ty(Ty *t) {
    if (!t) return false;
    if (t->kind == TY_SLICE || t->kind == TY_STRING) return true;
    if (t->kind == TY_APP) {
        // struct references only — enum types are values
        return true;   // refined by the caller against the decl kind
    }
    return false;
}

bool ck_handle_ty(Ck *c, Ty *t) {
    if (!t) return true;   // bare self: the owner decides (struct -> handle)
    if (t->kind == TY_SLICE || t->kind == TY_STRING) return true;
    if (t->kind == TY_APP) {
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        return ts && ts->decl->kind == ND_STRUCT;
    }
    return false;
}


// ---- B4.3: closure captures (§6.4) --------------------------------------------
//
// Any binding may be captured. Value locals capture by copy — a mut
// value capture is refused (two live paths to one mutable value);
// managed locals of all five kinds capture as shared views.

void ck_note_path_capture(Ck *c, Sem *r, Node *at) {
    if (!(r && r->local && r->loc && c->cur && c->cur->closure)) return;
    for (Local *l = c->cur->locals; l; l = l->up) {
        if (l == r->loc) return;   // same frame: no boundary crossed
        if (l->scope_marker == 2) {
            ck_note_capture(c, r->loc, at->span);
            return;
        }
    }
}

void ck_note_capture(Ck *c, Local *loc, Span sp) {
    if (!c->cur || !c->cur->closure) return;
    bool managed = loc->ty && (loc->ty->kind == TY_STRING
                               || loc->ty->kind == TY_SLICE
                               || loc->ty->kind == TY_WEAK
                               || loc->ty->kind == TY_FN
                               || loc->ty->kind == TY_SHARED
                               || loc->ty->kind == TY_ATOMIC);
    if (!managed && loc->ty && loc->ty->kind == TY_APP) {
        // struct references are managed; enums are values
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, loc->ty->u.app.name);
        managed = ts && ts->decl->kind == ND_STRUCT;
    }
    if (!managed && loc->is_mut) {
        diag_err(sp, "cannot capture the mut value binding '%s' — "
                 "rebind with a fresh 'let' first", sym_str(loc->name));
        return;
    }
    // every closure boundary between the use and the binding's home
    // frame must carry the value: the innermost reads it, each
    // enclosing one relays it into the next box out (marker 2 per
    // nested literal; blocks mark 1 and never count)
    usize crossed = 0;
    for (Local *l = c->cur->locals; l; l = l->up) {
        if (l == loc) break;
        if (l->scope_marker == 2) crossed++;
    }
    if (crossed == 0) return;
    CkFn *cf = c->cur;
    for (usize i = 0; i < crossed; i++) {
        if (!cf || !cf->closure) break;
        Sem *cs = sem_of(cf->closure);
        bool have = false;
        for (usize k = 0; k < ALEN(cs->captures); k++)
            if (cs->captures[k] == loc) { have = true; break; }
        if (!have) APUSH(cs->captures, loc);
        cf = cf->parent;
    }
}

Ty *ck_subst_ret(Ck *c, Node *fn, Ty *ret, Node *at, Ty *want) {
    if (!ALEN(fn->u.fn.gparams)) return ret;
    // recover the bindings by unifying the template params against
    // the recorded argument types at this site — under the seam's
    // FRESH tvar names (the variable-identity law, rung (3)): the
    // recorded sems carry the CALLER's types, and a caller tvar
    // sharing the callee's declared spelling must not alias it
    Subst *ren = NULL, *subs = NULL, *back = NULL;
    ck_fresh_subst(c, fn->u.fn.gparams, &ren, &subs, &back);
    if (at->kind == ND_METHOD && ALEN(fn->u.fn.params)) {
        // the receiver carries the owner's bindings — an arity-zero
        // method like Option.get binds T through the receiver alone
        Ty *w0 = ck_subst_ty(c, ck_subst_ty(c, fn->u.fn.params[0].ty,
                                            ren), subs);
        Sem *rs = sem_of(at->u.method.recv);
        if (w0 && rs && rs->ty) ck_unify(w0, rs->ty, &subs);
    }
    Node **args = at->kind == ND_CALL ? at->u.call.args : at->u.method.args;
    usize skip = at->kind == ND_METHOD ? 1 : 0;   // the receiver param
    for (usize a = 0; a < ALEN(args); a++) {
        if (a + skip >= ALEN(fn->u.fn.params)) break;
        Ty *pa = ck_subst_ty(c, ck_subst_ty(c, fn->u.fn.params[a + skip].ty,
                                            ren), subs);
        Sem *as = sem_of(args[a]);
        if (pa) ck_unify(pa, as->ty, &subs);
    }
    // the consumer's want binds what the arguments could not — the
    // var-nested instantiation law: inside a generic body a call
    // like Vec.default() carries NO receiver value and NO args, so
    // the element tvar stays open and the ret read 'Vec[T]'
    // against the annotation 'Vec[weak[T]]'. Unifying the
    // substituted ret against the want binds the open tvar THROUGH
    // the wrapper; the template ctx passes the GENERIC fn on to
    // the emit whole (the clone's re-check binds the concrete
    // types, its want carrying the same law)
    if (want) {
        Ty *r2 = ck_subst_ty(c, ck_subst_ty(c, ret, ren), subs);
        if (r2) ck_unify(r2, want, &subs);
    }
    return ck_subst_ty_fresh(c, ret, ren, subs, back);
}


// the args/elem walk for BODY annotations: rewrite nullary gparam
// names into tvars (the 'T' vs 'T' trap's own law) but DO NOT
// diagnose the named aggregates — the body walker's plain lookup
// lacks the use closure (battery_inc's Vec[CmpSlot] let resolves
// through the decl pass's law, not here; the first recursion
// bailed on it). TUPLE and FN ride the same law as the self
// computer's ty_gparamize (the ret-compare trap: a gparam
// inside (T, i32) stayed the raw nullary App and the body's
// return read render-identically wrong — the self side healed
// its own seat at 2c; boot's twin missed the walk, found by
// F3's Map.entries push)
static void normalize_tvar_arg(Ck *c, Ty *t) {
    if (!t) return;
    if (t->kind == TY_PAREN) {
        // W.R19 B2: the authored grouping unwraps IN PLACE wherever
        // an arg walk reaches it (the payload instantiation reads
        // the app's args directly)
        Ty *pin = t->u.elem;
        *t = *pin;
        normalize_tvar_arg(c, t);
        return;
    }
    if (t->kind == TY_APP) {
        if (!ALEN(t->u.app.args)
            && c->cur && c->cur->fn && ALEN(c->cur->fn->u.fn.gparams)) {
            for (usize g = 0; g < ALEN(c->cur->fn->u.fn.gparams); g++)
                if (sym_eq(c->cur->fn->u.fn.gparams[g].name,
                           t->u.app.name)) {
                    *t = *ty_var(t->u.app.name);
                    return;
                }
        }
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            normalize_tvar_arg(c, t->u.app.args[i]);
        return;
    }
    if (t->kind == TY_TUPLE) {
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            normalize_tvar_arg(c, t->u.tuple.elems[i]);
        return;
    }
    if (t->kind == TY_FN) {
        for (usize i = 0; i < ALEN(t->u.fn.params); i++)
            normalize_tvar_arg(c, t->u.fn.params[i]);
        normalize_tvar_arg(c, t->u.fn.ret);
        return;
    }
    // TY_PROJ's base is a NAME (Sym), not a Ty — boot's projection
    // unification is symbolic by name, so no nullary-App member
    // can hide inside it (the self's Ty-carrying base rebuilds;
    // boot's seat has nothing to walk)
    if (t->kind == TY_SLICE || t->kind == TY_WEAK
        || t->kind == TY_SHARED || t->kind == TY_ATOMIC) {
        normalize_tvar_arg(c, t->u.elem);
        return;
    }
}

// Let annotations validate in the walk (the pre-pass could not see
// comptime-dead branches).
void check_annotation_pub(Ck *c, Node *at, Ty *t) {
    if (!t) return;
    if (t->kind == TY_PAREN) {
        // W.R19 B2: the authored grouping unwraps IN PLACE (the
        // same law as check_annotation's own) — re-dispatch
        Ty *inner = t->u.elem;
        *t = *inner;
        check_annotation_pub(c, at, t);
        return;
    }
    if (t->kind == TY_DYN) {
        // D1's check cut (the coercion slice, 2026-11-12): the
        // body-side walker rides the same laws; the type is LEGAL
        // — the coercion at the use sites and the emit cut's
        // refusals own what follows
        ck_dyn_laws_pub(c, at, t);
        return;
    }
    if (t->kind == TY_ARRAY) {
        // W.0.2.3c: the early lane cap + the element refusals at
        // the BODY annotation site too (the decl walker has its
        // own copy — this one serves let/param annotations)
        Ty *el = t->u.array.elem;
        if (el && (el->kind == TY_WEAK || el->kind == TY_FN)) {
            diag_err(at->span, "array '%s': weak and fn elements "
                     "ride the weak-views wave", ty_fmt(t));
            c->ok = false;
            return;
        }
        if (t->u.array.n > 128) {
            diag_err(at->span, "array '%s' exceeds the inline cap "
                     "(N x element width <= 512 bytes and lanes "
                     "<= 128); a heap buffer (make, slices) is the "
                     "large path", ty_fmt(t));
            c->ok = false;
            return;
        }
        check_annotation_pub(c, at, el);
        return;
    }
    if (t->kind == TY_TUPLE) {
        // the tuple annotation walks its members (the same law as
        // the elem walk above — a (T, U) annotation in a generic
        // body normalizes its members or the let's confirm walks
        // render-identically wrong types)
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            check_annotation_pub(c, at, t->u.tuple.elems[i]);
        return;
    }
    if (t->kind == TY_APP) {
        // generic-context tvars NORMALIZE at body level: the raw
        // parse leaves the nullary path and ty_eq against the
        // signature's tvar fails render-identically (the known
        // 'T' vs 'T' trap — `let y: T = v;` in a generic body
        // refused with "'T' but the initializer has type 'T'")
        if (c->cur && c->cur->fn && ALEN(c->cur->fn->u.fn.gparams)) {
            for (usize g = 0; g < ALEN(c->cur->fn->u.fn.gparams); g++)
                if (sym_eq(c->cur->fn->u.fn.gparams[g].name, t->u.app.name)) {
                    *t = *ty_var(t->u.app.name);
                    return;
                }
        }
        // A6: the module-level alias expands IN PLACE (the same law
        // as check_annotation — the right side was validated at its
        // own declaration; the copy carries the home's resolution)
        {
            TypeSym *raw = ck_lookup_type_raw(c, c->cur_mod,
                                              t->u.app.name);
            if (raw && raw->decl->kind == ND_TYPE_SEAT
                && raw->decl->u.fn.ret) {
                if (ALEN(t->u.app.args)) {
                    diag_err(at->span, "the alias '%s' takes no type "
                             "arguments (a generic alias is reserved "
                             "to 0.5)", sym_str(t->u.app.name));
                    c->ok = false;
                    return;
                }
                *t = *raw->decl->u.fn.ret;
                check_annotation_pub(c, at, t);   // the expansion may
                                                  // nest (an alias to
                                                  // an alias) and its
                                                  // tvars normalize
                return;
            }
        }
        // W.R19 A5: the qualified form 'mod.Type[args]' — the same
        // seat check_annotation rides (the alias is the short form
        // of a qualified path; §4.4). The rewrite lands the leaf
        // name, so the let's confirm compares the resolved type
        const char *qn = t->u.app.name.id ? sym_str(t->u.app.name) : "";
        TypeSym *ts = NULL;
        if (qn[0] && strchr(qn, '.')) {
            ts = ck_resolve_qualified_type(c, at, c->cur_mod,
                                           t->u.app.name, t);
            if (!ts) {
                c->ok = false;
                return;
            }
            // the resolved world carries the leaf name (the source
            // printer keeps the authored spelling)
            t->u.app.name = intern(strrchr(qn, '.') + 1);
            t->u.app.decl = ts->decl;
        } else {
            ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
            if (!ts) {
                diag_err(at->span, "unknown type '%s'", ty_fmt(t));
                c->ok = false;
                return;
            }
            t->u.app.decl = ts->decl;
        }
        // the args/elem walk REWRITES gparams only (Vec[weak[T]]'s
        // T is inside two wrappers — the old pass-through never
        // reached it); their aggregate resolution stays the decl
        // pass's own law
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            normalize_tvar_arg(c, t->u.app.args[i]);
        return;
    }
    if (t->kind == TY_SLICE || t->kind == TY_WEAK
        || t->kind == TY_PAREN) {
        normalize_tvar_arg(c, t->u.elem);
        return;
    }
}


// The emitter binds param slots through these (CkFn frames die with
// the pass; the registry outlives it in the arena).
static Map *param_local_registry;

Local **ck_param_locals_of(Node *fn) {
    if (!param_local_registry) return NULL;
    return map_get(param_local_registry, arena_sprintf(g_ar, "f%llx",
                (unsigned long long)(uintptr_t)fn));
}

void ck_record_param_locals(Node *fn, Local **locals) {
    if (!param_local_registry) param_local_registry = map_new();
    map_put(param_local_registry,
            arena_sprintf(g_ar, "f%llx", (unsigned long long)(uintptr_t)fn),
            locals);
}
