// check_norm.c — the module collection and the generics/alias
// normalization (carved from check.c at the 2,000-line law, the
// A1/A6 window): the per-module symbol tables and their collect
// pass, the bounds split + the where fold (syntax §4.1), and the
// alias raw/chased lookup pair (§4.3) — everything that runs
// BETWEEN the graph load and any check walk, in one file.
#include "check_i.h"


// ---- module symbol tables ----------------------------------------------------------

static ModSyms *syms_new(void) {
    ModSyms *ms = arena_alloc(g_ar, sizeof *ms, 16);
    memset(ms, 0, sizeof *ms);
    ms->types = map_new();
    ms->fns = map_new();
    ms->consts = map_new();
    return ms;
}

// the reserved namespaces (spec §3): `intrinsics.` and `__` are
// the prelude's own — user modules never declare them
static bool name_reserved(const char *n) {
    return (n[0] == '_' && n[1] == '_')
           || strncmp(n, "intrinsics.", 11) == 0;
}

void collect_module_syms(Ck *c, Module *m) {
    ModSyms *ms = syms_new();
    char mkey[40];
    snprintf(mkey, sizeof mkey, "m%llx", (unsigned long long)(uintptr_t)m);
    map_put(c->syms_by_mod, mkey, ms);
    if (!m->pf) return;
    bool prelude = strcmp(m->path, "<prelude>") == 0;
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        if (!prelude) {
            const char *dn = d->kind == ND_FN
                ? sym_str(d->u.fn.name)
                : (d->kind == ND_CONST || d->kind == ND_STATIC
                   || d->kind == ND_EXTERN)
                ? sym_str(d->u.konst.name) : NULL;
            if (dn && name_reserved(dn)) {
                diag_err(d->span, "'%s' is reserved to the prelude "
                         "(the intrinsics window)", dn);
                c->ok = false;
            }
            if (d->kind == ND_FN && d->u.fn.owner.id
                && sym_str(d->u.fn.owner)[0]
                && strcmp(sym_str(d->u.fn.owner), "intrinsics") == 0) {
                diag_err(d->span, "the owner 'intrinsics' is "
                         "reserved to the prelude");
                c->ok = false;
            }
        }
        switch (d->kind) {
        case ND_TYPE_SEAT:
            // A6: the module-level alias registers as a type name
            // (it resolves in every type position; the chase is
            // ck_lookup_type's and check_annotation's own)
        case ND_STRUCT:
        case ND_ENUM:
        case ND_TRAIT: {
            const char *key = sym_str(decl_name(d));
            if (map_get(ms->types, key)) {
                diag_err(d->span, "'%s' is declared twice in this module", key);
                c->ok = false;
                continue;
            }
            TypeSym *ts = arena_alloc(g_ar, sizeof *ts, 16);
            memset(ts, 0, sizeof *ts);
            ts->decl = d;
            ts->home = m;
            map_put(ms->types, key, ts);
            break;
        }
        case ND_FN: {
            const char *key = sym_str(d->u.fn.name);
            FnSym *fs = map_get(ms->fns, key);
            if (!fs) {
                fs = arena_alloc(g_ar, sizeof *fs, 16);
                memset(fs, 0, sizeof *fs);
                map_put(ms->fns, key, fs);
            }
            Overload ov = { .fn = d, .home = m };
            APUSH(fs->overs, ov);
            break;
        }
        case ND_CONST:
        case ND_STATIC:
        case ND_EXTERN:
            map_put(ms->consts, sym_str(d->u.konst.name), d);
            break;
        case ND_IMPL: {
            ImplSym is;
            memset(&is, 0, sizeof is);
            is.impl = d;
            is.home = m;
            is.trait_name = d->u.impl_.trait_path->u.path.segs[0];
            is.target = map_get(ms->types, sym_str(d->u.impl_.target));
            APUSH(ms->impls, is);
            // impl methods are ordinary methods of the target
            for (usize k = 0; k < ALEN(d->u.impl_.methods); k++) {
                Node *f = d->u.impl_.methods[k];
                if (f->kind == ND_TYPE_SEAT) continue;   // 2a: pins are not methods
                const char *mkey2 = sym_str(f->u.fn.name);
                FnSym *mfs = map_get(ms->fns, mkey2);
                if (!mfs) {
                    mfs = arena_alloc(g_ar, sizeof *mfs, 16);
                    memset(mfs, 0, sizeof *mfs);
                    map_put(ms->fns, mkey2, mfs);
                }
                Overload ov = { .fn = f, .home = m };
                APUSH(mfs->overs, ov);
            }
            break;
        }
        default:
            break;
        }
    }
}


