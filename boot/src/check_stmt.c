// check_stmt.c — statement walk, function bodies, the §17
// definite-exit law, pattern bindings, call resolution
// (exact-match-unique over overload sets and method candidates).

#include "check_i.h"
#include "fmtdir.h"

// ---- scopes ------------------------------------------------------------------

static Local *push_local(Ck *c, Sym name, Ty *ty, bool is_mut, Node *let) {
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
        diag_err(e->span, "'?' on Result[%s, %s] propagates out of a "
                 "function whose error type is '%s' (§12: exactly the "
                 "propagated error type)", ty_fmt(op->u.app.args[0]),
                 ty_fmt(op->u.app.args[1]), ty_fmt(ret->u.app.args[1]));
        return false;
    }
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
                    if (!ck_ty_printable(c, t, args[holes])) {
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
                hits++;
            }
            continue;
        }
        usize np = ALEN(fn->u.fn.params);
        bool variadic = np > 0 && fn->u.fn.params[np - 1].variadic;
        if (variadic ? (nargs + 1 < np) : (np != nargs)) continue;
        Subst *subs = ck_tvar_subst(c, fn->u.fn.gparams);
        if (fn->u.fn.owner.id && ALEN(fn->u.fn.params) > 0
            && sym_eq(fn->u.fn.params[0].name, intern("self"))) {
            // methods: first param is the receiver, matched by caller
        }
        bool ok = true;
        for (usize a = 0; a < nargs && ok; a++) {
            Ty *t = NULL;
            Param *pa = &fn->u.fn.params[a < np ? a : np - 1];   // rest rides the last
            Ty *want = ck_subst_ty(c, pa->ty, subs);
            if (!want) want = ty_err();
            arg_matches(c, args[a], want, &t);
            // exact equality or tvar unification (generics)
            if (!ck_unify(want, t, &subs)) ok = false;
            // mut markers pair in both directions (§14)
            bool marked = arg_mut && arg_mut[a];
            if (marked != pa->is_mut) ok = false;
        }
        if (ok) {
            hit = &cands[i];
            hit_subs = subs;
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
            Ty **tgs = subst_targets(c, hit->fn, hit_subs);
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
            if (!ck_verify_bounds(c, hit->fn, hit_subs, e)) return NULL;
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
            subs = ck_tvar_subst(c, gps);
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
                Ty *pt_sub = ck_subst_ty(c, pt, subs);
                Ty *t = ck_expr(c, args[i], NULL);
                if (!ck_unify(pt_sub, t, &subs)) bound_all = false;
            }
            for (usize g = 0; g < ALEN(gps); g++) {
                bool bound = false;
                for (usize k = 0; k < ALEN(subs); k++)
                    if (sym_eq(subs[k].name, gps[g].name)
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
            Ty **targs = subst_targets2(c, gps, subs);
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
                 || strcmp(nm, "page_size") == 0)) {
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
                Ty *ct = r->item->u.konst.ty;
                for (usize i = 0; i < ALEN(e->u.call.args); i++) {
                    Ty *pw = i < ALEN(ct->u.fn.params)
                             ? ct->u.fn.params[i] : NULL;
                    Ty *at = ck_expr(c, e->u.call.args[i], pw);
                    // the call lane's same-type law (the want adapts
                    // literals only — the extern lane had the hole
                    // in BOTH twins)
                    if (pw && !ty_eq(pw, at) && !ty_is_err(at))
                        diag_err(e->u.call.args[i]->span, "argument %zu of "
                                 "'%s' must be '%s', got '%s'", i + 1,
                                 sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]),
                                 ty_fmt(pw), ty_fmt(at));
                }
                if (ALEN(e->u.call.args) != ALEN(ct->u.fn.params)) {
                    diag_err(e->span, "'%s' takes %zu argument(s), got %zu",
                             sym_str(callee->u.path.segs[ALEN(callee->u.path.segs) - 1]),
                             ALEN(ct->u.fn.params), ALEN(e->u.call.args));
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
            diag_err(e->span, "Atomic[%s] has no method '%s' "
                     "(type-system §27-2: load/store/fetch_add/"
                     "fetch_sub/cas)", ty_fmt(el), nm);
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
    // methods: the receiver consumes the first parameter; on a
    // generic method (implicit owner-generics included) the receiver
    // unifies — its instance args bind the owner's variables
    Overload *hit = NULL;
    Subst *hit_subs = NULL;
    usize hits = 0;
    for (usize i = 0; i < n; i++) {
        Node *fn = cands[i].fn;
        if (!ALEN(fn->u.fn.params)) continue;
        Param *self = &fn->u.fn.params[0];
        if (!sym_eq(self->name, intern("self"))) continue;
        Subst *subs = ck_tvar_subst(c, fn->u.fn.gparams);
        if (self->ty) {
            Ty *want_self = ck_subst_ty(c, self->ty, subs);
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
            Ty *want2 = ck_subst_ty(c, fn->u.fn.params[a + 1].ty, subs);
            // the free-fn call law (ck_call): arg_matches types the
            // argument (its strict ty_eq is not the verdict — a
            // tvar want binds through unify, W.0.2.3a's method-own
            // parameters arrive here as unbound tvars)
            arg_matches(c, e->u.method.args[a],
                        want2 ? want2 : ty_err(), &t);
            if (want2 && !ck_unify(want2, t, &subs)) ok = false;
        }
        if (ok) {
            hit = &cands[i];
            hit_subs = subs;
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
        Ty **tgs = subst_targets(c, mfn, hit_subs);
        bool generic_ctx = c->cur && c->cur->fn
                           && ALEN(c->cur->fn->u.fn.gparams);
        bool bound = true;
        for (usize g = 0; g < ALEN(tgs); g++)
            if (!tgs[g] || tgs[g]->kind == TY_VAR
                || tgs[g]->kind == TY_ERR)
                bound = false;
        if (!bound && !generic_ctx) {
            diag_err(e->span, "cannot infer the type argument(s) of "
                     "'%s'", fn_display_name(mfn));
            return sem_set(e, ty_err())->ty;
        }
        if (!ck_verify_bounds(c, mfn, hit_subs, e))
            return sem_set(e, ty_err())->ty;
        if (bound)
            mfn = ck_instantiate(c, mfn, hit->home, tgs);
    }
    s->fn = mfn;
    s->home = hit->home;
    ck_recv_mut_law(c, e->u.method.recv, e, hit->fn);
    return sem_set(e, ck_subst_ret(c, mfn,
                     mfn->u.fn.ret ? mfn->u.fn.ret : ty_unit(),
                     e, want))->ty;
}

// ---- patterns: bindings + the B4.3 laws ---------------------------------------------

void ck_record_param_locals(Node *fn, Local **locals);

static void check_binder_laws(Ck *c, Node *p);
static void check_pattern_form(Ck *c, Node *p, VariantDef *v);
static void check_exhaustive(Ck *c, Node *e, Ty *sc);
static Sym *binder_set(Node *p);
static bool pattern_is_irrefutable_tuple(Ck *c, Node *p);

static void bind_pattern(Ck *c, Node *p, Ty *t, Map *reuse);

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

static void bind_pattern(Ck *c, Node *p, Ty *t, Map *reuse) {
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

static void desugar_for(Node *n, bool iter_mode, Ty *lo_ann, Ty *hi_ann);
static Local *lvalue_root_local(Ck *c, Node *lhs, bool *through_handle);

// CUT 11a: a bare integer literal range bound (or its negated form)
// — the shape the want-adaptation may retype to the other bound
static bool range_bound_is_literal(Node *e) {
    if (!e) return false;
    if (e->kind == ND_INT) return true;
    return e->kind == ND_UNARY && e->u.unary.op == UN_NEG
           && e->u.unary.opnd->kind == ND_INT;
}

// CUT 11a-r2: a BARE (unsuffixed) integer literal bound — the
// suffix types its own bound and never rides the both-bare
// default (the escape `1..10i32` keeps the old path)
static bool range_bound_is_bare_lit(Node *e) {
    if (!e) return false;
    if (e->kind == ND_INT)
        return !ty_of_int_suffix(e->u.lit.isuff);
    return e->kind == ND_UNARY && e->u.unary.op == UN_NEG
           && e->u.unary.opnd->kind == ND_INT
           && !ty_of_int_suffix(e->u.unary.opnd->u.lit.isuff);
}

static void desugar_for(Node *n, bool iter_mode, Ty *lo_ann, Ty *hi_ann) {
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
        //        [label:] while i < hi { body }
        wh = mk_while(n->u.for_.label, mk_bin(mk_path(i_n), OP_LT,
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
// The base is deliberately restricted to a single-segment PATH —
// a plain slice/string binding: slices are fixed-length values,
// a local cannot be mutated by a method call, and nothing but a
// let/assign can rebind it. Unhandled shapes simply stay checked
// (sound by omission); the unproven-access law is untouched.

typedef struct {
    Sym ivar;       // the guarded index variable
    Sym base;       // the slice/string binding len() measured
    bool signed_form;   // W.R5 cut 3: `i < len(s) as <signed>` —
                        // the sign proof rides the block pass
    Sym snap;       // W.R5 cut 4: `while i < n` with n the
                    // snapshot `let n = len(s)` — the mark walk
                    // poisons its shadows too (id 0 = none)
} GuardPair;

// `i < len(s)`: len must be THE builtin over a buffer binding
// (an aggregate's own len() never proves indexing — and only the
// CALL form proves anything: the method form `s.len()` may be a
// user len returning a signed count, so both compilers refuse it
// here and such loops simply keep their checks). W.R5 cut 3 also
// admits the cast form `i < len(s) as I<N>`: the same-type law
// pins the counter to the cast's (signed) target, so the guard
// alone proves nothing — the proof needs the sign induction and
// runs from the enclosing block, which owns the anchor.
static bool guard_pair_of(Node *cond, GuardPair *out) {
    if (cond->kind != ND_BINARY || cond->u.binary.op != OP_LT)
        return false;
    Node *li = cond->u.binary.l, *le = cond->u.binary.r;
    if (li->kind != ND_PATH || ALEN(li->u.path.segs) != 1)
        return false;
    bool signed_form = false;
    if (le->kind == ND_AS) {
        Ty *to = le->u.as_.to;
        if (!to || (to->kind != TY_I8 && to->kind != TY_I16
                    && to->kind != TY_I32 && to->kind != TY_I64))
            return false;
        signed_form = true;
        le = le->u.as_.expr;
    }
    if (le->kind != ND_CALL || le->u.call.callee->kind != ND_PATH
        || ALEN(le->u.call.callee->u.path.segs) != 1
        || !sym_eq(le->u.call.callee->u.path.segs[0], intern("len"))
        || ALEN(le->u.call.args) != 1)
        return false;
    Node *arg = le->u.call.args[0];
    if (arg->kind != ND_PATH || ALEN(arg->u.path.segs) != 1)
        return false;
    Sem *ls = sem_of(le);
    if (!ls || !ls->builtin_len) return false;
    Sem *as = sem_of(arg);
    Ty *at = as ? as->ty : NULL;
    if (!at || (at->kind != TY_SLICE && at->kind != TY_STRING))
        return false;
    out->ivar = li->u.path.segs[0];
    out->base = arg->u.path.segs[0];
    out->signed_form = signed_form;
    out->snap.id = 0;
    return true;
}

// the len side shared with the snapshot form: THE builtin over a
// single-segment buffer binding
static bool len_call_base(Node *le, Sym *base_out) {
    if (le->kind != ND_CALL || le->u.call.callee->kind != ND_PATH
        || ALEN(le->u.call.callee->u.path.segs) != 1
        || !sym_eq(le->u.call.callee->u.path.segs[0], intern("len"))
        || ALEN(le->u.call.args) != 1)
        return false;
    Node *arg = le->u.call.args[0];
    if (arg->kind != ND_PATH || ALEN(arg->u.path.segs) != 1)
        return false;
    Sem *ls = sem_of(le);
    if (!ls || !ls->builtin_len) return false;
    Sem *as = sem_of(arg);
    Ty *at = as ? as->ty : NULL;
    if (!at || (at->kind != TY_SLICE && at->kind != TY_STRING))
        return false;
    *base_out = arg->u.path.segs[0];
    return true;
}

// does the pair track this name for poisoning? (the snapshot
// binding rides along with the base — a shadow of it inside the
// body stops the name from naming the snapshot)
static bool wr5_pair_poisons(const GuardPair *p, Sym n) {
    return sym_eq(n, p->ivar) || sym_eq(n, p->base)
           || (p->snap.id && sym_eq(n, p->snap));
}

// does the pattern bind the name? Patterns are a binding form the
// W.R5 walks must respect (defect 86): an arm pattern binding a
// tracked name shadows it inside the arm — the marker must stop
// proving there, or the shadow's accesses ride a proof bought for
// the tracked binding. Wildcards and literals bind nothing.
static bool pat_binds_name(Node *pat, Sym n) {
    if (!pat) return false;
    switch (pat->kind) {
    case ND_PAT_BIND:
        return sym_eq(pat->u.name, n);
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(pat->u.elems); i++)
            if (pat_binds_name(pat->u.elems[i], n)) return true;
        return false;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(pat->u.pat_var.pats); i++)
            if (pat_binds_name(pat->u.pat_var.pats[i], n)) return true;
        for (usize i = 0; i < ALEN(pat->u.pat_var.fpats); i++)
            if (pat_binds_name(pat->u.pat_var.fpats[i], n)) return true;
        return false;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(pat->u.pat_struct.fpats); i++)
            if (pat_binds_name(pat->u.pat_struct.fpats[i], n)) return true;
        return false;
    default:
        return false;
    }
}

// W.R5 cut 5: a strict signed `<` whose LHS is a single-segment
// path — `i < <anything of i's signed type>`. Whatever the rhs
// evaluates to, entering the guarded region pins i <= MAX-1
// (i < v <= MAX in signed arithmetic), so the cut-3 write
// discipline (`one +1 per iteration') stays wrap-free for ANY
// rhs shape — the method form `i < v.len()` included. This is
// the SIGN source for the nested if-guards; it proves no RANGE
// by itself.
static bool guard_lhs_signed(Node *cond, Sym *ivar) {
    if (!cond || cond->kind != ND_BINARY || cond->u.binary.op != OP_LT)
        return false;
    Node *li = cond->u.binary.l;
    if (!li || li->kind != ND_PATH || ALEN(li->u.path.segs) != 1)
        return false;
    Sem *s = sem_of(li);
    if (!s || !s->ty) return false;
    TyKind k = s->ty->kind;
    if (k != TY_I8 && k != TY_I16 && k != TY_I32 && k != TY_I64)
        return false;
    *ivar = li->u.path.segs[0];
    return true;
}

static void mark_guarded_stmts(Node *b, const GuardPair *pairs,
                               usize np, Sym **written);

static void mark_guarded_expr(Node *e, const GuardPair *pairs,
                              usize np, Sym **written) {
    if (!e) return;
    switch (e->kind) {
    case ND_INDEX: {
        Node *ix = e->u.index.idx;
        if (ix && ix->kind == ND_PATH && ALEN(ix->u.path.segs) == 1) {
            for (usize p = 0; p < np; p++) {
                if (!sym_eq(ix->u.path.segs[0], pairs[p].ivar)) continue;
                Node *rv = e->u.index.recv;
                if (!rv || rv->kind != ND_PATH
                    || ALEN(rv->u.path.segs) != 1
                    || !sym_eq(rv->u.path.segs[0], pairs[p].base))
                    continue;
                bool bad = false;
                for (usize w = 0; w < ALEN(*written); w++)
                    if (wr5_pair_poisons(&pairs[p], (*written)[w])) {
                        bad = true;
                        break;
                    }
                if (!bad) e->no_bcheck = true;
                break;
            }
        }
        mark_guarded_expr(e->u.index.recv, pairs, np, written);
        mark_guarded_expr(e->u.index.idx, pairs, np, written);
        return;
    }
    case ND_BINARY:
        mark_guarded_expr(e->u.binary.l, pairs, np, written);
        mark_guarded_expr(e->u.binary.r, pairs, np, written);
        return;
    case ND_UNARY:
        mark_guarded_expr(e->u.unary.opnd, pairs, np, written);
        return;
    case ND_CALL:
        for (usize i = 0; i < ALEN(e->u.call.args); i++)
            mark_guarded_expr(e->u.call.args[i], pairs, np, written);
        return;
    case ND_METHOD:
        mark_guarded_expr(e->u.method.recv, pairs, np, written);
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            mark_guarded_expr(e->u.method.args[i], pairs, np, written);
        return;
    case ND_FIELD:
        mark_guarded_expr(e->u.field.recv, pairs, np, written);
        return;
    case ND_SLICE:
        mark_guarded_expr(e->u.range.recv, pairs, np, written);
        mark_guarded_expr(e->u.range.lo, pairs, np, written);
        mark_guarded_expr(e->u.range.hi, pairs, np, written);
        return;
    case ND_STRUCT_LIT:
    case ND_VARIANT:
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++)
            mark_guarded_expr(e->u.agg.fvals[i], pairs, np, written);
        return;
    case ND_MAKE:
        mark_guarded_expr(e->u.make.count, pairs, np, written);
        mark_guarded_expr(e->u.make.fill, pairs, np, written);
        return;
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(e->u.elems); i++)
            mark_guarded_expr(e->u.elems[i], pairs, np, written);
        return;
    case ND_WEAK_FROM:
    case ND_Q:
    case ND_PANIC:
        mark_guarded_expr(e->u.expr1, pairs, np, written);
        return;
    case ND_WEAK_NONE:
        return;
    case ND_AS:
        mark_guarded_expr(e->u.as_.expr, pairs, np, written);
        return;
    case ND_IF:
        mark_guarded_expr(e->u.if_.cond, pairs, np, written);
        mark_guarded_stmts(e->u.if_.then_blk, pairs, np, written);
        if (e->u.if_.else_blk) {
            if (e->u.if_.else_blk->kind == ND_IF)
                mark_guarded_expr(e->u.if_.else_blk, pairs, np, written);
            else
                mark_guarded_stmts(e->u.if_.else_blk, pairs, np, written);
        }
        return;
    case ND_MATCH:
        mark_guarded_expr(e->u.match_.scrutinee, pairs, np, written);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            mark_guarded_expr(a->u.arm.guard, pairs, np, written);
            // defect 86: a pattern binding of a tracked name
            // shadows it for the arm's body — poison before the
            // body walk (the guard runs before the bind takes
            // effect, so it still proves)
            if (a->u.arm.pat) {
                for (usize p = 0; p < np; p++) {
                    if (pat_binds_name(a->u.arm.pat, pairs[p].ivar))
                        APUSH(*written, pairs[p].ivar);
                    if (pat_binds_name(a->u.arm.pat, pairs[p].base))
                        APUSH(*written, pairs[p].base);
                    if (pairs[p].snap.id
                        && pat_binds_name(a->u.arm.pat, pairs[p].snap))
                        APUSH(*written, pairs[p].snap);
                }
            }
            if (a->u.arm.body && a->u.arm.body->kind == ND_BLOCK)
                mark_guarded_stmts(a->u.arm.body, pairs, np, written);
            else
                mark_guarded_expr(a->u.arm.body, pairs, np, written);
        }
        return;
    case ND_BLOCK:
        mark_guarded_stmts(e, pairs, np, written);
        return;
    default:
        // leaves, paths, closures (their bodies run elsewhere) —
        // nothing to prove and nothing to descend into
        return;
    }
}

