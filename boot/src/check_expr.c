// check_expr.c — expression typing (B4.2): consumer-typed literals
// with the fit law, operator typing (same-type law), `as` matrix,
// the == comparability law, calls (exact-match-unique), fields,
// indexing/slicing, §17 block/unit/divergence.

#include "check_i.h"

#include <math.h>

// ---- the fit law (type-system §1) ---------------------------------------------
//
// Integers are non-negative values; negation is an operator. The MIN
// envelope: under a unary minus a signed consumer accepts one more
// power of two (i8: 128) so `let x: i8 = -128;` parses as one law.

// CUT 11c: the width suffix's type ("usize" -> TY_USIZE …), NULL for
// SYM_NONE (a bare literal — the i32-default/want-adaptation law)
// CUT 11c law 3: the unsigned widths (a negated literal refuses)
static bool ty_unsigned(Ty *t) {
    return t->kind == TY_U8 || t->kind == TY_U16
           || t->kind == TY_U32 || t->kind == TY_U64
           || t->kind == TY_USIZE;
}

Ty *ty_of_int_suffix(Sym s) {
    if (!s.id) return NULL;
    const char *n = sym_str(s);
    if (strcmp(n, "i8") == 0) return ty_new(TY_I8);
    if (strcmp(n, "i16") == 0) return ty_new(TY_I16);
    if (strcmp(n, "i32") == 0) return ty_new(TY_I32);
    if (strcmp(n, "i64") == 0) return ty_new(TY_I64);
    if (strcmp(n, "u8") == 0) return ty_new(TY_U8);
    if (strcmp(n, "u16") == 0) return ty_new(TY_U16);
    if (strcmp(n, "u32") == 0) return ty_new(TY_U32);
    if (strcmp(n, "u64") == 0) return ty_new(TY_U64);
    if (strcmp(n, "usize") == 0) return ty_new(TY_USIZE);
    return NULL;
}

// syntax §2.2 law 3's adaptive arm (the defect-94 closure): a
// NEGATED BARE integer literal — the shape that would wrap-adopt
// the usize an index/bound site demands (a suffixed form carries
// its own law-1/law-3 refusal; the annotated-let wrap is §4's,
// pinned by params/neg_unsigned_test)
static bool is_neg_bare_lit(Node *e) {
    return e->kind == ND_UNARY && e->u.unary.op == UN_NEG
           && e->u.unary.opnd->kind == ND_INT
           && !ty_of_int_suffix(e->u.unary.opnd->u.lit.isuff);
}

bool ck_int_fits(Ty *t, u64 v, bool negated) {
    u64 bits = 0;
    bool sign = true;
    switch (t->kind) {
    case TY_I8: bits = 8; break;
    case TY_I16: bits = 16; break;
    case TY_I32: bits = 32; break;
    case TY_I64: bits = 64; break;
    case TY_U8: bits = 8; sign = false; break;
    case TY_U16: bits = 16; sign = false; break;
    case TY_U32: bits = 32; sign = false; break;
    case TY_U64: bits = 64; sign = false; break;
    case TY_USIZE: bits = 32; sign = false; break;   // wasm32
    default: return false;
    }
    u64 max;
    if (sign) max = negated ? (1ULL << (bits - 1)) : (1ULL << (bits - 1)) - 1;
    else max = bits == 64 ? UINT64_MAX : (1ULL << bits) - 1;
    return v <= max;
}

bool ck_float_fits(Ty *t, double v) {
    if (t->kind == TY_F64) return true;   // the lexer already range-checked f64
    if (t->kind != TY_F32) return false;
    float f = (float)v;
    return isfinite((double)f) && !(f == 0.0f && v != 0.0);
}

// ---- comparability (type-system §10) ----------------------------------------------


// B7.5: struct references reachable through an == operand's payload
// graph need engine steps (enum payloads compare through the child's
// step); record them for the emitter's comparison prescan
static void record_cmp_refs(Ck *c, Ty *t) {
    if (!t) return;
    if (t->kind == TY_ARRAY) {
        // W.0.2.3c: an array's struct elements need engine steps
        record_cmp_refs(c, t->u.array.elem);
        return;
    }
    if (t->kind == TY_TUPLE) {
        // defect 105: a tuple operand's struct elements need engine
        // steps too — walk through the elements
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            record_cmp_refs(c, t->u.tuple.elems[i]);
        return;
    }
    if (t->kind != TY_APP || !t->u.app.name.id) return;
    TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
    if (!ts) return;
    if (ts->decl->kind == ND_STRUCT) {
        map_put(c->cmp_demand, ptr_key(ts->decl), (void *)1);
        return;
    }
    if (ts->decl->kind != ND_ENUM) return;
    for (usize vi = 0; vi < ALEN(ts->decl->u.enum_.variants); vi++) {
        VariantDef *v = &ts->decl->u.enum_.variants[vi];
        usize nf = v->form == 1 ? ALEN(v->tuple_tys)
                  : v->form == 2 ? ALEN(v->fields) : 0;
        for (usize k = 0; k < nf; k++) {
            Ty *pt = v->form == 1 ? v->tuple_tys[k] : v->fields[k].ty;
            if (pt && pt->kind != TY_WEAK) record_cmp_refs(c, pt);
        }
    }
}
static bool slot_disables_default(Ty *t) {
    if (!t) return true;
    if (t->kind == TY_SLICE || t->kind == TY_FN || t->kind == TY_PTR
        || t->kind == TY_V128) return true;   // W.0.2.3j: the register value
    if (t->kind == TY_TUPLE) {
        // W.0.2.3b: a tuple slot disables exactly when an element
        // does — the refusal is inherited, never rescued
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (slot_disables_default(t->u.tuple.elems[i])) return true;
        return false;
    }
    if (t->kind == TY_ARRAY) {
        // W.0.2.3c: the positional twin — an array of a disabling
        // element disables, never rescued
        return slot_disables_default(t->u.array.elem);
    }
    if (t->kind == TY_APP) {
        const char *n = sym_str(t->u.app.name);
        if (strcmp(n, "Result") == 0) return true;
    }
    return false;
}


// record a generic-struct instance for the emitter (layouts,
// walkers, and comparison steps key by instance)
InstList *ck_struct_insts_of(Ck *c, Node *decl) {
    return map_get(c->struct_insts, ptr_key(decl));
}

void ck_record_struct_inst(Ck *c, Node *decl, Ty *inst) {
    if (!decl || !inst || !decl->u.struct_.gparams) return;
    if (ALEN(inst->u.app.args) != ALEN(decl->u.struct_.gparams)) return;
    InstList *il = map_get(c->struct_insts, ptr_key(decl));
    if (!il) {
        il = arena_alloc(g_ar, sizeof *il, 8);
        il->items = NULL;
        map_put(c->struct_insts, ptr_key(decl), il);
    }
    for (usize i = 0; i < ALEN(il->items); i++) {
        bool same = ALEN(il->items[i].args) == ALEN(inst->u.app.args);
        for (usize k = 0; same && k < ALEN(inst->u.app.args); k++)
            if (!ty_eq(il->items[i].args[k], inst->u.app.args[k]))
                same = false;
        if (same) return;
    }
    InstArgs ia;
    memset(&ia, 0, sizeof ia);
    for (usize k = 0; k < ALEN(inst->u.app.args); k++) {
        Ty *a = inst->u.app.args[k];
        APUSH(ia.args, a);
    }
    APUSH(il->items, ia);
    // d2: the instance's generic Drop method instantiates NOW (the
    // walker's demand is the instance, not a call — nothing else
    // would trigger the clone, and the emitter reserves instances
    // before bodies emit)
    ck_drop_inst_for(c, decl, inst);
}

Map *ck_slice_elems(Ck *c) {
    return c->slice_elems;
}

// the pure managed-aggregate probe (the checker's own — no Em):
// any element that is a buffer, a struct ref, an rc cell, or an
// enum instance makes the aggregate managed (an enum element's
// own managed-ness settles at EMIT time — the walker's aggregate
// arm classifies there; over-registering an all-scalar-payload
// enum's tuple only stamps a walker whose body emits nothing)
bool ck_agg_managed_probe(Ck *c, Ty *t) {
    (void)c;
    if (!t) return false;
    if (t->kind == TY_TUPLE) {
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (ck_agg_managed_probe(c, t->u.tuple.elems[i]))
                return true;
        return false;
    }
    if (t->kind == TY_ARRAY)
        return ck_agg_managed_probe(c, t->u.array.elem);
    if (t->kind == TY_STRING || t->kind == TY_SLICE) return true;
    if (t->kind == TY_SHARED || t->kind == TY_ATOMIC) return true;
    // any named type registers: struct refs and enum instances are
    // the managed classes, and over-registering a never-managed
    // named kind only stamps a walker whose body emits nothing
    // (the emit-side classification is the authority — the probe
    // never resolves names, so an instantiation's substituted
    // tuple cannot crash the lookup)
    if (t->kind == TY_APP && t->u.app.name.id) return true;
    return false;
}

// record a managed slice element kind (the emitter's per-kind
// slice walker family); struct refs need per-element release at the
// block's death. Enum rows are borrows (0.1.0) and register none —
// a MANAGED tuple/array element registers its per-cell walker (the
// inline-aggregate conversion; a non-managed aggregate still
// borrows). The W.0.2.3h cells (§27) are
// rc-managed single-lane references: they register, and their
// walker release rides the counting pick (k_drop_of — atomic for
// Shared, plain for the single-owner Atomic slot).
void ck_record_slice_elem(Ck *c, Ty *elem) {
    if (!elem) return;
    // D1 §32.1 (the container cut): a dyn element is the vtable
    // pair riding as one reference cell — the same registering
    // class as the §27 cells (the per-cell k.release dispatches
    // the shared pair walker through the header's vt record)
    bool cell = elem->kind == TY_SHARED || elem->kind == TY_ATOMIC
                || elem->kind == TY_DYN;
    // the inline-aggregate conversion: a managed tuple/array
    // element kind registers its per-cell walker (the aggregate
    // walk at the row stride — a non-managed aggregate still
    // borrows, registering nothing)
    bool agg = (elem->kind == TY_TUPLE || elem->kind == TY_ARRAY)
               && ck_agg_managed_probe(c, elem);
    if (!cell && !agg && elem->kind != TY_APP) return;
    // the S1.3 experiment: enum element kinds REGISTER (the
    // elem-walker root's reproduction — slice_walker_of gates the
    // stamp on the emit-side managed classification; a registered
    // but non-managed enum only emits a walker whose body's
    // variants all skip)
    const char *key = ty_fmt(elem);
    if (map_get(c->slice_elems, key)) return;
    map_put(c->slice_elems, key, elem);
    Ty *keep = elem;
    APUSH(c->slice_elem_list, keep);
}

