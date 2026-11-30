// check2.c — traits (B4.4): the satisfaction registry, impl
// declaration laws, operator-trait seals, generic template checking
// and call-site instantiation with bounds verification.

#include "check_i.h"

// ---- type substitution ------------------------------------------------------------
//
// Self → the impl target; tvars → their bindings. Copies structurally;
// unmapped nodes pass through untouched.

static ImplSym **impls_for(Ck *c, Node *trait, Sym target);   // 2c: the projection's mint consults it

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
    case TY_SHARED: {
        Ty *e = ck_subst_ty(c, t->u.elem, subs);
        return e == t->u.elem ? t : ty_shared(e);
    }
    case TY_ATOMIC: {
        Ty *e = ck_subst_ty(c, t->u.elem, subs);
        return e == t->u.elem ? t : ty_atomic(e);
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
        if (!changed) return t;
        // the decl stamp rides the substitution (the paystamp law:
        // the rebuilt instance keeps naming its decl — a payload
        // type the consumer never imported by name still resolves
        // its fields through the stamp, not its own scope)
        Ty *r = ty_app(t->u.app.name, as);
        r->u.app.decl = t->u.app.decl;
        return r;
    }
    case TY_TUPLE: {
        bool changed = false;
        Ty **es = NULL;
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            Ty *e2 = ck_subst_ty(c, t->u.tuple.elems[i], subs);
            if (e2 != t->u.tuple.elems[i]) changed = true;
            APUSH(es, e2);
        }
        return changed ? ty_tuple(es) : t;
    }
    case TY_ARRAY: {
        Ty *e2 = ck_subst_ty(c, t->u.array.elem, subs);
        if (e2 != t->u.array.elem) return ty_array(e2, t->u.array.n);
        return t;
    }
    case TY_PROJ: {
        // W.0.4.0 §30.4 (2c): RESOLUTION IS AT THE INSTANTIATION —
        // the base's substitution names the concrete type and the
        // satisfying impl's pin names the seat. A tvar binding
        // (the fresh-name renames) REBUILDS the projection under
        // the fresh base — the symbolic form rides the unify
        // dance whole; only a concrete base resolves. The bounds
        // law already proved the impl at the call ('S does not
        // satisfy Q'), and 2b proved the pin exact; the fallbacks
        // poison the clone (the standing already-reported pattern)
        Ty *base = NULL;
        // 2d: a Self-base projection (a trait member's own
        // signature) binds through the table's Self entry — the
        // name-less row, TY_SELF's own convention
        bool want_self = t->u.proj.base.id
                         && sym_eq(t->u.proj.base, intern("Self"));
        for (usize i = 0; i < ALEN(subs); i++) {
            bool match = want_self ? subs[i].name.id == 0
                        : sym_eq(subs[i].name, t->u.proj.base);
            if (match) base = subs[i].to;
        }
        if (!base) return t;   // the base unbound: symbolic stays
        if (base->kind == TY_VAR) {
            if (sym_eq(base->u.var, t->u.proj.base)) return t;
            Ty *r = ty_proj(base->u.var, t->u.proj.trait_,
                            t->u.proj.seat);
            r->u.proj.decl = t->u.proj.decl;
            return r;
        }
        Node *tr = t->u.proj.decl;
        if (tr && tr->kind == ND_TRAIT && base->kind == TY_APP) {
            ImplSym **cands = impls_for(c, tr, base->u.app.name);
            for (usize ci = 0; ci < ALEN(cands); ci++) {
                Node *im = cands[ci]->impl;
                for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
                    Node *pin = im->u.impl_.methods[k];
                    if (pin->kind != ND_TYPE_SEAT) continue;
                    if (!sym_eq(pin->u.fn.name, t->u.proj.seat)) continue;
                    if (!pin->u.fn.ret) continue;
                    if (!ALEN(im->u.impl_.gparams)) return pin->u.fn.ret;
                    // a generic impl's pin rides its own generics:
                    // the base's args bind them positionally
                    Subst *psubs = NULL;
                    for (usize g = 0; g < ALEN(im->u.impl_.gparams); g++) {
                        Ty *arg = g < ALEN(base->u.app.args)
                                  ? base->u.app.args[g] : NULL;
                        Subst s2 = { im->u.impl_.gparams[g].name, arg };
                        APUSH(psubs, s2);
                    }
                    return ck_subst_ty(c, pin->u.fn.ret, psubs);
                }
            }
        }
        return ty_err();
    }
    default:
        return t;
    }
}

// ---- the impl registry ---------------------------------------------------------------

ImplSym **all_impls;   // shared with check2_mono.c (the instantiation registry consults the satisfaction set)

