// check2.c — traits (B4.4): the satisfaction registry, impl
// declaration laws, operator-trait seals, generic template checking
// and call-site instantiation with bounds verification.

#include "check_i.h"

// ---- type substitution ------------------------------------------------------------
//
// Self → the impl target; tvars → their bindings. Copies structurally;
// unmapped nodes pass through untouched.

Ty *ck_subst_ty(Ck *c, Ty *t, Subst *subs) {
    if (!t) return t;
    if (t->kind == TY_SELF || t->kind == TY_APP || t->kind == TY_VAR) {
        Sym probe = t->kind == TY_SELF ? SYM_NONE
                   : t->kind == TY_VAR ? t->u.var : t->u.app.name;
        for (usize i = 0; i < ALEN(subs); i++) {
            bool match = subs[i].name.id == 0 ? t->kind == TY_SELF
                        : sym_eq(subs[i].name, probe) && t->kind != TY_SELF;
            if (match) return subs[i].to;
        }
    }
    switch (t->kind) {
    case TY_SLICE: {
        Ty *e = ck_subst_ty(c, t->u.elem, subs);
        return e == t->u.elem ? t : ty_slice(e);
    }
    case TY_WEAK: {
        Ty *e = ck_subst_ty(c, t->u.elem, subs);
        return e == t->u.elem ? t : ty_weak(e);
    }
    case TY_FN: {
        bool changed = false;
        Ty **ps = NULL;
        for (usize i = 0; i < ALEN(t->u.fn.params); i++) {
            Ty *p = ck_subst_ty(c, t->u.fn.params[i], subs);
            if (p != t->u.fn.params[i]) changed = true;
            APUSH(ps, p);
        }
        Ty *r = ck_subst_ty(c, t->u.fn.ret, subs);
        if (r != t->u.fn.ret) changed = true;
        return changed ? ty_fn(ps, r) : t;
    }
    case TY_APP: {
        if (!t->u.app.args) return t;
        bool changed = false;
        Ty **as = NULL;
        for (usize i = 0; i < ALEN(t->u.app.args); i++) {
            Ty *a = ck_subst_ty(c, t->u.app.args[i], subs);
            if (a != t->u.app.args[i]) changed = true;
            APUSH(as, a);
        }
        return changed ? ty_app(t->u.app.name, as) : t;
    }
    default:
        return t;
    }
}

// ---- the impl registry ---------------------------------------------------------------

static ImplSym **all_impls;

// Trait identity is the declaration node. The prelude's operator
// traits and Show are addressed by pointer identity.
static Node *prelude_trait(Ck *c, const char *name) {
    TypeSym *ts = map_get(c->pre->types, name);
    return ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
}

static bool is_operator_trait(Ck *c, Node *trait) {
    return trait == prelude_trait(c, "Eq") || trait == prelude_trait(c, "Ord")
           || trait == prelude_trait(c, "Hash");
}

static ImplSym **impls_for(Ck *c, Node *trait, Sym target) {
    (void)c;
    ImplSym **out = NULL;
    for (usize i = 0; i < ALEN(all_impls); i++)
        if (all_impls[i]->trait_decl == trait
            && sym_eq(all_impls[i]->target_name, target))
            APUSH(out, all_impls[i]);
    return out;
}

// Does `t` satisfy `trait` here (impl visible, or natively for
// builtins against the prelude's operator/Show traits)?
bool ck_satisfies(Ck *c, Node *trait, Ty *t, Module *from) {
    if (!trait || !t) return false;
    // native: builtins against the prelude's own
    if (trait == prelude_trait(c, "Show")
        || is_operator_trait(c, trait)) {
        if (ty_is_scalar(t) || t->kind == TY_STRING) return true;
    }
    if (t->kind != TY_APP) return false;
    ImplSym **hits = impls_for(c, trait, t->u.app.name);
    for (usize i = 0; i < ALEN(hits); i++) {
        // visible: home module in the use closure (or same module)
        Module *home = hits[i]->home;
        if (home == from) return true;
        for (usize k = 0; k < ALEN(from->closure); k++)
            if (from->closure[k] == home) return true;
    }
    return false;
}

// ---- trait declaration law: sealed operator shapes --------------------------------------