// Pure (diagnostic-free) probes of the default laws — satisfaction
// asks "can the default ever apply", the reported errors live in
// ty_comparable/ck_hashable at the use site.
static bool slot_disables_pure(Ty *t) {
    if (!t) return true;
    if (t->kind == TY_SLICE || t->kind == TY_FN) return true;
    if (t->kind == TY_ARRAY) return slot_disables_pure(t->u.array.elem);
    if (t->kind == TY_TUPLE) {
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (slot_disables_pure(t->u.tuple.elems[i])) return true;
        return false;
    }
    if (t->kind == TY_APP) {
        const char *n = sym_str(t->u.app.name);
        if (strcmp(n, "Result") == 0) return true;
    }
    return false;
}

bool ck_default_eq_ok(Ck *c, Ty *t) {
    (void)c;
    if (!t || t->kind != TY_APP) return false;
    const char *n = sym_str(t->u.app.name);
    if (strcmp(n, "Result") == 0) return false;
    if (strcmp(n, "Option") == 0) {
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            if (slot_disables_pure(t->u.app.args[i])) return false;
        return true;
    }
    TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
    if (ts && ts->decl->kind == ND_STRUCT) {
        for (usize i = 0; i < ALEN(ts->decl->u.struct_.fields); i++) {
            Ty *ft = ts->decl->u.struct_.fields[i].ty;
            if (ft && ft->kind == TY_WEAK) continue;
            if (slot_disables_pure(ft)) return false;
        }
        return true;
    }
    if (ts && ts->decl->kind == ND_ENUM) {
        for (usize v = 0; v < ALEN(ts->decl->u.enum_.variants); v++) {
            VariantDef *vd = &ts->decl->u.enum_.variants[v];
            for (usize k = 0; k < ALEN(vd->tuple_tys); k++)
                if (slot_disables_pure(vd->tuple_tys[k])) return false;
            for (usize k = 0; k < ALEN(vd->fields); k++)
                if (slot_disables_pure(vd->fields[k].ty)) return false;
        }
        return true;
    }
    return false;
}

bool ck_default_hash_ok(Ck *c, Ty *t) {
    return ck_default_eq_ok(c, t);
}

// May `t` ever take `==`? (locked list + disabled-default slots in
// aggregates; impl Eq routes around the disabled default — B4.4.)
static bool ty_comparable(Ck *c, Ty *t, Node *at) {
    if (!t) return false;
    switch (t->kind) {
    case TY_BOOL: case TY_STRING:
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
    case TY_F32: case TY_F64:
        return true;
    case TY_DYN:
        // §32.3's never-list: the pair is compiler-materialized,
        // no impl can target it
        diag_err(at->span, "dyn values are never comparable "
                 "(type-system §32.3)");
        return false;
    case TY_SLICE:
        diag_err(at->span, "slices are never comparable ([]%s)",
                 ty_fmt(t->u.elem));
        return false;
    case TY_FN:
        diag_err(at->span, "fn types are never comparable");
        return false;
    case TY_PTR:
        // W.R11: addresses are unobservable (spec §1.5); a raw ptr
        // compares to nothing — not even to itself
        diag_err(at->span, "ptr types are never comparable (addresses "
                 "are unobservable)");
        return false;
    case TY_V128:
        // W.0.2.3j: the lane arrangement is the operator's, never
        // the type's — a register compares lane-wise or not at all
        diag_err(at->span, "v128 values are never comparable "
                 "(extract the lanes and compare there)");
        return false;
    case TY_TUPLE: {
        // W.0.2.3b: slotwise default, elementwise — a disabling
        // element disables the whole tuple and no impl can rescue
        // it (operator-trait impls target struct/enum only)
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            if (slot_disables_default(t->u.tuple.elems[i])) {
                diag_err(at->span, "tuple '%s' has a never-comparable "
                         "element ('%s')", ty_fmt(t),
                         ty_fmt(t->u.tuple.elems[i]));
                return false;
            }
            record_cmp_refs(c, t->u.tuple.elems[i]);
        }
        return true;
    }
    case TY_ARRAY: {
        // W.0.2.3c: slotwise in element order — the tuple law
        // applied to N identical positions (no impl can target an
        // array)
        if (slot_disables_default(t->u.array.elem)) {
            diag_err(at->span, "array '%s' has a never-comparable "
                     "element ('%s')", ty_fmt(t),
                     ty_fmt(t->u.array.elem));
            return false;
        }
        record_cmp_refs(c, t->u.array.elem);
        return true;
    }
    case TY_WEAK:
        diag_err(at->span, "weak views are never comparable; compare get()");
        return false;
    case TY_SHARED:
    case TY_ATOMIC:
        diag_err(at->span, "'%s' is never comparable (the §27 "
                 "never-list)", ty_fmt(t));
        return false;
    case TY_APP: {
        const char *n = sym_str(t->u.app.name);
        if (strcmp(n, "Result") == 0) {
            diag_err(at->span, "Result is never comparable");
            return false;
        }
        if (strcmp(n, "Option") == 0) {
            // an instance's args are the payload graph: a disabling
            // arg disables; struct-ref args need engine steps
            for (usize i = 0; i < ALEN(t->u.app.args); i++) {
                if (slot_disables_default(t->u.app.args[i])) {
                    diag_err(at->span, "Option[%s] has a "
                             "never-comparable payload; impl Eq in "
                             "the home module to compare",
                             ty_fmt(t->u.app.args[i]));
                    return false;
                }
                record_cmp_refs(c, t->u.app.args[i]);
            }
            return true;
        }
        // a visible impl Eq replaces the default entirely (§15) —
        // admission-wise the default already said yes; this documents
        // where part 4's dispatch hooks in
        TypeSym *eqts = map_get(c->pre->types, "Eq");
        if (eqts && ck_impl_visible(c, eqts->decl, t, c->cur_mod))
            return true;
        // user aggregate: any slice/fn/Result slot disables the default
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        if (ts && ts->decl->kind == ND_STRUCT) {
            for (usize i = 0; i < ALEN(ts->decl->u.struct_.fields); i++) {
                Ty *ft = ts->decl->u.struct_.fields[i].ty;
                if (ft && ft->kind == TY_WEAK) continue;   // invisible slots
                if (slot_disables_default(ft)) {
                    diag_err(at->span,
                             "'%s' has a never-comparable slot ('%s'); "
                             "impl Eq in its home module to compare",
                             n, sym_str(ts->decl->u.struct_.fields[i].name));
                    return false;
                }
            }
            // W.R4 T2: == on a struct records comparison demand so
            // the step prescan seeds from USE, not from field shape
            // (the mirror registers at its == lowering sites the
            // same way). Managed instances ride the engine; a
            // scalar-only instance compares inline and its step,
            // if emitted, simply goes unreferenced.
            record_cmp_refs(c, t);
            return true;
        }
        if (ts && ts->decl->kind == ND_ENUM) {
            for (usize v = 0; v < ALEN(ts->decl->u.enum_.variants); v++) {
                VariantDef *vd = &ts->decl->u.enum_.variants[v];
                for (usize k = 0; k < ALEN(vd->tuple_tys); k++)
                    if (slot_disables_default(vd->tuple_tys[k])) {
                        diag_err(at->span,
                                 "'%s' has a never-comparable slot (variant '%s'); "
                                 "impl Eq in its home module to compare",
                                 n, sym_str(vd->name));
                        return false;
                    }
                for (usize k = 0; k < ALEN(vd->fields); k++)
                    if (slot_disables_default(vd->fields[k].ty)) {
                        diag_err(at->span,
                                 "'%s' has a never-comparable slot (variant '%s'); "
                                 "impl Eq in its home module to compare",
                                 n, sym_str(vd->name));
                        return false;
                    }
            }
            // payload struct references need engine steps, from the
            // declaration's payload graph and the instance's args
            record_cmp_refs(c, t);
            for (usize i = 0; i < ALEN(t->u.app.args); i++)
                record_cmp_refs(c, t->u.app.args[i]);
            return true;
        }
        return true;
    }
    case TY_VAR: {
        // a tvar compares only through an Eq bound on its generic
        // parameter (the fn's own [T: Eq, ...] prefix, or a generic
        // impl's — ck_tvar_has_bound answers both, and its A1
        // supertrait closure makes [T: Sub] with `trait Sub: Eq`
        // carry the license)
        if (ck_tvar_has_bound(c, t->u.var, intern("Eq"))) return true;
        diag_err(at->span, "comparing '%s' requires an Eq bound "
                 "([%s: Eq, ...])", sym_str(t->u.var), sym_str(t->u.var));
        return false;
    }
    default:
        return false;
    }
}


