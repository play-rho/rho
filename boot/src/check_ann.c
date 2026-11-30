// check_ann.c — the annotation laws (carved from check.c at the
// family seam, the check2_mono.c pattern): annotation validation
// (every named type resolves, a generic context's own tvars
// included), the Self-context law, the dyn/coerce law seats, the
// pin walk (2b), and the module-level annotation walk they serve.

#include "check_i.h"

// Annotation validation: every named type resolves (a generic
// context's own type variables included); Self is legal only in
// trait/impl contexts.
static GParam *g_tvars_for;   // the decl's own generic parameters
// W.0.4.0 §30.2 (2b): the seat whose pin is being walked — the
// unknown-name refusal names the seat (a pin's right side is
// checked as an annotation over the impl's visible names)
static Sym g_seat_pin;

static bool is_tvar(Sym name) {
    for (usize i = 0; i < ALEN(g_tvars_for); i++)
        if (sym_eq(g_tvars_for[i].name, name)) return true;
    return false;
}

// ---- D1's check cut, the front half (§32.1/§32.2) ------------------------
// The dyn annotation's own laws, run before the check-cut refusal:
// a law violation names its law; a well-formed dyn keeps the cut's
// refusal. FIRST-REFUSAL WINS (the self twin's bail law — the diag
// fixtures pin one text per row)

// does the signature mention TY_SELF anywhere (§32.2 row 2)?
static bool ty_mentions_self(Ty *t) {
    if (!t) return false;
    if (t->kind == TY_SELF) return true;
    switch (t->kind) {
    case TY_APP:
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            if (ty_mentions_self(t->u.app.args[i])) return true;
        return false;
    case TY_SLICE: case TY_WEAK: case TY_PTR:
    case TY_ARRAY:
        return ty_mentions_self(t->u.elem)
               || (t->kind == TY_ARRAY
                   && ty_mentions_self(t->u.array.elem));
    case TY_TUPLE:
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (ty_mentions_self(t->u.tuple.elems[i])) return true;
        return false;
    case TY_FN:
        for (usize i = 0; i < ALEN(t->u.fn.params); i++)
            if (ty_mentions_self(t->u.fn.params[i])) return true;
        return ty_mentions_self(t->u.fn.ret);
    default:
        return false;
    }
}

