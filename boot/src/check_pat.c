// check_pat.c — pattern bindings and the B4.3 laws: binder
// collection, bind_pattern, the binder-law/exhaustiveness
// checks, match, and the for/range desugaring family with its
// node builders. Cut from check_stmt.c at a pure seam (the
// file-size law's staged repayment); bodies verbatim, the
// cross-TU seats (bind_pattern, binder_set, check_binder_laws,
// pattern_is_irrefutable_tuple, desugar_for, the range-bound
// predicates) promoted to check_i.h.

#include "check_i.h"

static void check_pattern_form(Ck *c, Node *p, VariantDef *v);
static void check_exhaustive(Ck *c, Node *e, Ty *sc);


// collect a pattern's binder names -> the Local bound for them
static void collect_binders(Ck *c, Node *p, Map *into) {
    if (!p) return;
    switch (p->kind) {
    case ND_PAT_BIND: {
        Local *loc = sem_of(p)->loc;
        if (loc) map_put(into, sym_str(p->u.name), loc);
        return;
    }
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(p->u.elems); i++)
            collect_binders(c, p->u.elems[i], into);
        return;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(p->u.pat_var.pats); i++)
            collect_binders(c, p->u.pat_var.pats[i], into);
        return;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(p->u.pat_struct.fpats); i++)
            collect_binders(c, p->u.pat_struct.fpats[i], into);
        return;
    case ND_PAT_TUPLE:
        for (usize i = 0; i < ALEN(p->u.elems); i++)
            collect_binders(c, p->u.elems[i], into);
        return;
    default:
        return;
    }
}