static bool is_operator_shape(Node *m) {
    // fn eq(self, other: Self) -> bool / lt / hash(self) -> u64
    if (!ALEN(m->u.fn.params)) return false;
    Param *p0 = &m->u.fn.params[0];
    if (!sym_eq(p0->name, intern("self"))) return false;
    Sym name = m->u.fn.name;
    if (sym_eq(name, intern("eq")) || sym_eq(name, intern("lt"))) {
        if (ALEN(m->u.fn.params) != 2) return false;
        Ty *o = m->u.fn.params[1].ty;
        return o && o->kind == TY_SELF && m->u.fn.ret
               && m->u.fn.ret->kind == TY_BOOL;
    }
    if (sym_eq(name, intern("hash"))) {
        return ALEN(m->u.fn.params) == 1 && m->u.fn.ret
               && m->u.fn.ret->kind == TY_U64;
    }
    return false;
}

void ck_check_trait_decl(Ck *c, Node *tr) {
    for (usize i = 0; i < ALEN(tr->u.trait_.members); i++) {
        Node *m = tr->u.trait_.members[i];
        if (is_operator_shape(m) && tr != prelude_trait(c, sym_str(tr->u.trait_.name))) {
            // The prelude's own declarations anchor the shapes; any
            // other trait declaring one is a dead door (§15 seal).
            bool prelude_own = c->cur_mod == c->prelude;
            if (!prelude_own) {
                diag_err(m->span, "the operator shapes ('eq'/'lt'/'hash') are "
                         "sealed to the prelude's traits and their impls");
                c->ok = false;
            }
        }
    }
}

// ---- impl declaration checking --------------------------------------------------------

static bool sig_matches(Node *want, Node *got, Sym target_name) {
    if (!sym_eq(want->u.fn.name, got->u.fn.name)) return false;
    if (ALEN(want->u.fn.params) != ALEN(got->u.fn.params)) return false;
    for (usize i = 0; i < ALEN(want->u.fn.params); i++) {
        Ty *wt = want->u.fn.params[i].ty;
        Ty *gt = got->u.fn.params[i].ty;
        if (!wt || !gt) {
            if (wt != gt && !(wt && wt->kind == TY_SELF)) return false;
            continue;
        }
        if (wt->kind == TY_SELF) {
            // Self binds the target: any target-named app matches
            if (gt->kind != TY_APP || !sym_eq(gt->u.app.name, target_name))
                if (gt->kind != TY_SELF) return false;
            continue;
        }
        if (!ty_eq(wt, gt)) return false;
    }
    Ty *wr = want->u.fn.ret, *gr = got->u.fn.ret;
    if (!wr || !gr) return !wr && !gr;
    if (wr->kind == TY_SELF)
        return gr->kind == TY_APP && sym_eq(gr->u.app.name, target_name);
    return ty_eq(wr, gr);
}

