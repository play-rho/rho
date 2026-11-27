// ty.c — the value model: constructors, structural equality, printing.

#include "rho.h"

Ty *ty_new(TyKind kind) {
    Ty *t = arena_alloc(g_ar, sizeof *t, 16);
    memset(t, 0, sizeof *t);
    t->kind = kind;
    return t;
}

Ty *ty_slice(Ty *elem) { Ty *t = ty_new(TY_SLICE); t->u.elem = elem; return t; }
Ty *ty_weak(Ty *elem)  { Ty *t = ty_new(TY_WEAK);  t->u.elem = elem; return t; }
Ty *ty_ptr(Ty *elem)   { Ty *t = ty_new(TY_PTR);   t->u.elem = elem; return t; }
Ty *ty_paren(Ty *elem) { Ty *t = ty_new(TY_PAREN); t->u.elem = elem; return t; }
Ty *ty_shared(Ty *elem) { Ty *t = ty_new(TY_SHARED); t->u.elem = elem; return t; }
Ty *ty_atomic(Ty *elem) { Ty *t = ty_new(TY_ATOMIC); t->u.elem = elem; return t; }
Ty *ty_var(Sym name)   { Ty *t = ty_new(TY_VAR);   t->u.var = name; return t; }
Ty *ty_proj(Sym base, Sym trait_, Sym seat) {
    Ty *t = ty_new(TY_PROJ);
    t->u.proj.base = base;
    t->u.proj.trait_ = trait_;
    t->u.proj.seat = seat;
    return t;
}
Ty *ty_dyn(Sym trait_, DynPin *pins) {
    Ty *t = ty_new(TY_DYN);
    t->u.dyn_.trait_ = trait_;
    t->u.dyn_.pins = pins;
    return t;
}

// a free generic variable anywhere in the type (the top-level kind
// checks at instantiation sites see only the head; an App argument
// can carry the CALLER's own variable — pick_overload's template
// pass-through law, nested)
bool ty_has_tvar(const Ty *t) {
    if (!t) return false;
    switch (t->kind) {
    case TY_VAR: return true;
    case TY_PROJ: return true;   // §30.3: the base names a gparam
    case TY_DYN:   // §32.1: a bracket pin's annotation may name one
        for (usize i = 0; i < ALEN(t->u.dyn_.pins); i++)
            if (ty_has_tvar(t->u.dyn_.pins[i].ty)) return true;
        return false;
    case TY_APP:
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            if (ty_has_tvar(t->u.app.args[i])) return true;
        return false;
    case TY_SLICE: case TY_WEAK: case TY_PTR: case TY_SHARED:
    case TY_ATOMIC:
        return ty_has_tvar(t->u.elem);
    case TY_FN: {
        for (usize i = 0; i < ALEN(t->u.fn.params); i++)
            if (ty_has_tvar(t->u.fn.params[i])) return true;
        return ty_has_tvar(t->u.fn.ret);
    }
    case TY_TUPLE:
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (ty_has_tvar(t->u.tuple.elems[i])) return true;
        return false;
    default: return false;
    }
}

Ty *ty_fn(Ty **params, Ty *ret) {
    Ty *t = ty_new(TY_FN);
    t->u.fn.params = params;
    t->u.fn.ret = ret ? ret : ty_unit();
    return t;
}

Ty *ty_app(Sym name, Ty **args) {
    Ty *t = ty_new(TY_APP);
    t->u.app.name = name;
    t->u.app.args = args;
    return t;
}

Ty *ty_tuple(Ty **elems) {
    Ty *t = ty_new(TY_TUPLE);
    t->u.tuple.elems = elems;
    return t;
}

Ty *ty_array(Ty *elem, u32 n) {
    Ty *t = ty_new(TY_ARRAY);
    t->u.array.elem = elem;
    t->u.array.n = n;
    return t;
}

Ty *ty_unit(void) {
    static Ty unit = { .kind = TY_UNIT };
    return &unit;
}

Ty *ty_err(void) {
    static Ty err = { .kind = TY_ERR };
    return &err;
}

bool ty_is_err(Ty *t) { return t && t->kind == TY_ERR; }

