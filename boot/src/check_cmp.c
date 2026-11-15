// check_cmp.c — the comparability family cut from check_expr.c
// at a pure seam (session 164's size-law repayment): the ==
// comparability walk (ty_comparable), the hash probe
// (ck_hashable), and the printable probe (ck_ty_printable) —
// the type-system §10 walks that key the emitter's comparison
// prescan. Bodies moved VERBATIM; ty_comparable went pub at the
// cut (check_expr's == arm calls it); the family's shared leaves
// (record_cmp_refs, slot_disables_default) stay in check_expr.c
// and dropped static with prototypes in check_i.h.

#include "check_i.h"
bool ty_comparable(Ck *c, Ty *t, Node *at) {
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
