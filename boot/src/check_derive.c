// check_derive.c — B5 (W.R19): derive Clone and derive Default
// (type-system §25's mint law, the Debug lane's own shape). The two
// gates answer what derives; the two mints build the bodies as
// ordinary code — checked and emitted like user code, so both
// compilers answer byte-identically by construction. Clone's slot
// law rides the minted body's own check (self.f.clone() refuses
// through the method-resolution law when a slot carries no Clone —
// the Debug precedent: the mint's refusals locate like user code's);
// Default's zero law pre-gates (a non-zero-safe slot's zero cannot
// be expressed, so the derive refuses before the mint).

#include "check_i.h"

// ---- the zero-expression builder ------------------------------------------------
//
// The zero of a zero-safe type (ck_zero_safe's own law, check_stmt.c):
// scalars are bare literals (the adaptation seats them at the
// field's type), Option is Option.None, a zero-safe enum is its
// FIRST VARIANT with per-slot zeros (tuple and brace forms), an
// array is the repeat [zero; N]. NULL outside the law — the gate
// refused those before the mint ran.
static Node *zero_expr(Ck *c, Span sp, Ty *t);

static Node *self_path(Span sp) {
    Sym seg = intern("self");
    Node *n = node_new(ND_PATH, sp);
    APUSH(n->u.path.segs, seg);
    return n;
}

static Node *field_of(Span sp, Node *recv, Sym name) {
    Node *n = node_new(ND_FIELD, sp);
    n->u.field.recv = recv;
    n->u.field.name = name;
    return n;
}

static Node *clone_call(Span sp, Node *recv) {
    Node *n = node_new(ND_METHOD, sp);
    n->u.method.recv = recv;
    n->u.method.name = intern("clone");
    return n;
}

static Node *int_zero(Span sp) {
    Node *n = node_new(ND_INT, sp);
    n->u.lit.ival = 0;
    return n;
}

static Node *float_zero(Span sp) {
    Node *n = node_new(ND_FLOAT, sp);
    n->u.lit.fval = 0.0;
    return n;
}

// a qualified variant VALUE parses as a field access over the
// enum's path (the parser's own shape — `Option.None` = field None
// on path Option; the dump pins it), never a bare 2-segment path
// (that resolves to the enum TYPE)
static Node *variant_field(Span sp, Sym base, Sym vname) {
    Sym b = base;
    Node *p = node_new(ND_PATH, sp);
    APUSH(p->u.path.segs, b);
    Node *n = node_new(ND_FIELD, sp);
    n->u.field.recv = p;
    n->u.field.name = vname;
    return n;
}

static Node *none_path(Span sp) {
    return variant_field(sp, intern("Option"), intern("None"));
}

// a variant ctor's zero: the unit form is the variant VALUE (the
// field form above); a payload form is the ctor METHOD law —
// E.V0(zero, …) positional, the named form through the method's
// arg_names (the variant-ctor named-argument seat — the only
// named-argument law there is)
static Node *enum_zero(Ck *c, Span sp, Node *decl) {
    if (!ALEN(decl->u.enum_.variants)) {
        return variant_field(sp, decl->u.enum_.name, intern("_empty"));
    }
    VariantDef *v0 = &decl->u.enum_.variants[0];
    if (v0->form == 0)
        return variant_field(sp, decl->u.enum_.name, v0->name);
    Node *p = node_new(ND_PATH, sp);
    Sym ename = decl->u.enum_.name;
    APUSH(p->u.path.segs, ename);
    Node *call = node_new(ND_METHOD, sp);
    call->u.method.recv = p;
    call->u.method.name = v0->name;
    if (v0->form == 1) {
        for (usize i = 0; i < ALEN(v0->tuple_tys); i++) {
            Node *z = zero_expr(c, sp, v0->tuple_tys[i]);
            if (!z) return NULL;
            bool notmut = false;
            APUSH(call->u.method.args, z);
            APUSH(call->u.method.arg_mut, notmut);
        }
    } else {
        for (usize i = 0; i < ALEN(v0->fields); i++) {
            Node *z = zero_expr(c, sp, v0->fields[i].ty);
            if (!z) return NULL;
            bool notmut = false;
            APUSH(call->u.method.args, z);
            APUSH(call->u.method.arg_mut, notmut);
            APUSH(call->u.method.arg_names, v0->fields[i].name);
        }
    }
    return call;
}

