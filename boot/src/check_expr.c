// check_expr.c — expression typing: consumer-typed literals, paths,
// field access, calls and overload resolution, the operator laws,
// casts, the == comparability law, closures, ?, match/if/array
// expressions, and the printf-family intrinsics.

#include "check_i.h"

#include <math.h>

Ck g_any_ck; // arena-bearing context for post-check resolution

static Ty *check_binop(Ck *ck, Expr *e, Ty *want);
Ty *ck_self_subst(Ck *ck, Ty *t, Ty *self_ty);
static Ty *check_cast(Ck *ck, Expr *e);
static Ty *check_new(Ck *ck, Expr *e, Ty *want);
static Ty *check_closure(Ck *ck, Expr *e);
Ty *check_variant_ctor_args(Ck *ck, Expr *e, Ty *want);
Ty *ck_subst_generic(Ck *ck, Ty *raw, Decl *sd, Ty *inst);
static void check_int_lit_or_float(Ck *ck, Expr *e, Ty **out);

// capture record at identifier resolution (closure law)
typedef struct CapList {
  Local **caps;
  size_t ncaps;
} CapList;

static void record_capture(Ck *ck, Local *loc, Span at) {
  if (!ck->caps || loc->level >= ck->level) return; // same fn: no capture
  CapList *cl = ck->caps;
  for (size_t i = 0; i < cl->ncaps; i++)
    if (cl->caps[i] == loc) return;
  if (loc->is_mut && !ty_is_handle(loc->ty))
    ck_err_at(at,
              "capturing the mut value '%s' by copy could diverge on rebind "
              "(make it a handle or take a copy)",
              loc->name);
  APUSH_AR(ck->ar, cl->caps, cl->ncaps, loc);
}

// ------------------------------------------------------------ helpers

ESem *esem(Ck *ck, ESemK k, void *p, void *p2) {
  ESem *s = arena_zalloc(ck->ar, sizeof(ESem), 8);
  s->k = k;
  s->p = p;
  s->p2 = p2;
  return s;
}

Symbol *ck_lookup_sym(Ck *ck, Sym name) {
  Symbol *s = symtab_get(ck->mod->sem, name);
  if (s) return s;
  if (ck->g->root != ck->mod) {
    s = symtab_get(ck->g->root->sem, name); // root consts: prelude status
    if (s && s->k == SY_CONST) return s;
  }
  s = symtab_get(ck->g->prelude->sem, name);
  if (s && s->is_pub) return s;
  return NULL;
}

Module **ck_use_closure(Ck *ck, Module *m, size_t *n) {
  Module **out = NULL;
  size_t cnt = 0;
  SymTab *st = m->sem;
  for (MapEnt *e = st->by_name.first; e; e = e->next) {
    Symbol *s = e->val;
    if (s->imported) APUSH_AR(ck->ar, out, cnt, s->home);
  }
  *n = cnt;
  return out;
}

bool expr_is_literal(Expr *e) { return e && (e->k == X_INT || e->k == X_FLOAT); }

static bool int_fits(uint64_t v, bool oom, IntW w) {
  if (oom) return false;
  switch (w) {
    case IW_I8: return v <= 0x7f;
    case IW_I16: return v <= 0x7fff;
    case IW_I32: return v <= 0x7fffffff;
    case IW_I64: return true;
    case IW_U8: return v <= 0xff;
    case IW_U16: return v <= 0xffff;
    case IW_U32: return v <= 0xffffffff;
    case IW_U64: return true;
    case IW_USIZE: return v <= 0xffffffff; // wasm32
  }
  return false;
}

static bool text_nonzero(const char *text) {
  for (const char *p = text; *p; p++)
    if (*p >= '1' && *p <= '9') return true;
  return false;
}

// substitute type variables (names -> tys) inside t
Ty *ck_subst(Ck *ck, Ty *t, Sym *names, Ty **tys, size_t n) {
  if (!t) return t;
  if (t->k == TY_VAR) {
    for (size_t i = 0; i < n; i++)
      if (t->name == names[i]) return tys[i];
    return t;
  }
  switch (t->k) {
    case TY_PTR: case TY_SLICE: case TY_WEAK: {
      Ty *e2 = ck_subst(ck, t->elem, names, tys, n);
      if (e2 == t->elem) return t;
      if (t->k == TY_PTR) return ty_ptr(e2);
      if (t->k == TY_SLICE) return ty_slice(e2);
      return ty_weak(e2);
    }
    case TY_STRUCT: case TY_ENUM: {
      if (t->nargs == 0) return t;
      Ty **args = NULL;
      size_t na = 0;
      bool changed = false;
      for (size_t i = 0; i < t->nargs; i++) {
        Ty *a2 = ck_subst(ck, t->args[i], names, tys, n);
        changed |= a2 != t->args[i];
        APUSH_AR(ck->ar, args, na, a2);
      }
      if (!changed) return t;
      return ty_aggregate(t->decl, args, na);
    }
    case TY_FN: {
      Ty **ps = NULL;
      size_t np = 0;
      for (size_t i = 0; i < t->nparams; i++)
        APUSH_AR(ck->ar, ps, np, ck_subst(ck, t->params[i], names, tys, n));
      Ty *r2 = ck_subst(ck, t->ret, names, tys, n);
      return ty_fn(ck->ar, ps, np, r2, t->variadic);
    }
    default:
      return t;
  }
}

// resolve a struct field's type under an instantiation
static Ty *field_type(Ck *ck, Decl *sd, Ty *agg, size_t fi) {
  FieldDef *f = &sd->u.str.fields[fi];
  size_t n = sd->u.str.ngenerics;
  Sym *names = arena_alloc(ck->ar, n ? n * sizeof(Sym) : 1, 8);
  Ty **tys = arena_alloc(ck->ar, n ? n * sizeof(Ty *) : 1, 8);
  Module *home = ((Symbol *)sd->sem)->home;
  TVec tv = {0};
  for (size_t i = 0; i < n; i++) {
    names[i] = sd->u.str.generics[i]->name;
    tys[i] = i < agg->nargs ? agg->args[i] : ty_unit();
    APUSH_AR(ck->ar, tv.names, tv.n, names[i]);
  }
  Ty *raw = ck_resolve_type(ck, home, f->ty, &tv);
  return ck_subst(ck, raw, names, tys, n);
}

static size_t struct_field_index(Decl *d, Sym name) {
  for (size_t i = 0; i < d->u.str.nfields; i++)
    if (d->u.str.fields[i].name == name) return i;
  return (size_t)-1;
}

VariantDef *enum_find_variant(Decl *d, Sym name) {
  for (size_t i = 0; i < d->u.enu.nvariants; i++)
    if (d->u.enu.variants[i].name == name) return &d->u.enu.variants[i];
  return NULL;
}

static Symbol *module_item(Ck *ck, Module *m, Sym item, Span at) {
  Symbol *s = symtab_get(m->sem, item);
  if (!s) {
    for (size_t i = 0; i < m->nbindings && !s; i++) {
      UseBinding *b = &m->bindings[i];
      if (b->decl->is_pub && b->item == item)
        s = symtab_get(b->target->sem, b->item);
    }
  }
  if (!s) ck_err_at(at, "module '%s' has no item '%s'", m->name, item);
  if (!s->is_pub && m != ck->mod && !(m->pkg && ck->mod->pkg == m->pkg))
    ck_err_at(at, "'%s' is private in module '%s'", item, m->name);
  return s;
}

// printable: builtins, or a type with a to_str method in scope
bool ck_printable(Ck *ck, Ty *t, Span at) {
  // a type variable prints when a bound guarantees to_str -> string
  // (instances re-check against the concrete type); the bounds come
  // from the fn's own generics or its generic owner's
  if (t->k == TY_VAR && ck->fn && ck->fn->decl) {
    Decl *owners[2] = {ck->fn->decl, (Decl *)ck->meth_owner};
    for (size_t oi = 0; oi < 2; oi++) {
      Decl *od = owners[oi];
      if (!od) continue;
      size_t ng;
      Bound **gs;
      if (od->k == D_FN) {
        ng = od->u.fn.ngenerics;
        gs = od->u.fn.generics;
      } else if (od->k == D_STRUCT) {
        ng = od->u.str.ngenerics;
        gs = od->u.str.generics;
      } else if (od->k == D_ENUM) {
        ng = od->u.enu.ngenerics;
        gs = od->u.enu.generics;
      } else {
        continue;
      }
      for (size_t gi = 0; gi < ng; gi++) {
        Bound *b = gs[gi];
        if (b->name != t->name) continue;
        for (size_t bi = 0; bi < b->nbounds; bi++) {
          Symbol *tr = ck_lookup_sym(ck, b->bounds[bi]);
          if (!tr || tr->k != SY_TRAIT) continue;
          Decl *td = tr->decl;
          for (size_t si = 0; si < td->u.trait.nsigs; si++) {
            TraitSig *sg = &td->u.trait.sigs[si];
            Ty *rt = sg->ret ? ck_resolve_type(ck, tr->home, sg->ret, NULL)
                             : NULL;
            if (sg->name == sym_cstr(ck->ar, "to_str") && rt &&
                rt->k == TY_STRING)
              return true;
          }
        }
      }
    }
  }
  switch (t->k) {
    case TY_BOOL: case TY_INT: case TY_FLOAT: case TY_STRING:
      return true;
    case TY_STRUCT: case TY_ENUM:
      // the impl-Show to_str routing lands with trait dispatch (B7.5);
      // until then aggregates never print — call .to_str() yourself
      ck_err_at(at,
                "values of type %s are not printable ({} takes bool, "
                "integers, floats, or string; route aggregates through "
                ".to_str())",
                ty_str(t));
      return false;
    default:
      ck_err_at(at, "values of type %s are not printable", ty_str(t));
      return false;
  }
}

// ------------------------------------------------------------ literals

static Ty *check_int_lit(Ck *ck, Expr *e, Ty *want) {
  uint64_t v = e->u.lint.v;
  bool oom = e->u.lint.oom;
  if (want && want->k == TY_INT) {
    if (!int_fits(v, oom, want->w))
      ck_err_at(e->span, "integer literal does not fit %s", ty_str(want));
    e->ty = want;
    return want;
  }
  if (want && want->k == TY_FLOAT) {
    // int literal into a float consumer must convert exactly
    double d = (double)v;
    bool exact;
    if (want->w == FW_F64) {
      exact = d >= -9223372036854775808.0 && (uint64_t)(int64_t)d == v;
    } else {
      exact = (double)(float)d == d;
    }
    if (oom || !exact)
      ck_err_at(e->span, "integer literal does not convert exactly to %s",
                ty_str(want));
    e->u.lfloat.v = d;
    e->u.lfloat.text = sym_fmt(ck->ar, "%llu", (unsigned long long)v);
    e->k = X_FLOAT;
    e->ty = want;
    return want;
  }
  if (want && want->k != TY_UNIT)
    ck_err_at(e->span, "an integer literal cannot take type %s", ty_str(want));
  if (!int_fits(v, oom, IW_I32))
    ck_err_at(e->span, "integer literal does not fit i32 (the default)");
  e->ty = ty_int(IW_I32);
  return e->ty;
}

