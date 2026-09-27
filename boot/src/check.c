// check.c — the checker's declaration passes: symbol tables, use
// binding imports, type resolution, method registration. Expression
// and statement checking live in check_expr.c / check_stmt.c;
// comptime folding in constfold.c.

#include "sem.h"
#include "mods.h"

// ---------------------------------------------------------------- types

static Ty *g_ty_unit_v, *g_ty_bool_v, *g_ty_string_v;
static Ty *g_ty_ints[9];
static Ty *g_ty_floats[2];

static void ty_init(void) {
  static bool done = false;
  if (done) return;
  done = true;
  Arena *a = arena_new();
  // names must be interned Syms: they travel as map keys and compare
  // by identity against parser-interned names everywhere
  g_ty_unit_v = arena_zalloc(a, sizeof(Ty), 8);
  g_ty_unit_v->k = TY_UNIT;
  g_ty_unit_v->name = sym_cstr(a, "()");
  g_ty_bool_v = arena_zalloc(a, sizeof(Ty), 8);
  g_ty_bool_v->k = TY_BOOL;
  g_ty_bool_v->name = sym_cstr(a, "bool");
  g_ty_string_v = arena_zalloc(a, sizeof(Ty), 8);
  g_ty_string_v->k = TY_STRING;
  g_ty_string_v->name = sym_cstr(a, "string");
  static const char *in[] = {"i8", "i16", "i32", "i64",
                             "u8", "u16", "u32", "u64", "usize"};
  for (int i = 0; i < 9; i++) {
    g_ty_ints[i] = arena_zalloc(a, sizeof(Ty), 8);
    g_ty_ints[i]->k = TY_INT;
    g_ty_ints[i]->w = (uint8_t)i;
    g_ty_ints[i]->name = sym_cstr(a, in[i]);
  }
  static const char *fn[] = {"f32", "f64"};
  for (int i = 0; i < 2; i++) {
    g_ty_floats[i] = arena_zalloc(a, sizeof(Ty), 8);
    g_ty_floats[i]->k = TY_FLOAT;
    g_ty_floats[i]->w = (uint8_t)i;
    g_ty_floats[i]->name = sym_cstr(a, fn[i]);
  }
}

Ty *ty_unit(void) { ty_init(); return g_ty_unit_v; }
Ty *ty_bool(void) { ty_init(); return g_ty_bool_v; }
Ty *ty_string(void) { ty_init(); return g_ty_string_v; }
Ty *ty_int(IntW w) { ty_init(); return g_ty_ints[w]; }
Ty *ty_float(FloatW w) { ty_init(); return g_ty_floats[w]; }

static Arena *g_ty_arena(void) {
  ty_init();
  // the interned scalars own one arena; reuse it for composites
  extern Arena *ty_composite_arena(void);
  return ty_composite_arena();
}

Arena *ty_composite_arena(void) {
  static Arena *a = NULL;
  if (!a) a = arena_new();
  return a;
}

Ty *ty_ptr(Ty *elem) {
  Arena *a = g_ty_arena();
  Ty *t = arena_zalloc(a, sizeof(Ty), 8);
  t->k = TY_PTR;
  t->elem = elem;
  t->name = sym_fmt(a, "*%s", elem->name);
  return t;
}

Ty *ty_slice(Ty *elem) {
  Arena *a = g_ty_arena();
  Ty *t = arena_zalloc(a, sizeof(Ty), 8);
  t->k = TY_SLICE;
  t->elem = elem;
  t->name = sym_fmt(a, "[]%s", elem->name);
  return t;
}

Ty *ty_weak(Ty *elem) {
  Arena *a = g_ty_arena();
  Ty *t = arena_zalloc(a, sizeof(Ty), 8);
  t->k = TY_WEAK;
  t->elem = elem;
  t->name = sym_fmt(a, "weak[%s]", elem->name);
  return t;
}