void ck_check_impl_decl(Ck *c, Node *im, Module *home) {
    // resolve the trait
    Sym *tsegs = im->u.impl_.trait_path->u.path.segs;
    Node *trait = NULL;
    if (ALEN(tsegs) == 1) {
        TypeSym *ts = ck_lookup_type(c, home, tsegs[0]);
        trait = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
    } else {
        // module-qualified trait
        Binding *b = map_get(home->imports, sym_str(tsegs[0]));
        if (b && b->kind == BIND_MODULE) {
            ModSyms *ms = ck_syms_of(c, b->m);
            TypeSym *ts = ms ? map_get(ms->types, sym_str(tsegs[1])) : NULL;
            trait = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
        }
    }
    if (!trait) {
        diag_err(im->u.impl_.trait_path->span,
                 "'%s' is not a visible trait",
                 sym_str(tsegs[ALEN(tsegs) - 1]));
        c->ok = false;
        return;
    }
    // resolve the target
    Sym target = im->u.impl_.target;
    TypeSym *tts = ck_lookup_type(c, home, target);
    bool op_or_show = is_operator_trait(c, trait)
                      || trait == prelude_trait(c, "Show");
    if (op_or_show) {
        // builtins satisfy natively; operator/Show impls target user
        // aggregates — anything else is the dead door
        if (!tts || (tts->decl->kind != ND_STRUCT && tts->decl->kind != ND_ENUM)) {
            diag_err(im->span, "impls of prelude traits target user structs "
                     "and enums only ('%s' is not one)", sym_str(target));
            c->ok = false;
            return;
        }
        if (is_operator_trait(c, trait) && tts->home != home) {
            diag_err(im->span, "impls of the operator traits live in the "
                     "target's home module ('%s' lives in '%s')",
                     sym_str(target), tts->home->path);
            c->ok = false;
        }
        // Show may live in any module (§16) — presentation, not semantics
    } else {
        // user traits may target builtins (satisfaction via impl block)
    }
    // Ord requires Eq in the same module
    if (trait == prelude_trait(c, "Ord")) {
        ImplSym **eqs = impls_for(c, prelude_trait(c, "Eq"), target);
        bool here = false;
        for (usize i = 0; i < ALEN(eqs); i++)
            if (eqs[i]->home == home) here = true;
        if (!here) {
            diag_err(im->span, "impl Ord requires impl Eq in the same module");
            c->ok = false;
        }
    }
    // coverage: every non-default member provided with a matching shape
    for (usize i = 0; i < ALEN(trait->u.trait_.members); i++) {
        Node *m = trait->u.trait_.members[i];
        if (m->u.fn.body) continue;   // default: omission resolves to it
        bool found = false;
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
            if (sig_matches(m, im->u.impl_.methods[k], target)) found = true;
        if (!found) {
            diag_err(im->span, "impl is missing '%s' (required by the trait)",
                     sym_str(m->u.fn.name));
            c->ok = false;
        }
    }
    // (trait, target) uniqueness per module
    ImplSym **prior = impls_for(c, trait, target);
    for (usize i = 0; i < ALEN(prior); i++)
        if (prior[i]->home == home && prior[i]->impl != im) {
            diag_err(im->span, "a second impl of '%s' for '%s' in one module "
                     "duplicates every method",
                     sym_str(tsegs[ALEN(tsegs) - 1]), sym_str(target));
            c->ok = false;
        }
}

void ck_register_impl(Ck *c, Node *im, Module *home) {
    ImplSym *is = arena_alloc(g_ar, sizeof *is, 16);
    memset(is, 0, sizeof *is);
    is->impl = im;
    is->home = home;
    is->trait_name = im->u.impl_.trait_path->u.path.segs[0];
    is->target_name = im->u.impl_.target;
    Sym *tsegs = im->u.impl_.trait_path->u.path.segs;
    if (ALEN(tsegs) == 1) {
        TypeSym *ts = ck_lookup_type(c, home, tsegs[0]);
        is->trait_decl = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
    }
    APUSH(all_impls, is);
}

// ---- generic template checking ----------------------------------------------------------

// Bind a declaration's generic parameters to TY_VARs.
Subst *ck_tvar_subst(Ck *c, GParam *gps) {
    (void)c;
    Subst *subs = NULL;
    for (usize i = 0; i < ALEN(gps); i++) {
        Subst s = { .name = gps[i].name, .to = ty_var(gps[i].name) };
        APUSH(subs, s);
    }
    return subs;
}

// Check a generic fn's body once, as a template, under its tvars.
void ck_check_generic_fn(Ck *c, Node *fn) {
    Subst *subs = ck_tvar_subst(c, fn->u.fn.gparams);
    Ty **ps = NULL;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        Ty *t = ck_subst_ty(c, fn->u.fn.params[i].ty, subs);
        APUSH(ps, t);
    }
    Ty *ret = ck_subst_ty(c, fn->u.fn.ret, subs);
    if (!ret) ret = ty_unit();
    ck_fn_body(c, fn, ps, ret, fn->u.fn.params, false);
}

// ---- instantiation registry -------------------------------------------------------------

typedef struct Inst {
    Node *fn;
    Ty **targs;
    struct Inst *next;
} Inst;

static Inst *insts;