static Ty *check_float_lit(Ck *ck, Expr *e, Ty *want) {
  double v = e->u.lfloat.v;
  const char *text = e->u.lfloat.text;
  if (want && want->k == TY_FLOAT) {
    if (want->w == FW_F64) {
      if (isinf(v) || (v == 0.0 && text_nonzero(text)))
        ck_err_at(e->span, "float literal %s is out of range for f64", text);
    } else {
      float f = (float)v;
      if (isinf(f) || (f == 0.0f && text_nonzero(text)))
        ck_err_at(e->span, "float literal %s is out of range for f32", text);
    }
    e->ty = want;
    return want;
  }
  if (want && want->k != TY_UNIT)
    ck_err_at(e->span, "a float literal cannot take type %s", ty_str(want));
  if (isinf(v) || (v == 0.0 && text_nonzero(text)))
    ck_err_at(e->span, "float literal %s is out of range for f64 (the default)",
              text);
  e->ty = ty_float(FW_F64);
  return e->ty;
}

// ------------------------------------------------------------ operators

static Ty *bin_result_ty(OpKind op) {
  switch (op) {
    case OP_LT: case OP_GT: case OP_LE: case OP_GE:
    case OP_EQ: case OP_NE: case OP_LAND: case OP_LOR:
      return ty_bool();
    default:
      return NULL;
  }
}

void ck_check_eq_operands(Ck *ck, Expr *e) {
  Ty *t = e->u.bin.l->ty;
  switch (t->k) {
    case TY_BOOL: case TY_INT: case TY_FLOAT: case TY_STRING: case TY_PTR:
    case TY_WEAK:
      e->sem = esem(ck, ES_EQ_DEFAULT, NULL, NULL);
      return;
    case TY_VAR:
      // comparability of a type variable is verified at each
      // instantiation (bounds are per-instantiation law)
      e->sem = esem(ck, ES_EQ_DEFAULT, NULL, NULL);
      return;
    case TY_STRUCT: case TY_ENUM: {
      if (ty_is_result(t))
        ck_err_at(e->span,
                  "Result values never compare (err payloads are locked out "
                  "of ==)");
      // the element-wise default holds until a satisfying impl Eq
      // exists (name + signature: eq(self: T, other: T) -> bool);
      // the impl replaces it entirely
      Sym owner = ((Decl *)t->decl)->name;
      Module *home = ((Symbol *)((Decl *)t->decl)->sem)->home;
      FnSym *impl = NULL;
      for (Meth *m = meth_lookup(home, owner); m; m = m->next) {
        if (m->fn->name == sym_cstr(ck->ar, "eq") &&
            m->fn->nparams == 2 && ty_eq(m->fn->params[0], t) &&
            ty_eq(m->fn->params[1], t) &&
            m->fn->ret->k == TY_BOOL) {
          if (impl) ck_err_at(e->span, "ambiguous 'eq' for %s", ty_str(t));
          impl = m->fn;
        }
      }
      size_t ncl;
      Module **cl = ck_use_closure(ck, ck->mod, &ncl);
      for (size_t i = 0; i < ncl; i++) {
        if (cl[i] == home) continue;
        for (Meth *m = meth_lookup(cl[i], owner); m; m = m->next) {
          if (m->fn->name == sym_cstr(ck->ar, "eq") &&
              m->fn->nparams == 2 && ty_eq(m->fn->params[0], t) &&
              ty_eq(m->fn->params[1], t) &&
              m->fn->ret->k == TY_BOOL) {
            if (impl)
              ck_err_at(e->span,
                        "ambiguous 'eq' for %s (declared in '%s' and '%s')",
                        ty_str(t), home->name, cl[i]->name);
            impl = m->fn;
          }
        }
      }
      if (impl) {
        e->sem = esem(ck, ES_EQ_IMPL, impl, NULL);
      } else {
        // the default walks slots: fields must be comparable
        e->sem = esem(ck, ES_EQ_DEFAULT, t, NULL);
      }
      return;
    }
    case TY_UNIT:
      ck_err_at(e->span, "unit values never compare");
      return;
    default:
      ck_err_at(e->span,
                "values of type %s are never comparable (the never-list: fn, "
                "dyn, slices, Result)",
                ty_str(t));
  }
}

// Option/Result detection by decl identity against the prelude
static Decl *g_opt_decl, *g_res_decl;
extern bool ty_is_result(Ty *t);

void ck_expr_init_fns(Ck *ck) {
  Symbol *o = symtab_get(ck->g->prelude->sem, sym_cstr(ck->ar, "Option"));
  Symbol *r = symtab_get(ck->g->prelude->sem, sym_cstr(ck->ar, "Result"));
  g_opt_decl = o ? o->decl : NULL;
  g_res_decl = r ? r->decl : NULL;
}

bool ty_is_option(Ty *t) { return t->k == TY_ENUM && t->decl == g_opt_decl; }
bool ty_is_result(Ty *t) { return t->k == TY_ENUM && t->decl == g_res_decl; }

// ------------------------------------------------------------ overloads

typedef struct Cand {
  FnSym *fn;
  Module *home;
} Cand;

// Does arg list `args` match candidate f (literal-adaptive)?
static bool fn_args_match(Ck *ck, FnSym *f, Expr *callee, CallArg *args,
                          size_t nargs, char *why, size_t whyn) {
  (void)callee;
  size_t need = f->nparams;
  bool variadic = f->variadic;
  // a variadic's last parameter is the rest slice: at least need-1
  if (variadic ? (nargs + 1 < need) : (nargs != need)) {
    snprintf(why, whyn, "wants %zu argument%s%s", need, need == 1 ? "" : "s",
             variadic ? "+" : "");
    return false;
  }
  for (size_t i = 0; i < nargs && i < need; i++) {
    Ty *pt = f->params[i];
    Ty *at = ck_expr(ck, args[i].val, pt);
    if (!ty_eq(pt, at)) {
      snprintf(why, whyn, "argument %zu: %s vs %s", i + 1, ty_str(pt),
               ty_str(at));
      return false;
    }
  }
  if (variadic) {
    Ty *elem = f->params[need - 1];
    for (size_t i = need; i < nargs; i++) {
      Ty *at = ck_expr(ck, args[i].val, elem);
      if (!ty_eq(elem, at)) {
        snprintf(why, whyn, "rest argument %zu: %s vs %s", i + 1, ty_str(elem),
                 ty_str(at));
        return false;
      }
    }
  }
  return true;
}

// Resolve a free-function call over a symbol's overload chain.
static FnSym *generic_candidate(Ck *ck, FnSym *f, Expr *e, CallArg *args,
                                size_t nargs, char *why, size_t whyn);
static Inst *inst_of(Ck *ck, FnSym *f, Sym *names, Ty **tys, size_t n);
static FnSym *resolve_overload(Ck *ck, Symbol *sym, Expr *e, CallArg *args,
                               size_t nargs) {
  char why[256] = "";
  FnSym *hit = NULL;
  Module *hit_home = NULL;
  for (FnSym *f = sym->fns; f; f = f->next_same_name) {
    jmp_buf saved;
    memcpy(&saved, &g_diag->quiet_jb, sizeof(jmp_buf));
    g_diag->quiet++;
    bool ok = false;
    Span saved_cur_err = NOSPAN;
    (void)saved_cur_err;
    FnSym *as_generic = NULL;
    if (setjmp(g_diag->quiet_jb) == 0) {
      if (f->decl && f->decl->u.fn.ngenerics > 0) {
        as_generic = generic_candidate(ck, f, e, args, nargs, why, sizeof why);
        ok = as_generic != NULL;
      } else {
        ok = fn_args_match(ck, f, e->u.call.callee, args, nargs, why,
                           sizeof why);
      }
    } else {
      snprintf(why, sizeof why, "%s", g_diag->quiet_msg);
      ok = false;
    }
    g_diag->quiet--;
    memcpy(&g_diag->quiet_jb, &saved, sizeof(jmp_buf));
    if (ok) {
      if (hit) {
        ck_err_at(e->span,
                  "ambiguous call to '%s': more than one overload matches "
                  "(candidates in '%s' and '%s')",
                  sym->name, hit_home ? hit_home->name : "?", sym->home->name);
      }
      hit = as_generic ? as_generic : f;
      hit_home = sym->home;
    }
  }
  if (!hit) {
    Buf b;
    buf_init(&b);
    buf_printf(&b, "no overload of '%s' matches the arguments (", sym->name);
    int n = 0;
    for (FnSym *f = sym->fns; f; f = f->next_same_name, n++) {
      if (n) buf_puts(&b, "; ");
      buf_printf(&b, "%s(", sym->name);
      for (size_t i = 0; i < f->nparams; i++) {
        if (i) buf_puts(&b, ", ");
        buf_puts(&b, f->params[i] ? f->params[i]->name : "?");
      }
      buf_puts(&b, ")");
    }
    buf_puts(&b, ")");
    char *msg = buf_finish(&b, ck->ar);
    ck_err_at(e->span, "%s [%s]", msg, why);
  }
  return hit;
}

// Re-checks args loudly against the resolved overload.
static void confirm_args(Ck *ck, FnSym *f, CallArg *args, size_t nargs) {
  for (size_t i = 0; i < nargs && i < f->nparams; i++)
    ck_expr(ck, args[i].val, f->params[i]);
  if (f->variadic) {
    Ty *elem = f->params[f->nparams - 1];
    for (size_t i = f->nparams; i < nargs; i++)
      ck_expr(ck, args[i].val, elem);
  }
}

// The printf-family intrinsics.
static Ty *check_format_family(Ck *ck, Expr *e, Ty *want, bool is_format) {
  CallArg *args = e->u.call.args;
  size_t nargs = e->u.call.nargs;
  if (nargs == 0)
    ck_err_at(e->span, "%s needs a literal format string",
              is_format ? "format" : "printf");
  Expr *fmt = args[0].val;
  if (fmt->k != X_STRING)
    ck_err_at(e->span, "the format string must be a string literal");
  ck_expr(ck, fmt, ty_string());
  // count {} holes at compile time
  size_t holes = 0;
  for (size_t i = 0; i + 1 < fmt->u.lstr.len; i++)
    if (fmt->u.lstr.v[i] == '{' && fmt->u.lstr.v[i + 1] == '}') holes++;
  if (holes != nargs - 1)
    ck_err_at(e->span,
              "format string has %zu hole%s but %zu value%s %s given", holes,
              holes == 1 ? "" : "s", nargs - 1, nargs - 1 == 1 ? "" : "s",
              nargs - 1 == 1 ? "was" : "were");
  for (size_t i = 1; i < nargs; i++) {
    Ty *t = ck_expr(ck, args[i].val, NULL);
    ck_printable(ck, t, args[i].val->span);
  }
  e->sem = esem(ck, ES_INTRIN, (void *)(uintptr_t)(is_format ? 2 : 1), NULL);
  e->ty = is_format ? ty_string() : ty_unit();
  return e->ty;
}

// ------------------------------------------------------------ calls