Ty *ty_fn(Arena *ck_ar, Ty **params, size_t nparams, Ty *ret, bool variadic) {
  (void)ck_ar;
  Arena *a = g_ty_arena();
  Ty *t = arena_zalloc(a, sizeof(Ty), 8);
  t->k = TY_FN;
  t->params = params;
  t->nparams = nparams;
  t->ret = ret;
  t->variadic = variadic;
  return t;
}

Ty *ty_aggregate(void *decl, Ty **args, size_t nargs) {
  Arena *a = g_ty_arena();
  Ty *t = arena_zalloc(a, sizeof(Ty), 8);
  Decl *d = decl;
  t->k = d->k == D_STRUCT ? TY_STRUCT : TY_ENUM;
  t->decl = decl;
  t->args = args;
  t->nargs = nargs;
  if (nargs == 0) {
    t->name = d->name;
  } else {
    Buf b;
    buf_init(&b);
    buf_printf(&b, "%s[", d->name);
    for (size_t i = 0; i < nargs; i++) {
      if (i) buf_putc(&b, ',');
      buf_puts(&b, args[i]->name);
    }
    buf_putc(&b, ']');
    t->name = buf_finish(&b, a);
  }
  return t;
}

Ty *ty_dyn(void *trait_decl) {
  Arena *a = g_ty_arena();
  Ty *t = arena_zalloc(a, sizeof(Ty), 8);
  t->k = TY_DYN;
  t->decl = trait_decl;
  t->name = sym_fmt(a, "dyn %s", ((Decl *)trait_decl)->name);
  return t;
}

Ty *ty_var(Sym name) {
  Arena *a = g_ty_arena();
  Ty *t = arena_zalloc(a, sizeof(Ty), 8);
  t->k = TY_VAR;
  t->name = name;
  return t;
}

bool ty_eq(const Ty *a, const Ty *b) {
  if (a == b) return true;
  if (!a || !b) return false;
  if (a->k != b->k) return false;
  switch (a->k) {
    case TY_UNIT: case TY_BOOL: case TY_STRING:
      return true;
    case TY_INT: case TY_FLOAT:
      return a->w == b->w;
    case TY_PTR: case TY_SLICE: case TY_WEAK:
      return ty_eq(a->elem, b->elem);
    case TY_FN: {
      if (a->nparams != b->nparams || a->variadic != b->variadic)
        return false;
      if (!ty_eq(a->ret, b->ret)) return false;
      for (size_t i = 0; i < a->nparams; i++)
        if (!ty_eq(a->params[i], b->params[i])) return false;
      return true;
    }
    case TY_DYN:
      return a->decl == b->decl;
    case TY_STRUCT: case TY_ENUM: {
      if (a->decl != b->decl || a->nargs != b->nargs) return false;
      for (size_t i = 0; i < a->nargs; i++)
        if (!ty_eq(a->args[i], b->args[i])) return false;
      return true;
    }
    case TY_VAR:
      return a->name == b->name;
  }
  return false;
}

const char *ty_str(Ty *t) { return t ? t->name : "<null>"; }

bool ty_is_handle(Ty *t) {
  return t && (t->k == TY_PTR || t->k == TY_SLICE || t->k == TY_STRING ||
               t->k == TY_DYN || t->k == TY_WEAK || t->k == TY_FN);
}

bool ty_is_managed(const Ty *t) {
  if (!t) return false;
  switch (t->k) {
    case TY_PTR: case TY_STRING: case TY_SLICE: case TY_DYN:
    case TY_FN: // closure values own their env boxes
      return true;
    case TY_WEAK:
      return false; // the weak handle itself is uncounted
    default:
      return false;
  }
}

// ---------------------------------------------------------------- symtabs

Symbol *symtab_get(SymTab *st, Sym name) { return map_get(&st->by_name, name); }

Symbol *symtab_add(Arena *ar, SymTab *st, Sym name) {
  Symbol *s = arena_zalloc(ar, sizeof(Symbol), 8);
  s->name = name;
  map_put(&st->by_name, name, s);
  return s;
}

// ---------------------------------------------------------------- context

static Ck *g_ck;

