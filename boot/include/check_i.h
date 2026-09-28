// check_i.h — checker internals, shared across the check*.c units.

#ifndef CHECK_I_H
#define CHECK_I_H

#include "check.h"
#include "diag.h"

// ---- semantic annotations --------------------------------------------------
//
// The AST is never mutated; the checker's knowledge lives in a
// side-table keyed by node pointer. The emitter consumes it later.

typedef struct Sem {
    Ty *ty;             // the expression's type (TY_ERR when poisoned)
    bool diverges;      // the expression never yields (§17)
    // resolution targets (whichever apply):
    Node *fn;           // resolved callee (calls / associated / methods)
    Node *item;         // resolved module item (consts, variants, fields)
    Module *home;       // the item's home module
    Node *field;        // resolved field declaration (field access)
    VariantDef *variant;// resolved enum variant (patterns, ctors)
    Node *enum_decl;    // the owning enum of a resolved variant
    bool local;         // resolved to a local binding
    struct Local *loc;  // the local (locals + captures)
} Sem;

Sem *sem_of(Node *n);            // lazily zeroed
Sem *sem_set(Node *n, Ty *ty);

// ---- symbol tables -----------------------------------------------------------

typedef struct Overload {
    Node *fn;
    Module *home;
} Overload;

typedef struct TypeSym {
    Node *decl;         // ND_STRUCT | ND_ENUM | ND_TRAIT
    Module *home;
} TypeSym;

typedef struct FnSym {
    Overload *overs;    // same-name functions, home-diverse
} FnSym;

typedef struct ImplSym {
    Node *impl;         // ND_IMPL
    Module *home;
    Sym trait_name;
    TypeSym *target;    // resolved target type (when local)
} ImplSym;

typedef struct ModSyms {
    Map *types;         // name -> TypeSym*
    Map *fns;           // name -> FnSym*
    Map *consts;        // name -> Node* (const/static/extern)
    ImplSym *impls;     // trait impls + inherent impl blocks
} ModSyms;

// ---- the checker state ----------------------------------------------------------

typedef struct Local {
    Sym name;
    Ty *ty;
    bool is_mut;
    Node *let;          // ND_LET (NULL for params)
    struct Local *up;   // scope chain
} Local;

typedef struct CkFn {
    Node *fn;           // the function being checked
    Ty *ret;            // declared return (TY_UNIT when none)
    Local *locals;      // innermost-first chain
    Ty **tvars;         // the fn's own generic parameters as TY_VARs
    Sym *tvar_names;
    bool in_defer;      // defer bodies: no ?/return (checked later waves)
} CkFn;

struct Ck {
    ModGraph *g;
    Module *prelude;         // the loaded prelude module
    ModSyms *pre;            // prelude symbols
    ModSyms **symtab;        // parallel to g->modules
    Map *syms_by_mod;        // Module* -> ModSyms*
    CkFn *cur;               // function under check
    bool ok;
    // --set overrides ride B5.1
};

typedef struct Ck Ck;

// check.c — symbol tables, prelude, resolution
Sym decl_name(Node *d);
Ty *fn_type_of(Ck *c, Node *fn);
ModSyms *ck_syms_of(Ck *c, Module *m);
TypeSym *ck_lookup_type(Ck *c, Module *from, Sym name);   // module → root consts n/a → prelude
Sem *ck_resolve_path(Ck *c, Module *from, Sym *segs);      // qualified/unqualified value+type paths
Overload *ck_method_candidates(Ck *c, Module *from, Sym owner, Sym name, usize *n_out);

// check_expr.c / check_stmt.c — the body walk (later waves)
Ty *ck_expr(Ck *c, Node *e, Ty *want);   // want = consumer type or NULL
Ty *ck_block(Ck *c, Node *b, Ty *want);
bool ck_never_continues(Ck *c, Node *stmt);   // §17 definite-exit
bool ck_expr_diverges(Ck *c, Node *e);

// check2.c — traits, satisfaction, bounds (B4.4)

extern Ck *g_ck;   // the active checker (diagnostic helpers)

#endif // CHECK_I_H