static Ty *check_call(Ck *ck, Expr *e, Ty *want) {
  Expr *callee = e->u.call.callee;
  CallArg *args = e->u.call.args;
  size_t nargs = e->u.call.nargs;

  // weak.from / weak[T] namespace
  if (callee->k == X_FIELD && callee->u.field.base->k == X_IDENT &&
      callee->u.field.base->u.ident.name == sym_cstr(ck->ar, "weak") &&
      callee->u.field.name == sym_cstr(ck->ar, "from")) {
    if (nargs != 1)
      ck_err_at(e->span, "weak.from takes one argument");
    Ty *t = ck_expr(ck, args[0].val, NULL);
    if (t->k != TY_PTR)
      ck_err_at(e->span, "weak.from takes a pointer (got %s)", ty_str(t));
    e->sem = esem(ck, ES_INTRIN, (void *)(uintptr_t)10, NULL);
    e->ty = ty_weak(t->elem);
    return e->ty;
  }

  // intrinsics namespace (prelude only; the window is reserved —
  // spec 1.2 — its members land with their first prelude consumer,
  // the self-host compiler's float bit-casts)
  if (callee->k == X_FIELD && callee->u.field.base->k == X_IDENT &&
      callee->u.field.base->u.ident.name == sym_cstr(ck->ar, "intrinsics")) {
    if (!ck->mod->is_prelude)
      ck_err_at(e->span,
                "the intrinsics namespace is reserved for the prelude");
    ck_err_at(e->span, "unknown intrinsic '%s'",
              callee->u.field.name);
  }

  // plain ident callee
  if (callee->k == X_IDENT) {
    Sym name = callee->u.ident.name;
    // bare constructor: prelude Option/Result variants by path only —
    // expressions need the path form; bare names resolve to fns
    Symbol *sym = ck_lookup_sym(ck, name);
    Local *loc = scope_find(ck, name);
    if (loc) {
      // closure or fn-typed local called directly (capture rides X_IDENT)
      Ty *t = ck_expr(ck, callee, NULL);
      if (t->k != TY_FN)
        ck_err_at(e->span, "'%s' (type %s) is not callable", name, ty_str(t));
      if (t->variadic)
        ck_err_at(e->span, "variadic functions are not first-class values");
      if (nargs != t->nparams)
        ck_err_at(e->span,
                  "'%s' takes %zu argument%s but %zu %s given", name,
                  t->nparams, t->nparams == 1 ? "" : "s", nargs,
                  nargs == 1 ? "was" : "were");
      for (size_t i = 0; i < nargs; i++)
        ck_expr(ck, args[i].val, i < t->nparams ? t->params[i] : NULL);
      e->ty = t->ret;
      return e->ty;
    }
    if (!sym) ck_err_at(callee->span, "unknown name '%s'", name);
    if (sym->k == SY_FN) {
      FnSym *f = resolve_overload(ck, sym, e, args, nargs);
      confirm_args(ck, f, args, nargs);
      e->sem = esem(ck, ES_FNSYM, f, NULL);
      e->ty = f->ret;
      return e->ty;
    }
    ck_err_at(e->span, "'%s' (a %s) is not callable", name,
              sym->k == SY_MODULE ? "module" : "value");
  }

  // field callee: method / associated / module fn / enum variant
  if (callee->k == X_FIELD) {
    Sym mname = callee->u.field.name;
    Expr *base = callee->u.field.base;

    // module.item(...) — base is a module binding
    if (base->k == X_IDENT && !scope_find(ck, base->u.ident.name)) {
      Symbol *bs = ck_lookup_sym(ck, base->u.ident.name);
      if (bs && bs->k == SY_MODULE) {
        Symbol *item = module_item(ck, bs->home, mname, e->span);
        if (item->k == SY_FN) {
          FnSym *f = resolve_overload(ck, item, e, args, nargs);
          confirm_args(ck, f, args, nargs);
          e->sem = esem(ck, ES_FNSYM, f, NULL);
          e->ty = f->ret;
          return e->ty;
        }
        if (item->k == SY_ENUM) {
          // Enum.Variant(...)
          Decl *ed = item->decl;
          VariantDef *v = enum_find_variant(ed, mname);
          if (!v)
            ck_err_at(e->span, "enum '%s' has no variant '%s'", item->name,
                      mname);
          e->sem = esem(ck, ES_VARIANT, v, ed);
          Ty *arg0 = item->ty && item->ty->nargs > 0 ? item->ty->args[0] : NULL;
          (void)arg0;
          // payload typing happens below in the shared variant path
          goto variant_ctor;
        }
        ck_err_at(e->span, "'%s.%s' is not callable", base->u.ident.name,
                  mname);
      }
      if (bs && bs->k == SY_ENUM) {
        // Option.Some(x) with Option imported as an item
        Decl *ed = bs->decl;
        VariantDef *v = enum_find_variant(ed, mname);
        if (!v)
          ck_err_at(e->span, "enum '%s' has no variant '%s'", bs->name, mname);
        e->sem = esem(ck, ES_VARIANT, v, ed);
        goto variant_ctor;
      }
      if (bs && bs->k == SY_STRUCT) {
        goto method_or_assoc; // Struct.associated_fn(...)
      }
    }

    // type.method / value.method — check the base
    {
      Ty *bt = ck_expr(ck, base, NULL);
      base->ty = bt;
    method_or_assoc:
      ;
      Sym owner = NULL;
      Module *home = NULL;
      Ty *recv = base->k == X_IDENT && !scope_find(ck, base->u.ident.name)
                     ? NULL
                     : base->ty;
      if (recv) {
        Ty *t = recv;
        // weak never auto-derefs: it exposes only .get() (the TY_WEAK
        // branch below handles it before any struct/enum lookup)
        if (t->k == TY_PTR) t = t->elem;
        if (t->k == TY_VAR) {
          // a bounded type variable: methods resolve through the
          // bounds' trait signatures (static dispatch per
          // instantiation)
          if (!ck->fn || !ck->fn->decl)
            ck_err_at(base->span, "no method '%s' on %s here", mname,
                      ty_str(t));
          Decl *fd = ck->fn->decl;
          for (size_t gi = 0; gi < fd->u.fn.ngenerics; gi++) {
            Bound *b = fd->u.fn.generics[gi];
            if (b->name != t->name) continue;
            for (size_t bi = 0; bi < b->nbounds; bi++) {
              Symbol *tr = ck_lookup_sym(ck, b->bounds[bi]);
              if (!tr || tr->k != SY_TRAIT) continue;
              Decl *td = tr->decl;
              for (size_t si = 0; si < td->u.trait.nsigs; si++) {
                TraitSig *sg = &td->u.trait.sigs[si];
                if (sg->name != mname) continue;
                // synthesize the dispatch target
                FnSym *syn = arena_zalloc(ck->ar, sizeof(FnSym), 8);
                syn->name = mname;
                syn->owner = t->name;
                syn->is_method = true;
                syn->ret = ty_unit();
                syn->sig = ty_fn(ck->ar, NULL, 0, syn->ret, false);
                // Self in the sig resolves to the variable itself
                for (size_t pi = 0; pi < sg->nparams; pi++) {
                  Ty *pt = sg->params[pi].bare_self
                               ? t
                               : ck_self_subst(ck, ck_resolve_type(
                                         ck, tr->home, sg->params[pi].ty, NULL),
                                               t);
                  APUSH_AR(ck->ar, syn->params, syn->nparams, pt);
                }
                syn->ret = sg->ret
                               ? ck_self_subst(
                                     ck, ck_resolve_type(ck, tr->home,
                                                         sg->ret, NULL),
                                     t)
                               : ty_unit();
                // receiver: the sig's first param is self
                e->sem = esem(ck, ES_METH, syn, td);
                e->ty = syn->ret;
                confirm_args(ck, syn, args, nargs);
                return e->ty;
              }
            }
          }
          ck_err_at(base->span,
                    "no method '%s' in the bounds of type variable '%s'",
                    mname, t->name);
        }
        if (t->k == TY_WEAK) {
          // weak.get() -> ?*T: dead-or-alive (Some iff rc > 0)
          if (mname != sym_cstr(ck->ar, "get"))
            ck_err_at(e->span, "weak values expose only .get() (got '%s')",
                      mname);
          if (nargs != 0)
            ck_err_at(e->span, "weak.get() takes no arguments");
          Symbol *opt = symtab_get(ck->g->prelude->sem,
                                   sym_cstr(ck->ar, "Option"));
          if (!opt || opt->k != SY_ENUM)
            ck_err_at(e->span, "internal: the prelude lost Option");
          Ty **a = arena_alloc(ck->ar, sizeof(Ty *), 8);
          a[0] = ty_ptr(t->elem);
          e->sem = esem(ck, ES_INTRIN, (void *)(uintptr_t)9, NULL);
          e->ty = ty_aggregate(opt->decl, a, 1);
          return e->ty;
        }
        if (t->k == TY_DYN) {
          // virtual dispatch: the method is one of the trait's
          // signatures; the call emits through the fat pair's
          // vtable. Self in the signature binds to the pointee; a
          // dyn method's return may not mention Self.
          Decl *td = (Decl *)t->decl;
          for (size_t si = 0; si < td->u.trait.nsigs; si++) {
            TraitSig *sg = &td->u.trait.sigs[si];
            if (sg->name != mname) continue;
            bool vs = ck->vsub.on;
            ck->vsub.on = false;
            Ty *sret = sg->ret
                           ? ck_resolve_type(ck,
                                             ((Symbol *)td->sem)->home,
                                             sg->ret, NULL)
                           : ty_unit();
            ck->vsub.on = vs;
            if (sret->k == TY_VAR)
              ck_err_at(e->span,
                        "a dyn method's return may not mention Self");
            if (nargs + 1 != sg->nparams)
              ck_err_at(e->span, "'%s' takes %zu argument%s", mname,
                        sg->nparams - 1, sg->nparams - 1 == 1 ? "" : "s");
            for (size_t ai = 0; ai < nargs; ai++) {
              bool vs2 = ck->vsub.on;
              ck->vsub.on = false;
              Ty *pt = ck_resolve_type(ck, ((Symbol *)td->sem)->home,
                                       sg->params[ai + 1].ty, NULL);
              ck->vsub.on = vs2;
              ck_expr(ck, args[ai].val, pt);
            }
            e->sem = esem(ck, ES_DYNMETH, NULL,
                          (void *)(uintptr_t)(si + 1));
            e->ty = sret;
            return e->ty;
          }
          ck_err_at(e->span, "trait '%s' has no method '%s'",
                    ((Decl *)t->decl)->name, mname);
        }
        if (t->k == TY_STRUCT || t->k == TY_ENUM) {
          owner = ((Decl *)t->decl)->name;
          home = ((Symbol *)((Decl *)t->decl)->sem)->home;
        } else {
          owner = t->name; // builtin receivers (i32.to_str etc.)
          home = ck->g->prelude;
        }
      } else {
        // associated call: base names a type
        Symbol *bs = ck_lookup_sym(ck, base->u.ident.name);
        if (bs && (bs->k == SY_STRUCT || bs->k == SY_ENUM)) {
          owner = bs->name;
          home = bs->home;
        } else {
          ck_err_at(base->span, "unknown type or value '%s'",
                    base->u.ident.name);
        }
      }

      // candidates: native (home) + use closure + this module + prelude
      Cand cands[64];
      size_t ncands = 0;
      Module *mods[80];
      size_t nmods = 0;
      mods[nmods++] = home;
      mods[nmods++] = ck->mod;
      mods[nmods++] = ck->g->prelude;
      size_t ncl;
      Module **cl = ck_use_closure(ck, ck->mod, &ncl);
      for (size_t i = 0; i < ncl && nmods < 80; i++) {
        bool dup = false;
        for (size_t j = 0; j < nmods; j++)
          if (mods[j] == cl[i]) dup = true;
        if (!dup) mods[nmods++] = cl[i];
      }
      for (size_t mi = 0; mi < nmods; mi++) {
        bool dupm = false;
        for (size_t j = 0; j < mi; j++)
          if (mods[j] == mods[mi]) dupm = true;
        if (dupm) continue;
        for (Meth *m = meth_lookup(mods[mi], owner); m; m = m->next) {
          if (m->fn->name != mname) continue;
          if (ncands < 64) {
            cands[ncands].fn = m->fn;
            cands[ncands].home = mods[mi];
            ncands++;
          }
        }
      }
      if (ncands == 0)
        ck_err_at(e->span, "no method '%s' for '%s' is in scope", mname,
                  owner);

      char why[256] = "";
      Cand *hit = NULL;
      for (size_t i = 0; i < ncands; i++) {
        FnSym *c = cands[i].fn;
        // a generic-owner method instantiates from the receiver's
        // type arguments (fn Pair.swap(self: *Pair) over
        // *Pair[i32,string] -> Pair.swap[i32,string])
        if (recv && c->is_method && c->owner_decl) {
          Decl *od = c->owner_decl;
          size_t ng = od->k == D_STRUCT ? od->u.str.ngenerics
                                        : od->u.enu.ngenerics;
          if (ng > 0 && recv->k == TY_PTR &&
              (recv->elem->k == TY_STRUCT || recv->elem->k == TY_ENUM) &&
              recv->elem->decl == (void *)od && recv->elem->nargs == ng) {
            Sym names[8];
            Ty *tys[8];
            for (size_t g = 0; g < ng && g < 8; g++) {
              names[g] = od->k == D_STRUCT ? od->u.str.generics[g]->name
                                           : od->u.enu.generics[g]->name;
              tys[g] = recv->elem->args[g];
            }
            Inst *minst = inst_of(ck, c, names, tys, ng);
            if (minst) {
              cands[i].fn = minst->syn;
              c = minst->syn;
            }
          }
        }
        bool ok = false;
        jmp_buf saved;
        memcpy(&saved, &g_diag->quiet_jb, sizeof(jmp_buf));
        g_diag->quiet++;
        if (recv && c->is_method) {
          // method: the receiver IS params[0]; args match params[1..]
          if (!ty_eq(c->params[0], recv)) {
            snprintf(why, sizeof why, "receiver %s vs %s", ty_str(recv),
                     ty_str(c->params[0]));
          } else if (nargs != c->nparams - 1) {
            snprintf(why, sizeof why, "wants %zu argument%s", c->nparams - 1,
                     c->nparams - 1 == 1 ? "" : "s");
          } else {
            ok = true;
            for (size_t ai = 0; ai < nargs && ok; ai++) {
              Ty *at = ck_expr(ck, args[ai].val, c->params[ai + 1]);
              ok = ty_eq(c->params[ai + 1], at);
              if (!ok)
                snprintf(why, sizeof why, "argument %zu: %s vs %s", ai + 1,
                         ty_str(c->params[ai + 1]), ty_str(at));
            }
          }
        } else if (setjmp(g_diag->quiet_jb) == 0) {
          // associated fn or method called without a receiver value
          ok = fn_args_match(ck, c, callee, args, nargs, why, sizeof why);
        }
        g_diag->quiet--;
        memcpy(&g_diag->quiet_jb, &saved, sizeof(jmp_buf));
        if (ok) {
          if (hit)
            ck_err_at(e->span,
                      "ambiguous method '%s': candidates in '%s' and '%s'",
                      mname, hit->home->name, cands[i].home->name);
          hit = &cands[i];
        }
      }
      if (!hit)
        ck_err_at(e->span, "no overload of '%s.%s' matches (%s)", owner, mname,
                  why);
      // receiver compatibility + the mut view law
      FnSym *f = hit->fn;
      if (recv && f->is_method) {
        Ty *selft = f->params[0];
        if (!ty_eq(selft, recv)) {
          // value receivers cannot see pointer methods and vice versa
          ck_err_at(e->span, "method '%s' takes receiver %s, got %s", mname,
                    ty_str(selft), ty_str(recv));
        }
        if (f->self_mut) {
          Local *root = base->k == X_IDENT ? scope_find(ck, base->u.ident.name)
                                           : NULL;
          if (base->k == X_FIELD || base->k == X_INDEX)
            ck_err_at(e->span,
                      "a mut-receiver method needs a binding receiver");
          if (!root || !root->is_mut)
            ck_err_at(e->span,
                      "method '%s' needs a mut binding (receiver is read-only)",
                      mname);
        }
      }
      if (recv && f->is_method) {
        for (size_t ai = 0; ai < nargs; ai++)
          ck_expr(ck, args[ai].val, f->params[ai + 1]);
      } else {
        confirm_args(ck, f, args, nargs);
      }
      e->sem = esem(ck, ES_METH, f, NULL);
      e->ty = f->ret;
      return e->ty;
    }
  }

  // closure-typed expression callee
  Ty *ct = ck_expr(ck, callee, NULL);
  if (ct->k == TY_FN) {
    if (nargs != ct->nparams)
      ck_err_at(e->span,
                "the fn type takes %zu argument%s but %zu %s given",
                ct->nparams, ct->nparams == 1 ? "" : "s", nargs,
                nargs == 1 ? "was" : "were");
    for (size_t i = 0; i < nargs; i++)
      ck_expr(ck, args[i].val, i < ct->nparams ? ct->params[i] : NULL);
    e->ty = ct->ret;
    return e->ty;
  }
  ck_err_at(e->span, "expression of type %s is not callable", ty_str(ct));

variant_ctor:
  return check_variant_ctor_args(ck, e, want);
}

