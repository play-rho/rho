// check_stmt.c — statement walk, function bodies, the §17
// definite-exit law, pattern bindings, call resolution
// (exact-match-unique over overload sets and method candidates).

#include "check_i.h"

// ---- scopes ------------------------------------------------------------------

static void push_local(Ck *c, Sym name, Ty *ty, bool is_mut, Node *let) {
    Local *l = arena_alloc(g_ar, sizeof *l, 16);
    memset(l, 0, sizeof *l);
    l->name = name;
    l->ty = ty;
    l->is_mut = is_mut;
    l->let = let;
    l->up = c->cur->locals;
    c->cur->locals = l;
}

// ---- zero-safety (spec §1.3) ---------------------------------------------------

bool ck_zero_safe(Ck *c, Ty *t) {
    if (!t) return false;
    switch (t->kind) {
    case TY_BOOL: case TY_F32: case TY_F64:
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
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

bool ck_q_channel_ok(Ck *c, Node *e, char kind) {
    Ty *ret = c->cur ? c->cur->ret : NULL;
    if (!ret || ret->kind != TY_APP) goto bad;
    if (kind == 'N') {
        if (strcmp(sym_str(ret->u.app.name), "Option") != 0) goto bad;
        return true;
    }
    if (strcmp(sym_str(ret->u.app.name), "Result") != 0) goto bad;
    return true;
bad:
    diag_err(e->span, "'?' on %s propagates out of a function returning "
             "the same channel", kind == 'N' ? "Option" : "Result");
    return false;
}

// ---- calls ------------------------------------------------------------------------

static bool arg_matches(Ck *c, Node *arg, Ty *param, Ty **out) {
    Ty *t = ck_expr(c, arg, param);
    *out = t;
    return ty_eq(t, param);
}

// Exact-match-unique over candidates; zero or many is the error.
static Overload *pick_overload(Ck *c, Node *e, Overload *cands, Node **args,
                               bool *arg_mut, usize nargs) {
    (void)arg_mut;   // marker pairing is B4.3's law
    Overload *hit = NULL;
    usize hits = 0;
    for (usize i = 0; i < ALEN(cands); i++) {
        Node *fn = cands[i].fn;
        if (ALEN(fn->u.fn.params) != nargs) continue;
        if (fn->u.fn.owner.id && ALEN(fn->u.fn.params) > 0
            && sym_eq(fn->u.fn.params[0].name, intern("self"))) {
            // methods: first param is the receiver, matched by caller
        }
        bool ok = true;
        for (usize a = 0; a < nargs && ok; a++) {
            Ty *t = NULL;
            // self is not in the call's argument list
            Param *pa = &fn->u.fn.params[a];
            Ty *want = pa->ty;
            if (!arg_matches(c, args[a], want ? want : ty_err(), &t)) ok = false;
        }
        if (ok) {
            hit = &cands[i];
            hits++;
        }
    }
    if (hits == 1) return hit;
    if (hits == 0) {
        diag_err(e->span, "no overload of '%s' matches the argument types",
                 fn_display_name(cands[0].fn));
        for (usize i = 0; i < ALEN(cands); i++)
            diag_err(cands[i].fn->span, "candidate: %s",
                     fn_display_name(cands[i].fn));
        return NULL;
    }
    diag_err(e->span, "ambiguous call to '%s' — %zu overloads match",
             fn_display_name(cands[0].fn), hits);
    for (usize i = 0; i < ALEN(cands); i++)
        diag_err(cands[i].fn->span, "candidate: %s",
                 fn_display_name(cands[i].fn));
    return NULL;
}

const char *fn_display_name(Node *fn) {
    if (fn->u.fn.owner.id)
        return arena_sprintf(g_ar, "%s.%s", sym_str(fn->u.fn.owner),
                             sym_str(fn->u.fn.name));
    return sym_str(fn->u.fn.name);
}

// Variant constructor through a call shape: Shape.Circle(r), Rect(w: 7, h: 3)
static Ty *check_variant_ctor(Ck *c, Node *e, Sem *vs) {
    VariantDef *v = vs->variant;
    Node **args = e->kind == ND_CALL ? e->u.call.args : e->u.method.args;
    Sym *names = e->kind == ND_CALL ? e->u.call.arg_names
                                    : e->u.method.arg_names;
    usize nargs = ALEN(args);
    if (v->form == 0) {
        if (nargs != 0)
            diag_err(e->span, "variant '%s' carries no payload",
                     sym_str(v->name));
        return vs->ty;
    }
    if (v->form == 1) {
        if (nargs != ALEN(v->tuple_tys))
            diag_err(e->span, "variant '%s' takes %zu payload(s), got %zu",
                     sym_str(v->name), ALEN(v->tuple_tys), nargs);
        for (usize i = 0; i < nargs && i < ALEN(v->tuple_tys); i++) {
            Ty *t = ck_expr(c, args[i], v->tuple_tys[i]);
            if (!ty_eq(t, v->tuple_tys[i]) && !ty_is_err(t))
                diag_err(args[i]->span, "payload %zu of '%s' must be '%s', "
                         "got '%s'", i + 1, sym_str(v->name),
                         ty_fmt(v->tuple_tys[i]), ty_fmt(t));
        }
        return vs->ty;
    }
    // struct-form: named fields
    for (usize i = 0; i < nargs; i++) {
        if (!names || !names[i].id) {
            diag_err(args[i]->span,
                     "struct-form variants take named fields ('%s { … }' form)",
                     sym_str(v->name));
            continue;
        }
        Field *hit = NULL;
        for (usize k = 0; k < ALEN(v->fields); k++)
            if (sym_eq(v->fields[k].name, names[i])) hit = &v->fields[k];
        if (!hit) {
            diag_err(args[i]->span, "variant '%s' has no payload field '%s'",
                     sym_str(v->name), sym_str(names[i]));
            continue;
        }
        Ty *t = ck_expr(c, args[i], hit->ty);
        if (!ty_eq(t, hit->ty) && !ty_is_err(t))
            diag_err(args[i]->span, "payload '%s' of '%s' must be '%s', "
                     "got '%s'", sym_str(names[i]), sym_str(v->name),
                     ty_fmt(hit->ty), ty_fmt(t));
    }
    return vs->ty;
}

Ty *ck_call(Ck *c, Node *e, Ty *want) {
    (void)want;
    Sem *s = sem_of(e);
    if (e->kind == ND_CALL) {
        Node *callee = e->u.call.callee;
        if (callee->kind == ND_PATH) {
            // variant constructor by path?
            Sem *vs = try_variant_path(c, callee);
            if (vs) {
                *sem_of(callee) = *vs;
                return sem_set(e, check_variant_ctor(c, e, vs))->ty;
            }
            Sem *r = ck_resolve_path(c, c->cur_mod, callee->u.path.segs);
            if (r && r->item && r->item->kind == ND_ENUM) {
                diag_err(e->span, "construct variants by path, not '%s'",
                         sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]));
                return sem_set(e, ty_err())->ty;
            }
            if (!r) {
                diag_err(callee->span, "unknown function '%s'",
                         sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]));
                return sem_set(e, ty_err())->ty;
            }
            if (!r->fn) {
                diag_err(callee->span, "'%s' is not callable here",
                         sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]));
                return sem_set(e, ty_err())->ty;
            }
            // gather the overload set from the home module
            ModSyms *ms = ck_syms_of(c, r->home);
            FnSym *fs = ms ? map_get(ms->fns, sym_str(r->fn->u.fn.name)) : NULL;
            if (!fs) {
                diag_err(callee->span, "no overloads visible for '%s'",
                         sym_str(r->fn->u.fn.name));
                return sem_set(e, ty_err())->ty;
            }
            // skip the receiver parameter for free functions called plainly
            Overload *cands = fs->overs;
            if (ALEN(e->u.call.args) + 1 == ALEN(cands[0].fn->u.fn.params)
                && cands[0].fn->u.fn.owner.id) {
                // associated call T.m(args): receiver is the type itself —
                // methods with self are not plain-callable; fall through
            }
            Overload *hit = pick_overload(c, e, cands, e->u.call.args,
                                          e->u.call.arg_mut,
                                          ALEN(e->u.call.args));
            if (!hit) return sem_set(e, ty_err())->ty;
            s->fn = hit->fn;
            s->home = hit->home;
            Ty *rt = hit->fn->u.fn.ret ? hit->fn->u.fn.ret : ty_unit();
            return sem_set(e, rt)->ty;
        }
        // any other callee shape: a fn-typed expression
        Ty *ct = ck_expr(c, callee, NULL);
        if (ct->kind == TY_FN) {
            for (usize i = 0; i < ALEN(e->u.call.args); i++)
                ck_expr(c, e->u.call.args[i],
                        i < ALEN(ct->u.fn.params) ? ct->u.fn.params[i] : NULL);
            return sem_set(e, ct->u.fn.ret)->ty;
        }
        diag_err(callee->span, "'%s' is not callable", ty_fmt(ct));
        return sem_set(e, ty_err())->ty;
    }

    // ND_METHOD: x.m(args) / T.m(args)
    Node *recv = e->u.method.recv;
    if (recv->kind == ND_PATH) {
        // variant ctor `Shape.Circle(r)` or associated `T.m(args)`
        Sem *vs = try_variant_method(c, e);
        if (vs) {
            *sem_of(recv) = *vs;
            return sem_set(e, check_variant_ctor(c, e, vs))->ty;
        }
        Sem *r = ck_resolve_path(c, c->cur_mod, recv->u.path.segs);
        if (r && r->item && (r->item->kind == ND_ENUM || r->item->kind == ND_STRUCT)) {
            // associated call: T.m — candidates with that owner, no self
            TypeSym *ts = ck_lookup_type(c, c->cur_mod,
                                         r->item->kind == ND_ENUM
                                             ? r->item->u.enum_.name
                                             : r->item->u.struct_.name);
            (void)ts;
            usize n = 0;
            Overload *cands = ck_method_candidates(
                c, c->cur_mod,
                r->item->kind == ND_ENUM ? r->item->u.enum_.name
                                         : r->item->u.struct_.name,
                e->u.method.name, &n);
            if (!cands) {
                diag_err(e->span, "no '%s' associated with '%s'",
                         sym_str(e->u.method.name),
                         sym_str(r->item->kind == ND_ENUM ? r->item->u.enum_.name
                                                          : r->item->u.struct_.name));
                return sem_set(e, ty_err())->ty;
            }
            // associated fns: first param is NOT self — filter
            Overload *assoc = NULL;
            for (usize i = 0; i < n; i++)
                if (cands[i].fn->u.fn.params
                    && !sym_eq(cands[i].fn->u.fn.params[0].name, intern("self")))
                    APUSH(assoc, cands[i]);
            if (!assoc) {
                diag_err(e->span, "no associated fn '%s' (methods need a "
                         "receiver value)", sym_str(e->u.method.name));
                return sem_set(e, ty_err())->ty;
            }
            Overload *hit = pick_overload(c, e, assoc, e->u.method.args,
                                          e->u.method.arg_mut,
                                          ALEN(e->u.method.args));
            if (!hit) return sem_set(e, ty_err())->ty;
            s->fn = hit->fn;
            s->home = hit->home;
            return sem_set(e, hit->fn->u.fn.ret ? hit->fn->u.fn.ret : ty_unit())->ty;
        }
    }
    Ty *rt = ck_expr(c, recv, NULL);
    if (ty_is_err(rt) || rt->kind != TY_APP) {
        if (!ty_is_err(rt))
            diag_err(e->span, "'%s' has no methods", ty_fmt(rt));
        // still check the args for their own errors
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            ck_expr(c, e->u.method.args[i], NULL);
        return sem_set(e, ty_err())->ty;
    }
    Sym owner = rt->u.app.name;
    usize n = 0;
    Overload *cands = ck_method_candidates(c, c->cur_mod, owner,
                                           e->u.method.name, &n);
    if (!cands) {
        diag_err(e->span, "no method '%s' for '%s'", sym_str(e->u.method.name),
                 ty_fmt(rt));
        return sem_set(e, ty_err())->ty;
    }
    // methods: the receiver consumes the first parameter
    Overload *hit = NULL;
    usize hits = 0;
    for (usize i = 0; i < n; i++) {
        Node *fn = cands[i].fn;
        if (!ALEN(fn->u.fn.params)) continue;
        Param *self = &fn->u.fn.params[0];
        if (!sym_eq(self->name, intern("self"))) continue;
        if (self->ty && !ty_eq(self->ty, rt)) continue;
        usize np = ALEN(fn->u.fn.params) - 1;
        if (np != ALEN(e->u.method.args)) continue;
        bool ok = true;
        for (usize a = 0; a < np && ok; a++) {
            Ty *t = NULL;
            Ty *want2 = fn->u.fn.params[a + 1].ty;
            if (!arg_matches(c, e->u.method.args[a], want2 ? want2 : ty_err(), &t))
                ok = false;
        }
        if (ok) {
            hit = &cands[i];
            hits++;
        }
    }
    if (hits != 1) {
        if (hits == 0)
            diag_err(e->span, "no overload of '%s.%s' matches the arguments",
                     sym_str(owner), sym_str(e->u.method.name));
        else
            diag_err(e->span, "ambiguous method call '%s.%s'",
                     sym_str(owner), sym_str(e->u.method.name));
        return sem_set(e, ty_err())->ty;
    }
    s->fn = hit->fn;
    s->home = hit->home;
    return sem_set(e, hit->fn->u.fn.ret ? hit->fn->u.fn.ret : ty_unit())->ty;
}