void bind_pattern(Ck *c, Node *p, Ty *t, Map *reuse) {
    if (!p) return;
    sem_of(p)->ty = t;
    switch (p->kind) {
    case ND_PAT_WILD:
        return;
    case ND_PAT_BIND: {
        // syntax §7: bare by the scrutinee's type — a single-seg
        // name that matches one of the scrutinee enum's variants IS
        // that variant (unit form), never a binder; the enum wins
        // over any like-named binding
        if (t && t->kind == TY_APP) {
            TypeSym *bts = ck_lookup_type(c, c->cur_mod,
                                          t->u.app.name);
            Node *ben = bts && bts->decl->kind == ND_ENUM
                        ? bts->decl : NULL;
            if (ben)
                for (usize i = 0; i < ALEN(ben->u.enum_.variants); i++)
                    if (sym_eq(ben->u.enum_.variants[i].name,
                               p->u.name)) {
                        if (ben->u.enum_.variants[i].form != 0) {
                            diag_err(p->span, "variant '%s' carries a "
                                     "payload — bind it ('%s(...)')",
                                     sym_str(p->u.name),
                                     sym_str(p->u.name));
                            return;
                        }
                        p->kind = ND_PAT_VARIANT;
                        Sym vs = p->u.name;
                        // the union arms alias: clear before building
                        // the variant's segs array
                        memset(&p->u, 0, sizeof p->u);
                        APUSH(p->u.pat_var.segs, vs);
                        bind_pattern(c, p, t, reuse);
                        return;
                    }
        }
        if (reuse) {
            // an or-alternative re-binding: same name, same slot as
            // the first alternative's binder
            Local *hit = map_get(reuse, sym_str(p->u.name));
            if (hit) {
                sem_of(p)->loc = hit;
                sem_of(p)->local = true;
                return;
            }
        }
        if (p->pmut && !c->let_pat) {
            diag_err(p->span, "'mut' binders live in a destructuring "
                     "let, not a match arm");
        }
        sem_of(p)->loc = push_local(c, p->u.name, t, p->pmut, NULL);
        sem_of(p)->local = true;
        return;
    }
    case ND_PAT_LIT:
        ck_expr(c, p->u.expr1, t);
        return;
    case ND_PAT_OR: {
        if (ALEN(p->u.elems) == 0) return;
        bind_pattern(c, p->u.elems[0], t, reuse);
        // alternatives bind the identical name set (the law): they
        // reuse alternative 0's locals — one slot per name, so the
        // guard and body read whichever alternative matched
        Map *first = map_new();
        collect_binders(c, p->u.elems[0], first);
        Map *overlay = reuse ? reuse : first;
        for (usize i = 1; i < ALEN(p->u.elems); i++)
            bind_pattern(c, p->u.elems[i], t, overlay);
        return;
    }
    case ND_PAT_TUPLE: {
        // W.0.2.3b: elementwise against the tuple scrutinee
        if (!t || t->kind != TY_TUPLE) {
            if (!ty_is_err(t))
                diag_err(p->span, "a tuple pattern needs a tuple "
                         "scrutinee, found '%s'", ty_fmt(t));
            return;
        }
        if (ALEN(p->u.elems) != ALEN(t->u.tuple.elems)) {
            diag_err(p->span, "tuple pattern has %zu element(s) but '%s' "
                     "has %zu", ALEN(p->u.elems), ty_fmt(t),
                     ALEN(t->u.tuple.elems));
            return;
        }
        for (usize i = 0; i < ALEN(p->u.elems); i++)
            bind_pattern(c, p->u.elems[i], t->u.tuple.elems[i], reuse);
        return;
    }
    case ND_PAT_VARIANT: {
        // resolve the variant against the scrutinee's enum
        if (t->kind != TY_APP) {
            diag_err(p->span, "a variant pattern needs an enum scrutinee");
            return;
        }
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        Node *en = ts && ts->decl->kind == ND_ENUM ? ts->decl : NULL;
        if (!en) {
            diag_err(p->span, "'%s' is not an enum", ty_fmt(t));
            return;
        }
        Sym *segs = p->u.pat_var.segs;
        Sym vname = segs[ALEN(segs) - 1];
        VariantDef *v = NULL;
        for (usize i = 0; i < ALEN(en->u.enum_.variants); i++)
            if (sym_eq(en->u.enum_.variants[i].name, vname))
                v = &en->u.enum_.variants[i];
        if (!v) {
            diag_err(p->span, "'%s' has no variant '%s'", ty_fmt(t),
                     sym_str(vname));
            return;
        }
        Sem *s = sem_of(p);
        s->variant = v;
        s->enum_decl = en;
        // a generic enum instance: payload tys substitute from the
        // scrutinee's type arguments (Option[i32] binds Some(v): i32)
        Subst *subs = NULL;
        GParam *gps = en->u.enum_.gparams;
        if (ALEN(gps) && ALEN(t->u.app.args) == ALEN(gps)) {
            for (usize i = 0; i < ALEN(gps); i++) {
                Subst sb = { gps[i].name, t->u.app.args[i] };
                APUSH(subs, sb);
            }
        }
        check_pattern_form(c, p, v);
        if (v->form == 1 && p->u.pat_var.form == 1) {
            if (ALEN(p->u.pat_var.pats) != ALEN(v->tuple_tys)) {
                diag_err(p->span, "variant '%s' takes %zu payload(s), pattern "
                         "has %zu", sym_str(v->name), ALEN(v->tuple_tys),
                         ALEN(p->u.pat_var.pats));
            }
            for (usize i = 0; i < ALEN(p->u.pat_var.pats)
                             && i < ALEN(v->tuple_tys); i++) {
                Ty *pt = subs ? ck_subst_ty(c, v->tuple_tys[i], subs)
                              : v->tuple_tys[i];
                bind_pattern(c, p->u.pat_var.pats[i], pt, reuse);
            }
        } else if (v->form == 2 && p->u.pat_var.form == 2) {
            for (usize i = 0; i < ALEN(p->u.pat_var.pats); i++) {
                Node *b = p->u.pat_var.pats[i];
                Field *hit = NULL;
                for (usize k = 0; k < ALEN(v->fields); k++)
                    if (sym_eq(v->fields[k].name, b->u.name)) hit = &v->fields[k];
                if (!hit) {
                    diag_err(p->span, "variant '%s' has no payload field '%s'",
                             sym_str(v->name), sym_str(b->u.name));
                    continue;
                }
                // §29 rides variant payload fields: binding a
                // package-private payload field outside the
                // declaring tree refuses
                if (!ck_field_visible(c, ts->home, hit->is_pub)) {
                    diag_err(p->span,
                             "the field '%s' of '%s.%s' is package-private "
                             "inside '%s'", sym_str(b->u.name),
                             sym_str(en->u.enum_.name), sym_str(vname),
                             ck_field_pkg(ts->home));
                    continue;
                }
                Ty *pt = subs ? ck_subst_ty(c, hit->ty, subs) : hit->ty;
                if (reuse) {
                    Local *hit2 = map_get(reuse, sym_str(b->u.name));
                    if (hit2) {
                        sem_of(b)->loc = hit2;
                        sem_of(b)->local = true;
                        continue;
                    }
                }
                sem_of(b)->loc = push_local(c, b->u.name, pt, false, NULL);
                sem_of(b)->local = true;
            }
        } else if (v->form == 0 && p->u.pat_var.form == 0) {
            // bare binder of the variant name — resolved as a variant here
        } else {
            diag_err(p->span, "variant '%s' pattern form mismatch", sym_str(v->name));
        }
        return;
    }
    case ND_PAT_STRUCT: {
        if (t->kind != TY_APP) {
            diag_err(p->span, "a struct pattern needs a struct scrutinee");
            return;
        }
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        if (!ts || ts->decl->kind != ND_STRUCT) {
            diag_err(p->span, "'%s' is not a struct", ty_fmt(t));
            return;
        }
        // a generic struct instance: field tys substitute from the
        // scrutinee's type arguments (the variant arm's own law —
        // found by W.0.2.5b's probe: the binder wore the raw 'T')
        Subst *subs = NULL;
        GParam *gps = ts->decl->u.struct_.gparams;
        if (ALEN(gps) && ALEN(t->u.app.args) == ALEN(gps)) {
            for (usize i = 0; i < ALEN(gps); i++) {
                Subst sb = { gps[i].name, t->u.app.args[i] };
                APUSH(subs, sb);
            }
        }
        for (usize i = 0; i < ALEN(p->u.pat_struct.fpats); i++) {
            Field *hit = NULL;
            for (usize k = 0; k < ALEN(ts->decl->u.struct_.fields); k++)
                if (sym_eq(ts->decl->u.struct_.fields[k].name,
                           p->u.pat_struct.fnames[i]))
                    hit = &ts->decl->u.struct_.fields[k];
            if (!hit) {
                diag_err(p->span, "'%s' has no field '%s'", ty_fmt(t),
                         sym_str(p->u.pat_struct.fnames[i]));
                continue;
            }
            // §29: binding a package-private field in a pattern
            // refuses outside the declaring tree
            if (!ck_field_visible(c, ts->home, hit->is_pub)) {
                diag_err(p->span,
                         "the field '%s' of '%s' is package-private "
                         "inside '%s'",
                         sym_str(p->u.pat_struct.fnames[i]),
                         sym_str(t->u.app.name), ck_field_pkg(ts->home));
                continue;
            }
            Ty *ft = subs ? ck_subst_ty(c, hit->ty, subs) : hit->ty;
            bind_pattern(c, p->u.pat_struct.fpats[i], ft, reuse);
        }
        return;
    }
    default:
        return;
    }
}