// ------------------------------------------------------------ generics

Inst *g_insts;
size_t g_ninsts;
Vt *g_vts;
size_t g_nvts;
uint32_t g_tab_next;

// unify a concrete arg type against a (possibly generic) param type;
// binds type variables. Returns false on conflict; *var_arg marks
// that an argument was itself still generic (the caller falls back
// to a type-level match without instantiating).
static bool unify_generic(Ty *at, Ty *pt, Sym *names, Ty **tys, size_t *nb,
                          bool *var_arg) {
  if (pt->k == TY_VAR) {
    for (size_t i = 0; i < *nb; i++)
      if (names[i] == pt->name) return ty_eq(tys[i], at);
    if (at->k == TY_VAR) {
      *var_arg = true;
      return true; // type-level match; no instance yet
    }
    names[*nb] = pt->name;
    tys[*nb] = at;
    (*nb)++;
    return true;
  }
  if (at->k == TY_VAR) {
    // a still-generic argument type: type-level match, no
    // instantiation (the surrounding generic supplies the binding)
    *var_arg = true;
    return true;
  }
  switch (pt->k) {
    case TY_PTR:
      return at->k == TY_PTR &&
             unify_generic(at->elem, pt->elem, names, tys, nb, var_arg);
    case TY_SLICE:
      return at->k == TY_SLICE &&
             unify_generic(at->elem, pt->elem, names, tys, nb, var_arg);
    case TY_WEAK:
      return at->k == TY_WEAK &&
             unify_generic(at->elem, pt->elem, names, tys, nb, var_arg);
    case TY_FN:
      if (at->k != TY_FN || at->nparams != pt->nparams) return false;
      for (size_t i = 0; i < pt->nparams; i++)
        if (!unify_generic(at->params[i], pt->params[i], names, tys, nb, var_arg))
          return false;
      return unify_generic(at->ret, pt->ret, names, tys, nb, var_arg);
    case TY_STRUCT: case TY_ENUM:
      // same declaration: unify type arguments pairwise (the
      // generic-aggregate parameter case)
      if (at->k != pt->k || at->decl != pt->decl ||
          at->nargs != pt->nargs || pt->nargs == 0)
        return ty_eq(at, pt);
      for (size_t i = 0; i < pt->nargs; i++)
        if (!unify_generic(at->args[i], pt->args[i], names, tys, nb, var_arg))
          return false;
      return true;
    default:
      return ty_eq(at, pt);
  }
}

// does type t satisfy the named trait (name + signature, §4)?
static bool satisfies_trait(Ck *ck, Ty *t, Sym trait_name, Span at) {
  Symbol *tr = ck_lookup_sym(ck, trait_name);
  if (!tr || tr->k != SY_TRAIT) {
    ck_err_at(at, "'%s' is not a trait", trait_name);
    return false;
  }
  Decl *td = tr->decl;
  Sym owner = t->k == TY_STRUCT || t->k == TY_ENUM
                  ? ((Decl *)t->decl)->name
                  : t->name;
  for (size_t si = 0; si < td->u.trait.nsigs; si++) {
    TraitSig *sg = &td->u.trait.sigs[si];
    // candidates: the type's home + this module + the prelude + the
    // use closure (same set as method resolution)
    Module *mods[80];
    size_t nmods = 0;
    if (t->k == TY_STRUCT || t->k == TY_ENUM)
      mods[nmods++] = ((Symbol *)((Decl *)t->decl)->sem)->home;
    mods[nmods++] = ck->mod;
    mods[nmods++] = ck->g->prelude;
    size_t ncl;
    Module **cl = ck_use_closure(ck, ck->mod, &ncl);
    for (size_t i = 0; i < ncl && nmods < 80; i++) {
      bool dup = false;
      for (size_t j = 0; j < nmods; j++)
        if (mods[j] == cl[i]) dup = true;
      if (!dup) mods[nmods++] = cl[i];
    }
    bool found = false;
    for (size_t i = 0; i < nmods && !found; i++) {
      Module *mo = mods[i];
      for (Meth *m = meth_lookup(mo, owner); m && !found; m = m->next) {
        FnSym *f = m->fn;
        if (f->name != sg->name || f->nparams != sg->nparams) continue;
        // Self in the sig binds to t
        found = true;
        for (size_t pi = 0; pi < sg->nparams && found; pi++) {
          Ty *want = sg->params[pi].bare_self
                         ? t
                         : ck_self_subst(ck, ck_resolve_type(ck, tr->home,
                                                             sg->params[pi].ty,
                                                             NULL),
                                         t);
          if (f->nparams <= pi || !ty_eq(f->params[pi], want)) found = false;
        }
      }
    }
    if (!found) {
      ck_err_at(at, "%s does not satisfy '%s': no method '%s' with a "
                    "matching signature",
                ty_str(t), trait_name, sg->name);
      return false;
    }
  }
  return true;
}

