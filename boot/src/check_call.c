// check_call.c — call resolution: exact-match-unique overload
// picking, printf-anchor fmt checking, variant constructors,
// bound methods, the intrinsic surface, and spawn's weak-sight
// rule. Cut from check_stmt.c at a pure seam (the file-size
// law's staged repayment); the bodies are verbatim, the family
// is self-contained (its cross-TU seats — ck_call,
// fn_display_name — already ride check_i.h).

#include "check_i.h"
#include "fmtdir.h"

// ---- calls ------------------------------------------------------------------------

static bool arg_matches(Ck *c, Node *arg, Ty *param, Ty **out) {
    Ty *t = ck_expr(c, arg, param);
    *out = t;
    return ty_eq(t, param);
}

// The printf family are prelude anchors (B6.3): the fmt must be a
// string literal, the placeholders (bare '{}' or directed '{:…}',
// F1.5) are counted at compile time, every further argument must
// be printable (§16), and every directive must agree with its
// argument's type. They never type as ordinary variadic string
// sinks.
static bool is_printf_anchor(Ck *c, Overload *ov) {
    Node *fn = ov->fn;
    usize np = ALEN(fn->u.fn.params);
    return ov->home == c->prelude && !fn->u.fn.owner.id && np > 0
        && fn->u.fn.params[np - 1].variadic
        && (sym_eq(fn->u.fn.name, intern("printf"))
            || sym_eq(fn->u.fn.name, intern("eprintf"))
            || sym_eq(fn->u.fn.name, intern("format")));
}

// A directive's type agreement (§16): a base needs an integer, the
// '0' flag a number, a precision a float. Width and alignment pad
// any printable value's rendered text.
static bool fmt_dir_type_ok(const FmtDir *d, Ty *t, Node *arg) {
    if (!t) return false;
    // the Debug directive takes no companions (parse refused them
    // already); it adds no type agreement of its own — the hole's
    // debuggable law (§16.1) is the whole law
    if (d->debug) return true;
    bool intg = t->kind == TY_I8 || t->kind == TY_I16
                || t->kind == TY_I32 || t->kind == TY_I64
                || t->kind == TY_U8 || t->kind == TY_U16
                || t->kind == TY_U32 || t->kind == TY_U64
                || t->kind == TY_USIZE;
    bool num = intg || t->kind == TY_F32 || t->kind == TY_F64;
    if (d->base && !intg) {
        diag_err(arg->span, "a base directive ('%c') needs an integer "
                 "argument", d->base_ch);
        return false;
    }
    if (d->zero && !num) {
        diag_err(arg->span, "the '0' flag needs a number argument");
        return false;
    }
    if (d->has_prec && !(t->kind == TY_F32 || t->kind == TY_F64)) {
        diag_err(arg->span, "a precision ('.%u') needs a float argument",
                 d->prec);
        return false;
    }
    return true;
}