// ---- A1 (0.4.0): the generics normalization ---------------------------------------
//
// The bounds split + the where fold (syntax §4.1). The parse keeps
// a ':' bound list greedy to ']', so [K: Eq, Hash, V] arrives as
// ONE parameter K with bounds [Eq, Hash, V]. Here, with the whole
// graph's trait table loaded, the bounds run while their names
// resolve to traits at the declaring module's scope; from the
// first non-trait name the names are generic parameters (appended
// in source order). Then the where clause folds: every item's
// bounds append to the named parameter's bound list (the item may
// name a parameter the split itself created). Runs once, after all
// collect passes, before any check walk mutates or reads gparams —
// every downstream seat (tvar binding, §8 verification, method
// grafting, emit arity) sees the normalized arrays.

static bool ck_name_is_trait(Ck *c, Module *m, Sym name) {
    TypeSym *ts = ck_lookup_type(c, m, name);
    return ts && ts->decl->kind == ND_TRAIT;
}

// A1: does `from`'s supertrait set (transitively) contain `target`?
// Cyclic sets refuse at the declaration (the ND_TRAIT arm below);
// the depth cap is defensive
bool ck_trait_reaches(Ck *c, Node *from, Sym target, int depth) {
    if (depth > 64) return false;
    for (usize s = 0; s < ALEN(from->u.trait_.supers); s++) {
        if (sym_eq(from->u.trait_.supers[s], target)) return true;
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, from->u.trait_.supers[s]);
        Node *sup = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
        if (sup && ck_trait_reaches(c, sup, target, depth + 1)) return true;
    }
    return false;
}

static GParam *ck_split_gparams(Ck *c, Module *m, GParam *gps) {
    GParam *out = NULL;
    for (usize g = 0; g < ALEN(gps); g++) {
        Sym *kept = NULL;
        Sym *tail = NULL;
        for (usize b = 0; b < ALEN(gps[g].bounds); b++) {
            if (ck_name_is_trait(c, m, gps[g].bounds[b]))
                APUSH(kept, gps[g].bounds[b]);
            else
                APUSH(tail, gps[g].bounds[b]);
        }
        // the parameter keeps its source position; the split tail
        // appends right after it (source order: [K: Eq, Hash, V]
        // is K{Eq, Hash} then V — never V before K)
        GParam gp = { .name = gps[g].name, .bounds = kept };
        APUSH(out, gp);
        for (usize t = 0; t < ALEN(tail); t++) {
            GParam np = { .name = tail[t] };
            APUSH(out, np);
        }
    }
    return out;
}

static void ck_fold_wheres(Ck *c, Node *fn) {
    for (usize w = 0; w < ALEN(fn->u.fn.wheres); w++) {
        GParam *wp = &fn->u.fn.wheres[w];
        GParam *hit = NULL;
        for (usize g = 0; g < ALEN(fn->u.fn.gparams); g++)
            if (sym_eq(fn->u.fn.gparams[g].name, wp->name))
                hit = &fn->u.fn.gparams[g];
        if (!hit) {
            diag_err(fn->span, "the where clause names '%s', which is "
                     "not a generic parameter of this function",
                     sym_str(wp->name));
            c->ok = false;
            continue;
        }
        for (usize b = 0; b < ALEN(wp->bounds); b++) {
            // idempotent: a replayed node never double-appends
            bool have = false;
            for (usize k = 0; k < ALEN(hit->bounds); k++)
                if (sym_eq(hit->bounds[k], wp->bounds[b])) have = true;
            if (!have) APUSH(hit->bounds, wp->bounds[b]);
        }
    }
}

static void ck_normalize_fndecl(Ck *c, Module *m, Node *d) {
    d->u.fn.gparams = ck_split_gparams(c, m, d->u.fn.gparams);
    ck_fold_wheres(c, d);
}

