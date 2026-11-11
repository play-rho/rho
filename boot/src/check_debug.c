// check_debug.c — the Debug lane (type-system §16.1, A8): the
// {:?} law (what debug-prints), the derive gate (what derives),
// and the derived body's mint. One file per lane: the three seats
// answer one section of the spec, and none of them is the
// expression walk's or the impl pass's own business (carved from
// check_expr.c and check.c at the 2,000-line law — the lane landed
// across both and pushed each over).

#include "check_i.h"

// The §16.1 debuggable law (A8): text kinds natively; tuples and
// arrays elementwise; aggregates through a visible impl Debug —
// Option/Result included, their slotwise impls live in the prelude
// itself (Result prints in THIS lane, unlike Eq's never-list —
// Debug is presentation, an unprintable Err is the lane's own
// failure). The never-list members refuse with the Show-shaped
// texts, one law both compilers.
bool ck_ty_debuggable(Ck *c, Ty *t, Node *at) {
    if (!t) return false;
    switch (t->kind) {
    case TY_BOOL: case TY_STRING:
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
    case TY_F32: case TY_F64:
        return true;
    case TY_DYN:
        // §32.3's never-list: the underlying object's Debug is
        // reachable only through the concrete type, never the dyn
        diag_err(at->span, "dyn values are never debug-printable "
                 "(type-system §32.3)");
        return false;
    case TY_SLICE:
        diag_err(at->span, "slices are never debug-printable");
        return false;
    case TY_FN:
        diag_err(at->span, "fn values are never debug-printable");
        return false;
    case TY_PTR:
        diag_err(at->span, "ptr values are never debug-printable");
        return false;
    case TY_V128:
        diag_err(at->span, "v128 values are never debug-printable "
                 "(extract the lanes and debug those)");
        return false;
    case TY_WEAK:
        diag_err(at->span, "weak views are never debug-printable");
        return false;
    case TY_SHARED:
    case TY_ATOMIC:
        diag_err(at->span, "'%s' is never debug-printable (the §27 "
                 "never-list)", ty_fmt(t));
        return false;
    case TY_TUPLE:
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (!ck_ty_debuggable(c, t->u.tuple.elems[i], at)) return false;
        return true;
    case TY_ARRAY:
        return ck_ty_debuggable(c, t->u.array.elem, at);
    case TY_APP: {
        const char *n = sym_str(t->u.app.name);
        // Option/Result's slotwise impls live in the prelude: the
        // channels carry the law (Result prints in THIS lane,
        // unlike Eq's never-list), and a bad payload's refusal
        // names the payload, not the wrapper
        if ((strcmp(n, "Option") == 0 && ALEN(t->u.app.args) == 1)
            || (strcmp(n, "Result") == 0 && ALEN(t->u.app.args) == 2)) {
            u32 na = (u32)ALEN(t->u.app.args);
            for (u32 i = 0; i < na; i++)
                if (!ck_ty_debuggable(c, t->u.app.args[i], at))
                    return false;
            TypeSym *dts = map_get(c->pre->types, "Debug");
            if (dts) {
                // pre-instantiate the routing fn (the Show
                // precedent: before the emitter's reserve pass)
                ck_impl_method(c, "Debug", t, c->cur_mod, "debug");
                return true;
            }
        }
        TypeSym *dts = map_get(c->pre->types, "Debug");
        if (dts && ck_satisfies(c, dts->decl, t, c->cur_mod)) {
            ck_impl_method(c, "Debug", t, c->cur_mod, "debug");
            return true;
        }
        diag_err(at->span, "'%s' is not debug-printable (no visible "
                 "Debug impl)", n);
        return false;
    }
    case TY_VAR: {
        if (ck_tvar_has_bound(c, t->u.var, intern("Debug"))) return true;
        diag_err(at->span, "'%s' is not debug-printable ([%s: Debug, ...] "
                 "licenses the debug lane)", sym_str(t->u.var),
                 sym_str(t->u.var));
        return false;
    }
    default:
        return false;
    }
}