// Exact-match-unique over candidates; zero or many is the error.
// The hit returns BY POINTER into the caller's candidate array (the
// module's registry) — callers copy before mutating (the generic
// instantiation rebinds the call to a clone).
static Overload *pick_overload(Ck *c, Node *e, Overload *cands, Node **args,
                               bool *arg_mut, usize nargs, Ty *want) {
    (void)arg_mut;   // marker pairing is B4.3's law
    Overload *hit = NULL;
    Subst *hit_subs = NULL;
    Subst *hit_ren = NULL, *hit_back = NULL;   // the seam's rename/wash
    usize hits = 0;
    for (usize i = 0; i < ALEN(cands); i++) {
        Node *fn = cands[i].fn;
        if (is_printf_anchor(c, &cands[i])) {
            if (nargs < 1) continue;
            bool ok = true;
            Node *fmt = args[0];
            FmtEv *evs = NULL;
            u32 nev = 0;
            if (fmt->kind != ND_STRING) {
                diag_err(fmt->span, "the format string must be a string "
                         "literal");
                ok = false;
            } else {
                const char *serr = NULL;
                u32 serrpos = 0;
                if (!fmt_scan(fmt->u.lit.sval, fmt->u.lit.slen, &evs,
                              &nev, &serr, &serrpos)) {
                    diag_err(fmt->span, "format string byte %u: %s",
                             serrpos, serr);
                    ok = false;
                }
            }
            if (ok) {
                u32 holes = 0;
                for (u32 k = 0; k < nev; k++) {
                    if (!evs[k].is_hole) continue;
                    if (evs[k].dir.base) ck_note_base_directive();
                    holes++;
                    if (holes > nargs - 1) continue;   // the count check reports
                    Ty *t = ck_expr(c, args[holes], NULL);
                    // the ? hole routes through the Debug lane
                    // (§16.1); every other placeholder through §16
                    bool pok = evs[k].dir.debug
                        ? ck_ty_debuggable(c, t, args[holes])
                        : ck_ty_printable(c, t, args[holes]);
                    if (!pok) {
                        ok = false;
                        continue;
                    }
                    if (!fmt_dir_type_ok(&evs[k].dir, t, args[holes]))
                        ok = false;
                }
                if (holes != nargs - 1) {
                    diag_err(e->span, "the format string has %u '{}' "
                             "placeholder(s) but %zu argument(s) follow",
                             holes, nargs - 1);
                    ok = false;
                }
            }
            if (ok) {
                hit = &cands[i];
                hit_subs = NULL;
                hit_ren = NULL;
                hit_back = NULL;
                hits++;
            }
            continue;
        }
        usize np = ALEN(fn->u.fn.params);
        bool variadic = np > 0 && fn->u.fn.params[np - 1].variadic;
        if (variadic ? (nargs + 1 < np) : (np != nargs)) continue;
        // the variable-identity seam (rung (3), pick (A)): the
        // candidate's tvars enter the unify dance under FRESH
        // names, so a caller's same-named tvar can never alias
        // them in the name-keyed table — ren parametrizes the
        // signature, subs is the binding table, back is the wash
        Subst *ren = NULL, *subs = NULL, *back = NULL;
        ck_fresh_subst(c, fn->u.fn.gparams, &ren, &subs, &back);
        Ty **sig2 = NULL;   // the renamed param types, once
        for (usize p = 0; p < np; p++) {
            Ty *pt2 = ck_subst_ty(c, fn->u.fn.params[p].ty, ren);
            APUSH(sig2, pt2);
        }
        if (fn->u.fn.owner.id && ALEN(fn->u.fn.params) > 0
            && sym_eq(fn->u.fn.params[0].name, intern("self"))) {
            // methods: first param is the receiver, matched by caller
        }
        bool ok = true;
        for (usize a = 0; a < nargs && ok; a++) {
            Ty *t = NULL;
            Param *pa = &fn->u.fn.params[a < np ? a : np - 1];   // rest rides the last
            // the unify key rides the fresh spellings; the want
            // handed to the arg's own checking is the declared-
            // rendered twin (today's exact tree) — a fresh name
            // can never reach a diagnostic through the arg walk
            Ty *want_fresh = ck_subst_ty(c, sig2[a < np ? a : np - 1],
                                         subs);
            Ty *want = ck_subst_ty_fresh(c, pa->ty, ren, subs, back);
            if (!want) want = ty_err();
            arg_matches(c, args[a], want, &t);
            bool dynco2 = false;
            if (want_fresh && want_fresh->kind == TY_DYN
                && t && t->kind == TY_APP && ok) {
                TypeSym *dts = ck_lookup_type(c, c->cur_mod,
                                              want_fresh->u.dyn_.trait_);
                Node *dtr = dts && dts->decl->kind == ND_TRAIT
                            ? dts->decl : NULL;
                if (dtr && ck_impl_visible(c, dtr, t, c->cur_mod)) {
                    ck_dyn_coerce(c, args[a]->span, want_fresh, t);
                    dynco2 = true;
                } else {
                    ok = false;
                }
            }
            // exact equality or tvar unification (generics)
            if (ok && !dynco2
                && !ck_unify(want_fresh, t, &subs)) ok = false;
            // mut markers pair in both directions (§14)
            bool marked = arg_mut && arg_mut[a];
            if (marked != pa->is_mut) ok = false;
        }
        if (ok) {
            hit = &cands[i];
            hit_subs = subs;
            hit_ren = ren;
            hit_back = back;
            hits++;
        }
    }
    if (hits == 1) {
        // §25 (the self lane's own law, check/lib.rho's twin): the
        // generic-ness of a self-less associated ctor rides the
        // OWNER's declared gparams. An impl member's own [T]
        // grafts in the impl-bodies pass of its HOME module — a
        // consumer's impl body can check before that pass pins the
        // node, so gparams sit empty and the raw SelfT ret escapes.
        // Graft the owner's gparams and stamp Self with the owner
        // instance over fresh tvars here (the later graft sees them
        // seated and skips — idempotent, the annotation pass's own
        // law for struct methods).
        if (!ALEN(hit->fn->u.fn.gparams) && hit->fn->u.fn.owner.id) {
            TypeSym *ots = ck_lookup_type(c, c->cur_mod,
                                          hit->fn->u.fn.owner);
            if (ots && ots->decl->kind == ND_STRUCT
                && ALEN(ots->decl->u.struct_.gparams)) {
                Subst *osubs = NULL;
                Ty **tinst = NULL;
                for (usize g = 0;
                     g < ALEN(ots->decl->u.struct_.gparams); g++) {
                    GParam gp = ots->decl->u.struct_.gparams[g];
                    Ty *tv = ty_var(gp.name);
                    Subst s = { gp.name, tv };
                    APUSH(osubs, s);
                    APUSH(tinst, tv);
                    APUSH(hit->fn->u.fn.gparams, gp);
                }
                Subst sf = { SYM_NONE,
                             ty_app(hit->fn->u.fn.owner, tinst) };
                APUSH(osubs, sf);
                for (usize p = 0; p < ALEN(hit->fn->u.fn.params); p++)
                    if (hit->fn->u.fn.params[p].ty)
                        hit->fn->u.fn.params[p].ty =
                            ck_subst_ty(c, hit->fn->u.fn.params[p].ty,
                                        osubs);
                if (hit->fn->u.fn.ret)
                    hit->fn->u.fn.ret =
                        ck_subst_ty(c, hit->fn->u.fn.ret, osubs);
            }
        }
        if (ALEN(hit->fn->u.fn.gparams)) {
            // the read-out: fresh bindings map back to declared
            // names (open positions are the declared tvar — the
            // pre-identity representation every consumer below
            // was written against)
            Ty **tgs = hit_ren
                ? subst_targets_fresh(c, hit->fn->u.fn.gparams,
                                      hit_ren, hit_subs, hit_back)
                : subst_targets(c, hit->fn, hit_subs);
            // inside another generic's template body a tvar target
            // passes through (the clone's re-check binds concrete
            // types); from a concrete context it is inference failure
            bool generic_ctx = c->cur && c->cur->fn
                               && ALEN(c->cur->fn->u.fn.gparams);
            bool bound = true;
            for (usize g = 0; g < ALEN(tgs); g++)
                if (!tgs[g] || tgs[g]->kind == TY_VAR
                    || tgs[g]->kind == TY_ERR)
                    bound = false;
            // the same law, NESTED: an App argument can carry the
            // caller's own variable (ExprCore[W] inside a template
            // body) — an eager clone would embed the free variable
            // in the instance registry; at a template context it
            // passes through uncloned like a bare tvar. Concrete
            // contexts keep today's behavior (the guard order is
            // the law)
            if (bound && generic_ctx)
                for (usize g = 0; g < ALEN(tgs); g++)
                    if (ty_has_tvar(tgs[g])) { bound = false; break; }
            if (!bound && !generic_ctx) {
                // §25 (W.0.3.0a): a self-less associated ctor takes
                // its instance from the CONSUMER's want — the
                // variant-ctor law's own: `let v: Vec[i32] =
                // Vec.default();`
                if (want && want->kind == TY_APP && hit->fn->u.fn.owner.id
                    && sym_eq(want->u.app.name, hit->fn->u.fn.owner)
                    && ALEN(want->u.app.args)
                       == ALEN(hit->fn->u.fn.gparams)) {
                    Subst *subs2 = NULL;
                    for (usize g = 0; g < ALEN(hit->fn->u.fn.gparams);
                         g++) {
                        Subst sb = { hit->fn->u.fn.gparams[g].name,
                                     want->u.app.args[g] };
                        APUSH(subs2, sb);
                    }
                    hit_subs = subs2;
                    tgs = subst_targets(c, hit->fn, hit_subs);
                    bound = true;
                    for (usize g = 0; g < ALEN(tgs); g++)
                        if (!tgs[g] || tgs[g]->kind == TY_VAR
                            || tgs[g]->kind == TY_ERR)
                            bound = false;
                }
            }
            if (!bound && !generic_ctx) {
                diag_err(e->span, "cannot infer the type "
                         "argument(s) of '%s'",
                         fn_display_name(hit->fn));
                return NULL;
            }
            // bounds verify only the SEATED row: an open target
            // (the template passthrough — Map.default() inside a
            // generic body, the row the §25 want-bind cannot seat
            // there) is the callee's own declared tvars read in
            // the CALLER's name space; verifying it consulted the
            // caller's table for the callee's names (HashSet's
            // Default seat refused Map[K, ()] with 'K does not
            // satisfy Eq' — found at F3). The self road's twin
            // never verifies in the template ctx (the clone's
            // re-check seats the concrete instance; the want
            // carries the shape through ck_subst_ret)
            if (bound && !ck_verify_bounds_tgs(c, hit->fn, tgs, e)) return NULL;
            if (!bound) return hit;   // template ctx: no clone
            // the call binds to the monomorphized instantiation — a
            // local copy; the registry's entry stays the generic fn
            static Overload inst;
            inst = *hit;
            inst.fn = ck_instantiate(c, hit->fn, hit->home, tgs);
            return &inst;
        }
        return hit;
    }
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

// Variant constructor through a call shape: Shape.Circle(r), Rect(w: 7, h: 3).
// Generic enums (the prelude's Option/Result) instantiate this wave only
// through the consumer's annotated type — `let o: ?i32 = Some(3)` —
// payload tys substitute from it and the ctor's type IS the instance.
// Free inference rides B7.5.
static Ty *check_variant_ctor(Ck *c, Node *e, Sem *vs, Ty *want) {
    VariantDef *v = vs->variant;
    Node *en = vs->enum_decl;
    Node **args = e->kind == ND_CALL ? e->u.call.args : e->u.method.args;
    Sym *names = e->kind == ND_CALL ? e->u.call.arg_names
                                    : e->u.method.arg_names;
    usize nargs = ALEN(args);
    Subst *subs = NULL;
    Ty *retty = vs->ty;
    GParam *gps = en->u.enum_.gparams;
    if (ALEN(gps)) {
        bool ok = want && want->kind == TY_APP
                  && sym_eq(want->u.app.name, en->u.enum_.name)
                  && ALEN(want->u.app.args) == ALEN(gps);
        if (!ok) {
            // free inference (B7.5): the payload args bind the tvars
            // — W(3) is Wrap[i32].W(3); a payload-less variant has
            // nothing to bind and still needs the annotation
            if (v->form == 0 || nargs == 0) {
                diag_err(e->span, "constructing '%s' needs an explicit "
                         "instance (annotate the consumer: "
                         "`let x: %s[..] = ..` or give a payload to "
                         "infer from)",
                         sym_str(en->u.enum_.name),
                         sym_str(en->u.enum_.name));
                return sem_set(e, ty_err())->ty;
            }
            // the variable-identity seam (rung (3)): the variant's
            // payload tvars unify under fresh names — a payload
            // expression's caller-side tvar sharing the declared
            // spelling must not alias it
            Subst *ren = NULL, *back = NULL;
            ck_fresh_subst(c, gps, &ren, &subs, &back);
            bool bound_all = true;
            for (usize i = 0; i < nargs; i++) {
                Ty *pt = v->form == 1 ? v->tuple_tys[i] : NULL;
                if (v->form == 2) {
                    Field *hit = NULL;
                    if (names && names[i].id)
                        for (usize k = 0; k < ALEN(v->fields); k++)
                            if (sym_eq(v->fields[k].name, names[i]))
                                hit = &v->fields[k];
                    if (!hit) continue;
                    pt = hit->ty;
                }
                Ty *pt_sub = ck_subst_ty(c, ck_subst_ty(c, pt, ren), subs);
                Ty *t = ck_expr(c, args[i], NULL);
                if (!ck_unify(pt_sub, t, &subs)) bound_all = false;
            }
            for (usize g = 0; g < ALEN(gps); g++) {
                bool bound = false;
                for (usize k = 0; k < ALEN(subs); k++)
                    if (sym_eq(subs[k].name, ren[g].to->u.var)
                        && subs[k].to->kind != TY_VAR)
                        bound = true;
                if (!bound) bound_all = false;
            }
            if (!bound_all) {
                diag_err(e->span, "cannot infer the type argument(s) of "
                         "'%s' from the payload(s)",
                         sym_str(en->u.enum_.name));
                return sem_set(e, ty_err())->ty;
            }
            Ty **targs = subst_targets_fresh(c, gps, ren, subs, back);
            // the payload checks below substitute through the
            // DECLARED-keyed projection of the seam (targs in
            // declaration order; open positions are the declared
            // tvars — the pre-identity representation)
            subs = NULL;
            for (usize g = 0; g < ALEN(gps); g++) {
                Subst s2 = { gps[g].name, targs[g] };
                APUSH(subs, s2);
            }
            retty = ty_app(en->u.enum_.name, targs);
        } else {
            for (usize i = 0; i < ALEN(gps); i++) {
                Subst sb = { gps[i].name, want->u.app.args[i] };
                APUSH(subs, sb);
            }
            retty = want;
        }
    }
    if (v->form == 0) {
        if (nargs != 0)
            diag_err(e->span, "variant '%s' carries no payload",
                     sym_str(v->name));
        return retty;
    }
    if (v->form == 1) {
        if (nargs != ALEN(v->tuple_tys))
            diag_err(e->span, "variant '%s' takes %zu payload(s), got %zu",
                     sym_str(v->name), ALEN(v->tuple_tys), nargs);
        for (usize i = 0; i < nargs && i < ALEN(v->tuple_tys); i++) {
            Ty *pt = subs ? ck_subst_ty(c, v->tuple_tys[i], subs)
                          : v->tuple_tys[i];
            Ty *t = ck_expr(c, args[i], pt);
            if (!ty_eq(t, pt) && !ty_is_err(t))
                diag_err(args[i]->span, "payload %zu of '%s' must be '%s', "
                         "got '%s'", i + 1, sym_str(v->name),
                         ty_fmt(pt), ty_fmt(t));
        }
        return retty;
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
        // §29 rides variant payload construction identically
        {
            Module *vhome = NULL;
            TypeSym *vts = ck_lookup_type(c, c->cur_mod, en->u.enum_.name);
            if (vts && vts->decl == en) vhome = vts->home;
            if (!ck_field_visible(c, vhome, hit->is_pub)) {
                diag_err(args[i]->span,
                         "the field '%s' of '%s.%s' is package-private "
                         "inside '%s'", sym_str(names[i]),
                         sym_str(en->u.enum_.name), sym_str(v->name),
                         ck_field_pkg(vhome));
                continue;
            }
        }
        Ty *pt = subs ? ck_subst_ty(c, hit->ty, subs) : hit->ty;
        Ty *t = ck_expr(c, args[i], pt);
        if (!ty_eq(t, pt) && !ty_is_err(t))
            diag_err(args[i]->span, "payload '%s' of '%s' must be '%s', "
                     "got '%s'", sym_str(names[i]), sym_str(v->name),
                     ty_fmt(pt), ty_fmt(t));
    }
    return retty;
}

// Bounds dispatch (type-system §8): resolve `x.m(args)` where x's
// type is a bounded type variable — the member comes from a bound
// trait's declaration, with Self substituted by the variable. The
// abstract body never emits; the monomorphized clone re-checks the
// call against the concrete type and its satisfying impl.
static Ty *ck_bound_method(Ck *c, Node *e, Ty *rt, GParam *gps) {
    for (usize g = 0; g < ALEN(gps); g++) {
        if (!sym_eq(gps[g].name, rt->u.var)) continue;
        const Sym *bs = gps[g].bounds;
        for (usize b = 0; b < ALEN(bs); b++) {
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, bs[b]);
            Node *tr = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
            if (!tr) continue;
            for (usize m = 0; m < ALEN(tr->u.trait_.members); m++) {
                Node *mem = tr->u.trait_.members[m];
                if (!sym_eq(mem->u.fn.name, e->u.method.name)) continue;
                if (ALEN(mem->u.fn.params) != ALEN(e->u.method.args) + 1)
                    continue;
                // Self -> the variable (the member's self param too)
                Subst *ss = NULL;
                Subst s0 = { .name = SYM_NONE, .to = rt };   // TY_SELF
                APUSH(ss, s0);
                for (usize a = 0; a < ALEN(e->u.method.args); a++) {
                    Ty *want = ck_subst_ty(c, mem->u.fn.params[a + 1].ty,
                                            ss);
                    ck_expr(c, e->u.method.args[a], want);
                }
                return ck_subst_ty(c, mem->u.fn.ret
                                           ? mem->u.fn.ret : ty_unit(), ss);
            }
        }
    }
    return NULL;
}


// W.R11: the intrinsic table. Signatures are fixed; the ids ride
// the Sem to the emitter. `reinterpret` takes its target from the
// consumer's want (annotation) — inference alone cannot pick it.
static const char *intr_seg(Sym s) { return sym_str(s); }

// the ns/name of an intrinsics call, whichever parse shape it took
static Node *intr_arg(Node *e, usize i) {
    return e->kind == ND_CALL ? e->u.call.args[i] : e->u.method.args[i];
}