static Node *zero_expr(Ck *c, Span sp, Ty *t) {
    if (!t) return NULL;
    if (t->kind == TY_ARRAY) {
        Node *z = zero_expr(c, sp, t->u.array.elem);
        if (!z) return NULL;
        Node *n = node_new(ND_ARRAY_REP, sp);
        n->u.arep.val = z;
        n->u.arep.n = t->u.array.n;
        return n;
    }
    switch (t->kind) {
    case TY_BOOL: {
        Node *n = node_new(ND_BOOL, sp);
        n->u.lit.bval = false;
        return n;
    }
    case TY_F32: case TY_F64:
        return float_zero(sp);
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
    case TY_V128:
        return int_zero(sp);
    case TY_STRING: {
        Node *n = node_new(ND_STRING, sp);
        n->u.lit.sval = "";
        n->u.lit.slen = 0;
        return n;
    }
    case TY_APP: {
        if (strcmp(sym_str(t->u.app.name), "Option") == 0)
            return none_path(sp);
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        if (ts && ts->decl->kind == ND_ENUM) return enum_zero(c, sp, ts->decl);
        return NULL;
    }
    default:
        return NULL;
    }
}

// ---- the Default gate -----------------------------------------------------------
//
// B5's registered law: struct targets with zero-safe fields only.
// false = refused; *bad carries the offending slot's type text.
bool ck_default_derive_ok(Ck *c, Node *decl, const char **bad) {
    if (decl->kind != ND_STRUCT) return false;
    for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++) {
        Ty *ft = decl->u.struct_.fields[i].ty;
        if (!ck_zero_safe(c, ft)) {
            *bad = ty_fmt(ft);
            return false;
        }
    }
    return true;
}

// ---- the mints --------------------------------------------------------------------
//
// Every node carries the derive's own span: the minted body checks
// and emits like user code, and its refusals (a slot with no
// Clone impl) locate like user code's.

Node *ck_mint_clone_method(Ck *c, Node *im, Node *decl) {
    (void)c;
    Span sp = im->span;
    Node *fn_n = node_new(ND_FN, sp);
    fn_n->u.fn.name = intern("clone");
    fn_n->u.fn.owner = im->u.impl_.target;
    Param self = { .name = intern("self"), .ty = NULL,
                   .is_mut = false, .variadic = false };
    APUSH(fn_n->u.fn.params, self);
    fn_n->u.fn.ret = ty_app(im->u.impl_.target, NULL);
    // return S { f: self.f.clone(), … } — the deep slotwise law
    Node *blk = node_new(ND_BLOCK, sp);
    Node *ret = node_new(ND_RETURN, sp);
    Node *lit = node_new(ND_STRUCT_LIT, sp);
    APUSH(lit->u.agg.segs, im->u.impl_.target);
    Node *recv = self_path(sp);
    for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++) {
        Field *f = &decl->u.struct_.fields[i];
        Sym fname = f->name;
        APUSH(lit->u.agg.fnames, fname);
        Node *fr = field_of(sp, recv, fname);
        Node *cl = clone_call(sp, fr);
        APUSH(lit->u.agg.fvals, cl);
    }
    ret->u.expr1 = lit;
    APUSH(blk->u.block.stmts, ret);
    fn_n->u.fn.body = blk;
    return fn_n;
}

Node *ck_mint_default_method(Ck *c, Node *im, Node *decl) {
    Span sp = im->span;
    Node *fn_n = node_new(ND_FN, sp);
    fn_n->u.fn.name = intern("default");
    fn_n->u.fn.owner = im->u.impl_.target;
    // no parameters: `fn default() -> S`
    fn_n->u.fn.ret = ty_app(im->u.impl_.target, NULL);
    Node *blk = node_new(ND_BLOCK, sp);
    Node *ret = node_new(ND_RETURN, sp);
    Node *lit = node_new(ND_STRUCT_LIT, sp);
    APUSH(lit->u.agg.segs, im->u.impl_.target);
    for (usize i = 0; i < ALEN(decl->u.struct_.fields); i++) {
        Field *f = &decl->u.struct_.fields[i];
        Sym fname = f->name;
        APUSH(lit->u.agg.fnames, fname);
        Node *z = zero_expr(c, sp, f->ty);
        if (!z) z = int_zero(sp);   // the gate refused those; total
        APUSH(lit->u.agg.fvals, z);
    }
    ret->u.expr1 = lit;
    APUSH(blk->u.block.stmts, ret);
    fn_n->u.fn.body = blk;
    return fn_n;
}

