// check_i.h — internal checker surface shared by check*.c.

#ifndef CHECK_I_H
#define CHECK_I_H

#include "sem.h"

void ck_err_at(Span at, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));

// ---- scopes (check2.c)
typedef struct Local {
  Sym name;
  Ty *ty;
  bool is_mut;
  struct Local *shadowed;
  int slot;
  int level; // fn nesting depth at binding (capture law)
} Local;

typedef struct Scope {
  struct Scope *parent;
  Local *first, *last;
} Scope;

Scope *scope_push(Ck *ck);
void scope_pop(Ck *ck);
Local *scope_find(Ck *ck, Sym name);
Local *scope_bind(Ck *ck, Sym name, Ty *ty, bool is_mut, Span at);

// ---- type resolution (check2.c)
typedef struct TVec {
  Sym *names;
  size_t n;
} TVec;

Ty *ck_resolve_type(Ck *ck, Module *m, TypeNode *tn, TVec *tvars);
Meth *meth_lookup(Module *declaring, Sym owner);
void resolve_fnsym(Ck *ck, Module *m, FnSym *f);

// ---- expression sem annotations
typedef enum {
  ES_NONE = 0,
  ES_LOCAL,   // p: Local*
  ES_SYM,     // p: Symbol* (ident / module item)
  ES_FIELD,   // p: FieldDef*, p2: Decl* (struct)
  ES_VARIANT, // p: VariantDef*, p2: Decl* (enum)
  ES_FNSYM,   // p: FnSym* (resolved call/implied fn value)
  ES_INTRIN,  // p: intrinsic id (uint8)
  ES_EQ_DEFAULT, // == slotwise default
  ES_EQ_IMPL,    // == through the user's impl Eq (p: FnSym*)
  ES_ORD_IMPL,   // < through impl Ord (p: FnSym*)
  ES_METH,    // method call: p: FnSym*
  ES_DYNCOERCE, // *T -> dyn: p: Vt*, p2: the inner ESem (NULL: none)
  ES_DYNMETH, // virtual call: p: Vt* (NULL at check), p2: slot (uintptr)
} ESemK;

typedef struct ESem {
  ESemK k;
  void *p, *p2;
} ESem;

// ---- expressions (check_expr.c)
Ty *ck_expr(Ck *ck, Expr *e, Ty *want);
ESem *esem(Ck *ck, ESemK k, void *p, void *p2);
Ty *ck_subst(Ck *ck, Ty *t, Sym *names, Ty **tys, size_t n);
Ty *ck_match_expr(Ck *ck, Expr *e, Ty *want);
void ck_expr_init_fns(Ck *ck);
bool ty_is_option(Ty *t);
bool ty_is_result(Ty *t);
void check_int_lit_quiet(Ck *ck, Expr *lit, Ty *want);
Ty *ck_field_type_at(Ck *ck, Decl *sd, Ty *agg, size_t fi);
VariantDef *enum_find_variant(Decl *d, Sym name);

// a literal leaf (directly or through parens) that adapts to `want`
bool expr_is_literal(Expr *e);

// the ==/!= comparability law (never-list + Eq resolution); on
// success pins e->sem for the emitter
void ck_check_eq_operands(Ck *ck, Expr *e);

// ---- statements (check_stmt.c)
void ck_block(Ck *ck, Block *b, Ty *want_tail);
void ck_fn_bodies_module(Ck *ck, Module *m);

// ---- constfold.c
void ck_fold_program(Ck *ck);
typedef struct CVal {
  uint8_t k; // 0 none, 1 int, 2 float, 3 bool, 4 string
  uint64_t i;
  double f;
  bool b;
  const char *s;
  size_t slen;
} CVal;
CVal *ck_const_value(Decl *d);

// ---- shared helpers
Symbol *ck_lookup_sym(Ck *ck, Sym name); // module -> root consts -> prelude
Module **ck_use_closure(Ck *ck, Module *m, size_t *n); // symbol homes
bool ck_printable(Ck *ck, Ty *t, Span at);

#endif // CHECK_I_H
