// check2.c — scopes, type resolution, method registry, and the
// rest-of-checking driver (bodies live in check_expr/check_stmt).

#include "check_i.h"
#include "mods.h"

void ck_err_at(Span at, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
void ck_err_at(Span at, const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  char tmp[1];
  int n = vsnprintf(tmp, 0, fmt, ap);
  va_end(ap);
  char *msg = malloc((size_t)n + 1);
  va_start(ap, fmt);
  vsnprintf(msg, (size_t)n + 1, fmt, ap);
  va_end(ap);
  d_err(at, "%s", msg);
}

// ---------------------------------------------------------------- scopes

Scope *scope_push(Ck *ck) {
  Scope *s = arena_zalloc(ck->ar, sizeof(Scope), 8);
  s->parent = ck->scope;
  ck->scope = s;
  return s;
}

void scope_pop(Ck *ck) { ck->scope = ck->scope->parent; }

Local *scope_find(Ck *ck, Sym name) {
  for (Scope *s = ck->scope; s; s = s->parent)
    for (Local *l = s->first; l; l = l->shadowed)
      if (l->name == name) return l;
  return NULL;
}

Local *scope_bind(Ck *ck, Sym name, Ty *ty, bool is_mut, Span at) {
  // same-scope rebind is an error; inner shadowing is allowed
  for (Local *l = ck->scope->first; l; l = l->shadowed) {
    if (l->name == name)
      ck_err_at(at, "'%s' is already bound in this scope", name);
  }
  Local *l = arena_zalloc(ck->ar, sizeof(Local), 8);
  l->name = name;
  l->ty = ty;
  l->is_mut = is_mut;
  l->level = ck->level;
  l->shadowed = ck->scope->first;
  ck->scope->first = l;
  if (!ck->scope->last) ck->scope->last = l;
  return l;
}

// ---------------------------------------------------------------- resolve

// Resolves a syntactic type to a semantic Ty in module `m`'s view.
Ty *ck_resolve_type(Ck *ck, Module *m, TypeNode *tn, TVec *tvars) {
  switch (tn->k) {
    case TN_APP: {
      Sym name = tn->name;
      // an active instantiation substitutes its type variables
      // concretely (the body re-checks under the instance)
      if (ck->vsub.on)
        for (size_t i = 0; i < ck->vsub.n; i++)
          if (ck->vsub.names[i] == name) return ck->vsub.tys[i];
      if (tvars)
        for (size_t i = 0; i < tvars->n; i++)
          if (tvars->names[i] == name) return ty_var(name);
      if (ck->ambient.n)
        for (size_t i = 0; i < ck->ambient.n; i++)
          if (ck->ambient.names[i] == name) return ty_var(name);
      // builtin type words
      if (name == sym_cstr(ck->ar, "bool")) return ty_bool();
      if (name == sym_cstr(ck->ar, "string")) return ty_string();
      static const struct { const char *n; IntW w; } iw[] = {
          {"i8", IW_I8},   {"i16", IW_I16}, {"i32", IW_I32}, {"i64", IW_I64},
          {"u8", IW_U8},   {"u16", IW_U16}, {"u32", IW_U32}, {"u64", IW_U64},
          {"usize", IW_USIZE},
      };
      for (size_t k = 0; k < sizeof iw / sizeof iw[0]; k++)
        if (name == sym_cstr(ck->ar, iw[k].n)) return ty_int(iw[k].w);
      static const struct { const char *n; FloatW w; } fw[] = {
          {"f32", FW_F32}, {"f64", FW_F64}};
      for (size_t k = 0; k < sizeof fw / sizeof fw[0]; k++)
        if (name == sym_cstr(ck->ar, fw[k].n)) return ty_float(fw[k].w);
      Symbol *s = symtab_get(m->sem, name);
      if (!s) s = symtab_get(ck->g->prelude->sem, name);
      if (!s || (s->imported && s->k == SY_MODULE))
        ck_err_at(tn->span, "unknown type '%s'", name);
      if (s->k == SY_STRUCT || s->k == SY_ENUM) {
        Decl *d = s->decl;
        size_t want = d->k == D_STRUCT ? d->u.str.ngenerics : d->u.enu.ngenerics;
        // inside one of the owner's own methods the bare owner name
        // self-references the owner's instance: type variables during
        // template checking, the substitution while instantiating
        if (tn->nargs == 0 && want > 0 && ck->meth_owner == (void *)d) {
          Ty **vars = arena_alloc(ck->ar, want * sizeof(Ty *), 8);
          for (size_t i = 0; i < want; i++) {
            Sym gn = d->k == D_STRUCT ? d->u.str.generics[i]->name
                                      : d->u.enu.generics[i]->name;
            Ty *vt = ty_var(gn);
            if (ck->vsub.on)
              for (size_t k = 0; k < ck->vsub.n; k++)
                if (ck->vsub.names[k] == gn) vt = ck->vsub.tys[k];
            vars[i] = vt;
          }
          return ty_aggregate(d, vars, want);
        }
        if (tn->nargs != want)
          ck_err_at(tn->span, "type '%s' takes %zu generic argument%s", name,
                    want, want == 1 ? "" : "s");
        Ty **args = NULL;
        size_t nargs = 0;
        for (size_t i = 0; i < tn->nargs; i++) {
          // type arguments resolve in the USE-site module's scope
          // (then the prelude) — Option[*Node] in user code finds
          // Node there, not in the prelude
          Ty *a = ck_resolve_type(ck, m, tn->args[i], tvars);
          APUSH_AR(ck->ar, args, nargs, a);
        }
        return ty_aggregate(d, args, nargs);
      }
      if (s->k == SY_TRAIT) return ty_dyn(s->decl);
      ck_err_at(tn->span, "'%s' is not a type", name);
    }
    case TN_PTR:
      return ty_ptr(ck_resolve_type(ck, m, tn->elem, tvars));
    case TN_WEAK:
      return ty_weak(ck_resolve_type(ck, m, tn->elem, tvars));
    case TN_SLICE:
      return ty_slice(ck_resolve_type(ck, m, tn->elem, tvars));
    case TN_DYN: {
      Symbol *s = symtab_get(m->sem, tn->name);
      if (!s) s = symtab_get(ck->g->prelude->sem, tn->name);
      if (!s || s->k != SY_TRAIT)
        ck_err_at(tn->span, "unknown trait '%s' in dyn", tn->name);
      return ty_dyn(s->decl);
    }
    case TN_FN: {
      Ty **params = NULL;
      size_t np = 0;
      for (size_t i = 0; i < tn->nparams; i++)
        APUSH_AR(ck->ar, params, np, ck_resolve_type(ck, m, tn->params[i], tvars));
      Ty *ret = tn->ret ? ck_resolve_type(ck, m, tn->ret, tvars) : ty_unit();
      return ty_fn(ck->ar, params, np, ret, false);
    }
  }
  return ty_unit();
}

// ------------------------------------------------------- method registry

// Methods keyed by owner type name, per declaring module; the call
// site unions the type's home module (native) with the use closure.
typedef struct MethTab {
  Map by_owner; // Sym type name -> Meth chain
} MethTab;

static PMap g_methmods; // Module* -> MethTab*

static MethTab *meth_tab(Module *m) {
  if (g_methmods.nslots == 0) pmap_init(&g_methmods, ty_composite_arena());
  MethTab *t = pmap_get(&g_methmods, m);
  if (!t) {
    t = arena_zalloc(ty_composite_arena(), sizeof(MethTab), 8);
    map_init(&t->by_owner, ty_composite_arena());
    pmap_put(&g_methmods, m, t);
  }
  return t;
}

// Registers `f` as a method of its owner type, declared in module m.
static void meth_register(Module *m, FnSym *f) {
  MethTab *t = meth_tab(m);
  Meth *me = arena_zalloc(ty_composite_arena(), sizeof(Meth), 8);
  me->fn = f;
  Meth *ex = map_get(&t->by_owner, f->owner);
  me->next = ex;
  map_put(&t->by_owner, f->owner, me);
}

Meth *meth_lookup(Module *declaring, Sym owner) {
  MethTab *t = meth_tab(declaring);
  return map_get(&t->by_owner, owner);
}

// ------------------------------------------------------- fn signatures

void resolve_fnsym(Ck *ck, Module *m, FnSym *f) {
  Decl *d = f->decl;
  if (f->sig) return; // already resolved
  TVec tv = {0};
  // a method of a GENERIC struct/enum carries the owner's type
  // parameters implicitly (fn Pair.swap(self: *Pair)); the bare
  // owner name self-references the owner's instance
  if (f->owner) {
    Symbol *os = symtab_get(m->sem, f->owner);
    if (!os) os = symtab_get(ck->g->prelude->sem, f->owner);
    if (os && (os->k == SY_STRUCT || os->k == SY_ENUM) &&
        (os->decl->k == D_STRUCT ? os->decl->u.str.ngenerics
                                 : os->decl->u.enu.ngenerics) > 0) {
      f->owner_decl = os->decl;
      ck->meth_owner = os->decl;
      size_t ng = os->decl->k == D_STRUCT ? os->decl->u.str.ngenerics
                                          : os->decl->u.enu.ngenerics;
      for (size_t i = 0; i < ng; i++)
        APUSH_AR(ck->ar, tv.names, tv.n,
                 (os->decl->k == D_STRUCT ? os->decl->u.str.generics[i]->name
                                          : os->decl->u.enu.generics[i]->name));
    }
  }
  for (size_t i = 0; i < d->u.fn.ngenerics; i++)
    APUSH_AR(ck->ar, tv.names, tv.n, d->u.fn.generics[i]->name);
  // Self inside an impl member binds to the impl's target type
  Ty *self_ty = NULL;
  Sym owner_name0 = d->owner ? d->owner : f->owner;
  if (owner_name0) {
    Symbol *ts = symtab_get(m->sem, owner_name0);
    if (!ts) ts = symtab_get(ck->g->prelude->sem, owner_name0);
    if (ts && (ts->k == SY_STRUCT || ts->k == SY_ENUM))
      self_ty = ty_aggregate(ts->decl, NULL, 0);
    else if (ts && ts->k == SY_TRAIT)
      self_ty = ty_var(sym_cstr(ck->ar, "Self"));
    if (self_ty) {
      APUSH_AR(ck->ar, tv.names, tv.n, sym_cstr(ck->ar, "Self"));
    }
  }
  // params
  Ty **params = NULL;
  size_t np = 0;
  bool self_mut = false;
  bool is_method = false;
  for (size_t i = 0; i < d->u.fn.nparams; i++) {
    Param *p = &d->u.fn.params[i];
    Ty *pt;
    if (p->bare_self) {
      // bare receiver: the header type exactly as written — the value
      // form for struct/enum/builtin targets, the handle for handle
      // targets (impl Show for *Pt). 'mut self' demands a handle.
      if (f->owner_ty) {
        pt = f->owner_ty;
      } else if (d->owner) {
        // dotted method: the owner names the type — its value form
        Symbol *ts = symtab_get(m->sem, d->owner);
        if (!ts) ts = symtab_get(ck->g->prelude->sem, d->owner);
        if (ts && (ts->k == SY_STRUCT || ts->k == SY_ENUM))
          pt = ty_aggregate(ts->decl, NULL, 0);
        else
          pt = ck_resolve_type(ck, m,
                               &(TypeNode){.k = TN_APP, .name = d->owner,
                                           .span = d->span},
                               NULL);
      } else {
        pt = NULL;
        ck_err_at(p->span, "a bare 'self' needs a method home (fn T.name)");
      }
      if (pt && p->is_mut && !ty_is_handle(pt))
        ck_err_at(p->span,
                  "'mut self' needs a handle receiver (*T, []T, string, dyn) "
                  "— value receivers are immutable (rebind with "
                  "'let mut self = self;')");
      f->owner_ty = pt;
      is_method = true;
      self_mut = p->is_mut;
    } else {
      if (i == 0 && p->name == ck->s_self) {
        is_method = true;
        self_mut = p->is_mut;
      }
      pt = ck_resolve_type(ck, m, p->ty, &tv);
      if (p->is_mut && !ty_is_handle(pt))
        ck_err_at(p->span, "'mut' is only legal on handle parameters (*T, []T, string, dyn)");
      // a variadic parameter declares its ELEMENT type; the body
      // binds it as []T, argument matching uses elements
    }
    if (self_ty && pt) {
      extern Ty *ck_subst(Ck * ck, Ty * t, Sym * names, Ty **tys, size_t n);
      Sym nm[1] = {sym_cstr(ck->ar, "Self")};
      Ty *tyv[1] = {self_ty};
      pt = ck_subst(ck, pt, nm, tyv, 1);
    }
    APUSH_AR(ck->ar, params, np, pt);
  }
  Ty *ret = d->u.fn.ret ? ck_resolve_type(ck, m, d->u.fn.ret, &tv) : ty_unit();
  if (self_ty && ret) {
    extern Ty *ck_subst(Ck * ck, Ty * t, Sym * names, Ty **tys, size_t n);
    Sym nm[1] = {sym_cstr(ck->ar, "Self")};
    Ty *tyv[1] = {self_ty};
    ret = ck_subst(ck, ret, nm, tyv, 1);
  }
  f->params = params;
  f->nparams = np;
  f->ret = ret;
  f->is_method = is_method;
  f->self_mut = self_mut;
  f->variadic = d->u.fn.variadic;
  f->sig = ty_fn(ck->ar, params, f->nparams, ret, d->u.fn.variadic);
  ck->meth_owner = NULL;
}

// ------------------------------------------------------- rest of check

void ck_expr_init_fns(Ck *ck);
void ck_fn_bodies_module(Ck *ck, Module *m);
void ck_fold_program(Ck *ck);

void check_rest(Ck *ck) {
  // resolve every fn signature (needs all symbol tables)
  for (size_t i = 0; i < ck->g->nloaded; i++) {
    Module *m = ck->g->loaded[i];
    SymTab *st = m->sem;
    for (MapEnt *e = st->by_name.first; e; e = e->next) {
      Symbol *s = e->val;
      if (s->k != SY_FN) continue;
      for (FnSym *f = s->fns; f; f = f->next_same_name) {
        resolve_fnsym(ck, m, f);
        if (f->owner) meth_register(m, f);
      }
    }
  }
  // impl blocks register their methods too
  for (size_t i = 0; i < ck->g->nloaded; i++) {
    Module *m = ck->g->loaded[i];
    for (size_t j = 0; j < m->ndecls; j++) {
      Decl *d = m->decls[j];
      if (d->k != D_IMPL) continue;
      for (size_t k = 0; k < d->u.impl_.nfns; k++) {
        Decl *fd = d->u.impl_.fns[k];
        FnSym *f = fd->sem;
        if (!f) {
          f = arena_zalloc(ck->ar, sizeof(FnSym), 8);
          f->decl = fd;
          f->name = fd->name;
          f->owner = fd->owner;
          fd->sem = f;
        }
        // impl methods carry the impl's target as owner; pointer
        // targets register under the pointee's bucket (exact receiver
        // matching disambiguates value vs pointer methods)
        if (!f->owner) {
          Ty *t = ck_resolve_type(ck, m, d->u.impl_.target, NULL);
          f->owner_ty = t;
          f->owner = t->k == TY_PTR ? t->elem->name : t->name;
        }
        resolve_fnsym(ck, m, f);
        meth_register(m, f);
      }
    }
  }

  // comptime folding (consts/statics + --set ride later)
  ck_fold_program(ck);

  // fn bodies
  ck_expr_init_fns(ck);
  for (size_t i = 0; i < ck->g->nloaded; i++)
    ck_fn_bodies_module(ck, ck->g->loaded[i]);
}