void ck_normalize_generics(Ck *c, Module *m) {
    if (!m->pf) return;
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        switch (d->kind) {
        case ND_FN:
            ck_normalize_fndecl(c, m, d);
            break;
        case ND_STRUCT:
            d->u.struct_.gparams =
                ck_split_gparams(c, m, d->u.struct_.gparams);
            break;
        case ND_ENUM:
            d->u.enum_.gparams =
                ck_split_gparams(c, m, d->u.enum_.gparams);
            break;
        case ND_TRAIT:
            d->u.trait_.gparams =
                ck_split_gparams(c, m, d->u.trait_.gparams);
            for (usize k = 0; k < ALEN(d->u.trait_.members); k++)
                if (d->u.trait_.members[k]->kind == ND_FN)
                    ck_normalize_fndecl(c, m, d->u.trait_.members[k]);
            break;
        case ND_IMPL:
            d->u.impl_.gparams =
                ck_split_gparams(c, m, d->u.impl_.gparams);
            // the where clause folds into the impl's own gparams
            // (A1's fn fold, mirrored — the grafted method bounds
            // read the folded lists)
            for (usize w = 0; w < ALEN(d->u.impl_.wheres); w++) {
                GParam *wp = &d->u.impl_.wheres[w];
                GParam *hit = NULL;
                for (usize g = 0; g < ALEN(d->u.impl_.gparams); g++)
                    if (sym_eq(d->u.impl_.gparams[g].name, wp->name))
                        hit = &d->u.impl_.gparams[g];
                if (!hit) {
                    diag_err(d->span, "the where clause names '%s', "
                             "which is not a generic parameter of this "
                             "impl", sym_str(wp->name));
                    c->ok = false;
                    continue;
                }
                for (usize b = 0; b < ALEN(wp->bounds); b++) {
                    bool have = false;
                    for (usize k = 0; k < ALEN(hit->bounds); k++)
                        if (sym_eq(hit->bounds[k], wp->bounds[b]))
                            have = true;
                    if (!have) APUSH(hit->bounds, wp->bounds[b]);
                }
            }
            for (usize k = 0; k < ALEN(d->u.impl_.methods); k++)
                if (d->u.impl_.methods[k]->kind == ND_FN)
                    ck_normalize_fndecl(c, m, d->u.impl_.methods[k]);
            break;
        default:
            break;
        }
    }
}

ModSyms *ck_syms_of(Ck *c, Module *m) {
    char mkey[40];
    snprintf(mkey, sizeof mkey, "m%llx", (unsigned long long)(uintptr_t)m);
    return map_get(c->syms_by_mod, mkey);
}
// ---- name resolution -----------------------------------------------------------------
//
// locals → module items → root build-parameter consts → prelude.
// Only root CONSTS have prelude status (module-system §9); types
// and functions travel through `use`.

// Emit-side name resolution: a value's type may be declared in a
// module the emit site never imported (a cross-module call's payload
// binder). The site's view first, then the clone home, then the
// whole graph — the checker already enforced source-level
// visibility; this only recovers layout declarations.
TypeSym *ck_lookup_type_emit(Ck *c, Module *from, Sym name) {
    TypeSym *ts = ck_lookup_type(c, from, name);
    if (ts) return ts;
    if (c->alt_home) {
        ts = ck_lookup_type(c, c->alt_home, name);
        if (ts) return ts;
    }
    if (c->g) {
        // THE ORDER-PICK HAZARD (2026-11-06, measured live): two
        // modules exporting DISTINCT decls under one name (modsys
        // Module vs std.wasm Module) make this fallback pick by
        // MODULE LOAD ORDER — a module reshuffle flips the winner.
        // An ambiguity-refusal was tried and REVERTED the same
        // hour: the battery graphs hit the Module ambiguity ~180
        // times per run through kind-only consumers (ty_is_rc)
        // that answer the same for every candidate. The law that
        // stands instead: every DECL-SENSITIVE consumer (field
        // offsets, layout sizes) resolves through the checker's
        // own stamps FIRST (t->u.app.decl, the field's home
        // module) and reaches this fallback only as the last
        // resort; kind-only consumers may take the first hit.
        for (usize i = 0; i < ALEN(c->g->modules); i++) {
            ts = ck_lookup_type(c, c->g->modules[i], name);
            if (ts) return ts;
        }
    }
    return NULL;
}