// May `t` take the default hash? (§15: the never-list, disabling
// slots, and the retire law — an impl Eq without an impl Hash kills
// the default; the caller has ruled a visible impl Hash out)
bool ck_hashable(Ck *c, Ty *t, Node *at) {
    if (!t) return false;
    switch (t->kind) {
    case TY_BOOL: case TY_STRING:
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
    case TY_F32: case TY_F64:
        return true;
    case TY_DYN:
        // §32.3's never-list: the pair is compiler-materialized,
        // no impl can target it
        diag_err(at->span, "dyn values are never hashable "
                 "(type-system §32.3)");
        return false;
    case TY_SLICE:
        diag_err(at->span, "slices are never hashable");
        return false;
    case TY_FN:
        diag_err(at->span, "fn types are never hashable");
        return false;
    case TY_WEAK:
        diag_err(at->span, "weak views are never hashable");
        return false;
    case TY_SHARED:
    case TY_ATOMIC:
        diag_err(at->span, "'%s' is never hashable (the §27 "
                 "never-list)", ty_fmt(t));
        return false;
    case TY_TUPLE: {
        // W.0.2.3b: the congruent default — hashable exactly when
        // comparable (a disabling element disables both)
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++) {
            if (slot_disables_default(t->u.tuple.elems[i])) {
                diag_err(at->span, "tuple '%s' has a never-hashable "
                         "element ('%s')", ty_fmt(t),
                         ty_fmt(t->u.tuple.elems[i]));
                return false;
            }
            record_cmp_refs(c, t->u.tuple.elems[i]);
        }
        return true;
    }
    case TY_ARRAY: {
        // W.0.2.3c: the congruent default, positionally
        if (slot_disables_default(t->u.array.elem)) {
            diag_err(at->span, "array '%s' has a never-hashable "
                     "element ('%s')", ty_fmt(t),
                     ty_fmt(t->u.array.elem));
            return false;
        }
        record_cmp_refs(c, t->u.array.elem);
        return true;
    }
    case TY_APP: {
        const char *n = sym_str(t->u.app.name);
        if (strcmp(n, "Result") == 0) {
            diag_err(at->span, "Result is never hashable");
            return false;
        }
        // an impl Eq retires the default hash (§15) — a USER impl,
        // not the native default satisfaction (a derived Eq IS the
        // default — §25's exception)
        TypeSym *eqts = map_get(c->pre->types, "Eq");
        if (eqts && ck_impl_visible_hand(c, eqts->decl, t, c->cur_mod)) {
            diag_err(at->span, "'%s' has an impl Eq without an impl "
                     "Hash — the default hash is retired", n);
            return false;
        }
        if (strcmp(n, "Option") == 0) {
            for (usize i = 0; i < ALEN(t->u.app.args); i++) {
                if (slot_disables_default(t->u.app.args[i])) {
                    diag_err(at->span, "Option[%s] has a "
                             "never-hashable payload",
                             ty_fmt(t->u.app.args[i]));
                    return false;
                }
                record_cmp_refs(c, t->u.app.args[i]);
            }
            return true;
        }
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        if (ts && ts->decl->kind == ND_STRUCT) {
            for (usize i = 0; i < ALEN(ts->decl->u.struct_.fields); i++) {
                Ty *ft = ts->decl->u.struct_.fields[i].ty;
                if (ft && ft->kind == TY_WEAK) continue;   // invisible
                if (slot_disables_default(ft)) {
                    diag_err(at->span,
                             "'%s' has a never-hashable slot ('%s'); "
                             "impl Hash in its home module to hash",
                             n, sym_str(ts->decl->u.struct_.fields[i].name));
                    return false;
                }
            }
            // the engine hashes through a step even when the struct
            // is scalar-only
            map_put(c->cmp_demand, ptr_key(ts->decl), (void *)1);
            return true;
        }
        if (ts && ts->decl->kind == ND_ENUM) {
            for (usize v = 0; v < ALEN(ts->decl->u.enum_.variants); v++) {
                VariantDef *vd = &ts->decl->u.enum_.variants[v];
                for (usize k = 0; k < ALEN(vd->tuple_tys); k++)
                    if (slot_disables_default(vd->tuple_tys[k])) {
                        diag_err(at->span,
                                 "'%s' has a never-hashable slot "
                                 "(variant '%s')",
                                 n, sym_str(vd->name));
                        return false;
                    }
                for (usize k = 0; k < ALEN(vd->fields); k++)
                    if (slot_disables_default(vd->fields[k].ty)) {
                        diag_err(at->span,
                                 "'%s' has a never-hashable slot "
                                 "(variant '%s')",
                                 n, sym_str(vd->name));
                        return false;
                    }
            }
            record_cmp_refs(c, t);
            for (usize i = 0; i < ALEN(t->u.app.args); i++)
                record_cmp_refs(c, t->u.app.args[i]);
            return true;
        }
        return true;
    }
    case TY_VAR: {
        // the fn's (or its impl's) bound licenses hashing; the A1
        // supertrait closure rides ck_tvar_has_bound
        if (ck_tvar_has_bound(c, t->u.var, intern("Hash"))) return true;
        diag_err(at->span, "hashing '%s' requires a Hash bound "
                 "([%s: Hash, ...])", sym_str(t->u.var), sym_str(t->u.var));
        return false;
    }
    default:
        return false;
    }
}

// The §16 printable law: text kinds natively; aggregates through a
// visible impl Show; slices/fn/weak/Option/Result are locked out.
bool ck_ty_printable(Ck *c, Ty *t, Node *at) {
    if (!t) return false;
    switch (t->kind) {
    case TY_BOOL: case TY_STRING:
    case TY_I8: case TY_I16: case TY_I32: case TY_I64:
    case TY_U8: case TY_U16: case TY_U32: case TY_U64: case TY_USIZE:
    case TY_F32: case TY_F64:
        return true;
    case TY_DYN:
        // §32.3's never-list: the underlying object's Show is
        // reachable only through the concrete type, never the dyn
        diag_err(at->span, "dyn values are never printable "
                 "(type-system §32.3)");
        return false;
    case TY_SLICE:
        diag_err(at->span, "slices are never printable");
        return false;
    case TY_FN:
        diag_err(at->span, "fn values are never printable");
        return false;
    case TY_PTR:
        diag_err(at->span, "ptr values are never printable");
        return false;
    case TY_V128:
        diag_err(at->span, "v128 values are never printable (extract "
                 "the lanes and print those)");
        return false;
    case TY_WEAK:
        diag_err(at->span, "weak views are never printable");
        return false;
    case TY_SHARED:
    case TY_ATOMIC:
        diag_err(at->span, "'%s' is never printable (the §27 "
                 "never-list)", ty_fmt(t));
        return false;
    case TY_TUPLE: {
        // W.0.2.3b: the builtin rendering — printable exactly when
        // every element is (never overridable; no impl can target
        // a tuple)
        for (usize i = 0; i < ALEN(t->u.tuple.elems); i++)
            if (!ck_ty_printable(c, t->u.tuple.elems[i], at)) return false;
        return true;
    }
    case TY_ARRAY:
        // W.0.2.3c: the slice-literal rendering law, positionally
        return ck_ty_printable(c, t->u.array.elem, at);
    case TY_APP: {
        const char *n = sym_str(t->u.app.name);
        if (strcmp(n, "Option") == 0 || strcmp(n, "Result") == 0) {
            diag_err(at->span, "%s is never printable", n);
            return false;
        }
        TypeSym *sts = map_get(c->pre->types, "Show");
        if (sts && ck_satisfies(c, sts->decl, t, c->cur_mod)) {
            // pre-instantiate the routing fn now: the emitter's {}
            // walk resolves to_str per arg at emit time, after the
            // reserve pass — the clone must already be registered
            ck_impl_method(c, "Show", t, c->cur_mod, "to_str");
            return true;
        }
        diag_err(at->span, "'%s' is not printable (no visible Show impl)", n);
        return false;
    }
    case TY_VAR: {
        // a bound licenses its own trait's operators (§8): a Show
        // bound on the fn's (or its impl's) generic parameter makes
        // the variable printable in the abstract body; the
        // monomorphized clone re-checks against the concrete type.
        // ck_tvar_has_bound answers both seats and closes over the
        // A1 supertrait set
        if (ck_tvar_has_bound(c, t->u.var, intern("Show"))) return true;
        diag_err(at->span, "'%s' is not printable ([%s: Show, ...] "
                 "licenses printing)", sym_str(t->u.var), sym_str(t->u.var));
        return false;
    }
    default:
        return false;
    }
}

static bool is_comparison(BinOp op) {
    return op == OP_LT || op == OP_LE || op == OP_GT || op == OP_GE
           || op == OP_EQ || op == OP_NE;
}

// Resolve enum variants in expression paths: [Enum, Variant] or
// [mod, Enum, Variant]. A bare name resolves by the consumer type
// (try_bare_variant, syntax §6.2/type-system §18).
static Sem *try_variant_segs(Ck *c, Node *e, Sym *segs);

Sem *try_variant_path(Ck *c, Node *e) {
    Sym *segs = e->u.path.segs;
    if (ALEN(segs) < 2) return NULL;
    return try_variant_segs(c, e, segs);
}

// A bare variant constructor, resolved by its consumer type —
// `Ok(1)` in a `Result[..]` position, `None` in an `Option[..]`
// position, `Red` in a `Color` position. The matched enum is the
// expected type's; there is no variant scope (`use` imports types,
// not variants, module-system §2). Ordinary bindings and functions
// still win, so callers try this only as a fallback.
Sem *try_bare_variant(Ck *c, Node *e, Sym name, Ty *want) {
    if (!want || want->kind != TY_APP) return NULL;
    TypeSym *ts = ck_lookup_type(c, c->cur_mod, want->u.app.name);
    if (!ts) return NULL;
    if (ts->home != c->cur_mod && !module_visible(c, ts->home)) return NULL;
    Node *en = ts->decl->kind == ND_ENUM ? ts->decl : NULL;
    if (!en) return NULL;
    for (usize v = 0; v < ALEN(en->u.enum_.variants); v++) {
        if (!sym_eq(en->u.enum_.variants[v].name, name)) continue;
        Sem *s = sem_of(e);
        s->enum_decl = en;
        s->variant = &en->u.enum_.variants[v];
        s->home = ts->home;
        s->ty = want;
        return s;
    }
    return NULL;
}

// The enum a bare variant name belongs to, for the no-consumer
// diagnostic: the prelude's Option/Result cover the common case.
const char *prelude_variant_owner(Ck *c, Sym name) {
    const char *owners[2] = { "Option", "Result" };
    for (usize i = 0; i < 2; i++) {
        TypeSym *ts = map_get(c->pre->types, owners[i]);
        if (!ts || ts->decl->kind != ND_ENUM) continue;
        Node *en = ts->decl;
        for (usize v = 0; v < ALEN(en->u.enum_.variants); v++)
            if (sym_eq(en->u.enum_.variants[v].name, name))
                return owners[i];
    }
    return NULL;
}

// A dotted shape x.m where x is a path: the variant path is the
// receiver's segments plus the dotted name (method or field).
Sem *try_variant_dotted(Ck *c, Node *e, Node *recv, Sym name) {
    if (!recv || recv->kind != ND_PATH) return NULL;
    Sym *combined = NULL;
    for (usize i = 0; i < ALEN(recv->u.path.segs); i++)
        APUSH(combined, recv->u.path.segs[i]);
    APUSH(combined, name);
    return try_variant_segs(c, e, combined);
}

Sem *try_variant_method(Ck *c, Node *e) {
    return try_variant_dotted(c, e, e->u.method.recv, e->u.method.name);
}

static Sem *try_variant_segs(Ck *c, Node *e, Sym *segs) {
    // try each split point: the final segment is the variant name,
    // the prefix names the enum (possibly module-qualified)
    {
        usize nsegs = ALEN(segs);
        for (usize split = nsegs - 1; split >= 1; split--) {
        TypeSym *ts = NULL;
        if (split == 1) {
            ts = ck_lookup_type(c, c->cur_mod, segs[0]);
            if (ts && ts->home != c->cur_mod && !module_visible(c, ts->home)) ts = NULL;
        } else if (split == 2) {
            // module-qualified enum
            Binding *b = map_get(c->cur_mod->imports, sym_str(segs[0]));
            if (b && b->kind == BIND_MODULE) {
                ModSyms *ms = ck_syms_of(c, b->m);
                ts = ms ? map_get(ms->types, sym_str(segs[1])) : NULL;
            }
        } else {
            break;
        }
            if (!ts || ts->decl->kind != ND_ENUM) continue;
            Node *en = ts->decl;
            for (usize v = 0; v < ALEN(en->u.enum_.variants); v++) {
                if (!sym_eq(en->u.enum_.variants[v].name, segs[ALEN(segs) - 1]))
                    continue;
                Sem *s = sem_of(e);
                s->enum_decl = en;
                s->variant = &en->u.enum_.variants[v];
                s->home = ts->home;
                // the ctor's type is the enum instance (type args from
                // payload unification — generic enums ride B4.4; plain now)
                s->ty = ty_app(en->u.enum_.name, NULL);
                return s;
            }
        }
    }
    return NULL;
}

// ---- the expression walk --------------------------------------------------------------