// Match checking (shared by statement and expression positions):
// bindings per arm, guards, arm typing with unification.
Ty *ck_match(Ck *c, Node *e, Ty *want) {
    Sem *s = sem_of(e);
    Ty *sc = ck_expr(c, e->u.match_.scrutinee, NULL);
    for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
        Node *arm = e->u.match_.arms[i];
        Local *saved = c->cur->locals;
        Local marker;
        memset(&marker, 0, sizeof marker);
        marker.scope_marker = 1;
        marker.up = c->cur->locals;
        c->cur->locals = &marker;
        bind_pattern(c, arm->u.arm.pat, sc, NULL);
        // after binding: a bare identifier naming a variant is now a
        // variant, so the binder-name law sees the right name sets
        check_binder_laws(c, arm->u.arm.pat);
        if (arm->u.arm.guard) {
            Ty *gt = ck_expr(c, arm->u.arm.guard, ty_new(TY_BOOL));
            if (gt->kind != TY_BOOL)
                diag_err(arm->u.arm.guard->span, "a guard must be bool");
        }
        // W.R7: a statement-led arm (return/defer/break/continue)
        // wraps into a block here — the arm path below stays
        // block/expression and the emitter never sees the new form.
        // return/defer report their own divergence through the
        // block; break/continue arms carry no value (err skips
        // unification without erroring)
        Node *body = arm->u.arm.body;
        bool arm_stmt = body->kind == ND_RETURN || body->kind == ND_DEFER
                        || body->kind == ND_BREAK || body->kind == ND_CONTINUE;
        bool arm_flow = body->kind == ND_BREAK || body->kind == ND_CONTINUE;
        if (arm_stmt) {
            Node *wb = node_new(ND_BLOCK, body->span);
            APUSH(wb->u.block.stmts, body);
            arm->u.arm.body = wb;
            body = wb;
        }
        Ty *bt = body->kind == ND_BLOCK
                     ? ck_block(c, body, want)
                     : ck_expr(c, body, want);
        if (arm_flow) bt = ty_err();
        sem_of(arm)->ty = bt;
        sem_of(arm)->diverges = sem_of(arm->u.arm.body)->diverges;
        // A2: a let-else's refuted arm must diverge (§17's law rides
        // the splice) — falling through is sound (the continuation
        // lives in the other arm) but the law refuses the shape
        if (arm->u.arm.let_else
            && !sem_of(arm->u.arm.body)->diverges) {
            diag_err(arm->span, "the else arm of a let-else must "
                     "diverge — return, panic, break, or continue");
            c->ok = false;
        }
        c->cur->locals = saved;
    }
    Ty *u = NULL;
    bool all_div = ALEN(e->u.match_.arms) > 0;
    for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
        Ty *bt = sem_of(e->u.match_.arms[i])->ty;
        bool d = sem_of(e->u.match_.arms[i])->diverges;
        if (d) continue;
        all_div = false;
        // an err-typed arm (W.R7's break/continue: valueless) seeds
        // nothing — it neither constrains nor anchors the unified type
        if (ty_is_err(bt)) continue;
        if (!u) u = bt;
        else if (!ty_eq(u, bt) && !ty_is_err(bt))
            diag_err(e->u.match_.arms[i]->span,
                     "match arms must unify ('%s' vs '%s')", ty_fmt(u), ty_fmt(bt));
    }
    // exhaustiveness holds even when every arm diverges (the
    // all-diverging early return used to skip it)
    check_exhaustive(c, e, sc);
    if (all_div) {
        s->diverges = true;
        return ty_err();
    }
    return u ? u : ty_unit();
}

