// check.c — the checker core (B4.1): symbol tables, the prelude,
// name resolution, method candidate sets.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "check_i.h"

Ck *g_ck;

// ---- semantic side-table -------------------------------------------------------
//
// Keyed by the node pointer's decimal form; zeroed on first touch
// so a poisoned node reads TY_ERR by default.

static Map *sem_table;

static const char *node_key(Node *n) {
    char tmp[32];
    snprintf(tmp, sizeof tmp, "n%llx", (unsigned long long)(uintptr_t)n);
    static Map *keys;
    if (!keys) keys = map_new();
    char *k = map_get(keys, tmp);
    if (!k) {
        k = arena_strdup(g_ar, tmp);
        map_put(keys, tmp, k);
    }
    return k;
}

Sem *sem_of(Node *n) {
    Sem *s = n ? map_get(sem_table, node_key(n)) : NULL;
    if (!s) {
        s = arena_alloc(g_ar, sizeof *s, 16);
        memset(s, 0, sizeof *s);
        s->ty = ty_err();
        if (n) map_put(sem_table, node_key(n), s);
    }
    return s;
}

// W.R4: every float-typed VALUE flows through sem_set — this is
// the conservative pre-pass the kernel's f64 text family install
// reads (an unused float param/const never formats anything, so
// "a float flowed" is exactly "the family may be called")
static bool g_saw_float;

// defect 101: a base directive ({:x} and kin) renders through
// k.sprint_bits — an INTEGER tail wrongly parked behind the float
// gate; a no-float module that formats a base still needs it
static bool g_saw_base;

Sem *sem_set(Node *n, Ty *ty) {
    Sem *s = sem_of(n);
    s->ty = ty;
    if (ty && (ty->kind == TY_F32 || ty->kind == TY_F64))
        g_saw_float = true;
    return s;
}

bool ck_saw_float(void) { return g_saw_float; }

void ck_note_base_directive(void) { g_saw_base = true; }

bool ck_saw_base(void) { return g_saw_base; }

// The enum recursion law: a variant payload may not embed its own
// enum (transitively, through other enums' payloads) WITHOUT an
// indirection — slices, weak views, and struct references box the
// recursion; a direct payload would need an unbounded flat lane
// row, and the layout fixpoint diverges. Refused here with the
// cycle named; the emitter keeps its own in-progress guard so a
// check-order escape can never segfault.
static bool enum_payload_cycles(Ck *c, Node *decl, Node **stack,
                                usize nstack, Ty *t, Span sp) {
    if (!t) return false;
    if (t->kind == TY_SLICE || t->kind == TY_WEAK
        || t->kind == TY_SHARED || t->kind == TY_ATOMIC) return false;
    if (t->kind != TY_APP || !t->u.app.name.id) return false;
    TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
    if (!ts) return false;
    if (ts->decl->kind == ND_STRUCT) return false;   // a reference
    if (ts->decl->kind != ND_ENUM) return false;
    for (usize i = 0; i < nstack; i++)
        if (stack[i] == ts->decl) {
            diag_err(sp, "enum '%s' embeds itself without "
                     "indirection (ride a slice, a weak view, or a "
                     "struct reference)",
                     sym_str(ts->decl->u.enum_.name));
            return true;
        }
    Node **next = NULL;
    for (usize i = 0; i < nstack; i++) APUSH(next, stack[i]);
    APUSH(next, ts->decl);
    bool bad = false;
    for (usize v = 0; v < ALEN(ts->decl->u.enum_.variants); v++) {
        VariantDef *vd = &ts->decl->u.enum_.variants[v];
        for (usize k = 0; k < ALEN(vd->tuple_tys); k++)
            bad |= enum_payload_cycles(c, decl, next, ALEN(next),
                                       vd->tuple_tys[k], sp);
        for (usize k = 0; k < ALEN(vd->fields); k++)
            bad |= enum_payload_cycles(c, decl, next, ALEN(next),
                                       vd->fields[k].ty, sp);
    }
    return bad;
}

void ck_enum_cycles(Ck *c, Node *d) {
    Node **stack = NULL;
    APUSH(stack, d);
    for (usize v = 0; v < ALEN(d->u.enum_.variants); v++) {
        VariantDef *vd = &d->u.enum_.variants[v];
        for (usize k = 0; k < ALEN(vd->tuple_tys); k++)
            enum_payload_cycles(c, d, stack, ALEN(stack),
                                vd->tuple_tys[k], d->span);
        for (usize k = 0; k < ALEN(vd->fields); k++)
            enum_payload_cycles(c, d, stack, ALEN(stack),
                                vd->fields[k].ty, d->span);
    }
}

// ---- test wrappers (B8.2) -------------------------------------------------------
//
// One synthesized unit FnNode per test decl: the body's checking
// context (cf.fn) and the test verb's emission entry share it. The
// wrapper keeps every u.fn reader off the ND_TEST union arm; '$'
// cannot appear in a user identifier, so the name never collides.

static Map *test_wrappers;

Node *ck_test_wrapper(Node *t) {
    if (!test_wrappers) test_wrappers = map_new();
    Node *w = map_get(test_wrappers, node_key(t));
    if (w) return w;
    w = arena_alloc(g_ar, sizeof *w, 16);
    memset(w, 0, sizeof *w);
    w->kind = ND_FN;
    w->span = t->span;
    w->u.fn.name = intern("$test");
    w->u.fn.body = t->u.test_.body;
    map_put(test_wrappers, node_key(t), w);
    return w;
}