static void mark_guarded_stmts(Node *b, const GuardPair *pairs,
                               usize np, Sym **written) {
    if (!b) return;
    if (b->kind == ND_BLOCK) {
        for (usize i = 0; i < ALEN(b->u.block.stmts); i++) {
            Node *st = b->u.block.stmts[i];
            switch (st->kind) {
            case ND_LET:
                mark_guarded_expr(st->u.let_.init, pairs, np, written);
                // a shadowing let stops the name from naming the
                // guarded binding — poison from here on
                for (usize p = 0; p < np; p++)
                    if (wr5_pair_poisons(&pairs[p], st->u.let_.name)) {
                        APUSH(*written, st->u.let_.name);
                        break;
                    }
                break;
            case ND_ASSIGN: {
                // the rhs evaluates before the target is written
                mark_guarded_expr(st->u.assign.rhs, pairs, np, written);
                mark_guarded_expr(st->u.assign.lhs, pairs, np, written);
                Node *lhs = st->u.assign.lhs;
                if (lhs && lhs->kind == ND_PATH
                    && ALEN(lhs->u.path.segs) == 1)
                    for (usize p = 0; p < np; p++)
                        if (wr5_pair_poisons(&pairs[p],
                                             lhs->u.path.segs[0])) {
                            APUSH(*written, lhs->u.path.segs[0]);
                            break;
                        }
                break;
            }
            case ND_EXPR_STMT:
            case ND_RETURN:
                mark_guarded_expr(st->u.expr1, pairs, np, written);
                break;
            case ND_DEFER:
                // runs at scope exit — not under the guard
                break;
            case ND_IF:
                mark_guarded_expr(st, pairs, np, written);
                break;
            case ND_WHILE:
                // this walk threads the OUTER pairs through the
                // nested body (its guard still dominates); the
                // nested while runs its own pass at its check
                mark_guarded_expr(st->u.loop_.cond, pairs, np, written);
                mark_guarded_stmts(st->u.loop_.body, pairs, np, written);
                break;
            case ND_LOOP:
                mark_guarded_stmts(st->u.loop_.body, pairs, np, written);
                break;
            case ND_FOR:
                mark_guarded_expr(st->u.for_.iter, pairs, np, written);
                mark_guarded_stmts(st->u.for_.body, pairs, np, written);
                break;
            case ND_MATCH:
                mark_guarded_expr(st, pairs, np, written);
                break;
            case ND_UNSAFE:
                mark_guarded_stmts(st->u.expr1, pairs, np, written);
                break;
            default:
                break;
            }
        }
        if (b->u.block.tail)
            mark_guarded_expr(b->u.block.tail, pairs, np, written);
        return;
    }
    // a non-block statement routed here (arm bodies, else blocks)
    mark_guarded_expr(b, pairs, np, written);
}