// ---- statements ----------------------------------------------------------------------

// ---- W.R6: the for desugar ------------------------------------------------------------
//
// `for v in a..b { body }` and `for v in slice { body }` rewrite,
// in place, into the index loop the surface promises (§6.2): bounds
// and the sequence each evaluate ONCE into span-named temps, the
// length is snapshotted before the loop, the variable is an
// immutable per-iteration copy, and the shape is exactly the
// handwritten while — so emission, definite-exit, and the
// differential floor (leg 2f) see only while. Names derive from the
// for's span offset: unique per source position (nesting-safe) and
// identical on both compilers.

static Node *mk_path(Sym name) {
    Node *n = node_new(ND_PATH, SPAN_NONE);
    APUSH(n->u.path.segs, name);
    return n;
}

static Node *mk_int(u64 v) {
    Node *n = node_new(ND_INT, SPAN_NONE);
    n->u.lit.ival = v;
    return n;
}

static Node *mk_bin(Node *l, BinOp op, Node *r) {
    Node *n = node_new(ND_BINARY, SPAN_NONE);
    n->u.binary.l = l;
    n->u.binary.op = op;
    n->u.binary.r = r;
    return n;
}

static Node *mk_let(Sym name, Node *init, bool is_mut, Ty *ty) {
    Node *n = node_new(ND_LET, SPAN_NONE);
    n->u.let_.is_mut = is_mut;
    n->u.let_.name = name;
    n->u.let_.ty = ty;
    n->u.let_.init = init;
    return n;
}

static Node *mk_while(Sym label, Node *cond, Node *body) {
    Node *n = node_new(ND_WHILE, SPAN_NONE);
    n->u.loop_.label = label;
    n->u.loop_.cond = cond;
    n->u.loop_.body = body;
    return n;
}

// ---- A3: the for-head pattern --------------------------------------------------------
//
// The head pattern expands into per-binder field-read lets off the
// loop var — binders and '_' (a '_' binds nothing), tuples through
// .0/.1, struct patterns through their field names; nested shapes
// recurse. Variants, literals, and or-patterns refuse (an
// irrefutable head, one text both roads). Plain lets and field
// reads only — zero new pattern machinery downstream.


static Node *pat_src_copy(Node *src) {
    if (src->kind == ND_PATH) return mk_path(src->u.path.segs[0]);
    if (src->kind == ND_TUP_IX) {
        Node *t = node_new(ND_TUP_IX, SPAN_NONE);
        t->u.tup_ix.recv = pat_src_copy(src->u.tup_ix.recv);
        t->u.tup_ix.idx = src->u.tup_ix.idx;
        return t;
    }
    Node *f = node_new(ND_FIELD, SPAN_NONE);
    f->u.field.recv = pat_src_copy(src->u.field.recv);
    f->u.field.name = src->u.field.name;
    return f;
}

static Node **for_pat_expand(Node *p, Node *src) {
    Node **out = NULL;
    switch (p->kind) {
    case ND_PAT_WILD:
        return out;
    case ND_PAT_BIND: {
        Node *l = mk_let(p->u.name, pat_src_copy(src), p->pmut, NULL);
        APUSH(out, l);
        return out;
    }
    case ND_PAT_TUPLE: {
        for (usize i = 0; i < ALEN(p->u.elems); i++) {
            // the tuple projection t.0/t.1 (ND_TUP_IX — the same
            // node the postfix parser builds)
            Node *f = node_new(ND_TUP_IX, SPAN_NONE);
            f->u.tup_ix.recv = pat_src_copy(src);
            f->u.tup_ix.idx = (u32)i;
            Node **sub = for_pat_expand(p->u.elems[i], f);
            for (usize q = 0; q < ALEN(sub); q++) APUSH(out, sub[q]);
        }
        return out;
    }
    case ND_PAT_STRUCT: {
        for (usize i = 0; i < ALEN(p->u.pat_struct.fpats); i++) {
            Node *f = node_new(ND_FIELD, SPAN_NONE);
            f->u.field.recv = pat_src_copy(src);
            f->u.field.name = p->u.pat_struct.fnames[i];
            Node **sub = for_pat_expand(p->u.pat_struct.fpats[i], f);
            for (usize q = 0; q < ALEN(sub); q++) APUSH(out, sub[q]);
        }
        return out;
    }
    default:
        return out;
    }
}

void desugar_for(Node *n, bool iter_mode, Ty *lo_ann, Ty *hi_ann);