void ck_dyn_laws_pub(Ck *c, Node *at, Ty *t) {
    (void)at;
    Sym tname = t->u.dyn_.trait_;
    const char *tn = sym_str(tname);
    // §32.2 row 5: the operator traits are never dyn-able — the
    // check fires before the resolution (the law names the class,
    // not the trait's visibility)
    static const char *g_dyn_ops[] = {
        "Eq", "Ord", "Hash", "Show", "Debug",
        "Clone", "Default", "Drop",
    };
    for (usize i = 0; i < sizeof g_dyn_ops / sizeof g_dyn_ops[0]; i++)
        if (sym_eq(tname, intern(g_dyn_ops[i]))) {
            diag_err(at->span,
                     "'dyn %s': the operator-trait law — operator "
                     "traits route by operator syntax against static "
                     "types; a dyn lane would fork that routing "
                     "(type-system §32.2)", tn);
            c->ok = false;
            return;
        }
    // §32.1: the dyn names a visible trait
    TypeSym *ts = ck_lookup_type(c, c->cur_mod, tname);
    if (!ts || ts->decl->kind != ND_TRAIT) {
        diag_err(at->span,
                 "'dyn %s': the dyn names a visible trait "
                 "(type-system §32.1)", tn);
        c->ok = false;
        return;
    }
    Node *tr = ts->decl;
    // §32.1's bracket law: the pins name the trait's seats exactly
    DynPin *pins = t->u.dyn_.pins;
    usize npins = pins ? ALEN(pins) : 0;
    usize nseats = 0;
    for (usize i = 0; i < ALEN(tr->u.trait_.members); i++)
        if (tr->u.trait_.members[i]->kind == ND_TYPE_SEAT) nseats++;
    if (nseats == 0 && npins > 0) {
        diag_err(at->span,
                 "'dyn %s': trait '%s' declares no seats; the dyn "
                 "bracket is the seat-pin syntax (type-system §32.1)",
                 tn, tn);
        c->ok = false;
        return;
    }
    // unknown pins refuse by name
    for (usize i = 0; i < npins; i++) {
        bool known = false;
        for (usize m = 0; m < ALEN(tr->u.trait_.members); m++)
            if (tr->u.trait_.members[m]->kind == ND_TYPE_SEAT
                && sym_eq(tr->u.trait_.members[m]->u.fn.name,
                          pins[i].name)) { known = true; break; }
        if (!known) {
            diag_err(at->span,
                     "'dyn %s': '%s' does not name a seat of trait "
                     "'%s' (type-system §32.1)", tn,
                     sym_str(pins[i].name), tn);
            c->ok = false;
            return;
        }
    }
    // every seat pinned (§32.1: one rule, no exceptions)
    for (usize m = 0; m < ALEN(tr->u.trait_.members); m++) {
        Node *mem = tr->u.trait_.members[m];
        if (mem->kind != ND_TYPE_SEAT) continue;
        bool pinned = false;
        for (usize i = 0; i < npins; i++)
            if (sym_eq(pins[i].name, mem->u.fn.name)) { pinned = true; break; }
        if (!pinned) {
            diag_err(at->span,
                     "'dyn %s': seat '%s' of trait '%s' is not pinned "
                     "in the bracket (type-system §32.1)", tn,
                     sym_str(mem->u.fn.name), tn);
            c->ok = false;
            return;
        }
    }
    // §32.2's object-safety walk (rows 1-3; the seats ride the
    // bracket law above)
    for (usize m = 0; m < ALEN(tr->u.trait_.members); m++) {
        Node *mem = tr->u.trait_.members[m];
        if (mem->kind != ND_FN) continue;
        const char *mn = sym_str(mem->u.fn.name);
        bool has_self = ALEN(mem->u.fn.params) > 0
                        && sym_eq(mem->u.fn.params[0].name,
                                  intern("self"));
        if (!has_self) {
            diag_err(mem->span,
                     "trait '%s' is not dyn-able: method '%s' has no "
                     "self receiver — the object crosses as a "
                     "reference (type-system §32.2)", tn, mn);
            c->ok = false;
            return;
        }
        bool self_sig = ty_mentions_self(mem->u.fn.ret);
        for (usize p = 1; p < ALEN(mem->u.fn.params); p++)
            if (ty_mentions_self(mem->u.fn.params[p].ty))
                self_sig = true;
        if (self_sig) {
            diag_err(mem->span,
                     "trait '%s' is not dyn-able: method '%s' "
                     "carries 'Self' in its signature — the dyn "
                     "call site knows the trait, not the concrete "
                     "type (type-system §32.2)", tn, mn);
            c->ok = false;
            return;
        }
        if (mem->u.fn.gparams && ALEN(mem->u.fn.gparams) > 0) {
            diag_err(mem->span,
                     "trait '%s' is not dyn-able: method '%s' takes "
                     "type parameters — static-instantiation machinery "
                     "a dyn call cannot mint (type-system §32.2)",
                     tn, mn);
            c->ok = false;
            return;
        }
    }
}

// D1 §32.1: the annotation-driven pair coercion — a dyn pin
// takes a CONCRETE initializer with a visible impl of the trait
// (the check seats the local at the dyn type; the pair's
// materialization rides the emit cut). Returns true when the
// site is handled (coerced silently, or refused by name)
bool ck_dyn_coerce(Ck *c, Span at, Ty *ann, Ty *t) {
    TypeSym *ts = ck_lookup_type(c, c->cur_mod, ann->u.dyn_.trait_);
    Node *tr = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
    if (t->kind == TY_APP && tr && ck_impl_visible(c, tr, t, c->cur_mod)) {
        const char *dkey = arena_sprintf(g_ar, "%p@%s",
                                         (void *)tr, ty_fmt(t));
        if (!c->dyn_pairs) c->dyn_pairs = map_new();
        if (!map_get(c->dyn_pairs, dkey)) {
            map_put(c->dyn_pairs, dkey, (void *)tr);
            DynPairRec *r = arena_alloc(g_ar, sizeof *r, 8);
            r->trait = tr;
            r->target = t;
            APUSH(c->dyn_pair_list, r);
        }
        return true;
    }
    diag_err(at,
             "'%s': the dyn coercion needs a concrete type with a "
             "visible impl of the trait, got '%s' (type-system §32.1)",
             ty_fmt(ann), ty_fmt(t));
    c->ok = false;
    return true;
}

