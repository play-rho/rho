// ast.h — abstract syntax tree of rho.
//
// One node struct per syntactic category (Expr, Stmt, Decl, Pattern).
// Every node carries its start span and an end span (one past the
// last token) — the formatter's comment law needs construct end
// lines. The checker annotates nodes in place: `ty` is the
// expression's type, `sem` the resolved entity (function, overload,
// variant, field …).

#ifndef AST_H
#define AST_H

#include "rho.h"
#include "lex.h"

// ---------------------------------------------------------------- types

typedef enum {
  TN_APP,   // name[args]: builtin, user type, or Option[T] (from ?T)
  TN_PTR,   // *T
  TN_SLICE, // []T
  TN_FN,    // fn(params) -> ret
  TN_DYN,   // dyn Trait
  TN_WEAK,  // weak[T]
} TypeKind;

typedef struct TypeNode {
  TypeKind k;
  Span span;
  Sym name;                    // TN_APP, TN_DYN
  struct TypeNode **args;      // TN_APP generic args
  size_t nargs;
  struct TypeNode *elem;       // TN_PTR / TN_SLICE
  struct TypeNode **params;    // TN_FN
  size_t nparams;
  struct TypeNode *ret;        // TN_FN (NULL = unit)
} TypeNode;

// ---------------------------------------------------------------- exprs

typedef enum {
  X_INT, X_FLOAT, X_BOOL, X_STRING,
  X_IDENT,       // name
  X_FIELD,       // base.name (module access, field, method base)
  X_CALL,        // callee(args)
  X_INDEX,       // base[index]
  X_SLICE,       // base[lo..hi] (either side optional)
  X_BIN,         // op l r
  X_UN,          // op e
  X_AS,          // e as T
  X_NEW,         // new T { fields } / *new T { fields }
  X_MAKE,        // make([]T, n)
  X_CLOSURE,     // fn (params) -> ret block
  X_Q,           // e?
  X_IF,          // cond ? then : else — expression form
  X_MATCH,       // match as expression
  X_ARRAY,       // [a, b, c] / []
  X_BLOCK,       // { … } in expression position (value = tail expression)
} ExprKind;

typedef enum {
  OP_ADD, OP_SUB, OP_MUL, OP_DIV, OP_MOD,
  OP_SHL, OP_SHR, OP_AND, OP_OR, OP_XOR,
  OP_LT, OP_GT, OP_LE, OP_GE, OP_EQ, OP_NE,
  OP_LAND, OP_LOR,
  OP_NEG, OP_NOT, OP_DEREF, OP_BNOT,
} OpKind;

typedef struct Expr Expr;
typedef struct Stmt Stmt;
typedef struct Pattern Pattern;
typedef struct Block Block;

typedef struct {
  Sym name;    // field name in new{...} / named call arg
  bool named;  // arg spelled `name:`
  bool mut;    // call-site `mut` marker
  Span span;
  Expr *val;
} CallArg;

typedef struct {
  Sym name;
  Expr *val;
} FieldInit;

typedef struct {
  Sym name;
  TypeNode *ty;   // NULL for a bare receiver (`self` / `mut self`)
  bool bare_self; // receiver without a type annotation
  bool is_mut;
  bool variadic;  // `...` after the type
  Span span;
} Param;

typedef struct Expr {
  ExprKind k;
  Span span, end;
  struct Ty_ *ty;   // checker: resolved type
  void *sem;        // checker: resolved entity
  union {
    struct { uint64_t v; bool oom; } lint;
    struct { double v; Sym text; } lfloat; // raw text for the fit law
    struct { bool v; } lbool;
    struct { Sym v; size_t len; bool raw; } lstr;
    struct { Sym name; } ident;
    struct { Expr *base; Sym name; } field;
    struct { Expr *callee; CallArg *args; size_t nargs; } call;
    struct { Expr *base; Expr *idx; } index;
    struct { Expr *base; Expr *lo, *hi; } slice;
    struct { OpKind op; Expr *l, *r; } bin;
    struct { OpKind op; Expr *e; } un;
    struct { Expr *e; TypeNode *to; } as_;
    struct { TypeNode *ty; FieldInit *fields; size_t nfields; bool deref; } new_;
    struct { TypeNode *elem; Expr *count; } make_;
    struct { Param *params; size_t nparams; TypeNode *ret; Block *body;
             struct Local **param_locals; } closure; // checker bindings
    struct { Expr *e; } q;
    struct { Expr *cond; Expr *then; Expr *els; } if_;
    struct { Expr *scrut; struct MatchArm *arms; size_t narms; } match;
    struct { Expr **items; size_t nitems; bool empty_with_type; } array;
    struct { Block *b; } block;
  } u;
} Expr;

// ---------------------------------------------------------------- patterns

typedef enum {
  P_LIT,     // literal (int/float/bool/string)
  P_BIND,    // ident binder
  P_WILD,    // _
  P_TUPLE,   // Path(p0, p1, …) — variant positional (also parens form)
  P_BRACED,  // Path { a, b: pat, … } — variant named / struct pattern
} PatKind;

typedef struct {
  Sym name;      // binder or field name
  Pattern *pat;  // NULL for bare binders
} PatField;

typedef struct PatAlt PatAlt;