// CUT 11a: a bare integer literal range bound (or its negated form)
// — the shape the want-adaptation may retype to the other bound
bool range_bound_is_literal(Node *e) {
    if (!e) return false;
    if (e->kind == ND_INT) return true;
    return e->kind == ND_UNARY && e->u.unary.op == UN_NEG
           && e->u.unary.opnd->kind == ND_INT;
}

// CUT 11a-r2: a BARE (unsuffixed) integer literal bound — the
// suffix types its own bound and never rides the both-bare
// default (the escape `1..10i32` keeps the old path)
bool range_bound_is_bare_lit(Node *e) {
    if (!e) return false;
    if (e->kind == ND_INT)
        return !ty_of_int_suffix(e->u.lit.isuff);
    return e->kind == ND_UNARY && e->u.unary.op == UN_NEG
           && e->u.unary.opnd->kind == ND_INT
           && !ty_of_int_suffix(e->u.unary.opnd->u.lit.isuff);
}

void desugar_for(Node *n, bool iter_mode, Ty *lo_ann, Ty *hi_ann) {
    char nb[40];
    snprintf(nb, sizeof nb, "__for%u_lo", n->span.off);
    Sym lo_n = intern(nb);
    snprintf(nb, sizeof nb, "__for%u_hi", n->span.off);
    Sym hi_n = intern(nb);
    snprintf(nb, sizeof nb, "__for%u_i", n->span.off);
    Sym i_n = intern(nb);

    if (iter_mode) {
        // §28.2-1: the protocol desugar — `for x in it` becomes
        //   let mut __it = it;
        //   [label:] loop { match __it.next() {
        //       Some(x) => { body }, None => break } }
        // The temp IS the mut binding the law says the desugar
        // owns; the operand's value moves into it exactly once.
        snprintf(nb, sizeof nb, "__for%u_it", n->span.off);
        Sym it_n = intern(nb);

        Node *ab = node_new(ND_BLOCK, SPAN_NONE);   // the Some arm
        // A3: a head pattern's binder lets ride FIRST in the arm
        // (irrefutability refused at parse — both roads, one text)
        if (n->u.for_.pat) {
            Node **exp = for_pat_expand(n->u.for_.pat,
                                        mk_path(n->u.for_.var));
            for (usize q = 0; q < ALEN(exp); q++)
                APUSH(ab->u.block.stmts, exp[q]);
        }
        Node *pv = node_new(ND_PAT_VARIANT, SPAN_NONE);
        Sym o_seg = intern("Option"), s_seg = intern("Some");
        APUSH(pv->u.pat_var.segs, o_seg);
        APUSH(pv->u.pat_var.segs, s_seg);
        pv->u.pat_var.form = 1;
        Node *bind = node_new(ND_PAT_BIND, SPAN_NONE);
        bind->u.name = n->u.for_.var;
        APUSH(pv->u.pat_var.pats, bind);
        Node *ob = n->u.for_.body;
        for (usize k = 0; k < ALEN(ob->u.block.stmts); k++)
            APUSH(ab->u.block.stmts, ob->u.block.stmts[k]);
        if (ob->u.block.tail) {
            Node *es = node_new(ND_EXPR_STMT, SPAN_NONE);
            es->u.expr1 = ob->u.block.tail;
            APUSH(ab->u.block.stmts, es);
        }
        Node *arm_some = node_new(ND_ARM, SPAN_NONE);
        arm_some->u.arm.pat = pv;
        arm_some->u.arm.body = ab;

        Node *pn = node_new(ND_PAT_VARIANT, SPAN_NONE);
        Sym on_seg = intern("Option"), n_seg = intern("None");
        APUSH(pn->u.pat_var.segs, on_seg);
        APUSH(pn->u.pat_var.segs, n_seg);
        pn->u.pat_var.form = 0;
        Node *arm_none = node_new(ND_ARM, SPAN_NONE);
        arm_none->u.arm.pat = pn;
        arm_none->u.arm.body = node_new(ND_BREAK, SPAN_NONE);

        Node *call = node_new(ND_METHOD, SPAN_NONE);
        call->u.method.recv = mk_path(it_n);
        Sym next_n = intern("next");
        call->u.method.name = next_n;
        Node *mt = node_new(ND_MATCH, SPAN_NONE);
        mt->u.match_.scrutinee = call;
        APUSH(mt->u.match_.arms, arm_some);
        APUSH(mt->u.match_.arms, arm_none);

        Node *lb = node_new(ND_BLOCK, SPAN_NONE);
        APUSH(lb->u.block.stmts, mt);
        Node *lp = node_new(ND_LOOP, SPAN_NONE);
        lp->u.loop_.label = n->u.for_.label;
        lp->u.loop_.cond = NULL;
        lp->u.loop_.body = lb;

        Node *blk = node_new(ND_BLOCK, n->span);
        blk->end_line = n->end_line;
        Node *it_let = mk_let(it_n, n->u.for_.iter, true, NULL);
        APUSH(blk->u.block.stmts, it_let);
        APUSH(blk->u.block.stmts, lp);
        NodeKind k = blk->kind;
        Span sp = n->span;
        u32 el = n->end_line;
        bool pb = n->pub;
        memcpy(&n->u, &blk->u, sizeof n->u);
        n->kind = k;
        n->span = sp;
        n->end_line = el;
        n->pub = pb;
        return;
    }

    // the loop body: `let v = <elem>; i = i + 1; <orig stmts>;` —
    // the increment rides BEFORE the user code because `continue`
    // skips the rest of the body (an end-placed increment would
    // spin forever on a continue)
    Node *vb = node_new(ND_BLOCK, SPAN_NONE);
    // A3: a head pattern's binder lets follow the loop var's own
    // binding (irrefutability refused at parse)
    Node *bind;
    if (n->u.for_.hi) {
        bind = mk_let(n->u.for_.var, mk_path(i_n), false, NULL);
    } else {
        Node *ix = node_new(ND_INDEX, SPAN_NONE);
        ix->u.index.recv = mk_path(lo_n);   // lo_n carries the sequence
        ix->u.index.idx = mk_path(i_n);
        // W.R5: the guard (i < hi) + the snapshot (hi = len(lo)) +
        // fixed-length slices prove this access — the check drops
        ix->no_bcheck = true;
        bind = mk_let(n->u.for_.var, ix, false, NULL);
    }
    APUSH(vb->u.block.stmts, bind);
    if (n->u.for_.pat) {
        Node **exp = for_pat_expand(n->u.for_.pat,
                                    mk_path(n->u.for_.var));
        for (usize q = 0; q < ALEN(exp); q++)
            APUSH(vb->u.block.stmts, exp[q]);
    }
    Node *inc = node_new(ND_ASSIGN, SPAN_NONE);
    inc->u.assign.lhs = mk_path(i_n);
    inc->u.assign.plain = true;
    inc->u.assign.rhs = mk_bin(mk_path(i_n), OP_ADD, mk_int(1));
    APUSH(vb->u.block.stmts, inc);
    Node *ob = n->u.for_.body;
    for (usize k = 0; k < ALEN(ob->u.block.stmts); k++)
        APUSH(vb->u.block.stmts, ob->u.block.stmts[k]);
    if (ob->u.block.tail) {
        Node *es = node_new(ND_EXPR_STMT, SPAN_NONE);
        es->u.expr1 = ob->u.block.tail;
        APUSH(vb->u.block.stmts, es);
    }

    Node *wh;
    if (n->u.for_.hi) {
        // range: let lo = a; let hi = b; let mut i = lo;
        //        [label:] while i < hi { body } — the closed form
        //        `lo..=hi` (A5) guards with <=
        wh = mk_while(n->u.for_.label,
                      mk_bin(mk_path(i_n),
                             n->u.for_.closed ? OP_LE : OP_LT,
                             mk_path(hi_n)), vb);
    } else {
        // slice: let s = seq; let n = len(s); let mut i = 0;
        //        [label:] while i < n { body }
        wh = mk_while(n->u.for_.label, mk_bin(mk_path(i_n), OP_LT,
                                              mk_path(hi_n)), vb);
    }

    // rewrite n in place: the enclosing block's stmts array keeps
    // its node; everything downstream sees only the desugared shape
    Node *blk = node_new(ND_BLOCK, n->span);
    blk->end_line = n->end_line;
    Node *s_lo = mk_let(lo_n, n->u.for_.iter, false, lo_ann);
    APUSH(blk->u.block.stmts, s_lo);
    if (n->u.for_.hi) {
        Node *s_hi = mk_let(hi_n, n->u.for_.hi, false, hi_ann);
        APUSH(blk->u.block.stmts, s_hi);
        Node *s_i = mk_let(i_n, mk_path(lo_n), true, NULL);
        APUSH(blk->u.block.stmts, s_i);
    } else {
        Node *len_call2 = node_new(ND_CALL, SPAN_NONE);
        len_call2->u.call.callee = mk_path(intern("len"));
        Node *arg = mk_path(lo_n);
        APUSH(len_call2->u.call.args, arg);
        Node *s_n = mk_let(hi_n, len_call2, false, NULL);
        APUSH(blk->u.block.stmts, s_n);
        Node *s_i = mk_let(i_n, mk_int(0), true, ty_new(TY_USIZE));
        APUSH(blk->u.block.stmts, s_i);
    }
    APUSH(blk->u.block.stmts, wh);
    NodeKind k = blk->kind;
    Span sp = n->span;
    u32 el = n->end_line;
    bool pb = n->pub;
    memcpy(&n->u, &blk->u, sizeof n->u);
    n->kind = k;
    n->span = sp;
    n->end_line = el;
    n->pub = pb;
}