static void check_annotation(Ck *c, Node *at, Ty *t) {
    if (!t) return;
    if (t->kind == TY_PAREN) {
        // W.R19 B2: the authored grouping unwraps IN PLACE — the
        // semantic world never sees it (the printers read the
        // parse's own shape); re-dispatch on the inner type
        Ty *inner = t->u.elem;
        *t = *inner;
        check_annotation(c, at, t);
        return;
    }
    if (t->kind == TY_DYN) {
        // D1's check cut (the coercion slice, 2026-11-12): the
        // DECLARATION seats (params, returns, fields, seats) keep
        // a named refusal — the let-site coercion and the dyn
        // method typing landed on the BODY side; the declaration
        // surface rides the emit cut with the vtable pair
        ck_dyn_laws_pub(c, at, t);
        diag_err(at->span,
                 "'%s': a dyn in a declaration seat rides the D1 "
                 "emit cut (type-system §32)",
                 ty_fmt(t));
        c->ok = false;
        return;
    }
    if (t->kind == TY_APP) {
        if (is_tvar(t->u.app.name)) {
            // normalize: the template's own variable becomes a real
            // tvar node IN PLACE. The raw parse leaves the nullary
            // path ('Vec[T]' keeps T as TY_APP), and ty_eq against
            // the signature's TY_VAR fails render-identically —
            // `let y: T = v;` in a generic body refused with
            // "'T' but the initializer has type 'T'", and every
            // var-nested annotation (Vec[weak[T]]) with it. The
            // known 'T' vs 'T' trap, closed at its root
            *t = *ty_var(t->u.app.name);
            return;
        }
        // A6: the module-level alias expands IN PLACE — every type
        // position resolves through it. The right side was checked
        // at its own declaration (stamps and targs baked in its
        // home scope), so the copy carries the home's resolution —
        // a consumer's shadowing name never splits it (the paystamp
        // law's own class)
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
                return;
            }
        }
        TypeSym *ts = NULL;
        // W.R19 A5: the qualified form — 'mod.Type[args]' names a
        // type through a module binding (syntax §4.4: the alias is
        // the short form of a qualified path; §3's app rule lets
        // arguments follow the whole path). The parse mints the
        // dotted path as one App name; the first segments walk this
        // scope's module bindings, the leaf resolves in the bound
        // module's scope
        const char *qn = t->u.app.name.id ? sym_str(t->u.app.name) : "";
        if (qn[0] && strchr(qn, '.')) {
            ts = ck_resolve_qualified_type(c, at, c->cur_mod, t->u.app.name, t);
            if (!ts) {
                c->ok = false;
                return;
            }
        } else {
            ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
            if (!ts) {
                if (g_seat_pin.id)   // 2b: the pin's refusal names its seat
                    diag_err(at->span, "the pin of seat '%s' names the "
                             "unknown type '%s'", sym_str(g_seat_pin),
                             ty_fmt(t));
                else
                    diag_err(at->span, "unknown type '%s'", ty_fmt(t));
                c->ok = false;
                return;
            }
        }
        // arity: type arguments match the declaration's parameters
        GParam *gps = ts->decl->kind == ND_STRUCT ? ts->decl->u.struct_.gparams
                    : ts->decl->kind == ND_ENUM ? ts->decl->u.enum_.gparams
                    : NULL;
        // stamp the resolved decl: the annotation's named types keep
        // their binding when the Ty crosses a module boundary inside
        // a signature (a consumer that never imported the name still
        // reads the payload's fields — name re-lookup in ITS scope
        // would fail; ty_eq never reads decl). The qualified form's
        // leaf name replaces the dotted path by the same law — the
        // resolved world carries the leaf, the source printer keeps
        // the authored spelling
        t->u.app.decl = ts->decl;
        if (qn[0] && strchr(qn, '.')) {
            Sym leaf = intern(strrchr(qn, '.') + 1);
            t->u.app.name = leaf;
        }
        if (gps) {
            usize want = ALEN(gps), got = ALEN(t->u.app.args);
            if (want != got) {
                diag_err(at->span, "'%s' takes %zu type argument(s), got %zu",
                         sym_str(t->u.app.name), want, got);
                c->ok = false;
            }
        }
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            check_annotation(c, at, t->u.app.args[i]);
        return;
    }
    if (t->kind == TY_SLICE || t->kind == TY_WEAK) {
        if (t->u.elem && t->u.elem->kind == TY_V128 && t->kind == TY_SLICE) {
            // W.0.2.3j §19.1: a register value — bindings, params,
            // results only in this cut
            diag_err(at->span, "v128 is a register value: bindings, "
                     "parameters, results — never a slice element "
                     "(the layout wave)");
            c->ok = false;
            return;
        }
        check_annotation(c, at, t->u.elem);
        return;
    }
    if (t->kind == TY_TUPLE) {
        // W.0.2.3j: tuple lanes refuse the register value (16-byte
        // lane alignment rides the layout wave)
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            if (t->u.tuple.elems[i]->kind == TY_V128) {
                diag_err(at->span, "v128 is a register value: bindings, "
                         "parameters, results — never a tuple lane "
                         "(the layout wave)");
                c->ok = false;
                return;
            }
        }
        return;
    }
    if (t->kind == TY_SHARED || t->kind == TY_ATOMIC) {
        // W.0.2.3h §27: the element laws — Shared wraps a struct
        // reference; Atomic holds one integer or bool (Managed
        // values never sit in the slot; Shared is the shared form)
        if (t->kind == TY_SHARED) c->saw_shared = true;
        check_annotation(c, at, t->u.elem);
        if (!t->u.elem) return;
        if (t->kind == TY_ATOMIC) {
            Ty *el = t->u.elem;
            bool scalar = el->kind == TY_BOOL || ty_is_int(el);
            if (!scalar) {
                diag_err(at->span, "Atomic[%s] holds one integer or "
                         "bool (type-system §27-2); a managed value "
                         "rides Shared", ty_fmt(el));
                c->ok = false;
            }
        } else {
            Ty *el = t->u.elem;
            bool ref = el->kind == TY_APP && el->u.app.name.id;
            if (ref) {
                TypeSym *ts = ck_lookup_type(c, c->cur_mod,
                                             el->u.app.name);
                ref = ts && ts->decl->kind == ND_STRUCT;
            }
            if (!ref) {
                diag_err(at->span, "Shared[%s] wraps a struct "
                         "reference (type-system §27-1)", ty_fmt(el));
                c->ok = false;
            }
        }
        return;
    }
    if (t->kind == TY_ARRAY) {
        // W.0.2.3c: weak and fn elements refuse (the enum-payload
        // law, the tuple's twin); the early lane cap catches the
        // huge arities before any sizing work
        Ty *el = t->u.array.elem;
        if (el && (el->kind == TY_WEAK || el->kind == TY_FN)) {
            diag_err(at->span, "array '%s': weak and fn elements "
                     "ride the weak-views wave", ty_fmt(t));
            c->ok = false;
            return;
        }
        if (el && el->kind == TY_V128) {
            // W.0.2.3j §19.1: 16-byte lane alignment rides the
            // layout wave
            diag_err(at->span, "v128 is a register value: bindings, "
                     "parameters, results — never an array row "
                     "(the layout wave)");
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
        check_annotation(c, at, el);
        return;
    }
    if (t->kind == TY_FN) {
        // D2-LNX cut 5: the variadic marker rides the extern "C"
        // annotation alone (that decl walk is the one accepting
        // seat — the extern's annotation never routes here);
        // every fn-type seat this walk serves refuses it by name
        // (self's ty_validate_pin twin)
        for (usize i = 0; i < ALEN(t->u.fn.params); i++) {
            if (t->u.fn.params[i]->kind == TY_VARIAD) {
                diag_err(at->span, "the variadic tail '...' rides the "
                         "extern \"C\" annotation alone (the C lane's "
                         "LAST parameter, one named parameter before "
                         "it — D2-LNX cut 5)");
                c->ok = false;
                return;
            }
        }
        for (usize i = 0; i < ALEN(t->u.fn.params); i++)
            check_annotation(c, at, t->u.fn.params[i]);
        check_annotation(c, at, t->u.fn.ret);
        return;
    }
    if (t->kind == TY_SELF) {
        // legal inside trait members and impl methods only
        if (!c->in_decl_self) {
            diag_err(at->span, "'Self' is legal only in trait and impl context");
            c->ok = false;
        }
        return;
    }
    if (t->kind == TY_PROJ) {
        // W.0.4.0 §30.3 (2c): the projection validates against the
        // BASE's bounds — the base must be a generic parameter of
        // the enclosing declaration, and some bound trait must
        // declare the seat; the projection itself stays symbolic
        // (it satisfies nothing, and the mint substitutes it at
        // instantiation). The satisfying bound's trait is stamped
        // onto the node for the mint
        GParam *gp = NULL;
        // 2d: the Self base rides a trait member's own signature
        // (Item = Self.Item there); legal exactly in the
        // trait/impl context, no gparam consult
        bool self_base = t->u.proj.base.id
                         && sym_eq(t->u.proj.base, intern("Self"));
        if (self_base && !c->in_decl_self) {
            diag_err(at->span, "'Self.%s' is legal only in trait and "
                     "impl context", sym_str(t->u.proj.seat));
            c->ok = false;
            return;
        }
        if (!self_base)
            for (usize i = 0; i < ALEN(g_tvars_for); i++)
                if (sym_eq(g_tvars_for[i].name, t->u.proj.base)) gp = &g_tvars_for[i];
        if (!gp && !self_base) {
            // W.R19 A5: 'mod.Type' — the same spelling the
            // projection rides, decided by the scope: the base may
            // be a MODULE binding (syntax §4.4 — the alias is the
            // short form of a qualified path), and the seat then
            // names a type of the bound module. The gparam consult
            // runs first (a gparam shadows an import), so only a
            // true miss reaches here
            Binding *mb = t->u.proj.base.id
                ? map_get(c->cur_mod->imports, sym_str(t->u.proj.base))
                : NULL;
            if (mb && mb->kind == BIND_MODULE && mb->m) {
                // the leaf: a PUB type item of the bound module
                // (the loaded items map — the qualified twin of the
                // item-import binding)
                Node *qit = map_get(mb->m->items, sym_str(t->u.proj.seat));
                TypeSym qview;
                memset(&qview, 0, sizeof qview);
                TypeSym *qts = NULL;
                if (qit && qit->pub && (qit->kind == ND_STRUCT
                                        || qit->kind == ND_ENUM
                                        || qit->kind == ND_TRAIT)) {
                    qview.decl = qit;
                    qview.home = mb->m;
                    qts = &qview;
                }
                if (qts) {
                    // the in-place rewrite (the alias expansion's
                    // own law): the semantic world carries the
                    // resolved leaf; the source printer keeps the
                    // authored 'mod.Type' spelling
                    Ty **noargs = NULL;
                    Ty *app = ty_app(t->u.proj.seat, noargs);
                    app->u.app.decl = qts->decl;
                    *t = *app;
                    check_annotation(c, at, t);
                    return;
                }
            }
            diag_err(at->span, "'%s.%s' is not a projection: '%s' is "
                     "not a generic parameter of this declaration",
                     sym_str(t->u.proj.base), sym_str(t->u.proj.seat),
                     sym_str(t->u.proj.base));
            c->ok = false;
            return;
        }
        Node *btrait = NULL;
        if (self_base) {
            // the rewrite stamped the owning trait at the parse of
            // the member's signature; trust it (the rewrite IS the
            // declaration's own resolution)
            if (t->u.proj.decl && t->u.proj.decl->kind == ND_TRAIT)
                return;
            diag_err(at->span, "'Self.%s' names no seat of this trait",
                     sym_str(t->u.proj.seat));
            c->ok = false;
            return;
        }
        for (usize b = 0; b < ALEN(gp->bounds); b++) {
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, gp->bounds[b]);
            Node *tr = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
            if (!tr) continue;
            for (usize m = 0; m < ALEN(tr->u.trait_.members); m++)
                if (tr->u.trait_.members[m]->kind == ND_TYPE_SEAT
                    && sym_eq(tr->u.trait_.members[m]->u.fn.name,
                              t->u.proj.seat))
                    btrait = tr;
        }
        if (!btrait) {
            diag_err(at->span, "'%s' is not bounded by a trait "
                     "declaring the seat '%s'",
                     sym_str(t->u.proj.base), sym_str(t->u.proj.seat));
            c->ok = false;
            return;
        }
        t->u.proj.trait_ = btrait->u.trait_.name;
        t->u.proj.decl = btrait;
        return;
    }
}

