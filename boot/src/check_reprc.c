// check_reprc.c — the #[repr(C)] §31 family cut from check.c at
// a pure seam (session 164's size-law repayment, the gate's
// structural catch; the self road's reprc.rho is the same seam's
// twin): the generic seat rewriter, the C shape map, the decl
// law, the C lane's seat class, the FFI crossing, and the
// by-value call-seat refusal. Bodies moved VERBATIM; the four
// seats check.c still calls dropped static at the cut (their
// prototypes ride check_i.h's split block).

#include "check_i.h"
void rewrite_seats(Ck *c, Node *tr, Ty *t) {
    if (!t) return;
    if (t->kind == TY_APP && !ALEN(t->u.app.args)) {
        for (usize i = 0; i < ALEN(tr->u.trait_.members); i++) {
            Node *s = tr->u.trait_.members[i];
            if (s->kind != ND_TYPE_SEAT) continue;
            if (!sym_eq(s->u.fn.name, t->u.app.name)) continue;
            Ty *p = ty_proj(intern("Self"), tr->u.trait_.name,
                            s->u.fn.name);
            p->u.proj.decl = tr;
            (void)c;
            *t = *p;
            return;
        }
    }
    if (t->kind == TY_APP)
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            rewrite_seats(c, tr, t->u.app.args[i]);
    else if (t->kind == TY_SLICE || t->kind == TY_WEAK || t->kind == TY_PTR
             || t->kind == TY_SHARED || t->kind == TY_ATOMIC)
        rewrite_seats(c, tr, t->u.elem);
    else if (t->kind == TY_ARRAY)
        rewrite_seats(c, tr, t->u.array.elem);
    else if (t->kind == TY_TUPLE)
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            rewrite_seats(c, tr, t->u.tuple.elems[i]);
    else if (t->kind == TY_FN) {
        for (usize i = 0; i < ALEN(t->u.fn.params); i++)
            rewrite_seats(c, tr, t->u.fn.params[i]);
        rewrite_seats(c, tr, t->u.fn.ret);
    }
}

// Walk every declared type annotation in the module.
// ---- W.0.4.0 §31 (3a): the repr(C) field law + the boundary layout ------------

// the scalar whitelist consult: the C shape of a field type — the
// integer/float widths, bool, usize, payload-free enums (an int
// tag), and [N]T rows of exactly those. Managed kinds answer false.
// 3b grows the CTYPE seat: the C declarator's type text (the
// emitted header's typedef rides it) and, for the C-enum shape,
// the enum's name (the typedef's own key)
static bool ck_repr_c_shape(Ty *t, u32 *sz, u32 *al,
                            const char **cty, const char **ename) {
    switch (t->kind) {
    case TY_BOOL: case TY_I8: case TY_U8:
        *sz = 1; *al = 1;
        *cty = t->kind == TY_BOOL ? "_Bool"
               : t->kind == TY_I8 ? "int8_t" : "uint8_t";
        *ename = NULL;
        return true;
    case TY_I16: case TY_U16:
        *sz = 2; *al = 2;
        *cty = t->kind == TY_I16 ? "int16_t" : "uint16_t";
        *ename = NULL;
        return true;
    case TY_I32: case TY_U32: case TY_F32:
        *sz = 4; *al = 4;
        *cty = t->kind == TY_I32 ? "int32_t"
               : t->kind == TY_U32 ? "uint32_t" : "float";
        *ename = NULL;
        return true;
    case TY_I64: case TY_U64: case TY_USIZE: case TY_F64:
        *sz = 8; *al = 8;
        *cty = t->kind == TY_I64 ? "int64_t"
               : t->kind == TY_U64 ? "uint64_t"
               : t->kind == TY_USIZE ? "size_t" : "double";
        *ename = NULL;
        return true;
    case TY_ARRAY: {
        u32 esz = 0, eal = 0;
        const char *ect = NULL, *een = NULL;
        // §31.2's own letter: rows OF EXACTLY THE SCALARS — a
        // nested row (a row whose element is itself a row) is not
        // "of exactly those" and refuses here (the C declarator
        // model is one dimension; the header's typedef rides it)
        if (t->u.array.elem->kind == TY_ARRAY) return false;
        if (!ck_repr_c_shape(t->u.array.elem, &esz, &eal, &ect, &een))
            return false;
        *sz = esz * t->u.array.n;
        *al = eal;
        *cty = ect;
        *ename = een;
        return true;
    }
    case TY_APP: {
        // the C-enum shape: a named enum with every variant
        // payload-free (the decl stamp rides the annotation walk)
        Node *decl = t->u.app.decl;
        if (!decl || decl->kind != ND_ENUM) return false;
        for (usize v = 0; v < ALEN(decl->u.enum_.variants); v++)
            if (decl->u.enum_.variants[v].form != 0) return false;
        *sz = 4; *al = 4;
        *cty = sym_str(t->u.app.name);
        *ename = *cty;
        return true;
    }
    default:
        return false;
    }
}