// ---- W.R5 cut 5: the if-guard form --------------------------------------------------
//
// `if i < len(t) [as <signed>] { t[i] }` proves exactly what the
// while form proves, one-shot: the guard re-proves the RANGE at
// every execution, so only the SIGN of i at the if needs a
// source. Two sources:
//   - the usize call form needs none (the same-type law pins i
//     to usize — non-negative by type); the if is proved at any
//     block's own pass;
//   - the signed (cast) form rides a validated sign induction
//     of an ENCLOSING while on the same name — the generalized
//     lhs-signed guard (any rhs shape) plus the cut-3 anchor/
//     region/body discipline gives i >= 0 at every point of the
//     body, so every nested if-guard on that ivar proves. The
//     corpus shape is exactly this: `let mut i = 0; while i <
//     v.len() { if i < len(ps) as i32 { ps[i] } i = i + 1; }`.
// An && chain admits the len guard as its FIRST conjunct — the
// later conjuncts and the then-branch both evaluate only when it
// held. The then-branch marking rides the shared order-rule walk
// (pattern binds poison — defect 86's law). Else branches prove
// nothing; else-if chains test their own guards. Closures are
// never descended (their captured copies are frozen non-negative
// but their bodies run elsewhere).

// the first conjunct of an && chain (short-circuit: everything
// after it evaluates only when it held), or the whole condition
static Node *if_first_conjunct(Node *cond, Node **rest_out) {
    *rest_out = NULL;
    if (cond && cond->kind == ND_BINARY && cond->u.binary.op == OP_AND) {
        *rest_out = cond->u.binary.r;
        return cond->u.binary.l;
    }
    return cond;
}

static void wr5_mark_if_guards_expr(Node *e, Sym ivar);

// mark one if's proved accesses; ivar.id 0 = no sign source —
// only the usize call form proves without one
static void wr5_mark_one_if(Node *e, Sym ivar) {
    if (!e || e->kind != ND_IF || !e->u.if_.cond) return;
    Node *rest = NULL;
    Node *first = if_first_conjunct(e->u.if_.cond, &rest);
    GuardPair gp;
    if (guard_pair_of(first, &gp)
        && (!gp.signed_form || (ivar.id && sym_eq(gp.ivar, ivar)))) {
        // the pair to mark with: the usize form's own ivar (the
        // type IS the proof); the signed form must name the
        // validated induction's ivar
        Sym *written = NULL;
        if (rest) mark_guarded_expr(rest, &gp, 1, &written);
        if (e->u.if_.then_blk)
            mark_guarded_stmts(e->u.if_.then_blk, &gp, 1, &written);
    }
    // else-if chains carry their own guard tests
    if (e->u.if_.else_blk) {
        if (e->u.if_.else_blk->kind == ND_IF)
            wr5_mark_one_if(e->u.if_.else_blk, ivar);
        else
            wr5_mark_if_guards_expr(e->u.if_.else_blk, ivar);
    }
}

// the body-wide hunt for if-guards on the validated ivar
static void wr5_mark_if_guards_stmt(Node *st, Sym ivar);

static void wr5_mark_if_guards_expr(Node *e, Sym ivar) {
    if (!e) return;
    switch (e->kind) {
    case ND_IF:
        wr5_mark_one_if(e, ivar);
        return;
    case ND_MATCH:
        wr5_mark_if_guards_expr(e->u.match_.scrutinee, ivar);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            wr5_mark_if_guards_expr(a->u.arm.guard, ivar);
            if (a->u.arm.body) {
                if (a->u.arm.body->kind == ND_BLOCK)
                    wr5_mark_if_guards_stmt(a->u.arm.body, ivar);
                else if (a->u.arm.body->kind == ND_IF)
                    wr5_mark_one_if(a->u.arm.body, ivar);
                else
                    wr5_mark_if_guards_expr(a->u.arm.body, ivar);
            }
        }
        return;
    case ND_BLOCK:
        wr5_mark_if_guards_stmt(e, ivar);
        return;
    default:
        return;   // leaves and closures — nothing to hunt
    }
}

static void wr5_mark_if_guards_stmt(Node *st, Sym ivar) {
    if (!st) return;
    switch (st->kind) {
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            wr5_mark_if_guards_stmt(st->u.block.stmts[i], ivar);
        if (st->u.block.tail)
            wr5_mark_if_guards_expr(st->u.block.tail, ivar);
        return;
    case ND_IF:
    case ND_MATCH:
        wr5_mark_if_guards_expr(st, ivar);
        return;
    case ND_WHILE:
        // no write to ivar can live inside a nested loop (the
        // validated discipline refused it) — if-guards on ivar
        // still prove there
        wr5_mark_if_guards_expr(st->u.loop_.cond, ivar);
        wr5_mark_if_guards_stmt(st->u.loop_.body, ivar);
        return;
    case ND_LOOP:
    case ND_FOR:
        wr5_mark_if_guards_stmt(st->u.loop_.body, ivar);
        if (st->kind == ND_FOR && st->u.for_.iter)
            wr5_mark_if_guards_expr(st->u.for_.iter, ivar);
        return;
    case ND_LET:
        wr5_mark_if_guards_expr(st->u.let_.init, ivar);
        return;
    case ND_ASSIGN:
        wr5_mark_if_guards_expr(st->u.assign.rhs, ivar);
        wr5_mark_if_guards_expr(st->u.assign.lhs, ivar);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
        wr5_mark_if_guards_expr(st->u.expr1, ivar);
        return;
    case ND_UNSAFE:
        wr5_mark_if_guards_stmt(st->u.expr1, ivar);
        return;
    default:
        return;   // defer runs at scope exits — not hunted
    }
}

// ---- W.R5 cut 6: the const-width window ----------------------------------------------
//
// A binding whose slice/string value has a CHECKER-KNOWN length
// — `make(T, N-literal, fill)`, a slice literal, a string
// literal — proves every CONSTANT-index access `x[C]` with
// C < N for as long as the name points at that value: slices
// and strings are fixed-length values (content writes never
// resize), only a let/assign/pattern-bind rebinds the name
// (defect 86's law), and the index is a non-negative literal
// by construction (`-` is unary). One forward sweep per block
// registers the bindings and marks the accesses until each
// name is rebound. Closures are never descended into (their
// captured copies are separate values).

typedef struct {
    Sym base;
    u64 width;      // 0 = not a const-width value
} CWidthPair;

// the init's checker-known length, if any
static u64 const_width_of(Node *init) {
    if (!init) return 0;
    if (init->kind == ND_MAKE) {
        Node *c = init->u.make.count;
        if (c && c->kind == ND_INT) return c->u.lit.ival;
        return 0;
    }
    if (init->kind == ND_SLICE_LIT)
        return ALEN(init->u.elems);
    if (init->kind == ND_STRING)
        return init->u.lit.slen;
    return 0;
}

static void cwidth_mark_stmts(Node *b, CWidthPair *pairs, usize np,
                              Sym **written);

static void cwidth_mark_expr(Node *e, CWidthPair *pairs, usize np,
                             Sym **written) {
    if (!e) return;
    switch (e->kind) {
    case ND_INDEX: {
        Node *ix = e->u.index.idx;
        if (ix && ix->kind == ND_INT) {
            Node *rv = e->u.index.recv;
            if (rv && rv->kind == ND_PATH && ALEN(rv->u.path.segs) == 1) {
                for (usize p = 0; p < np; p++) {
                    if (!sym_eq(rv->u.path.segs[0], pairs[p].base))
                        continue;
                    if (pairs[p].width == 0) continue;
                    if (ix->u.lit.ival >= pairs[p].width) continue;
                    bool bad = false;
                    for (usize w = 0; w < ALEN(*written); w++)
                        if (sym_eq((*written)[w], pairs[p].base)) {
                            bad = true;
                            break;
                        }
                    if (!bad) e->no_bcheck = true;
                    break;
                }
            }
        }
        cwidth_mark_expr(e->u.index.recv, pairs, np, written);
        cwidth_mark_expr(e->u.index.idx, pairs, np, written);
        return;
    }
    case ND_BINARY:
        cwidth_mark_expr(e->u.binary.l, pairs, np, written);
        cwidth_mark_expr(e->u.binary.r, pairs, np, written);
        return;
    case ND_UNARY:
        cwidth_mark_expr(e->u.unary.opnd, pairs, np, written);
        return;
    case ND_CALL:
        for (usize i = 0; i < ALEN(e->u.call.args); i++)
            cwidth_mark_expr(e->u.call.args[i], pairs, np, written);
        return;
    case ND_METHOD:
        cwidth_mark_expr(e->u.method.recv, pairs, np, written);
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            cwidth_mark_expr(e->u.method.args[i], pairs, np, written);
        return;
    case ND_FIELD:
        cwidth_mark_expr(e->u.field.recv, pairs, np, written);
        return;
    case ND_SLICE:
        cwidth_mark_expr(e->u.range.recv, pairs, np, written);
        cwidth_mark_expr(e->u.range.lo, pairs, np, written);
        cwidth_mark_expr(e->u.range.hi, pairs, np, written);
        return;
    case ND_STRUCT_LIT:
    case ND_VARIANT:
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++)
            cwidth_mark_expr(e->u.agg.fvals[i], pairs, np, written);
        return;
    case ND_MAKE:
        cwidth_mark_expr(e->u.make.count, pairs, np, written);
        cwidth_mark_expr(e->u.make.fill, pairs, np, written);
        return;
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(e->u.elems); i++)
            cwidth_mark_expr(e->u.elems[i], pairs, np, written);
        return;
    case ND_WEAK_FROM:
    case ND_Q:
    case ND_PANIC:
        cwidth_mark_expr(e->u.expr1, pairs, np, written);
        return;
    case ND_WEAK_NONE:
        return;
    case ND_AS:
        cwidth_mark_expr(e->u.as_.expr, pairs, np, written);
        return;
    case ND_IF:
        cwidth_mark_expr(e->u.if_.cond, pairs, np, written);
        if (e->u.if_.then_blk) {
            if (e->u.if_.then_blk->kind == ND_BLOCK)
                cwidth_mark_stmts(e->u.if_.then_blk, pairs, np, written);
            else
                cwidth_mark_expr(e->u.if_.then_blk, pairs, np, written);
        }
        if (e->u.if_.else_blk) {
            if (e->u.if_.else_blk->kind == ND_IF)
                cwidth_mark_expr(e->u.if_.else_blk, pairs, np, written);
            else if (e->u.if_.else_blk->kind == ND_BLOCK)
                cwidth_mark_stmts(e->u.if_.else_blk, pairs, np, written);
            else
                cwidth_mark_expr(e->u.if_.else_blk, pairs, np, written);
        }
        return;
    case ND_MATCH:
        cwidth_mark_expr(e->u.match_.scrutinee, pairs, np, written);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            cwidth_mark_expr(a->u.arm.guard, pairs, np, written);
            // defect 86's law: a pattern binding of a tracked
            // base stops the name from naming the value
            if (a->u.arm.pat)
                for (usize p = 0; p < np; p++)
                    if (pat_binds_name(a->u.arm.pat, pairs[p].base))
                        APUSH(*written, pairs[p].base);
            if (a->u.arm.body) {
                if (a->u.arm.body->kind == ND_BLOCK)
                    cwidth_mark_stmts(a->u.arm.body, pairs, np, written);
                else
                    cwidth_mark_expr(a->u.arm.body, pairs, np, written);
            }
        }
        return;
    case ND_BLOCK:
        cwidth_mark_stmts(e, pairs, np, written);
        return;
    default:
        return;
    }
}