bool ty_is_int(Ty *t) {
    if (!t) return false;
    switch (t->kind) {
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
        return true;
    default:
        return false;
    }
}

bool ty_is_float(Ty *t) {
    return t && (t->kind == TY_F32 || t->kind == TY_F64);
}

bool ty_is_scalar(Ty *t) {
    return ty_is_int(t) || ty_is_float(t) || (t && t->kind == TY_BOOL);
}

bool ty_eq(Ty *a, Ty *b) {
    if (a == b) return true;
    if (!a || !b) return false;
    if (a->kind != b->kind) return false;
    switch (a->kind) {
    case TY_SLICE:
    case TY_WEAK:
    case TY_PTR:
    case TY_SHARED:
    case TY_ATOMIC:
        return ty_eq(a->u.elem, b->u.elem);
    case TY_FN: {
        usize na = ALEN(a->u.fn.params), nb = ALEN(b->u.fn.params);
        if (na != nb) return false;
        for (usize i = 0; i < na; i++)
            if (!ty_eq(a->u.fn.params[i], b->u.fn.params[i])) return false;
        return ty_eq(a->u.fn.ret, b->u.fn.ret);
    }
    case TY_APP: {
        if (!sym_eq(a->u.app.name, b->u.app.name)) return false;
        usize na = ALEN(a->u.app.args), nb = ALEN(b->u.app.args);
        if (na != nb) return false;
        for (usize i = 0; i < na; i++)
            if (!ty_eq(a->u.app.args[i], b->u.app.args[i])) return false;
        return true;
    }
    case TY_TUPLE: {
        usize na = ALEN(a->u.tuple.elems), nb = ALEN(b->u.tuple.elems);
        if (na != nb) return false;
        for (usize i = 0; i < na; i++)
            if (!ty_eq(a->u.tuple.elems[i], b->u.tuple.elems[i])) return false;
        return true;
    }
    case TY_ARRAY:
        return a->u.array.n == b->u.array.n
               && ty_eq(a->u.array.elem, b->u.array.elem);
    case TY_VAR:
        return sym_eq(a->u.var, b->u.var);
    case TY_PROJ:
        // §30.3: a projection Eq-compares only to itself — the
        // same base and seat (the trait stamp is resolution
        // metadata, the app-decl law's twin)
        return sym_eq(a->u.proj.base, b->u.proj.base)
               && sym_eq(a->u.proj.seat, b->u.proj.seat);
    case TY_DYN: {
        // §32.1: same trait, same pin names in order, structurally
        // same pin annotations
        if (!sym_eq(a->u.dyn_.trait_, b->u.dyn_.trait_)) return false;
        usize pa = ALEN(a->u.dyn_.pins), pb = ALEN(b->u.dyn_.pins);
        if (pa != pb) return false;
        for (usize i = 0; i < pa; i++)
            if (!sym_eq(a->u.dyn_.pins[i].name, b->u.dyn_.pins[i].name)
                || !ty_eq(a->u.dyn_.pins[i].ty, b->u.dyn_.pins[i].ty))
                return false;
        return true;
    }
    default:
        return true;   // scalars, unit, err, self: kind equality suffices
    }
}

static const char *ty_kind_name(TyKind k) {
    switch (k) {
    case TY_ERR:    return "<error>";
    case TY_UNIT:   return "unit";
    case TY_BOOL:   return "bool";
    case TY_STRING: return "string";
    case TY_I8:     return "i8";
    case TY_I16:    return "i16";
    case TY_I32:    return "i32";
    case TY_I64:    return "i64";
    case TY_U8:     return "u8";
    case TY_U16:    return "u16";
    case TY_U32:    return "u32";
    case TY_U64:    return "u64";
    case TY_USIZE:  return "usize";
    case TY_F32:    return "f32";
    case TY_F64:    return "f64";
    case TY_SELF:   return "Self";
    case TY_V128:   return "v128";
    case TY_VARIAD: return "...";   // D2-LNX cut 5 — self's render twin
    default:        return NULL;
    }
}

// Comma-joined rendering of a Ty* array.
static const char *ty_join(Ty **tys) {
    usize n = ALEN(tys);
    if (n == 0) return "";
    const char *acc = ty_fmt(tys[0]);
    for (usize i = 1; i < n; i++)
        acc = arena_sprintf(g_ar, "%s, %s", acc, ty_fmt(tys[i]));
    return acc;
}