static void ck_err(Span at, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void ck_err(Span at, const char *fmt, ...) {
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

// ---------------------------------------------------------------- pass 1

static void declare_module_syms(Ck *ck, Module *m) {
  SymTab *st = arena_zalloc(ck->ar, sizeof(SymTab), 8);
  map_init(&st->by_name, ck->ar);
  m->sem = st;

  for (size_t i = 0; i < m->ndecls; i++) {
    Decl *d = m->decls[i];
    Sym name = d->name;
    switch (d->k) {
      case D_FN: {
        if (d->owner) name = sym_fmt(ck->ar, "%s.%s", d->owner, d->name);
        Symbol *s = symtab_get(st, name);
        if (!s) {
          s = symtab_add(ck->ar, st, name);
          s->k = SY_FN;
          s->home = m;
          s->decl = d;
          s->is_pub = d->is_pub;
        } else {
          if (s->k != SY_FN)
            ck_err(d->span, "'%s' is already declared as a %s in this module",
                   name, s->k == SY_STRUCT ? "struct" : "value");
          if (s->home != m)
            ck_err(d->span, "internal: symbol home mismatch");
        }
        // append to the overload chain
        FnSym *f = arena_zalloc(ck->ar, sizeof(FnSym), 8);
        f->decl = d;
        f->name = d->name;
        f->owner = d->owner;
        f->sym = s;
        f->intrinsic = m->is_prelude && !d->owner &&
                       (d->name == ck->s_printf || d->name == ck->s_eprintf ||
                        d->name == ck->s_format || d->name == ck->s_len ||
                        d->name == ck->s_panic || d->name == ck->s_assert ||
                        d->name == ck->s_exit || d->name == ck->s_f32_text ||
                        d->name == ck->s_f64_text);
        if (!s->fns) {
          s->fns = f;
        } else {
          FnSym *last = s->fns;
          while (last->next_same_name) last = last->next_same_name;
          last->next_same_name = f;
        }
        d->sem = f;
        break;
      }
      case D_STRUCT: case D_ENUM: case D_TRAIT: {
        Symbol *ex = symtab_get(st, name);
        if (ex)
          ck_err(d->span, "'%s' is already declared in this module", name);
        Symbol *s = symtab_add(ck->ar, st, name);
        s->k = d->k == D_STRUCT ? SY_STRUCT
                                : (d->k == D_ENUM ? SY_ENUM : SY_TRAIT);
        s->home = m;
        s->decl = d;
        s->is_pub = d->is_pub;
        d->sem = s;
        break;
      }
      case D_CONST: case D_STATIC: case D_EXTERN: {
        if (d->k == D_STATIC && d->is_pub)
          ck_err(d->span, "statics are module-private (no 'pub' on static)");
        Symbol *ex = symtab_get(st, name);
        if (ex)
          ck_err(d->span, "'%s' is already declared in this module", name);
        Symbol *s = symtab_add(ck->ar, st, name);
        s->k = d->k == D_CONST ? SY_CONST
                               : (d->k == D_STATIC ? SY_STATIC : SY_EXTERN);
        s->home = m;
        s->decl = d;
        s->is_pub = d->is_pub;
        d->sem = s;
        break;
      }
      case D_USE:
      case D_TEST:
      case D_IMPL:
        break; // uses resolved by the loader; tests synthesized at emit
    }
  }
}

// Imports a module's public symbols under a name (module bindings).
static void import_module_syms(Ck *ck, Module *into, Module *target,
                               Sym bind_name, Span at) {
  SymTab *st = into->sem;
  if (symtab_get(st, bind_name)) {
    ck_err(at, "the name '%s' is already bound in this module", bind_name);
  }
  Symbol *s = symtab_add(ck->ar, st, bind_name);
  s->k = SY_MODULE;
  s->home = target;
  s->imported = true;
  s->from = into;
}

// Validates one item binding (final segment = public item).
static void import_item_sym(Ck *ck, Module *into, UseBinding *b) {
  SymTab *st = into->sem;
  SymTab *target_st = b->target->sem;
  Sym want = b->item;
  // pub use re-exports resolve through the facade's own bindings
  Symbol *found = symtab_get(target_st, want);
  if (!found) {
    // facade re-export? walk the target's pub use bindings
    for (size_t i = 0; i < b->target->nbindings && !found; i++) {
      UseBinding *rb = &b->target->bindings[i];
      if (rb->decl->is_pub && rb->item == want)
        found = symtab_get(rb->target->sem, rb->item);
    }
  }
  if (!found || !found->is_pub)
    ck_err(b->span, "'%s' is not a public item of '%s'", want,
           b->target->name);
  Symbol *ex = symtab_get(st, want);
  if (ex)
    ck_err(b->span,
           "the name '%s' collides: already bound (%s from '%s')", want,
           ex->imported ? "imported" : "declared",
           ex->imported && ex->k == SY_MODULE ? ex->home->name : "this module");
  Symbol *s = symtab_add(ck->ar, st, want);
  s->k = found->k;
  s->home = found->home;
  s->decl = found->decl;
  s->is_pub = false;
  s->imported = true;
  s->from = into;
  s->fns = found->fns; // overload chains travel with the import
  s->ty = found->ty;
}

static void resolve_use_bindings(Ck *ck, Module *m) {
  for (size_t i = 0; i < m->nbindings; i++) {
    UseBinding *b = &m->bindings[i];
    Decl *d = b->decl;
    UsePath *up = &d->u.use_.path;
    if (b->is_item) {
      import_item_sym(ck, m, b);
    } else {
      Sym name = up->alias ? up->alias
                           : up->segs[up->nsegs - (up->star ? 1 : 0)];
      // brace sugar items were expanded by the loader as separate uses
      import_module_syms(ck, m, b->target, name, d->span);
    }
  }
}

// ---------------------------------------------------------------- pipeline

// the intrinsic name set (shared by the checking Ck and the
// emitter-side g_emck used during instantiation)
void ck_init_intrinsics(Ck *ck, Arena *ar) {
  ck->s_printf = sym_cstr(ar, "printf");
  ck->s_eprintf = sym_cstr(ar, "eprintf");
  ck->s_format = sym_cstr(ar, "format");
  ck->s_len = sym_cstr(ar, "len");
  ck->s_panic = sym_cstr(ar, "panic");
  ck->s_assert = sym_cstr(ar, "assert");
  ck->s_exit = sym_cstr(ar, "exit");
  ck->s_f32_text = sym_cstr(ar, "__f32_text");
  ck->s_f64_text = sym_cstr(ar, "__f64_text");
  ck->s_self = sym_cstr(ar, "self");
}

void check_program(Arena *ar, ModGraph *g, SetArg *sets, size_t nsets,
                   char *set_err_out) {
  Ck ck = {0};
  ck.ar = ar;
  ck.g = g;
  ck.sets = sets;
  ck.nsets = nsets;
  g_ck = &ck;
  Diag *saved = g_diag;
  bool owned = false;
  if (!g_diag) {
    Diag *diag = arena_zalloc(ar, sizeof(Diag), 8);
    diag->ar = ar;
    diag->abort = &ck.jb;
    g_diag = diag;
    owned = true;
  }
  if (setjmp(ck.jb) != 0) {
    if (owned) g_diag = NULL; // first error reported; one-shot law
    return;
  }

  ty_init();
  ck_init_intrinsics(&ck, ar);

  // pass 1: symbol tables for every module (BFS order)
  for (size_t i = 0; i < g->nloaded; i++) declare_module_syms(&ck, g->loaded[i]);

  // pass 2: use bindings (imports) — after all tables exist
  for (size_t i = 0; i < g->nloaded; i++) resolve_use_bindings(&ck, g->loaded[i]);

  // later passes (types, bodies) land in check2.c's check_rest()
  extern void check_rest(Ck * ck);
  check_rest(&ck);
  if (set_err_out) memcpy(set_err_out, ck.set_err, sizeof ck.set_err);
  (void)saved;
}