static void cwidth_mark_one_stmt(Node *st, CWidthPair *pairs, usize np,
                                 Sym **written);
static void cwidth_mark_stmts(Node *b, CWidthPair *pairs, usize np,
                              Sym **written) {
    if (!b) return;
    if (b->kind != ND_BLOCK) {
        cwidth_mark_one_stmt(b, pairs, np, written);
        return;
    }
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++)
        cwidth_mark_one_stmt(b->u.block.stmts[i], pairs, np, written);
    if (b->u.block.tail)
        cwidth_mark_expr(b->u.block.tail, pairs, np, written);
}

static void cwidth_mark_one_stmt(Node *st, CWidthPair *pairs, usize np,
                                 Sym **written) {
    if (!st) return;
    {
        switch (st->kind) {
        case ND_LET:
            cwidth_mark_expr(st->u.let_.init, pairs, np, written);
            if (st->u.let_.name.id)
                for (usize p = 0; p < np; p++)
                    if (sym_eq(st->u.let_.name, pairs[p].base)) {
                        APUSH(*written, st->u.let_.name);
                        break;
                    }
            break;
        case ND_ASSIGN: {
            cwidth_mark_expr(st->u.assign.rhs, pairs, np, written);
            cwidth_mark_expr(st->u.assign.lhs, pairs, np, written);
            Node *lhs = st->u.assign.lhs;
            if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1)
                for (usize p = 0; p < np; p++)
                    if (sym_eq(lhs->u.path.segs[0], pairs[p].base)) {
                        APUSH(*written, lhs->u.path.segs[0]);
                        break;
                    }
            break;
        }
        case ND_EXPR_STMT:
        case ND_RETURN:
            cwidth_mark_expr(st->u.expr1, pairs, np, written);
            break;
        case ND_DEFER:
            // runs at scope exit — not under this sweep's order
            break;
        case ND_IF:
        case ND_MATCH:
            cwidth_mark_expr(st, pairs, np, written);
            break;
        case ND_WHILE:
            cwidth_mark_expr(st->u.loop_.cond, pairs, np, written);
            cwidth_mark_stmts(st->u.loop_.body, pairs, np, written);
            break;
        case ND_LOOP:
            cwidth_mark_stmts(st->u.loop_.body, pairs, np, written);
            break;
        case ND_FOR:
            cwidth_mark_expr(st->u.for_.iter, pairs, np, written);
            cwidth_mark_stmts(st->u.for_.body, pairs, np, written);
            break;
        case ND_UNSAFE:
            cwidth_mark_stmts(st->u.expr1, pairs, np, written);
            break;
        default:
            break;
        }
    }
}

// the sweep itself: register the block's const-width lets in
// declaration order and mark every constant-index access while
// each name still points at its value
static void wr5_const_width_pass(Node *b) {
    if (!b || b->kind != ND_BLOCK) return;
    CWidthPair pairs[32];
    usize np = 0;
    Sym *written = NULL;
    usize n = ALEN(b->u.block.stmts);
    for (usize i = 0; i < n; i++) {
        Node *st = b->u.block.stmts[i];
        if (!st) continue;
        // the DECLARATION itself must not self-poison: register
        // the binding and mark only its init (a rebind of an
        // already-tracked name stays inside the generic walk,
        // which poisons — the by-name walk cannot tell
        // generations apart, so a shadow keeps its checks)
        if (st->kind == ND_LET && st->u.let_.name.id && np < 32
            && const_width_of(st->u.let_.init) > 0) {
            bool tracked = false;
            for (usize p = 0; p < np; p++)
                if (sym_eq(st->u.let_.name, pairs[p].base)) {
                    tracked = true;
                    break;
                }
            if (!tracked) {
                pairs[np].base = st->u.let_.name;
                pairs[np].width = const_width_of(st->u.let_.init);
                np++;
                cwidth_mark_expr(st->u.let_.init, pairs, np, &written);
                continue;
            }
        }
        // mark this statement's accesses against every live pair
        cwidth_mark_one_stmt(st, pairs, np, &written);
    }
}

// ---- W.R3 boot sync: frame-slot marking ------------------------------------------------
//
// A let whose init is a struct literal of ONLY single-slot
// scalar fields (1..8 of them) and whose EVERY later mention in
// the fn is a field read or a field store never allocates: the
// emitter parks each field in its own wasm local. The name must
// be declared exactly once fn-wide (params, lets, patterns,
// closure params — no rebind, no shadow) and may never appear
// as a bare path, inside a pattern, or inside a closure
// (captures copy the reference; a temp has nothing to copy).
// wasm locals are fn-scoped and mutable, so loops and branches
// carry no phi debt — the marking is name-disciplined, not
// block-disciplined.

typedef struct {
    Node *let_stmt;
    Sym name;
    bool ok;
} FsCand;

static bool fs_scalar_struct_lit(Node *init) {
    if (!init || init->kind != ND_STRUCT_LIT) return false;
    Sem *ls = sem_of(init);
    // the decl rides the Sem's item (the emitter's own law; the
    // ty's app.decl is only stamped on annotations)
    Node *decl = ls ? ls->item : NULL;
    if (!decl || decl->kind != ND_STRUCT) return false;
    // §24: a Drop impl's death check is observable — the block must
    // live and die for real, never in frame slots (ls->ty carries
    // the literal's own instance for generic targets — d2)
    if (g_ck && ck_drop_method_of(g_ck, decl, ls->home, ls->ty))
        return false;
    usize n = ALEN(decl->u.struct_.fields);
    if (n == 0 || n > 8) return false;
    for (usize i = 0; i < n; i++)
        if (!ty_is_scalar(decl->u.struct_.fields[i].ty)) return false;
    return true;
}

// every binder the fn declares (the declared-once law)
static void fs_binders_pat(Node *pat, Sym **out) {
    if (!pat) return;
    switch (pat->kind) {
    case ND_PAT_BIND:
        APUSH(*out, pat->u.name);
        return;
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(pat->u.elems); i++)
            fs_binders_pat(pat->u.elems[i], out);
        return;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(pat->u.pat_var.pats); i++)
            fs_binders_pat(pat->u.pat_var.pats[i], out);
        for (usize i = 0; i < ALEN(pat->u.pat_var.fpats); i++)
            fs_binders_pat(pat->u.pat_var.fpats[i], out);
        return;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(pat->u.pat_struct.fpats); i++)
            fs_binders_pat(pat->u.pat_struct.fpats[i], out);
        return;
    default:
        return;
    }
}

static void fs_binders_stmt(Node *st, Sym **out);
static void fs_binders_expr(Node *e, Sym **out);

static void fs_binders_expr(Node *e, Sym **out) {
    if (!e) return;
    switch (e->kind) {
    case ND_CLOSURE:
        for (usize i = 0; i < ALEN(e->u.fn.params); i++)
            APUSH(*out, e->u.fn.params[i].name);
        fs_binders_stmt(e->u.fn.body, out);
        return;
    case ND_BLOCK:
        fs_binders_stmt(e, out);
        return;
    case ND_IF:
        fs_binders_expr(e->u.if_.cond, out);
        fs_binders_expr(e->u.if_.then_blk, out);
        fs_binders_expr(e->u.if_.else_blk, out);
        return;
    case ND_MATCH:
        fs_binders_expr(e->u.match_.scrutinee, out);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            fs_binders_pat(a->u.arm.pat, out);
            fs_binders_expr(a->u.arm.guard, out);
            fs_binders_expr(a->u.arm.body, out);
        }
        return;
    default:
        return;
    }
}

static void fs_binders_stmt(Node *st, Sym **out) {
    if (!st) return;
    switch (st->kind) {
    case ND_LET:
        if (st->u.let_.name.id) APUSH(*out, st->u.let_.name);
        fs_binders_expr(st->u.let_.init, out);
        return;
    case ND_ASSIGN:
        fs_binders_expr(st->u.assign.lhs, out);
        fs_binders_expr(st->u.assign.rhs, out);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
        fs_binders_expr(st->u.expr1, out);
        return;
    case ND_IF:
    case ND_MATCH:
        fs_binders_expr(st, out);
        return;
    case ND_WHILE:
    case ND_LOOP:
        fs_binders_expr(st->u.loop_.cond, out);
        fs_binders_stmt(st->u.loop_.body, out);
        return;
    case ND_FOR:
        if (st->u.for_.var.id) APUSH(*out, st->u.for_.var);
        fs_binders_expr(st->u.for_.iter, out);
        fs_binders_stmt(st->u.for_.body, out);
        return;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            fs_binders_stmt(st->u.block.stmts[i], out);
        fs_binders_expr(st->u.block.tail, out);
        return;
    case ND_UNSAFE:
        fs_binders_stmt(st->u.expr1, out);
        return;
    default:
        return;
    }
}

// the mention walk: outside the two field forms every mention
// of a candidate name rejects it (reads through this table, so
// it also covers the let's OWN init — a self-mention is
// impossible, the name is not yet declared)
static void fs_mention_stmt(Node *st, FsCand *cands, usize nc);

static void fs_reject_path(Sym s, FsCand *cands, usize nc) {
    for (usize i = 0; i < nc; i++)
        if (cands[i].ok && sym_eq(cands[i].name, s))
            cands[i].ok = false;
}

// inside a closure every candidate mention rejects (a capture
// copies the reference; a temp has nothing to copy) — the field
// form inside a closure is a read of the CAPTURED copy, not of
// the frame-slotted binding
static int fs_closure_depth = 0;