static bool ck_intr_parts(Node *e, const char **ns, const char **nm) {
    if (e->kind == ND_METHOD
        && e->u.method.recv->kind == ND_FIELD
        && e->u.method.recv->u.field.recv->kind == ND_PATH
        && ALEN(e->u.method.recv->u.field.recv->u.path.segs) == 1
        && sym_eq(e->u.method.recv->u.field.recv->u.path.segs[0],
                  intern("intrinsics"))) {
        *ns = intr_seg(e->u.method.recv->u.field.name);
        *nm = intr_seg(e->u.method.name);
        return true;
    }
    if (e->kind == ND_METHOD && e->u.method.recv->kind == ND_PATH
        && ALEN(e->u.method.recv->u.path.segs) == 2
        && sym_eq(e->u.method.recv->u.path.segs[0], intern("intrinsics"))) {
        *ns = intr_seg(e->u.method.recv->u.path.segs[1]);
        *nm = intr_seg(e->u.method.name);
        return true;
    }
    if (e->kind == ND_CALL && e->u.call.callee->kind == ND_PATH
        && ALEN(e->u.call.callee->u.path.segs) == 3
        && sym_eq(e->u.call.callee->u.path.segs[0], intern("intrinsics"))) {
        *ns = intr_seg(e->u.call.callee->u.path.segs[1]);
        *nm = intr_seg(e->u.call.callee->u.path.segs[2]);
        return true;
    }
    return false;
}

static bool ck_is_intrinsic_call(Node *e) {
    const char *ns, *nm;
    return ck_intr_parts(e, &ns, &nm);
}