// Trait identity is the declaration node. The prelude's operator
// traits and Show are addressed by pointer identity.
Node *prelude_trait(Ck *c, const char *name) {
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
// The named method of a VISIBLE USER impl of `trait` for `t` —
// the operator dispatch target (== -> eq, < -> lt, .hash(), to_str).
Node *ck_impl_method(Ck *c, const char *trait, Ty *t, Module *from,
                     const char *mname) {
    if (!t || t->kind != TY_APP) return NULL;
    TypeSym *trs = map_get(c->pre->types, trait);
    if (!trs) return NULL;
    if (!ck_impl_visible(c, trs->decl, t, from)) return NULL;
    ImplSym **hits = impls_for(c, trs->decl, t->u.app.name);
    for (usize i = 0; i < ALEN(hits); i++) {
        Module *home = hits[i]->home;
        // the prelude is the universal import (§5's name law):
        // its impls (Option/Result's slotwise Debug, §16.1) are
        // visible from every module
        bool vis = home == from || home == c->prelude;
        for (usize k = 0; !vis && k < ALEN(from->closure); k++)
            if (from->closure[k] == home) vis = true;
        if (!vis) continue;
        for (usize m = 0; m < ALEN(hits[i]->impl->u.impl_.methods); m++) {
            Node *f = hits[i]->impl->u.impl_.methods[m];
            if (f->kind == ND_TYPE_SEAT) continue;   // 2a: pins are not methods
            if (!sym_eq(f->u.fn.name, intern(mname))) continue;
            // a generic impl's methods carry the impl's generics
            // (grafted): dispatch at a concrete type instantiates —
            // the raw body never emits, so payloads compare by
            // content law, never by raw lanes
            if (ALEN(f->u.fn.gparams)
                && ALEN(t->u.app.args) == ALEN(f->u.fn.gparams))
                return ck_instantiate(c, f, home, t->u.app.args);
            return f;
        }
    }
    return NULL;
}

// A VISIBLE USER impl of `trait` for `t` (the native-default
// satisfaction of the operator traits answers through
// ck_satisfies, not here).
bool ck_impl_visible(Ck *c, Node *trait, Ty *t, Module *from) {
    if (!trait || !t || t->kind != TY_APP) return false;
    ImplSym **hits = impls_for(c, trait, t->u.app.name);
    for (usize i = 0; i < ALEN(hits); i++) {
        Module *home = hits[i]->home;
        if (home == from || home == c->prelude) return true;
        for (usize k = 0; k < ALEN(from->closure); k++)
            if (from->closure[k] == home) return true;
    }
    return false;
}

// B1 (§12): the From ring's consult — the ONE visible
// `impl From[E] for F`, the trait's OWN argument matching E
// exactly (a different-E impl for the same F does not match; a
// second same-pair impl is the duplicate-impl law's own
// refusal). Conversion is single-step by construction: the
// consult matches E and F directly, never a chain. Concrete
// trait args only in 0.4.0 — a generic From impl's tvar arg
// does not match (the instantiation seat is a later window's).
Node *ck_from_method(Ck *c, Ty *ftarget, Ty *ferr, Module *from) {
    if (!ftarget || ftarget->kind != TY_APP || !ferr) return NULL;
    TypeSym *trs = map_get(c->pre->types, "From");
    if (!trs) return NULL;
    ImplSym **hits = impls_for(c, trs->decl, ftarget->u.app.name);
    for (usize i = 0; i < ALEN(hits); i++) {
        Module *home = hits[i]->home;
        bool vis = home == from || home == c->prelude;
        for (usize k = 0; !vis && k < ALEN(from->closure); k++)
            if (from->closure[k] == home) vis = true;
        if (!vis) continue;
        Node *im = hits[i]->impl;
        if (ALEN(im->u.impl_.trait_targs) != 1) continue;
        if (!ty_eq(im->u.impl_.trait_targs[0], ferr)) continue;
        for (usize m = 0; m < ALEN(im->u.impl_.methods); m++) {
            Node *f = im->u.impl_.methods[m];
            if (f->kind == ND_TYPE_SEAT) continue;
            if (sym_eq(f->u.fn.name, intern("from"))) return f;
        }
    }
    return NULL;
}

// §25: a visible HAND-WRITTEN impl — a derived impl is the
// default's own satisfaction (no body, the native emission), so
// the retire law and the .hash() dispatch gate must look through
// it; bounds and §4 satisfaction still see it (ck_impl_visible)
bool ck_impl_visible_hand(Ck *c, Node *trait, Ty *t, Module *from) {
    if (!trait || !t || t->kind != TY_APP) return false;
    ImplSym **hits = impls_for(c, trait, t->u.app.name);
    for (usize i = 0; i < ALEN(hits); i++) {
        if (hits[i]->impl->u.impl_.derived) continue;
        Module *home = hits[i]->home;
        if (home == from || home == c->prelude) return true;
        for (usize k = 0; k < ALEN(from->closure); k++)
            if (from->closure[k] == home) return true;
    }
    return false;
}

bool ck_satisfies(Ck *c, Node *trait, Ty *t, Module *from) {
    if (!trait || !t) return false;
    // native: builtins against the prelude's own. Clone rides the
    // same native satisfaction (§26-6, W.0.4.0h row 4): the value
    // copy IS the clone for the copy classes — no impl exists or
    // may exist for them, so the consult is the only seat
    if (trait == prelude_trait(c, "Show")
        || trait == prelude_trait(c, "Debug")
        || trait == prelude_trait(c, "Clone")
        || is_operator_trait(c, trait)) {
        if (ty_is_scalar(t) || t->kind == TY_STRING) return true;
    }
    if (t->kind != TY_APP) return false;
    if (ck_impl_visible(c, trait, t, from)) return true;
    // the operator traits' defaults ARE the satisfaction (§10/§15):
    // an aggregate comparable by the default == satisfies Eq, one
    // hashable by the default hash satisfies Hash. Ord has no
    // default — lt is always user-written, so Ord needs the impl.
    if (trait == prelude_trait(c, "Eq")
        && ck_default_eq_ok(c, t)) return true;
    if (trait == prelude_trait(c, "Hash")
        && ck_default_hash_ok(c, t)) return true;
    return false;
}

// ---- A1 (0.4.0): the supertrait law's seats (type-system §4) ------------------------

// does `trait`'s declared super set (transitively) contain `bound`?
// Cyclic sets refuse at the trait's declaration; the depth cap is
// defensive
bool ck_trait_supers_contain(Ck *c, Node *trait, Sym bound,
                                    int depth) {
    if (depth > 64) return false;
    for (usize s = 0; s < ALEN(trait->u.trait_.supers); s++) {
        if (sym_eq(trait->u.trait_.supers[s], bound)) return true;
        TypeSym *ts = ck_lookup_type(c, c->cur_mod,
                                     trait->u.trait_.supers[s]);
        Node *sup = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
        if (sup && ck_trait_supers_contain(c, sup, bound, depth + 1))
            return true;
    }
    return false;
}

// the impl gate: every declared super, transitively, has an impl
// for `target` in the same module
static bool ck_super_impls_here(Ck *c, Node *trait, Sym target,
                                Module *home, Span at, int depth) {
    if (depth > 64) return true;
    for (usize s = 0; s < ALEN(trait->u.trait_.supers); s++) {
        TypeSym *ts = ck_lookup_type(c, c->cur_mod,
                                     trait->u.trait_.supers[s]);
        Node *sup = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
        if (!sup) {
            diag_err(at, "supertrait '%s' of '%s' is not a trait",
                     sym_str(trait->u.trait_.supers[s]),
                     sym_str(trait->u.trait_.name));
            return false;
        }
        ImplSym **sims = impls_for(c, sup, target);
        bool here = false;
        for (usize i = 0; i < ALEN(sims); i++)
            if (sims[i]->home == home) here = true;
        if (!here) {
            diag_err(at, "impl '%s' requires an impl of supertrait "
                     "'%s' in the same module",
                     sym_str(trait->u.trait_.name),
                     sym_str(sup->u.trait_.name));
            return false;
        }
        if (!ck_super_impls_here(c, sup, target, home, at, depth + 1))
            return false;
    }
    return true;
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

// the death shape (§24-7): `fn drop(mut self)` — exactly one
// bare-self param (mut or not; mut is permission, not resolution)
// and a unit return
static bool is_drop_shape(Node *m) {
    if (!sym_eq(m->u.fn.name, intern("drop"))) return false;
    if (ALEN(m->u.fn.params) != 1) return false;
    Param *p0 = &m->u.fn.params[0];
    if (!sym_eq(p0->name, intern("self")) || p0->ty) return false;
    return !m->u.fn.ret || m->u.fn.ret->kind == TY_UNIT;
}

static bool is_drop_trait(Ck *c, Node *trait) {
    return trait == prelude_trait(c, "Drop");
}

// the initial-value shape (§25): `fn default() -> Self` — zero
// parameters, a Self return, sealed to the prelude's trait+impls
static bool is_default_shape(Node *m) {
    if (!sym_eq(m->u.fn.name, intern("default"))) return false;
    if (ALEN(m->u.fn.params) != 0) return false;
    return m->u.fn.ret && m->u.fn.ret->kind == TY_SELF;
}

static bool is_default_trait(Ck *c, Node *trait) {
    return trait == prelude_trait(c, "Default");
}

// the copying shape (§26): `fn clone(self) -> Self` — one non-mut
// bare self, a Self return
static bool is_clone_shape(Node *m) {
    if (!sym_eq(m->u.fn.name, intern("clone"))) return false;
    if (ALEN(m->u.fn.params) != 1) return false;
    Param *p0 = &m->u.fn.params[0];
    if (!sym_eq(p0->name, intern("self")) || p0->ty || p0->is_mut)
        return false;
    return m->u.fn.ret && m->u.fn.ret->kind == TY_SELF;
}

static bool is_clone_trait(Ck *c, Node *trait) {
    return trait == prelude_trait(c, "Clone");
}

// the advancement shape (§28.2): `fn next(mut self) ->
// Option[_]` — exactly one bare MUT self and a one-arg Option
// return; sealed to the prelude's Iterator trait and its impls
// (§26's twin seal: for-in resolves the prelude's own trait, so
// any other trait with this shape is a dead door)
static bool is_iterator_shape(Node *m) {
    if (!sym_eq(m->u.fn.name, intern("next"))) return false;
    if (ALEN(m->u.fn.params) != 1) return false;
    Param *p0 = &m->u.fn.params[0];
    if (!sym_eq(p0->name, intern("self")) || p0->ty || !p0->is_mut)
        return false;
    Ty *r = m->u.fn.ret;
    if (!r || r->kind != TY_APP) return false;
    if (!sym_eq(r->u.app.name, intern("Option"))) return false;
    return ALEN(r->u.app.args) == 1;
}

static bool is_iterator_trait(Ck *c, Node *trait) {
    return trait == prelude_trait(c, "Iterator");
}

// the seal arm of ck_check_trait_decl (kept beside its siblings'
// inline arms for one law, one place)
static void iterator_seal_check(Ck *c, Node *tr, Node *m) {
    if (is_iterator_shape(m) && !is_iterator_trait(c, tr)
        && c->cur_mod != c->prelude) {
        diag_err(m->span, "the iterator shape ('fn next(mut self) -> "
                 "Option[T]') is sealed to the prelude's Iterator "
                 "trait and its impls");
        c->ok = false;
    }
}

void ck_check_trait_decl(Ck *c, Node *tr) {
    for (usize i = 0; i < ALEN(tr->u.trait_.members); i++) {
        Node *m = tr->u.trait_.members[i];
        if (m->kind == ND_TYPE_SEAT) continue;   // 2a: seats are not methods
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
        // the death shape seals the same way (§24-7): a user trait
        // declaring `drop(mut self)` could never be satisfied — its
        // impl's method would violate the seal
        if (is_drop_shape(m) && tr != prelude_trait(c, "Drop")
            && c->cur_mod != c->prelude) {
            diag_err(m->span, "the death shape ('drop(mut self)') is sealed "
                     "to the prelude's Drop trait and its impls");
            c->ok = false;
        }
        // the initial-value shape seals the same way (§25)
        if (is_default_shape(m) && tr != prelude_trait(c, "Default")
            && c->cur_mod != c->prelude) {
            diag_err(m->span, "the default shape ('fn default() -> Self') "
                     "is sealed to the prelude's Default trait and its "
                     "impls");
            c->ok = false;
        }
        // the copying shape seals the same way (§26)
        if (is_clone_shape(m) && tr != prelude_trait(c, "Clone")
            && c->cur_mod != c->prelude) {
            diag_err(m->span, "the clone shape ('fn clone(self) -> Self') "
                     "is sealed to the prelude's Clone trait and its "
                     "impls");
            c->ok = false;
        }
        // the advancement shape seals the same way (§28.2): a user
        // trait declaring `next(mut self) -> Option[_]` could never
        // back a for-in — the desugar resolves the prelude's trait
        iterator_seal_check(c, tr, m);
    }
    // W.0.4.0 §30.1 (2b): the seat's name shares the trait's member
    // namespace — a seat colliding with a method, or a seat
    // declared twice, refuses at the declaration
    for (usize i = 0; i < ALEN(tr->u.trait_.members); i++) {
        Node *s1 = tr->u.trait_.members[i];
        if (s1->kind != ND_TYPE_SEAT) continue;
        for (usize j = 0; j < ALEN(tr->u.trait_.members); j++) {
            if (j == i) continue;
            Node *s2 = tr->u.trait_.members[j];
            if (!sym_eq(s2->u.fn.name, s1->u.fn.name)) continue;
            if (s2->kind != ND_TYPE_SEAT) {
                diag_err(s1->span, "the seat '%s' collides with a "
                         "method of the trait", sym_str(s1->u.fn.name));
                c->ok = false;
            } else if (j > i) {
                diag_err(s2->span, "the seat '%s' is declared twice "
                         "in the trait", sym_str(s2->u.fn.name));
                c->ok = false;
            }
        }
    }
}

// ---- impl declaration checking --------------------------------------------------------

// W.0.2.3i: the trait's own targs substitute into the WANT before
// the compare (`impl It[i32]`: Option[T] wants Option[i32])
static bool sig_matches(Node *want, Node *got, Sym target_name,
                          Subst *tsubs, Ck *c) {
    if (!sym_eq(want->u.fn.name, got->u.fn.name)) return false;
    if (ALEN(want->u.fn.params) != ALEN(got->u.fn.params)) return false;
    for (usize i = 0; i < ALEN(want->u.fn.params); i++) {
        Ty *wt0 = want->u.fn.params[i].ty;
        Ty *wt = tsubs ? ck_subst_ty(c, wt0, tsubs) : wt0;
        Ty *gt = got->u.fn.params[i].ty;
        if (!wt || !gt) {
            if (wt != gt && !(wt && wt->kind == TY_SELF)) return false;
            continue;
        }
        if (wt->kind == TY_SELF) {
            // Self binds the target: any target-named app matches,
            // and a Self in the impl's own signature is the same
            // shape (§25's Default writes `fn default() -> Self`)
            if (gt->kind != TY_APP || !sym_eq(gt->u.app.name, target_name))
                if (gt->kind != TY_SELF) return false;
            continue;
        }
        if (!ty_eq(wt, gt)) return false;
    }
    Ty *wr0 = want->u.fn.ret, *gr = got->u.fn.ret;
    Ty *wr = tsubs ? ck_subst_ty(c, wr0, tsubs) : wr0;
    if (!wr || !gr) return !wr && !gr;
    if (wr->kind == TY_SELF)
        return (gr->kind == TY_APP && sym_eq(gr->u.app.name, target_name))
               || gr->kind == TY_SELF;
    if (gr->kind == TY_SELF)
        return wr->kind == TY_APP && sym_eq(wr->u.app.name, target_name);
    return ty_eq(wr, gr);
}

void ck_check_impl_decl(Ck *c, Node *im, Module *home) {
    // resolve the trait
    Sym *tsegs = im->u.impl_.trait_path->u.path.segs;
    Node *trait = NULL;
    Module *trhome = NULL;   // B7: the trait decl's home module
    if (ALEN(tsegs) == 1) {
        TypeSym *ts = ck_lookup_type(c, home, tsegs[0]);
        trait = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
        if (ts) trhome = ts->home;
    } else {
        // module-qualified trait
        Binding *b = map_get(home->imports, sym_str(tsegs[0]));
        if (b && b->kind == BIND_MODULE) {
            ModSyms *ms = ck_syms_of(c, b->m);
            TypeSym *ts = ms ? map_get(ms->types, sym_str(tsegs[1])) : NULL;
            trait = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
            if (ts) trhome = ts->home;
        }
    }
    if (!trait) {
        diag_err(im->u.impl_.trait_path->span,
                 "'%s' is not a visible trait",
                 sym_str(tsegs[ALEN(tsegs) - 1]));
        c->ok = false;
        return;
    }
    // W.0.4.0 §31.5: the ownership law — a #[repr(C)] struct
    // carries no Drop impl (the boundary copy is plain bytes: no
    // retain, no release, no death check; a value copy would skip
    // the hook by construction). The impl refuses at the
    // declaration, naming the struct
    if (trait == prelude_trait(c, "Drop")) {
        TypeSym *ts = ck_lookup_type(c, home, im->u.impl_.target);
        if (ts && ts->decl->kind == ND_STRUCT && ts->decl->repr_c) {
            diag_err(im->span, "the struct '%s' is repr(C): a value "
                     "copy would skip the death check by construction "
                     "— a repr(C) struct carries no Drop impl",
                     sym_str(im->u.impl_.target));
            c->ok = false;
            return;
        }
    }
    // W.0.4.0 §30.2 (2b): the impl pins every declared seat
    // exactly once — a pin naming a seat the trait does not
    // declare, a doubly-pinned seat, an unpinned seat, and an
    // unresolved name in a pin are declaration errors naming the
    // seat. The pin's right side walks as an annotation over the
    // impl's visible names (its own generics, Self)
    // §30.5: the gparam era's Iterator[T] spelling refuses FIRST —
    // the named old-arity diagnostic outranks the pin refusals
    if (!ALEN(trait->u.trait_.gparams)
        && ALEN(im->u.impl_.trait_targs)
        && trait == prelude_trait(c, "Iterator")) {
        diag_err(im->span, "the element of 'Iterator' is the "
                 "associated seat 'Item' (0.4.0) — spell "
                 "'impl Iterator for %s' and pin 'type Item = "
                 "...;' (trait arguments are the old arity)",
                 sym_str(im->u.impl_.target));
        c->ok = false;
        return;
    }
    for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
        Node *pin = im->u.impl_.methods[k];
        if (pin->kind != ND_TYPE_SEAT) continue;
        bool declared = false;
        for (usize i = 0; i < ALEN(trait->u.trait_.members); i++)
            if (trait->u.trait_.members[i]->kind == ND_TYPE_SEAT
                && sym_eq(trait->u.trait_.members[i]->u.fn.name,
                          pin->u.fn.name))
                declared = true;
        if (!declared) {
            diag_err(pin->span, "the trait '%s' declares no seat '%s'",
                     sym_str(tsegs[ALEN(tsegs) - 1]),
                     sym_str(pin->u.fn.name));
            c->ok = false;
            continue;
        }
        bool dbl = false;
        for (usize j = 0; j < k; j++)
            if (im->u.impl_.methods[j]->kind == ND_TYPE_SEAT
                && sym_eq(im->u.impl_.methods[j]->u.fn.name,
                          pin->u.fn.name))
                dbl = true;
        if (dbl) {
            diag_err(pin->span, "the seat '%s' is pinned twice in "
                     "this impl", sym_str(pin->u.fn.name));
            c->ok = false;
            continue;
        }
        ck_walk_pin_annotation(c, pin, im->u.impl_.gparams);
    }
    for (usize i = 0; i < ALEN(trait->u.trait_.members); i++) {
        Node *seat = trait->u.trait_.members[i];
        if (seat->kind != ND_TYPE_SEAT) continue;
        bool pinned = false;
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
            if (im->u.impl_.methods[k]->kind == ND_TYPE_SEAT
                && sym_eq(im->u.impl_.methods[k]->u.fn.name,
                          seat->u.fn.name))
                pinned = true;
        if (!pinned) {
            diag_err(im->span, "the impl does not pin the seat '%s' "
                     "(required by the trait)",
                     sym_str(seat->u.fn.name));
            c->ok = false;
        }
    }
    // resolve the target
    Sym target = im->u.impl_.target;
    TypeSym *tts = ck_lookup_type(c, home, target);
    bool op_or_show = is_operator_trait(c, trait)
                      || trait == prelude_trait(c, "Show")
                      || trait == prelude_trait(c, "Debug");
    // §16.1: Option/Result's Debug impls are prelude-owned (the
    // slotwise defaults ARE the impls) — a hand impl outside their
    // home (the prelude) cannot replace them
    if (trait == prelude_trait(c, "Debug") && tts && tts->home != home) {
        const char *tn = sym_str(target);
        if (strcmp(tn, "Option") == 0 || strcmp(tn, "Result") == 0) {
            diag_err(im->span, "the Debug impls of '%s' are the "
                     "prelude's own slotwise defaults (§16.1) — a "
                     "hand impl cannot replace them", tn);
            c->ok = false;
            return;
        }
    }
    // the Clone laws (§26): user aggregates, home module, the
    // sealed shape
    if (is_clone_trait(c, trait)) {
        if (!tts || (tts->decl->kind != ND_STRUCT
                     && tts->decl->kind != ND_ENUM)) {
            diag_err(im->span, "a Clone impl targets a user struct or "
                     "enum ('%s' is not one; a builtin copy is a library "
                     "fn's business)", sym_str(target));
            c->ok = false;
            return;
        }
        if (tts->home != home) {
            diag_err(im->span, "a Clone impl lives in the target's home "
                     "module ('%s' lives in '%s')",
                     sym_str(target), tts->home->path);
            c->ok = false;
            return;
        }
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
            Node *f = im->u.impl_.methods[k];
            if (f->kind == ND_TYPE_SEAT) continue;   // 2a: pins are not methods
            if (sym_eq(f->u.fn.name, intern("clone"))
                && !is_clone_shape(f)) {
                diag_err(f->span, "the Clone member's shape is sealed: "
                         "'fn clone(self) -> Self' — one immutable self, "
                         "no further parameters");
                c->ok = false;
            }
        }
    }
    // the Default laws (§25): user aggregates, home module, the
    // sealed shape (§15's twin for the constructor)
    if (is_default_trait(c, trait)) {
        if (!tts || (tts->decl->kind != ND_STRUCT
                     && tts->decl->kind != ND_ENUM)) {
            diag_err(im->span, "a Default impl targets a user struct or "
                     "enum ('%s' is not one)", sym_str(target));
            c->ok = false;
            return;
        }
        if (tts->home != home) {
            diag_err(im->span, "a Default impl lives in the target's home "
                     "module ('%s' lives in '%s')",
                     sym_str(target), tts->home->path);
            c->ok = false;
        }
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
            Node *f = im->u.impl_.methods[k];
            if (f->kind == ND_TYPE_SEAT) continue;   // 2a: pins are not methods
            if (sym_eq(f->u.fn.name, intern("default"))
                && !is_default_shape(f)) {
                diag_err(f->span, "the Default member's shape is sealed: "
                         "'fn default() -> Self' — no parameters");
                c->ok = false;
            }
        }
    }
    // the target-spell's arity law (W.R19 B6, generalized): a
    // bracketed target names the impl's own parameters against the
    // target's declared ones — impl[T] Drop for Wrap[T] and
    // impl[T] Eq for Wrap[T] alike. A bracketed spell on a
    // non-generic target (or any count mismatch) leaves the impl's
    // machinery unable to engage — the emit never materializes the
    // method for the concrete target (the dead-impl hole the B6
    // probe found boot answering at the emit, one trait too late) —
    // so the spell refuses at the declaration, every trait alike.
    // Derives are exempt: the derive grammar carries no parameter
    // list (the bracketed spell is unspellable there), and a
    // generic TARGET under a derive is the derive lane's own named
    // refusal below
    if (!im->u.impl_.derived && tts
               && ALEN(im->u.impl_.targs)
               != ALEN(tts->decl->u.struct_.gparams)) {
        diag_err(im->span, "impl %s for '%s' — the target's "
                 "type-parameter list (%zu) must match the "
                 "struct's (%zu)",
                 sym_str(tsegs[ALEN(tsegs) - 1]), sym_str(target),
                 ALEN(im->u.impl_.targs),
                 tts->decl->kind == ND_STRUCT
                     ? ALEN(tts->decl->u.struct_.gparams) : 0);
        c->ok = false;
        return;
    }
    // the Drop laws (§24-6): a user struct, in its home module.
    // B6 (W.R19): the generic target spell — impl[T] Drop for
    // Wrap[T] — must match the struct's own parameter list: a
    // bracketed target on a non-generic struct refuses, and the
    // arity must be exact (the hook instantiates per instance)
    if (is_drop_trait(c, trait)) {
        if (!tts || tts->decl->kind != ND_STRUCT) {
            diag_err(im->span, "a Drop impl targets a user struct ('%s' "
                     "is not one; enums are inline values with no death "
                     "check, builtins and slices carry no hook)",
                     sym_str(target));
            c->ok = false;
            return;
        }
        if (tts->home != home) {
            diag_err(im->span, "a Drop impl lives in the target's home "
                     "module ('%s' lives in '%s')",
                     sym_str(target), tts->home->path);
            c->ok = false;
        }
        // the sealed shape: every provided `drop` must carry the
        // death shape (coverage below forces one to exist)
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
            Node *f = im->u.impl_.methods[k];
            if (f->kind == ND_TYPE_SEAT) continue;   // 2a: pins are not methods
            if (sym_eq(f->u.fn.name, intern("drop")) && !is_drop_shape(f)) {
                diag_err(f->span, "the Drop method's shape is sealed: "
                         "'fn drop(mut self)' — no further parameters, "
                         "unit return");
                c->ok = false;
            }
        }
    } else if (op_or_show) {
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
    // W.R19 B7 (module-system §8): the orphan law — the impl lives
    // in its trait's package or its target type's package; a
    // foreign trait on a foreign type refuses by name. The package
    // notion is the field-privacy law's own (pkg_dir + the tree
    // containment, mods_path_in_package — a sub-package is a
    // foreign package here, as §29's tree reads). The block rides
    // AFTER the sealed traits' own stricter home laws above: §8
    // keeps those, and a sealed-trait refusal names its own law
    {
        TypeSym *tts_o = ck_lookup_type(c, home, im->u.impl_.target);
        Module *thome = tts_o ? tts_o->home : NULL;
        const char *rp = trhome ? ck_field_pkg(trhome) : NULL;
        const char *tp = thome ? ck_field_pkg(thome) : NULL;
        bool in_trait = rp && mods_path_in_package(home->path, rp);
        bool in_type = tp && mods_path_in_package(home->path, tp);
        if (rp && tp && !in_trait && !in_type) {
            diag_err(im->span, "the orphan law — impl %s for %s lives "
                     "in neither the trait's package (%s) nor the "
                     "type's package (%s)",
                     sym_str(tsegs[ALEN(tsegs) - 1]),
                     sym_str(im->u.impl_.target), rp, tp);
            c->ok = false;
            return;
        }
        // B7: whole-program coherence — one (trait, type) pair has
        // exactly one impl in the whole program; the second errors
        // at its own declaration (the registry holds every
        // registered impl of the graph at this pass)
        ImplSym **mine = impls_for(c, trait, im->u.impl_.target);
        usize n = mine ? ALEN(mine) : 0;
        if (n > 1) {
            diag_err(im->span, "impl %s for %s more than once — one "
                     "(trait, type) pair has exactly one impl in the "
                     "whole program (module-system §8)",
                     sym_str(tsegs[ALEN(tsegs) - 1]),
                     sym_str(im->u.impl_.target));
            c->ok = false;
            return;
        }
    }
    // §25: a derived impl materializes the default as the
    // satisfaction — Eq/Hash only, aggregate target, home module,
    // every slot default-safe, and no hand-written twin in the
    // module (the duplicate-impl law below covers the pair)
    if (im->u.impl_.derived) {
        bool is_dbg = trait == prelude_trait(c, "Debug");
        bool is_dflt = trait == prelude_trait(c, "Default");
        bool is_cln = trait == prelude_trait(c, "Clone");
        bool ok_trait = trait == prelude_trait(c, "Eq")
                        || trait == prelude_trait(c, "Hash")
                        || is_dbg || is_dflt || is_cln;
        if (!ok_trait) {
            diag_err(im->span, "only Eq, Hash, Debug, Clone, and Default "
                     "derive (the §25 law; '%s' has no compiler-generated "
                     "body)",
                     sym_str(tsegs[ALEN(tsegs) - 1]));
            c->ok = false;
            return;
        }
        // B5 (W.R19): Clone and Default derive struct targets in this
        // cut — an enum's tag dispatch (Clone) and its zero (Default)
        // hand-write the impl; Default's slots pre-gate zero-safe (the
        // zero cannot be expressed outside the law). Clone's slot law
        // rides the minted body's own check (self.f.clone() through
        // the method-resolution law), the Debug precedent
        if (is_dflt || is_cln) {
            if (!tts || tts->decl->kind != ND_STRUCT) {
                diag_err(im->span, "derive %s targets a struct in this "
                         "cut — an enum's %s hand-writes the impl",
                         is_dflt ? "Default" : "Clone",
                         is_dflt ? "zero law" : "tag dispatch");
                c->ok = false;
                return;
            }
            if (ALEN(tts->decl->u.struct_.gparams)) {
                diag_err(im->span, "a derive targets a non-generic "
                         "aggregate in 0.4.0 — a generic target "
                         "hand-writes the impl with its own bounds");
                c->ok = false;
                return;
            }
            if (is_dflt) {
                const char *bad = NULL;
                if (!ck_default_derive_ok(c, tts->decl, &bad)) {
                    diag_err(im->span, "derive Default cannot derive "
                             "'%s' — a non-zero-safe slot ('%s') "
                             "refuses; hand-write the impl",
                             sym_str(target), bad ? bad : "?");
                    c->ok = false;
                    return;
                }
            }
            return;   // the mint rides the body pass (check.c)
        }
        if (!tts || (tts->decl->kind != ND_STRUCT
                     && tts->decl->kind != ND_ENUM)) {
            diag_err(im->span, "a derive targets a user struct or enum "
                     "('%s' is not one)", sym_str(target));
            c->ok = false;
            return;
        }
        if (tts->home != home) {
            diag_err(im->span, "a derive lives in the target's home "
                     "module ('%s' lives in '%s')",
                     sym_str(target), tts->home->path);
            c->ok = false;
            return;
        }
        // §16.1: the derive's own named refusals (a generic target,
        // the hygiene law) live with the lane (check_debug.c)
        if (is_dbg && !ck_debug_derive_gate(c, im, tts->decl)) {
            c->ok = false;
            return;
        }
        Ty *tt = ty_app(target, NULL);
        bool safe = trait == prelude_trait(c, "Eq")
                    ? ck_default_eq_ok(c, tt)
                    : trait == prelude_trait(c, "Hash")
                      ? ck_default_hash_ok(c, tt)
                      : ck_default_debug_ok(c, tt);
        if (!safe) {
            diag_err(im->span, "the byte law cannot derive '%s' — a "
                     "never-listed or disabling slot refuses; hand-write "
                     "the impls instead",
                     sym_str(tsegs[ALEN(tsegs) - 1]));
            c->ok = false;
            return;
        }
        // derive Hash beside a HAND-written Eq refuses (the retire
        // law: the hand eq retires the default fold this derive IS)
        if (trait == prelude_trait(c, "Hash")) {
            ImplSym **eqs = impls_for(c, prelude_trait(c, "Eq"), target);
            for (usize i = 0; i < ALEN(eqs); i++)
                if (eqs[i]->home == home && !eqs[i]->impl->u.impl_.derived) {
                    diag_err(im->span, "derive Hash beside a hand-written "
                             "impl Eq refuses — the hand eq retires the "
                             "default fold; hand-write Hash too");
                    c->ok = false;
                    return;
                }
        }
        return;   // no members to cover: the default IS the body
    }
    // A1 (type-system §4): the supertrait impl gate — §15's pinned
    // Ord/Eq edge generalized to the declared supers (the prelude's
    // own `trait Ord: Eq` is the first instance). Every super,
    // transitively, must have an impl for this target in the same
    // module; cyclic sets refuse at the trait's declaration, so the
    // walk terminates (the depth cap is defensive)
    if (!ck_super_impls_here(c, trait, target, home, im->span, 0))
        c->ok = false;
    // W.0.2.3i: the trait's own arguments substitute into the
    // member signatures (arity-checked)
    Subst *tsubs = NULL;
    if (!ALEN(trait->u.trait_.gparams)
        && ALEN(im->u.impl_.trait_targs)) {
        // W.0.4.0 §30.5: the element-gparam era's spelling — a
        // NAMED diagnostic quoting the old arity (both compilers
        // identically)
        if (trait == prelude_trait(c, "Iterator")) {
            diag_err(im->span, "the element of 'Iterator' is the "
                     "associated seat 'Item' (0.4.0) — spell "
                     "'impl Iterator for %s' and pin 'type Item = "
                     "...;' (trait arguments are the old arity)",
                     sym_str(target));
            c->ok = false;
            return;
        }
        diag_err(im->span, "'%s' takes no trait arguments",
                 sym_str(trait->u.trait_.name));
        c->ok = false;
        return;
    }
    if (ALEN(trait->u.trait_.gparams)) {
        if (ALEN(im->u.impl_.trait_targs)
            != ALEN(trait->u.trait_.gparams)) {
            diag_err(im->span, "impl of '%s' wants %zu trait "
                     "argument(s), got %zu",
                     sym_str(trait->u.trait_.name),
                     ALEN(trait->u.trait_.gparams),
                     ALEN(im->u.impl_.trait_targs));
            c->ok = false;
            return;
        }
        for (usize g = 0; g < ALEN(trait->u.trait_.gparams); g++) {
            Subst ss = { .name = trait->u.trait_.gparams[g].name,
                         .to = im->u.impl_.trait_targs[g] };
            APUSH(tsubs, ss);
        }
    }
    // 2d: the trait member's Self-projections resolve at the
    // impl's TARGET through the table's Self entry — the target
    // instance spells the impl's targs as bare apps (the unwalked
    // method sigs' own form, so the pin's resolution compares
    // equal by ty_eq). SEATED traits only: the seatless operator
    // family's shape compare keeps its raw-Self flow (the entry
    // would substitute TY_SELF early and break the sealed shapes)
    {
        bool seated = false;
        for (usize i = 0; i < ALEN(trait->u.trait_.members); i++)
            if (trait->u.trait_.members[i]->kind == ND_TYPE_SEAT)
                seated = true;
        if (seated) {
            Ty **tinst = NULL;
            for (usize t = 0; t < ALEN(im->u.impl_.targs); t++) {
                Ty *ta = ty_app(im->u.impl_.targs[t], NULL);
                APUSH(tinst, ta);
            }
            Ty *tapp = ty_app(target, tinst);
            Subst sf = { .name = SYM_NONE, .to = tapp };
            APUSH(tsubs, sf);
        }
    }
    // coverage: every non-default member provided with a matching shape
    for (usize i = 0; i < ALEN(trait->u.trait_.members); i++) {
        Node *m = trait->u.trait_.members[i];
        if (m->kind == ND_TYPE_SEAT) continue;   // 2a: seat coverage is 2b
        if (m->u.fn.body) continue;   // default: omission resolves to it
        bool found = false;
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
            if (sig_matches(m, im->u.impl_.methods[k], target,
                              tsubs, c)) found = true;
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

// The impl that carries `method` (its own generics prefix holds a
// generic impl's bounds), or NULL — the tvar Eq law reads it.
Node *ck_impl_of_method(Node *method) {
    for (usize i = 0; i < ALEN(all_impls); i++) {
        Node *im = all_impls[i]->impl;
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
            if (im->u.impl_.methods[k] == method) return im;
    }
    return NULL;
}

// ---- the Drop hook (§24) ----------------------------------------------------------------

// the drop method of a struct decl, matched by target name +
// home module (the home-module law makes the pair unique); NULL
// when the struct carries no Drop impl. A GENERIC impl (d2)
// instantiates for the instance — ck_instantiate is idempotent,
// and the check side pre-records the instantiation when the
// struct instance is recorded (ck_record_struct_inst), so the
// emit-time lookup here only HITS the existing clone. A generic
// impl without an instance (the bare template decl) returns
// NULL: the raw body never emits.
Node *ck_drop_method_of(Ck *c, Node *struct_decl, Module *home,
                        Ty *inst) {
    Node *drop_trait = prelude_trait(c, "Drop");
    if (!drop_trait) return NULL;
    for (usize i = 0; i < ALEN(all_impls); i++) {
        if (all_impls[i]->trait_decl != drop_trait) continue;
        if (all_impls[i]->home != home) continue;
        if (!sym_eq(all_impls[i]->target_name,
                    struct_decl->u.struct_.name)) continue;
        Node *im = all_impls[i]->impl;
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
            if (im->u.impl_.methods[k]->kind == ND_TYPE_SEAT) continue;   // 2a: a pin is not the death method
            if (!sym_eq(im->u.impl_.methods[k]->u.fn.name, intern("drop")))
                continue;
            Node *m = im->u.impl_.methods[k];
            if (!ALEN(im->u.impl_.targs)) return m;
            if (!inst || ALEN(inst->u.app.args)
                          != ALEN(im->u.impl_.targs))
                return NULL;
            return ck_instantiate(c, m, all_impls[i]->home,
                                  inst->u.app.args);
        }
    }
    return NULL;
}

// d2: a newly recorded struct instance pre-instantiates its
// generic Drop method (the walker's demand is the INSTANCE, not
// a call — nothing else would trigger the clone)
void ck_drop_inst_for(Ck *c, Node *decl, Ty *inst) {
    Node *drop_trait = prelude_trait(c, "Drop");
    if (!drop_trait || !inst) return;
    for (usize i = 0; i < ALEN(all_impls); i++) {
        if (all_impls[i]->trait_decl != drop_trait) continue;
        if (!sym_eq(all_impls[i]->target_name,
                    decl->u.struct_.name)) continue;
        if (!ALEN(all_impls[i]->impl->u.impl_.targs)) continue;
        if (ALEN(inst->u.app.args)
            != ALEN(all_impls[i]->impl->u.impl_.targs)) continue;
        Node *im = all_impls[i]->impl;
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
            if (im->u.impl_.methods[k]->kind == ND_TYPE_SEAT) continue;   // 2a
            else if (sym_eq(im->u.impl_.methods[k]->u.fn.name, intern("drop"))) {
                ck_instantiate(c, im->u.impl_.methods[k],
                               all_impls[i]->home, inst->u.app.args);
                return;
            }
    }
}

// a resolved method is death-check-only (§24-8) when it is named
// `drop` and its owner carries a Drop impl — owner-keyed so the
// refusal covers the impl's method and any same-named owner-method
// alike (the name belongs to the death check on that type)
bool ck_is_drop_method(Ck *c, Node *method) {
    Node *drop_trait = prelude_trait(c, "Drop");
    if (!drop_trait || !sym_eq(method->u.fn.name, intern("drop")))
        return false;
    if (!method->u.fn.owner.id) return false;
    for (usize i = 0; i < ALEN(all_impls); i++) {
        if (all_impls[i]->trait_decl != drop_trait) continue;
        if (sym_eq(all_impls[i]->target_name, method->u.fn.owner))
            return true;
    }
    return false;
}

// the no-resurrect walk (§24-5): inside a drop body the bare name
// `self` may appear ONLY as a field-access base or a method-call
// receiver. Every other position is a named refusal — an escape
// would leave a stored alias watching a dead block (the walker's
// sentinel protects the check, not the program's meaning).
static void noresurrect_walk(Ck *c, Node *n, bool self_ok) {
    if (!n) return;
    switch (n->kind) {
    case ND_PATH:
        if (!self_ok && ALEN(n->u.path.segs) == 1
            && sym_eq(n->u.path.segs[0], intern("self"))) {
            diag_err(n->span, "the no-resurrect law: 'self' may not leave "
                     "a drop body — only 'self.field' reads and 'self.'"
                     "method() calls are legal here");
            c->ok = false;
        }
        return;
    case ND_FIELD:
        noresurrect_walk(c, n->u.field.recv, true);
        return;
    case ND_METHOD:
        noresurrect_walk(c, n->u.method.recv, true);
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            noresurrect_walk(c, n->u.method.args[i], false);
        return;
    case ND_TUP_IX:
        noresurrect_walk(c, n->u.tup_ix.recv, true);
        return;
    case ND_CALL:
        noresurrect_walk(c, n->u.call.callee, false);
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            noresurrect_walk(c, n->u.call.args[i], false);
        return;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            noresurrect_walk(c, n->u.block.stmts[i], false);
        noresurrect_walk(c, n->u.block.tail, false);
        return;
    case ND_LET:
        if (n->u.let_.pat) noresurrect_walk(c, n->u.let_.pat, false);
        noresurrect_walk(c, n->u.let_.init, false);
        return;
    case ND_ASSIGN:
        noresurrect_walk(c, n->u.assign.lhs, false);
        noresurrect_walk(c, n->u.assign.rhs, false);
        return;
    case ND_IF:
        noresurrect_walk(c, n->u.if_.cond, false);
        noresurrect_walk(c, n->u.if_.then_blk, false);
        noresurrect_walk(c, n->u.if_.else_blk, false);
        return;
    case ND_WHILE: case ND_LOOP:
        noresurrect_walk(c, n->u.loop_.cond, false);
        noresurrect_walk(c, n->u.loop_.body, false);
        return;
    case ND_FOR:
        noresurrect_walk(c, n->u.for_.iter, false);
        if (n->u.for_.hi) noresurrect_walk(c, n->u.for_.hi, false);
        noresurrect_walk(c, n->u.for_.body, false);
        return;
    case ND_MATCH:
        noresurrect_walk(c, n->u.match_.scrutinee, false);
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++)
            noresurrect_walk(c, n->u.match_.arms[i], false);
        return;
    case ND_ARM:
        noresurrect_walk(c, n->u.arm.pat, false);
        noresurrect_walk(c, n->u.arm.guard, false);
        noresurrect_walk(c, n->u.arm.body, false);
        return;
    case ND_RETURN: case ND_DEFER: case ND_EXPR_STMT:
    case ND_UNSAFE: case ND_Q: case ND_PANIC:
        noresurrect_walk(c, n->u.expr1, false);
        return;
    case ND_INDEX:
        noresurrect_walk(c, n->u.index.recv, false);
        noresurrect_walk(c, n->u.index.idx, false);
        return;
    case ND_SLICE:
        noresurrect_walk(c, n->u.range.recv, false);
        noresurrect_walk(c, n->u.range.lo, false);
        noresurrect_walk(c, n->u.range.hi, false);
        return;
    case ND_STRUCT_LIT: case ND_VARIANT:
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++)
            noresurrect_walk(c, n->u.agg.fvals[i], false);
        return;
    case ND_MAKE:
        noresurrect_walk(c, n->u.make.count, false);
        noresurrect_walk(c, n->u.make.fill, false);
        return;
    case ND_SLICE_LIT: case ND_TUPLE: case ND_PAT_OR: case ND_PAT_TUPLE:
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            noresurrect_walk(c, n->u.elems[i], false);
        return;
    case ND_ARRAY_REP:
        noresurrect_walk(c, n->u.arep.val, false);
        return;
    case ND_WEAK_FROM:
        noresurrect_walk(c, n->u.expr1, false);
        return;
    case ND_WEAK_NONE:
        return;
    case ND_UNARY:
        noresurrect_walk(c, n->u.unary.opnd, false);
        return;
    case ND_BINARY:
        noresurrect_walk(c, n->u.binary.l, false);
        noresurrect_walk(c, n->u.binary.r, false);
        return;
    case ND_CLOSURE:
        if (n->u.fn.body) noresurrect_walk(c, n->u.fn.body, false);
        return;
    case ND_AS:
        noresurrect_walk(c, n->u.as_.expr, false);
        return;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(n->u.pat_var.pats); i++)
            noresurrect_walk(c, n->u.pat_var.pats[i], false);
        for (usize i = 0; i < ALEN(n->u.pat_var.fpats); i++)
            noresurrect_walk(c, n->u.pat_var.fpats[i], false);
        return;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(n->u.pat_struct.fpats); i++)
            noresurrect_walk(c, n->u.pat_struct.fpats[i], false);
        return;
    default:
        return;
    }
}

void ck_check_drop_body(Ck *c, Node *method) {
    if (method->u.fn.body) noresurrect_walk(c, method->u.fn.body, false);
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