struct Pattern {
  PatKind k;
  Span span;
  union {
    struct { Expr *lit; } lit;         // literal expr node (payload only)
    struct { Sym name; } bind;
    struct { Sym *segs; size_t nsegs; bool absolute; } path; // variant path
    struct { Sym *segs; size_t nsegs; Pattern **items; size_t nitems; } tuple;
    struct { Sym *segs; size_t nsegs; PatField *fields; size_t nfields; } braced;
  } u;
  struct Ty_ *ty; // checker: scrutinee-scrutinee payload type
  void *sem;      // checker: resolved variant / struct
};

// ---------------------------------------------------------------- statements

typedef enum {
  S_LET, S_ASSIGN, S_IF, S_WHILE, S_LOOP, S_MATCH, S_RETURN, S_DEFER,
  S_BREAK, S_CONTINUE, S_EXPR,
} StmtKind;

typedef struct MatchArm {
  Pattern **alts;     // or-pattern alternatives
  size_t nalts;
  Expr *guard;        // NULL when absent
  Block *body;        // block form (NULL when expr form)
  Expr *expr;         // expression form (NULL when block form)
  Span span, end;
} MatchArm;

struct Block {
  Stmt **stmts;
  size_t nstmts;
  Expr *tail;      // value of the block (fn body tail expression)
  Span span, end;
};

struct Stmt {
  StmtKind k;
  Span span, end;
  void *sem;
  union {
    struct { bool is_mut; Sym name; TypeNode *ty; Expr *init; } let_;
    struct { Expr *target; OpKind op; Expr *val; bool plain; } assign; // plain '=' or compound op=
    struct { Expr *cond; Block *then; Stmt *else_if; Block *else_block; int8_t fold; } if_; // else_if (chain) or else_block, never both; fold: comptime-known branch (1 then, -1 else), 0 unknown
    struct { Sym label; Expr *cond; Block *body; } while_;
    struct { Sym label; Block *body; } loop_;
    struct { Expr *scrut; MatchArm *arms; size_t narms; } match;
    struct { Expr *val; } ret;
    struct { bool is_assign; Expr *target; OpKind op; Expr *val; bool plain; } defer_; // plain form: val is the deferred expression
    struct { Sym label; } brk;
    struct { Sym label; } cont;
    struct { Expr *e; } expr;
  } u;
};

// ---------------------------------------------------------------- decls

typedef enum {
  D_FN, D_STRUCT, D_ENUM, D_TRAIT, D_IMPL, D_CONST, D_STATIC, D_EXTERN,
  D_USE, D_TEST,
} DeclKind;

typedef struct { Sym name; TypeNode *ty; Span span; } FieldDef;

typedef struct {
  Sym name;
  TypeNode **payload;   // tuple form
  size_t npayload;
  FieldDef *fields;     // struct form
  size_t nfields;
  Span span, end;
} VariantDef;

typedef struct {
  Sym name;
  Param *params;
  size_t nparams;
  TypeNode *ret;
  Span span, end;
} TraitSig;

typedef struct { Sym name; Sym *bounds; size_t nbounds; } Bound; // generic param + trait bounds

typedef struct {
  Sym item;
  Sym alias;
} UseItem;

typedef struct {
  Sym *segs; size_t nsegs; // dotted path (last = item for some forms)
  Sym alias;               // as-name (NULL when absent)
  UseItem *items;          // brace form
  size_t nitems;
  bool star;               // pub use sub.*;
} UsePath;

typedef struct Decl {
  DeclKind k;
  Span span, end;
  bool is_pub;
  Sym name;      // fn/struct/enum/trait/const/static/extern name
  Sym owner;     // method home: "Rect" in fn Rect.area (NULL otherwise)
  struct Module_ *mod; // owner module (loader fills)
  void *sem;     // checker: resolved entity
  union {
    struct {
      Bound **generics; size_t ngenerics;
      Param *params; size_t nparams;
      TypeNode *ret;
      Block *body;
      bool variadic;
    } fn;
    struct { Bound **generics; size_t ngenerics; FieldDef *fields; size_t nfields; } str;
    struct { Bound **generics; size_t ngenerics; VariantDef *variants; size_t nvariants; } enu;
    struct { TraitSig *sigs; size_t nsigs; } trait;
    struct { Sym trait; struct TypeNode *target; struct Decl **fns; size_t nfns; } impl_;
    struct { TypeNode *ty; Expr *init; } const_;
    struct { TypeNode *ty; Expr *init; } static_;
    struct { TypeNode *ty; } extern_;
    struct { UsePath path; } use_;
    struct { Sym name; Block *body; } test_;
  } u;
} Decl;

typedef struct Module_ {
  Sym name;          // module name (file stem)
  const char *path;  // filesystem path (or "<prelude>")
  const char *dir;   // containing directory (loader fills)
  SrcFile *file;
  Decl **decls;
  size_t ndecls;
  // Loader-filled use bindings, in declaration order:
  struct UseBinding_ *bindings;
  size_t nbindings;
  bool is_facade;    // module is a package's lib.rho
  bool is_prelude;   // the implicit prelude module
  struct Package_ *pkg; // owning package (NULL for loose files)
  void *sem;         // checker: symbol table
} Module;

typedef struct UseBinding_ {
  Decl *decl;           // the use declaration this resolves
  Module *target;       // bound module (facade for packages)
  Sym item;             // item name for item bindings
  bool is_item;         // final segment bound a public item
  Span span;            // for diagnostics
} UseBinding;

// A package: a directory behind a lib.rho facade.
typedef struct Package_ {
  const char *dir;      // directory path
  Module *facade;       // lib.rho module
} Package;

#endif // AST_H