static Ty *ck_intrinsic(Ck *c, Node *e, Ty *want) {
    Sem *s = sem_of(e);
    const char *ns = NULL, *nm = NULL;
    ck_intr_parts(e, &ns, &nm);
    usize na = e->kind == ND_CALL ? ALEN(e->u.call.args)
                                  : ALEN(e->u.method.args);
    if (!c->in_unsafe) {
        diag_err(e->span, "intrinsics are the unsafe window: wrap the "
                 "call in unsafe { ... }");
        for (usize i = 0; i < na; i++) ck_expr(c, intr_arg(e, i), NULL);
        return sem_set(e, ty_err())->ty;
    }
    int id = INTR_NONE;
    bool core = strcmp(ns, "core") == 0;
    bool wasm = strcmp(ns, "wasm") == 0;
    if (core && strcmp(nm, "alloc") == 0) id = INTR_ALLOC;
    else if (core && strcmp(nm, "free") == 0) id = INTR_FREE;
    else if (core && strcmp(nm, "realloc") == 0) id = INTR_REALLOC;
    else if (core && strcmp(nm, "memcpy") == 0) id = INTR_MEMCPY;
    else if (core && strcmp(nm, "memmove") == 0) id = INTR_MEMMOVE;
    else if (core && strcmp(nm, "memset") == 0) id = INTR_MEMSET;
    else if (core && strcmp(nm, "size_of") == 0) id = INTR_SIZE_OF;
    else if (core && strcmp(nm, "align_of") == 0) id = INTR_ALIGN_OF;
    else if (core && strcmp(nm, "load") == 0) id = INTR_LOAD;
    else if (core && strcmp(nm, "store") == 0) id = INTR_STORE;
    else if (core && strcmp(nm, "ptr_add") == 0) id = INTR_PTR_ADD;
    else if (core && strcmp(nm, "reinterpret") == 0) id = INTR_REINTERPRET;
    else if (wasm && strcmp(nm, "memory_size") == 0) id = INTR_MEM_SIZE;
    else if (wasm && strcmp(nm, "memory_grow") == 0) id = INTR_MEM_GROW;
    else if (strcmp(ns, "v128") == 0) {
        // W.0.2.3j (§19.1): the SIMD minimal set — four lane
        // widths; the id table is append-only
        if (strcmp(nm, "splat_i32x4") == 0) id = INTR_V128_SPLAT_I32X4;
        else if (strcmp(nm, "splat_i64x2") == 0) id = INTR_V128_SPLAT_I64X2;
        else if (strcmp(nm, "splat_f32x4") == 0) id = INTR_V128_SPLAT_F32X4;
        else if (strcmp(nm, "splat_f64x2") == 0) id = INTR_V128_SPLAT_F64X2;
        else if (strcmp(nm, "extract_i32x4") == 0) id = INTR_V128_EXTRACT_I32X4;
        else if (strcmp(nm, "extract_i64x2") == 0) id = INTR_V128_EXTRACT_I64X2;
        else if (strcmp(nm, "extract_f32x4") == 0) id = INTR_V128_EXTRACT_F32X4;
        else if (strcmp(nm, "extract_f64x2") == 0) id = INTR_V128_EXTRACT_F64X2;
        else if (strcmp(nm, "replace_i32x4") == 0) id = INTR_V128_REPLACE_I32X4;
        else if (strcmp(nm, "replace_i64x2") == 0) id = INTR_V128_REPLACE_I64X2;
        else if (strcmp(nm, "replace_f32x4") == 0) id = INTR_V128_REPLACE_F32X4;
        else if (strcmp(nm, "replace_f64x2") == 0) id = INTR_V128_REPLACE_F64X2;
        else if (strcmp(nm, "add_i32x4") == 0) id = INTR_V128_ADD_I32X4;
        else if (strcmp(nm, "add_i64x2") == 0) id = INTR_V128_ADD_I64X2;
        else if (strcmp(nm, "add_f32x4") == 0) id = INTR_V128_ADD_F32X4;
        else if (strcmp(nm, "add_f64x2") == 0) id = INTR_V128_ADD_F64X2;
        else if (strcmp(nm, "sub_i32x4") == 0) id = INTR_V128_SUB_I32X4;
        else if (strcmp(nm, "sub_i64x2") == 0) id = INTR_V128_SUB_I64X2;
        else if (strcmp(nm, "sub_f32x4") == 0) id = INTR_V128_SUB_F32X4;
        else if (strcmp(nm, "sub_f64x2") == 0) id = INTR_V128_SUB_F64X2;
        else if (strcmp(nm, "mul_i32x4") == 0) id = INTR_V128_MUL_I32X4;
        else if (strcmp(nm, "mul_i64x2") == 0) id = INTR_V128_MUL_I64X2;
        else if (strcmp(nm, "mul_f32x4") == 0) id = INTR_V128_MUL_F32X4;
        else if (strcmp(nm, "mul_f64x2") == 0) id = INTR_V128_MUL_F64X2;
        else if (strcmp(nm, "bitand") == 0) id = INTR_V128_BITAND;
        else if (strcmp(nm, "bitor") == 0) id = INTR_V128_BITOR;
        else if (strcmp(nm, "bitxor") == 0) id = INTR_V128_BITXOR;
        else if (strcmp(nm, "load") == 0) id = INTR_V128_LOAD;
        else if (strcmp(nm, "store") == 0) id = INTR_V128_STORE;
    }
    else if (strcmp(ns, "native") == 0
             && (strcmp(nm, "isa") == 0 || strcmp(nm, "os") == 0
                 || strcmp(nm, "page_size") == 0
                 || strcmp(nm, "data_ptr") == 0)) {
        // 9c-2 (type-system §19.2, D6): intrinsics.native.* names
        // NATIVE facts — compile-time constants of the target the
        // native backends fold. Boot is the wasm-only toolchain:
        // the whole table refuses by name on this road (the
        // split's own law, the memory_grow twin's mirror; self
        // mirrors the text, road 0). A name outside the closed
        // set is an unknown intrinsic on every road alike (the
        // generic bail below renders it)
        diag_err(e->span, "intrinsics.native.%s names native facts "
                 "(type-system §19.2: the wasm roads never gain a "
                 "machine fact — the native backends are the "
                 "compiler's own lane)", nm);
        for (usize i = 0; i < na; i++) ck_expr(c, intr_arg(e, i), NULL);
        return sem_set(e, ty_err())->ty;
    }
    else if (wasm && strcmp(nm, "table_size") == 0) {
        // rides a later cut: table.size is a prefixed opcode (0xFC
        // 0x10) the writers do not carry, and the table is kernel-
        // internal today — recorded in the TODO tail
        diag_err(e->span, "intrinsics.wasm.table_size rides a later "
                 "0.2.x cut (the table is kernel-internal today)");
        for (usize i = 0; i < na; i++) ck_expr(c, intr_arg(e, i), NULL);
        return sem_set(e, ty_err())->ty;
    }
    else {
        diag_err(e->span, "unknown intrinsic 'intrinsics.%s.%s'", ns, nm);
        for (usize i = 0; i < na; i++) ck_expr(c, intr_arg(e, i), NULL);
        return sem_set(e, ty_err())->ty;
    }
    // arity + argument typing per entry; the operand types ride the
    // arg sems for the emitter (load/store pick the lane there)
    Ty *a0 = NULL, *a1 = NULL;
    switch (id) {
    case INTR_ALLOC:
        if (na != 1) { diag_err(e->span, "intrinsics.core.alloc takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (!ty_is_int(a0) && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.alloc wants an integer size"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_ptr(ty_new(TY_U8)))->ty;
    case INTR_FREE:
        if (na != 1) { diag_err(e->span, "intrinsics.core.free takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.free wants a ptr"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    case INTR_REALLOC:
        if (na != 3) { diag_err(e->span, "intrinsics.core.realloc takes 3 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        ck_expr(c, intr_arg(e, 1), NULL);
        ck_expr(c, intr_arg(e, 2), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.realloc wants a ptr first"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_ptr(ty_new(TY_U8)))->ty;
    case INTR_MEMCPY:
    case INTR_MEMMOVE:
        if (na != 3) { diag_err(e->span, "intrinsics.core.%s takes 3 args", nm); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        a1 = ck_expr(c, intr_arg(e, 1), NULL);
        ck_expr(c, intr_arg(e, 2), NULL);
        if ((a0->kind != TY_PTR && !ty_is_err(a0))
            || (a1->kind != TY_PTR && !ty_is_err(a1))) {
            diag_err(e->span, "intrinsics.core.%s wants ptr, ptr, len", nm);
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    case INTR_MEMSET:
        if (na != 3) { diag_err(e->span, "intrinsics.core.memset takes 3 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        ck_expr(c, intr_arg(e, 1), NULL);
        ck_expr(c, intr_arg(e, 2), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.memset wants a ptr first"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    case INTR_SIZE_OF:
    case INTR_ALIGN_OF:
        if (na != 1) { diag_err(e->span, "intrinsics.core.%s takes 1 arg", nm); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (ty_is_err(a0)) goto bad;
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_I32))->ty;
    case INTR_LOAD:
        if (na != 1) { diag_err(e->span, "intrinsics.core.load takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.load wants a ptr"); goto bad; }
        if (a0->kind == TY_PTR && !ty_is_scalar(a0->u.elem)) {
            diag_err(e->span, "intrinsics.core.load takes a SCALAR element "
                     "ptr, got ptr[%s]", ty_fmt(a0->u.elem));
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, a0->kind == TY_PTR ? a0->u.elem : ty_err())->ty;
    case INTR_STORE:
        if (na != 2) { diag_err(e->span, "intrinsics.core.store takes 2 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        a1 = ck_expr(c, intr_arg(e, 1),
                     a0->kind == TY_PTR ? a0->u.elem : NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.store wants a ptr first"); goto bad; }
        if (a0->kind == TY_PTR && !ty_is_scalar(a0->u.elem)) {
            diag_err(e->span, "intrinsics.core.store takes a SCALAR element "
                     "ptr, got ptr[%s]", ty_fmt(a0->u.elem));
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    case INTR_PTR_ADD: {
        if (na != 2) { diag_err(e->span, "intrinsics.core.ptr_add takes 2 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        ck_expr(c, intr_arg(e, 1), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.ptr_add wants a ptr first"); goto bad; }
        s->intrinsic = id;
        return sem_set(e, a0)->ty;
    }
    case INTR_REINTERPRET: {
        if (na != 1) { diag_err(e->span, "intrinsics.core.reinterpret takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) { diag_err(e->span, "intrinsics.core.reinterpret wants a ptr"); goto bad; }
        if (!want || want->kind != TY_PTR) {
            diag_err(e->span, "intrinsics.core.reinterpret needs the "
                     "consumer's element type (annotate the binding)");
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, want)->ty;
    }
    case INTR_MEM_SIZE:
        if (na != 0) { diag_err(e->span, "intrinsics.wasm.%s takes no args", nm); goto bad; }
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_I32))->ty;
    case INTR_MEM_GROW:
        if (na != 1) { diag_err(e->span, "intrinsics.wasm.memory_grow takes 1 arg"); goto bad; }
        ck_expr(c, intr_arg(e, 0), NULL);
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_I32))->ty;
    case INTR_V128_SPLAT_I32X4: case INTR_V128_SPLAT_I64X2:
    case INTR_V128_SPLAT_F32X4: case INTR_V128_SPLAT_F64X2: {
        // §19.1: every lane holds the operand
        if (na != 1) { diag_err(e->span, "intrinsics.v128.%s takes 1 arg", nm); goto bad; }
        Ty *want = id == INTR_V128_SPLAT_I32X4 ? ty_new(TY_I32)
                 : id == INTR_V128_SPLAT_I64X2 ? ty_new(TY_I64)
                 : id == INTR_V128_SPLAT_F32X4 ? ty_new(TY_F32)
                 : ty_new(TY_F64);
        Ty *at = ck_expr(c, intr_arg(e, 0), want);
        if (!ty_eq(at, want) && !ty_is_err(at)) {
            diag_err(e->span, "intrinsics.v128.%s wants '%s', got '%s'",
                     nm, ty_fmt(want), ty_fmt(at));
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_V128))->ty;
    }
    case INTR_V128_EXTRACT_I32X4: case INTR_V128_EXTRACT_I64X2:
    case INTR_V128_EXTRACT_F32X4: case INTR_V128_EXTRACT_F64X2:
    case INTR_V128_REPLACE_I32X4: case INTR_V128_REPLACE_I64X2:
    case INTR_V128_REPLACE_F32X4: case INTR_V128_REPLACE_F64X2: {
        // §19.1: (v128, lane-lit) -> lane / (v128, lane-lit, lane) -> v128
        bool repl = id >= INTR_V128_REPLACE_I32X4
                    && id <= INTR_V128_REPLACE_F64X2;
        usize want_n = repl ? 3 : 2;
        if (na != want_n) {
            diag_err(e->span, "intrinsics.v128.%s takes %zu arg(s)",
                     nm, want_n);
            goto bad;
        }
        Ty *vt = ck_expr(c, intr_arg(e, 0), NULL);
        if (vt->kind != TY_V128 && !ty_is_err(vt)) {
            diag_err(e->span, "intrinsics.v128.%s wants a v128 first",
                     nm);
            goto bad;
        }
        // the lane index is a comptime literal in range
        Node *ln = intr_arg(e, 1);
        u32 lanes = (id == INTR_V128_EXTRACT_I64X2
                     || id == INTR_V128_EXTRACT_F64X2
                     || id == INTR_V128_REPLACE_I64X2
                     || id == INTR_V128_REPLACE_F64X2) ? 2 : 4;
        if (ln->kind != ND_INT || ln->u.lit.ival >= lanes) {
            diag_err(e->span, "intrinsics.v128.%s: the lane index is "
                     "a literal 0..%u", nm, lanes - 1);
            goto bad;
        }
        if (repl) {
            Ty *want = id == INTR_V128_REPLACE_I32X4 ? ty_new(TY_I32)
                     : id == INTR_V128_REPLACE_I64X2 ? ty_new(TY_I64)
                     : id == INTR_V128_REPLACE_F32X4 ? ty_new(TY_F32)
                     : ty_new(TY_F64);
            Ty *at = ck_expr(c, intr_arg(e, 2), want);
            if (!ty_eq(at, want) && !ty_is_err(at)) {
                diag_err(e->span, "intrinsics.v128.%s wants '%s', got "
                         "'%s'", nm, ty_fmt(want), ty_fmt(at));
                goto bad;
            }
            s->intrinsic = id;
            return sem_set(e, ty_new(TY_V128))->ty;
        }
        s->intrinsic = id;
        Ty *out = id == INTR_V128_EXTRACT_I32X4 ? ty_new(TY_I32)
                : id == INTR_V128_EXTRACT_I64X2 ? ty_new(TY_I64)
                : id == INTR_V128_EXTRACT_F32X4 ? ty_new(TY_F32)
                : ty_new(TY_F64);
        return sem_set(e, out)->ty;
    }
    case INTR_V128_ADD_I32X4: case INTR_V128_ADD_I64X2:
    case INTR_V128_ADD_F32X4: case INTR_V128_ADD_F64X2:
    case INTR_V128_SUB_I32X4: case INTR_V128_SUB_I64X2:
    case INTR_V128_SUB_F32X4: case INTR_V128_SUB_F64X2:
    case INTR_V128_MUL_I32X4: case INTR_V128_MUL_I64X2:
    case INTR_V128_MUL_F32X4: case INTR_V128_MUL_F64X2:
    case INTR_V128_BITAND: case INTR_V128_BITOR: case INTR_V128_BITXOR: {
        // §19.1: lane-wise (or shape-free bitwise), both v128
        if (na != 2) { diag_err(e->span, "intrinsics.v128.%s takes 2 args", nm); goto bad; }
        Ty *v0 = ck_expr(c, intr_arg(e, 0), NULL);
        Ty *v1 = ck_expr(c, intr_arg(e, 1), NULL);
        if ((v0->kind != TY_V128 && !ty_is_err(v0))
            || (v1->kind != TY_V128 && !ty_is_err(v1))) {
            diag_err(e->span, "intrinsics.v128.%s wants (v128, v128)",
                     nm);
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_V128))->ty;
    }
    case INTR_V128_LOAD:
        if (na != 1) { diag_err(e->span, "intrinsics.v128.load takes 1 arg"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) {
            diag_err(e->span, "intrinsics.v128.load wants a ptr (16 "
                     "in-bounds bytes are read)");
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_new(TY_V128))->ty;
    case INTR_V128_STORE:
        if (na != 2) { diag_err(e->span, "intrinsics.v128.store takes 2 args"); goto bad; }
        a0 = ck_expr(c, intr_arg(e, 0), NULL);
        Ty *v = ck_expr(c, intr_arg(e, 1), NULL);
        if (a0->kind != TY_PTR && !ty_is_err(a0)) {
            diag_err(e->span, "intrinsics.v128.store wants a ptr first");
            goto bad;
        }
        if (v->kind != TY_V128 && !ty_is_err(v)) {
            diag_err(e->span, "intrinsics.v128.store wants a v128 "
                     "second (16 bytes are written)");
            goto bad;
        }
        s->intrinsic = id;
        return sem_set(e, ty_unit())->ty;
    }
bad:
    return sem_set(e, ty_err())->ty;
}

// W.0.2.3h h4 (§27-3): the spawn-boundary affinity walk — does
// this closure body MENTION an outer weak-typed binding? A weak
// view may be used only by the thread that created it; passing
// one across a spawn boundary is a compile error (weak death
// observation stays deterministic, spec §8)
static bool spawn_sees_weak(Ck *c, Node *n);

static bool spawn_sees_weak_stmt(Ck *c, Node *n) {
    if (!n) return false;
    switch (n->kind) {
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            if (spawn_sees_weak_stmt(c, n->u.block.stmts[i]))
                return true;
        return spawn_sees_weak(c, n->u.block.tail);
    case ND_LET: return spawn_sees_weak(c, n->u.let_.init);
    case ND_ASSIGN: return spawn_sees_weak(c, n->u.assign.rhs);
    case ND_EXPR_STMT: case ND_RETURN: case ND_DEFER:
        return spawn_sees_weak(c, n->u.expr1);
    case ND_IF:
        return spawn_sees_weak(c, n->u.if_.cond)
               || spawn_sees_weak_stmt(c, n->u.if_.then_blk)
               || spawn_sees_weak_stmt(c, n->u.if_.else_blk);
    case ND_WHILE: case ND_LOOP:
        return spawn_sees_weak(c, n->u.loop_.cond)
               || spawn_sees_weak_stmt(c, n->u.loop_.body);
    default: return spawn_sees_weak(c, n);
    }
}

static bool spawn_sees_weak(Ck *c, Node *n) {
    if (!n) return false;
    switch (n->kind) {
    case ND_PATH:
        if (ALEN(n->u.path.segs) == 1) {
            Sym nm = n->u.path.segs[0];
            if (c->cur)
                for (Local *l = c->cur->locals; l; l = l->up)
                    if (sym_eq(l->name, nm))
                        return l->ty && l->ty->kind == TY_WEAK;
        }
        return false;
    case ND_CALL:
        if (n->u.call.callee && n->u.call.callee->kind != ND_PATH
            && spawn_sees_weak(c, n->u.call.callee)) return true;
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            if (spawn_sees_weak(c, n->u.call.args[i])) return true;
        return false;
    case ND_METHOD:
        if (spawn_sees_weak(c, n->u.method.recv)) return true;
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            if (spawn_sees_weak(c, n->u.method.args[i])) return true;
        return false;
    case ND_CLOSURE:
        return spawn_sees_weak_stmt(c, n->u.fn.body);
    case ND_BINARY:
        return spawn_sees_weak(c, n->u.binary.l)
               || spawn_sees_weak(c, n->u.binary.r);
    case ND_UNARY: return spawn_sees_weak(c, n->u.unary.opnd);
    case ND_FIELD: return spawn_sees_weak(c, n->u.field.recv);
    case ND_INDEX:
        return spawn_sees_weak(c, n->u.index.recv)
               || spawn_sees_weak(c, n->u.index.idx);
    default: return false;
    }
}

Ty *ck_call(Ck *c, Node *e, Ty *want) {
    Sem *s = sem_of(e);
    // W.R11: the intrinsics.* window — resolves ONLY inside unsafe;
    // the table fixes argument and result shapes (type-system §19).
    // Shape note: `intrinsics.core.alloc(...)` parses as ND_METHOD
    // (recv = the [intrinsics, core] path, name = the entry); a
    // parenthesized callee path would be ND_CALL with 3 segs.
    if (ck_is_intrinsic_call(e)) {
        return ck_intrinsic(c, e, want);
    }
    // W.0.2.3h h4 (§27-3): the spawn boundary's weak-affinity law —
    // the closure argument may not mention an outer weak view
    // (checked BEFORE the ordinary call flow so the refusal names
    // the law; the anchor's own signature checks like any fn)
    if (e->kind == ND_CALL
        && e->u.call.callee->kind == ND_PATH
        && ALEN(e->u.call.callee->u.path.segs) == 1
        && sym_eq(e->u.call.callee->u.path.segs[0],
                  intern("thread_spawn"))
        && ALEN(e->u.call.args) == 1) {
        if (e->u.call.args[0]->kind == ND_CLOSURE
            && spawn_sees_weak(c, e->u.call.args[0])) {
            diag_err(e->span, "weak views are thread-affine "
                     "(type-system §27-3): a spawn boundary may not "
                     "capture one");
            return sem_set(e, ty_err())->ty;
        }
    }
    // W.0.2.3h h4 (§27-2): Atomic.new(v) — the atomic slot's
    // constructor. Parses as ND_METHOD (recv = the [Atomic] path)
    // or ND_CALL (callee path [Atomic, new]); the element comes
    // from the want's Atomic[...] when one rides, else the arg
    {
        bool is_new = false;
        if (e->kind == ND_METHOD
            && sym_eq(e->u.method.name, intern("new"))
            && e->u.method.recv->kind == ND_PATH
            && ALEN(e->u.method.recv->u.path.segs) == 1
            && sym_eq(e->u.method.recv->u.path.segs[0], intern("Atomic")))
            is_new = true;
        if (e->kind == ND_CALL
            && e->u.call.callee->kind == ND_PATH
            && ALEN(e->u.call.callee->u.path.segs) == 2
            && sym_eq(e->u.call.callee->u.path.segs[0], intern("Atomic"))
            && sym_eq(e->u.call.callee->u.path.segs[1], intern("new")))
            is_new = true;
        if (is_new) {
            usize na = e->kind == ND_CALL ? ALEN(e->u.call.args)
                                          : ALEN(e->u.method.args);
            if (na != 1) {
                diag_err(e->span, "Atomic.new takes exactly one value");
                return sem_set(e, ty_err())->ty;
            }
            Node *a0 = e->kind == ND_CALL ? e->u.call.args[0]
                                          : e->u.method.args[0];
            Ty *el = want && want->kind == TY_ATOMIC ? want->u.elem : NULL;
            Ty *at = ck_expr(c, a0, el);
            if (ty_is_err(at)) return sem_set(e, ty_err())->ty;
            if (!el) el = at;
            bool scalar = el->kind == TY_BOOL || ty_is_int(el);
            if (!scalar) {
                diag_err(e->span, "Atomic[%s] holds one integer or "
                         "bool (type-system §27-2); a managed value "
                         "rides Shared", ty_fmt(el));
                return sem_set(e, ty_err())->ty;
            }
            sem_of(e)->atomic_op = 1;
            return sem_set(e, ty_atomic(el))->ty;
        }
    }
    // W.0.2.3h h4 (§27-1): Shared.from(v) — the wrap constructor,
    // both parse shapes (the Atomic.new law's twin). The operand is
    // a struct reference; its +1 MOVES into the cell (the emitter
    // stores it without a retain). The result's element is the
    // operand's own struct type (an expected Shared[T] wants T on
    // the operand)
    {
        bool is_from = false;
        if (e->kind == ND_METHOD
            && sym_eq(e->u.method.name, intern("from"))
            && e->u.method.recv->kind == ND_PATH
            && ALEN(e->u.method.recv->u.path.segs) == 1
            && sym_eq(e->u.method.recv->u.path.segs[0], intern("Shared")))
            is_from = true;
        if (e->kind == ND_CALL
            && e->u.call.callee->kind == ND_PATH
            && ALEN(e->u.call.callee->u.path.segs) == 2
            && sym_eq(e->u.call.callee->u.path.segs[0], intern("Shared"))
            && sym_eq(e->u.call.callee->u.path.segs[1], intern("from")))
            is_from = true;
        if (is_from) {
            usize na = e->kind == ND_CALL ? ALEN(e->u.call.args)
                                          : ALEN(e->u.method.args);
            if (na != 1) {
                diag_err(e->span, "Shared.from takes exactly one value");
                return sem_set(e, ty_err())->ty;
            }
            Node *a0 = e->kind == ND_CALL ? e->u.call.args[0]
                                          : e->u.method.args[0];
            Ty *want_el = want && want->kind == TY_SHARED
                              ? want->u.elem : NULL;
            Ty *at = ck_expr(c, a0, want_el);
            if (ty_is_err(at)) return sem_set(e, ty_err())->ty;
            bool ref = at->kind == TY_APP && at->u.app.name.id;
            if (ref) {
                TypeSym *ts = ck_lookup_type(c, c->cur_mod,
                                             at->u.app.name);
                ref = ts && ts->decl->kind == ND_STRUCT;
            }
            if (!ref) {
                diag_err(e->span, "Shared.from wraps a struct "
                         "reference (type-system §27-1), got '%s'",
                         ty_fmt(at));
                return sem_set(e, ty_err())->ty;
            }
            // the emitter reserves the one shared cell walker on
            // this flag — the annotation path is the other seat
            c->saw_shared = true;
            sem_of(e)->atomic_op = 7;
            return sem_set(e, ty_shared(at))->ty;
        }
    }
    // f64_sqrt(x): the f64 square root — one operand, one result,
    // the wasm instruction's own semantics (correctly rounded,
    // NaN for a negative operand). A plain builtin, not an
    // intrinsic: a safe program calls it with no unsafe window and
    // no `use` line (the bench and the tests are standalone)
    if (e->kind == ND_CALL && e->u.call.callee->kind == ND_PATH
        && ALEN(e->u.call.callee->u.path.segs) == 1
        && sym_eq(e->u.call.callee->u.path.segs[0], intern("f64_sqrt"))) {
        if (ALEN(e->u.call.args) != 1) {
            diag_err(e->span, "f64_sqrt takes exactly one f64 operand");
            return sem_set(e, ty_err())->ty;
        }
        Ty *t = ck_expr(c, e->u.call.args[0], ty_new(TY_F64));
        if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
        if (t->kind != TY_F64) {
            diag_err(e->span, "f64_sqrt applies to an f64, got '%s'",
                     ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        s->builtin_f64_sqrt = true;
        return sem_set(e, ty_new(TY_F64))->ty;
    }
    // the len() builtin: one buffer operand, usize result
    {
        Node *recv0 = NULL;
        bool is_len = false;
        if (e->kind == ND_CALL && e->u.call.callee->kind == ND_PATH
            && ALEN(e->u.call.callee->u.path.segs) == 1
            && sym_eq(e->u.call.callee->u.path.segs[0], intern("len")))
            is_len = true;
        if (e->kind == ND_METHOD
            && sym_eq(e->u.method.name, intern("len"))) {
            // a receiver with its own methods (an aggregate) wins
            // over the builtin — v.len() calls Vec.len, not len(v)
            Ty *rt0 = ck_expr(c, e->u.method.recv, NULL);
            if (ty_is_err(rt0) || rt0->kind == TY_STRING
                || rt0->kind == TY_SLICE)
                is_len = true;
        }
        if (is_len) {
            usize na = e->kind == ND_CALL ? ALEN(e->u.call.args)
                                          : ALEN(e->u.method.args);
            if (na != 1) {
                diag_err(e->span, "len takes exactly one operand");
                return sem_set(e, ty_err())->ty;
            }
            recv0 = e->kind == ND_CALL ? e->u.call.args[0]
                                       : e->u.method.args[0];
            Ty *t = ck_expr(c, recv0, NULL);
            if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
            if (t->kind != TY_STRING && t->kind != TY_SLICE) {
                diag_err(e->span, "len applies to string or slice, "
                         "got '%s'", ty_fmt(t));
                return sem_set(e, ty_err())->ty;
            }
            s->builtin_len = true;
            return sem_set(e, ty_new(TY_USIZE))->ty;
        }
    }
    // w.get(): the masked-death probe — ?T over the view's element
    if (e->kind == ND_METHOD && sym_eq(e->u.method.name, intern("get"))
        && ALEN(e->u.method.args) == 0) {
        Ty *rt2 = ck_expr(c, e->u.method.recv, NULL);
        if (ty_is_err(rt2)) return sem_set(e, ty_err())->ty;
        if (rt2->kind == TY_WEAK) {
            Ty **args = NULL;
            Ty *elem = rt2->u.elem;
            APUSH(args, elem);
            s->builtin_weak_get = true;
            s->weak_peek = true;
            return sem_set(e, ty_app(intern("Option"), args))->ty;
        }
        // a non-weak receiver falls through to method resolution
    }
    // a.as_slice(): the array's dynamic view — a heap slice COPY
    // (the slice literal's +1 ownership law; W.0.2.3c)
    if (e->kind == ND_METHOD && sym_eq(e->u.method.name, intern("as_slice"))
        && ALEN(e->u.method.args) == 0) {
        Ty *rt3 = ck_expr(c, e->u.method.recv, NULL);
        if (ty_is_err(rt3)) return sem_set(e, ty_err())->ty;
        if (rt3->kind == TY_ARRAY) {
            s->builtin_as_slice = true;
            Ty *sl = ty_slice(rt3->u.array.elem);
            ck_record_slice_elem(c, rt3->u.array.elem);
            return sem_set(e, sl)->ty;
        }
        // a non-array receiver falls through to method resolution
    }
    // the default hash: x.hash() with no arguments routes natively
    // when no user impl Hash is visible for the receiver's type (an
    // impl Hash satisfies the trait and resolves as a method below)
    if (e->kind == ND_METHOD && sym_eq(e->u.method.name, intern("hash"))
        && ALEN(e->u.method.args) == 0) {
        Ty *rt = ck_expr(c, e->u.method.recv, NULL);
        if (ty_is_err(rt)) return sem_set(e, ty_err())->ty;
        // builtins satisfy Hash natively (their operator dispatch IS
        // the default fold); only aggregates can have a user impl
        // whose method resolves below
        bool impl_visible = rt->kind == TY_APP;
        if (impl_visible) {
            TypeSym *hts = map_get(c->pre->types, "Hash");
            // §25: a derived Hash IS the default — the native fold
            // keeps answering (only a hand-written impl routes to
            // a method below)
            impl_visible = hts
                           && ck_impl_visible_hand(c, hts->decl, rt,
                                                   c->cur_mod);
        }
        if (!impl_visible) {
            if (!ck_hashable(c, rt, e))
                return sem_set(e, ty_err())->ty;
            s->builtin_hash = true;
            return sem_set(e, ty_new(TY_U64))->ty;
        }
        // visible impl Hash: fall through to method resolution
    }
    // W.0.4.0h row 4 (the value-model decision's consult): x.clone()
    // with no arguments routes NATIVELY for the copy classes —
    // scalars and strings (§26-6: the assignment copy IS the clone;
    // no impl exists or may exist for them). An aggregate receiver
    // falls through to method resolution — a visible impl Clone
    // serves the call, a bare record refuses by name
    if (e->kind == ND_METHOD && sym_eq(e->u.method.name, intern("clone"))
        && ALEN(e->u.method.args) == 0) {
        Ty *rt = ck_expr(c, e->u.method.recv, NULL);
        if (ty_is_err(rt)) return sem_set(e, ty_err())->ty;
        if (ty_is_scalar(rt) || rt->kind == TY_STRING) {
            s->builtin_clone = true;
            return sem_set(e, rt)->ty;
        }
        // aggregates: the impl lane below (a visible Clone impl) or
        // the named refusal
    }
    if (e->kind == ND_CALL) {
        Node *callee = e->u.call.callee;
        if (callee->kind == ND_PATH) {
            // variant constructor by path?
            Sem *vs = try_variant_path(c, callee);
            if (vs) {
                *sem_of(callee) = *vs;
                return sem_set(e, check_variant_ctor(c, e, vs, want))->ty;
            }
            Sem *r = ck_resolve_path(c, c->cur_mod, callee->u.path.segs);
            if (r && r->item && r->item->kind == ND_ENUM) {
                diag_err(e->span, "construct variants by path, not '%s'",
                         sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]));
                return sem_set(e, ty_err())->ty;
            }
            // a bare variant constructor by the consumer type
            // (`Some(3)`, `Ok(1)`, `Red(..)`); functions still win
            if (!r && ALEN(callee->u.path.segs) == 1) {
                Sem *bv = try_bare_variant(c, callee,
                                           callee->u.path.segs[0], want);
                if (bv) {
                    // the emitter reads the variant off the call node
                    Sem *cs = sem_of(e);
                    *cs = *bv;
                    cs->ty = check_variant_ctor(c, e, bv, want);
                    return cs->ty;
                }
            }
            // a fn-typed local/field callee: call through the value
            if (r && ((r->local && r->loc && r->loc->ty
                       && r->loc->ty->kind == TY_FN)
                      || (r->field && r->ty
                          && r->ty->kind == TY_FN))) {
                *sem_of(callee) = *r;
                // the callee read crosses the capture boundary like
                // any path read (the value rides the box)
                ck_note_path_capture(c, r, callee);
                Ty *ct = r->local && r->loc ? r->loc->ty : r->ty;
                Sym nmv = callee->u.path.segs[ALEN(callee->u.path.segs) - 1];
                for (usize i = 0; i < ALEN(e->u.call.args); i++) {
                    Ty *pw = i < ALEN(ct->u.fn.params)
                             ? ct->u.fn.params[i] : NULL;
                    Ty *at = ck_expr(c, e->u.call.args[i], pw);
                    // the call lane's same-type law (the want adapts
                    // literals only — a typed argument at another
                    // width refuses by position; the want-without-
                    // compare hole was BOTH twins')
                    if (pw && !ty_eq(pw, at) && !ty_is_err(at))
                        diag_err(e->u.call.args[i]->span, "argument %zu of "
                                 "'%s' must be '%s', got '%s'", i + 1,
                                 sym_str(nmv), ty_fmt(pw), ty_fmt(at));
                }
                // the arity law rides unconditionally (a unit-return
                // fn called at the wrong arity is as wrong)
                if (ALEN(e->u.call.args) != ALEN(ct->u.fn.params)) {
                    diag_err(e->span, "'%s' takes %zu argument(s), got %zu",
                             sym_str(nmv), ALEN(ct->u.fn.params),
                             ALEN(e->u.call.args));
                }
                s->fn_value_call = true;
                return sem_set(e, ct->u.fn.ret)->ty;
            }
            if (!r) {
                Sym nm = callee->u.path.segs[ALEN(callee->u.path.segs) - 1];
                const char *owner = ALEN(callee->u.path.segs) == 1
                                    ? prelude_variant_owner(c, nm) : NULL;
                if (owner)
                    diag_err(callee->span, "cannot infer the enum for bare "
                             "variant '%s' (annotate the consumer, or write "
                             "'%s.%s')", sym_str(nm), owner, sym_str(nm));
                else
                    diag_err(callee->span, "unknown function '%s'",
                             sym_str(nm));
                return sem_set(e, ty_err())->ty;
            }
            // W.R10: a two-segment extern call — the real host
            // import; args type against the annotated fn type and
            // the emitter resolves s->fn to the import's index
            if (r->item && r->item->kind == ND_EXTERN
                && r->item->u.konst.ext_mod) {
                r->item->u.konst.ext_called = true;
                Ty *ct = r->item->u.konst.ty;
                // D2-LNX cut 5: the C variadic tail — the trailing
                // `...` marker (lawful on the C lane alone; the
                // decl walk refused every other seat) widens the
                // call's arity law to `>= named` and each extra
                // must be a C scalar by the same whitelist
                usize named = ALEN(ct->u.fn.params);
                bool va_tail = named >= 2
                    && ct->u.fn.params[named - 1]->kind == TY_VARIAD;
                if (va_tail) named--;
                bool c_lane = strcmp(r->item->u.konst.ext_mod, "C") == 0;
                // W.0.4.0 §31.4 (3b): the by-value repr(C) crossing's
                // CALL seat rides W.ffi-native (the dlopen row) — the
                // signature is law, the call machinery is not built;
                // refuse loudly, never pass a reference where C
                // expects bytes
                for (usize i = 0; i < named; i++)
                    ck_repr_c_call_seat(c, r->home,
                        callee->u.path.segs[ALEN(callee->u.path.segs) - 1],
                        ct->u.fn.params[i]);
                if (ct->u.fn.ret && ct->u.fn.ret->kind != TY_UNIT)
                    ck_repr_c_call_seat(c, r->home,
                        callee->u.path.segs[ALEN(callee->u.path.segs) - 1],
                        ct->u.fn.ret);
                for (usize i = 0; i < ALEN(e->u.call.args); i++) {
                    Ty *pw = i < named ? ct->u.fn.params[i] : NULL;
                    Ty *at = ck_expr(c, e->u.call.args[i], pw);
                    // the call lane's same-type law (the want adapts
                    // literals only — the extern lane had the hole
                    // in BOTH twins)
                    if (pw && !ty_eq(pw, at) && !ty_is_err(at))
                        diag_err(e->u.call.args[i]->span, "argument %zu of "
                                 "'%s' must be '%s', got '%s'", i + 1,
                                 sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]),
                                 ty_fmt(pw), ty_fmt(at));
                    // the variadic extras: a C scalar each (the same
                    // whitelist — the managed seat refuses by name)
                    if (!pw && va_tail && c_lane && !ty_is_err(at)
                        && !ck_c_lane_seat(c, r->home, at)) {
                        diag_err(e->u.call.args[i]->span, "the variadic "
                                 "extras of '%s' cross as C scalars "
                                 "(integers, floats, bool, ptr[T], a "
                                 "payload-free enum) — '%s' is managed",
                                 sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]),
                                 ty_fmt(at));
                        c->ok = false;
                    }
                }
                if (ALEN(e->u.call.args) < named
                    || (!va_tail && ALEN(e->u.call.args) > named)) {
                    diag_err(e->span, "'%s' takes %s%zu argument(s), got %zu",
                             sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]),
                             va_tail ? "at least " : "",
                             named, ALEN(e->u.call.args));
                    return sem_set(e, ty_err())->ty;
                }
                s->fn = r->item;
                s->home = r->home;
                return sem_set(e, ct->u.fn.ret)->ty;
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
                                          ALEN(e->u.call.args), want);
            if (!hit) return sem_set(e, ty_err())->ty;
            // §24-8: the death-check hook is never callable by name
            if (ck_is_drop_method(c, hit->fn)) {
                diag_err(e->span, "'drop' runs at the death check and "
                         "cannot be called — write a second, ordinary "
                         "method for explicit close");
                return sem_set(e, ty_err())->ty;
            }
            s->fn = hit->fn;
            s->home = hit->home;
            Ty *rt = hit->fn->u.fn.ret ? hit->fn->u.fn.ret : ty_unit();
            rt = ck_subst_ret(c, hit->fn, rt, e, want);
            return sem_set(e, rt)->ty;
        }
        // any other callee shape: a fn-typed expression
        Ty *ct = ck_expr(c, callee, NULL);
        if (ct->kind == TY_FN) {
            for (usize i = 0; i < ALEN(e->u.call.args); i++)
                ck_expr(c, e->u.call.args[i],
                        i < ALEN(ct->u.fn.params) ? ct->u.fn.params[i] : NULL);
            // a call through any fn-typed EXPRESSION (a paren call,
            // an indexed element, a field read): table dispatch
            s->fn_value_call = true;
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
            return sem_set(e, check_variant_ctor(c, e, vs, want))->ty;
        }
        // module-qualified call: `use m;` then m.f(args) — the
        // receiver names an imported module binding, the combined
        // path resolves to its fn (module-system: access stays
        // qualified)
        {
            Sym *combined = NULL;
            for (usize i = 0; i < ALEN(recv->u.path.segs); i++) {
                Sym s2 = recv->u.path.segs[i];
                APUSH(combined, s2);
            }
            Sym s3 = e->u.method.name;
            APUSH(combined, s3);
            Sem *q = ck_resolve_path(c, c->cur_mod, combined);
            if (q && q->fn) {
                // §24-8: the death-check hook is never callable
                if (ck_is_drop_method(c, q->fn)) {
                    diag_err(e->span, "'drop' runs at the death check and "
                             "cannot be called — write a second, ordinary "
                             "method for explicit close");
                    return sem_set(e, ty_err())->ty;
                }
                // a GENERIC through a module binding: the raw
                // signature would check args against tvars — the
                // overload machinery owns inference and the clone
                // rebind (the associated-call lane's own wiring;
                // module-system §2, the sibling-import row's find)
                if (ALEN(q->fn->u.fn.gparams)) {
                    ModSyms *ms = ck_syms_of(c, q->home);
                    FnSym *fs = ms ? map_get(ms->fns,
                                     sym_str(q->fn->u.fn.name)) : NULL;
                    if (!fs) {
                        diag_err(e->span, "no overloads visible for '%s'",
                                 sym_str(q->fn->u.fn.name));
                        return sem_set(e, ty_err())->ty;
                    }
                    Overload *hit = pick_overload(c, e, fs->overs,
                                                  e->u.method.args,
                                                  e->u.method.arg_mut,
                                                  ALEN(e->u.method.args),
                                                  want);
                    if (!hit) return sem_set(e, ty_err())->ty;
                    s->fn = hit->fn;
                    s->home = hit->home;
                    return sem_set(e, ck_subst_ret(c, hit->fn,
                                     hit->fn->u.fn.ret
                                         ? hit->fn->u.fn.ret : ty_unit(),
                                     e, want))->ty;
                }
                s->fn = q->fn;
                s->home = q->home;
                Ty *ft = fn_type_of(c, q->fn);
                for (usize i = 0; i < ALEN(e->u.method.args); i++)
                    ck_expr(c, e->u.method.args[i],
                            i < ALEN(ft->u.fn.params)
                                ? ft->u.fn.params[i] : NULL);
                if (ALEN(e->u.method.args) != ALEN(q->fn->u.fn.params)) {
                    diag_err(e->span, "'%s' expects %zu argument(s), got %zu",
                             sym_str(e->u.method.name),
                             ALEN(q->fn->u.fn.params),
                             ALEN(e->u.method.args));
                    return sem_set(e, ty_err())->ty;
                }
                // the args type-check like a plain call (defect 27:
                // this path once checked only arity, so a mismatched
                // argument — f64 into an f32 param — emitted invalid
                // wasm that only external validators caught). A
                // fitting literal already adapted to the want during
                // the ck_expr pass above; a mismatch here is real.
                for (usize i = 0; i < ALEN(e->u.method.args); i++) {
                    Ty *want = ft->u.fn.params[i];
                    Ty *got = sem_of(e->u.method.args[i])->ty;
                    if (!got || !want || ty_is_err(got) || ty_is_err(want))
                        continue;
                    if (!ty_eq(want, got)) {
                        diag_err(e->u.method.args[i]->span,
                                 "argument %zu of '%s' has type '%s', "
                                 "expected '%s'",
                                 i + 1, sym_str(e->u.method.name),
                                 ty_fmt(got), ty_fmt(want));
                        return sem_set(e, ty_err())->ty;
                    }
                }
                return sem_set(e, ck_subst_ret(c, q->fn,
                                 q->fn->u.fn.ret ? q->fn->u.fn.ret
                                                 : ty_unit(), e, want))->ty;
            }
        }
        Sem *r = ck_resolve_path(c, c->cur_mod, recv->u.path.segs);
        if (!r || !r->item) {
            // the receiver may name a type: an associated call T.m
            Sym name = recv->u.path.segs[ALEN(recv->u.path.segs) - 1];
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, name);
            if (ts && (ts->decl->kind == ND_ENUM
                       || ts->decl->kind == ND_STRUCT)) {
                static Sem synth;
                memset(&synth, 0, sizeof synth);
                synth.item = ts->decl;
                synth.home = ts->home;
                r = &synth;
            }
        }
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
            for (usize i = 0; i < n; i++) {
                Node *cf = cands[i].fn;
                bool self0 = ALEN(cf->u.fn.params) > 0
                             && sym_eq(cf->u.fn.params[0].name, intern("self"));
                if (!self0) APUSH(assoc, cands[i]);
            }
            if (!assoc) {
                diag_err(e->span, "no associated fn '%s' (methods need a "
                         "receiver value)", sym_str(e->u.method.name));
                return sem_set(e, ty_err())->ty;
            }
            Overload *hit = pick_overload(c, e, assoc, e->u.method.args,
                                          e->u.method.arg_mut,
                                          ALEN(e->u.method.args), want);
            if (!hit) return sem_set(e, ty_err())->ty;
            s->fn = hit->fn;
            s->home = hit->home;
            return sem_set(e, ck_subst_ret(c, hit->fn,
                             hit->fn->u.fn.ret ? hit->fn->u.fn.ret : ty_unit(),
                             e, want))->ty;
        }
    }
    Ty *rt = ck_expr(c, recv, NULL);
    if (ty_is_err(rt) || rt->kind != TY_APP) {
        if (rt->kind == TY_DYN) {
            // D1 §32.1: a dyn receiver resolves against the TRAIT's
            // declaration (visibility, arity, types — checked
            // statically); the vtable dispatch rides the emit cut.
            // The bracket's pins substitute the seat names in the
            // member signature (Item -> i32 under [Item = i32])
            TypeSym *dts = ck_lookup_type(c, c->cur_mod,
                                          rt->u.dyn_.trait_);
            Node *dtr = dts && dts->decl->kind == ND_TRAIT
                        ? dts->decl : NULL;
            if (!dtr) {
                diag_err(e->span,
                         "'%s': the dyn names a visible trait",
                         ty_fmt(rt));
                return sem_set(e, ty_err())->ty;
            }
            Subst *dsubs = NULL;
            {
                DynPin *dp = rt->u.dyn_.pins;
                for (usize i = 0; i < (dp ? ALEN(dp) : 0); i++) {
                    Subst one = { dp[i].name, dp[i].ty };
                    APUSH(dsubs, one);
                }
            }
            for (usize m = 0; m < ALEN(dtr->u.trait_.members); m++) {
                Node *mem = dtr->u.trait_.members[m];
                if (mem->kind != ND_FN) continue;
                if (!sym_eq(mem->u.fn.name, e->u.method.name)) continue;
                if (ALEN(mem->u.fn.params) != ALEN(e->u.method.args) + 1) {
                    diag_err(e->span,
                             "'%s' takes %zu argument(s), got %zu",
                             sym_str(e->u.method.name),
                             ALEN(mem->u.fn.params) - 1,
                             ALEN(e->u.method.args));
                    return sem_set(e, ty_err())->ty;
                }
                for (usize i = 0; i < ALEN(e->u.method.args); i++) {
                    Ty *pw = mem->u.fn.params[i + 1].ty
                             ? ck_subst_ty(c, mem->u.fn.params[i + 1].ty,
                                           dsubs)
                             : NULL;
                    Ty *at = ck_expr(c, e->u.method.args[i], pw);
                    if (pw && !ty_eq(pw, at) && !ty_is_err(at)) {
                        diag_err(e->u.method.args[i]->span,
                                 "argument %zu of '%s' has type '%s', "
                                 "expected '%s'",
                                 i + 1, sym_str(e->u.method.name),
                                 ty_fmt(at), ty_fmt(pw));
                        return sem_set(e, ty_err())->ty;
                    }
                }
                Ty *dret = mem->u.fn.ret
                           ? ck_subst_ty(c, mem->u.fn.ret, dsubs)
                           : ty_unit();
                return sem_set(e, dret)->ty;
            }
            diag_err(e->span,
                     "'%s' has no method '%s' (a dyn's methods are "
                     "exactly the trait's; type-system §32.1)",
                     ty_fmt(rt), sym_str(e->u.method.name));
            return sem_set(e, ty_err())->ty;
        }
        if (rt->kind == TY_VAR) {
            // bounds dispatch (§8): try the caller's own generics,
            // then the enclosing impl's
            Node *cfn = c->cur ? c->cur->fn : NULL;
            Ty *bret = NULL;
            if (cfn)
                bret = ck_bound_method(c, e, rt, cfn->u.fn.gparams);
            if (!bret && cfn && cfn->u.fn.owner.id) {
                extern Node *ck_impl_of_method(Node *method);
                Node *im = ck_impl_of_method(cfn);
                if (im) bret = ck_bound_method(c, e, rt,
                                               im->u.impl_.gparams);
            }
            if (bret) return sem_set(e, bret)->ty;
        }
        // W.0.2.3h h4 (§27-2): the Atomic slot's five intrinsic
        // methods — fixed signatures, the element's own type
        if (rt->kind == TY_ATOMIC) {
            Ty *el = rt->u.elem;
            const char *nm = sym_str(e->u.method.name);
            usize na = ALEN(e->u.method.args);
            Sem *ms = sem_of(e);
            if (strcmp(nm, "load") == 0) {
                if (na != 0) {
                    diag_err(e->span, "a.load() takes no arguments");
                    return sem_set(e, ty_err())->ty;
                }
                ms->atomic_op = 2;
                return sem_set(e, el)->ty;
            }
            if (strcmp(nm, "store") == 0 || strcmp(nm, "fetch_add") == 0
                || strcmp(nm, "fetch_sub") == 0) {
                const char *what = strcmp(nm, "store") == 0
                                   ? "a.store(v)" : strcmp(nm, "fetch_add") == 0
                                   ? "a.fetch_add(n)" : "a.fetch_sub(n)";
                if (na != 1) {
                    diag_err(e->span, "%s takes exactly one argument",
                             what);
                    return sem_set(e, ty_err())->ty;
                }
                Ty *at = ck_expr(c, e->u.method.args[0], el);
                if (ty_is_err(at)) return sem_set(e, ty_err())->ty;
                if (!ty_eq(at, el)) {
                    diag_err(e->span, "%s wants '%s', got '%s'",
                             what, ty_fmt(el), ty_fmt(at));
                    return sem_set(e, ty_err())->ty;
                }
                ms->atomic_op = strcmp(nm, "store") == 0 ? 3
                                : strcmp(nm, "fetch_add") == 0 ? 4 : 5;
                // store mutates the slot and yields unit; the
                // fetches yield the OLD value (the element's type)
                return sem_set(e, strcmp(nm, "store") == 0
                               ? ty_new(TY_UNIT) : el)->ty;
            }
            if (strcmp(nm, "cas") == 0) {
                if (na != 2) {
                    diag_err(e->span,
                             "a.cas(expect, want) takes two arguments");
                    return sem_set(e, ty_err())->ty;
                }
                for (usize i = 0; i < 2; i++) {
                    Ty *at = ck_expr(c, e->u.method.args[i], el);
                    if (ty_is_err(at)) return sem_set(e, ty_err())->ty;
                    if (!ty_eq(at, el)) {
                        diag_err(e->span,
                                 "a.cas(expect, want) wants '%s', "
                                 "got '%s'", ty_fmt(el), ty_fmt(at));
                        return sem_set(e, ty_err())->ty;
                    }
                }
                ms->atomic_op = 6;
                return sem_set(e, ty_new(TY_BOOL))->ty;
            }
            // E2 (docs/design/sync.md): the futex pair — the lock-
            // word class alone (the 32-bit integer lanes; a wait
            // compares the whole 4-byte cell)
            if (strcmp(nm, "wait") == 0 || strcmp(nm, "notify_all") == 0) {
                bool is_wait = strcmp(nm, "wait") == 0;
                if (el->kind != TY_U32 && el->kind != TY_I32) {
                    diag_err(e->span,
                             "a.%s() rides the 32-bit integer lanes "
                             "(u32/i32 — the lock-word class), got "
                             "Atomic[%s]",
                             nm, ty_fmt(el));
                    return sem_set(e, ty_err())->ty;
                }
                if (is_wait) {
                    if (na != 1) {
                        diag_err(e->span,
                                 "a.wait(expect) takes exactly one "
                                 "argument");
                        return sem_set(e, ty_err())->ty;
                    }
                    Ty *at = ck_expr(c, e->u.method.args[0], el);
                    if (ty_is_err(at)) return sem_set(e, ty_err())->ty;
                    if (!ty_eq(at, el)) {
                        diag_err(e->span,
                                 "a.wait(expect) wants '%s', got '%s'",
                                 ty_fmt(el), ty_fmt(at));
                        return sem_set(e, ty_err())->ty;
                    }
                    ms->atomic_op = 9;
                    // true when woken; false when the value differed
                    // at entry — the caller rechecks its condition
                    return sem_set(e, ty_new(TY_BOOL))->ty;
                }
                if (na != 0) {
                    diag_err(e->span,
                             "a.notify_all() takes no arguments");
                    return sem_set(e, ty_err())->ty;
                }
                ms->atomic_op = 10;
                return sem_set(e, ty_new(TY_UNIT))->ty;
            }
            diag_err(e->span, "Atomic[%s] has no method '%s' "
                     "(type-system §27-2: load/store/fetch_add/"
                     "fetch_sub/cas/wait/notify_all)", ty_fmt(el), nm);
            return sem_set(e, ty_err())->ty;
        }
        // W.0.2.3h h4 (§27-1): the Shared wrapper's one method —
        // s.get() borrows the wrapped struct reference out under
        // the shared count (the closed set: from is the constructor
        // path Shared.from, not a receiver method)
        if (rt->kind == TY_SHARED) {
            Ty *el = rt->u.elem;
            const char *nm = sym_str(e->u.method.name);
            usize na = ALEN(e->u.method.args);
            Sem *ms = sem_of(e);
            if (strcmp(nm, "get") == 0) {
                if (na != 0) {
                    diag_err(e->span, "s.get() takes no arguments");
                    return sem_set(e, ty_err())->ty;
                }
                ms->atomic_op = 8;
                return sem_set(e, el)->ty;
            }
            diag_err(e->span, "Shared[%s] has no method '%s' "
                     "(type-system §27-1: the constructor is "
                     "Shared.from(v), the receiver method is get)",
                     ty_fmt(el), nm);
            return sem_set(e, ty_err())->ty;
        }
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
        // call-through-field sugar (defect 18): x.f(args) where f is
        // a FIELD of fn type — retype as a field read + fn-value
        // call (the receiver expression rides unchanged)
        if (rt->kind == TY_APP) {
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, rt->u.app.name);
            if (ts && ts->decl->kind == ND_STRUCT)
                for (usize fi = 0; fi < ALEN(ts->decl->u.struct_.fields);
                     fi++) {
                    Field *fd = &ts->decl->u.struct_.fields[fi];
                    if (!sym_eq(fd->name, e->u.method.name)) continue;
                    Ty *ft = fd->ty;   // generic instances: 18b
                    if (!ft || ft->kind != TY_FN) break;
                    Node *fl = arena_alloc(g_ar, sizeof(Node), 8);
                    memset(fl, 0, sizeof *fl);
                    fl->kind = ND_FIELD;
                    fl->span = e->span;
                    fl->u.field.recv = e->u.method.recv;
                    fl->u.field.name = e->u.method.name;
                    e->kind = ND_CALL;
                    e->u.call.callee = fl;
                    e->u.call.args = e->u.method.args;
                    e->u.call.arg_mut = e->u.method.arg_mut;
                    e->u.call.arg_names = NULL;
                    return ck_expr(c, e, want);
                }
        }
        diag_err(e->span, "no method '%s' for '%s'", sym_str(e->u.method.name),
                 ty_fmt(rt));
        return sem_set(e, ty_err())->ty;
    }
    // §25's own graft, the method lane: an impl member's own [T]
    // grafts in the impl-bodies pass of its HOME module — a
    // consumer can check BEFORE that pass pins the node (the
    // facade's clone re-checks run at the package root, pre-order
    // DFS, before the impl's home module passes), so gparams sit
    // empty, the receiver stamp is missing, and the raw member
    // would bind without an instantiation seat. Graft the owner's
    // declared gparams and stamp the receiver over fresh tvars —
    // the later pass sees them seated and skips (idempotent, the
    // free-fn lane's own law in pick_overload)
    for (usize i = 0; i < n; i++) {
        Node *fn = cands[i].fn;
        if (ALEN(fn->u.fn.gparams) || !fn->u.fn.owner.id) continue;
        TypeSym *ots = ck_lookup_type(c, c->cur_mod, fn->u.fn.owner);
        if (!ots && c->cur_mod) {
            // the owner may live only in the consumer's use closure
            // (the split family's adapter: neither the site nor the
            // clone home names it) — defect 56's law, the closure
            // walk the self twin's lookup_type_closure rides
            for (usize ci = 0; ci < ALEN(c->cur_mod->closure); ci++) {
                ots = ck_lookup_type(c, c->cur_mod->closure[ci],
                                     fn->u.fn.owner);
                if (ots) break;
            }
        }
        if (!ots || ots->decl->kind != ND_STRUCT
            || !ALEN(ots->decl->u.struct_.gparams))
            continue;
        Subst *osubs = NULL;
        Ty **tinst = NULL;
        for (usize g = 0; g < ALEN(ots->decl->u.struct_.gparams); g++) {
            GParam gp = ots->decl->u.struct_.gparams[g];
            Ty *tv = ty_var(gp.name);
            Subst s = { gp.name, tv };
            APUSH(osubs, s);
            APUSH(tinst, tv);
            APUSH(fn->u.fn.gparams, gp);
        }
        Subst sf = { SYM_NONE, ty_app(fn->u.fn.owner, tinst) };
        APUSH(osubs, sf);
        for (usize p = 0; p < ALEN(fn->u.fn.params); p++)
            if (fn->u.fn.params[p].ty)
                fn->u.fn.params[p].ty =
                    ck_subst_ty(c, fn->u.fn.params[p].ty, osubs);
        if (fn->u.fn.ret)
            fn->u.fn.ret = ck_subst_ty(c, fn->u.fn.ret, osubs);
        // the receiver stamp (the impl-bodies pass's own law): a
        // NULL self type never unifies — the owner's instance over
        // the fresh tvars is the seat the receiver binds against
        if (ALEN(fn->u.fn.params)
            && sym_eq(fn->u.fn.params[0].name, intern("self"))
            && !fn->u.fn.params[0].ty)
            fn->u.fn.params[0].ty = ty_app(fn->u.fn.owner, tinst);
    }
    // methods: the receiver consumes the first parameter; on a
    // generic method (implicit owner-generics included) the receiver
    // unifies — its instance args bind the owner's variables
    Overload *hit = NULL;
    Subst *hit_subs = NULL;
    Subst *hit_ren = NULL, *hit_back = NULL;   // the seam's rename/wash
    usize hits = 0;
    for (usize i = 0; i < n; i++) {
        Node *fn = cands[i].fn;
        if (!ALEN(fn->u.fn.params)) continue;
        Param *self = &fn->u.fn.params[0];
        if (!sym_eq(self->name, intern("self"))) continue;
        // the variable-identity seam (rung (3)): fresh tvar names,
        // never the declared spellings, against the receiver's and
        // the args' caller-side types
        Subst *ren = NULL, *subs = NULL, *back = NULL;
        ck_fresh_subst(c, fn->u.fn.gparams, &ren, &subs, &back);
        if (self->ty) {
            Ty *want_self = ck_subst_ty(c, ck_subst_ty(c, self->ty, ren),
                                        subs);
            if (ALEN(fn->u.fn.gparams)) {
                if (!ck_unify(want_self, rt, &subs)) continue;
            } else if (!ty_eq(self->ty, rt)) {
                continue;
            }
        }
        usize np = ALEN(fn->u.fn.params) - 1;
        if (np != ALEN(e->u.method.args)) continue;
        bool ok = true;
        for (usize a = 0; a < np && ok; a++) {
            Ty *t = NULL;
            // the unify key rides the fresh spellings; the arg's
            // checking want is the declared-rendered twin (a
            // fresh name never reaches a diagnostic)
            Ty *want_fresh = ck_subst_ty(c, ck_subst_ty(c,
                                         fn->u.fn.params[a + 1].ty, ren),
                                         subs);
            Ty *want2 = ck_subst_ty_fresh(c, fn->u.fn.params[a + 1].ty,
                                          ren, subs, back);
            // the free-fn call law (ck_call): arg_matches types the
            // argument (its strict ty_eq is not the verdict — a
            // tvar want binds through unify, W.0.2.3a's method-own
            // parameters arrive here as unbound tvars)
            arg_matches(c, e->u.method.args[a],
                        want2 ? want2 : ty_err(), &t);
            bool dynco = false;
            if (want_fresh && want_fresh->kind == TY_DYN
                && t && t->kind == TY_APP && ok) {
                TypeSym *dts = ck_lookup_type(c, c->cur_mod,
                                              want_fresh->u.dyn_.trait_);
                Node *dtr = dts && dts->decl->kind == ND_TRAIT
                            ? dts->decl : NULL;
                if (dtr && ck_impl_visible(c, dtr, t, c->cur_mod)) {
                    ck_dyn_coerce(c, e->u.method.args[a]->span,
                                  want_fresh, t);
                    dynco = true;
                } else {
                    ok = false;
                }
            }
            if (ok && !dynco
                && want_fresh && !ck_unify(want_fresh, t, &subs))
                ok = false;
        }
        if (ok) {
            hit = &cands[i];
            hit_subs = subs;
            hit_ren = ren;
            hit_back = back;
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
    Node *mfn = hit->fn;
    // §24-8: the death-check hook is never callable by name (the
    // receiver path — x.drop() and self.drop() inside a body alike)
    if (ck_is_drop_method(c, mfn)) {
        diag_err(e->span, "'drop' runs at the death check and cannot "
                 "be called — write a second, ordinary method for "
                 "explicit close and call it from 'drop'");
        return sem_set(e, ty_err())->ty;
    }
    if (ALEN(mfn->u.fn.gparams)) {
        Ty **tgs = hit_ren
            ? subst_targets_fresh(c, mfn->u.fn.gparams,
                                  hit_ren, hit_subs, hit_back)
            : subst_targets(c, mfn, hit_subs);
        bool generic_ctx = c->cur && c->cur->fn
                           && ALEN(c->cur->fn->u.fn.gparams);
        bool bound = true;
        for (usize g = 0; g < ALEN(tgs); g++)
            if (!tgs[g] || tgs[g]->kind == TY_VAR
                || tgs[g]->kind == TY_ERR)
                bound = false;
        // the fn path's NESTED template law, the method lane's own
        // (the bounds-dispatch row): an App carrying the caller's
        // variable (ExprCore[W].expr_ty_w inside a template body)
        // passes through uncloned — the clone re-check of the outer
        // template's concrete instantiation binds it
        if (bound && generic_ctx)
            for (usize g = 0; g < ALEN(tgs); g++)
                if (ty_has_tvar(tgs[g])) { bound = false; break; }
        if (!bound && !generic_ctx) {
            diag_err(e->span, "cannot infer the type argument(s) of "
                     "'%s'", fn_display_name(mfn));
            return sem_set(e, ty_err())->ty;
        }
        if (!ck_verify_bounds_tgs(c, mfn, tgs, e))
            return sem_set(e, ty_err())->ty;
        if (bound)
            mfn = ck_instantiate(c, mfn, hit->home, tgs);
    }
    s->fn = mfn;
    s->home = hit->home;
    ck_recv_mut_law(c, e->u.method.recv, e, hit->fn);
    Ty *mret = mfn->u.fn.ret ? mfn->u.fn.ret : ty_unit();
    // the PLAIN-impl SelfT ret (the method lane's ByteBuf row —
    // 00e66da's associated-lane twin): a non-generic impl method's
    // `-> Self` substitutes the receiver's type; the generic lanes
    // substitute their own inside ck_subst_ret. Raw Self escaping
    // the pick surfaced as `payload 1 of 'Chain' must be 'Box',
    // got 'Self'` (a Self-ret method on a match-bound payload —
    // found by W.0.4.0h's snapshot flight, pre-existing)
    if (!ALEN(mfn->u.fn.gparams) && mret) {
        Subst *ss = NULL;
        Subst s0 = { SYM_NONE, rt };   // TY_SELF's name-less row
        APUSH(ss, s0);
        mret = ck_subst_ty(c, mret, ss);
    }
    return sem_set(e, ck_subst_ret(c, mfn, mret, e, want))->ty;
}

// ---- patterns: bindings + the B4.3 laws ---------------------------------------------