// An explicit type argument resolves through the enclosing generic
// context: a bracket ident naming a gparam of the fn (or of the
// enclosing generic impl) is that tvar — a bare name would
// otherwise read as a nullary type path and never unify.
// F4b (§23 law 7): the computed array index's purity laws — the
// receiver is a side-effect-free lvalue (a binding, a field
// chain, an index chain), the index a side-effect-free
// expression (paths, literals, pure arithmetic): the select
// chain re-reads both in every arm
static bool ix_pure_lvalue(Node *n) {
    while (n) {
        switch (n->kind) {
        case ND_PATH:
            return true;
        case ND_FIELD:
            n = n->u.field.recv;
            continue;
        case ND_INDEX:
            n = n->u.index.recv;
            continue;
        default:
            return false;
        }
    }
    return false;
}

static bool ix_pure_expr(Node *n) {
    if (!n) return false;
    switch (n->kind) {
    case ND_PATH:
    case ND_INT:
        return true;
    case ND_FIELD:
        return ix_pure_expr(n->u.field.recv);
    case ND_BINARY:
        return ix_pure_expr(n->u.binary.l)
               && ix_pure_expr(n->u.binary.r);
    default:
        return false;
    }
}

// the chain builder: arm c compares the index to c and reads the
// LITERAL lane (the comptime fast path), the arity-th arm is the
// runtime bounds check (the slice OOB family's own text)
static Node *f4b_str_lit(Span sp, const char *s) {
    Node *n = node_new(ND_STRING, sp);
    n->u.lit.sval = arena_strdup(g_ar, s);
    n->u.lit.slen = strlen(s);
    return n;
}

static Node *f4b_mk_int(u64 v) {
    Node *n = node_new(ND_INT, SPAN_NONE);
    n->u.lit.ival = v;
    return n;
}

static Node *f4b_mk_bin(Node *l, BinOp op, Node *r) {
    Node *n = node_new(ND_BINARY, SPAN_NONE);
    n->u.binary.l = l;
    n->u.binary.op = op;
    n->u.binary.r = r;
    return n;
}

// an arm's block: no statements, the expression as the tail
// (the if seat's blocks; ck_block threads the want to the tail)
static Node *f4b_tail_block(Node *expr) {
    Node *b = node_new(ND_BLOCK, SPAN_NONE);
    b->u.block.tail = expr;
    return b;
}

static Node *f4b_panic(Span sp) {
    Node *p = node_new(ND_PANIC, sp);
    p->u.expr1 = f4b_str_lit(sp, "index out of bounds");
    return f4b_tail_block(p);
}

static Node *array_select_chain(Node *recv, Node *idx, u32 arity,
                                u32 c, Span sp) {
    Node *lit = node_new(ND_INDEX, SPAN_NONE);
    lit->u.index.recv = recv;
    lit->u.index.idx = f4b_mk_int(c);
    Node *ifn = node_new(ND_IF, sp);
    ifn->u.if_.cond = f4b_mk_bin(idx, OP_EQ, f4b_mk_int(c));
    ifn->u.if_.then_blk = f4b_tail_block(lit);
    if (c + 1 >= arity)
        ifn->u.if_.else_blk = f4b_panic(sp);
    else
        ifn->u.if_.else_blk = array_select_chain(recv, idx, arity,
                                                 c + 1, sp);
    return ifn;
}

Ty *ck_resolve_targ(Ck *c, Ty *raw) {
    if (!raw) return raw;
    if (raw->kind == TY_APP && !ALEN(raw->u.app.args)) {
        Node *fn = c->cur ? c->cur->fn : NULL;
        if (fn)
            for (usize i = 0; i < ALEN(fn->u.fn.gparams); i++)
                if (sym_eq(fn->u.fn.gparams[i].name, raw->u.app.name))
                    return ty_var(raw->u.app.name);
        if (fn && fn->u.fn.owner.id) {
            extern Node *ck_impl_of_method(Node *method);
            Node *im = ck_impl_of_method(fn);
            if (im)
                for (usize i = 0; i < ALEN(im->u.impl_.targs); i++)
                    if (sym_eq(im->u.impl_.targs[i], raw->u.app.name))
                        return ty_var(raw->u.app.name);
        }
        return raw;
    }
    // F3's find: the resolution RECURSES structurally — a gparam
    // under wrappers rode the nullary trap before (Box[(A, B)]'s
    // tuple members stayed raw nullary Apps and the body's return
    // read render-identically wrong). The self road's ty_gparamize
    // walks the same kinds; this is boot's twin made whole.
    switch (raw->kind) {
    case TY_APP: {
        if (!raw->u.app.args) return raw;
        bool changed = false;
        Ty **as = NULL;
        for (usize i = 0; i < ALEN(raw->u.app.args); i++) {
            Ty *a = ck_resolve_targ(c, raw->u.app.args[i]);
            if (a != raw->u.app.args[i]) changed = true;
            APUSH(as, a);
        }
        return changed ? ty_app(raw->u.app.name, as) : raw;
    }
    case TY_TUPLE: {
        bool changed = false;
        Ty **es = NULL;
        for (usize i = 0; i < ALEN(raw->u.tuple.elems); i++) {
            Ty *e2 = ck_resolve_targ(c, raw->u.tuple.elems[i]);
            if (e2 != raw->u.tuple.elems[i]) changed = true;
            APUSH(es, e2);
        }
        return changed ? ty_tuple(es) : raw;
    }
    case TY_FN: {
        bool changed = false;
        Ty **ps = NULL;
        for (usize i = 0; i < ALEN(raw->u.fn.params); i++) {
            Ty *p = ck_resolve_targ(c, raw->u.fn.params[i]);
            if (p != raw->u.fn.params[i]) changed = true;
            APUSH(ps, p);
        }
        Ty *r = ck_resolve_targ(c, raw->u.fn.ret);
        if (r != raw->u.fn.ret) changed = true;
        return changed ? ty_fn(ps, r) : raw;
    }
    case TY_SLICE: {
        Ty *e = ck_resolve_targ(c, raw->u.elem);
        return e == raw->u.elem ? raw : ty_slice(e);
    }
    case TY_WEAK: {
        Ty *e = ck_resolve_targ(c, raw->u.elem);
        return e == raw->u.elem ? raw : ty_weak(e);
    }
    case TY_SHARED: {
        Ty *e = ck_resolve_targ(c, raw->u.elem);
        return e == raw->u.elem ? raw : ty_shared(e);
    }
    case TY_ATOMIC: {
        Ty *e = ck_resolve_targ(c, raw->u.elem);
        return e == raw->u.elem ? raw : ty_atomic(e);
    }
    default:
        return raw;
    }
}

// A make element type resolves like an annotation: bare generic
// names (fn params, grafted owner params, impl targs) are type
// variables, not nullary type paths — the raw parse leaves TY_APP
// nodes that never unify against the variables ('T' vs 'T').
// ck_resolve_targ recurses structurally now (F3's find), so this
// seat is the plain delegation.
static Ty *ck_resolve_make_elem(Ck *c, Ty *t) {
    return ck_resolve_targ(c, t);
}