// ---- patterns: bindings (exhaustiveness and form laws ride B4.3) --------------------

static void bind_pattern(Ck *c, Node *p, Ty *t) {
    if (!p) return;
    sem_of(p)->ty = t;
    switch (p->kind) {
    case ND_PAT_WILD:
        return;
    case ND_PAT_BIND:
        push_local(c, p->u.name, t, false, NULL);
        return;
    case ND_PAT_LIT:
        ck_expr(c, p->u.expr1, t);
        return;
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(p->u.elems); i++)
            bind_pattern(c, p->u.elems[i], t);
        return;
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
        if (v->form == 1 && p->u.pat_var.form == 1) {
            if (ALEN(p->u.pat_var.pats) != ALEN(v->tuple_tys)) {
                diag_err(p->span, "variant '%s' takes %zu payload(s), pattern "
                         "has %zu", sym_str(v->name), ALEN(v->tuple_tys),
                         ALEN(p->u.pat_var.pats));
            }
            for (usize i = 0; i < ALEN(p->u.pat_var.pats)
                             && i < ALEN(v->tuple_tys); i++)
                bind_pattern(c, p->u.pat_var.pats[i], v->tuple_tys[i]);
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
                push_local(c, b->u.name, hit->ty, false, NULL);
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
            bind_pattern(c, p->u.pat_struct.fpats[i], hit->ty);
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
        bind_pattern(c, arm->u.arm.pat, sc);
        if (arm->u.arm.guard) {
            Ty *gt = ck_expr(c, arm->u.arm.guard, ty_new(TY_BOOL));
            if (gt->kind != TY_BOOL)
                diag_err(arm->u.arm.guard->span, "a guard must be bool");
        }
        Ty *bt = arm->u.arm.body->kind == ND_BLOCK
                     ? ck_block(c, arm->u.arm.body, want)
                     : ck_expr(c, arm->u.arm.body, want);
        sem_of(arm)->ty = bt;
        sem_of(arm)->diverges = sem_of(arm->u.arm.body)->diverges;
        c->cur->locals = saved;
    }
    Ty *u = NULL;
    bool all_div = ALEN(e->u.match_.arms) > 0;
    for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
        Ty *bt = sem_of(e->u.match_.arms[i])->ty;
        bool d = sem_of(e->u.match_.arms[i])->diverges;
        if (d) continue;
        all_div = false;
        if (!u) u = bt;
        else if (!ty_eq(u, bt) && !ty_is_err(bt))
            diag_err(e->u.match_.arms[i]->span,
                     "match arms must unify ('%s' vs '%s')", ty_fmt(u), ty_fmt(bt));
    }
    if (all_div) {
        s->diverges = true;
        return ty_err();
    }
    return u ? u : ty_unit();
}

