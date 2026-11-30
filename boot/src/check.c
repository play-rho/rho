// check.c — the checker core (B4.1): symbol tables, the prelude,
// name resolution, method candidate sets.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "check_i.h"
#include <stdio.h>
#include <stdlib.h>
#include <stdlib.h>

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
        if (!ms) { if (getenv("C2DBG")) fprintf(stderr, "CAND %s: no syms for %s\n", key, m->path); continue; }
        FnSym *fs = map_get(ms->fns, key);
        if (!fs) {
            if (getenv("C2DBG")) {
                fprintf(stderr, "CAND %s: no fns in %s; keys:", key, m->path);
                for (usize ki = 0; ki < map_len(ms->fns); ki++)
                    fprintf(stderr, " '%s'", map_key(ms->fns, ki));
                fprintf(stderr, "\n");
            }
            continue;
        }
        for (usize oi = 0; oi < ALEN(fs->overs); oi++) {
            Node *f = fs->overs[oi].fn;
            if (!f->u.fn.owner.id) continue;
            if (!sym_eq(f->u.fn.owner, owner)) { if (getenv("C2DBG")) fprintf(stderr, "CAND %s: owner '%s' != '%s' in %s\n", key, sym_str(f->u.fn.owner), sym_str(owner), m->path); continue; }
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
                // the konst slot rides (the field shape's m.const arm
                // answers q->konst — the slot's absence made qualified
                // const reads unreachable surface)
                s->konst = k;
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
        // A8 (§16.1): a derived Debug mints its body here — before
        // the receiver stamping, the generics grafting, and the
        // body walk below, so the method rides the ordinary
        // machinery whole. The mint's precondition IS the derive's
        // whole law (ck_debug_derivable, pure — a refused derive
        // mints nothing); the body's consults are the impl law's
        // own refusals
        // §25/§16.1/B5: the derived impls' body mints seat here —
        // the whole registration lives in the derive lane's own
        // file (the 2,000-line law: check.c crossed when B5's mint
        // arm rode it)
        ck_seat_derived_mints(c, im, trait, m, tts);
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

// B3 (module-system §5): main's three legal shapes — `()` (exit
// 0), `i32` (the exit code), or `Result[(), E]` with `E: Error`
// (an Err prints `error: ` + the Debug text to stderr and exits
// 1). Every other return type refuses, one text both compilers;
// the u8 hole that rode the i32 lane closes here.
static void check_main_protocol(Ck *c, ModGraph *g) {
    for (usize i = 0; i < ALEN(g->modules); i++) {
        Module *m = g->modules[i];
        if (!m->is_root) continue;
        for (usize d = 0; d < ALEN(m->pf->decls); d++) {
            Node *fn = m->pf->decls[d];
            if (fn->kind != ND_FN || !sym_eq(fn->u.fn.name, intern("main")))
                continue;
            Ty *rt = fn->u.fn.ret;
            if (!rt || rt->kind == TY_UNIT) continue;   // `()`
            if (rt->kind == TY_I32) continue;
            if (rt->kind == TY_APP
                && strcmp(sym_str(rt->u.app.name), "Result") == 0
                && ALEN(rt->u.app.args) == 2
                && rt->u.app.args[0]->kind == TY_UNIT) {
                TypeSym *es = map_get(c->pre->types, "Error");
                if (es && ck_satisfies(c, es->decl, rt->u.app.args[1], m))
                    continue;
                diag_err(fn->span, "main's error type '%s' does not "
                         "satisfy Error (module-system §5: the Result "
                         "protocol demands E: Error)",
                         ty_fmt(rt->u.app.args[1]));
                c->ok = false;
                continue;
            }
            diag_err(fn->span, "main returns '%s' — the protocol is "
                     "`()`, `i32`, or `Result[(), E: Error]` "
                     "(module-system §5)", ty_fmt(rt));
            c->ok = false;
        }
    }
}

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

    // B3 (module-system §5): main's return protocol — the walk runs
    // LAST, when every impl the root can see is registered (the
    // Error consult needs the whole graph's impl table)
    check_main_protocol(ck, g);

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
// ---- the prelude -----------------------------------------------------------------

Module *load_prelude(Ck *c) {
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