// The (trait, satisfying type) vtable: entries resolve per trait
// signature (name + signature over the candidate set), deduped in
// creation order.
static Vt *vt_of(Ck *ck, Decl *td, Ty *t, Span at) {
  for (size_t i = 0; i < g_nvts; i++)
    if (g_vts[i].trait == (void *)td && ty_eq(g_vts[i].owner, t))
      return &g_vts[i];
  size_t ns = td->u.trait.nsigs;
  FnSym **ents = arena_alloc(ck->ar, ns ? ns * sizeof(FnSym *) : 1, 8);
  // pointer targets register under the pointee's bucket
  Sym owner = t->k == TY_PTR
                  ? t->elem->name
                  : (t->k == TY_STRUCT || t->k == TY_ENUM
                         ? ((Decl *)t->decl)->name
                         : t->name);
  Module *mods[80];
  size_t nmods = 0;
  if (t->k == TY_PTR && (t->elem->k == TY_STRUCT || t->elem->k == TY_ENUM))
    mods[nmods++] = ((Symbol *)((Decl *)t->elem->decl)->sem)->home;
  else if (t->k == TY_STRUCT || t->k == TY_ENUM)
    mods[nmods++] = ((Symbol *)((Decl *)t->decl)->sem)->home;
  mods[nmods++] = ck->mod;
  mods[nmods++] = ck->g->prelude;
  size_t ncl;
  Module **cl = ck_use_closure(ck, ck->mod, &ncl);
  for (size_t i = 0; i < ncl && nmods < 80; i++) {
    bool dup = false;
    for (size_t j = 0; j < nmods; j++)
      if (mods[j] == cl[i]) dup = true;
    if (!dup) mods[nmods++] = cl[i];
  }
  for (size_t si = 0; si < ns; si++) {
    TraitSig *sg = &td->u.trait.sigs[si];
    FnSym *hit = NULL;
    for (size_t i = 0; i < nmods && !hit; i++) {
      for (Meth *m = meth_lookup(mods[i], owner); m && !hit; m = m->next) {
        FnSym *f = m->fn;
        if (f->name != sg->name || f->nparams != sg->nparams) continue;
        bool ok = true;
        for (size_t pi = 0; pi < sg->nparams && ok; pi++) {
          bool vs = ck->vsub.on;
          ck->vsub.on = false;
          Module *thome =
              td && ((Symbol *)((Decl *)td)->sem)
                        ? ((Symbol *)((Decl *)td)->sem)->home
                        : ck->mod;
          Ty *want =
              sg->params[pi].bare_self
                  ? t
                  : ck_self_subst(ck,
                                  ck_resolve_type(ck, thome,
                                                  sg->params[pi].ty, NULL),
                                  t);
          ck->vsub.on = vs;
          if (f->nparams <= pi || !ty_eq(f->params[pi], want)) ok = false;
        }
        if (ok) hit = f;
      }
    }
    if (!hit) {
      ck_err_at(at, "%s does not satisfy the trait: no method '%s' with a "
                    "matching signature",
                ty_str(t), sg->name);
      return NULL;
    }
    ents[si] = hit;
  }
  Vt vt = {.trait = td, .owner = t, .entries = ents, .n = ns,
           .id = (uint32_t)g_nvts};
  APUSH_AR(ck->ar, g_vts, g_nvts, vt);
  return &g_vts[g_nvts - 1];
}

// find-or-create the instantiation (creation order is deterministic)
static Inst *inst_of(Ck *ck, FnSym *f, Sym *names, Ty **tys, size_t n) {
  for (size_t i = 0; i < g_ninsts; i++) {
    Inst *in = &g_insts[i];
    if (in->orig != f || in->n != n) continue;
    bool same = true;
    for (size_t k = 0; k < n && same; k++)
      same = in->tys[k] == tys[k] || ty_eq(in->tys[k], tys[k]);
    if (same) return in;
  }
  // the bind arrays live in the candidate's stack frame — copy them
  Sym *names_c = arena_alloc(ck->ar, n * sizeof(Sym), 8);
  Ty **tys_c = arena_alloc(ck->ar, n * sizeof(Ty *), 8);
  for (size_t i = 0; i < n; i++) {
    names_c[i] = names[i];
    tys_c[i] = tys[i];
  }
  Inst in = {.orig = f, .names = names_c, .tys = tys_c, .n = n};
  FnSym *syn = arena_zalloc(ck->ar, sizeof(FnSym), 8);
  syn->decl = f->decl;
  syn->name = f->name;
  syn->owner = f->owner;
  syn->is_method = f->is_method;
  syn->self_mut = f->self_mut;
  Ty **ps = NULL;
  size_t np = 0;
  for (size_t i = 0; i < f->nparams; i++) {
    Ty *pt = ck_subst(ck, f->params[i], names, tys, n);
    if (pt->k == TY_VAR) return NULL; // still generic — not an instance
    APUSH_AR(ck->ar, ps, np, pt);
  }
  syn->params = ps;
  syn->nparams = np;
  syn->ret = ck_subst(ck, f->ret, names, tys, n);
  syn->sig = ty_fn(ck->ar, ps, np, syn->ret, false);
  in.syn = syn;
  APUSH_AR(ck->ar, g_insts, g_ninsts, in);
  return &g_insts[g_ninsts - 1];
}

// Try a generic candidate: infer the type arguments from the call,
// verify bounds, and return the instance's synthetic FnSym (NULL +
// why on mismatch).
static FnSym *generic_candidate(Ck *ck, FnSym *f, Expr *e, CallArg *args,
                                size_t nargs, char *why, size_t whyn) {
  Decl *d = f->decl;
  size_t ng = d->u.fn.ngenerics;
  if (f->variadic) {
    snprintf(why, whyn, "variadic generics land in a later wave");
    return NULL;
  }
  if (nargs != f->nparams) {
    snprintf(why, whyn, "wants %zu argument%s", f->nparams,
             f->nparams == 1 ? "" : "s");
    return NULL;
  }
  Sym names[8];
  Ty *tys[8];
  size_t nb = 0;
  // pass 1: non-literal args bind their type variables
  bool var_arg = false;
  for (size_t i = 0; i < nargs; i++) {
    Expr *a = args[i].val;
    Ty *pt = f->params[i];
    if (pt->k == TY_VAR && expr_is_literal(a)) continue; // deferred
    Ty *at = ck_expr(ck, a, NULL);
    if (!unify_generic(at, pt, names, tys, &nb, &var_arg)) {
      snprintf(why, whyn, "argument %zu: %s vs %s", i + 1, ty_str(pt),
               ty_str(at));
      return NULL;
    }
  }
  // still-generic arguments don't block instantiation when the fn's
  // own variables bound from other positions; a variable left free
  // inside a generic body's check takes the type-level match (the
  // template's return; instances bind it concretely later)
  (void)var_arg;
  // pass 2: literals adapt to their variable's inferred type (or the
  // literal default when the variable stays free)
  for (size_t i = 0; i < nargs; i++) {
    Expr *a = args[i].val;
    Ty *pt = f->params[i];
    if (pt->k != TY_VAR || !expr_is_literal(a)) continue;
    Ty *b = NULL;
    for (size_t k = 0; k < nb; k++)
      if (names[k] == pt->name) b = tys[k];
    jmp_buf saved;
    memcpy(&saved, &g_diag->quiet_jb, sizeof(jmp_buf));
    g_diag->quiet++;
    bool ok = false;
    if (setjmp(g_diag->quiet_jb) == 0) {
      ck_expr(ck, a, b); // fit check (quiet): errors refuse the match
      ok = true;
      if (b) {
        Ty *at = a->ty;
        ok = ty_eq(b, at);
      }
    }
    g_diag->quiet--;
    memcpy(&g_diag->quiet_jb, &saved, sizeof(jmp_buf));
    if (!ok) {
      snprintf(why, whyn, "argument %zu: literal cannot take %s", i + 1,
               b ? ty_str(b) : ty_str(pt));
      return NULL;
    }
    if (!b) {
      // free variable: the literal's default type binds it
      Ty *at = a->ty;
      if (at->k == TY_VAR || at->k == TY_UNIT) {
        snprintf(why, whyn, "cannot infer '%s' from argument %zu", pt->name,
                 i + 1);
        return NULL;
      }
      names[nb] = pt->name;
      tys[nb] = at;
      nb++;
    }
  }
  if (nb != ng) {
    for (size_t i = 0; i < ng; i++) {
      bool bound = false;
      for (size_t k = 0; k < nb; k++)
        if (names[k] == d->u.fn.generics[i]->name) bound = true;
      if (!bound) {
        // checking a generic template's body: type-level match
        if (ck->fn && ck->fn->decl && ck->fn->decl->u.fn.ngenerics > 0) {
          for (size_t a = 0; a < nargs; a++)
            if (!expr_is_literal(args[a].val))
              ck_expr(ck, args[a].val, f->params[a]);
          return f;
        }
        snprintf(why, whyn, "cannot infer '%s' from the arguments",
                 d->u.fn.generics[i]->name);
        return NULL;
      }
    }
  }
  // bounds verified per instantiation (§8)
  for (size_t i = 0; i < ng; i++) {
    Bound *g = d->u.fn.generics[i];
    Ty *t = NULL;
    for (size_t k = 0; k < nb; k++)
      if (names[k] == g->name) t = tys[k];
    for (size_t bi = 0; bi < g->nbounds; bi++)
      if (!satisfies_trait(ck, t, g->bounds[bi], e->span)) return NULL;
  }
  Inst *inst = inst_of(ck, f, names, tys, ng);
  if (!inst) {
    snprintf(why, whyn, "the instantiation stays generic");
    return NULL;
  }
  return inst->syn;
}

// Variant constructor argument typing (tuple/struct/unit forms).
Ty *check_variant_ctor_args(Ck *ck, Expr *e, Ty *want) {
  ESem *s = e->sem;
  VariantDef *v = s->p;
  Decl *ed = s->p2;
  CallArg *args = e->u.call.args;
  size_t nargs = e->u.call.nargs;

  // the enum's generic instantiation rides the consumer when present
  Ty *inst = NULL;
  if (want && want->k == TY_ENUM && want->decl == ed) inst = want;

  Sym *names = NULL;
  size_t nn = 0;
  TVec tv = {0};
  Module *ehome = ((Symbol *)ed->sem)->home;
  for (size_t i = 0; i < ed->u.enu.ngenerics; i++)
    APUSH_AR(ck->ar, tv.names, tv.n, ed->u.enu.generics[i]->name);

  if (v->npayload > 0 || v->nfields == 0) {
    if (v->nfields > 0) {
      // struct-form variant: named args
      for (size_t i = 0; i < nargs; i++) {
        if (!args[i].named)
          ck_err_at(args[i].span,
                    "variant '%s' takes named fields (name: value)", v->name);
        FieldDef *fd = NULL;
        for (size_t k = 0; k < v->nfields; k++)
          if (v->fields[k].name == args[i].name) fd = &v->fields[k];
        if (!fd)
          ck_err_at(args[i].span, "variant '%s' has no field '%s'", v->name,
                    args[i].name);
        bool vs_v = ck->vsub.on;
        ck->vsub.on = false;
        Ty *raw = ck_resolve_type(ck, ehome, fd->ty, &tv);
        ck->vsub.on = vs_v;
        Ty *pt = raw;
        if (inst) {
          size_t nn2 = 0;
          for (size_t k = 0; k < ed->u.enu.ngenerics; k++) {
            APUSH_AR(ck->ar, names, nn2, ed->u.enu.generics[k]->name);
          }
          pt = ck_subst(ck, raw, names, inst->args, nn2);
        }
        ck_expr(ck, args[i].val, pt);
      }
      // missing pointer fields refuse (non-null law)
      for (size_t k = 0; k < v->nfields; k++) {
        bool found = false;
        for (size_t i = 0; i < nargs; i++)
          if (args[i].named && args[i].name == v->fields[k].name) found = true;
        bool vs_v = ck->vsub.on;
        ck->vsub.on = false;
        Ty *raw = ck_resolve_type(ck, ehome, v->fields[k].ty, &tv);
        ck->vsub.on = vs_v;
        if (!found && (raw->k == TY_PTR || raw->k == TY_STRING ||
                       raw->k == TY_SLICE || raw->k == TY_DYN))
          ck_err_at(e->span,
                    "variant '%s' needs field '%s' initialized (type %s is "
                    "non-null)",
                    v->name, v->fields[k].name, ty_str(raw));
      }
    } else {
      // tuple-form variant: positional payload patterns
      if (nargs != v->npayload)
        ck_err_at(e->span, "variant '%s' takes %zu payload value%s", v->name,
                  v->npayload, v->npayload == 1 ? "" : "s");
      for (size_t i = 0; i < nargs; i++) {
        if (args[i].named)
          ck_err_at(args[i].span, "tuple variants take positional values");
        bool vs_v = ck->vsub.on;
        ck->vsub.on = false;
        Ty *raw = ck_resolve_type(ck, ehome, v->payload[i], &tv);
        ck->vsub.on = vs_v;
        Ty *pt = raw;
        if (inst) {
          size_t nn2 = 0;
          for (size_t k = 0; k < ed->u.enu.ngenerics; k++)
            APUSH_AR(ck->ar, names, nn2, ed->u.enu.generics[k]->name);
          pt = ck_subst(ck, raw, names, inst->args, nn2);
        }
        // an unbound payload type variable takes the literal's
        // default lane (the surrounding law reports the real misuse)
        Ty *at;
        if (pt->k == TY_VAR && expr_is_literal(args[i].val))
          at = ck_expr(ck, args[i].val, NULL);
        else
          at = ck_expr(ck, args[i].val, pt);
        if (pt->k != TY_VAR && !ty_eq(pt, at))
          ck_err_at(args[i].val->span,
                    "payload %zu takes %s (got %s)", i + 1, ty_str(pt),
                    ty_str(at));
      }
    }
  } else {
    if (nargs != 0)
      ck_err_at(e->span, "unit variant '%s' takes no values", v->name);
  }
  (void)nn;
  if (!inst && ed->u.enu.ngenerics > 0 && v->npayload > 0 &&
      nargs == v->npayload) {
    // no consumer: infer what the tuple payload binds; the rest ride
    // as type variables (the consumer unifies them)
    size_t ng = ed->u.enu.ngenerics;
    Ty **gargs = arena_alloc(ck->ar, ng * sizeof(Ty *), 8);
    for (size_t i = 0; i < ng; i++)
      gargs[i] = ty_var(ed->u.enu.generics[i]->name);
    for (size_t i = 0; i < nargs; i++) {
      bool vs_v = ck->vsub.on;
      ck->vsub.on = false;
      Ty *raw = ck_resolve_type(ck, ehome, v->payload[i], &tv);
      ck->vsub.on = vs_v;
      if (raw->k != TY_VAR) continue;
      Ty *at = args[i].val->ty;
      if (!at || at->k == TY_VAR) continue;
      for (size_t g = 0; g < ng; g++)
        if (ed->u.enu.generics[g]->name == raw->name) gargs[g] = at;
    }
    e->ty = ty_aggregate(ed, gargs, ng);
    return e->ty;
  }
  e->ty = inst ? inst : ty_aggregate(ed, NULL, 0);
  return e->ty;
}