// ---- W.R5 cut 2: guard-proved index accesses ----------------------------------------
//
// `while i < len(s) { ... s[i] ... }` — the guard re-proves i
// before every iteration, so an access may drop its bounds check
// exactly when nothing has written i (or rebound s) between the
// guard and the access in the body's statement order. A write
// AFTER an access is fine (the next guard re-proves it); a
// shadowing `let` counts as a write (the name stops naming the
// guarded binding); exclusive branches (if/match arms) union
// their writes conservatively; nested whiles re-run this pass at
// their own check with their own fresh state, so this walk only
// threads the OUTER pairs through them; closure and defer bodies
// do not execute under the guard and are never descended into.


// ---- B4.3: binder laws and exhaustiveness (§7) -----------------------------------

typedef struct { Sym name; u32 count; } BindCount;

static void count_binders(Node *p, BindCount **acc) {
    if (!p) return;
    switch (p->kind) {
    case ND_PAT_BIND: {
        for (usize i = 0; i < ALEN(*acc); i++)
            if (sym_eq((*acc)[i].name, p->u.name)) {
                (*acc)[i].count++;
                return;
            }
        BindCount bc = { .name = p->u.name, .count = 1 };
        APUSH(*acc, bc);
        return;
    }
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(p->u.pat_var.pats); i++)
            count_binders(p->u.pat_var.pats[i], acc);
        return;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(p->u.pat_struct.fpats); i++)
            count_binders(p->u.pat_struct.fpats[i], acc);
        return;
    case ND_PAT_TUPLE:
        for (usize i = 0; i < ALEN(p->u.elems); i++)
            count_binders(p->u.elems[i], acc);
        return;
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(p->u.elems); i++)
            count_binders(p->u.elems[i], acc);
        return;
    default:
        return;
    }
}