Ty *ck_expr(Ck *c, Node *e, Ty *want) {
    if (!e) return ty_err();
    Sem *s = sem_of(e);

    switch (e->kind) {
    case ND_INT: {
    {
        // CUT 11c: an explicit width suffix TYPES the literal — no
        // i32 default, no want-adaptation (explicit is explicit;
        // `1usize` at an i32 site is a width mismatch by §1/§13),
        // and the fit rule rides the suffix as its own consumer
        Ty *suf_t = ty_of_int_suffix(e->u.lit.isuff);
        if (suf_t) {
            if (!ck_int_fits(suf_t, e->u.lit.ival, false)) {
                diag_err(e->span, "integer literal %llu does not fit '%s'",
                         (unsigned long long)e->u.lit.ival, ty_fmt(suf_t));
                return sem_set(e, ty_err())->ty;
            }
            return sem_set(e, suf_t)->ty;
        }
    }
        Ty *t = want && ty_is_int(want) ? want : NULL;
        if (!t) {
            t = ty_new(TY_I32);   // no consumer: i32 default
        } else {
            s->literal_consumer = true;
        }
        if (!ck_int_fits(t, e->u.lit.ival, false)) {
            diag_err(e->span, "integer literal %llu does not fit '%s'",
                     (unsigned long long)e->u.lit.ival, ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        return sem_set(e, t)->ty;
    }
    case ND_FLOAT: {
        Ty *t = want && ty_is_float(want) ? want : ty_new(TY_F64);
        if (!ck_float_fits(t, e->u.lit.fval)) {
            diag_err(e->span, "float literal out of range for '%s'", ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        return sem_set(e, t)->ty;
    }
    case ND_BOOL:
        return sem_set(e, ty_new(TY_BOOL))->ty;
    case ND_STRING:
        return sem_set(e, ty_new(TY_STRING))->ty;

    case ND_PATH: {
        Sem *r = ck_resolve_path(c, c->cur_mod, e->u.path.segs);
        if (r && r->local && c->cur && c->cur->closure) {
            // capture: the binding lives beyond the closure frame
            ck_note_path_capture(c, r, e);
        }
        if (r && r->local && r->loc && r->loc->consumed) {
            // §28.2-2: the Iterator operand moved into its for —
            // the value is exhausted (or still driving the loop);
            // rebind with a fresh 'let' before the 'for' to keep it
            diag_err(e->span, "'%s' was moved into its 'for' loop — "
                     "rebind a copy before the loop to use it after",
                     sym_str(e->u.path.segs[ALEN(e->u.path.segs) - 1]));
            return sem_set(e, ty_err())->ty;
        }
        if (!r) r = try_variant_path(c, e);
        // a bare variant constructor by the consumer type (None, Red)
        if (!r && ALEN(e->u.path.segs) == 1)
            r = try_bare_variant(c, e, e->u.path.segs[0], want);
        if (!r) {
            Sym nm = e->u.path.segs[ALEN(e->u.path.segs) - 1];
            const char *owner = ALEN(e->u.path.segs) == 1
                                ? prelude_variant_owner(c, nm) : NULL;
            if (owner)
                diag_err(e->span, "cannot infer the enum for bare variant "
                         "'%s' (annotate the consumer, or write '%s.%s')",
                         sym_str(nm), owner, sym_str(nm));
            else
                diag_err(e->span, "unknown name '%s'", sym_str(nm));
            return sem_set(e, ty_err())->ty;
        }
        if (r->item && (r->item->kind == ND_STRUCT || r->item->kind == ND_ENUM
                        || r->item->kind == ND_TRAIT)) {
            diag_err(e->span, "'%s' is a type, not a value",
                     sym_str(e->u.path.segs[ALEN(e->u.path.segs) - 1]));
            return sem_set(e, ty_err())->ty;
        }
        *s = *r;
        return s->ty;
    }

    case ND_UNARY: {
        if (e->u.unary.op == UN_NEG
            && e->u.unary.opnd->kind == ND_INT) {
            // CUT 11c: the negated suffixed literal — the suffix
            // types it outright, the want never applies. Law 3: an
            // unsigned suffix has no negative value to name
            Ty *suf_t = ty_of_int_suffix(e->u.unary.opnd->u.lit.isuff);
            if (suf_t) {
                if (ty_unsigned(suf_t)) {
                    diag_err(e->span, "a negated literal cannot be '%s'",
                             ty_fmt(suf_t));
                    return sem_set(e, ty_err())->ty;
                }
                if (!ck_int_fits(suf_t, e->u.unary.opnd->u.lit.ival, true)) {
                    diag_err(e->span, "integer literal -%llu does not fit "
                             "'%s'", (unsigned long long)
                             e->u.unary.opnd->u.lit.ival, ty_fmt(suf_t));
                    return sem_set(e, ty_err())->ty;
                }
                // the inner literal types too — the emitter seats it
                // by its own sem (an untyped inner once rode the i32
                // lane into an i64 neg-by-mul; the module refused)
                sem_set(e->u.unary.opnd, suf_t)->literal_consumer = true;
                return sem_set(e, suf_t)->ty;
            }
        }
        if (e->u.unary.op == UN_NEG
            && e->u.unary.opnd->kind == ND_INT && want && ty_is_int(want)) {
            // the MIN envelope: the negated literal fits one power up
            Ty *t = want;
            if (!ck_int_fits(t, e->u.unary.opnd->u.lit.ival, true)) {
                diag_err(e->span, "integer literal -%llu does not fit '%s'",
                         (unsigned long long)e->u.unary.opnd->u.lit.ival,
                         ty_fmt(t));
                return sem_set(e, ty_err())->ty;
            }
            sem_set(e->u.unary.opnd, t)->literal_consumer = true;
            return sem_set(e, t)->ty;
        }
        Ty *t = ck_expr(c, e->u.unary.opnd, want);
        if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
        switch (e->u.unary.op) {
        case UN_NEG:
            if (!ty_is_int(t) && !ty_is_float(t)) {
                diag_err(e->span, "unary '-' needs a number, got '%s'", ty_fmt(t));
                return sem_set(e, ty_err())->ty;
            }
            break;
        case UN_NOT:
            if (t->kind != TY_BOOL) {
                diag_err(e->span, "'!' needs bool, got '%s'", ty_fmt(t));
                return sem_set(e, ty_err())->ty;
            }
            break;
        case UN_BITNOT:
            if (!ty_is_int(t)) {
                diag_err(e->span, "'~' needs an integer, got '%s'", ty_fmt(t));
                return sem_set(e, ty_err())->ty;
            }
            break;
        }
        return sem_set(e, t)->ty;
    }

    case ND_BINARY: {
        BinOp op = e->u.binary.op;
        if (op == OP_AND || op == OP_OR) {
            Ty *l = ck_expr(c, e->u.binary.l, ty_new(TY_BOOL));
            Ty *r = ck_expr(c, e->u.binary.r, ty_new(TY_BOOL));
            // poisoned/diverging operands absorb silently (§17)
            if (l->kind != TY_BOOL && !ty_is_err(l))
                diag_err(e->u.binary.l->span, "&&/|| need bool, got '%s'", ty_fmt(l));
            if (r->kind != TY_BOOL && !ty_is_err(r))
                diag_err(e->u.binary.r->span, "&&/|| need bool, got '%s'", ty_fmt(r));
            return sem_set(e, ty_new(TY_BOOL))->ty;
        }
        // the consumer chain: left first (with want for literal
        // adaptation), right adapts to left's determined type
        Ty *l = ck_expr(c, e->u.binary.l,
                        want && !is_comparison(op) ? want : NULL);
        if (ty_is_err(l)) {
            ck_expr(c, e->u.binary.r, NULL);
            return sem_set(e, ty_err())->ty;
        }
        Ty *r = ck_expr(c, e->u.binary.r, l);
        if (ty_is_err(r)) return sem_set(e, ty_err())->ty;
        if (!ty_eq(l, r)) {
            // W.0.2.4a: an OPEN bare-literal binding on one side
            // freezes to the other's integer width; the re-check
            // through the frozen local agrees (the open flag is
            // consumed — one freeze per binding, no loop)
            int fz = oin_bin_freeze2(c, e->u.binary.l, e->u.binary.r,
                                     l, r);
            if (fz == 0) return ck_expr(c, e, want);
            if (fz == 1)
                diag_err(e->span, "operator '%s' needs both sides the same "
                         "type ('%s' vs '%s'); widen explicitly with as",
                         binop_str(op), ty_fmt(l), ty_fmt(r));
            return sem_set(e, ty_err())->ty;
        }
        if (op == OP_EQ || op == OP_NE) {
            if (!ty_comparable(c, l, e)) return sem_set(e, ty_err())->ty;
            // a visible impl Eq replaces the default entirely (§15):
            // mark the node so the emitter dispatches to eq
            if (l->kind == TY_APP) {
                Node *eqf = ck_impl_method(c, "Eq", l, c->cur_mod, "eq");
                if (eqf) sem_of(e)->fn = eqf;
            }
            return sem_set(e, ty_new(TY_BOOL))->ty;
        }
        if (is_comparison(op)) {
            if (l->kind == TY_STRING && op != OP_EQ && op != OP_NE) {
                diag_err(e->span, "strings compare only by content (==/!=)");
                return sem_set(e, ty_err())->ty;
            }
            if (l->kind == TY_BOOL && op != OP_EQ && op != OP_NE) {
                diag_err(e->span, "bools are not ordered");
                return sem_set(e, ty_err())->ty;
            }
            if (l->kind == TY_APP) {
                // a visible impl Ord carries <; the derivations ride it
                Node *lt = ck_impl_method(c, "Ord", l, c->cur_mod, "lt");
                if (lt) {
                    Sem *bs = sem_of(e);
                    bs->fn = lt;
                    return sem_set(e, ty_new(TY_BOOL))->ty;
                }
            }
            if (l->kind == TY_APP || l->kind == TY_SLICE || l->kind == TY_WEAK
                || l->kind == TY_FN || l->kind == TY_SHARED
                || l->kind == TY_ATOMIC) {
                diag_err(e->span, "ordering on '%s' requires impl Ord", ty_fmt(l));
                return sem_set(e, ty_err())->ty;
            }
            return sem_set(e, ty_new(TY_BOOL))->ty;
        }
        // arithmetic / bitwise / shift on numbers and strings (+ only)
        if (l->kind == TY_STRING) {
            if (op != OP_ADD) {
                diag_err(e->span, "strings support only '+' concatenation");
                return sem_set(e, ty_err())->ty;
            }
            return sem_set(e, l)->ty;
        }
        if (!ty_is_int(l) && !ty_is_float(l)) {
            diag_err(e->span, "operator '%s' needs numbers, got '%s'",
                     binop_str(op), ty_fmt(l));
            return sem_set(e, ty_err())->ty;
        }
        if ((op == OP_BITAND || op == OP_BITXOR || op == OP_BITOR
             || op == OP_SHL || op == OP_SHR) && !ty_is_int(l)) {
            diag_err(e->span, "bitwise operators need integers, got '%s'",
                     ty_fmt(l));
            return sem_set(e, ty_err())->ty;
        }
        if ((op == OP_MOD) && !ty_is_int(l)) {
            diag_err(e->span, "'%%' needs integers, got '%s'", ty_fmt(l));
            return sem_set(e, ty_err())->ty;
        }
        return sem_set(e, l)->ty;
    }

    case ND_AS: {
        Ty *to = e->u.as_.to;
        // the target adapts literals: `3000000000 as i64` types the
        // literal at i64, not at the i32 default
        Ty *want_l = to && (ty_is_int(to) || ty_is_float(to)) ? to : NULL;
        Ty *t = ck_expr(c, e->u.as_.expr, want_l);
        if (ty_is_err(t) || !to) return sem_set(e, ty_err())->ty;
        bool ok = false;
        if (ty_is_int(t) && (ty_is_int(to) || ty_is_float(to))) ok = true;
        if (ty_is_float(t) && (ty_is_float(to) || ty_is_int(to))) ok = true;
        if (t->kind == TY_APP) {
            // enum as i32: the tag (declared order)
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
            if (ts && ts->decl->kind == ND_ENUM && to->kind == TY_I32) {
                s->enum_decl = ts->decl;
                ok = true;
            }
        }
        if (!ok) {
            diag_err(e->span, "'as' cannot convert '%s' to '%s'",
                     ty_fmt(t), ty_fmt(to));
            return sem_set(e, ty_err())->ty;
        }
        return sem_set(e, to)->ty;
    }

    case ND_FIELD: {
        // a module binding's item through the field shape:
        // `use m;` then m.const — the combined path resolves
        // (module-system: access stays qualified)
        if (e->u.field.recv->kind == ND_PATH) {
            Sym *combined = NULL;
            for (usize i = 0; i < ALEN(e->u.field.recv->u.path.segs); i++) {
                Sym s2 = e->u.field.recv->u.path.segs[i];
                APUSH(combined, s2);
            }
            Sym s3 = e->u.field.name;
            APUSH(combined, s3);
            Sem *q = ck_resolve_path(c, c->cur_mod, combined);
            if (q && (q->fn || q->konst)) {
                Sem *s = sem_of(e);
                *s = *q;
                return s->ty;
            }
            // module-system §5's own named refusal: the combined
            // path missed, but the last segment names a STATIC in
            // the binding's package tree — global state never
            // crosses modules, and the refusal teaches it (the
            // unknown-name miss once named the receiver alone)
            if (ALEN(e->u.field.recv->u.path.segs) == 1) {
                Binding *mb = map_get(c->cur_mod->imports,
                                      sym_str(e->u.field.recv->u.path.segs[0]));
                if (mb && mb->kind == BIND_MODULE
                    && ck_static_in_module(c, mb->m, e->u.field.name)) {
                    diag_err(e->span, "'%s' is a static — statics never "
                             "leave their home module (module-system §5)",
                             sym_str(e->u.field.name));
                    return sem_set(e, ty_err())->ty;
                }
            }
        }
        // E.A — a unit variant through the field shape
        Sem *vs = try_variant_dotted(c, e, e->u.field.recv, e->u.field.name);
        if (vs) {
            GParam *gps = vs->enum_decl->u.enum_.gparams;
            if (ALEN(gps)) {
                // a generic enum's unit variant: the instance comes
                // from the consumer's annotation (free inference B7.5)
                if (want && want->kind == TY_APP
                    && sym_eq(want->u.app.name, vs->enum_decl->u.enum_.name)
                    && ALEN(want->u.app.args) == ALEN(gps))
                    return sem_set(e, want)->ty;
                diag_err(e->span, "constructing '%s' needs an explicit "
                         "instance (annotate the consumer); free inference "
                         "rides B7.5",
                         sym_str(vs->enum_decl->u.enum_.name));
                return sem_set(e, ty_err())->ty;
            }
            return vs->ty;
        }
        Ty *t = ck_expr(c, e->u.field.recv, NULL);
        if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
        if (t->kind != TY_APP) {
            diag_err(e->span, "'%s' has no fields", ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        // the annotation stamped the resolved decl where the type
        // was declared; a payload type the consumer never imported
        // by name resolves through the stamp, not its own scope
        Node *sd = t->u.app.decl;
        if (!sd) {
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
            if (ts) sd = ts->decl;
        }
        if (!sd || sd->kind != ND_STRUCT) {
            diag_err(e->span, "'%s' is not a struct type", ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        // §29: the declaring package's scope rides the TypeSym (the
        // decl stamp alone carries no home — a payload type the
        // consumer never imported by name recovers it from the
        // graph's items maps)
        Module *fhome = NULL;
        {
            TypeSym *hts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
            if (hts && hts->decl == sd) fhome = hts->home;
        }
        if (!fhome) fhome = ck_home_of_decl(c, sd);
        for (usize i = 0; i < ALEN(sd->u.struct_.fields); i++) {
            Field *f = &sd->u.struct_.fields[i];
            if (!sym_eq(f->name, e->u.field.name)) continue;
            // §29: reading (or storing through) a package-private
            // field outside the declaring package tree refuses
            if (!ck_field_visible(c, fhome, f->is_pub)) {
                diag_err(e->span,
                         "the field '%s' of '%s' is package-private "
                         "inside '%s'", sym_str(e->u.field.name),
                         sym_str(t->u.app.name), ck_field_pkg(fhome));
                return sem_set(e, ty_err())->ty;
            }
            s->field = (Node *)f;
            // a generic instance substitutes its args into the
            // field's declared type (Box[T].v : T — the receiver's T)
            GParam *gps = sd->u.struct_.gparams;
            if (gps && ALEN(t->u.app.args) == ALEN(gps)) {
                Subst *subs = NULL;
                for (usize g = 0; g < ALEN(gps); g++) {
                    Subst sb = { gps[g].name, t->u.app.args[g] };
                    APUSH(subs, sb);
                }
                return sem_set(e, ck_subst_ty(c, f->ty, subs))->ty;
            }
            return sem_set(e, f->ty)->ty;
        }
        diag_err(e->span, "'%s' has no field '%s'", ty_fmt(t),
                 sym_str(e->u.field.name));
        return sem_set(e, ty_err())->ty;
    }

    case ND_INDEX: {
        // law 3's adaptive arm rides the index position too: the
        // wrap would put a huge index exactly where the author
        // wrote "minus one" (the runtime OOB this shape used to
        // hand back, both compilers, measured 2026-10-10)
        if (is_neg_bare_lit(e->u.index.idx)) {
            diag_err(e->u.index.idx->span,
                     "a negated literal cannot be 'usize'");
            return sem_set(e, ty_err())->ty;
        }
        Ty *t = ck_expr(c, e->u.index.recv, NULL);
        Ty *i = ck_expr(c, e->u.index.idx, ty_new(TY_USIZE));
        if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
        // N1.0 slice 10: the 0.2.x line's single breaking window —
        // index AND bounds alike demand usize exactly (literals
        // adapt through the want above; the any-int and float-
        // saturating transitional acceptances are gone)
        if (t->kind == TY_STRING) {
            if (i->kind != TY_USIZE && !ty_is_err(i)) {
                // W.0.2.4a: an OPEN binding freezes to the demanded
                // usize; the re-check agrees
                int fz = oin_try_freeze2(c, e->u.index.idx,
                                         ty_new(TY_USIZE));
                if (fz == 0)
                    return ck_expr(c, e, ty_new(TY_U8));
                if (fz == 1)
                    diag_err(e->u.index.idx->span,
                             "index needs usize, got '%s'", ty_fmt(i));
            }
            return sem_set(e, ty_new(TY_U8))->ty;
        }
        if (t->kind == TY_SLICE) {
            if (i->kind != TY_USIZE && !ty_is_err(i)) {
                int fz2 = oin_try_freeze2(c, e->u.index.idx,
                                          ty_new(TY_USIZE));
                if (fz2 == 0)
                    return ck_expr(c, e, NULL);
                if (fz2 == 1)
                    diag_err(e->u.index.idx->span,
                             "index needs usize, got '%s'", ty_fmt(i));
            }
            return sem_set(e, t->u.elem)->ty;
        }
        if (t->kind == TY_ARRAY) {
            Node *ix = e->u.index.idx;
            if (ix->kind == ND_INT) {
                // W.0.2.3c: the literal fast path — comptime bounds
                // (the OOB refusal names the arity)
                if (ix->u.lit.ival >= t->u.array.n) {
                    diag_err(ix->span, "array index %llu is out of range "
                             "for '%s' (arity %u)",
                             (unsigned long long)ix->u.lit.ival,
                             ty_fmt(t), t->u.array.n);
                    return sem_set(e, ty_err())->ty;
                }
                return sem_set(e, t->u.array.elem)->ty;
            }
            // F4b (§23 law 7): the COMPUTED frame view — the
            // select-chain desugar (`if k == 0 { a[0] } … else {
            // panic }`), every arm a literal index, the final arm
            // the runtime bounds check. The index seats usize like
            // the slice lane (the want + open-binding freeze above
            // already typed it); the receiver AND the index must be
            // side-effect-free — every arm re-reads both
            if (ty_is_err(i)) return sem_set(e, ty_err())->ty;
            if (i->kind != TY_USIZE) {
                int fz3 = oin_try_freeze2(c, ix, ty_new(TY_USIZE));
                if (fz3 == 0)
                    return ck_expr(c, e, want);
                if (fz3 == 1)
                    diag_err(ix->span, "index needs usize, got '%s'",
                             ty_fmt(i));
                return sem_set(e, ty_err())->ty;
            }
            if (!ix_pure_lvalue(e->u.index.recv)) {
                diag_err(e->u.index.recv->span,
                         "a computed array index needs a binding, "
                         "field, or index receiver (every arm of the "
                         "select re-reads it — bind the value first)");
                return sem_set(e, ty_err())->ty;
            }
            if (!ix_pure_expr(ix)) {
                diag_err(ix->span,
                         "a computed array index must be "
                         "side-effect-free (every arm's condition "
                         "re-evaluates it — bind the index first)");
                return sem_set(e, ty_err())->ty;
            }
            Node *chain = array_select_chain(e->u.index.recv, ix,
                                             t->u.array.n, 0, e->span);
            // rewrite n in place (desugar_for's own law): the
            // enclosing expression's consumers see only the chain
            NodeKind k2 = chain->kind;
            Span sp2 = e->span;
            u32 el2 = e->end_line;
            bool pb2 = e->pub;
            memcpy(&e->u, &chain->u, sizeof e->u);
            e->kind = k2;
            e->span = sp2;
            e->end_line = el2;
            e->pub = pb2;
            return ck_expr(c, e, want);
        }
        diag_err(e->span, "'%s' cannot be indexed", ty_fmt(t));
        return sem_set(e, ty_err())->ty;
    }

    case ND_TUPLE: {
        // W.0.2.3b: each element types independently (unlike a
        // slice, elements share nothing); a tuple-typed consumer
        // threads its element types down per position. A tvar want
        // (a generic's T) threads nothing — defect 96's law
        Ty **elems = NULL;
        Ty *wt = want && want->kind == TY_TUPLE ? want : NULL;
        if (wt && ALEN(wt->u.tuple.elems) != ALEN(e->u.elems)) {
            diag_err(e->span, "tuple consumer '%s' has %zu element(s) "
                     "but the literal has %zu", ty_fmt(wt),
                     ALEN(wt->u.tuple.elems), ALEN(e->u.elems));
            wt = NULL;
        }
        for (usize i = 0; i < ALEN(e->u.elems); i++) {
            Ty *ew = wt ? wt->u.tuple.elems[i] : NULL;
            Ty *t = ck_expr(c, e->u.elems[i], ew);
            if (!ty_is_err(t)) APUSH(elems, t);
        }
        // B3 (§17): the EMPTY tuple is the unit literal — the
        // 0-tuple never types as a tuple (§22's tuples are 1+);
        // it is unit's own value, unbindable (the let law) and
        // passable to a unit-payload constructor alone
        if (!ALEN(e->u.elems)) return sem_set(e, ty_unit())->ty;
        return sem_set(e, ty_tuple(elems))->ty;
    }

    case ND_TUP_IX: {
        Ty *t = ck_expr(c, e->u.tup_ix.recv, NULL);
        if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
        if (t->kind != TY_TUPLE) {
            diag_err(e->span, "a positional projection '.%u' needs a "
                     "tuple receiver, found '%s'", e->u.tup_ix.idx,
                     ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        if (e->u.tup_ix.idx >= ALEN(t->u.tuple.elems)) {
            diag_err(e->span, "tuple index %u is out of range for '%s' "
                     "(arity %zu)", e->u.tup_ix.idx, ty_fmt(t),
                     ALEN(t->u.tuple.elems));
            return sem_set(e, ty_err())->ty;
        }
        return sem_set(e, t->u.tuple.elems[e->u.tup_ix.idx])->ty;
    }

    case ND_SLICE: {
        // law 3's adaptive arm at the bound position — the index
        // law's twin (a wrapped huge bound was the runtime OOB the
        // probe measured on both compilers)
        Node *nb = NULL;
        if (e->u.range.lo && is_neg_bare_lit(e->u.range.lo))
            nb = e->u.range.lo;
        if (!nb && e->u.range.hi && is_neg_bare_lit(e->u.range.hi))
            nb = e->u.range.hi;
        if (nb) {
            diag_err(nb->span, "a negated literal cannot be 'usize'");
            return sem_set(e, ty_err())->ty;
        }
        Ty *t = ck_expr(c, e->u.range.recv, NULL);
        // slice 10: the bounds are the index law's twin — usize
        // exactly (literals adapt through the want)
        if (e->u.range.lo) {
            Ty *lt = ck_expr(c, e->u.range.lo, ty_new(TY_USIZE));
            if (lt->kind != TY_USIZE && !ty_is_err(lt)) {
                diag_err(e->u.range.lo->span,
                         "slice bound needs usize, got '%s'", ty_fmt(lt));
            }
        }
        if (e->u.range.hi) {
            Ty *ht = ck_expr(c, e->u.range.hi, ty_new(TY_USIZE));
            if (ht->kind != TY_USIZE && !ty_is_err(ht)) {
                diag_err(e->u.range.hi->span,
                         "slice bound needs usize, got '%s'", ty_fmt(ht));
            }
        }
        if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
        if (t->kind != TY_STRING && t->kind != TY_SLICE) {
            diag_err(e->span, "'%s' cannot be sliced", ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        if (t->kind == TY_SLICE)
            ck_record_slice_elem(c, t->u.elem);
        return sem_set(e, t)->ty;   // a fresh owning slice of the same type
    }

    case ND_ARRAY_REP: {
        // W.0.2.3c: [v; N] — the fill types the element (or rides
        // the consumer's element); the value evaluates ONCE per
        // position at emit, never re-evaluated
        Ty *el = want && want->kind == TY_ARRAY ? want->u.array.elem : NULL;
        Ty *vt = ck_expr(c, e->u.arep.val, el);
        if (ty_is_err(vt)) return sem_set(e, ty_err())->ty;
        if (el && !ty_eq(el, vt)) {
            diag_err(e->u.arep.val->span,
                     "array fill must be '%s', got '%s'",
                     ty_fmt(el), ty_fmt(vt));
        }
        return sem_set(e, ty_array(vt, e->u.arep.n))->ty;
    }
    case ND_SLICE_LIT: {
        // W.0.2.3c: under an array-typed consumer the same comma
        // list is an ARRAY literal — the elements type against the
        // array's element and the arity must match exactly
        if (want && want->kind == TY_ARRAY) {
            Ty *el = want->u.array.elem;
            if (ALEN(e->u.elems) != want->u.array.n) {
                diag_err(e->span, "array consumer '%s' has arity %u "
                         "but the literal has %zu element(s)",
                         ty_fmt(want), want->u.array.n,
                         ALEN(e->u.elems));
                return sem_set(e, ty_err())->ty;
            }
            for (usize i = 0; i < ALEN(e->u.elems); i++) {
                Ty *t = ck_expr(c, e->u.elems[i], el);
                if (!ty_eq(el, t)) {
                    diag_err(e->u.elems[i]->span,
                             "array elements must be '%s', got '%s'",
                             ty_fmt(el), ty_fmt(t));
                }
            }
            return sem_set(e, want)->ty;
        }
        if (ALEN(e->u.elems) == 0) {
            if (want && want->kind == TY_SLICE) return sem_set(e, want)->ty;
            diag_err(e->span, "an empty slice literal needs a consumer type");
            return sem_set(e, ty_err())->ty;
        }
        // the consumer may be a tvar (a generic's T): no element
        // type flows from it — reading u.elem off a non-slice want
        // once dereferenced the union's wrong arm and crashed the
        // checker (defect 96)
        Ty *el = ck_expr(c, e->u.elems[0],
                         want && want->kind == TY_SLICE ? want->u.elem : NULL);
        for (usize i = 1; i < ALEN(e->u.elems); i++) {
            Ty *t = ck_expr(c, e->u.elems[i], el);
            if (!ty_eq(el, t)) {
                diag_err(e->u.elems[i]->span,
                         "slice elements must share one type ('%s' vs '%s')",
                         ty_fmt(el), ty_fmt(t));
            }
        }
        ck_record_slice_elem(c, el);
        return sem_set(e, ty_slice(el))->ty;
    }

    case ND_MAKE: {
        // the element type resolves through the generic context
        // (bare gparam names are type variables, not type paths)
        e->u.make.elem = ck_resolve_make_elem(c, e->u.make.elem);
        Ty *el = e->u.make.elem;   // the ELEMENT type; make yields []el
        if (!el) {
            diag_err(e->span, "make takes a slice element type");
            return sem_set(e, ty_err())->ty;
        }
        {
            // §20 (N1.0 slice 11b): the count's primary is usize
            // with the i32 compat lane. A NEGATED bare literal
            // keeps the i32 lane here — adopting usize would wrap
            // it (§3) into a giant count, and §7 pins comptime-
            // known negatives to the runtime panic instead
            Ty *cw = ty_new(TY_USIZE);
            Node *cn = e->u.make.count;
            if (cn && cn->kind == ND_UNARY && cn->u.unary.op == UN_NEG
                && cn->u.unary.opnd->kind == ND_INT) {
                cw = ty_new(TY_I32);
            }
            Ty *ct = ck_expr(c, cn, cw);
            // the count lane is i32/usize (self's law; no implicit
            // conversions — boot silently wrapping an i64/u64 count
            // to i32 was the parity gap filed 2026-10-05)
            if (!ty_is_err(ct) && ct->kind != TY_I32
                && ct->kind != TY_USIZE) {
                diag_err(e->u.make.count->span,
                         "the make count needs usize, got '%s'",
                         ty_fmt(ct));
            }
        }
        if (e->u.make.fill) {
            Ty *ft = ck_expr(c, e->u.make.fill, el);
            if (!ty_eq(ft, el)) {
                diag_err(e->span, "make fill must be '%s', got '%s'",
                         ty_fmt(el), ty_fmt(ft));
            }
        } else {
            // the zeroed form needs a zero-safe element (spec §1.3)
            if (!ck_zero_safe(c, el)) {
                diag_err(e->span, "make([]%s, n) needs a zero-safe element; "
                         "use the fill form", ty_fmt(el));
                return sem_set(e, ty_err())->ty;
            }
        }
        ck_record_slice_elem(c, el);
        return sem_set(e, ty_slice(el))->ty;
    }

    case ND_WEAK_FROM: {
        Ty *t = ck_expr(c, e->u.expr1, NULL);
        if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
        // W.weak cut 2(a-2): a GENERIC body's operand may name its
        // own type parameter — defer the struct-ness check to the
        // instantiation's re-check (the Option-payload law's own
        // precedent: layout-class checks defer, the concrete
        // substitution either is a struct ref or refuses there).
        // A method's merged gparams carry the owner struct's set
        // (the instantiation order law), so one scan covers both.
        if (t->kind == TY_VAR) {
            Node *fn0 = c->cur ? c->cur->fn : NULL;
            if (fn0) {
                for (usize i = 0; i < ALEN(fn0->u.fn.gparams); i++)
                    if (sym_eq(fn0->u.fn.gparams[i].name, t->u.var))
                        return sem_set(e, ty_weak(t))->ty;
                // a generic impl's methods carry the impl's own
                // bounds (the Eq-bounds law's own arm)
                if (fn0->u.fn.owner.id) {
                    extern Node *ck_impl_of_method(Node *method);
                    Node *im = ck_impl_of_method(fn0);
                    if (im) {
                        for (usize i = 0; i < ALEN(im->u.impl_.gparams); i++)
                            if (sym_eq(im->u.impl_.gparams[i].name, t->u.var))
                                return sem_set(e, ty_weak(t))->ty;
                    }
                }
            }
        }
        if (t->kind != TY_APP) {
            diag_err(e->span, "weak.from takes a struct reference, got '%s'",
                     ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        if (!ts || ts->decl->kind != ND_STRUCT) {
            diag_err(e->span, "weak.from takes a struct reference, got '%s'",
                     ty_fmt(t));
            return sem_set(e, ty_err())->ty;
        }
        return sem_set(e, ty_weak(t))->ty;
    }

    case ND_WEAK_NONE: {
        // W.weak cut 2a: the null view takes its T from the want —
        // the same law as Option.None (a bare enum ctor): no weak
        // want, no type. w.get() on it answers None (the sentinel
        // law at the view); copies/deaths are no-ops (the 0 handle
        // the lanes already carry)
        if (!want || want->kind != TY_WEAK) {
            if (want) {
                diag_err(e->span, "weak.none needs its type from context "
                         "(a weak[T] want), got '%s'", ty_fmt(want));
            } else {
                diag_err(e->span, "weak.none needs its type from "
                         "context (a weak[T] want)");
            }
            return sem_set(e, ty_err())->ty;
        }
        return sem_set(e, want)->ty;
    }

    case ND_Q: {
        Ty *t = ck_expr(c, e->u.expr1, NULL);
        if (ty_is_err(t)) return sem_set(e, ty_err())->ty;
        if (t->kind == TY_APP) {
            const char *n = sym_str(t->u.app.name);
            if (strcmp(n, "Option") == 0 && ALEN(t->u.app.args) == 1) {
                s->q_propagates = 'N';
                if (!ck_q_channel_ok(c, e, 'N', t)) return sem_set(e, ty_err())->ty;
                return sem_set(e, t->u.app.args[0])->ty;
            }
            if (strcmp(n, "Result") == 0 && ALEN(t->u.app.args) == 2) {
                s->q_propagates = 'E';
                if (!ck_q_channel_ok(c, e, 'E', t)) return sem_set(e, ty_err())->ty;
                return sem_set(e, t->u.app.args[0])->ty;
            }
        }
        diag_err(e->span, "'?' applies to Option or Result, got '%s'", ty_fmt(t));
        return sem_set(e, ty_err())->ty;
    }

    case ND_PANIC: {
        Ty *t = ck_expr(c, e->u.expr1, ty_new(TY_STRING));
        if (t->kind != TY_STRING)
            diag_err(e->span, "panic takes a string");
        s->diverges = true;
        return sem_set(e, ty_err())->ty;   // diverging: constrains nothing
    }

    case ND_IF: {
        // comptime pruning (B5.1): only the live branch is checked
        bool live = false;
        if (ck_comptime_bool(c, e->u.if_.cond, &live)) {
            // the CONDITION itself is live code: a comptime-
            // foldable ill-typed mix once slipped through
            // unchecked (defect 92 — `A + 3 as u32` over a const
            // compiled while the let/param forms refused, and
            // the self compiler refused it at lowering: a pure
            // boot-vs-self divergence). The fold still drives
            // the prune; the check catches the type error.
            Ty *lc = ck_expr(c, e->u.if_.cond, ty_new(TY_BOOL));
            if (lc->kind != TY_BOOL)
                diag_err(e->u.if_.cond->span, "the condition must be "
                         "bool, got '%s'", ty_fmt(lc));
            sem_of(e)->comptime_live = live ? 1 : -1;
            Ty *bt;
            if (live) {
                bt = ck_block(c, e->u.if_.then_blk, want);
                if (e->u.if_.else_blk) {
                    Sem *es2 = sem_of(e->u.if_.else_blk);
                    (void)es2;
                }
            } else if (e->u.if_.else_blk) {
                bt = e->u.if_.else_blk->kind == ND_IF
                         ? ck_expr(c, e->u.if_.else_blk, want)
                         : ck_block(c, e->u.if_.else_blk, want);
            } else {
                return sem_set(e, ty_unit())->ty;
            }
            return sem_set(e, bt)->ty;
        }
        Ty *cond = ck_expr(c, e->u.if_.cond, ty_new(TY_BOOL));
        if (cond->kind != TY_BOOL)
            diag_err(e->u.if_.cond->span, "the condition must be bool, got '%s'",
                     ty_fmt(cond));
        Ty *then_t = ck_block(c, e->u.if_.then_blk, want);
        if (!e->u.if_.else_blk) {
            // statement form: unit value (an if-expression needs else)
            return sem_set(e, ty_unit())->ty;
        }
        Ty *else_t = e->u.if_.else_blk->kind == ND_IF
                         ? ck_expr(c, e->u.if_.else_blk, want)
                         : ck_block(c, e->u.if_.else_blk, want);
        Sem *ts_ = sem_of(e->u.if_.then_blk), *es = sem_of(e->u.if_.else_blk);
        bool td = ts_ && ts_->diverges;
        bool ed = es && es->diverges;
        if (td && ed) {
            s->diverges = true;
            return sem_set(e, ty_err())->ty;
        }
        if (td) return sem_set(e, else_t)->ty;
        if (ed) return sem_set(e, then_t)->ty;
        if (!ty_eq(then_t, else_t) && !ty_is_err(then_t) && !ty_is_err(else_t)) {
            diag_err(e->span, "if arms must unify ('%s' vs '%s')",
                     ty_fmt(then_t), ty_fmt(else_t));
            return sem_set(e, ty_err())->ty;
        }
        return sem_set(e, ty_is_err(then_t) ? else_t : then_t)->ty;
    }

    case ND_MATCH: {
        Ty *t = ck_match(c, e, want);
        return sem_set(e, t)->ty;
    }

    case ND_BLOCK:
        return ck_block(c, e, want);

    case ND_WHILE: {
        // a while always completes: unit value (§17)
        Ty *cond = ck_expr(c, e->u.loop_.cond, ty_new(TY_BOOL));
        if (cond->kind != TY_BOOL)
            diag_err(e->u.loop_.cond->span, "the condition must be bool");
        ck_block(c, e->u.loop_.body, NULL);
        return sem_set(e, ty_unit())->ty;
    }
    case ND_LOOP: {
        ck_block(c, e->u.loop_.body, NULL);
        // a break-free loop never completes: a diverging expression
        if (!loop_has_break(e)) s->diverges = true;
        return sem_set(e, ty_unit())->ty;
    }

    case ND_STRUCT_LIT: {
        // the zero-safe field law (spec §1.3): non-zero-safe fields
        // must be initialized; zero-safe fields may be omitted.
        Sym *segs = e->u.agg.segs;
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, segs[0]);
        if (!ts || ts->decl->kind != ND_STRUCT) {
            diag_err(e->span, "'%s' is not a struct type", sym_str(segs[0]));
            return sem_set(e, ty_err())->ty;
        }
        Node *st = ts->decl;
        s->item = st;
        s->home = ts->home;
        // the instance's substitution, when the consumer's want or
        // the literal's explicit generics name it
        Subst *lit_subs = NULL;
        if (ALEN(st->u.struct_.gparams)) {
            Ty *inst = NULL;
            if (want && want->kind == TY_APP
                && sym_eq(want->u.app.name, st->u.struct_.name)
                && ALEN(want->u.app.args) == ALEN(st->u.struct_.gparams))
                inst = want;
            if (!inst && e->u.agg.targs
                && ALEN(e->u.agg.targs) == ALEN(st->u.struct_.gparams)) {
                Ty **rs = NULL;
                for (usize g = 0; g < ALEN(e->u.agg.targs); g++) {
                    Ty *r = ck_resolve_targ(c, e->u.agg.targs[g]);
                    APUSH(rs, r);
                }
                inst = ty_app(st->u.struct_.name, rs);
            }
            if (inst) {
                for (usize g = 0; g < ALEN(st->u.struct_.gparams); g++) {
                    Subst sb = { st->u.struct_.gparams[g].name,
                                 inst->u.app.args[g] };
                    APUSH(lit_subs, sb);
                }
                s->ck_val = inst;   // the tail uses this instance
            }
        }
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++) {
            Field *hit = NULL;
            for (usize k = 0; k < ALEN(st->u.struct_.fields); k++)
                if (sym_eq(st->u.struct_.fields[k].name, e->u.agg.fnames[i]))
                    hit = &st->u.struct_.fields[k];
            if (!hit) {
                diag_err(e->u.agg.fvals[i]->span,
                         "'%s' has no field '%s'", sym_str(segs[0]),
                         sym_str(e->u.agg.fnames[i]));
                ck_expr(c, e->u.agg.fvals[i], NULL);
                continue;
            }
            // §29: naming a package-private field in a literal
            // outside the declaring package tree refuses
            if (!ck_field_visible(c, ts->home, hit->is_pub)) {
                diag_err(e->u.agg.fvals[i]->span,
                         "the field '%s' of '%s' is package-private "
                         "inside '%s'", sym_str(e->u.agg.fnames[i]),
                         sym_str(segs[0]), ck_field_pkg(ts->home));
                ck_expr(c, e->u.agg.fvals[i], NULL);
                continue;
            }
            // a known instance substitutes its args into the field's
            // declared type (want or explicit generics); unknown yet —
            // the fields check untyped and unify below
            Ty *fwant = lit_subs ? ck_subst_ty(c, hit->ty, lit_subs)
                                 : NULL;
            if (!fwant) fwant = hit->ty;
            Ty *ft = ck_expr(c, e->u.agg.fvals[i], fwant);
            // the initializer must HAVE the field's type — the
            // same unification a let annotation enforces. Generic
            // structs without a known instance infer their args
            // from these values, so only closed wants check here.
            if ((lit_subs || !ALEN(st->u.struct_.gparams))
                && !ty_eq(fwant, ft) && !ty_is_err(ft)) {
                diag_err(e->u.agg.fvals[i]->span,
                         "field '%s' is '%s' but the initializer has "
                         "type '%s'", sym_str(hit->name),
                         ty_fmt(fwant), ty_fmt(ft));
            }
        }
        for (usize k = 0; k < ALEN(st->u.struct_.fields); k++) {
            Field *f = &st->u.struct_.fields[k];
            bool init = false;
            for (usize i = 0; i < ALEN(e->u.agg.fnames); i++)
                if (sym_eq(e->u.agg.fnames[i], f->name)) init = true;
            if (!init && !ck_zero_safe(c, f->ty)) {
                diag_err(e->span, "field '%s' must be initialized "
                         "('%s' is not zero-safe)", sym_str(f->name),
                         ty_fmt(f->ty));
            }
        }
        // generic struct: type args from explicit generics or field
        // unification (Pair { a: 1, b: "two" } is Pair[i32, string])
        if (ALEN(st->u.struct_.gparams)) {
            if (e->u.agg.targs) {
                if (ALEN(e->u.agg.targs)
                    != ALEN(st->u.struct_.gparams)) {
                    diag_err(e->span, "'%s' expects %zu type "
                             "argument(s), got %zu",
                             sym_str(st->u.struct_.name),
                             ALEN(st->u.struct_.gparams),
                             ALEN(e->u.agg.targs));
                    return sem_set(e, ty_err())->ty;
                }
                Ty **as = NULL;
                for (usize i = 0; i < ALEN(e->u.agg.targs); i++) {
                    Ty *a = ck_resolve_targ(c, e->u.agg.targs[i]);
                    APUSH(as, a);
                }
                Ty *lit = ty_app(st->u.struct_.name, as);
                ck_record_struct_inst(c, st, lit);
                return sem_set(e, lit)->ty;
            }
            // the variable-identity seam (rung (3)): the literal's
            // field tvars unify under fresh names
            Subst *ren = NULL, *subs = NULL, *back = NULL;
            ck_fresh_subst(c, st->u.struct_.gparams, &ren, &subs, &back);
            for (usize i = 0; i < ALEN(e->u.agg.fvals); i++) {
                Field *hit = NULL;
                for (usize k = 0; k < ALEN(st->u.struct_.fields); k++)
                    if (sym_eq(st->u.struct_.fields[k].name, e->u.agg.fnames[i]))
                        hit = &st->u.struct_.fields[k];
                if (!hit) continue;
                Ty *want = ck_subst_ty(c, ck_subst_ty(c, hit->ty, ren),
                                       subs);
                Sem *fs = sem_of(e->u.agg.fvals[i]);
                if (want) ck_unify(want, fs->ty, &subs);
            }
            Ty *lit = ty_app(st->u.struct_.name,
                             subst_targets_fresh(c, st->u.struct_.gparams,
                                                 ren, subs, back));
            ck_record_struct_inst(c, st, lit);
            return sem_set(e, lit)->ty;
        }
        return sem_set(e, ty_app(st->u.struct_.name, NULL))->ty;
    }

    case ND_CLOSURE: {
        // params carry their types (no inference in 0.1.0).
        // The closure pointer is NOT touched here: ck_fn_body's
        // inherit branch seats it on the body's own frame — mutating
        // the ENCLOSING frame's pointer would alias every ancestor
        // to this literal while nested bodies check (the capture
        // chain records through those ancestors' closure nodes)
        Local frame;
        memset(&frame, 0, sizeof frame);
        frame.scope_marker = 2;   // capture boundary
        frame.up = c->cur->locals;
        c->cur->locals = &frame;
        Ty **ps = NULL;
        // A7: the short closure — bare params adopt the consumer's
        // fn type (params AND return, installed in place so emit and
        // every later reader see the adopted signature); without a
        // matching want the form refuses by name
        bool short_form = e->u.fn.short_closure;
        for (usize i = 0; i < ALEN(e->u.fn.params); i++)
            if (!e->u.fn.params[i].ty) short_form = true;
        if (short_form) {
            if (!want || want->kind != TY_FN
                || ALEN(want->u.fn.params) != ALEN(e->u.fn.params)) {
                diag_err(e->span, "a short closure's parameters infer "
                         "from the consumer — annotate the fn type at "
                         "the consumer");
                c->ok = false;
                for (usize i = 0; i < ALEN(e->u.fn.params); i++) {
                    Ty *bad2 = ty_err();
                    APUSH(ps, bad2);
                }
                Ty *bret = ty_unit();
                ck_fn_body(c, e, ps, bret, e->u.fn.params, true);
                c->cur->locals = frame.up;
                return sem_set(e, ty_err())->ty;
            }
            for (usize i = 0; i < ALEN(e->u.fn.params); i++) {
                e->u.fn.params[i].ty = want->u.fn.params[i];
                e->u.fn.params[i].variadic = false;
            }
            if (!e->u.fn.ret) e->u.fn.ret = want->u.fn.ret;
        }
        for (usize i = 0; i < ALEN(e->u.fn.params); i++) {
            Param *pa = &e->u.fn.params[i];
            if (!pa->ty) {
                diag_err(e->span, "closure parameters need type annotations");
                Ty *bad = ty_err();
                APUSH(ps, bad);
                continue;
            }
            APUSH(ps, pa->ty);
        }
        Ty *ret = e->u.fn.ret ? e->u.fn.ret : ty_unit();
        ck_fn_body(c, e, ps, ret, e->u.fn.params, true);
        c->cur->locals = frame.up;
        return sem_set(e, ty_fn(ps, ret))->ty;
    }

    case ND_CALL:
    case ND_METHOD:
        return ck_call(c, e, want);

    default:
        diag_err(e->span, "internal: expression kind %d unchecked", (int)e->kind);
        return sem_set(e, ty_err())->ty;
    }
}