// ------------------------------------------------------------ main entry

// coercion *T -> dyn Trait at expected-type sites: T must satisfy
// the trait through pointer-receiver methods (impl Trait for *T);
// the expr re-semes as a fat-pair construction carrying the vtable
static Ty *ck_dyn_coerce(Ck *ck, Expr *e, Ty *want) {
  if (!want || want->k != TY_DYN || !e->ty) return e->ty;
  // a re-check (overload confirm_args) may see an earlier pass's
  // coercion — unwrap to the base before re-coercing
  if (e->sem && ((ESem *)e->sem)->k == ES_DYNCOERCE) {
    void **pair = ((ESem *)e->sem)->p2;
    e->sem = (ESem *)pair[0];
  }
  Ty *it = e->ty;
  if (it->k != TY_PTR) return it;
  Vt *vt = vt_of(ck, (Decl *)want->decl, it, e->span);
  if (!vt) return it;
  if (!ty_eq(e->ty, want)) {
    // stash the inner sem+ty: the emitter restores them around the
    // underlying emission (the outer type stays dyn)
    void **pair = arena_alloc(ck->ar, 2 * sizeof(void *), 8);
    pair[0] = (void *)e->sem;
    pair[1] = (void *)e->ty;
    e->sem = esem(ck, ES_DYNCOERCE, vt, pair);
    e->ty = want;
  }
  return e->ty;
}

static Ty *ck_expr0(Ck *ck, Expr *e, Ty *want);

Ty *ck_expr(Ck *ck, Expr *e, Ty *want) {
  ck_expr0(ck, e, want);
  return ck_dyn_coerce(ck, e, want);
}

