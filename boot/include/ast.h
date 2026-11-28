// ast.h — the AST node model (decided here, B0.2; grown by the parser
// waves only as the grammar requires — the 0.1.0 grammar is final).
//
// Span discipline: every node carries a Span — byte offsets into the
// file's normalized (\n-only) text (syntax §1). Nodes the compiler
// synthesizes carry SPAN_NONE and never reach user-facing
// diagnostics. The AST is not mutated after the parse; checker
// knowledge lives in the sem layer.
//
// Representation decisions (B0.2):
//   - type annotations parse straight into Ty (rho.h); named types
//     are TY_APP(name) — the checker binds TY_VAR/Self in context
//   - enum constructors are paths (`Shape.Circle`), so variant
//     constructors and patterns carry full segment lists; struct
//     literals are single-identifier types
//   - `?T` is Option[T] from the parse on
//   - the brace form of `use` expands at parse into one ND_USE per
//     item; `pub use` keeps its four-form shape
//   - strings carry (bytes, len) — never rely on NUL termination

#ifndef AST_H
#define AST_H

#include "rho.h"

// ---- operators (syntax §6.1; one set for binary and compound-assign)

typedef enum {
    OP_ADD, OP_SUB, OP_MUL, OP_DIV, OP_MOD,
    OP_SHL, OP_SHR,
    OP_LT, OP_LE, OP_GT, OP_GE, OP_EQ, OP_NE,
    OP_BITAND, OP_BITXOR, OP_BITOR,
    OP_AND, OP_OR,           // && / || — short-circuit
} BinOp;

typedef enum { UN_NEG, UN_NOT, UN_BITNOT } UnOp;

const char *binop_str(BinOp op);
const char *unop_str(UnOp op);

// ---- node kinds — declarations, statements, expressions, patterns

typedef enum {
    // declarations (syntax §4)
    ND_FN,          // u.fn
    ND_STRUCT,      // u.struct_
    ND_ENUM,        // u.enum_
    ND_TRAIT,       // u.trait_
    ND_IMPL,        // u.impl_
    ND_CONST,       // u.konst
    ND_STATIC,      // u.konst
    ND_EXTERN,      // u.konst
    ND_USE,         // u.use_
    ND_TEST,        // u.test_

    // statements (syntax §5) — blocks are also expressions
    ND_BLOCK,       // u.block
    ND_LET,         // u.let_
    ND_ASSIGN,      // u.assign
    ND_IF,          // u.if_
    ND_WHILE,       // u.loop_
    ND_LOOP,        // u.loop_
    ND_FOR,         // u.for_       (W.R6; the checker desugars to while)
    ND_UNSAFE,      // u.expr1      (W.R11: unsafe { body } — the
                    // intrinsics gate; the body is a block)
    ND_MATCH,       // u.match_
    ND_ARM,         // u.arm         (lives inside ND_MATCH)
    ND_RETURN,      // u.expr1
    ND_DEFER,       // u.expr1
    ND_BREAK,       // u.br (label + the carried value)
    ND_CONTINUE,    // u.br (label; no value)

    // expressions (syntax §6)
    ND_EXPR_STMT,   // u.expr1      (the `expr ;` discard)
    ND_INT,         // u.lit
    ND_FLOAT,       // u.lit
    ND_BOOL,        // u.lit
    ND_STRING,      // u.lit
    ND_PATH,        // u.path       (a, a.b — items and enum ctors)
    ND_CALL,        // u.call
    ND_METHOD,      // u.method     (x.m(args) and T.m(args))
    ND_FIELD,       // u.field
    ND_INDEX,       // u.index
    ND_SLICE,       // u.range      (s[a..b], open ends)
    ND_STRUCT_LIT,  // u.agg        (Pt { x: 1, ... })
    ND_VARIANT,     // u.agg        (Shape.Circle(r) | Rect(w: 7) | unit)
    ND_MAKE,        // u.make       (make([]T, n[, fill]))
    ND_SLICE_LIT,   // u.elems      ([a, b, c]; empty needs a consumer)
    ND_ARRAY_REP,   // u.arep       ([v; N] — the repeat fill; W.0.2.3c)
    ND_TUPLE,       // u.elems      ((a, b); the 1-tuple (a,) — W.0.2.3b)
    ND_TUP_IX,      // u.tup_ix     (t.0 — positional projection; W.0.2.3b)
    ND_WEAK_FROM,   // u.expr1      (weak.from(p))
    ND_WEAK_NONE,   //              (weak.none — the null view; W.weak cut 2a)
    ND_UNARY,       // u.unary
    ND_BINARY,      // u.binary
    ND_CLOSURE,     // u.fn
    ND_Q,           // u.expr1      (e?)
    ND_AS,          // u.as_
    ND_PANIC,       // u.expr1      (panic(e) — the divergence expression)

    // patterns (syntax §7)
    ND_PAT_WILD,    // —
    ND_PAT_BIND,    // u.name
    ND_PAT_LIT,     // u.expr1      (an ND_INT/ND_FLOAT/ND_BOOL/ND_STRING)
    ND_PAT_VARIANT, // u.pat_var
    ND_PAT_STRUCT,  // u.pat_struct
    ND_PAT_OR,      // u.elems
    ND_PAT_TUPLE,   // u.elems      ((a, b) — positional; W.0.2.3b)

    // W.0.4.0 §30: an associated type seat (u.fn — the name; in an
    // impl's pin list, u.fn.ret carries the pinned type; in a trait
    // declaration the pin is absent and ret is NULL)
    ND_TYPE_SEAT,
} NodeKind;