// the refusal's tail — WHY the class refuses (the field and the
// law ride the message head; this names the managed class)
static const char *ck_repr_c_why(Ty *t) {
    if (!t) return "the type is unresolved";
    switch (t->kind) {
    case TY_STRING: return "'string' is managed, pass a reference "
                          "or (ptr, len)";
    case TY_SLICE:  return "'[]T' is managed, pass a (ptr, len) row";
    case TY_WEAK:   return "'weak[T]' is managed";
    case TY_SHARED: return "'Shared[T]' is managed";
    case TY_ATOMIC: return "'Atomic[T]' is managed";
    case TY_FN:     return "'fn' types are managed";
    case TY_TUPLE:  return "a tuple is rho's by-value aggregate "
                           "(pass a repr(C) struct)";
    case TY_V128:   return "'v128' is a register value";
    case TY_PTR:    return "'ptr[T]' is a raw address (the FFI "
                          "signature row owns the pointer class)";
    case TY_VAR:    return "a generic parameter is not a C shape "
                           "(a repr(C) struct is concrete in 0.4.0)";
    case TY_PROJ:   return "a projection resolves at the "
                           "instantiation (not a C shape here)";
    case TY_DYN:    return "a dyn pair is a compiler-materialized "
                          "object (never a C shape)";
    case TY_ARRAY:  return "the row's element is not a C shape";
    case TY_APP: {
        Node *decl = t->u.app.decl;
        if (decl && decl->kind == ND_ENUM)
            return arena_sprintf(g_ar, "'%s' carries payloads "
                                "(a C-shaped enum is payload-free)",
                                ty_fmt(t));
        return arena_sprintf(g_ar, "'%s' is a struct reference "
                            "(rho objects are headered)", ty_fmt(t));
    }
    default:
        return "the type is not on the scalar whitelist";
    }
}

// the law's own walk, at the struct's annotation close: every field
// consults the whitelist (the refusal names the field and the law),
// then the C-layout row lands on c->clayouts — declaration order at
// natural alignment, NO rho_obj header (the boundary shape; the
// in-rho layout and every emitted byte stand unchanged). A struct
// with any refusing field rows NOTHING (the table stays green)
void ck_repr_c_law(Ck *c, Node *d) {
    CLayout L;
    memset(&L, 0, sizeof L);
    L.decl = d;
    L.key = arena_sprintf(g_ar, "%s.%s", c->cur_mod->path,
                          sym_str(d->u.struct_.name));
    u32 run = 0, maxal = 1;
    bool bad = false;
    for (usize f = 0; f < ALEN(d->u.struct_.fields); f++) {
        Field *fd = &d->u.struct_.fields[f];
        Ty *ft = fd->ty;
        u32 sz = 0, al = 0;
        const char *cty = NULL, *ename = NULL;
        if (!ft || !ck_repr_c_shape(ft, &sz, &al, &cty, &ename)) {
            diag_err(fd->span, "repr(C) field '%s' has type '%s': "
                     "a repr(C) field is a scalar, a C-shaped enum, "
                     "or a fixed row of those — %s",
                     sym_str(fd->name), ft ? ty_fmt(ft) : "?",
                     ck_repr_c_why(ft));
            c->ok = false;
            bad = true;
            continue;
        }
        run = (run + al - 1) & ~(al - 1);
        u32 off = run;
        APUSH(L.offs, off);
        // 3b: the C declarator row (a fixed row spells the count;
        // a C-enum field records its typedef on first use)
        CFld row = { .name = sym_str(fd->name), .off = off,
                     .cty = cty,
                     .row_n = ft->kind == TY_ARRAY
                              ? (i64)ft->u.array.n : 0 };
        APUSH(L.fields, row);
        if (ename) {
            // dedupe by the enum's name (the decl text ends
            // "<space><name>;" — compare the suffix)
            bool seen = false;
            for (usize e = 0; e < ALEN(L.enum_decls); e++) {
                const char *ed = L.enum_decls[e];
                usize el = strlen(ed), nl = strlen(ename);
                if (el >= nl + 2
                    && ed[el - nl - 2] == ' '
                    && strncmp(ed + el - nl - 1, ename, nl) == 0
                    && ed[el - 1] == ';')
                    seen = true;
            }
            if (!seen) {
                Node *ed = ft->u.app.decl;
                if (ed && ed->kind == ND_ENUM) {
                    char *body = arena_sprintf(g_ar, "typedef enum { ");
                    for (usize v = 0; v < ALEN(ed->u.enum_.variants); v++) {
                        if (v) body = arena_sprintf(g_ar, "%s, ", body);
                        body = arena_sprintf(g_ar, "%s%s", body,
                                sym_str(ed->u.enum_.variants[v].name));
                    }
                    body = arena_sprintf(g_ar, "%s } %s;", body, ename);
                    APUSH(L.enum_decls, body);
                }
            }
        }
        run += sz;
        if (al > maxal) maxal = al;
    }
    if (bad) return;
    // a GENERIC repr(C) decl rows nothing: the boundary shape is
    // per-instantiation, and the 0.4.0 crossing (3b) refuses
    // generic instances at the extern signature — the whitelist
    // above already refuses gparam fields, a scalar-only generic
    // decl keeps its in-rho shape alone
    if (ALEN(d->u.struct_.gparams)) return;
    L.size = (run + maxal - 1) & ~(maxal - 1);
    L.align = maxal;
    L.sret = L.size > 16;
    APUSH(c->clayouts, L);
}