// ---- the derived impls' mint seat (moved from check.c at the
// 2,000-line law: the Debug mint and B5's Clone/Default mints with
// their registration append here, one call from check_impl_bodies).
// The precondition of each mint IS the derive arm's gate in
// check2.c — refused derives mint nothing.
void ck_seat_derived_mints(Ck *c, Node *im, Node *trait, Module *m,
                           TypeSym *tts) {
    bool b5_derive = im->u.impl_.derived && trait && tts
                     && (trait == prelude_trait(c, "Debug")
                         || trait == prelude_trait(c, "Clone")
                         || trait == prelude_trait(c, "Default"))
                     && !ALEN(im->u.impl_.targs);
    // B5: Clone/Default derive struct targets in this cut (the
    // derive arm's own gate); Debug keeps its aggregate gate
    if (b5_derive && trait == prelude_trait(c, "Debug")
        && (tts->decl->kind == ND_STRUCT
            || tts->decl->kind == ND_ENUM)
        && ck_debug_derivable(c, tts->decl)) {
        bool have = false;
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
            if (im->u.impl_.methods[k]->kind == ND_FN
                && sym_eq(im->u.impl_.methods[k]->u.fn.name,
                          intern("debug")))
                have = true;
        if (!have) {
            Node *dm = ck_mint_debug_method(im, tts->decl);
            APUSH(im->u.impl_.methods, dm);
            // register like a declared method (the default-clone
            // precedent — candidate collection ran before this
            // pass, the map row is appended the same way)
            ModSyms *ms = ck_syms_of(c, m);
            if (ms) {
                const char *mk = sym_str(dm->u.fn.name);
                FnSym *mfs = map_get(ms->fns, mk);
                if (!mfs) {
                    mfs = arena_alloc(g_ar, sizeof *mfs, 16);
                    memset(mfs, 0, sizeof *mfs);
                    map_put(ms->fns, mk, mfs);
                }
                Overload ov = { .fn = dm, .home = m };
                APUSH(mfs->overs, ov);
            }
        }
    } else if (b5_derive
                   && (trait == prelude_trait(c, "Clone")
                       || trait == prelude_trait(c, "Default"))
                   && tts->decl->kind == ND_STRUCT) {
            // B5: the mint precondition IS the derive arm's gate
            // (silent, the Debug law) — refused derives mint
            // nothing. Default re-checks its zero law here (the
            // gate's refusal rides its own span); Clone's slot
            // law rides the minted body's own check. The block's
            // locals carry the dfl_ prefix: -Wshadow reads the
            // sibling Debug block's names as shadowed (the
            // same-named locals live one arm over)
            const char *dfl_bad = NULL;
            if (trait == prelude_trait(c, "Default")
                && !ck_default_derive_ok(c, tts->decl, &dfl_bad))
                return;
            Sym dfl_member = intern(trait == prelude_trait(c, "Clone")
                                        ? "clone" : "default");
            bool dfl_have = false;
            for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
                if (im->u.impl_.methods[k]->kind == ND_FN
                    && sym_eq(im->u.impl_.methods[k]->u.fn.name,
                              dfl_member))
                    dfl_have = true;
            if (!dfl_have) {
                Node *dfl_dm = trait == prelude_trait(c, "Clone")
                                   ? ck_mint_clone_method(c, im,
                                                          tts->decl)
                                   : ck_mint_default_method(c, im,
                                                            tts->decl);
                APUSH(im->u.impl_.methods, dfl_dm);
                ModSyms *dfl_ms = ck_syms_of(c, m);
                if (dfl_ms) {
                    const char *dfl_mk = sym_str(dfl_dm->u.fn.name);
                    FnSym *dfl_mfs = map_get(dfl_ms->fns, dfl_mk);
                    if (!dfl_mfs) {
                        dfl_mfs = arena_alloc(g_ar, sizeof *dfl_mfs,
                                              16);
                        memset(dfl_mfs, 0, sizeof *dfl_mfs);
                        map_put(dfl_ms->fns, dfl_mk, dfl_mfs);
                    }
                    Overload dfl_ov = { .fn = dfl_dm, .home = m };
                    APUSH(dfl_mfs->overs, dfl_ov);
                }
            }
    }
}