// is this expr exactly `name.f` over a candidate?
static bool fs_field_of_cand(Node *e, FsCand *cands, usize nc) {
    if (!e || e->kind != ND_FIELD) return false;
    if (fs_closure_depth > 0) return false;
    Node *rv = e->u.field.recv;
    if (!rv || rv->kind != ND_PATH || ALEN(rv->u.path.segs) != 1)
        return false;
    for (usize i = 0; i < nc; i++)
        if (cands[i].ok && sym_eq(cands[i].name, rv->u.path.segs[0]))
            return true;
    return false;
}

static void fs_mention_val(Node *e, FsCand *cands, usize nc) {
    if (!e) return;
    // a value position: the candidate may only appear as `x.f`
    if (e->kind == ND_PATH && ALEN(e->u.path.segs) == 1) {
        fs_reject_path(e->u.path.segs[0], cands, nc);
        return;
    }
    if (fs_field_of_cand(e, cands, nc)) return;
    switch (e->kind) {
    case ND_BINARY:
        fs_mention_val(e->u.binary.l, cands, nc);
        fs_mention_val(e->u.binary.r, cands, nc);
        return;
    case ND_UNARY:
        fs_mention_val(e->u.unary.opnd, cands, nc);
        return;
    case ND_CALL:
        fs_mention_val(e->u.call.callee, cands, nc);
        for (usize i = 0; i < ALEN(e->u.call.args); i++)
            fs_mention_val(e->u.call.args[i], cands, nc);
        return;
    case ND_METHOD:
        fs_mention_val(e->u.method.recv, cands, nc);
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            fs_mention_val(e->u.method.args[i], cands, nc);
        return;
    case ND_FIELD:
        fs_mention_val(e->u.field.recv, cands, nc);
        return;
    case ND_INDEX:
        fs_mention_val(e->u.index.recv, cands, nc);
        fs_mention_val(e->u.index.idx, cands, nc);
        return;
    case ND_SLICE:
        fs_mention_val(e->u.range.recv, cands, nc);
        fs_mention_val(e->u.range.lo, cands, nc);
        fs_mention_val(e->u.range.hi, cands, nc);
        return;
    case ND_STRUCT_LIT:
    case ND_VARIANT:
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++)
            fs_mention_val(e->u.agg.fvals[i], cands, nc);
        return;
    case ND_MAKE:
        fs_mention_val(e->u.make.count, cands, nc);
        fs_mention_val(e->u.make.fill, cands, nc);
        return;
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(e->u.elems); i++)
            fs_mention_val(e->u.elems[i], cands, nc);
        return;
    case ND_WEAK_FROM:
    case ND_Q:
    case ND_PANIC:
    case ND_AS:
        fs_mention_val(e->u.expr1, cands, nc);
        return;
    case ND_CLOSURE:
        // a capture copies the reference — every mention inside
        // the body rejects (field forms included)
        fs_closure_depth++;
        fs_mention_stmt(e->u.fn.body, cands, nc);
        fs_closure_depth--;
        return;
    case ND_IF:
        fs_mention_val(e->u.if_.cond, cands, nc);
        if (e->u.if_.then_blk)
            fs_mention_stmt(e->u.if_.then_blk, cands, nc);
        if (e->u.if_.else_blk)
            fs_mention_val(e->u.if_.else_blk, cands, nc);
        return;
    case ND_MATCH:
        fs_mention_val(e->u.match_.scrutinee, cands, nc);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            fs_mention_val(a->u.arm.guard, cands, nc);
            // defect 86's law: a pattern BINDS — any candidate
            // name the arm's pattern binds is shadowed there
            if (a->u.arm.pat)
                for (usize k = 0; k < nc; k++)
                    if (cands[k].ok
                        && pat_binds_name(a->u.arm.pat, cands[k].name))
                        cands[k].ok = false;
            fs_mention_val(a->u.arm.body, cands, nc);
        }
        return;
    case ND_BLOCK:
        fs_mention_stmt(e, cands, nc);
        return;
    default:
        return;
    }
}

static void fs_mention_stmt(Node *st, FsCand *cands, usize nc) {
    if (!st) return;
    switch (st->kind) {
    case ND_LET:
        fs_mention_val(st->u.let_.init, cands, nc);
        return;
    case ND_ASSIGN: {
        Node *lhs = st->u.assign.lhs;
        // `x.f = v` / `x.f op= v` over a candidate is the store
        // form; any other target walks as a value
        if (!fs_field_of_cand(lhs, cands, nc))
            fs_mention_val(lhs, cands, nc);
        fs_mention_val(st->u.assign.rhs, cands, nc);
        return;
    }
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
        fs_mention_val(st->u.expr1, cands, nc);
        return;
    case ND_IF:
    case ND_MATCH:
        fs_mention_val(st, cands, nc);
        return;
    case ND_WHILE:
        fs_mention_val(st->u.loop_.cond, cands, nc);
        fs_mention_stmt(st->u.loop_.body, cands, nc);
        return;
    case ND_LOOP:
        fs_mention_stmt(st->u.loop_.body, cands, nc);
        return;
    case ND_FOR:
        fs_mention_val(st->u.for_.iter, cands, nc);
        fs_mention_stmt(st->u.for_.body, cands, nc);
        return;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            fs_mention_stmt(st->u.block.stmts[i], cands, nc);
        fs_mention_val(st->u.block.tail, cands, nc);
        return;
    case ND_UNSAFE:
        fs_mention_stmt(st->u.expr1, cands, nc);
        return;
    default:
        return;
    }
}

static void fs_collect_lets(Node *st, FsCand **out);
static void fs_collect_expr(Node *e, FsCand **out);

static void fs_collect_expr(Node *e, FsCand **out) {
    if (!e) return;
    switch (e->kind) {
    case ND_CLOSURE:
        return;   // a closure's own lets ride its own pass
    case ND_IF:
        fs_collect_expr(e->u.if_.cond, out);
        fs_collect_expr(e->u.if_.then_blk, out);
        fs_collect_expr(e->u.if_.else_blk, out);
        return;
    case ND_MATCH:
        fs_collect_expr(e->u.match_.scrutinee, out);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            fs_collect_expr(e->u.match_.arms[i]->u.arm.guard, out);
            fs_collect_expr(e->u.match_.arms[i]->u.arm.body, out);
        }
        return;
    case ND_BLOCK:
        fs_collect_lets(e, out);
        return;
    default:
        return;
    }
}

static void fs_collect_lets(Node *st, FsCand **out) {
    if (!st) return;
    switch (st->kind) {
    case ND_LET:
        fs_collect_expr(st->u.let_.init, out);
        if (st->u.let_.name.id && fs_scalar_struct_lit(st->u.let_.init)) {
            FsCand c = { st, st->u.let_.name, true };
            APUSH(*out, c);
        }
        return;
    case ND_ASSIGN:
        fs_collect_expr(st->u.assign.lhs, out);
        fs_collect_expr(st->u.assign.rhs, out);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
        fs_collect_expr(st->u.expr1, out);
        return;
    case ND_IF:
    case ND_MATCH:
        fs_collect_expr(st, out);
        return;
    case ND_WHILE:
        fs_collect_expr(st->u.loop_.cond, out);
        fs_collect_lets(st->u.loop_.body, out);
        return;
    case ND_LOOP:
        fs_collect_lets(st->u.loop_.body, out);
        return;
    case ND_FOR:
        fs_collect_expr(st->u.for_.iter, out);
        fs_collect_lets(st->u.for_.body, out);
        return;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            fs_collect_lets(st->u.block.stmts[i], out);
        fs_collect_expr(st->u.block.tail, out);
        return;
    case ND_UNSAFE:
        fs_collect_lets(st->u.expr1, out);
        return;
    default:
        return;
    }
}

// the pass itself: run at the fn-body funnel — every candidate
// whose name is declared once and whose every mention is a
// field op gets no_alloc
void wr3_frame_slot_pass(Node *body, Param *params, usize nparams) {
    FsCand *cands = NULL;
    Sym *binders = NULL;
    fs_collect_lets(body, &cands);
    if (!cands) return;
    for (usize i = 0; i < nparams; i++)
        APUSH(binders, params[i].name);
    fs_binders_stmt(body, &binders);
    for (usize i = 0; i < ALEN(cands); i++) {
        usize hits = 0;
        for (usize k = 0; k < ALEN(binders); k++)
            if (sym_eq(binders[k], cands[i].name)) hits++;
        if (hits != 1) cands[i].ok = false;   // declared-once law
    }
    fs_mention_stmt(body, cands, ALEN(cands));
    for (usize i = 0; i < ALEN(cands); i++)
        if (cands[i].ok) cands[i].let_stmt->no_alloc = true;
}

// ---- W.R5 cut 3: the signed idiom's sign proof --------------------------------------
//
// `while i < len(s) as i32` with a signed counter: the guard alone
// proves nothing (a negative i slips it), but i >= 0 is an
// inductive property of the binding — a non-negative literal at
// the let, preserved by every write. Integers WRAP (two's
// complement, spec), so preservation must hold per write shape AND
// per multiplicity: the guard pins i <= MAX-1 before each
// iteration, so ONE `+1` per iteration cannot wrap; a write inside
// a nested loop has unbounded multiplicity, and a deferred write
// runs at scope exits between iterations — both refuse. The range
// side is modular: len(s) as <W-bit signed> >= 0 implies
// i < (len mod 2^W) <= len, so i >= 0 at the access is in range
// for every signed width. The anchor is the nearest preceding let
// of i in the SAME block (a shadow between it and the while
// re-anchors there); writes between anchor and while may only
// reset to non-negative literals (no accumulation, nothing to
// wrap). Writes are tracked BY NAME: closures capture by value
// (their writes cannot touch the binding) and are never descended
// into; name confusion only ever adds phantom writes — refusing
// proofs, never forging them.

static bool nonneg_int_lit(Node *e) {
    return e && e->kind == ND_INT
           && e->u.lit.ival <= 0x7fffffffffffffffULL;
}

// scan modes: PRE = the anchor-to-while region (writes may only
// reset to a non-negative literal); BODY = the loop body (at most
// one `+1`, and never from inside a nested loop); DEFER = a
// deferred body (its writes run at scope exits — any write or
// binding of the name refuses)
enum { WR5_PRE = 0, WR5_BODY = 1, WR5_DEFER = 2 };

static void sign_scan_stmt(Node *st, Sym ivar, int mode,
                           bool in_nested_loop, bool *bad, u32 *budget);