// Find or record an instantiation of `fn` at `targs` (creation order
// is the emitter's monomorphization key).
Node *ck_instantiate(Ck *c, Node *fn, Ty **targs) {
    (void)c;
    for (Inst *i = insts; i; i = i->next) {
        if (i->fn != fn) continue;
        if (ALEN(i->targs) != ALEN(targs)) continue;
        bool same = true;
        for (usize k = 0; k < ALEN(targs); k++)
            if (!ty_eq(i->targs[k], targs[k])) same = false;
        if (same) return fn;
    }
    Inst *i = arena_alloc(g_ar, sizeof *i, 16);
    memset(i, 0, sizeof *i);
    i->fn = fn;
    i->targs = targs;
    i->next = insts;
    insts = i;
    return fn;
}

// Unify a parameter type with an argument type, collecting tvar
// bindings. Returns false on a structural conflict.
bool ck_unify(Ty *param, Ty *arg, Subst **subs) {
    if (!param || !arg) return true;
    if (param->kind == TY_VAR) {
        for (usize i = 0; i < ALEN(*subs); i++) {
            if (!sym_eq((*subs)[i].name, param->u.var)) continue;
            // an identity entry (tvar still bound to itself) is an
            // open binding — rebind it in place
            if ((*subs)[i].to->kind == TY_VAR
                && sym_eq((*subs)[i].to->u.var, param->u.var)) {
                (*subs)[i].to = arg;
                return true;
            }
            return ty_eq((*subs)[i].to, arg);
        }
        Subst s = { .name = param->u.var, .to = arg };
        APUSH(*subs, s);
        return true;
    }
    if (param->kind == TY_APP && arg->kind == TY_APP
        && sym_eq(param->u.app.name, arg->u.app.name)
        && ALEN(param->u.app.args) == ALEN(arg->u.app.args)) {
        for (usize i = 0; i < ALEN(param->u.app.args); i++)
            if (!ck_unify(param->u.app.args[i], arg->u.app.args[i], subs))
                return false;
        return true;
    }
    if (param->kind == TY_SLICE && arg->kind == TY_SLICE)
        return ck_unify(param->u.elem, arg->u.elem, subs);
    if (param->kind == TY_WEAK && arg->kind == TY_WEAK)
        return ck_unify(param->u.elem, arg->u.elem, subs);
    return ty_eq(param, arg);
}

// Bounds verification at an instantiation (§8).
bool ck_verify_bounds(Ck *c, Node *fn, Subst *subs, Node *at) {
    for (usize g = 0; g < ALEN(fn->u.fn.gparams); g++) {
        GParam *gp = &fn->u.fn.gparams[g];
        Ty *bound_ty = NULL;
        for (usize s = 0; s < ALEN(subs); s++)
            if (sym_eq(subs[s].name, gp->name)) bound_ty = subs[s].to;
        if (!bound_ty) continue;
        for (usize b = 0; b < ALEN(gp->bounds); b++) {
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, gp->bounds[b]);
            Node *trait = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
            if (!trait) {
                diag_err(at->span, "bound '%s' is not a trait",
                         sym_str(gp->bounds[b]));
                return false;
            }
            if (!ck_satisfies(c, trait, bound_ty, c->cur_mod)) {
                diag_err(at->span, "'%s' does not satisfy '%s' (required by "
                         "the bound on '%s')", ty_fmt(bound_ty),
                         sym_str(gp->bounds[b]), sym_str(gp->name));
                return false;
            }
        }
    }
    return true;
}

void ck_reset_registry(void) {
    all_impls = NULL;
    insts = NULL;
}

// The type-argument list of an instantiation, in declaration order.
Ty **subst_targets(Ck *c, Node *fn, Subst *subs) {
    (void)c;
    Ty **out = NULL;
    for (usize g = 0; g < ALEN(fn->u.fn.gparams); g++) {
        Ty *t = ty_err();
        for (usize s = 0; s < ALEN(subs); s++)
            if (sym_eq(subs[s].name, fn->u.fn.gparams[g].name)) t = subs[s].to;
        APUSH(out, t);
    }
    return out;
}


// targs of a generic aggregate instantiation from its substitution.
Ty **subst_targets2(Ck *c, GParam *gps, Subst *subs) {
    (void)c;
    Ty **out = NULL;
    for (usize g = 0; g < ALEN(gps); g++) {
        Ty *t = ty_err();
        for (usize s = 0; s < ALEN(subs); s++)
            if (sym_eq(subs[s].name, gps[g].name)) t = subs[s].to;
        APUSH(out, t);
    }
    return out;
}