// The binder-name set of one pattern (duplicates collapsed).
Sym *binder_set(Node *p) {
    BindCount *acc = NULL;
    count_binders(p, &acc);
    Sym *out = NULL;
    for (usize i = 0; i < ALEN(acc); i++)
        if (acc[i].count == 1) {
            APUSH(out, acc[i].name);
        }
    return out;
}

static bool same_binder_set(Sym *a, Sym *b) {
    if (ALEN(a) != ALEN(b)) return false;
    for (usize i = 0; i < ALEN(a); i++) {
        bool hit = false;
        for (usize k = 0; k < ALEN(b); k++)
            if (sym_eq(a[i], b[k])) hit = true;
        if (!hit) return false;
    }
    return true;
}

void check_binder_laws(Ck *c, Node *p) {
    if (!p) return;
    if (p->kind == ND_PAT_OR) {
        Sym *ref = binder_set(p->u.elems[0]);
        for (usize i = 1; i < ALEN(p->u.elems); i++) {
            Sym *alt = binder_set(p->u.elems[i]);
            if (!same_binder_set(ref, alt)) {
                diag_err(p->u.elems[i]->span,
                         "or-pattern alternatives must bind the same names");
                c->ok = false;
            }
        }
        return;
    }
    // duplicate binder within one alternative
    BindCount *acc = NULL;
    count_binders(p, &acc);
    for (usize i = 0; i < ALEN(acc); i++)
        if (acc[i].count > 1) {
            diag_err(p->span, "binder '%s' appears twice in one pattern",
                     sym_str(acc[i].name));
            c->ok = false;
        }
}

// Pattern-form law against the declared variant.
static void check_pattern_form(Ck *c, Node *p, VariantDef *v) {
    u8 got = p->u.pat_var.form;
    if (got == 1 && ALEN(p->u.pat_var.pats) == 0) got = 3;   // `Name()` shape
    // `Name()` is the EMPTY tuple payload's own pattern: a variant
    // declared `V()` constructs as `V()` and must match as `V()`
    // (constructible ⟺ matchable; A8's minted derive body hit the
    // old blanket refusal, and the self compiler already accepted
    // — the parity heal). A nullary variant's pattern stays the
    // bare `A`; `A()` against it still refuses below.
    bool ok = got == v->form
              || (got == 3 && v->form == 1 && ALEN(v->tuple_tys) == 0);
    if (!ok) {
        const char *want = v->form == 0 ? "no payload"
                          : v->form == 1 ? "tuple payload" : "named payload";
        const char *have = got == 0 ? "no payload"
                          : got == 1 ? "tuple payload"
                          : got == 2 ? "named payload" : "empty parentheses";
        diag_err(p->span, "variant '%s' declares %s; the pattern gives %s",
                 sym_str(v->name), want, have);
        c->ok = false;
    }
}

// Exhaustiveness by scrutinee kind. Guards never close; refutable
// arms never open coverage.
static bool pattern_is_irrefutable_struct(Ck *c, Node *p, Ty *t);