static Ty *ck_expr0(Ck *ck, Expr *e, Ty *want) {
  switch (e->k) {
    case X_INT: return check_int_lit(ck, e, want);
    case X_FLOAT: return check_float_lit(ck, e, want);
    case X_BOOL: e->ty = ty_bool(); return e->ty;
    case X_STRING: e->ty = ty_string(); return e->ty;
    case X_IDENT: {
      Sym name = e->u.ident.name;
      Local *loc = scope_find(ck, name);
      if (loc) {
        record_capture(ck, loc, e->span);
        e->sem = esem(ck, ES_LOCAL, loc, NULL);
        e->ty = loc->ty;
        return e->ty;
      }
      Symbol *sym = ck_lookup_sym(ck, name);
      if (!sym) ck_err_at(e->span, "unknown name '%s'", name);
      if (sym->k == SY_FN) {
        // a function used as a value (non-variadic only)
        FnSym *f = sym->fns;
        if (f->next_same_name)
          ck_err_at(e->span,
                    "'%s' is an overload set — a call must pick one", name);
        if (f->variadic)
          ck_err_at(e->span, "variadic functions are not first-class values");
        if (!f->sig) resolve_fnsym(ck, sym->home, f);
        e->sem = esem(ck, ES_FNSYM, f, NULL);
        e->ty = f->sig;
        return e->ty;
      }
      if (sym->k == SY_CONST) {
        e->sem = esem(ck, ES_SYM, sym, NULL);
        e->ty = sym->ty;
        return e->ty;
      }
      if (sym->k == SY_MODULE || sym->k == SY_STRUCT || sym->k == SY_ENUM ||
          sym->k == SY_TRAIT)
        ck_err_at(e->span, "'%s' names a %s, not a value", name,
                  sym->k == SY_MODULE ? "module" : "type");
      if (sym->k == SY_STATIC)
        ck_err_at(e->span,
                  "'%s' is a static: take its value through a fn of its "
                  "module",
                  name);
      ck_err_at(e->span, "'%s' is not a value here", name);
    }
    case X_FIELD: {
      Sym name = e->u.field.name;
      Expr *base = e->u.field.base;
      // module-qualified item access
      if (base->k == X_IDENT && !scope_find(ck, base->u.ident.name)) {
        Symbol *bs = ck_lookup_sym(ck, base->u.ident.name);
        if (bs && bs->k == SY_MODULE) {
          Symbol *item = module_item(ck, bs->home, name, e->span);
          if (item->k == SY_CONST) {
            e->sem = esem(ck, ES_SYM, item, NULL);
            e->ty = item->ty;
            return e->ty;
          }
          if (item->k == SY_FN)
            ck_err_at(e->span, "'%s.%s' is a function (call it)", bs->name,
                      name);
          if (item->k == SY_ENUM || item->k == SY_STRUCT)
            ck_err_at(e->span, "'%s.%s' is a type", bs->name, name);
          ck_err_at(e->span, "'%s.%s' is not a value", bs->home->name, name);
        }
        if (bs && (bs->k == SY_ENUM)) {
          // Enum.Variant as a value (unit variant) — typed as enum value;
          // construction goes through the call path
          Decl *ed = bs->decl;
          VariantDef *v = enum_find_variant(ed, name);
          if (!v)
            ck_err_at(e->span, "enum '%s' has no variant '%s'", bs->name,
                      name);
          if (v->npayload != 0 || v->nfields != 0)
            ck_err_at(e->span,
                      "variant '%s' carries a payload — construct it with "
                      "arguments",
                      name);
          e->sem = esem(ck, ES_VARIANT, v, ed);
          e->ty = want && want->k == TY_ENUM && want->decl == ed
                      ? want
                      : ty_aggregate(ed, NULL, 0);
          return e->ty;
        }
      }
      Ty *bt = ck_expr(ck, base, NULL);
      Ty *t = bt;
      // weak never auto-derefs — a field read through a weak could
      // pass through a dead box (only .get() observes, at a checked
      // liveness point)
      if (t->k == TY_WEAK)
        ck_err_at(e->span,
                  "weak values expose only .get() (field '%s' would "
                  "read through a possibly-dead box)",
                  name);
      if (t->k == TY_PTR) t = t->elem; // auto-deref
      if (t->k != TY_STRUCT)
        ck_err_at(e->span, "type %s has no field '%s'", ty_str(bt), name);
      Decl *sd = t->decl;
      size_t fi = struct_field_index(sd, name);
      if (fi == (size_t)-1)
        ck_err_at(e->span, "struct '%s' has no field '%s'", sd->name, name);
      e->sem = esem(ck, ES_FIELD, &sd->u.str.fields[fi], sd);
      e->ty = field_type(ck, sd, t, fi);
      return e->ty;
    }
    case X_CALL:
      // printf-family fast path (callee is the prelude intrinsic ident)
      if (e->u.call.callee->k == X_IDENT &&
          !scope_find(ck, e->u.call.callee->u.ident.name)) {
        Sym n = e->u.call.callee->u.ident.name;
        Symbol *sym = ck_lookup_sym(ck, n);
        if (sym && sym->k == SY_FN && sym->home->is_prelude && sym->fns &&
            sym->fns->intrinsic) {
          if (n == ck->s_printf) return check_format_family(ck, e, want, false);
          if (n == ck->s_eprintf) {
            Ty *r = check_format_family(ck, e, want, false);
            e->sem = esem(ck, ES_INTRIN, (void *)(uintptr_t)3, NULL);
            return r;
          }
          if (n == ck->s_format) return check_format_family(ck, e, want, true);
          if (n == ck->s_len) {
            if (e->u.call.nargs != 1)
              ck_err_at(e->span, "len takes one argument");
            Ty *t = ck_expr(ck, e->u.call.args[0].val, NULL);
            if (t->k != TY_STRING && t->k != TY_SLICE)
              ck_err_at(e->span, "len takes a string or a slice (got %s)",
                        ty_str(t));
            e->sem = esem(ck, ES_INTRIN, (void *)(uintptr_t)4, NULL);
            e->ty = ty_int(IW_USIZE);
            return e->ty;
          }
          if (n == ck->s_panic) {
            if (e->u.call.nargs != 1)
              ck_err_at(e->span, "panic takes one message");
            Ty *t = ck_expr(ck, e->u.call.args[0].val, ty_string());
            if (!ty_eq(t, ty_string()))
              ck_err_at(e->span, "panic takes a string (got %s)", ty_str(t));
            e->sem = esem(ck, ES_INTRIN, (void *)(uintptr_t)5, NULL);
            e->ty = ty_unit();
            return e->ty;
          }
          if (n == ck->s_assert) {
            if (e->u.call.nargs < 1 || e->u.call.nargs > 2)
              ck_err_at(e->span, "assert takes (cond[, message])");
            Ty *t = ck_expr(ck, e->u.call.args[0].val, ty_bool());
            if (!ty_eq(t, ty_bool()))
              ck_err_at(e->span, "assert takes a bool condition");
            if (e->u.call.nargs == 2) {
              Ty *mt = ck_expr(ck, e->u.call.args[1].val, ty_string());
              if (!ty_eq(mt, ty_string()))
                ck_err_at(e->span, "the assert message must be a string");
            }
            e->sem = esem(ck, ES_INTRIN, (void *)(uintptr_t)6, NULL);
            e->ty = ty_unit();
            return e->ty;
          }
          if (n == ck->s_exit) {
            if (e->u.call.nargs != 1)
              ck_err_at(e->span, "exit takes one code");
            Ty *t = ck_expr(ck, e->u.call.args[0].val, ty_int(IW_I32));
            if (!ty_eq(t, ty_int(IW_I32)))
              ck_err_at(e->span, "exit takes an i32");
            e->sem = esem(ck, ES_INTRIN, (void *)(uintptr_t)7, NULL);
            e->ty = ty_unit();
            return e->ty;
          }
        }
      }
      return check_call(ck, e, want);
    case X_INDEX: {
      Ty *bt = ck_expr(ck, e->u.index.base, NULL);
      Ty *et = NULL;
      if (bt->k == TY_STRING) et = ty_int(IW_U8);
      else if (bt->k == TY_SLICE) et = bt->elem;
      else if (bt->k == TY_PTR)
        ck_err_at(e->span,
                  "pointer indexing is not a rho form (deref first)");
      else
        ck_err_at(e->span, "type %s is not indexable", ty_str(bt));
      Ty *it = ck_expr(ck, e->u.index.idx, ty_int(IW_USIZE));
      if (!ty_eq(it, ty_int(IW_USIZE)))
        ck_err_at(e->span, "the index must be usize (got %s)", ty_str(it));
      e->ty = et;
      return e->ty;
    }
    case X_SLICE: {
      Ty *bt = ck_expr(ck, e->u.slice.base, NULL);
      if (bt->k != TY_STRING && bt->k != TY_SLICE)
        ck_err_at(e->span, "type %s is not sliceable", ty_str(bt));
      if (e->u.slice.lo) {
        Ty *t = ck_expr(ck, e->u.slice.lo, ty_int(IW_USIZE));
        if (!ty_eq(t, ty_int(IW_USIZE)))
          ck_err_at(e->span, "slice bounds must be usize");
      }
      if (e->u.slice.hi) {
        Ty *t = ck_expr(ck, e->u.slice.hi, ty_int(IW_USIZE));
        if (!ty_eq(t, ty_int(IW_USIZE)))
          ck_err_at(e->span, "slice bounds must be usize");
      }
      e->ty = bt;
      return e->ty;
    }
    case X_BIN: return check_binop(ck, e, want);
    case X_UN: {
      OpKind op = e->u.un.op;
      if (op == OP_DEREF) {
        Ty *t = ck_expr(ck, e->u.un.e, NULL);
        if (t->k != TY_PTR)
          ck_err_at(e->span, "cannot dereference %s", ty_str(t));
        e->ty = t->elem;
        return e->ty;
      }
      Ty *t = ck_expr(ck, e->u.un.e, want);
      switch (op) {
        case OP_NEG:
          if (t->k != TY_INT && t->k != TY_FLOAT)
            ck_err_at(e->span, "unary '-' needs a number (got %s)", ty_str(t));
          break;
        case OP_NOT:
          if (t->k != TY_BOOL)
            ck_err_at(e->span, "'!' needs a bool (got %s)", ty_str(t));
          break;
        case OP_BNOT:
          if (t->k != TY_INT)
            ck_err_at(e->span, "'~' needs an integer (got %s)", ty_str(t));
          break;
        default: break;
      }
      e->ty = t;
      return e->ty;
    }
    case X_AS: return check_cast(ck, e);
    case X_NEW: return check_new(ck, e, want);
    case X_MAKE: {
      // the type node is the full slice type ([]T, brackets included)
      Ty *t = ck_resolve_type(ck, ck->mod, e->u.make_.elem, NULL);
      if (t->k != TY_SLICE)
        ck_err_at(e->span, "make allocates a slice (write make([]T, n))");
      Ty *ct = ck_expr(ck, e->u.make_.count, ty_int(IW_USIZE));
      if (!ty_eq(ct, ty_int(IW_USIZE)))
        ck_err_at(e->span, "make's count must be usize");
      e->ty = t;
      return e->ty;
    }
    case X_Q: {
      Ty *t = ck_expr(ck, e->u.q.e, NULL);
      if (ty_is_option(t)) {
        e->ty = t->args ? t->args[0] : ty_unit();
        if (!ck->ret_ty || !ty_is_option(ck->ret_ty))
          ck_err_at(e->span,
                    "'?' propagates None but the enclosing function returns "
                    "%s",
                    ck->ret_ty ? ty_str(ck->ret_ty) : "nothing");
      } else if (ty_is_result(t)) {
        e->ty = t->args ? t->args[0] : ty_unit();
        if (!ck->ret_ty || !ty_is_result(ck->ret_ty))
          ck_err_at(e->span,
                    "'?' propagates Err but the enclosing function returns %s",
                    ck->ret_ty ? ty_str(ck->ret_ty) : "nothing");
        else {
          Ty *fe = ck->ret_ty->args && ck->ret_ty->nargs > 1
                       ? ck->ret_ty->args[1]
                       : NULL;
          Ty *te = t->args && t->nargs > 1 ? t->args[1] : NULL;
          if (!ty_eq(fe, te))
            ck_err_at(e->span,
                      "'?' propagates error type %s but the enclosing Result "
                      "carries %s",
                      ty_str(te), ty_str(fe));
        }
      } else {
        ck_err_at(e->span, "'?' needs an Option or Result (got %s)", ty_str(t));
      }
      return e->ty;
    }
    case X_CLOSURE: return check_closure(ck, e);
    case X_IF: {
      Ty *ct = ck_expr(ck, e->u.if_.cond, ty_bool());
      if (!ty_eq(ct, ty_bool()))
        ck_err_at(e->span, "an if condition must be bool (got %s)", ty_str(ct));
      Ty *tt = ck_expr(ck, e->u.if_.then, want);
      if (!e->u.if_.els)
        ck_err_at(e->span, "an if expression needs an else branch");
      Ty *et = ck_expr(ck, e->u.if_.els, want ? want : tt);
      if (!ty_eq(tt, et))
        ck_err_at(e->span, "if branches have different types (%s vs %s)",
                  ty_str(tt), ty_str(et));
      e->ty = tt;
      return e->ty;
    }
    case X_MATCH: return ck_match_expr(ck, e, want);
    case X_ARRAY: {
      Ty *elem = NULL;
      if (want && want->k == TY_SLICE) elem = want->elem;
      if (e->u.array.nitems == 0) {
        if (!elem)
          ck_err_at(e->span, "an empty slice literal needs a consumer type");
        e->ty = ty_slice(elem);
        return e->ty;
      }
      // determine elem from the first non-literal item
      for (size_t i = 0; i < e->u.array.nitems && !elem; i++) {
        Expr *it = e->u.array.items[i];
        if (!expr_is_literal(it)) {
          elem = ck_expr(ck, it, NULL);
          break;
        }
      }
      if (!elem) {
        check_int_lit_or_float(ck, e->u.array.items[0], &elem);
      }
      for (size_t i = 0; i < e->u.array.nitems; i++) {
        Expr *it = e->u.array.items[i];
        Ty *t = ck_expr(ck, it, elem);
        if (!ty_eq(t, elem))
          ck_err_at(it->span, "slice element %zu has type %s, expected %s",
                    i, ty_str(t), ty_str(elem));
      }
      e->ty = ty_slice(elem);
      return e->ty;
    }
    case X_BLOCK: {
      scope_push(ck);
      ck_block(ck, e->u.block.b, want);
      Ty *t = e->u.block.b->tail ? e->u.block.b->tail->ty : ty_unit();
      scope_pop(ck);
      e->ty = t;
      return e->ty;
    }
  }
  ck_err_at(e->span, "internal: unhandled expression kind %d", e->k);
  return ty_unit();
}

// literal-only first element picks the element lane for `[]`
void check_int_lit_or_float_used(Ck *ck, Expr *e, Ty **out);
static void check_int_lit_or_float(Ck *ck, Expr *e, Ty **out) {
  if (e->k == X_INT) *out = ty_int(IW_I32);
  else if (e->k == X_FLOAT) *out = ty_float(FW_F64);
  else ck_err_at(e->span, "cannot infer the slice element type");
  (void)ck;
}

// ------------------------------------------------------------ binops

static Ty *check_binop(Ck *ck, Expr *e, Ty *want) {
  OpKind op = e->u.bin.op;
  Expr *l = e->u.bin.l, *r = e->u.bin.r;

  if (op == OP_LAND || op == OP_LOR) {
    Ty *lt = ck_expr(ck, l, ty_bool());
    if (!ty_eq(lt, ty_bool()))
      ck_err_at(l->span, "&&/|| take bools (got %s)", ty_str(lt));
    Ty *rt = ck_expr(ck, r, ty_bool());
    if (!ty_eq(rt, ty_bool()))
      ck_err_at(r->span, "&&/|| take bools (got %s)", ty_str(rt));
    e->ty = ty_bool();
    return e->ty;
  }

  // the same-type law: the determined side types the literal side
  Ty *lt = NULL, *rt = NULL;
  bool llit = expr_is_literal(l), rlit = expr_is_literal(r);
  if (!llit && rlit) {
    lt = ck_expr(ck, l, NULL);
    rt = ck_expr(ck, r, lt);
  } else if (llit && !rlit) {
    rt = ck_expr(ck, r, NULL);
    lt = ck_expr(ck, l, rt);
  } else if (llit && rlit) {
    lt = ck_expr(ck, l, NULL);
    rt = ck_expr(ck, r, lt);
  } else if ((op == OP_EQ || op == OP_NE) && l->k == X_FIELD &&
             r->k != X_FIELD) {
    // a bare variant path (q == Option.None) takes its instance from
    // the determined side — the same-type law's underspecified side
    rt = ck_expr(ck, r, NULL);
    lt = ck_expr(ck, l, rt);
  } else if ((op == OP_EQ || op == OP_NE) && r->k == X_FIELD &&
             l->k != X_FIELD) {
    lt = ck_expr(ck, l, NULL);
    rt = ck_expr(ck, r, lt);
  } else {
    lt = ck_expr(ck, l, NULL);
    rt = ck_expr(ck, r, NULL);
  }
  if (!ty_eq(lt, rt))
    ck_err_at(e->span, "operator operands differ: %s vs %s (widen with 'as')",
              ty_str(lt), ty_str(rt));

  switch (op) {
    case OP_ADD:
      // + is arithmetic on numbers and concatenation on strings
      if (lt->k != TY_INT && lt->k != TY_FLOAT && lt->k != TY_STRING)
        ck_err_at(e->span,
                  "'+' needs numbers or strings (got %s; no coercions ever)",
                  ty_str(lt));
      // all-literal chains fold here: "a" + "b" becomes one literal
      // (the pool carries it; no runtime concat exists for them)
      if (lt->k == TY_STRING && l->k == X_STRING && r->k == X_STRING) {
        size_t n1 = l->u.lstr.len, n2 = r->u.lstr.len;
        char *cat = arena_alloc(ck->ar, n1 + n2, 8);
        memcpy(cat, l->u.lstr.v, n1);
        memcpy(cat + n1, r->u.lstr.v, n2);
        e->k = X_STRING;
        e->u.lstr.v = cat;
        e->u.lstr.len = n1 + n2;
        e->ty = ty_string();
        return e->ty;
      }
      break;
    case OP_SUB: case OP_MUL: case OP_DIV: case OP_MOD:
      if (lt->k != TY_INT && lt->k != TY_FLOAT)
        ck_err_at(e->span, "arithmetic needs numbers (got %s)", ty_str(lt));
      break;
    case OP_SHL: case OP_SHR: case OP_AND: case OP_OR: case OP_XOR:
      if (lt->k != TY_INT)
        ck_err_at(e->span, "bitwise operators need integers (got %s)",
                  ty_str(lt));
      break;
    case OP_LT: case OP_GT: case OP_LE: case OP_GE:
      if (lt->k != TY_INT && lt->k != TY_FLOAT && lt->k != TY_STRUCT &&
          lt->k != TY_ENUM)
        ck_err_at(e->span, "ordering comparisons need numbers or an impl Ord "
                           "(got %s)",
                  ty_str(lt));
      if (lt->k == TY_STRUCT || lt->k == TY_ENUM) {
        Sym owner = ((Decl *)lt->decl)->name;
        Module *home = ((Symbol *)((Decl *)lt->decl)->sem)->home;
        FnSym *impl = NULL;
        bool lt_named = false;
        size_t ncl;
        Module **cl = ck_use_closure(ck, ck->mod, &ncl);
        for (size_t i = 0; i < ncl + 1; i++) {
          Module *mo = i == ncl ? home : cl[i];
          for (Meth *m = meth_lookup(mo, owner); m; m = m->next) {
            if (m->fn->name != sym_cstr(ck->ar, "lt")) continue;
            lt_named = true;
            if (m->fn->nparams == 2 && ty_eq(m->fn->params[0], lt) &&
                ty_eq(m->fn->params[1], lt) &&
                m->fn->ret->k == TY_BOOL) {
              if (impl)
                ck_err_at(e->span, "ambiguous 'lt' for %s", ty_str(lt));
              impl = m->fn;
            }
          }
        }
        if (!impl && lt_named)
          ck_err_at(e->span,
                    "method 'lt' for %s does not satisfy Ord — the signature "
                    "must be lt(self: %s, other: %s) -> bool",
                    ty_str(lt), ty_str(lt), ty_str(lt));
        if (!impl)
          ck_err_at(e->span,
                    "ordering on %s needs an explicit impl Ord (no "
                    "auto-derive)",
                    ty_str(lt));
        e->sem = esem(ck, ES_ORD_IMPL, impl, NULL);
      }
      break;
    case OP_EQ: case OP_NE:
      ck_check_eq_operands(ck, e);
      break;
    default: break;
  }
  e->ty = bin_result_ty(op) ? ty_bool() : lt;
  return e->ty;
}