static void sign_scan_expr(Node *e, Sym ivar, int mode,
                           bool in_nested_loop, bool *bad, u32 *budget) {
    // assignments are statements; only statement-bearing shapes
    // walk (closures are skipped — captures are by value)
    if (!e) return;
    switch (e->kind) {
    case ND_IF:
        sign_scan_expr(e->u.if_.cond, ivar, mode, in_nested_loop,
                       bad, budget);
        sign_scan_stmt(e->u.if_.then_blk, ivar, mode, in_nested_loop,
                       bad, budget);
        if (e->u.if_.else_blk)
            sign_scan_stmt(e->u.if_.else_blk, ivar, mode, in_nested_loop,
                           bad, budget);
        return;
    case ND_MATCH:
        if (e->u.match_.scrutinee)
            sign_scan_expr(e->u.match_.scrutinee, ivar, mode,
                           in_nested_loop, bad, budget);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            // defect 86: the arm pattern binds the tracked name —
            // the binding is shadowed inside, refuse the induction
            if (a->u.arm.pat && pat_binds_name(a->u.arm.pat, ivar))
                *bad = true;
            if (a->u.arm.guard)
                sign_scan_expr(a->u.arm.guard, ivar, mode, in_nested_loop,
                               bad, budget);
            if (a->u.arm.body)
                sign_scan_stmt(a->u.arm.body, ivar, mode, in_nested_loop,
                               bad, budget);
        }
        return;
    case ND_BLOCK:
        sign_scan_stmt(e, ivar, mode, in_nested_loop, bad, budget);
        return;
    default:
        return;
    }
}

static void sign_scan_stmt(Node *st, Sym ivar, int mode,
                           bool in_nested_loop, bool *bad, u32 *budget) {
    if (!st || *bad) return;
    switch (st->kind) {
    case ND_BLOCK: {
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            sign_scan_stmt(st->u.block.stmts[i], ivar, mode,
                           in_nested_loop, bad, budget);
        if (st->u.block.tail)
            sign_scan_expr(st->u.block.tail, ivar, mode, in_nested_loop,
                           bad, budget);
        return;
    }
    case ND_LET:
        // any let of the name re-binds it — the tracked binding's
        // writes are no longer nameable; refuse
        if (sym_eq(st->u.let_.name, ivar)) *bad = true;
        sign_scan_expr(st->u.let_.init, ivar, mode, in_nested_loop,
                       bad, budget);
        return;
    case ND_ASSIGN: {
        Node *lhs = st->u.assign.lhs;
        Node *rhs = st->u.assign.rhs;
        sign_scan_expr(rhs, ivar, mode, in_nested_loop, bad, budget);
        if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1
            && sym_eq(lhs->u.path.segs[0], ivar)) {
            if (mode == WR5_DEFER) {
                *bad = true;   // deferred writes run between iterations
            } else if (mode == WR5_PRE) {
                if (!st->u.assign.plain || !nonneg_int_lit(rhs))
                    *bad = true;
            } else {
                if (in_nested_loop) {
                    *bad = true;   // unbounded multiplicity
                } else {
                    bool ok = false;
                    if (st->u.assign.plain && rhs
                        && rhs->kind == ND_BINARY
                        && rhs->u.binary.op == OP_ADD) {
                        Node *a = rhs->u.binary.l, *b2 = rhs->u.binary.r;
                        if (a && b2) {
                            if (a->kind == ND_PATH
                                && ALEN(a->u.path.segs) == 1
                                && sym_eq(a->u.path.segs[0], ivar)
                                && b2->kind == ND_INT
                                && b2->u.lit.ival == 1)
                                ok = true;
                            if (b2->kind == ND_PATH
                                && ALEN(b2->u.path.segs) == 1
                                && sym_eq(b2->u.path.segs[0], ivar)
                                && a->kind == ND_INT
                                && a->u.lit.ival == 1)
                                ok = true;
                        }
                    }
                    if (!st->u.assign.plain && st->u.assign.op == OP_ADD
                        && rhs && rhs->kind == ND_INT
                        && rhs->u.lit.ival == 1)
                        ok = true;
                    if (!ok || ++*budget > 1) *bad = true;
                }
            }
        }
        return;
    }
    case ND_DEFER:
        // runs at a scope exit — inside the body that is between
        // iterations; write timing is scope-dependent, so any
        // write/binding inside refuses
        if (st->u.expr1)
            sign_scan_stmt(st->u.expr1, ivar, WR5_DEFER, in_nested_loop,
                           bad, budget);
        return;
    case ND_WHILE:
        if (st->u.loop_.cond)
            sign_scan_expr(st->u.loop_.cond, ivar, mode, true, bad,
                           budget);
        sign_scan_stmt(st->u.loop_.body, ivar, mode, true, bad, budget);
        return;
    case ND_LOOP:
        sign_scan_stmt(st->u.loop_.body, ivar, mode, true, bad, budget);
        return;
    case ND_FOR:
        if (st->u.for_.iter)
            sign_scan_expr(st->u.for_.iter, ivar, mode, true, bad,
                           budget);
        if (st->u.for_.body)
            sign_scan_stmt(st->u.for_.body, ivar, mode, true, bad,
                           budget);
        return;
    case ND_IF:
    case ND_MATCH:
        sign_scan_expr(st, ivar, mode, in_nested_loop, bad, budget);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
        sign_scan_expr(st->u.expr1, ivar, mode, in_nested_loop, bad,
                       budget);
        return;
    case ND_UNSAFE:
        if (st->u.expr1)
            sign_scan_stmt(st->u.expr1, ivar, mode, in_nested_loop, bad,
                           budget);
        return;
    default:
        return;
    }
}

// `while i < n` with both single-segment paths: a snapshot pair
// candidate — the caller resolves n to its let (the init must be
// the builtin len over the base binding). n's usize (len's
// return) forces i to usize by the same-type law — non-negative
// by TYPE, so no sign induction rides this form.
static bool snapshot_pair_of(Node *cond, GuardPair *out) {
    if (cond->kind != ND_BINARY || cond->u.binary.op != OP_LT)
        return false;
    Node *li = cond->u.binary.l, *le = cond->u.binary.r;
    if (li->kind != ND_PATH || ALEN(li->u.path.segs) != 1)
        return false;
    if (le->kind != ND_PATH || ALEN(le->u.path.segs) != 1)
        return false;
    Sem *ns = sem_of(le);
    if (!ns || !ns->ty || ns->ty->kind != TY_USIZE) return false;
    out->ivar = li->u.path.segs[0];
    out->snap = le->u.path.segs[0];
    out->signed_form = false;
    out->base.id = 0;   // the caller fills it from the let's init
    return true;
}

// W.R5 cut 4: the snapshot's pre-region — nothing between the
// snapshot let and the while may rebind the measured binding or
// shadow the snapshot name (the snapshot is frozen; an access is
// only proved against the binding it measured). Content writes
// (`s[i] = x`) and field writes never rebind a local — slices
// are fixed-length values. Defers are conservatively included
// (their write timing is scope-dependent). Closures capture by
// value and are never descended into.
static void snap_scan_stmt(Node *st, Sym base, Sym snap, bool *bad);

static void snap_scan_expr(Node *e, Sym base, Sym snap, bool *bad) {
    if (!e) return;
    switch (e->kind) {
    case ND_IF:
        snap_scan_expr(e->u.if_.cond, base, snap, bad);
        snap_scan_stmt(e->u.if_.then_blk, base, snap, bad);
        if (e->u.if_.else_blk)
            snap_scan_stmt(e->u.if_.else_blk, base, snap, bad);
        return;
    case ND_MATCH:
        if (e->u.match_.scrutinee)
            snap_scan_expr(e->u.match_.scrutinee, base, snap, bad);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            // defect 86: the arm pattern binds the measured binding
            // or the snapshot name — shadowed inside, refuse
            if (a->u.arm.pat
                && (pat_binds_name(a->u.arm.pat, base)
                    || pat_binds_name(a->u.arm.pat, snap)))
                *bad = true;
            if (a->u.arm.guard)
                snap_scan_expr(a->u.arm.guard, base, snap, bad);
            if (a->u.arm.body)
                snap_scan_stmt(a->u.arm.body, base, snap, bad);
        }
        return;
    case ND_BLOCK:
        snap_scan_stmt(e, base, snap, bad);
        return;
    default:
        return;
    }
}

static void snap_scan_stmt(Node *st, Sym base, Sym snap, bool *bad) {
    if (!st || *bad) return;
    switch (st->kind) {
    case ND_BLOCK: {
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            snap_scan_stmt(st->u.block.stmts[i], base, snap, bad);
        if (st->u.block.tail)
            snap_scan_expr(st->u.block.tail, base, snap, bad);
        return;
    }
    case ND_LET:
        if (sym_eq(st->u.let_.name, base) || sym_eq(st->u.let_.name, snap))
            *bad = true;
        snap_scan_expr(st->u.let_.init, base, snap, bad);
        return;
    case ND_ASSIGN: {
        Node *lhs = st->u.assign.lhs;
        snap_scan_expr(st->u.assign.rhs, base, snap, bad);
        if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1
            && (sym_eq(lhs->u.path.segs[0], base)
                || sym_eq(lhs->u.path.segs[0], snap)))
            *bad = true;
        return;
    }
    case ND_DEFER:
        // conservative: a deferred rebind's timing is scope-
        // dependent, and refusing is always sound
        if (st->u.expr1)
            snap_scan_stmt(st->u.expr1, base, snap, bad);
        return;
    case ND_WHILE:
        if (st->u.loop_.cond)
            snap_scan_expr(st->u.loop_.cond, base, snap, bad);
        snap_scan_stmt(st->u.loop_.body, base, snap, bad);
        return;
    case ND_LOOP:
        snap_scan_stmt(st->u.loop_.body, base, snap, bad);
        return;
    case ND_FOR:
        if (st->u.for_.iter)
            snap_scan_expr(st->u.for_.iter, base, snap, bad);
        if (st->u.for_.body)
            snap_scan_stmt(st->u.for_.body, base, snap, bad);
        return;
    case ND_IF:
    case ND_MATCH:
        snap_scan_expr(st, base, snap, bad);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
        snap_scan_expr(st->u.expr1, base, snap, bad);
        return;
    case ND_UNSAFE:
        if (st->u.expr1)
            snap_scan_stmt(st->u.expr1, base, snap, bad);
        return;
    default:
        return;
    }
}