// §16.1 (A8): the structural Debug-derive gate — pure, like the
// Eq/Hash twins. The never-list members disable (weak included —
// weak views never debug); Option/Result recurse their channels
// (Result debugs in this lane, unlike Eq's never-list); a user
// aggregate's slots walk structurally. A user App slot the gate
// passes may STILL refuse inside the minted body's format calls
// (no visible Debug impl) — the gate is the never-list's own seat,
// the body's consult is the impl law's.
static bool slot_disables_dbg(Ty *t) {
    if (!t) return true;
    switch (t->kind) {
    case TY_SLICE: case TY_FN: case TY_PTR: case TY_WEAK:
    case TY_V128: case TY_SHARED: case TY_ATOMIC:
        return true;
    case TY_ARRAY:
        return slot_disables_dbg(t->u.array.elem);
    case TY_TUPLE:
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (slot_disables_dbg(t->u.tuple.elems[i])) return true;
        return false;
    case TY_APP: {
        const char *n = sym_str(t->u.app.name);
        if (strcmp(n, "Option") == 0 || strcmp(n, "Result") == 0) {
            for (usize i = 0; i < ALEN(t->u.app.args); i++)
                if (slot_disables_dbg(t->u.app.args[i])) return true;
            return false;
        }
        return false;
    }
    default:
        return false;
    }
}

bool ck_default_debug_ok(Ck *c, Ty *t) {
    if (!t || t->kind != TY_APP) return false;
    const char *n = sym_str(t->u.app.name);
    if (strcmp(n, "Option") == 0 || strcmp(n, "Result") == 0)
        return !slot_disables_dbg(t);
    TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
    if (ts && ts->decl->kind == ND_STRUCT) {
        for (usize i = 0; i < ALEN(ts->decl->u.struct_.fields); i++)
            if (slot_disables_dbg(ts->decl->u.struct_.fields[i].ty))
                return false;
        return true;
    }
    if (ts && ts->decl->kind == ND_ENUM) {
        for (usize v = 0; v < ALEN(ts->decl->u.enum_.variants); v++) {
            VariantDef *vd = &ts->decl->u.enum_.variants[v];
            for (usize k = 0; k < ALEN(vd->tuple_tys); k++)
                if (slot_disables_dbg(vd->tuple_tys[k])) return false;
            for (usize k = 0; k < ALEN(vd->fields); k++)
                if (slot_disables_dbg(vd->fields[k].ty)) return false;
        }
        return true;
    }
    return false;
}


// The derive's two named refusals beside the never-list, pure:
// 0 lawful; 1 a generic target — the derived body mints format
// calls per slot and a generic target's tvars carry no Debug bound
// to license them (the derive spell's bare target never rows
// targs; genericity reads the DECL); 2 the hygiene law — a named
// payload's binders ARE its field names (syntax §7: braces bind by
// field name) and the derived arm's holes call the prelude's
// `format`, so a payload field so named would shadow the call
// inside its own arm (*vname = the variant). A struct's holes read
// self.f — no binder, no shadow; the positional binders are
// unspellable.
static int debug_derive_refusal(Node *decl, Sym *vname) {
    if ((decl->kind == ND_STRUCT && ALEN(decl->u.struct_.gparams))
        || (decl->kind == ND_ENUM && ALEN(decl->u.enum_.gparams)))
        return 1;
    if (decl->kind != ND_ENUM) return 0;
    for (usize v = 0; v < ALEN(decl->u.enum_.variants); v++) {
        VariantDef *vd = &decl->u.enum_.variants[v];
        if (vd->form != 2) continue;
        for (usize k = 0; k < ALEN(vd->fields); k++)
            if (sym_eq(vd->fields[k].name, intern("format"))) {
                *vname = vd->name;
                return 2;
            }
    }
    return 0;
}

// The reporting seat (the decl pass): each refusal names its law
// and its way out. false = refused.
bool ck_debug_derive_gate(Ck *c, Node *im, Node *decl) {
    Sym vn = SYM_NONE;
    switch (debug_derive_refusal(decl, &vn)) {
    case 1:
        diag_err(im->span, "derive Debug targets a non-generic "
                 "aggregate in 0.4.0 — a generic target hand-writes "
                 "the impl with its own '[T: Debug, ...]' bounds");
        break;
    case 2:
        diag_err(im->span, "derive Debug: the payload field 'format' "
                 "of variant '%s' would shadow the prelude's 'format' "
                 "inside the derived arm (braces bind by field name) "
                 "— hand-write the impl", sym_str(vn));
        break;
    default:
        return true;
    }
    (void)c;
    return false;
}