// ------------------------------------------------------------ casts

static Ty *check_cast(Ck *ck, Expr *e) {
  Ty *ft = ck_expr(ck, e->u.as_.e, NULL);
  Ty *to = ck_resolve_type(ck, ck->mod, e->u.as_.to, NULL);
  bool from_int = ft->k == TY_INT, from_float = ft->k == TY_FLOAT;
  bool to_int = to->k == TY_INT, to_float = to->k == TY_FLOAT;
  if (from_int && to_int) { e->ty = to; return to; }
  if (from_int && to_float) { e->ty = to; return to; }
  if (from_float && to_int) { e->ty = to; return to; }
  if (from_float && to_float) { e->ty = to; return to; }
  if (ft->k == TY_ENUM && to->k == TY_INT && to->w == IW_I32) {
    e->ty = to; // the tag
    return to;
  }
  if (ft->k == TY_ENUM && ft->nargs > 0 && to->k == TY_INT && to->w == IW_I32) {
    e->ty = to;
    return to;
  }
  if (ft->k == TY_BOOL || to->k == TY_BOOL)
    ck_err_at(e->span, "bool does not participate in 'as' (either direction)");
  if (ft->k == TY_STRING || to->k == TY_STRING)
    ck_err_at(e->span, "strings never convert via 'as'");
  if (ft->k == TY_PTR || to->k == TY_PTR)
    ck_err_at(e->span, "pointers never convert via 'as'");
  ck_err_at(e->span, "no conversion from %s to %s", ty_str(ft), ty_str(to));
  return to;
}

// ------------------------------------------------------------ new

static Ty *check_new(Ck *ck, Expr *e, Ty *want) {
  Ty *t = ck_resolve_type(ck, ck->mod, e->u.new_.ty, NULL);
  if (t->k != TY_STRUCT)
    ck_err_at(e->span, "new constructs structs (%s is not)", ty_str(t));
  Decl *sd = t->decl;
  Module *shome = ((Symbol *)sd->sem)->home;
  TVec tv = {0};
  for (size_t i = 0; i < sd->u.str.ngenerics; i++)
    APUSH_AR(ck->ar, tv.names, tv.n, sd->u.str.generics[i]->name);
  bool seen[64] = {false};
  for (size_t i = 0; i < e->u.new_.nfields; i++) {
    Sym fn = e->u.new_.fields[i].name;
    size_t fi = struct_field_index(sd, fn);
    if (fi == (size_t)-1)
      ck_err_at(e->span, "struct '%s' has no field '%s'", sd->name, fn);
    if (fi < 64) {
      if (seen[fi])
        ck_err_at(e->span, "field '%s' initialized twice", fn);
      seen[fi] = true;
    }
    bool vs = ck->vsub.on;
    ck->vsub.on = false;
    Ty *raw = ck_resolve_type(ck, shome, sd->u.str.fields[fi].ty, &tv);
    ck->vsub.on = vs;
    Ty *ft = ck_subst_generic(ck, raw, sd, t);
    Ty *at = ck_expr(ck, e->u.new_.fields[i].val, ft);
    // a template's variables check structurally; instances re-check
    // concretely (the instantiation's fields are the real law)
    if (ft->k != TY_VAR && !ty_eq(ft, at))
      ck_err_at(e->u.new_.fields[i].val->span,
                "field '%s' takes %s (got %s)", fn, ty_str(ft), ty_str(at));
  }
  // pointer fields must be initialized (the non-null law)
  for (size_t fi = 0; fi < sd->u.str.nfields; fi++) {
    Ty *raw = ck_resolve_type(ck, shome, sd->u.str.fields[fi].ty, &tv);
    if ((raw->k == TY_PTR || raw->k == TY_STRING || raw->k == TY_SLICE ||
         raw->k == TY_DYN || raw->k == TY_WEAK) &&
        !(fi < 64 && seen[fi]))
      ck_err_at(e->span,
                "field '%s' (%s) must be initialized — zeroed would violate "
                "non-null",
                sd->u.str.fields[fi].name, ty_str(raw));
  }
  e->ty = ty_ptr(t);
  return e->ty;
}

// substitutes a struct decl's generic params with the instance args
Ty *ck_subst_generic(Ck *ck, Ty *raw, Decl *sd, Ty *inst) {
  if (sd->u.str.ngenerics == 0 || inst->nargs == 0) return raw;
  Sym *names = NULL;
  size_t n = 0;
  for (size_t i = 0; i < sd->u.str.ngenerics; i++)
    APUSH_AR(ck->ar, names, n, sd->u.str.generics[i]->name);
  return ck_subst(ck, raw, names, inst->args, inst->nargs < n ? inst->nargs : n);
}

// ------------------------------------------------------------ closures

static Ty *check_closure(Ck *ck, Expr *e) {
  // params
  Ty **params = NULL;
  size_t np = 0;
  TVec tv = {0};
  for (size_t i = 0; i < e->u.closure.nparams; i++) {
    Param *p = &e->u.closure.params[i];
    if (p->variadic)
      ck_err_at(p->span, "closures cannot be variadic");
    Ty *pt = ck_resolve_type(ck, ck->mod, p->ty, &tv);
    if (p->is_mut && !ty_is_handle(pt))
      ck_err_at(p->span, "'mut' is only legal on handle parameters");
    APUSH_AR(ck->ar, params, np, pt);
  }
  Ty *ret = e->u.closure.ret ? ck_resolve_type(ck, ck->mod, e->u.closure.ret, &tv)
                             : ty_unit();
  Ty *sig = ty_fn(ck->ar, params, np, ret, false);
  e->ty = sig;

  // body: a fresh scope; identifier resolution that crosses the fn
  // boundary records a capture (mut value-type capture refuses)
  CapList *caps = arena_zalloc(ck->ar, sizeof(CapList), 8);
  e->sem = caps;
  extern void ck_set_capture_ctx(Ck * ck, CapList * caps);
  ck_set_capture_ctx(ck, caps);
  ck->level++;
  scope_push(ck);
  e->u.closure.param_locals =
      arena_zalloc(ck->ar, e->u.closure.nparams * sizeof(Local *), 8);
  for (size_t i = 0; i < e->u.closure.nparams; i++) {
    Param *p = &e->u.closure.params[i];
    e->u.closure.param_locals[i] =
        scope_bind(ck, p->name, params[i], p->is_mut, p->span);
  }
  ck->fn = ck->fn; // stay in the enclosing fn for returns? no: closures
                   // cannot return-for the fn
  Ty *saved_ret = ck->ret_ty;
  ck->ret_ty = ret; // a `return` inside a closure returns from it
  ck_block(ck, e->u.closure.body, ret);
  ck->ret_ty = saved_ret;
  scope_pop(ck);
  ck->level--;
  ck_set_capture_ctx(ck, NULL);
  return sig;
}

// pattern literals fit their consumer type without aborting the arm
void check_int_lit_quiet(Ck *ck, Expr *lit, Ty *want) {
  if (lit->u.lint.oom || !int_fits(lit->u.lint.v, lit->u.lint.oom, want->w))
    ck_err_at(lit->span, "pattern literal does not fit %s", ty_str(want));
  lit->ty = want;
}

// field type at index (shared with check_stmt.c)
Ty *ck_field_type_at(Ck *ck, Decl *sd, Ty *agg, size_t fi) {
  return field_type(ck, sd, agg, fi);
}


// replaces Self inside a trait signature type with the satisfying type
Ty *ck_self_subst(Ck *ck, Ty *t, Ty *self_ty) {
  if (!t) return t;
  if (t->k == TY_VAR && t->name == sym_cstr(ck->ar, "Self"))
    return self_ty;
  switch (t->k) {
    case TY_PTR: return ty_ptr(ck_self_subst(ck, t->elem, self_ty));
    case TY_SLICE: return ty_slice(ck_self_subst(ck, t->elem, self_ty));
    default: return t;
  }
}

// the payload type of a variant under an instantiation
Ty *ck_variant_payload_ty(Ty *inst, Decl *ed, VariantDef *v) {
  static Ck any;
  (void)any;
  if (v->npayload != 1) return NULL;
  Module *ehome = ((Symbol *)ed->sem)->home;
  // resolve with the enum's own params in scope, then substitute
  if (g_any_ck.ar == NULL) {
    g_any_ck.ar = ty_composite_arena();
  }
  TVec tv = {0};
  for (size_t i = 0; i < ed->u.enu.ngenerics; i++)
    APUSH_AR(g_any_ck.ar, tv.names, tv.n, ed->u.enu.generics[i]->name);
  Ty *raw = ck_resolve_type(&g_any_ck, ehome, v->payload[0], &tv);
  if (inst && inst->nargs) {
    Sym ns[8];
    size_t n = 0;
    for (size_t i = 0; i < ed->u.enu.ngenerics && n < 8; i++)
      ns[n++] = ed->u.enu.generics[i]->name;
    return ck_subst(&g_any_ck, raw, ns, inst->args,
                    n < inst->nargs ? n : inst->nargs);
  }
  return raw;
}