// ---- payloads

typedef struct Node Node;

typedef struct { Sym name; Sym *bounds; } GParam;   // [T : Eq, Hash]

typedef struct {
    Sym name;            // SYM_NONE for closures
    Sym owner;           // `fn Owner.name`: the owner; SYM_NONE otherwise
    GParam *gparams;
    GParam *wheres;      // A1 (0.4.0): the where clause's own seat —
                         // sugar; the check pass folds it into gparams
                         // after the trait-table split (syntax §4.1)
    Param *params;       // rho.h: name/ty/is_mut/variadic (bare self: ty NULL)
    Ty *ret;             // NULL = unit (the checker installs TY_UNIT)
    Node *body;          // ND_BLOCK
    bool short_closure;  // A7: `|x| e` — bare params adopt the
                         // consumer's fn type (zero-arg shorts carry
                         // the marker alone; a long `fn() { e }` is
                         // the unit-returning shape, never adopting)
} FnNode;

typedef struct {
    Sym name;
    GParam *gparams;
    Field *fields;       // rho.h: name/ty
} StructNode;

typedef struct {
    Sym name;
    u8 form;             // 0 unit, 1 tuple, 2 struct
    Ty **tuple_tys;      // form 1: positional payload types
    Field *fields;       // form 2: named payload fields
    Span span;           // the variant name token (0,0 = unstamped)
} VariantDef;

typedef struct {
    Sym name;
    GParam *gparams;
    VariantDef *variants;
} EnumNode;

typedef struct {
    Sym name;
    GParam *gparams;     // W.0.2.3i: the trait's own parameters
    Sym *supers;         // A1 (0.4.0): the declared supertrait set
                         // (nullary traits, acyclic — type-system §4)
    Node **members;      // ND_FN: body-less = signature, with body = default
} TraitNode;

typedef struct {
    GParam *gparams;     // the impl's own generics prefix
    GParam *wheres;      // A1 (0.4.0): the where clause on impls —
                         // two bounded parameters cannot share one
                         // bracket (the greedy fold), so the impl
                         // form carries the clause like a fn
    Node *trait_path;    // ND_PATH
    Ty **trait_targs;    // W.0.2.3i: the trait's own type args
    Sym target;          // impltype: ident ['[' ident, ... ']']
    Sym *targs;          // target bracket contents (fresh variable names)
    Node **methods;      // ND_FN
    bool derived;        // §25: a `derive Trait for T;` desugar — no
                        // members, the native default IS the body
} ImplNode;

typedef struct {
    Sym name;            // const/static/extern name
    Ty *ty;              // annotation; NULL = infer (const without `:`)
    Node *init;          // initializer; NULL for extern
    const char *ext_mod; // W.R10: two-segment extern's module string;
                         // NULL = one-segment (the inert 0.2.0 shape)
    bool ext_called;     // W.R10: a call site resolved here (the
                         // import row rides the call, not the decl —
                         // a declared-but-uncalled extern once
                         // imported with its raw declared type,
                         // which a strict host refuses at load)
} Konst;

typedef struct {
    Sym *segs;           // dotted segments (≥1)
    Sym as;              // SYM_NONE unless `as`
    bool star;           // `pub use sub.*;`
} UseNode;

typedef struct {
    const char *name;    // decoded test name bytes
    usize len;
    bool triple;         // triple-quoted source form (fmt replay —
                         // self's TestNode twin; the name is the
                         // one string a decl carries outside an
                         // expression node)
    Node *body;
} TestNode;

typedef struct {
    Node **stmts;
    Node *tail;          // optional tail expression — the block's value
} BlockNode;