// §29 (W.0.3.0a): the field-visibility law's shared pair. A non-pub
// field is touchable (read, write, literal naming, pattern binding,
// variant payload construction) only inside the declaring package's
// directory tree; a packageless decl (a plain file module) scopes to
// its own path. The predicate is the item-privacy law's own
// mods_path_in_package. No home known — do not refuse.
bool ck_field_visible(Ck *c, Module *home, bool is_pub) {
    if (is_pub) return true;
    if (!home || !c->cur_mod) return true;
    // a clone re-check walks the GENERIC's body — the toucher is
    // the body's home module, not the instantiation site (the
    // alt_home rung, ck_lookup_type's own law)
    Module *from = c->alt_home ? c->alt_home : c->cur_mod;
    return mods_path_in_package(from->path, ck_field_pkg(home));
}
// the declaring module of a decl whose type reached the consumer
// through a signature (a payload type never imported by name — the
// annotation stamp carries the decl but not the home). Walks the
// graph's items maps by pointer identity; NULL when nowhere found.
Module *ck_home_of_decl(Ck *c, Node *decl) {
    for (usize i = 0; i < ALEN(c->g->modules); i++) {
        Module *m = c->g->modules[i];
        if (map_get(m->items, sym_str(decl_name(decl))) == decl)
            return m;
    }
    return NULL;
}

// module-system §5's diagnostic seat: does the module's package
// tree (its own file first, then every module under its package
// directory) declare a `static mut` of this name? A qualified
// read that lands here is the privacy refusal, not a plain miss
bool ck_static_in_module(Ck *c, Module *home, Sym name) {
    const char *want = sym_str(name);
    usize prefix = strlen(home->dir);
    for (usize i = 0; i < ALEN(c->g->modules); i++) {
        Module *m = c->g->modules[i];
        // same tree: the module itself, or a file under its dir
        if (m != home) {
            usize dl = strlen(m->dir);
            if (dl < prefix || memcmp(m->dir, home->dir, prefix) != 0
                || (m->dir[prefix] != '/' && m->dir[prefix] != '\0'))
                continue;
        }
        if (!m->pf) continue;
        for (usize d = 0; d < ALEN(m->pf->decls); d++) {
            Node *nd = m->pf->decls[d];
            if (nd->kind == ND_STATIC
                && sym_eq(nd->u.konst.name, name))
                return true;
            (void)want;
        }
    }
    return false;
}
const char *ck_field_pkg(Module *home) {
    return home->pkg_dir ? home->pkg_dir : home->path;
}

// THE SHADOW-HOME LAW's type seat: the home's own decls and its
// item-imported types — exactly the names the home's own body
// resolved. Consulted BEFORE the site's own scope during a clone
// re-check, so a site-declared type shadowing the home's imported
// type never splits the clone's resolution (the registered
// hazard: the body read the site's decl while the return
// annotation kept the home's stamp — the mixed pair refused)
static TypeSym *ck_home_type(Ck *c, Sym name) {
    const char *key = sym_str(name);
    ModSyms *hs = ck_syms_of(c, c->alt_home);
    TypeSym *hts = hs ? map_get(hs->types, key) : NULL;
    if (hts) return hts;
    Binding *hb = map_get(c->alt_home->imports, key);
    if (hb && hb->kind == BIND_ITEM && hb->item
        && (hb->item->kind == ND_STRUCT || hb->item->kind == ND_ENUM
            || hb->item->kind == ND_TRAIT)) {
        TypeSym *ts = arena_alloc(g_ar, sizeof *ts, 16);
        memset(ts, 0, sizeof *ts);
        ts->decl = hb->item;
        ts->home = hb->home;
        return ts;
    }
    return NULL;
}