// W.0.4.0 §30.2 (2b): validate a seat pin's type expression as an
// ordinary annotation — the impl's own generics are the tvar
// context, Self is legal (it is the impl's target), and the
// unknown-name refusal names the seat
void ck_walk_pin_annotation(Ck *c, Node *pin, GParam *gps) {
    Sym saved_seat = g_seat_pin;
    GParam *saved_gps = g_tvars_for;
    bool saved_self = c->in_decl_self;
    g_seat_pin = pin->u.fn.name;
    g_tvars_for = gps;
    c->in_decl_self = true;
    check_annotation(c, pin, pin->u.fn.ret);
    g_seat_pin = saved_seat;
    g_tvars_for = saved_gps;
    c->in_decl_self = saved_self;
}

// W.0.4.0 §30.5 (2d): inside the trait's own members a BARE
// identifier naming a declared seat is the projection Self.Seat —
// the member's signature sees the satisfying impl's pin (the
// shape compare resolves it at the target; the desugar reads the
// impl's own concrete method). In place: the member nodes are the
// tables' nodes, so the rewrite lands everywhere at once
void check_module_annotations(Ck *c, Module *m) {
    c->cur_mod = m;
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        switch (d->kind) {
        case ND_FN:
            // implicit owner-generics (B7.5) + method-level type
            // parameters (W.0.2.3a): a method on a generic owner
            // carries the owner's parameters FIRST, its own
            // appended — grafted before the signature resolves so
            // both sets of variables name the method's tvars; a
            // method's own parameter may not shadow the owner's
            // (the owner's names are reserved on its methods).
            // The bare receiver takes the owner instance over the
            // OWNER's variables only (never the method's own)
            if (d->u.fn.owner.id) {
                TypeSym *ots = ck_lookup_type(c, m, d->u.fn.owner);
                GParam *ogps = ots && ots->decl->kind == ND_STRUCT
                               ? ots->decl->u.struct_.gparams
                               : ots && ots->decl->kind == ND_ENUM
                               ? ots->decl->u.enum_.gparams : NULL;
                if (ogps && ALEN(ogps)) {
                    for (usize g = 0; g < ALEN(ogps); g++) {
                        for (usize h = 0; h < ALEN(d->u.fn.gparams); h++) {
                            if (sym_eq(ogps[g].name,
                                       d->u.fn.gparams[h].name)) {
                                diag_err(d->span,
                                         "the method's type parameter "
                                         "'%s' shadows the owner's",
                                         sym_str(ogps[g].name));
                                c->ok = false;
                            }
                        }
                    }
                    // the owner's parameters ride FIRST (the
                    // instantiation order: owner args then own)
                    GParam *merged = NULL;
                    for (usize g = 0; g < ALEN(ogps); g++)
                        APUSH(merged, ogps[g]);
                    for (usize h = 0; h < ALEN(d->u.fn.gparams); h++)
                        APUSH(merged, d->u.fn.gparams[h]);
                    d->u.fn.gparams = merged;
                    if (ALEN(d->u.fn.params)
                        && sym_eq(d->u.fn.params[0].name, intern("self"))
                        && !d->u.fn.params[0].ty) {
                        Ty **args = NULL;
                        for (usize g = 0; g < ALEN(ogps); g++) {
                            Ty *tv = ty_app(ogps[g].name, NULL);
                            APUSH(args, tv);
                        }
                        d->u.fn.params[0].ty =
                            ty_app(d->u.fn.owner, args);
                    }
                }
            }
            g_tvars_for = d->u.fn.gparams;
            for (usize p = 0; p < ALEN(d->u.fn.params); p++)
                check_annotation(c, d, d->u.fn.params[p].ty);
            check_annotation(c, d, d->u.fn.ret);
            g_tvars_for = NULL;
            break;
        case ND_TRAIT: {
            // A1 (type-system §4): the supertrait set validates at
            // the declaration — every super resolves to a NULLARY
            // trait, and the set is acyclic (a cycle refuses here,
            // so every later supers walk terminates; the depth caps
            // in those walks are defensive only)
            for (usize s = 0; s < ALEN(d->u.trait_.supers); s++) {
                TypeSym *ts = ck_lookup_type(c, c->cur_mod,
                                              d->u.trait_.supers[s]);
                Node *sup = ts && ts->decl->kind == ND_TRAIT
                              ? ts->decl : NULL;
                if (!sup) {
                    diag_err(d->span, "supertrait '%s' of '%s' is not "
                             "a trait", sym_str(d->u.trait_.supers[s]),
                             sym_str(d->u.trait_.name));
                    c->ok = false;
                    continue;
                }
                if (ALEN(sup->u.trait_.gparams)) {
                    diag_err(d->span, "supertrait '%s' carries type "
                             "parameters — a parameterized supertrait "
                             "is not supported in 0.4.0",
                             sym_str(d->u.trait_.supers[s]));
                    c->ok = false;
                    continue;
                }
                if (ck_trait_reaches(c, sup, d->u.trait_.name, 0)) {
                    diag_err(d->span, "trait '%s' has a cyclic "
                             "supertrait set",
                             sym_str(d->u.trait_.name));
                    c->ok = false;
                }
            }
            // W.0.2.3i: member signatures reference the TRAIT's own
            // parameters (`trait It[T] { fn next(mut self) ->
            // Option[T] }`) — the tvar context the fn/struct arms
            // establish for their own declarations
            g_tvars_for = d->u.trait_.gparams;
            c->in_decl_self = true;
            for (usize mm = 0; mm < ALEN(d->u.trait_.members); mm++) {
                Node *member = d->u.trait_.members[mm];
                if (member->kind == ND_TYPE_SEAT) continue;   // 2a: a seat declares no signature
                // 2d: bare seat idents become Self-projections first
                for (usize pp = 0; pp < ALEN(member->u.fn.params); pp++)
                    rewrite_seats(c, d, member->u.fn.params[pp].ty);
                rewrite_seats(c, d, member->u.fn.ret);
                for (usize pp = 0; pp < ALEN(member->u.fn.params); pp++)
                    check_annotation(c, d, member->u.fn.params[pp].ty);
                check_annotation(c, d, member->u.fn.ret);
            }
            c->in_decl_self = false;
            g_tvars_for = NULL;
            break;
        }
        case ND_STRUCT:
            g_tvars_for = d->u.struct_.gparams;
            for (usize f = 0; f < ALEN(d->u.struct_.fields); f++) {
                if (d->u.struct_.fields[f].ty
                    && d->u.struct_.fields[f].ty->kind == TY_V128) {
                    // W.0.2.3j §19.1: 16-byte field alignment rides
                    // the layout wave
                    diag_err(d->span, "v128 is a register value: "
                             "bindings, parameters, results — never "
                             "a struct field (the layout wave)");
                    c->ok = false;
                }
                check_annotation(c, d, d->u.struct_.fields[f].ty);
            }
            g_tvars_for = NULL;
            // W.0.4.0 §31 (3a): the repr(C) field law + the boundary
            // layout row — the annotations have resolved (the app
            // decl stamps ride the fields' own types)
            if (d->repr_c) ck_repr_c_law(c, d);
            break;
        case ND_ENUM:
            g_tvars_for = d->u.enum_.gparams;
            for (usize v = 0; v < ALEN(d->u.enum_.variants); v++) {
                VariantDef *vd = &d->u.enum_.variants[v];
                for (usize k = 0; k < ALEN(vd->tuple_tys); k++)
                    check_annotation(c, d, vd->tuple_tys[k]);
                for (usize k = 0; k < ALEN(vd->fields); k++)
                    check_annotation(c, d, vd->fields[k].ty);
            }
            g_tvars_for = NULL;
            ck_enum_cycles(c, d);
            break;
        case ND_TYPE_SEAT: {
            // A6: the module-level alias — the right side validates
            // here (unknown names, arity, and the cycle law: the
            // chain must terminate; a revisit refuses with one
            // text). Emits nothing; every use expanded in place.
            if (!d->u.fn.ret) break;
            Ty *rhs = d->u.fn.ret;
            check_annotation(c, d, rhs);
            // the cycle walk: follow alias links by name; the
            // chain must leave the alias set
            for (int guard = 0; guard < 64; guard++) {
                if (rhs->kind != TY_APP) break;
                TypeSym *nxt = ck_lookup_type_raw(c, c->cur_mod,
                                                  rhs->u.app.name);
                if (!nxt || nxt->decl->kind != ND_TYPE_SEAT
                    || !nxt->decl->u.fn.ret) break;
                if (nxt->decl == d) {
                    diag_err(d->span, "a type alias chain must "
                             "terminate (cycle at '%s')",
                             sym_str(d->u.fn.name));
                    c->ok = false;
                    break;
                }
                if (sym_eq(nxt->decl->u.fn.name, d->u.fn.name)) {
                    diag_err(d->span, "a type alias chain must "
                             "terminate (cycle at '%s')",
                             sym_str(d->u.fn.name));
                    c->ok = false;
                    break;
                }
                rhs = nxt->decl->u.fn.ret;
            }
            break;
        }
        case ND_CONST: {
            // the let law's literal fit, mirrored on decls (defect
            // 90): a const's init was never checked, so a bare
            // out-of-range literal under a narrow annotation
            // compiled and EMITTED its raw value (52171 under
            // i16) while the fold read the wrapped reading — the
            // folded and runtime forms of one program diverged.
            // Non-literal inits keep the wrap law (127 + 1 folds
            // to -128 at i8, like the runtime binop wraps).
            Ty *kt = d->u.konst.ty;
            Node *init = d->u.konst.init;
            if (!kt || !ty_is_int(kt) || !init) break;
            bool neg = false;
            Node *lit = init;
            if (init->kind == ND_UNARY && init->u.unary.op == UN_NEG
                && init->u.unary.opnd
                && init->u.unary.opnd->kind == ND_INT) {
                neg = true;
                lit = init->u.unary.opnd;
            }
            if (lit->kind != ND_INT) break;
            if (!ck_int_fits(kt, lit->u.lit.ival, neg)) {
                diag_err(init->span, "integer literal %s%llu does not "
                         "fit '%s'", neg ? "-" : "",
                         (unsigned long long)lit->u.lit.ival, ty_fmt(kt));
                c->ok = false;
            }
            break;
        }
        case ND_EXTERN: {
            // the FFI whitelist (spec.md §1.6): a two-segment
            // extern is the real boundary — rho's by-value
            // aggregate (the tuple), fn values, and weak views
            // never cross. Kind-level here on the parsed
            // annotation (no resolution needed); the emitter's
            // lane walk is the multi-lane backstop (wide enums)
            if (!d->u.konst.ext_mod) break;   // one-segment stays inert
            // D2b (the C lane's first cut): module "C" is the
            // native FFI selector — its seats cross as C SCALARS
            // alone (the integer and float widths, bool, usize,
            // ptr[T], a payload-free enum; a #[repr(C)] struct
            // rides §31's by-value class at its own row). Managed
            // seats refuse by name: a rho_obj handle is never a C
            // shape (pass ptr + a length parameter)
            bool c_lane = strcmp(d->u.konst.ext_mod, "C") == 0;
            Ty *ft = d->u.konst.ty;
            // D2-LNX cut 5: the C variadic tail — the fn type's
            // LAST param may be `...` on the C lane alone (at
            // least one named param before it); every other seat
            // (non-C externs, a non-tail position) refuses by
            // name. self's twin law rides check/lib.rho
            bool va_tail = false;
            if (ft && ft->kind == TY_FN) {
                usize pn = ALEN(ft->u.fn.params);
                for (usize p = 0; p < pn; p++) {
                    if (ft->u.fn.params[p]->kind != TY_VARIAD) continue;
                    if (c_lane && p == pn - 1 && pn >= 2) {
                        va_tail = true;   // the lawful marker — walks skip it
                        continue;
                    }
                    diag_err(d->span, "the variadic tail '...' rides the "
                             "extern \"C\" annotation alone (the C lane's "
                             "LAST parameter, one named parameter before "
                             "it — D2-LNX cut 5)");
                    c->ok = false;
                }
            }
            usize named = ft && ft->kind == TY_FN
                          ? ALEN(ft->u.fn.params) - (va_tail ? 1 : 0)
                          : 0;
            if (c_lane && ft && ft->kind == TY_FN) {
                for (usize p = 0; p < named; p++) {
                    if (!ck_c_lane_seat(c, m, ft->u.fn.params[p])) {
                        diag_err(d->span, "extern \"C\" seats cross as C "
                                 "scalars (integers, floats, bool, ptr[T], a "
                                 "payload-free enum) — '%s' is managed; pass "
                                 "ptr[T] and a length parameter",
                                 ty_fmt(ft->u.fn.params[p]));
                        c->ok = false;
                    }
                }
                Ty *crt = ft->u.fn.ret;
                if (crt && crt->kind != TY_UNIT
                    && !ck_c_lane_seat(c, m, crt)) {
                    diag_err(d->span, "extern \"C\" seats cross as C "
                             "scalars (integers, floats, bool, ptr[T], a "
                             "payload-free enum) — '%s' is managed; return "
                             "a scalar or write through an out-pointer",
                             ty_fmt(crt));
                    c->ok = false;
                }
            }
            if (!ft || ft->kind != TY_FN) break;
            for (usize p = 0; p < named; p++) {
                Ty *pt = ft->u.fn.params[p];
                if (pt->kind == TY_TUPLE || pt->kind == TY_FN
                    || pt->kind == TY_WEAK || pt->kind == TY_SHARED
                    || pt->kind == TY_ATOMIC || pt->kind == TY_V128) {
                    diag_err(d->span, "the FFI whitelist: '%s' never "
                             "crosses the boundary%s", ty_fmt(pt),
                             pt->kind == TY_TUPLE
                             ? " (a tuple is rho's by-value aggregate "
                               "— pass a struct reference or separate "
                               "scalars)"
                             : " (rho-internal shape)");
                    c->ok = false;
                }
            }
            Ty *rt = ft->u.fn.ret;
            if (rt && rt->kind != TY_UNIT
                && (rt->kind == TY_TUPLE || rt->kind == TY_FN
                    || rt->kind == TY_WEAK || rt->kind == TY_SHARED
                    || rt->kind == TY_ATOMIC || rt->kind == TY_V128)) {
                diag_err(d->span, "the FFI whitelist: '%s' never "
                         "crosses the boundary%s", ty_fmt(rt),
                         rt->kind == TY_TUPLE
                         ? " (a tuple is rho's by-value aggregate "
                           "— return a struct reference or take an "
                           "out-pointer)"
                         : " (rho-internal shape)");
                c->ok = false;
            }
            // W.0.4.0 §31.4 (3b): the signature whitelist grows the
            // repr(C) by-value class — a #[repr(C)] struct in a
            // two-segment extern's seats crosses as the payload
            // copy (sret by the platform rule, the CLay row's
            // classification). The class is CONCRETE: a generic
            // repr(C) decl never crosses in 0.4.0
            for (usize p = 0; p < named; p++)
                ck_repr_c_crossing(c, m, d, ft->u.fn.params[p]);
            if (rt && rt->kind != TY_UNIT)
                ck_repr_c_crossing(c, m, d, rt);
            break;
        }
        default:
            break;
        }
    }
}