typedef struct {
    bool is_mut;
    Sym name;            // SYM_NONE when a destructuring pattern heads
    Ty *ty;              // NULL = inferred
    Node *init;          // required (syntax §5)
    Node *pat;           // W.0.2.3b: the destructure head (ND_PAT_TUPLE)
                         // — an irrefutable tuple pattern; the named
                         // form above carries name != SYM_NONE
    Node *else_blk;      // A2: let-else — non-NULL marks the statement
                         // for the block splice (parse_block folds the
                         // rest into the matched arm; the refuted arm
                         // carries the divergence law's flag)
} LetNode;

typedef struct {
    Node *lhs;           // ND_PATH | ND_FIELD | ND_INDEX
    bool plain;          // `=` vs a compound operator
    BinOp op;            // meaningful when !plain
    Node *rhs;
} AssignNode;

typedef struct {
    Node *cond;
    Node *then_blk;      // ND_BLOCK
    Node *else_blk;      // ND_BLOCK | ND_IF; NULL = no else
} IfNode;

typedef struct {
    Sym label;           // SYM_NONE when unlabeled
    Node *cond;          // NULL for ND_LOOP
    Node *body;
    bool sigil;          // B3: the authored sigil form ('outer:) —
                         // the printer prints the authored label
                         // spelling back (§8); the interim unsigiled
                         // form rides false until the migration
    bool syn_while_let;  // B1: the loop is a `while let`'s parse-time
                         // desugar (`loop { match … }`) — the printer
                         // prints the authored form back (§8)
} LoopNode;

typedef struct {
    Sym label;           // SYM_NONE when unlabeled
    Sym var;             // the loop variable (an immutable per-iter copy)
                         // — with pat: the synthetic the pattern binds from
    Node *iter;          // range mode: the lo bound; slice mode: the sequence
    Node *hi;            // non-NULL = range mode (a..b)
    Node *body;
    bool sigil;          // B3: the authored sigil label form
    Node *pat;           // A3: the for-head pattern (NULL = the plain
                         // var form, unchanged); expands at the desugar
                         // into per-binder field-read lets
    bool closed;         // A5: the range `lo..=hi` (the guard <=)
} ForNode;

typedef struct {
    Node *scrutinee;
    Node **arms;         // ND_ARM
    bool syn_if_let;     // B1: the match is an `if let`'s parse-time
                         // desugar — the printer prints the authored
                         // form back (§8); an authored match never
                         // carries the bit
} MatchNode;

typedef struct {
    Node *pat;           // ND_PAT_OR spans the or-pattern
    Node *guard;         // NULL when absent
    Node *body;          // expression or ND_BLOCK — both legal everywhere
    bool let_else;       // A2: the arm is a let-else's synthesized
                         // refuted arm — its body must diverge (§17)
    Node *rng_lo;        // B1: the authored `lo..=hi` range pattern's
    Node *rng_hi;        // bounds — the desugar's binder and guard are
                         // machinery; the printer prints the authored
                         // form from these seats (§8; NULL when the
                         // arm's pattern is not a range)
    bool rng_pure;       // the range was the whole head (no authored
                         // `if` after it) — the guard is machinery
} ArmNode;

typedef struct {
    u64 ival;            // non-negative mathematical integer; `-` is unary
    double fval;
    const char *ftext;   // the float's verbatim source spelling (fmt
                         // replay, W.0.2.4b — NULL when synthesized);
                         // ints keep their spellings by token kind
    bool bval;
    const char *sval;    // decoded bytes (arena)
    usize slen;
    bool triple;         // verbatim triple-quoted source (fmt replay only)
    Sym isuff;           // CUT 11c: the literal's width suffix
                         // ("0usize"), SYM_NONE when bare
} LitNode;

typedef struct {
    Sym *segs;           // ≥1 segments
} PathNode;

typedef struct {
    Node *callee;
    Node **args;
    bool *arg_mut;       // per-argument `mut` markers
    Sym *arg_names;      // per-argument names (variant ctors only; SYM_NONE)
} CallNode;

typedef struct {
    Node *recv;          // ND_PATH for associated calls; checker resolves
    Sym name;
    Node **args;
    bool *arg_mut;
    Sym *arg_names;
} MethodNode;

typedef struct {
    Node *recv;
    Sym name;
} FieldNode;

typedef struct {
    Node *recv;
    Node *idx;
} IndexNode;

typedef struct {
    Node *recv;
    u32 idx;             // W.0.2.3b: t.<idx> — the positional projection
} TupIxNode;

typedef struct {
    Node *recv;
    Node *lo;            // NULL = open (..n)
    Node *hi;            // NULL = open (n..)
    bool closed;         // W.R19 A9: the closed bound `..=hi` — the
                         // +1 rides the emit with its wrap guard
                         // (usize::MAX must panic, not wrap empty)
} RangeNode;