// A6: the raw lookup — no alias chase (the annotation path expands
// aliases in place first; the chase below serves the sym-keyed
// seats — bounds, trait paths, owner scans)
TypeSym *ck_lookup_type_raw(Ck *c, Module *from, Sym name) {
    const char *key = sym_str(name);
    // THE SHADOW-HOME LAW: a clone re-check's free names resolve
    // exactly as the home's own body did — the home's scope
    // answers FIRST, the site's own bindings only on the home's
    // miss (which a green home body never produces)
    if (c->alt_home && c->alt_home != from) {
        TypeSym *hts = ck_home_type(c, name);
        if (hts) return hts;
    }
    ModSyms *ms = ck_syms_of(c, from);
    if (ms) {
        TypeSym *ts = map_get(ms->types, key);
        if (ts) return ts;
    }
    // item-imported types (use other.Q;)
    if (from) {
        Binding *b = map_get(from->imports, key);
        if (b && b->kind == BIND_ITEM && b->item
            && (b->item->kind == ND_STRUCT || b->item->kind == ND_ENUM
                || b->item->kind == ND_TRAIT)) {
            static TypeSym cache;   // stable storage for the wrapped view
            TypeSym *ts = arena_alloc(g_ar, sizeof *ts, 16);
            memset(ts, 0, sizeof *ts);
            ts->decl = b->item;
            ts->home = b->home;
            (void)cache;
            return ts;
        }
    }
    return map_get(c->pre->types, key);
}

// A6: the alias chase — a sym-keyed consumer that must see the
// leaf decl (bound checks, trait paths) follows the chain; an
// alias whose target is not a named type (a slice, a builtin)
// answers NULL (only the annotation path expands those)
static TypeSym *ck_alias_chase(Ck *c, TypeSym *ts, int depth) {
    if (!ts) return NULL;
    if (ts->decl->kind != ND_TYPE_SEAT || !ts->decl->u.fn.ret)
        return ts;
    if (depth > 64) return ts;   // a cycle: the decl check refuses
    Ty *rhs = ts->decl->u.fn.ret;
    if (rhs->kind != TY_APP) return NULL;
    TypeSym *next = ck_lookup_type_raw(c, ts->home, rhs->u.app.name);
    return ck_alias_chase(c, next, depth + 1);
}

TypeSym *ck_lookup_type(Ck *c, Module *from, Sym name) {
    return ck_alias_chase(c, ck_lookup_type_raw(c, from, name), 0);
}

// W.R19 A5: the qualified type path — 'a.b.Type' names a type
// through the scope's module bindings (syntax §4.4: the alias is
// the short form of a qualified path; §3's app rule lets type
// arguments follow the whole path). Segments before the leaf walk
// the BIND_MODULE chain of the walking scope's imports (the
// facade's re-export chain); the leaf resolves a TYPE in the bound
// module's own scope. NULL with the ordinary unknown-type refusal
// on any miss
TypeSym *ck_resolve_qualified_type(Ck *c, Node *at, Module *from, Sym qname, Ty *t) {
    (void)c;
    const char *qn = sym_str(qname);
    char buf[256];
    usize n = strlen(qn);
    if (n >= sizeof buf) {
        diag_err(at->span, "unknown type '%s'", qn);
        return NULL;
    }
    memcpy(buf, qn, n + 1);
    Module *cur = from;
    char *seg = buf;
    for (;;) {
        char *dot = strchr(seg, '.');
        if (!dot) break;   // seg is the leaf
        *dot = 0;
        Binding *b = cur ? map_get(cur->imports, seg) : NULL;
        if (!b || b->kind != BIND_MODULE || !b->m) {
            diag_err(at->span, "unknown type '%s'", ty_fmt(t));
            return NULL;
        }
        cur = b->m;
        seg = dot + 1;
    }
    // the leaf resolves a PUB type ITEM of the bound module (the
    // loaded items map — an import's syms are never built; the
    // item-import arm of the raw lookup rides the same map through
    // its binding). §4: items cross only as their pub surface
    Node *it = cur ? map_get(cur->items, seg) : NULL;
    if (!it || !it->pub || (it->kind != ND_STRUCT && it->kind != ND_ENUM
                            && it->kind != ND_TRAIT)) {
        diag_err(at->span, "unknown type '%s'", ty_fmt(t));
        return NULL;
    }
    TypeSym *ts = arena_alloc(g_ar, sizeof *ts, 16);
    memset(ts, 0, sizeof *ts);
    ts->decl = it;
    ts->home = cur;
    return ts;
}