// ---- statements ----------------------------------------------------------------------

static void ck_stmt(Ck *c, Node *s) {
    switch (s->kind) {
    case ND_LET: {
        Ty *ann = s->u.let_.ty;
        Ty *t = ck_expr(c, s->u.let_.init, ann);
        if (ann && !ty_eq(ann, t) && !ty_is_err(t)) {
            diag_err(s->span, "let '%s' is annotated '%s' but the initializer "
                     "has type '%s'", sym_str(s->u.let_.name),
                     ty_fmt(ann), ty_fmt(t));
            t = ann;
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
        push_local(c, s->u.let_.name, t, s->u.let_.is_mut, s);
        sem_of(s)->ty = t;
        return;
    }
    case ND_ASSIGN: {
        // lvalue type
        Node *lhs = s->u.assign.lhs;
        Ty *lt = ck_expr(c, lhs, NULL);
        Ty *rt = ck_expr(c, s->u.assign.rhs, lt);
        if (!ty_eq(lt, rt) && !ty_is_err(lt) && !ty_is_err(rt)) {
            diag_err(s->span, "assignment types differ ('%s' vs '%s')",
                     ty_fmt(lt), ty_fmt(rt));
        }
        return;
    }
    case ND_RETURN: {
        Ty *ret = c->cur->ret;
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
        ck_expr(c, s->u.expr1, NULL);
        return;
    }
    case ND_BREAK:
    case ND_CONTINUE:
        if (s->u.label.id) {
            bool found = false;
            for (usize i = 0; i < ALEN(c->cur->labels); i++)
                if (sym_eq(c->cur->labels[i], s->u.label)) found = true;
            if (!found)
                diag_err(s->span, "unknown label '%s'", sym_str(s->u.label));
        }
        return;
    case ND_IF:
        ck_expr(c, s, NULL);
        return;
    case ND_WHILE: {
        Ty *cond = ck_expr(c, s->u.loop_.cond, ty_new(TY_BOOL));
        if (cond->kind != TY_BOOL)
            diag_err(s->u.loop_.cond->span, "the condition must be bool");
        ck_stmt(c, s->u.loop_.body);
        return;
    }
    case ND_LOOP:
        ck_stmt(c, s->u.loop_.body);
        return;
    case ND_MATCH:
        ck_match(c, s, NULL);   // exhaustiveness is B4.3's law
        return;
    case ND_BLOCK:
        ck_block(c, s, NULL);
        return;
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
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++)
        ck_stmt(c, b->u.block.stmts[i]);
    Ty *t = ty_unit();
    if (b->u.block.tail) {
        t = ck_expr(c, b->u.block.tail, want);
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
        return any ? true : (!n->u.label.id || sym_eq(n->u.label, target));
    case ND_CLOSURE:
        return false;   // breaks never cross function boundaries
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            if (walk_has_break(n->u.block.stmts[i], target, any)) return true;
        return walk_has_break(n->u.block.tail, target, any);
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

static void collect_labels_walk(Node *n, Sym **labels);

void ck_fn_body(Ck *c, Node *fn, Ty **param_tys, Ty *ret, Param *params) {
    CkFn cf;
    memset(&cf, 0, sizeof cf);
    cf.fn = fn;
    cf.ret = ret;
    CkFn *saved = c->cur;
    c->cur = &cf;
    c->cur->labels = NULL;
    collect_labels_walk(fn->u.fn.body, &c->cur->labels);

    for (usize i = 0; i < ALEN(params); i++) {
        Ty *t = param_tys ? param_tys[i] : params[i].ty;
        if (!t) t = ty_err();
        push_local(c, params[i].name, t, params[i].is_mut, NULL);
    }

    Ty *tail = ck_block(c, fn->u.fn.body, ret);
    bool diverges = sem_of(fn->u.fn.body)->diverges;
    if (ret->kind != TY_UNIT && !ty_eq(tail, ret) && !diverges
        && !ty_is_err(tail)) {
        diag_err(fn->u.fn.body->span, "the body must return '%s' but its tail "
                 "has type '%s'", ty_fmt(ret), ty_fmt(tail));
    }
    c->cur = saved;
}

static void collect_labels_walk(Node *n, Sym **labels) {
    if (!n) return;
    if (n->kind == ND_WHILE || n->kind == ND_LOOP) {
        if (n->u.loop_.label.id) {
            for (usize i = 0; i < ALEN(*labels); i++)
                if (sym_eq((*labels)[i], n->u.loop_.label)) return;   // dup later
            APUSH(*labels, n->u.loop_.label);
        }
        collect_labels_walk(n->u.loop_.body, labels);
        return;
    }
    if (n->kind == ND_BLOCK) {
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            collect_labels_walk(n->u.block.stmts[i], labels);
        collect_labels_walk(n->u.block.tail, labels);
        return;
    }
    if (n->kind == ND_IF) {
        collect_labels_walk(n->u.if_.then_blk, labels);
        collect_labels_walk(n->u.if_.else_blk, labels);
        return;
    }
    if (n->kind == ND_MATCH) {
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++)
            collect_labels_walk(n->u.match_.arms[i]->u.arm.body, labels);
        return;
    }
}
