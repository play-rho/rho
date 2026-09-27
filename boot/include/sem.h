// sem.h — the semantic layer: types (Ty), symbols, and the checker
// context. The checker annotates the AST in place: Expr->ty is the
// resolved type, Expr->sem the resolved entity.

#ifndef SEM_H
#define SEM_H

#include "ast.h"
#include "mods.h"

// ---------------------------------------------------------------- types

typedef enum {
  TY_UNIT,   // the absent return type
  TY_BOOL,
  TY_INT,
  TY_FLOAT,
  TY_STRING,
  TY_PTR,    // *T — non-null heap box
  TY_SLICE,  // []T
  TY_FN,
  TY_DYN,    // dyn Trait
  TY_STRUCT,
  TY_ENUM,   // includes Option/Result
  TY_WEAK,   // weak[T]
  TY_VAR,    // a generic type parameter in scope
} TyKind;

typedef enum {
  IW_I8, IW_I16, IW_I32, IW_I64,
  IW_U8, IW_U16, IW_U32, IW_U64, IW_USIZE,
} IntW;

typedef enum { FW_F32, FW_F64 } FloatW;

typedef struct Ty_ Ty;

struct Ty_ {
  TyKind k;
  uint8_t w;          // TY_INT: IntW, TY_FLOAT: FloatW
  Ty *elem;           // TY_PTR / TY_SLICE / TY_WEAK
  Ty **args;          // TY_STRUCT / TY_ENUM instantiations
  size_t nargs;
  Ty **params;        // TY_FN parameter types
  size_t nparams;
  Ty *ret;            // TY_FN
  void *decl;         // TY_STRUCT/TY_ENUM: Decl*; TY_DYN: trait Decl*
  Sym name;           // printing + nominal identity
  bool variadic;      // TY_FN
};

// the shared arena for composite Ty nodes (interned scalars too)
Arena *ty_composite_arena(void);

// interned scalars
Ty *ty_unit(void), *ty_bool(void), *ty_string(void);
Ty *ty_int(IntW w), *ty_float(FloatW w);
Ty *ty_ptr(Ty *elem), *ty_slice(Ty *elem), *ty_weak(Ty *elem);
Ty *ty_aggregate(void *decl, Ty **args, size_t nargs); // struct/enum instance
Ty *ty_dyn(void *trait_decl);
Ty *ty_var(Sym name);
Ty *ty_fn(Arena *ck_ar, Ty **params, size_t nparams, Ty *ret, bool variadic);

bool ty_eq(const Ty *a, const Ty *b);
const char *ty_str(Ty *t); // deterministic print (arena interned)
bool ty_is_managed(const Ty *t); // needs rc: ptr/string/slice/dyn
bool ty_is_handle(Ty *t);        // mut views exist on these only

// Method registry (check2.c): owner type name -> method chains, per
// declaring module. Call sites union native + use-closure modules.
typedef struct Meth {
  struct FnSym *fn;
  struct Meth *next;
} Meth;
Meth *meth_lookup(Module *declaring, Sym owner);

// ---------------------------------------------------------------- symbols

typedef struct FnSym {
  Decl *decl;        // NULL for compiler intrinsics
  Sym name;          // bare name
  Sym owner;         // method home type name (NULL = free fn)
  Decl *owner_decl;  // the owner's Decl when it is a generic struct/enum
  Ty *owner_ty;      // the receiver type a bare 'self' derives from
  Ty *sig;           // resolved fn Ty
  Ty *ret;
  Ty **params;       // resolved parameter types (bare self derived)
  size_t nparams;
  bool is_method;    // first parameter is self
  bool self_mut;
  bool variadic;
  bool intrinsic;    // printf-family / len / panic / __f32_text / …
  void **param_locals; // the checker's bound parameter Locals (emit reads)
  struct FnSym *next_same_name; // overload chain
  struct Symbol *sym;
  // generic instantiation bookkeeping (filled by the emitter)
  void *emit;
} FnSym;

typedef enum {
  SY_FN, SY_STRUCT, SY_ENUM, SY_TRAIT, SY_CONST, SY_STATIC, SY_EXTERN,
  SY_MODULE,
} SymKind;

typedef struct Symbol {
  SymKind k;
  Sym name;       // bound name (alias-aware)
  Module *home;
  Decl *decl;     // primary declaration
  bool is_pub;
  bool imported;  // arrived via a use binding (collision law voice)
  Module *from;   // importing module (imported symbols only)
  FnSym *fns;     // SY_FN: overload chain
  Ty *ty;         // SY_STRUCT/ENUM: generic-decl Ty; SY_CONST/STATIC: value type
} Symbol;

// Per-module symbol table (insertion ordered, Map by name).
typedef struct {
  Map by_name;
} SymTab;

Symbol *symtab_get(SymTab *st, Sym name);
Symbol *symtab_add(Arena *ar, SymTab *st, Sym name);

// ---------------------------------------------------------------- checker

// one --set name=value (the driver parses; the fold pass applies)
typedef struct {
  Sym name;
  const char *text;
  bool consumed;
} SetArg;

// one dyn vtable: the (trait, satisfying pointer type) pair with the
// satisfying method per trait signature (decl order) and an eager
// fn-table id (creation order — deterministic)
typedef struct Vt {
  void *trait;      // Decl* (trait)
  Ty *owner;        // the satisfying type (*P)
  struct FnSym **entries;
  size_t n;
  uint32_t id;      // vtable id (fat pair's high half)
} Vt;
extern Vt *g_vts;
extern size_t g_nvts;
extern uint32_t g_tab_next; // shared eager fn-table counter (dyn + closures)

// one generic instantiation: the original generic FnSym plus the
// concrete type arguments; syn is the instance's synthetic FnSym
// (decl points at the original body; params/ret substituted)
typedef struct Inst {
  FnSym *orig;
  Sym *names;
  Ty **tys;
  size_t n;
  FnSym *syn;
} Inst;
extern Inst *g_insts;
extern size_t g_ninsts;

typedef struct Ck {
  Arena *ar;
  ModGraph *g;
  Module *mod;        // module being checked
  FnSym *fn;          // fn being checked (NULL at decl level)
  Ty *ret_ty;         // current return type
  struct Scope *scope;// lexical scopes
  jmp_buf jb; // compile abort target (the driver's recovery point)
  // intrinsic name set (initialized once)
  Sym s_printf, s_eprintf, s_format, s_len, s_panic, s_assert, s_exit;
  Sym s_f32_text, s_f64_text;
  Sym s_self;
  void *caps;  // closure capture list while checking a closure body
  int level;   // fn nesting depth (capture law)
  SetArg *sets;     // --set overrides (root consts), driver-parsed
  size_t nsets;
  char set_err[256]; // first --set refusal (empty = none)
  // the active generic substitution while instantiating a body
  struct {
    Sym *names;
    Ty **tys;
    size_t n;
    bool on;
  } vsub;
  void *meth_owner; // inside a generic-owner method: its Decl
  // ambient type-parameter names while checking a generic body (the
  // fn's own generics + its generic owner's); the resolver falls
  // back to these when a site carries no tvars (new Pair[B, A] in a
  // method body)
  struct {
    Sym *names;
    size_t n;
  } ambient;
} Ck;

// Drives the whole checking pipeline over the graph. sets/nsets carry
// --set overrides (may be NULL/0); set_err_out (may be NULL, >=256
// bytes) receives the first refusal message.
void check_program(Arena *ar, ModGraph *g, SetArg *sets, size_t nsets,
                   char *set_err_out);
void ck_instantiate(Ck *ck, Inst *inst);

#endif // SEM_H