Node *ck_test_fn_of(Node *t) {
    return test_wrappers ? map_get(test_wrappers, node_key(t)) : NULL;
}

// ---- names ----------------------------------------------------------------------

Sym decl_name(Node *d) {
    switch (d->kind) {
    case ND_FN: return d->u.fn.name;
    case ND_STRUCT: return d->u.struct_.name;
    case ND_ENUM: return d->u.enum_.name;
    case ND_TRAIT: return d->u.trait_.name;
    case ND_TYPE_SEAT: return d->u.fn.name;   // A6: the alias
    case ND_CONST: case ND_STATIC: case ND_EXTERN: return d->u.konst.name;
    default: return SYM_NONE;
    }
}

Ty *fn_type_of(Ck *c, Node *fn) {
    (void)c;
    Ty **params = NULL;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        Ty *t = fn->u.fn.params[i].ty;
        if (!t) t = ty_err();
        APUSH(params, t);
    }
    return ty_fn(params, fn->u.fn.ret);
}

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

static void collect_module_syms(Ck *c, Module *m) {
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
static bool ck_trait_reaches(Ck *c, Node *from, Sym target, int depth) {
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

static void ck_normalize_generics(Ck *c, Module *m) {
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

// ---- the prelude -----------------------------------------------------------------

static Module *load_prelude(Ck *c) {
    // the prelude is embedded in the binary (B6.2): ordinary rho
    // source, compiled like user code — never a disk dependency
    extern const char PRELUDE_SRC[];
    Module *m = arena_alloc(g_ar, sizeof *m, 16);
    memset(m, 0, sizeof *m);
    m->path = "<prelude>";
    m->dir = "<prelude>";
    m->name = intern("prelude");
    m->items = map_new();
    m->imports = map_new();
    m->reexports = map_new();
    char *norm = lex_normalize(PRELUDE_SRC);
    if (!norm) {
        c->ok = false;
        return NULL;
    }
    diag_register_file("<prelude>", norm);
    Token *toks = NULL;
    if (!lex("<prelude>", norm, &toks, NULL)) {
        c->ok = false;
        return NULL;
    }
    // parse through the shared file walker: build a one-module ParsedFile
    ParsedFile *pf = parse_file("<prelude>", norm);
    m->pf = pf;
    if (!pf->ok) {
        c->ok = false;
        return NULL;
    }
    for (usize i = 0; i < ALEN(pf->decls); i++) {
        Node *d = pf->decls[i];
        Sym name = SYM_NONE;
        switch (d->kind) {
        case ND_FN: name = d->u.fn.name; break;
        case ND_STRUCT: name = d->u.struct_.name; break;
        case ND_ENUM: name = d->u.enum_.name; break;
        case ND_TRAIT: name = d->u.trait_.name; break;
        case ND_CONST: case ND_STATIC: case ND_EXTERN:
            name = d->u.konst.name; break;
        default: continue;
        }
        const char *key = sym_str(name);
        // a method is not a module item (mods.c's own law — the
        // owner's namespace, never the facade's item list)
        if (d->kind == ND_FN && d->u.fn.owner.id) continue;
        if (!map_get(m->items, key)) map_put(m->items, key, d);
    }
    m->load_state = 2;
    return m;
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

Overload *ck_method_candidates(Ck *c, Module *from, Sym owner, Sym name,
                               usize *n_out) {
    Overload *out = NULL;
    const char *key = sym_str(name);
    for (usize mi = 0; mi < ALEN(c->g->modules); mi++) {
        Module *m = c->g->modules[mi];
        bool in_closure = false;
        for (usize ci = 0; ci < ALEN(from->closure); ci++)
            if (from->closure[ci] == m) in_closure = true;
        if (!in_closure && m != from) continue;
        ModSyms *ms = ck_syms_of(c, m);
        if (!ms) continue;
        FnSym *fs = map_get(ms->fns, key);
        if (!fs) continue;
        for (usize oi = 0; oi < ALEN(fs->overs); oi++) {
            Node *f = fs->overs[oi].fn;
            if (!f->u.fn.owner.id) continue;
            if (!sym_eq(f->u.fn.owner, owner)) continue;
            APUSH(out, fs->overs[oi]);
        }
    }
    if (!c->pre) return NULL;
    FnSym *pfs = map_get(c->pre->fns, key);
    if (pfs) {
        for (usize oi = 0; oi < ALEN(pfs->overs); oi++) {
            Node *f = pfs->overs[oi].fn;
            if (!f->u.fn.owner.id) continue;
            if (!sym_eq(f->u.fn.owner, owner)) continue;
            Overload ov = { .fn = f, .home = c->prelude };
            APUSH(out, ov);
        }
    }
    if (n_out) *n_out = ALEN(out);
    return out;
}

// Resolve a value path. Single names walk the scope ladder; qualified
// THE SHADOW-HOME LAW's value seat: the home's own decls (fns
// with their overload sets, consts) and its item-imported values —
// exactly the names the home's own body resolved. The overload
// marker binds for the home's sets: the clone's call site resolves
// among the HOME's arms only, the site's same-named decls never
// join (their silent join changed the body's meaning — the
// measured hazard: seven()+1 answered 101 at a site declaring its
// own seven)
static Sem *ck_home_value(Ck *c, Sym name) {
    const char *key = sym_str(name);
    ModSyms *hs = ck_syms_of(c, c->alt_home);
    if (hs) {
        FnSym *hfs = map_get(hs->fns, key);
        if (hfs) {
            Sem *s = arena_alloc(g_ar, sizeof *s, 16);
            memset(s, 0, sizeof *s);
            s->fn = hfs->overs[0].fn;
            s->home = hfs->overs[0].home;
            s->ty = ALEN(hfs->overs) == 1 ? fn_type_of(c, s->fn)
                                          : ty_err();
            return s;
        }
        Node *hk = map_get(hs->consts, key);
        if (hk) {
            Sem *s = arena_alloc(g_ar, sizeof *s, 16);
            memset(s, 0, sizeof *s);
            s->item = hk;
            s->home = c->alt_home;
            s->konst = hk;
            s->ty = hk->u.konst.ty ? hk->u.konst.ty : ck_const_ty(hk);
            return s;
        }
    }
    Binding *hb = map_get(c->alt_home->imports, key);
    if (hb && hb->kind == BIND_ITEM && hb->item && hb->home) {
        if (hb->item->kind == ND_FN) {
            // the binding's home knows the fn under its OWN name
            // (the import may bind an `as` rename)
            const char *hkey = sym_str(hb->item->u.fn.name);
            ModSyms *ihs = ck_syms_of(c, hb->home);
            FnSym *ifs2 = ihs ? map_get(ihs->fns, hkey) : NULL;
            if (ifs2) {
                Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                memset(s, 0, sizeof *s);
                s->fn = ifs2->overs[0].fn;
                s->home = ifs2->overs[0].home;
                s->ty = ALEN(ifs2->overs) == 1 ? fn_type_of(c, s->fn)
                                               : ty_err();
                return s;
            }
        } else if (hb->item->kind == ND_CONST
                   || hb->item->kind == ND_STATIC
                   || hb->item->kind == ND_EXTERN) {
            Sem *s = arena_alloc(g_ar, sizeof *s, 16);
            memset(s, 0, sizeof *s);
            s->item = hb->item;
            s->home = hb->home;
            s->konst = hb->item;
            s->ty = hb->item->u.konst.ty ? hb->item->u.konst.ty
                                         : ck_const_ty(hb->item);
            return s;
        }
    }
    return NULL;
}

// names go through import bindings. Returns NULL when nothing binds.
Sem *ck_resolve_path(Ck *c, Module *from, Sym *segs) {
    if (ALEN(segs) == 1) {
        Sym name = segs[0];
        if (c->cur) {
            for (Local *l = c->cur->locals; l; l = l->up)
                if (sym_eq(l->name, name)) {
                    Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                    memset(s, 0, sizeof *s);
                    s->ty = l->ty;
                    s->local = true;
                    s->loc = l;
                    return s;
                }
        }
        // THE SHADOW-HOME LAW: a clone re-check resolves its free
        // names through the home's scope FIRST — exactly as the
        // home's own body did (the clone's own locals aside, which
        // the walk above already answered). The site's bindings
        // answer only on the home's miss, so a site shadow never
        // changes a clone's meaning
        if (c->alt_home && c->alt_home != from) {
            Sem *hv = ck_home_value(c, name);
            if (hv) return hv;
        }
        const char *key = sym_str(name);
        ModSyms *ms = ck_syms_of(c, from);
        if (ms) {
            FnSym *fs = map_get(ms->fns, key);
            if (fs && ALEN(fs->overs) == 1) {
                Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                memset(s, 0, sizeof *s);
                s->fn = fs->overs[0].fn;
                s->home = fs->overs[0].home;
                s->ty = fn_type_of(c, s->fn);
                return s;
            }
            if (fs && ALEN(fs->overs) > 1) {
                // overload set: the call site resolves (B4.2); bind a
                // marker so "unknown name" does not also fire
                Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                memset(s, 0, sizeof *s);
                s->ty = ty_err();
                s->fn = fs->overs[0].fn;   // representative
                s->home = fs->overs[0].home;
                return s;
            }
            Node *k = map_get(ms->consts, key);
            if (k) {
                Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                memset(s, 0, sizeof *s);
                s->item = k;
                s->home = from;
                s->konst = k;
                s->ty = k->u.konst.ty ? k->u.konst.ty : ck_const_ty(k);
                return s;
            }
        }
        // item-imported values (use other.f;): the binding is the
        // item itself, used unqualified under its own or the `as`
        // name (module-system §2) — the home's full overload set
        // rides the name
        if (from) {
            Binding *b = map_get(from->imports, key);
            if (b && b->kind == BIND_ITEM && b->item && b->home) {
                if (b->item->kind == ND_FN) {
                    // the home knows the fn under its OWN name (the
                    // import may bind an `as` rename)
                    const char *hkey = sym_str(b->item->u.fn.name);
                    ModSyms *hs = ck_syms_of(c, b->home);
                    FnSym *fs2 = hs ? map_get(hs->fns, hkey) : NULL;
                    if (fs2) {
                        Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                        memset(s, 0, sizeof *s);
                        s->fn = fs2->overs[0].fn;
                        s->home = fs2->overs[0].home;
                        if (ALEN(fs2->overs) == 1)
                            s->ty = fn_type_of(c, s->fn);
                        else
                            s->ty = ty_err();   // the call site resolves
                        return s;
                    }
                } else if (b->item->kind == ND_CONST
                           || b->item->kind == ND_STATIC
                           || b->item->kind == ND_EXTERN) {
                    Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                    memset(s, 0, sizeof *s);
                    s->item = b->item;
                    s->home = b->home;
                    s->konst = b->item;
                    s->ty = b->item->u.konst.ty
                                ? b->item->u.konst.ty
                                : ck_const_ty(b->item);
                    return s;
                }
            }
        }
        if (from != c->g->root) {
            // build params reach every module; statics stay private
            // to their home (module-system §5 — outsiders reach the
            // state through fns)
            ModSyms *rs = ck_syms_of(c, c->g->root);
            Node *k = rs ? map_get(rs->consts, key) : NULL;
            if (k && k->kind == ND_CONST) {
                Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                memset(s, 0, sizeof *s);
                s->item = k;
                s->home = c->g->root;
                s->konst = k;
                s->ty = k->u.konst.ty ? k->u.konst.ty : ck_const_ty(k);
                return s;
            }
        }
        FnSym *pfs = map_get(c->pre->fns, key);
        if (pfs && ALEN(pfs->overs) == 1) {
            Sem *s = arena_alloc(g_ar, sizeof *s, 16);
            memset(s, 0, sizeof *s);
            s->fn = pfs->overs[0].fn;
            s->home = c->prelude;
            s->ty = fn_type_of(c, s->fn);
            return s;
        }
        Node *pk = map_get(c->pre->consts, key);
        if (pk) {
            Sem *s = arena_alloc(g_ar, sizeof *s, 16);
            memset(s, 0, sizeof *s);
            s->item = pk;
            s->home = c->prelude;
            // W.0.2.3h h4: the konst slot rides (have_threads is
            // read like any const — the emit side folds it)
            s->konst = pk;
            s->ty = pk->u.konst.ty ? pk->u.konst.ty : ty_err();
            return s;
        }
        return NULL;
    }

    // qualified: walk import bindings
    Binding *b = NULL;
    // THE SHADOW-HOME LAW's qualified seat: the home's own use
    // block bound the module the body qualified through — the
    // clone's head resolves through the HOME's binding first,
    // exactly as the home's own body did (the site's own binding
    // of the same name never answers for a body it did not write)
    if (c->alt_home && c->alt_home != from) {
        Binding *hb = map_get(c->alt_home->imports, sym_str(segs[0]));
        if (hb && hb->kind == BIND_MODULE) b = hb;
    }
    if (!b) b = map_get(from->imports, sym_str(segs[0]));
    if (!b || b->kind != BIND_MODULE) {
        // item imports bind items directly: a.itemname where a is BIND_ITEM?
        // no — item bindings are unqualified. Qualified paths need modules.
        return NULL;
    }
    Module *m = b->m;
    Sem *out = NULL;
    for (usize i = 1; i < ALEN(segs); i++) {
        const char *key = sym_str(segs[i]);
        ModSyms *ms = ck_syms_of(c, m);
        Sem *s = arena_alloc(g_ar, sizeof *s, 16);
        memset(s, 0, sizeof *s);
        Binding *rx = NULL;
        if (m->reexports) rx = map_get(m->reexports, key);
        if (rx && rx->kind == BIND_ITEM && rx->item) {
            // a facade's pub use: the re-exported item answers in
            // its home's shape (module-system §6)
            if (rx->item->kind == ND_FN) {
                s->fn = rx->item;
                s->home = rx->home;
                s->ty = fn_type_of(c, rx->item);
            } else if (rx->item->kind == ND_CONST) {
                s->item = rx->item;
                s->home = rx->home;
                s->konst = rx->item;
                s->ty = rx->item->u.konst.ty
                        ? rx->item->u.konst.ty : ty_err();
            } else {
                s->item = rx->item;
                s->home = rx->home;
                s->ty = ty_err();
            }
        } else if (ms) {
            FnSym *fs = map_get(ms->fns, key);
            Node *k = fs ? NULL : map_get(ms->consts, key);
            TypeSym *ts = (fs || k) ? NULL : map_get(ms->types, key);
            // a module-qualified name answers a FREE fn only: a
            // method lives in its owner's namespace and may share
            // the free fn's spelling (the two FnSym overloads the
            // method-call lane resolves by receiver). Without the
            // filter the qualified path saw overs > 1 and failed
            // silently — the caller reported the path's own PREFIX
            // as unknown, far from the real name.
            Node *free_over = NULL;
            usize nfree = 0;
            if (fs) {
                for (usize oi = 0; oi < ALEN(fs->overs); oi++) {
                    Node *fo = fs->overs[oi].fn;
                    if (fo->u.fn.owner.id) continue;
                    free_over = fo;
                    nfree++;
                }
            }
            if (fs && nfree == 1) {
                s->fn = free_over;
                s->home = m;
                s->ty = fn_type_of(c, free_over);
            } else if (k) {
                s->item = k;
                s->home = m;
                s->ty = k->u.konst.ty ? k->u.konst.ty : ty_err();
            } else if (ts) {
                s->item = ts->decl;
                s->home = m;
                s->ty = ty_err();   // type in value position — B4.2 judges
            } else {
                s = NULL;
            }
        } else {
            s = NULL;
        }
        if (!s) return NULL;
        out = s;
        // (deeper qualification — module.enum.variant — lands with
        // the expression checker's constructor resolution)
        if (i + 1 < ALEN(segs)) return NULL;
    }
    return out;
}

// ---- entry ---------------------------------------------------------------------------

bool module_visible(Ck *c, Module *m) {
    if (m == c->cur_mod) return true;
    if (m == c->prelude) return true;
    if (!c->cur_mod) return false;
    for (usize i = 0; i < ALEN(c->cur_mod->closure); i++)
        if (c->cur_mod->closure[i] == m) return true;
    return false;
}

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

static void check_annotation(Ck *c, Node *at, Ty *t) {
    if (!t) return;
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
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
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
        // arity: type arguments match the declaration's parameters
        GParam *gps = ts->decl->kind == ND_STRUCT ? ts->decl->u.struct_.gparams
                    : ts->decl->kind == ND_ENUM ? ts->decl->u.enum_.gparams
                    : NULL;
        // stamp the resolved decl: the annotation's named types keep
        // their binding when the Ty crosses a module boundary inside
        // a signature (a consumer that never imported the name still
        // reads the payload's fields — name re-lookup in ITS scope
        // would fail; ty_eq never reads decl)
        t->u.app.decl = ts->decl;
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
static void rewrite_seats(Ck *c, Node *tr, Ty *t) {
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
static void ck_repr_c_law(Ck *c, Node *d) {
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

// W.0.4.0 §31.4 (3b): one seat of the signature whitelist's
// repr(C) growth — a #[repr(C)] struct in a two-segment extern's
// seats is the BY-VALUE class (the payload copy; sret by the
// platform rule, the CLayout row's classification). The class is
// CONCRETE: a generic repr(C) decl refuses at the crossing
static void ck_repr_c_crossing(Ck *c, Module *m, Node *d, Ty *t) {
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

static void check_module_annotations(Ck *c, Module *m) {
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
                Node *m = d->u.trait_.members[mm];
                if (m->kind == ND_TYPE_SEAT) continue;   // 2a: a seat declares no signature
                // 2d: bare seat idents become Self-projections first
                for (usize pp = 0; pp < ALEN(m->u.fn.params); pp++)
                    rewrite_seats(c, d, m->u.fn.params[pp].ty);
                rewrite_seats(c, d, m->u.fn.ret);
                for (usize pp = 0; pp < ALEN(m->u.fn.params); pp++)
                    check_annotation(c, d, m->u.fn.params[pp].ty);
                check_annotation(c, d, m->u.fn.ret);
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
            Ty *ft = d->u.konst.ty;
            if (!ft || ft->kind != TY_FN) break;
            for (usize p = 0; p < ALEN(ft->u.fn.params); p++) {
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
            for (usize p = 0; p < ALEN(ft->u.fn.params); p++)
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

// Impl method bodies: Self binds the target; a generic impl's
// bracket idents bind fresh tvars over the target's arguments.
// Default-body members the impl omits MATERIALIZE here as real
// methods of the target (type-system §4): the trait member clones
// with Self substituted, checks in the impl's home scope (its
// calls to the trait's other members resolve statically to the
// satisfying methods), and appends to the impl's method list —
// candidate collection, satisfaction lookup, and the emitter all
// walk that list, so nothing downstream distinguishes it.
static void check_impl_bodies(Ck *c, Module *m) {
    c->cur_mod = m;
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *im = m->pf->decls[i];
        if (im->kind != ND_IMPL) continue;
        TypeSym *tts = ck_lookup_type(c, m, im->u.impl_.target);
        Subst *subs = NULL;
        // generic impl: bracket idents are fresh variables
        for (usize t = 0; t < ALEN(im->u.impl_.targs); t++) {
            Subst s = { .name = im->u.impl_.targs[t],
                        .to = ty_var(im->u.impl_.targs[t]) };
            APUSH(subs, s);
        }
        // §15/§25: Self names the target throughout the impl —
        // declared methods substitute it like the default-body
        // clones always did (params, rets, and bodies alike)
        if (tts) {
            Subst sf = { .name = SYM_NONE, .to = NULL };
            if (ALEN(im->u.impl_.targs)) {
                Ty **tinst = NULL;
                for (usize t = 0; t < ALEN(im->u.impl_.targs); t++) {
                    Ty *tv = ty_var(im->u.impl_.targs[t]);
                    APUSH(tinst, tv);
                }
                sf.to = ty_app(im->u.impl_.target, tinst);
            } else {
                sf.to = ck_subst_ty(c, ty_app(im->u.impl_.target, NULL),
                                    tts->decl->kind == ND_STRUCT ? subs
                                                                 : NULL);
            }
            if (sf.to) APUSH(subs, sf);
        }
        // the receiver instance: a generic impl's bracket idents
        // ARE the target's type arguments (Cell[T], never Cell[])
        Ty *self_ty = NULL;
        if (tts) {
            if (ALEN(im->u.impl_.targs)) {
                Ty **tinst = NULL;
                for (usize t = 0; t < ALEN(im->u.impl_.targs); t++) {
                    Ty *tv = ty_var(im->u.impl_.targs[t]);
                    APUSH(tinst, tv);
                }
                self_ty = ty_app(im->u.impl_.target, tinst);
            } else {
                self_ty = ck_subst_ty(c, ty_app(im->u.impl_.target, NULL),
                                      tts->decl->kind == ND_STRUCT ? subs
                                                                   : NULL);
            }
        }
        // the trait decl (for default bodies)
        Node *trait = NULL;
        {
            Sym *tsegs = im->u.impl_.trait_path->u.path.segs;
            if (ALEN(tsegs) == 1) {
                TypeSym *trs = ck_lookup_type(c, m, tsegs[0]);
                trait = trs && trs->decl->kind == ND_TRAIT ? trs->decl : NULL;
            } else {
                Binding *b = map_get(m->imports, sym_str(tsegs[0]));
                if (b && b->kind == BIND_MODULE) {
                    ModSyms *tms = ck_syms_of(c, b->m);
                    TypeSym *trs = tms
                        ? map_get(tms->types, sym_str(tsegs[1])) : NULL;
                    trait = trs && trs->decl->kind == ND_TRAIT
                            ? trs->decl : NULL;
                }
            }
        }
        if (trait && self_ty) {
            for (usize mm = 0; mm < ALEN(trait->u.trait_.members); mm++) {
                Node *mem = trait->u.trait_.members[mm];
                if (mem->kind == ND_TYPE_SEAT) continue;   // 2a: seats have no default body
                if (!mem->u.fn.body) continue;
                bool provided = false;
                for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
                    if (im->u.impl_.methods[k]->kind == ND_TYPE_SEAT) continue;   // 2a: a pin is not a provision
                    else if (sym_eq(im->u.impl_.methods[k]->u.fn.name,
                               mem->u.fn.name))
                        provided = true;
                if (provided) continue;
                // Self -> the target over the clone substitution
                Subst *dsubs = NULL;
                for (usize t = 0; t < ALEN(subs); t++) {
                    Subst s = subs[t];
                    APUSH(dsubs, s);
                }
                Subst sf = { .name = intern("Self"), .to = self_ty };
                APUSH(dsubs, sf);
                extern Node *ck_clone_default_member(Ck *c, Node *mem,
                                                     Sym target,
                                                     Subst *dsubs);
                Node *clone = ck_clone_default_member(c, mem,
                                                      im->u.impl_.target,
                                                      dsubs);
                if (!clone) continue;
                APUSH(im->u.impl_.methods, clone);
                // register like a declared method (collection ran
                // before this pass)
                ModSyms *ms = ck_syms_of(c, m);
                if (ms) {
                    const char *mk = sym_str(clone->u.fn.name);
                    FnSym *mfs = map_get(ms->fns, mk);
                    if (!mfs) {
                        mfs = arena_alloc(g_ar, sizeof *mfs, 16);
                        memset(mfs, 0, sizeof *mfs);
                        map_put(ms->fns, mk, mfs);
                    }
                    Overload ov = { .fn = clone, .home = m };
                    APUSH(mfs->overs, ov);
                }
            }
        }
        // a generic impl's methods carry the impl's own generics —
        // the same implicit owner-generics law as struct methods —
        // so call sites unify the receiver and instantiate per
        // concrete type (Bounds ride from the impl's [T: ...] by
        // name; the bare receiver takes the target instance)
        // stamp the receiver's type on the node for EVERY impl
        // method: a NULL self type emits as one lane, and an enum
        // receiver is a multi-lane row — the caller pushes the full
        // row against a one-lane param (defect 48; struct receivers
        // hid it: a ref is one lane too). Default-body clones ride
        // the same stamp (they were appended above)
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
            if (im->u.impl_.methods[k]->kind == ND_TYPE_SEAT) continue;   // 2a
            Node *f = im->u.impl_.methods[k];
            if (self_ty && ALEN(f->u.fn.params)
                && sym_eq(f->u.fn.params[0].name, intern("self"))
                && !f->u.fn.params[0].ty)
                f->u.fn.params[0].ty = self_ty;
        }
        if (ALEN(im->u.impl_.targs)) {
            for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
                if (im->u.impl_.methods[k]->kind == ND_TYPE_SEAT) continue;   // 2a
                Node *f = im->u.impl_.methods[k];
                if (ALEN(f->u.fn.gparams)) continue;
                for (usize t = 0; t < ALEN(im->u.impl_.targs); t++) {
                    GParam gp;
                    memset(&gp, 0, sizeof gp);
                    gp.name = im->u.impl_.targs[t];
                    for (usize g = 0; g < ALEN(im->u.impl_.gparams); g++)
                        if (sym_eq(im->u.impl_.gparams[g].name,
                                   im->u.impl_.targs[t]))
                            gp.bounds = im->u.impl_.gparams[g].bounds;
                    APUSH(f->u.fn.gparams, gp);
                }
            }
        }
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++) {
            if (im->u.impl_.methods[k]->kind == ND_TYPE_SEAT) continue;   // 2a
            Node *f = im->u.impl_.methods[k];
            // pin-the-node (§25): Self in a declared signature
            // substitutes onto the NODE (params and ret) — call
            // sites and the emitter see the concrete target (the
            // pin-the-node law, defect 48/104's; raw Self never
            // escapes the impl)
            for (usize p = 0; p < ALEN(f->u.fn.params); p++)
                if (f->u.fn.params[p].ty)
                    f->u.fn.params[p].ty =
                        ck_subst_ty(c, f->u.fn.params[p].ty, subs);
            if (f->u.fn.ret)
                f->u.fn.ret = ck_subst_ty(c, f->u.fn.ret, subs);
            Ty **ps = NULL;
            for (usize p = 0; p < ALEN(f->u.fn.params); p++) {
                Ty *t = f->u.fn.params[p].ty;
                if (!t) t = self_ty;   // bare self binds the target
                if (!t) t = ty_err();
                APUSH(ps, t);
            }
            Ty *ret = f->u.fn.ret;
            if (!ret) ret = ty_unit();
            ck_fn_body(c, f, ps, ret, f->u.fn.params, false);
            // the §24-5 no-resurrect walk rides the same pass (a
            // pure syntactic refusal over the checked body)
            if (ck_is_drop_method(c, f)) ck_check_drop_body(c, f);
        }
    }
}

// Free-fn and test-block bodies (generic fns and impls ride B4.4).
static void check_module_bodies(Ck *c, Module *m) {
    c->cur_mod = m;
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        if (d->kind == ND_FN) {
            // self receivers are method-only
            if (ALEN(d->u.fn.params) && !d->u.fn.owner.id
                && sym_eq(d->u.fn.params[0].name, intern("self"))) {
                diag_err(d->span, "'self' is legal only in methods");
                c->ok = false;
                continue;
            }
            // §14: mut parameters and receivers are handles-only; an
            // enum/builtin owner's bare `mut self` is refused (values)
            TypeSym *owner_ts = NULL;
            if (d->u.fn.owner.id)
                owner_ts = ck_lookup_type(c, m, d->u.fn.owner);
            for (usize p = 0; p < ALEN(d->u.fn.params); p++) {
                Param *pa = &d->u.fn.params[p];
                if (!pa->is_mut) continue;
                if (!pa->ty) {
                    // bare mut self: owner must be a struct
                    if (owner_ts && owner_ts->decl->kind != ND_STRUCT) {
                        diag_err(d->span, "a mut receiver needs a handle "
                                 "owner; '%s' is a value type",
                                 sym_str(d->u.fn.owner));
                        c->ok = false;
                    }
                    continue;
                }
                if (pa->ty->kind == TY_APP) {
                    TypeSym *ts = ck_lookup_type(c, m, pa->ty->u.app.name);
                    if (ts && ts->decl->kind == ND_ENUM) {
                        diag_err(d->span, "mut parameter '%s' is handles-only; "
                                 "'%s' is a value — rebind with 'let mut'",
                                 sym_str(pa->name), ty_fmt(pa->ty));
                        c->ok = false;
                    }
                    continue;
                }
                if (!ck_handle_ty(c, pa->ty)) {
                    diag_err(d->span, "mut parameter '%s' is handles-only "
                             "('%s' carries no store-through view)",
                             sym_str(pa->name), ty_fmt(pa->ty));
                    c->ok = false;
                }
            }
            if (ALEN(d->u.fn.gparams)) {
                ck_check_generic_fn(c, d);   // template check under tvars
                continue;
            }
            Ty **ps = NULL;
            for (usize p = 0; p < ALEN(d->u.fn.params); p++) {
                Ty *t = d->u.fn.params[p].ty;
                if (!t && p == 0 && d->u.fn.owner.id
                    && sym_eq(d->u.fn.params[p].name, intern("self"))
                    && owner_ts) {
                    // bare self: the owner's type (structs only reach
                    // here; enum owners type their methods B7.2)
                    t = ty_app(owner_ts->decl->u.struct_.name, NULL);
                }
                if (!t) t = ty_err();
                APUSH(ps, t);
            }
            Ty *ret = d->u.fn.ret ? d->u.fn.ret : ty_unit();
            ck_fn_body(c, d, ps, ret, d->u.fn.params, false);
        } else if (d->kind == ND_TEST) {
            // the body checks as a real (synthesized) unit fn —
            // c->cur->fn must always be an ND_FN node so reads of
            // u.fn fields never union-pun the ND_TEST arm
            Node *wrap = ck_test_wrapper(d);
            CkFn cf;
            memset(&cf, 0, sizeof cf);
            cf.fn = wrap;
            cf.ret = ty_unit();
            CkFn *saved = c->cur;
            c->cur = &cf;
            ck_block(c, d->u.test_.body, ty_unit());
            c->cur = saved;
        }
    }
}

static void scan_decls_float(ModGraph *g);

// the emitter's threads-profile flag (the capability const's
// default carrier — declared locally to avoid emit.h's collisions)
extern bool g_emit_threads;

bool check_graph_set(ModGraph *g, const char **names, const char **values,
                     usize nsets) {
    g_saw_float = false;   // W.R4: per-compile reset (the driver's
                           // real entry — check_graph delegates here)
    g_saw_base = false;
    // arena-lived so g_ck stays valid after the pass (tests, driver)
    Ck *ck = arena_alloc(g_ar, sizeof *ck, 16);
    memset(ck, 0, sizeof *ck);
    ck->cmp_demand = map_new();   // B7.5 comparison-step demand
    ck->struct_insts = map_new(); // B7.5 generic-struct instances
    ck->slice_elems = map_new(); // B7.5 managed slice element kinds
    ck->g = g;
    ck->ok = true;
    g_ck = ck;
    sem_table = map_new();
    ck->syms_by_mod = map_new();

    ck->prelude = load_prelude(ck);
    if (!ck->prelude || !ck->prelude->pf) {
        diag_err(SPAN_NONE, "the prelude failed to load");
        return false;
    }
    collect_module_syms(ck, ck->prelude);
    ck->pre = ck_syms_of(ck, ck->prelude);

    for (usize i = 0; i < ALEN(g->modules); i++)
        collect_module_syms(ck, g->modules[i]);

    // A1: the split + the fold run with the whole graph's trait
    // table loaded — resolution is order-independent, and every
    // check walk below reads the normalized arrays
    ck_normalize_generics(ck, ck->prelude);
    for (usize i = 0; i < ALEN(g->modules); i++)
        ck_normalize_generics(ck, g->modules[i]);

    // W.0.2.3h h4 (§27-5): the capability const's value rides the
    // target profile — have_threads is true exactly on the threads
    // target. Applied ALWAYS (the prelude's literal is a
    // placeholder; the fold only walks root consts, so the
    // prelude's own const would never fold without this); a --set
    // override (either way) lands AFTER and wins
    {
        Node *hk = NULL;
        const char *hv = g_emit_threads ? "true" : "false";
        if (!ck_apply_set(ck, "have_threads", hv, &hk)) {
            ck->ok = false;
            return false;
        }
    }
    // build parameters first, then the fold fixpoint (B5.1)
    for (usize i = 0; i < nsets; i++) {
        Node *k;
        if (!ck_apply_set(ck, names[i], values[i], &k)) {
            ck->ok = false;
            return false;
        }
    }
    ck_fold_all(ck);

    ck_reset_registry();
    // the prelude rides every checking pass from B6.3 on: its bodies
    // are emitted into programs, so they check like user code
    // (defect 29: this pass list once lived in a fixed [32] array —
    // a 32-module graph silently skipped its last module's check
    // and the failure only surfaced at emit)
    usize npass = 1 + ALEN(g->modules);
    Module **pass_mods = arena_alloc(g_ar, npass * sizeof *pass_mods, 16);
    npass = 0;
    pass_mods[npass++] = ck->prelude;
    for (usize i = 0; i < ALEN(g->modules); i++)
        pass_mods[npass++] = g->modules[i];
    for (usize i = 0; i < npass; i++)
        check_module_annotations(ck, pass_mods[i]);
    // trait declarations, then the impl registry, then impl laws
    for (usize i = 0; i < npass; i++) {
        ck->cur_mod = pass_mods[i];
        for (usize d = 0; d < ALEN(pass_mods[i]->pf->decls); d++) {
            Node *n = pass_mods[i]->pf->decls[d];
            if (n->kind == ND_TRAIT) ck_check_trait_decl(ck, n);
            if (n->kind == ND_IMPL) ck_register_impl(ck, n, pass_mods[i]);
        }
    }
    for (usize i = 0; i < npass; i++) {
        ck->cur_mod = pass_mods[i];
        for (usize d = 0; d < ALEN(pass_mods[i]->pf->decls); d++) {
            Node *n = pass_mods[i]->pf->decls[d];
            if (n->kind == ND_IMPL) ck_check_impl_decl(ck, n, pass_mods[i]);
        }
    }
    for (usize i = 0; i < npass; i++)
        check_impl_bodies(ck, pass_mods[i]);
    for (usize i = 0; i < npass; i++)
        check_module_bodies(ck, pass_mods[i]);

    scan_decls_float(g);   // W.R4: the decl-surface half
    return ck->ok && diag_errors() == 0;
}

// W.R4: the decl surfaces a const fold or a table resolution can
// reach without sem_set — const/static types, fn signatures,
// struct fields, enum payloads. Every VALUE path still rides
// sem_set; this closes the declaration holes.
static void scan_decls_float(ModGraph *g) {
    for (usize mi = 0; mi < ALEN(g->modules); mi++) {
        Node **ds = g->modules[mi]->pf->decls;
        for (usize i = 0; i < ALEN(ds); i++) {
            Node *d = ds[i];
            Ty *t = NULL;
            if (d->kind == ND_CONST || d->kind == ND_STATIC) t = d->u.konst.ty;
            if (d->kind == ND_FN) {
                for (usize p = 0; p < ALEN(d->u.fn.params); p++) {
                    t = d->u.fn.params[p].ty;
                    if (t && (t->kind == TY_F32 || t->kind == TY_F64))
                        g_saw_float = true;
                }
                t = d->u.fn.ret;
            }
            if (d->kind == ND_STRUCT)
                for (usize fl = 0; fl < ALEN(d->u.struct_.fields); fl++) {
                    t = d->u.struct_.fields[fl].ty;
                    if (t && (t->kind == TY_F32 || t->kind == TY_F64))
                        g_saw_float = true;
                }
            if (d->kind == ND_ENUM)
                for (usize v = 0; v < ALEN(d->u.enum_.variants); v++) {
                    Ty **ts = d->u.enum_.variants[v].tuple_tys;
                    for (usize tt = 0; tt < ALEN(ts); tt++) {
                        t = ts[tt];
                        if (t && (t->kind == TY_F32 || t->kind == TY_F64))
                            g_saw_float = true;
                    }
                }
            if (t && (t->kind == TY_F32 || t->kind == TY_F64))
                g_saw_float = true;
        }
    }
}

bool check_graph(ModGraph *g) {
    return check_graph_set(g, NULL, NULL, 0);
}


// An unannotated const's inferred type from its folded value (§2:
// integers default i32, floats f64 — strings and bools carry their own).
Ty *ck_const_ty(Node *k) {
    if (k->u.konst.ty) return k->u.konst.ty;
    extern void *ck_const_val_public(Node *d);
    void *v = ck_const_val_public(k);
    if (!v) return ty_err();
    u8 kind = *(u8 *)ck_const_val_public(k);
    if (kind == 1) {   // CV_INT — the value's birth width, i32 default
                       // (CUT 11c: a suffixed init infers its width)
        extern const Ty *ck_const_val_ty_public(Node *d);
        const Ty *vt = ck_const_val_ty_public(k);
        return vt ? (Ty *)vt : ty_new(TY_I32);
    }
    if (kind == 2) return ty_new(TY_F64);   // CV_FLOAT
    if (kind == 3) return ty_new(TY_BOOL);  // CV_BOOL
    if (kind == 4) return ty_new(TY_STRING);
    return ty_err();
}