// runs after the block's statements are checked (the flags it
// sets live until emission); only the block's OWN top-level
// whiles — deeper blocks run their own pass at their own check.
// W.R5 cut 3: the signed idiom (the sign induction). W.R5 cut 4:
// the snapshot form (`let n = len(s); ... while i < n` proves
// exactly what the call form proves when nothing between the
// snapshot and the while rebinds the measured binding). W.R5
// cut 5: the if-guard form — the sign source generalizes to ANY
// lhs-signed strict `<` while guard (the method form included:
// entering the body pins i <= MAX-1 regardless of the rhs), and
// the validated induction then proves every nested `if i <
// len(t) as <signed>` on that ivar; the usize call form needs
// no induction at all (the type is the proof) and proves at
// every block's own top-level ifs.
static void wr5_signed_block_pass(Node *b) {
    if (!b || b->kind != ND_BLOCK) return;
    usize n = ALEN(b->u.block.stmts);
    for (usize w = 0; w < n; w++) {
        Node *st = b->u.block.stmts[w];
        if (st && st->kind == ND_WHILE) {
            GuardPair gp;
            Sym iv;
            bool len_signed = st->u.loop_.cond
                && guard_pair_of(st->u.loop_.cond, &gp) && gp.signed_form;
            bool lhs_signed = !len_signed
                && guard_lhs_signed(st->u.loop_.cond, &iv);
            if (len_signed || lhs_signed) {
                // the anchor: the nearest preceding let of the
                // tracked ivar in this block (usize throughout —
                // the backward walk rides the k-- > 0 idiom; a
                // plain signed index drags ssize_t in, which
                // strict-C11 musl does not define in AST-only
                // translation units — the 0.2.2 cross-build catch)
                Sym ivar = len_signed ? gp.ivar : iv;
                usize a = 0;
                bool anchored = false;
                for (usize k = w; k-- > 0; ) {
                    Node *p = b->u.block.stmts[k];
                    if (p && p->kind == ND_LET
                        && sym_eq(p->u.let_.name, ivar)) {
                        a = k;
                        anchored = true;
                        break;
                    }
                }
                if (!anchored
                    || !nonneg_int_lit(b->u.block.stmts[a]->u.let_.init))
                    continue;
                bool bad = false;
                u32 budget = 0;
                for (usize k = a + 1; k < w; k++)
                    sign_scan_stmt(b->u.block.stmts[k], ivar, WR5_PRE, false,
                                   &bad, &budget);
                if (st->u.loop_.body)
                    sign_scan_stmt(st->u.loop_.body, ivar, WR5_BODY, false,
                                   &bad, &budget);
                if (bad) continue;
                if (len_signed && st->u.loop_.body) {
                    // cut 3: the guard's own len form proves the
                    // body's accesses of s[i]
                    Sym *written = NULL;
                    mark_guarded_stmts(st->u.loop_.body, &gp, 1, &written);
                }
                // cut 5: the induction proves every nested if-guard
                // on the tracked ivar (i >= 0 at every body point)
                wr5_mark_if_guards_stmt(st->u.loop_.body, ivar);
                continue;
            }
            // the snapshot form: resolve n to its let
            GuardPair sp;
            if (!snapshot_pair_of(st->u.loop_.cond, &sp)) continue;
            usize ln = 0;
            bool lfound = false;
            for (usize k = w; k-- > 0; ) {
                Node *p = b->u.block.stmts[k];
                if (p && p->kind == ND_LET
                    && sym_eq(p->u.let_.name, sp.snap)) {
                    ln = k;
                    lfound = true;
                    break;
                }
            }
            if (!lfound || b->u.block.stmts[ln]->u.let_.is_mut) continue;
            if (!st->u.loop_.body) continue;
            if (!len_call_base(b->u.block.stmts[ln]->u.let_.init, &sp.base))
                continue;
            bool bad = false;
            for (usize k = ln + 1; k < w; k++)
                snap_scan_stmt(b->u.block.stmts[k], sp.base, sp.snap, &bad);
            if (bad) continue;
            Sym *written = NULL;
            mark_guarded_stmts(st->u.loop_.body, &sp, 1, &written);
            continue;
        }
        // cut 5, the direct form: a top-level if whose first
        // conjunct is the usize len call form proves without any
        // induction — the same-type law makes i's type the sign
        // proof (the signed cast form proves only under a
        // validated induction, never here)
        if (st && st->kind == ND_IF)
            wr5_mark_one_if(st, SYM_NONE);
    }
}

// ---- W.0.2.4a: contextual integer inference for bare-literal lets --------------
//
// A `let` whose initializer is a bare integer literal (optionally
// negated, no suffix, no annotation) starts OPEN. At a DEMAND
// SITE — a bin operator about to refuse same-type, an index about
// to refuse the width, an assignment about to refuse — when one
// side is exactly the open binding's path and the other side's
// type is an integer, the binding FREEZES to that type in place:
// the local retypes, this one refusal is swallowed, and checking
// continues (every later site sees the frozen width). The freeze
// is blocked when the binding was MENTIONED between its let and
// the demanding statement (an earlier site already typed at the
// default width — retyping now would emit the binding at two
// widths); a blocked freeze leaves today's ordinary error. A
// negated literal demands no unsigned width (11c law 3's text);
// the literal must FIT the frozen width (the annotated-let law's
// own text, never a silent wrap). No probes, no re-check — the
// demand site has everything typed already.

static bool oin_open_init(Node *init, bool *neg) {
    *neg = false;
    if (!init) return false;
    if (init->kind == ND_UNARY && init->u.unary.op == UN_NEG) {
        *neg = true;
        init = init->u.unary.opnd;
    }
    return init->kind == ND_INT && !init->u.lit.isuff.id;
}

static bool oin_int_ty(Ty *t) {
    return t && !ty_is_err(t) && (t->kind == TY_I8 || t->kind == TY_I16
        || t->kind == TY_I32 || t->kind == TY_I64 || t->kind == TY_U8
        || t->kind == TY_U16 || t->kind == TY_U32 || t->kind == TY_U64
        || t->kind == TY_USIZE);
}

static bool oin_unsigned(Ty *t) {
    return t->kind == TY_U8 || t->kind == TY_U16 || t->kind == TY_U32
           || t->kind == TY_U64 || t->kind == TY_USIZE;
}

// the literal's value fits the width (the fit rule rides the
// frozen type)
static bool oin_fits(u64 v, Ty *t) {
    switch (t->kind) {
    case TY_I8:   return v <= 127;
    case TY_I16:  return v <= 32767;
    case TY_I32:  return v <= 2147483647u;
    case TY_I64:  return v <= 9223372036854775807ull;
    case TY_U8:   return v <= 255;
    case TY_U16:  return v <= 65535;
    case TY_U32:  return v <= 4294967295u;
    case TY_U64: case TY_USIZE: return true;
    default: return false;
    }
}

// does the expr mention the name anywhere (the blocked-freeze
// scan: a prior statement already typed the binding). excl is
// 11a-r2's nested-demand form: the ONE child subtree that leads
// to the demand site itself (skipped — its own frame's indices
// carry its prior statements)
static bool oin_stmt_mentions_ex(Node *st, Sym name, Node *excl);

static bool oin_mentions_ex(Node *e, Sym name, Node *excl) {
    if (!e || e == excl) return false;
    if (e->kind == ND_PATH && ALEN(e->u.path.segs) == 1
        && sym_eq(e->u.path.segs[0], name))
        return true;
    switch (e->kind) {
    case ND_BINARY:
        return oin_mentions_ex(e->u.binary.l, name, excl)
               || oin_mentions_ex(e->u.binary.r, name, excl);
    case ND_UNARY:
        return oin_mentions_ex(e->u.unary.opnd, name, excl);
    case ND_AS:
        return oin_mentions_ex(e->u.as_.expr, name, excl);
    case ND_FIELD:
        return oin_mentions_ex(e->u.field.recv, name, excl);
    case ND_INDEX:
        return oin_mentions_ex(e->u.index.recv, name, excl)
               || oin_mentions_ex(e->u.index.idx, name, excl);
    case ND_SLICE:
        return oin_mentions_ex(e->u.range.recv, name, excl)
               || oin_mentions_ex(e->u.range.lo, name, excl)
               || oin_mentions_ex(e->u.range.hi, name, excl);
    case ND_CALL:
        if (oin_mentions_ex(e->u.call.callee, name, excl)) return true;
        for (usize i = 0; i < ALEN(e->u.call.args); i++)
            if (oin_mentions_ex(e->u.call.args[i], name, excl)) return true;
        return false;
    case ND_METHOD:
        if (oin_mentions_ex(e->u.method.recv, name, excl)) return true;
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            if (oin_mentions_ex(e->u.method.args[i], name, excl)) return true;
        return false;
    case ND_STRUCT_LIT: case ND_VARIANT:
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++)
            if (oin_mentions_ex(e->u.agg.fvals[i], name, excl)) return true;
        return false;
    case ND_SLICE_LIT: case ND_TUPLE:
        for (usize i = 0; i < ALEN(e->u.elems); i++)
            if (oin_mentions_ex(e->u.elems[i], name, excl)) return true;
        return false;
    case ND_ARRAY_REP:
        return oin_mentions_ex(e->u.arep.val, name, excl);
    case ND_IF:
        return oin_mentions_ex(e->u.if_.cond, name, excl)
               || oin_stmt_mentions_ex(e->u.if_.then_blk, name, excl)
               || oin_stmt_mentions_ex(e->u.if_.else_blk, name, excl);
    // the value-position compound forms (a block, a match, a
    // loop) and closures: 11a-r2's review closed the walker's
    // gaps here — a mention under any of them already typed the
    // binding at the default width, so the freeze must not fire
    // (a closure's capture copies at one width; its body's reads
    // pin it)
    case ND_BLOCK: {
        for (usize i = 0; i < ALEN(e->u.block.stmts); i++)
            if (oin_stmt_mentions_ex(e->u.block.stmts[i], name, excl))
                return true;
        return oin_mentions_ex(e->u.block.tail, name, excl);
    }
    case ND_MATCH:
        if (oin_mentions_ex(e->u.match_.scrutinee, name, excl)) return true;
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++)
            if (oin_stmt_mentions_ex(e->u.match_.arms[i], name, excl))
                return true;
        return false;
    case ND_WHILE: case ND_LOOP:
        return oin_mentions_ex(e->u.loop_.cond, name, excl)
               || oin_stmt_mentions_ex(e->u.loop_.body, name, excl);
    case ND_CLOSURE:
        return oin_stmt_mentions_ex(e->u.fn.body, name, excl);
    default:
        return false;
    }
}

static bool oin_stmt_mentions_ex(Node *st, Sym name, Node *excl) {
    if (!st || st == excl) return false;
    switch (st->kind) {
    case ND_LET:
        if (st->u.let_.name.id && sym_eq(st->u.let_.name, name))
            return true;   // the rebind itself ends openness
        return oin_mentions_ex(st->u.let_.init, name, excl)
               || (st->u.let_.pat
                   && oin_mentions_ex((Node *)st->u.let_.pat, name, excl));
    case ND_ASSIGN:
        return oin_mentions_ex(st->u.assign.lhs, name, excl)
               || oin_mentions_ex(st->u.assign.rhs, name, excl);
    case ND_EXPR_STMT: case ND_RETURN: case ND_DEFER: case ND_Q:
    case ND_PANIC:
        return oin_mentions_ex(st->u.expr1, name, excl);
    case ND_IF:
        return oin_mentions_ex(st->u.if_.cond, name, excl)
               || oin_stmt_mentions_ex(st->u.if_.then_blk, name, excl)
               || oin_stmt_mentions_ex(st->u.if_.else_blk, name, excl);
    case ND_WHILE: case ND_LOOP:
        return oin_mentions_ex(st->u.loop_.cond, name, excl)
               || oin_stmt_mentions_ex(st->u.loop_.body, name, excl);
    case ND_FOR:
        if (st->u.for_.var.id && sym_eq(st->u.for_.var, name))
            return true;   // the loop var shadows
        return oin_mentions_ex(st->u.for_.iter, name, excl)
               || oin_mentions_ex(st->u.for_.hi, name, excl)
               || oin_stmt_mentions_ex(st->u.for_.body, name, excl);
    case ND_MATCH:
        if (oin_mentions_ex(st->u.match_.scrutinee, name, excl)) return true;
        for (usize i = 0; i < ALEN(st->u.match_.arms); i++)
            if (oin_stmt_mentions_ex(st->u.match_.arms[i], name, excl))
                return true;
        return false;
    case ND_ARM:
        return oin_mentions_ex(st->u.arm.guard, name, excl)
               || oin_stmt_mentions_ex(st->u.arm.body, name, excl);
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            if (oin_stmt_mentions_ex(st->u.block.stmts[i], name, excl))
                return true;
        return oin_mentions_ex(st->u.block.tail, name, excl);
    case ND_UNSAFE:
        return oin_stmt_mentions_ex(st->u.expr1, name, excl);
    case ND_CLOSURE:
        return oin_stmt_mentions_ex(st->u.fn.body, name, excl);
    default:
        return false;
    }
}