const char *ty_fmt(Ty *t) {
    if (!t) return "<null>";
    const char *simple = ty_kind_name(t->kind);
    if (simple) return simple;
    switch (t->kind) {
    case TY_PAREN:
        // W.R19 B2: the authored grouping prints back (§8) — it is
        // the disambiguator between `([]T)?` and `[]T?`
        return arena_sprintf(g_ar, "(%s)", ty_fmt(t->u.elem));
    case TY_SLICE:
        return arena_sprintf(g_ar, "[]%s", ty_fmt(t->u.elem));
    case TY_WEAK:
        return arena_sprintf(g_ar, "weak[%s]", ty_fmt(t->u.elem));
    case TY_PTR:
        return arena_sprintf(g_ar, "ptr[%s]", ty_fmt(t->u.elem));
    case TY_SHARED:
        return arena_sprintf(g_ar, "Shared[%s]", ty_fmt(t->u.elem));
    case TY_ATOMIC:
        return arena_sprintf(g_ar, "Atomic[%s]", ty_fmt(t->u.elem));
    case TY_FN:
        if (t->u.fn.ret->kind == TY_UNIT)
            return arena_sprintf(g_ar, "fn(%s)", ty_join(t->u.fn.params));
        return arena_sprintf(g_ar, "fn(%s) -> %s",
                             ty_join(t->u.fn.params), ty_fmt(t->u.fn.ret));
    case TY_APP:
        // W.R19 B2 NOTE: the sugar's authored spelling rides the
        // SOURCE printer only (fmt.c's f_ty, which sees the parse's
        // own types); ty_fmt serves the dumps and the diagnostics —
        // the self's dump renders the chased (normalized) type, so
        // the parity law keeps this renderer normalized too
        if (!t->u.app.args || ALEN(t->u.app.args) == 0)
            return sym_str(t->u.app.name);
        return arena_sprintf(g_ar, "%s[%s]",
                             sym_str(t->u.app.name), ty_join(t->u.app.args));
    case TY_VAR:
        return sym_str(t->u.var);
    case TY_PROJ:
        // §30.3: the projection renders by its spelling
        return arena_sprintf(g_ar, "%s.%s",
                             sym_str(t->u.proj.base),
                             sym_str(t->u.proj.seat));
    case TY_DYN: {
        // §32.1: the dyn renders by its spelling — the bare form
        // for a seatless bracket, the named list otherwise
        if (!t->u.dyn_.pins || ALEN(t->u.dyn_.pins) == 0)
            return arena_sprintf(g_ar, "dyn %s",
                                 sym_str(t->u.dyn_.trait_));
        const char *acc = "";
        for (usize i = 0; i < ALEN(t->u.dyn_.pins); i++) {
            const char *one = arena_sprintf(g_ar, "%s%s = %s",
                                            i ? ", " : "",
                                            sym_str(t->u.dyn_.pins[i].name),
                                            ty_fmt(t->u.dyn_.pins[i].ty));
            acc = arena_sprintf(g_ar, "%s%s", acc, one);
        }
        return arena_sprintf(g_ar, "dyn %s[%s]",
                             sym_str(t->u.dyn_.trait_), acc);
    }
    case TY_ARRAY:
        return arena_sprintf(g_ar, "[%s; %u]",
                             ty_fmt(t->u.array.elem), t->u.array.n);
    case TY_TUPLE: {
        // the 1-tuple keeps its trailing comma — it is the only
        // thing distinguishing it from the parenthesized form
        usize n = ALEN(t->u.tuple.elems);
        if (n == 1) return arena_sprintf(g_ar, "(%s,)",
                                         ty_fmt(t->u.tuple.elems[0]));
        const char *acc = ty_fmt(t->u.tuple.elems[0]);
        for (usize i = 1; i < n; i++)
            acc = arena_sprintf(g_ar, "%s, %s", acc,
                                ty_fmt(t->u.tuple.elems[i]));
        return arena_sprintf(g_ar, "(%s)", acc);
    }
    default:
        return "?";
    }
}