typedef struct {
    Sym *segs;           // variant ctors: full path; struct lits: 1 segment
    Ty **targs;          // explicit generics (Pair[i32, i64] { ... })
    Sym *fnames;         // named form: field names (NULL in tuple form)
    Node **fvals;        // initializers / positional payload exprs
    Node *base;          // W.R19 B4: the record update's base —
                         // `S { ..old, x: 1 }` / `S { ..old }` (NULL
                         // when the literal lists every field)
} AggNode;

typedef struct {
    Ty *elem;            // []T
    Node *count;
    Node *fill;          // NULL = the zeroed (zero-safe-only) form
} MakeNode;

typedef struct {
    Node *val;           // the fill value, evaluated ONCE
    u32 n;               // the comptime arity (≥ 1)
} ArrayRepNode;                          // W.0.2.3c

typedef struct {
    Node *opnd;
    UnOp op;
} UnaryNode;

typedef struct {
    Node *l, *r;
    BinOp op;
} BinaryNode;

typedef struct {
    Node *expr;
    Ty *to;
} AsNode;

typedef struct {
    Sym *segs;           // full path (bare = 1 segment)
    u8 form;             // 0 unit, 1 tuple, 2 struct
    Node **pats;         // form 1: positional subpatterns
    Sym *fnames;         // form 2: field names
    Node **fpats;        // form 2: field subpatterns
} PatVariantNode;

typedef struct {
    Sym *segs;           // the struct's path (1 segment in practice)
    Sym *fnames;
    Node **fpats;
} PatStructNode;

struct Node {
    NodeKind kind;
    Span span;
    u32 end_line;         // fmt stamping (B2.3): 1-based line of the
                          // construct's last token; 0 = un-stamped
    bool pub;
    bool pmut;          // W.0.2.3b: a `mut` binder inside a let
                        // destructure pattern (let (mut a, b) = …);
                        // meaningful only on ND_PAT_BIND under a
                        // let's ND_PAT_TUPLE head
    bool no_bcheck;     // W.R5: the for desugar's own seq[i] access
                        // carries its proof (guard + snapshot +
                        // fixed-length slices)
    bool is_become;     // W.0.2.3i3: an ND_RETURN parsed from
                        // 'become' (§28.1) — the guaranteed tail
                        // call; checker laws + emission differ,
                        // every other walk treats it as the return
                        // it desugars into
    bool no_alloc;        // W.R3: this let's scalar aggregate is
                          // frame-slotted (every later use is a
                          // field read/store; the name is declared
                          // once fn-wide) — the emitter parks each
                          // field in its own temp
    bool repr_c;    // W.0.4.0 §31: ND_STRUCT parsed under
                    // '#[repr(C)]' — pins the FFI BOUNDARY shape
                    // (the field law + the no-header C layout);
                    // the in-rho representation is unchanged
    union {
        FnNode fn;
        StructNode struct_;
        EnumNode enum_;
        TraitNode trait_;
        ImplNode impl_;
        Konst konst;
        UseNode use_;
        TestNode test_;
        BlockNode block;
        LetNode let_;
        AssignNode assign;
        IfNode if_;
        LoopNode loop_;
        ForNode for_;
        MatchNode match_;
        ArmNode arm;
        Node *expr1;     // RETURN (NULL = bare), DEFER, EXPR_STMT, WEAK_FROM,
                         // Q, PANIC (the message expr), PAT_LIT
        struct {         // BREAK / CONTINUE — B3 (W.R19)
            Sym label;   // SYM_NONE = innermost
            Node *expr;  // the carried value (NULL = unit; `break v;`)
            bool sigil;  // the authored sigil form ('outer)
        } br;
        LitNode lit;
        PathNode path;
        CallNode call;
        MethodNode method;
        FieldNode field;
        IndexNode index;
        TupIxNode tup_ix; // TUP_IX (t.0)
        RangeNode range;
        AggNode agg;
        MakeNode make;
        ArrayRepNode arep; // ARRAY_REP ([v; N])
        Node **elems;    // SLICE_LIT elements, PAT_OR alternatives
        UnaryNode unary;
        BinaryNode binary;
        AsNode as_;
        PatVariantNode pat_var;
        PatStructNode pat_struct;
        Sym name;        // PAT_BIND binder
    } u;
};

Node *node_new(NodeKind kind, Span span);   // arena'd, zeroed

// True when the node can carry a value — expression kinds plus the
// control forms usable as expressions (blocks, if/match/loop/while).
bool node_is_expr(Node *n);

#endif // AST_H