// D2b: the C lane's seat class — the integer and float widths,
// bool, usize, ptr[T], and a payload-free enum (the C-enum
// shape). Managed seats (string, []T, struct references) refuse:
// a rho_obj handle is never a C shape
bool ck_c_lane_seat(Ck *c, Module *m, Ty *t) {
    if (!t) return true;
    switch (t->kind) {
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64:
    case TY_USIZE: case TY_BOOL: case TY_F32: case TY_F64:
    case TY_PTR:
        return true;
    case TY_APP: {
        TypeSym *ts = ck_lookup_type(c, m, t->u.app.name);
        if (ts && ts->decl->kind == ND_ENUM) {
            for (usize v = 0; v < ALEN(ts->decl->u.enum_.variants); v++)
                if (ALEN(ts->decl->u.enum_.variants[v].tuple_tys)
                    || ALEN(ts->decl->u.enum_.variants[v].fields))
                    return false;
            return true;
        }
        return false;
    }
    default:
        return false;
    }
}

// W.0.4.0 §31.4 (3b): one seat of the signature whitelist's
// repr(C) growth — a #[repr(C)] struct in a two-segment extern's
// seats is the BY-VALUE class (the payload copy; sret by the
// platform rule, the CLayout row's classification). The class is
// CONCRETE: a generic repr(C) decl refuses at the crossing
void ck_repr_c_crossing(Ck *c, Module *m, Node *d, Ty *t) {
    if (!t || t->kind != TY_APP) return;
    TypeSym *ts = ck_lookup_type(c, m, t->u.app.name);
    if (!ts || ts->decl->kind != ND_STRUCT || !ts->decl->repr_c)
        return;
    if (ts->decl->u.struct_.gparams) {
        diag_err(d->span, "the FFI whitelist: the repr(C) crossing "
                 "is concrete (0.4.0) — '%s' is generic; the "
                 "by-value class crosses instantiated scalars, "
                 "pin a concrete struct", ty_fmt(t));
        c->ok = false;
    }
}

// W.0.4.0 §31.4 (3b): a by-value repr(C) seat on a CALLED extern —
// the signature is law (the whitelist accepted the crossing), but
// the CALL machinery (the payload copy, sret both directions) is
// W.ffi-native's row; refuse loudly so a reference is never passed
// where C expects bytes (shared with check_call.c's extern lane)
void ck_repr_c_call_seat(Ck *c, Module *home, Sym fname, Ty *t) {
    if (!t || t->kind != TY_APP) return;
    TypeSym *ts = ck_lookup_type(c, home, t->u.app.name);
    if (!ts || ts->decl->kind != ND_STRUCT || !ts->decl->repr_c)
        return;
    if (ts->decl->u.struct_.gparams) return;   // the crossing refused already
    diag_err(SPAN_NONE, "the by-value repr(C) crossing needs the FFI "
             "machinery (W.ffi-native, 0.4.0): '%s' crosses '%s' by "
             "value — the signature is law, the call seat is the "
             "dlopen row", sym_str(fname), ty_fmt(t));
    c->ok = false;
}