// The mint's precondition IS the derive's whole law, silently (the
// decl pass reported it): a refused derive mints nothing — its
// body would re-say the refusal as mint-internal noise (the
// never-listed slot's "slices are never debug-printable" under a
// format call the user never wrote)
bool ck_debug_derivable(Ck *c, Node *decl) {
    Sym vn = SYM_NONE;
    if (debug_derive_refusal(decl, &vn)) return false;
    Sym name = decl->kind == ND_STRUCT ? decl->u.struct_.name
                                       : decl->u.enum_.name;
    return ck_default_debug_ok(c, ty_app(name, NULL));
}

// ---- A8 (type-system §16.1): the derived Debug body mint -----------------------------
//
// The derived impl has no authored method, but Debug's routing
// CALLS one — so the body pass MINTS it as an ordinary method
// (checked and emitted like user code, so both compilers answer
// byte-identically by construction): a struct composes
// "Name { f: .., .. }" around format("{:?}", self.f) per field;
// an enum matches over its variants — "V", "V(<debug>)",
// "V { f: <debug> }". The recursion is the fmt machinery's own
// (Option/Result through the prelude's slotwise impls, hand impls
// through the consult) — nothing new under the walker law.
// Every node carries the derive's own span: the minted body is
// checked like user code, and its refusals (a slot with no Debug
// impl) must be located like user code's.

static Node *dbg_str_lit(Span sp, const char *s) {
    Node *n = node_new(ND_STRING, sp);
    n->u.lit.sval = arena_strdup(g_ar, s);
    n->u.lit.slen = strlen(s);
    return n;
}

// format("{:?}", subject) — the hole recurses the whole §16.1 law
static Node *dbg_hole(Span sp, Node *subject) {
    Node *fmt = node_new(ND_PATH, sp);
    Sym fseg = intern("format");
    APUSH(fmt->u.path.segs, fseg);
    Node *call = node_new(ND_CALL, sp);
    call->u.call.callee = fmt;
    Node *spec = dbg_str_lit(sp, "{:?}");
    bool notmut = false;
    Sym noname = SYM_NONE;
    APUSH(call->u.call.args, spec);
    APUSH(call->u.call.args, subject);
    APUSH(call->u.call.arg_mut, notmut);
    APUSH(call->u.call.arg_mut, notmut);
    APUSH(call->u.call.arg_names, noname);
    APUSH(call->u.call.arg_names, noname);
    return call;
}

static Node *dbg_cat(Span sp, Node *l, Node *r) {
    Node *n = node_new(ND_BINARY, sp);
    n->u.binary.l = l;
    n->u.binary.r = r;
    n->u.binary.op = OP_ADD;
    return n;
}

static Node *dbg_path(Span sp, Sym name) {
    Node *p = node_new(ND_PATH, sp);
    APUSH(p->u.path.segs, name);
    return p;
}

// "Name { f: <debug>, .. }" over one field list — the struct's
// own body and the brace variant's, ONE composer (the shapes are
// the same law): the separator and the label ride one literal
// per field (", f: "), a struct's hole reads self.f, a variant's
// reads its binder f. Zero fields close as "Name { }" (§16.1's
// empty shape — one space, both compilers byte-identical)
static Node *dbg_braced(Span sp, Sym name, Field *fields, bool of_self) {
    if (!ALEN(fields))
        return dbg_str_lit(sp, arena_sprintf(g_ar, "%s { }",
                                             sym_str(name)));
    Node *e = dbg_str_lit(sp, arena_sprintf(g_ar, "%s { ",
                                            sym_str(name)));
    for (usize i = 0; i < ALEN(fields); i++) {
        Sym f = fields[i].name;
        e = dbg_cat(sp, e,
                    dbg_str_lit(sp, arena_sprintf(g_ar, "%s%s: ",
                                                  i ? ", " : "",
                                                  sym_str(f))));
        Node *subj = NULL;
        if (of_self) {
            subj = node_new(ND_FIELD, sp);
            subj->u.field.recv = dbg_path(sp, intern("self"));
            subj->u.field.name = f;
        } else {
            subj = dbg_path(sp, f);
        }
        e = dbg_cat(sp, e, dbg_hole(sp, subj));
    }
    return dbg_cat(sp, e, dbg_str_lit(sp, " }"));
}

