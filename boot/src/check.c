// check.c — the checker core (B4.1): symbol tables, the prelude,
// name resolution, method candidate sets.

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

Sem *sem_set(Node *n, Ty *ty) {
    Sem *s = sem_of(n);
    s->ty = ty;
    return s;
}

// ---- names ----------------------------------------------------------------------

Sym decl_name(Node *d) {
    switch (d->kind) {
    case ND_FN: return d->u.fn.name;
    case ND_STRUCT: return d->u.struct_.name;
    case ND_ENUM: return d->u.enum_.name;
    case ND_TRAIT: return d->u.trait_.name;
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

static void collect_module_syms(Ck *c, Module *m) {
    ModSyms *ms = syms_new();
    char mkey[40];
    snprintf(mkey, sizeof mkey, "m%llx", (unsigned long long)(uintptr_t)m);
    map_put(c->syms_by_mod, mkey, ms);
    if (!m->pf) return;
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        switch (d->kind) {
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

ModSyms *ck_syms_of(Ck *c, Module *m) {
    char mkey[40];
    snprintf(mkey, sizeof mkey, "m%llx", (unsigned long long)(uintptr_t)m);
    return map_get(c->syms_by_mod, mkey);
}

// ---- the prelude -----------------------------------------------------------------

static Module *load_prelude(Ck *c) {
    const char *std = mods_std_dir();   // "<exe dir>/../std"
    if (!std) return NULL;
    const char *root = mod_dir_of(std); // the repo/build root
    const char *path = arena_sprintf(g_ar, "%s/boot/prelude/prelude.rho", root);
    Module *m = arena_alloc(g_ar, sizeof *m, 16);
    memset(m, 0, sizeof *m);
    m->path = path;
    m->dir = mod_dir_of(path);
    m->name = intern("prelude");
    m->items = map_new();
    m->imports = map_new();
    m->reexports = map_new();
    if (!mod_load_file_into(m)) {
        c->ok = false;
        return NULL;
    }
    m->load_state = 2;
    return m;
}

// ---- name resolution -----------------------------------------------------------------
//
// locals → module items → root build-parameter consts → prelude.
// Only root CONSTS have prelude status (module-system §9); types
// and functions travel through `use`.

TypeSym *ck_lookup_type(Ck *c, Module *from, Sym name) {
    const char *key = sym_str(name);
    ModSyms *ms = ck_syms_of(c, from);
    if (ms) {
        TypeSym *ts = map_get(ms->types, key);
        if (ts) return ts;
    }
    return map_get(c->pre->types, key);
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
                s->ty = k->u.konst.ty ? k->u.konst.ty : ty_err();
                return s;
            }
        }
        if (from != c->g->root) {
            ModSyms *rs = ck_syms_of(c, c->g->root);
            Node *k = rs ? map_get(rs->consts, key) : NULL;
            if (k) {
                Sem *s = arena_alloc(g_ar, sizeof *s, 16);
                memset(s, 0, sizeof *s);
                s->item = k;
                s->home = c->g->root;
                s->ty = k->u.konst.ty ? k->u.konst.ty : ty_err();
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
            s->ty = pk->u.konst.ty ? pk->u.konst.ty : ty_err();
            return s;
        }
        return NULL;
    }

    // qualified: walk import bindings
    Binding *b = map_get(from->imports, sym_str(segs[0]));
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
        if (ms) {
            FnSym *fs = map_get(ms->fns, key);
            Node *k = fs ? NULL : map_get(ms->consts, key);
            TypeSym *ts = (fs || k) ? NULL : map_get(ms->types, key);
            if (fs && ALEN(fs->overs) == 1) {
                s->fn = fs->overs[0].fn;
                s->home = m;
                s->ty = fn_type_of(c, s->fn);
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

// Annotation validation: every named type resolves; Self is not yet
// legal outside trait/impl contexts (impls ride B4.4).
static void check_annotation(Ck *c, Node *at, Ty *t) {
    if (!t) return;
    if (t->kind == TY_APP) {
        TypeSym *ts = ck_lookup_type(c, c->cur_mod, t->u.app.name);
        if (!ts && !c->cur) {
            diag_err(at->span, "unknown type '%s'", ty_fmt(t));
            c->ok = false;
            return;
        }
        if (!ts && c->cur) {
            // inside a fn: unresolved types are errors too
            diag_err(at->span, "unknown type '%s'", ty_fmt(t));
            c->ok = false;
            return;
        }
        for (usize i = 0; i < ALEN(t->u.app.args); i++)
            check_annotation(c, at, t->u.app.args[i]);
        return;
    }
    if (t->kind == TY_SLICE || t->kind == TY_WEAK) {
        check_annotation(c, at, t->u.elem);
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
    }
}

static void check_local_annotations(Ck *c, Node *s);

// Walk every declared type annotation in the module.
static void check_module_annotations(Ck *c, Module *m) {
    c->cur_mod = m;
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        switch (d->kind) {
        case ND_FN:
            for (usize p = 0; p < ALEN(d->u.fn.params); p++)
                check_annotation(c, d, d->u.fn.params[p].ty);
            check_annotation(c, d, d->u.fn.ret);
            if (d->u.fn.body)
                for (usize s = 0; s < ALEN(d->u.fn.body->u.block.stmts); s++)
                    check_local_annotations(c, d->u.fn.body->u.block.stmts[s]);
            break;
        case ND_STRUCT:
            for (usize f = 0; f < ALEN(d->u.struct_.fields); f++)
                check_annotation(c, d, d->u.struct_.fields[f].ty);
            break;
        case ND_ENUM:
            for (usize v = 0; v < ALEN(d->u.enum_.variants); v++) {
                VariantDef *vd = &d->u.enum_.variants[v];
                for (usize k = 0; k < ALEN(vd->tuple_tys); k++)
                    check_annotation(c, d, vd->tuple_tys[k]);
                for (usize k = 0; k < ALEN(vd->fields); k++)
                    check_annotation(c, d, vd->fields[k].ty);
            }
            break;
        default:
            break;
        }
    }
}

static void check_local_annotations(Ck *c, Node *s) {
    if (!s) return;
    if (s->kind == ND_LET) check_annotation(c, s, s->u.let_.ty);
    if (s->kind == ND_BLOCK) {
        for (usize i = 0; i < ALEN(s->u.block.stmts); i++)
            check_local_annotations(c, s->u.block.stmts[i]);
    }
    if (s->kind == ND_IF) {
        check_local_annotations(c, s->u.if_.then_blk);
        check_local_annotations(c, s->u.if_.else_blk);
    }
    if (s->kind == ND_WHILE || s->kind == ND_LOOP)
        check_local_annotations(c, s->u.loop_.body);
    if (s->kind == ND_MATCH)
        for (usize i = 0; i < ALEN(s->u.match_.arms); i++)
            check_local_annotations(c, s->u.match_.arms[i]->u.arm.body);
}

// Free-fn and test-block bodies (generic fns and impls ride B4.4).
static void check_module_bodies(Ck *c, Module *m) {
    c->cur_mod = m;
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        if (d->kind == ND_FN) {
            if (ALEN(d->u.fn.gparams)) continue;   // B4.4 template check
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
            Ty **ps = NULL;
            for (usize p = 0; p < ALEN(d->u.fn.params); p++) {
                Ty *t = d->u.fn.params[p].ty;
                if (!t) t = ty_err();
                APUSH(ps, t);
            }
            Ty *ret = d->u.fn.ret ? d->u.fn.ret : ty_unit();
            ck_fn_body(c, d, ps, ret, d->u.fn.params, false);
        } else if (d->kind == ND_TEST) {
            CkFn cf;
            memset(&cf, 0, sizeof cf);
            cf.fn = d;
            cf.ret = ty_unit();
            CkFn *saved = c->cur;
            c->cur = &cf;
            ck_block(c, d->u.test_.body, ty_unit());
            c->cur = saved;
        }
    }
}

bool check_graph(ModGraph *g) {
    // arena-lived so g_ck stays valid after the pass (tests, driver)
    Ck *ck = arena_alloc(g_ar, sizeof *ck, 16);
    memset(ck, 0, sizeof *ck);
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

    for (usize i = 0; i < ALEN(g->modules); i++)
        check_module_annotations(ck, g->modules[i]);
    for (usize i = 0; i < ALEN(g->modules); i++)
        check_module_bodies(ck, g->modules[i]);

    return ck->ok && diag_errors() == 0;
}