static bool field_pat_irrefutable(Ck *c, Node *sub) {
    if (!sub) return false;
    if (sub->kind == ND_PAT_WILD || sub->kind == ND_PAT_BIND) return true;
    if (sub->kind == ND_PAT_STRUCT) return pattern_is_irrefutable_struct(c, sub, NULL);
    if (sub->kind == ND_PAT_TUPLE) return pattern_is_irrefutable_tuple(c, sub);
    return false;
}

static bool pattern_is_irrefutable_struct(Ck *c, Node *p, Ty *t) {
    (void)c; (void)t;
    if (!p || p->kind != ND_PAT_STRUCT) return false;
    for (usize i = 0; i < ALEN(p->u.pat_struct.fpats); i++)
        if (!field_pat_irrefutable(c, p->u.pat_struct.fpats[i])) return false;
    return true;
}

bool pattern_is_irrefutable_tuple(Ck *c, Node *p) {
    if (!p || p->kind != ND_PAT_TUPLE) return false;
    for (usize i = 0; i < ALEN(p->u.elems); i++)
        if (!field_pat_irrefutable(c, p->u.elems[i])) return false;
    return true;
}

static void check_exhaustive(Ck *c, Node *e, Ty *sc) {
    bool has_wild = false;
    for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
        Node *arm = e->u.match_.arms[i];
        if (arm->u.arm.pat->kind == ND_PAT_WILD && !arm->u.arm.guard)
            has_wild = true;
    }
    if (has_wild) return;

    if (sc->kind == TY_APP) {
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, sc->u.app.name);
        if (ts && ts->decl->kind == ND_ENUM) {
            Node *en = ts->decl;
            for (usize v = 0; v < ALEN(en->u.enum_.variants); v++) {
                Sym vname = en->u.enum_.variants[v].name;
                bool covered = false;
                for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
                    Node *arm = e->u.match_.arms[i];
                    if (arm->u.arm.guard) continue;   // guards never close
                    Node *p = arm->u.arm.pat;
                    if (p->kind == ND_PAT_WILD) { covered = true; break; }
                    if (p->kind == ND_PAT_VARIANT) {
                        if (sym_eq(p->u.pat_var.segs[ALEN(p->u.pat_var.segs) - 1], vname))
                            covered = true;
                    } else if (p->kind == ND_PAT_OR) {
                        for (usize a = 0; a < ALEN(p->u.elems); a++) {
                            Node *alt = p->u.elems[a];
                            if (alt->kind == ND_PAT_WILD) covered = true;
                            if (alt->kind == ND_PAT_VARIANT
                                && sym_eq(alt->u.pat_var.segs[ALEN(alt->u.pat_var.segs) - 1], vname))
                                covered = true;
                        }
                    }
                }
                if (!covered) {
                    diag_err(e->u.match_.scrutinee->span,
                             "match is not exhaustive: variant '%s' uncovered "
                             "(add it or '_')", sym_str(vname));
                    c->ok = false;
                }
            }
            return;
        }
        if (ts && ts->decl->kind == ND_STRUCT) {
            // '_' (handled above) or one irrefutable struct-pattern arm
            for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
                Node *arm = e->u.match_.arms[i];
                if (arm->u.arm.guard) continue;
                if (pattern_is_irrefutable_struct(c, arm->u.arm.pat, sc)) return;
            }
            diag_err(e->u.match_.scrutinee->span,
                     "match on a struct needs '_' or an irrefutable "
                     "struct-pattern arm");
            c->ok = false;
            return;
        }
    }
    if (sc->kind == TY_TUPLE) {
        // W.0.2.3b: the struct law — '_' or one irrefutable
        // tuple-pattern arm closes coverage
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *arm = e->u.match_.arms[i];
            if (arm->u.arm.guard) continue;
            if (pattern_is_irrefutable_tuple(c, arm->u.arm.pat)) return;
        }
        diag_err(e->u.match_.scrutinee->span,
                 "match on a tuple needs '_' or an irrefutable "
                 "tuple-pattern arm");
        c->ok = false;
        return;
    }
    if (sc->kind == TY_BOOL) {
        bool t = false, f = false;
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *arm = e->u.match_.arms[i];
            if (arm->u.arm.guard || arm->u.arm.pat->kind != ND_PAT_LIT) continue;
            Node *lit = arm->u.arm.pat->u.expr1;
            if (lit->kind == ND_BOOL) {
                if (lit->u.lit.bval) t = true;
                else f = true;
            }
        }
        if (!(t && f)) {
            diag_err(e->u.match_.scrutinee->span,
                     "match on bool needs both 'true' and 'false' (or '_')");
            c->ok = false;
        }
        return;
    }
    // scalars and strings: no set of literal arms is exhaustive
    diag_err(e->u.match_.scrutinee->span,
             "match on '%s' needs a '_' arm", ty_fmt(sc));
    c->ok = false;
}


// The call's return type with its generic substitutions applied. The
// bindings ride the instantiation recorded for this call site.