static Node *mint_debug_struct(Span sp, Node *decl) {
    return dbg_braced(sp, decl->u.struct_.name,
                      decl->u.struct_.fields, true);
}

static Node *mint_debug_enum(Span sp, Node *decl) {
    Node *m = node_new(ND_MATCH, sp);
    m->u.match_.scrutinee = dbg_path(sp, intern("self"));
    for (usize v = 0; v < ALEN(decl->u.enum_.variants); v++) {
        VariantDef *vd = &decl->u.enum_.variants[v];
        Node *arm = node_new(ND_ARM, sp);
        Node *pat = node_new(ND_PAT_VARIANT, sp);
        APUSH(pat->u.pat_var.segs, decl->u.enum_.name);
        APUSH(pat->u.pat_var.segs, vd->name);
        pat->u.pat_var.form = vd->form;
        if (vd->form == 1) {
            // V($d0, $d1, ..): positional binders under UNSPELLABLE
            // names — syntax §7's refine law makes a bare binder
            // that names a unit variant of the payload's enum THAT
            // VARIANT ("never a binder"), so a spellable name (the
            // first flight's v0) refused a legal program whose
            // payload enum declared a variant `v0`; '$' is no
            // identifier character (the $test wrapper's law). The
            // outer "V(" .. ")" carries the parens (§16.1's shape);
            // a zero-payload V() is one literal (the empty-tuple
            // pattern law rides check_pattern_form)
            Node *body = NULL;
            for (usize k = 0; k < ALEN(vd->tuple_tys); k++) {
                Sym b = intern(arena_sprintf(g_ar, "$d%zu", k));
                Node *pb = node_new(ND_PAT_BIND, sp);
                pb->u.name = b;
                APUSH(pat->u.pat_var.pats, pb);
                if (k) body = dbg_cat(sp, body, dbg_str_lit(sp, ", "));
                Node *piece = dbg_hole(sp, dbg_path(sp, b));
                body = body ? dbg_cat(sp, body, piece) : piece;
            }
            if (!body) {
                arm->u.arm.body = dbg_str_lit(
                    sp, arena_sprintf(g_ar, "%s()", sym_str(vd->name)));
            } else {
                arm->u.arm.body = dbg_cat(
                    sp, dbg_cat(sp, dbg_str_lit(
                             sp, arena_sprintf(g_ar, "%s(",
                                               sym_str(vd->name))),
                             body),
                    dbg_str_lit(sp, ")"));
            }
        } else if (vd->form == 2) {
            // V { f0, f1, .. }: named binders — the binders ride
            // pats (the check walk binds by each binder's own
            // name matching the payload field), the body is the
            // braced composer over the variant's own fields
            for (usize k = 0; k < ALEN(vd->fields); k++) {
                Node *pb = node_new(ND_PAT_BIND, sp);
                pb->u.name = vd->fields[k].name;
                APUSH(pat->u.pat_var.pats, pb);
            }
            arm->u.arm.body = dbg_braced(sp, vd->name, vd->fields, false);
        } else {
            arm->u.arm.body = dbg_str_lit(sp, sym_str(vd->name));
        }
        arm->u.arm.pat = pat;
        APUSH(m->u.match_.arms, arm);
    }
    return m;
}

// The method node: fn debug(self) -> string { return <expr>; }
// The late pass stamps the receiver and checks the body like any
// declared method (appended before those walks run)
Node *ck_mint_debug_method(Node *im, Node *decl) {
    Node *fn = node_new(ND_FN, im->span);
    fn->u.fn.name = intern("debug");
    // the target owns the method (candidate collection's key) —
    // x.debug() resolves like any impl method
    fn->u.fn.owner = im->u.impl_.target;
    Param p;
    memset(&p, 0, sizeof p);
    p.name = intern("self");
    APUSH(fn->u.fn.params, p);
    fn->u.fn.ret = ty_new(TY_STRING);
    Node *blk = node_new(ND_BLOCK, im->span);
    Node *ret = node_new(ND_RETURN, im->span);
    ret->u.expr1 = decl->kind == ND_STRUCT
                   ? mint_debug_struct(im->span, decl)
                   : mint_debug_enum(im->span, decl);
    APUSH(blk->u.block.stmts, ret);
    fn->u.fn.body = blk;
    return fn;
}