static bool oin_stmt_mentions(Node *st, Sym name) {
    return oin_stmt_mentions_ex(st, name, NULL);
}

// try the freeze at a demand site: e is the operand whose side is
// the open binding, want is the demanded integer type. 0 = frozen
// (the caller swallows its refusal and re-checks); 1 = blocked
// (the ordinary refusal stands); 2 = REFUSED (the negated/fit law
// already spoke — the caller suppresses its own mismatch text so
// both compilers show exactly the one refusal)
#define OIN_FROZEN 0
#define OIN_BLOCKED 1
#define OIN_REFUSED 2

int oin_try_freeze2(Ck *c, Node *e, Ty *want) {
    if (c->oin_depth == 0 || !oin_int_ty(want)) return OIN_BLOCKED;
    if (c->in_oin) return OIN_BLOCKED;
    if (!e || e->kind != ND_PATH || ALEN(e->u.path.segs) != 1)
        return OIN_BLOCKED;
    Sem *r = sem_of(e);
    if (!r || !r->local || !r->loc || !r->loc->open_lit || !r->loc->let)
        return OIN_BLOCKED;
    Local *loc = r->loc;
    Node *let = loc->let;
    // the current statement must live in a frame of the chain —
    // cur_blk_i == cur_blk_n is the TAIL position (one past the
    // last statement; a unit body's trailing while rides it; a
    // zero-statement block's tail rides an empty stmts array —
    // cur_blk NULL with a frame on the chain is that legal seat)
    if (c->oin_depth == 0 || c->cur_blk_i > c->cur_blk_n) return OIN_BLOCKED;
    // 11a-r2's nested-demand reach: the let may sit in ANY frame
    // of the chain (the top first — the same-block case); the
    // prior-mention scan then covers every frame between
    usize top = c->oin_depth;
    usize let_frame = top, let_idx = 0;
    bool found = false;
    for (usize f = top; f-- > 0; ) {
        for (usize i = 0; i < c->oin_chain[f].n; i++)
            if (c->oin_chain[f].stmts[i] == let) {
                let_frame = f;
                let_idx = i;
                found = true;
                break;
            }
        if (found) break;
    }
    if (!found || let_idx > c->oin_chain[let_frame].i) return OIN_BLOCKED;
    // a PRIOR mention blocks the freeze (that site already typed
    // the binding at the default width) — the current statement
    // is the demand site itself and always mentions the name.
    // Through the chain: each frame's statements before the one
    // whose nested block descends, plus that statement's own
    // pre-parts (the while's cond, the if's earlier arms) with
    // the demand's own child subtree excluded
    for (usize f = let_frame; f < top; f++) {
        OinFrame *fr = &c->oin_chain[f];
        usize start = (f == let_frame) ? let_idx + 1 : 0;
        for (usize k = start; k < fr->i; k++)
            if (oin_stmt_mentions(fr->stmts[k], loc->name))
                return OIN_BLOCKED;
        if (f + 1 < top) {
            if (fr->i < fr->n) {
                if (oin_stmt_mentions_ex(fr->stmts[fr->i], loc->name,
                                         c->oin_chain[f + 1].blk))
                    return OIN_BLOCKED;
            } else if (fr->blk->u.block.tail
                       && oin_mentions_ex(fr->blk->u.block.tail,
                                          loc->name,
                                          c->oin_chain[f + 1].blk)) {
                // the frame sits one past its last statement: the
                // child frame hangs from the TAIL EXPRESSION, and
                // the tail's own pre-parts — everything but the
                // child — are the scan (a statement fetch at
                // i == n would walk off the array)
                return OIN_BLOCKED;
            }
        }
    }
    bool neg = false;
    if (!oin_open_init(let->u.let_.init, &neg)) return OIN_BLOCKED;
    if (neg && oin_unsigned(want)) {
        diag_err(let->span, "a negated literal cannot be '%s'",
                 ty_fmt(want));
        return OIN_REFUSED;
    }
    u64 iv = let->u.let_.init->kind == ND_INT
             ? let->u.let_.init->u.lit.ival
             : let->u.let_.init->u.unary.opnd->u.lit.ival;
    if (!oin_fits(iv, want)) {
        diag_err(let->span, "integer literal %llu does not fit '%s'",
                 (unsigned long long)iv, ty_fmt(want));
        return OIN_REFUSED;
    }
    // freeze: the local, the let's own sem, and the operand's sem
    loc->ty = want;
    loc->open_lit = false;
    sem_of(let)->ty = want;
    sem_of(e)->ty = want;
    return OIN_FROZEN;
}

// the demand-site entry for the bin operator's same-type law:
// check both directions (an open binding on either side adopts
// the other's integer type). Same tri-state as oin_try_freeze2
int oin_bin_freeze2(Ck *c, Node *l, Node *r, Ty *lt, Ty *rt) {
    int a = oin_try_freeze2(c, l, rt);
    if (a != OIN_BLOCKED) return a;
    return oin_try_freeze2(c, r, lt);
}

// the compatibility bool forms
bool oin_try_freeze(Ck *c, Node *e, Ty *want) {
    return oin_try_freeze2(c, e, want) == OIN_FROZEN;
}

bool oin_bin_freeze(Ck *c, Node *l, Node *r, Ty *lt, Ty *rt) {
    return oin_bin_freeze2(c, l, r, lt, rt) == OIN_FROZEN;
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
        // W.D7b lint: string '+=' allocates a fresh string each
        // append — quadratic growth; a buffer accumulator is the
        // hot path (spec advice)
        if (!s->u.assign.plain && s->u.assign.op == OP_ADD
            && lt->kind == TY_STRING) {
            diag_warn(s->span, "string '+=' allocates each append "
                      "(quadratic growth); a buffer accumulator is "
                      "the hot path");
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
        // W.R5 cut 2: a `i < len(s)` guard proves `s[i]` for the
        // iteration prefix before any write to i or rebinding of
        // s — mark what proves, leave everything else checked.
        // The signed (cast) form proves nothing HERE — cut 3's
        // block-level pass owns it (the sign induction needs the
        // anchor and the write region of the enclosing block)
        {
            GuardPair gp;
            if (guard_pair_of(s->u.loop_.cond, &gp) && !gp.signed_form) {
                Sym *written = NULL;
                mark_guarded_stmts(s->u.loop_.body, &gp, 1, &written);
            }
        }
        ck_stmt(c, s->u.loop_.body);
        return;
    }
    case ND_LOOP:
        ck_stmt(c, s->u.loop_.body);
        return;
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
        return any ? true : (!n->u.label.id || sym_eq(n->u.label, target));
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

static void collect_labels_walk(Node *n, Sym **labels);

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
        cf.labels = saved->labels;
        cf.closure = fn;
    } else {
        c->cur->labels = NULL;
        collect_labels_walk(fn->u.fn.body, &c->cur->labels);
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
    if (n->kind == ND_FOR) {
        if (n->u.for_.label.id) APUSH(*labels, n->u.for_.label);
        collect_labels_walk(n->u.for_.body, labels);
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
static Sym *binder_set(Node *p) {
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

static void check_binder_laws(Ck *c, Node *p) {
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
    bool ok = (got == v->form)
              || (got == 3 && v->form == 0)   // `A()` tolerated once? NO — refuse
              || false;
    if (got == 3) ok = false;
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
static bool pattern_is_irrefutable_tuple(Ck *c, Node *p);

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

static bool pattern_is_irrefutable_tuple(Ck *c, Node *p) {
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
Ty *ck_subst_ret(Ck *c, Node *fn, Ty *ret, Node *at, Ty *want) {
    if (!ALEN(fn->u.fn.gparams)) return ret;
    // recover the bindings by unifying the template params against
    // the recorded argument types at this site
    Subst *subs = ck_tvar_subst(c, fn->u.fn.gparams);
    if (at->kind == ND_METHOD && ALEN(fn->u.fn.params)) {
        // the receiver carries the owner's bindings — an arity-zero
        // method like Option.get binds T through the receiver alone
        Ty *w0 = ck_subst_ty(c, fn->u.fn.params[0].ty, subs);
        Sem *rs = sem_of(at->u.method.recv);
        if (w0 && rs && rs->ty) ck_unify(w0, rs->ty, &subs);
    }
    Node **args = at->kind == ND_CALL ? at->u.call.args : at->u.method.args;
    usize skip = at->kind == ND_METHOD ? 1 : 0;   // the receiver param
    for (usize a = 0; a < ALEN(args); a++) {
        if (a + skip >= ALEN(fn->u.fn.params)) break;
        Ty *pa = ck_subst_ty(c, fn->u.fn.params[a + skip].ty, subs);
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
        Ty *r2 = ck_subst_ty(c, ret, subs);
        if (r2) ck_unify(r2, want, &subs);
    }
    return ck_subst_ty(c, ret, subs);
}


// the args/elem walk for BODY annotations: rewrite nullary gparam
// names into tvars (the 'T' vs 'T' trap's own law) but DO NOT
// diagnose the named aggregates — the body walker's plain lookup
// lacks the use closure (battery_inc's Vec[CmpSlot] let resolves
// through the decl pass's law, not here; the first recursion
// bailed on it)
static void normalize_tvar_arg(Ck *c, Ty *t) {
    if (!t) return;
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
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        if (!ts) {
            diag_err(at->span, "unknown type '%s'", ty_fmt(t));
            c->ok = false;
            return;
        }
        // the args/elem walk REWRITES gparams only (Vec[weak[T]]'s
        // T is inside two wrappers — the old pass-through never
        // reached it); their aggregate resolution stays the decl
        // pass's own law
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            normalize_tvar_arg(c, t->u.app.args[i]);
        return;
    }
    if (t->kind == TY_SLICE || t->kind == TY_WEAK) {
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
