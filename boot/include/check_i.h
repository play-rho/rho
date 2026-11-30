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
    bool literal_consumer;   // a literal adapted to its consumer here
    char q_propagates;  // '?' channel: 'N' Option, 'E' Result
    Node *q_from;       // B1 (§12): the From[E] for F member a
                        // mismatched error converts through (NULL
                        // when the error propagates as-is)
    struct Local **captures;   // closure captures (outer bindings, in order)
    int comptime_live;         // comptime if: 1 live-then, -1 live-else, 0 n/a
    void *ck_val;              // comptime constant value (constfold)
    bool borrow_init;          // PERF P3 cut 1: the emitter's own mark —
                               // a let whose init is a field read of a
                               // local, whose uses are provably borrow
                               // seats, and whose field the fn never
                               // reassigns: the read's +1 and the
                               // binding's death -1 net zero, both skip
    // resolution targets (whichever apply):
    Node *fn;           // resolved callee (calls / associated / methods)
    Node *item;         // resolved module item (consts, variants, fields)
    Module *home;       // the item's home module
    Node *field;        // resolved field declaration (field access)
    Node *konst;        // a const/static declaration (module item)
    VariantDef *variant;// resolved enum variant (patterns, ctors)
    int intrinsic;      // W.R11: the resolved intrinsics.* call id
                        // (0 = not an intrinsic; the emitter reads it)
    Node *enum_decl;    // the owning enum of a resolved variant
    bool local;         // resolved to a local binding
    bool builtin_len;   // the len() builtin (a buffer operand)
    bool builtin_f64_sqrt;   // f64_sqrt(x) — the hardware root
    int atomic_op;      // W.0.2.3h h4 (§27-2): the Atomic slot's
                        // intrinsic ops — 1 new, 2 load, 3 store,
                        // 4 fetch_add, 5 fetch_sub, 6 cas (the
                        // emitter reads it; 0 = not one)
    bool builtin_hash;  // the default hash (Hash native satisfaction)
    bool builtin_clone; // x.clone() on the copy classes — scalars/
                        // strings (§26-6, W.0.4.0h row 4): the
                        // receiver's r-value read IS the copy
    bool builtin_weak_get;   // w.get() — the masked-death probe
    bool weak_peek;          // W.0.2.3h h4: this expression IS a
                             // weak.get() — its Some row carries a
                             // peek the consumer's keep owns (§9);
                             // match seats the keep, tag-only reads
                             // take none (the leak law's marker)
    bool builtin_as_slice;   // a.as_slice() — the array's dynamic view
    bool fn_value_call; // callee is a fn-typed value (table dispatch)
    struct Local *loc;  // the local (locals + captures)
} Sem;

Sem *sem_of(Node *n);            // lazily zeroed
Sem *sem_set(Node *n, Ty *ty);
bool ck_saw_float(void);   // W.R4: any float-typed value flowed
void ck_note_base_directive(void);   // defect 101: a {:x}-kin hole
bool ck_saw_base(void);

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
    Sym target_name;
    Node *trait_decl;   // resolved ND_TRAIT (identity key)
    TypeSym *target;    // resolved target type (when local)
} ImplSym;

typedef struct ModSyms {
    Map *types;         // name -> TypeSym*
    Map *fns;           // name -> FnSym*
    Map *consts;        // name -> Node* (const/static/extern)
    ImplSym *impls;     // trait impls + inherent impl blocks
} ModSyms;

// ---- the checker state ----------------------------------------------------------

typedef struct Local Local;

// B3 (W.R19): the loop stack under check — a break resolves to the
// innermost entry (or by label); `ty` fills from its first
// value-carrying break and binds every later one (the law: a loop's
// type is its break values' type; while/for are unit and refuse a
// value). Labels live on this stack, so a sibling's label or an
// enclosing fn's label (through a closure body, whose stack starts
// empty) refuses here — the old flat per-fn label set passed both.
typedef struct LoopCk {
    Sym label;          // SYM_NONE = unlabeled
    Ty *ty;             // NULL until a value-break sets it
    bool has_val;       // a value-break targets this loop
    bool has_unit;      // a bare break targets it (mixed order refuses)
    bool is_loop;       // ND_LOOP (false: while/for — unit targets)
} LoopCk;

typedef struct CkFn {
    Node *fn;           // the function being checked
    Ty *ret;            // declared return (TY_UNIT when none)
    Local *locals;      // innermost-first chain (scope_marker frames)
    LoopCk *loops;      // B3: the open loop stack (innermost last)
    struct Local **param_locals;   // per-param Local (emitter slot binding)
    Node *closure;      // the closure whose body is under check (captures)
    struct CkFn *parent;   // the frame this body was checked inside
                           // (nested closures chain their captures up)
    Ty **tvars;         // the fn's own generic parameters as TY_VARs
    Sym *tvar_names;
    Node **tail_stmts;  // W.0.2.3i3 (§28.1-5): the tail-position
                        // statements — where a 'become' may stand
    bool in_defer;
} CkFn;

// 11a-r2's nested-demand reach: one block-iteration frame on the
// checker's chain (Ck.oin_chain). blk is the block node itself —
// the exclusion child when the containing statement's pre-parts
// are scanned for prior mentions.
typedef struct OinFrame {
    Node *blk;
    Node **stmts;
    usize n, i;
} OinFrame;

// W.0.4.0 §31 (3a/3b): one repr(C) boundary layout row — the C shape
// of a checked #[repr(C)] struct decl (declaration order, natural
// alignment, NO rho_obj header — the copy is the payload alone).
// Keyed nominally like the layout tables (home path + "." + name).
// 3b grows the CROSSING seats: the per-field C declarator rows
// (the emitted header's typedef), the C-enum typedefs the fields
// reference (first-use order), and the SRET classification (the
// platform rule: an aggregate over the register count — 16 bytes,
// two eightbytes — passes by hidden pointer both directions)
typedef struct CFld {
    const char *name;    // the field's rho name
    u32 off;             // the field's C offset
    const char *cty;     // the C declarator's type text
    i64 row_n;           // 0 = scalar, N = a fixed row of cty
} CFld;

typedef struct CLayout {
    Node *decl;          // the struct declaration (repr_c true)
    const char *key;     // "home.path.name" — the nominal key law
    u32 *offs;           // per-field C offsets (payload bytes)
    u32 size;            // the payload stride (C size, tail-padded)
    u32 align;           // the max field alignment
    CFld *fields;        // per-field C declarator rows (3b)
    const char **enum_decls;   // the C-enum typedefs, first-use order
    bool sret;           // size > 16: the platform's hidden-pointer rule
} CLayout;

typedef struct DynPairRec {
    Node *trait;     // the resolved trait decl
    Ty *target;      // the concrete coerced type
} DynPairRec;

struct Ck {
    ModGraph *g;
    Module *prelude;         // the loaded prelude module
    ModSyms *pre;            // prelude symbols
    Map *syms_by_mod;        // Module* (decimal) -> ModSyms*
    Module *cur_mod;         // module whose decls are under check
    Module *alt_home;        // monomorphized clones: the generic's
                             // home module, consulted for names the
                             // instantiation site cannot see (the
                             // re-check runs at the site so caller
                             // types resolve)
    CkFn *cur;               // function under check
    Map *cmp_demand;         // B7.5: struct decl -> present; types the
                             // comparison layer must give engine steps
                             // (== payload graphs; hash receivers)
    Map *struct_insts;       // B7.5: decl-ptr key -> Ty** arg list per
                             // recorded generic-struct instance (the
                             // emitter's layout/walker/step registry)
    Map *slice_elems;        // B7.5: fmt(Ty*) -> Ty* for every managed
                             // element kind used in a slice (the
                             // emitter's per-kind slice walker family)
    Ty **slice_elem_list;    // the same in first-use order (walker ids
                             // are deterministic)
    DynPairRec **dyn_pair_list;
    Map *dyn_pairs;
    bool saw_shared;         // W.0.2.3h h4: a Shared[T] annotation
                             // reached the element law — the emitter
                             // reserves the one shared cell walker on
                             // it (a whole-program bool: one fn for
                             // every Shared[T], T-independent)
    bool in_decl_self;       // inside a trait member / impl method (Self legal)
    bool in_unsafe;          // W.R11: inside an unsafe { } block — the
                             // only place intrinsics.* resolve
    bool let_pat;            // W.0.2.3b: inside a destructuring let's
                             // pattern — the one place `mut` binders
                             // are legal (match arms refuse them)
    // W.0.2.4a: the current block's statement tail — an open
    // bare-literal let scans it for width demands (context-driven
    // inference). cur_blk/cur_blk_n name the array, cur_blk_i the
    // statement under check; NULL outside block iteration
    Node **cur_blk;
    usize cur_blk_n, cur_blk_i;
    // 11a-r2's nested-demand reach: the block frame chain beneath
    // cur_blk (the top frame mirrors it). Entry f names a block
    // iteration in progress; f.i is the index of the statement
    // under check, whose nested block became frame f+1. A demand
    // inside a nested block freezes an outer open let exactly as
    // a same-block one, blocked by any prior mention through the
    // whole chain. oin_depth is the live height (the array is a
    // high-water mark — a pop is a depth drop, never a pointer
    // restore: an in-place APUSH move would leave stale frames).
    // Cut at capture boundaries (ck_fn_body): a closure body
    // never freezes an outer binding — the capture copies at one
    // width.
    OinFrame *oin_chain;
    usize oin_depth;
    Node **oin_seen;   // W.0.2.4a: one shared visited buffer per
                       // check (cleared per scan) — the walk's
                       // totality guard
    bool in_oin;   // W.0.2.4a: a probe's nested check (method
                   // resolution, generic clones) never launches
                   // its own scan — the reentrancy guard
    u64 tvar_seq;  // the variable-identity counter (rung (3),
                   // pick (A)): the fresh-tvar name source at the
                   // inference seams — the values never reach
                   // output (the read-out wash), so any per-check
                   // sequence is behaviorally inert
    CLayout *clayouts;   // W.0.4.0 §31 (3a): one row per checked
                         // #[repr(C)] struct, in check order (the
                         // determinism law) — the boundary table
                         // the FFI lanes (3b) consume
    bool ok;
    // --set overrides ride B5.1
};

// W.R11: the intrinsic table ids (checker resolves, emitter emits;
// the ids are the contract between them and across compilers)
enum {
    INTR_NONE = 0,
    INTR_ALLOC, INTR_FREE, INTR_REALLOC,
    INTR_MEMCPY, INTR_MEMMOVE, INTR_MEMSET,
    INTR_SIZE_OF, INTR_ALIGN_OF,
    INTR_LOAD, INTR_STORE, INTR_PTR_ADD, INTR_REINTERPRET,
    INTR_MEM_SIZE, INTR_MEM_GROW, INTR_TABLE_SIZE,
    // W.0.2.3j (§19.1): the v128 minimal set — append-only (the
    // ids are the cross-compiler contract; self mirrors by number)
    INTR_V128_SPLAT_I32X4, INTR_V128_SPLAT_I64X2,
    INTR_V128_SPLAT_F32X4, INTR_V128_SPLAT_F64X2,
    INTR_V128_EXTRACT_I32X4, INTR_V128_EXTRACT_I64X2,
    INTR_V128_EXTRACT_F32X4, INTR_V128_EXTRACT_F64X2,
    INTR_V128_REPLACE_I32X4, INTR_V128_REPLACE_I64X2,
    INTR_V128_REPLACE_F32X4, INTR_V128_REPLACE_F64X2,
    INTR_V128_ADD_I32X4, INTR_V128_ADD_I64X2,
    INTR_V128_ADD_F32X4, INTR_V128_ADD_F64X2,
    INTR_V128_SUB_I32X4, INTR_V128_SUB_I64X2,
    INTR_V128_SUB_F32X4, INTR_V128_SUB_F64X2,
    INTR_V128_MUL_I32X4, INTR_V128_MUL_I64X2,
    INTR_V128_MUL_F32X4, INTR_V128_MUL_F64X2,
    INTR_V128_BITAND, INTR_V128_BITOR, INTR_V128_BITXOR,
    INTR_V128_LOAD, INTR_V128_STORE,
    // 9c-2 (§19.2): the native facts block — ids 56..58 are
    // RESERVED to intrinsics.native.{isa,os,page_size}. Boot is
    // the wasm-only toolchain and refuses the namespace by name
    // at check (no id ever resolves here); self assigns the same
    // numbers and folds them on its native roads
};

struct Local {
    Sym name;
    Ty *ty;
    bool is_mut;
    bool consumed;           // W.0.2.3i2: an Iterator operand moved into
                             // its for — reads after the loop refuse
                             // (§28.2-2); a store rebinds and clears it
    Node *let;
    bool open_lit;           // W.0.2.4a: a bare-literal initializer,
                             // no annotation — the binding may still
                             // freeze to a demanded width at a use site
    int scope_marker;        // 1 = block frame marker (not a binding)
    struct Local *up;
};

typedef struct Ck Ck;

// W.0.4.0 §31.4 (3b): the by-value repr(C) call-seat refusal
// (check_reprc.c — the §31 family's own TU, cut from check.c at
// the size law's demand; check_call.c's extern lane rides it)
void ck_repr_c_call_seat(Ck *c, Module *home, Sym fname, Ty *t);
void rewrite_seats(Ck *c, Node *tr, Ty *t);
void ck_repr_c_law(Ck *c, Node *d);
bool ck_c_lane_seat(Ck *c, Module *m, Ty *t);
void ck_repr_c_crossing(Ck *c, Module *m, Node *d, Ty *t);

// the intrinsics table's checker seats (check_intr.c, cut from
// check_call.c at the size law's demand — a pure move)
bool ck_is_intrinsic_call(Node *e);
Ty *ck_intrinsic(Ck *c, Node *e, Ty *want);

// the thread-spawn pre-pass's own TU (emit_spawn.c, cut from
// emit_stmt.c at the size law's demand)
bool fn_uses_thread_spawn(Node *fn);

// the comparability family's own TU (check_cmp.c, cut from
// check_expr.c at the size law's demand); the shared leaves stay
// in check_expr.c and dropped static here
bool ty_comparable(Ck *c, Ty *t, Node *at);
void record_cmp_refs(Ck *c, Ty *t);
bool slot_disables_default(Ty *t);

// W.0.2.4a: the open-binding freeze at demand sites (check_stmt.c).
// Tri-state: 0 frozen, 1 blocked (the ordinary refusal stands),
// 2 refused (the negated/fit law already spoke — suppress)
int oin_bin_freeze2(Ck *c, Node *l, Node *r, Ty *lt, Ty *rt);
int oin_try_freeze2(Ck *c, Node *e, Ty *want);

// check.c — symbol tables, prelude, resolution
Sym decl_name(Node *d);
Ty *fn_type_of(Ck *c, Node *fn);
ModSyms *ck_syms_of(Ck *c, Module *m);
TypeSym *ck_lookup_type(Ck *c, Module *from, Sym name);
TypeSym *ck_resolve_qualified_type(Ck *c, Node *at, Module *from, Sym qname, Ty *t);
TypeSym *ck_lookup_type_emit(Ck *c, Module *from, Sym name);   // module → root consts n/a → prelude
// §29 (W.0.3.0a): the field-visibility pair (check.c) — the
// package-scope predicate and the scope name for refusal texts
bool ck_field_visible(Ck *c, Module *home, bool is_pub);
const char *ck_field_pkg(Module *home);
Module *ck_home_of_decl(Ck *c, Node *decl);   // §29: a payload decl's home
bool ck_static_in_module(Ck *c, Module *home, Sym name);   // §5: the privacy refusal's seat
Sem *ck_resolve_path(Ck *c, Module *from, Sym *segs);      // qualified/unqualified value+type paths
Overload *ck_method_candidates(Ck *c, Module *from, Sym owner, Sym name, usize *n_out);

// check_expr.c / check_stmt.c — the body walk
Ty *ck_expr(Ck *c, Node *e, Ty *want);   // want = consumer type or NULL
Ty *ck_block(Ck *c, Node *b, Ty *want);
Ty *ck_call(Ck *c, Node *e, Ty *want);
Ty *ck_match(Ck *c, Node *e, Ty *want);
bool ck_never_continues(Ck *c, Node *stmt);   // §17 definite-exit
bool ck_zero_safe(Ck *c, Ty *t);              // spec §1.3
bool ck_q_channel_ok(Ck *c, Node *e, char kind, Ty *op);
void ck_fn_body(Ck *c, Node *fn, Ty **param_tys, Ty *ret, Param *params, bool inherit_locals);
void ck_assign_mut_law(Ck *c, Node *s);
void ck_recv_mut_law(Ck *c, Node *recv, Node *call, Node *fn);
bool ck_handle_ty(Ck *c, Ty *t);
void ck_note_capture(Ck *c, struct Local *loc, Span sp);
// note the capture when a resolved binding lives beyond the current
// closure frame (every READ site shares this: plain paths and
// call-position callees alike)
void ck_note_path_capture(Ck *c, struct Sem *r, struct Node *at);
Sem *try_variant_path(Ck *c, Node *e);        // enum-ctor path resolution
Sem *try_variant_method(Ck *c, Node *e);      // enum-ctor x.m(args) shape
Sem *try_bare_variant(Ck *c, Node *e, Sym name, Ty *want);   // bare ctor by consumer type
const char *prelude_variant_owner(Ck *c, Sym name);           // diag: which enum owns a bare name
const char *fn_display_name(Node *fn);
bool loop_has_break(Node *loop);
bool module_visible(Ck *c, Module *m);

// ---- the check_stmt split (2026-11-06): the cross-TU seats ------
// check_stmt.c (the statement/block walk) was cut into three
// siblings at pure seams — check_call.c (call resolution),
// check_pat.c (patterns/match/desugar), check_wr5.c (the
// W.R5/W.R3 tree passes + the oin freeze family). This block is
// the whole contract that crossed the cuts; the seats were
// static in the monolith and promote here.

// the guarded-loop recognition pair (check_wr5.c; ck_stmt reads
// the pair when it decides a For's indexing checks)
typedef struct {
    Sym ivar;       // the guarded index variable
    Sym base;       // the slice/string binding len() measured
    bool signed_form;   // W.R5 cut 3: `i < len(s) as <signed>` —
                        // the sign proof rides the block pass
    Sym snap;       // W.R5 cut 4: `while i < n` with n the
                    // snapshot `let n = len(s)` — the mark walk
                    // poisons its shadows too (id 0 = none)
    Local *iloc;    // W.R19 C1: the counter's RESOLVED binding —
                    // the mark walk compares identity, never the
                    // name (a shadow binder named alike — a match
                    // arm's payload — must never inherit the proof)
} GuardPair;

Local *push_local(Ck *c, Sym name, Ty *ty, bool is_mut, Node *let);
void bind_pattern(Ck *c, Node *p, Ty *t, Map *reuse);   // check_pat.c
Sym *binder_set(Node *p);
void check_binder_laws(Ck *c, Node *p);
bool pattern_is_irrefutable_tuple(Ck *c, Node *p);
void desugar_for(Node *n, bool iter_mode, Ty *lo_ann, Ty *hi_ann);
bool range_bound_is_literal(Node *e);
bool range_bound_is_bare_lit(Node *e);
bool guard_pair_of(Node *cond, GuardPair *out);         // check_wr5.c
void mark_guarded_stmts(Node *b, const GuardPair *pairs,
                        usize np, Sym **written);
bool oin_open_init(Node *init, bool *neg);
void wr5_const_width_pass(Node *b);
void wr5_signed_block_pass(Node *b);
void wr3_frame_slot_pass(Node *body, Param *params, usize nparams);
bool oin_try_freeze(Ck *c, Node *e, Ty *want);
bool oin_bin_freeze(Ck *c, Node *l, Node *r, Ty *lt, Ty *rt);

// constfold.c — comptime (B5.1)
bool ck_int_fits(Ty *t, u64 v, bool negated);
Ty *ty_of_int_suffix(Sym s);   // CUT 11c: the literal's width suffix -> Ty
void ck_fold_all(Ck *c);
bool ck_apply_set(Ck *c, const char *name, const char *value, Node **out);
bool ck_comptime_bool(Ck *c, Node *e, bool *val);
Ty *ck_const_ty(Node *k);
void check_annotation_pub(Ck *c, Node *at, Ty *t);
// D1's check cut, the front half (§32.1/§32.2): the dyn
// annotation's own laws — the operator-trait table, the trait
// resolution, the bracket pins, the object-safety walk; fires
// before the check-cut refusal in both walkers
void ck_dyn_laws_pub(Ck *c, Node *at, Ty *t);
// D1 §32.1: the annotation-driven pair coercion — true when the
// site is handled (coerced silently, or refused by name)
bool ck_dyn_coerce(Ck *c, Span at, Ty *ann, Ty *t);
Node *ck_find_dyn_impl_method(Ck *c, Module *from, Node *trait,
                              Ty *target, Node *member);
struct Local **ck_param_locals_of(Node *fn);

// check2.c — traits, satisfaction, bounds (B4.4)
typedef struct Subst { Sym name; Ty *to; } Subst;
Ty *ck_subst_ty(Ck *c, Ty *t, Subst *subs);
bool ck_satisfies(Ck *c, Node *trait, Ty *t, Module *from);
TypeSym *ck_lookup_type_raw(Ck *c, Module *from, Sym name);   // A6: no
Module *load_prelude(Ck *c);               // check.c: the embedded
                                            // prelude's module
void collect_module_syms(Ck *c, Module *m);   // check_norm.c: the
                                              // per-module symbol
                                              // tables (the graph
                                              // walk's first pass)
bool ck_trait_reaches(Ck *c, Node *from, Sym target, int depth);  // A1:
                                              // the super set walk
void ck_normalize_generics(Ck *c, Module *m); // A1: the split + the
                                              // where fold (post-
                                              // collect, pre-check)
                                                // alias chase (the
                                                // annotation seats
                                                // expand in place)
bool ck_tvar_has_bound(Ck *c, Sym name, Sym bound);   // §8 transitive,
                                                // closing over the A1
                                                // supertrait set
bool ck_ty_printable(Ck *c, Ty *t, Node *at);   // §16: the printable law
bool ck_ty_debuggable(Ck *c, Ty *t, Node *at);  // §16.1: the {:?} law (A8)
bool ck_hashable(Ck *c, Ty *t, Node *at);       // §15: the hash law
bool ck_default_eq_ok(Ck *c, Ty *t);            // pure: default == applies
bool ck_default_debug_ok(Ck *c, Ty *t);         // pure: §16.1 derive gate (A8)
bool ck_debug_derive_gate(Ck *c, Node *im, Node *decl);   // the derive's
                                                // named refusals
                                                // (generic target,
                                                // the hygiene law)
bool ck_debug_derivable(Ck *c, Node *decl);     // pure: the derive's
                                                // whole law — the
                                                // mint's precondition
Node *ck_mint_debug_method(Node *im, Node *decl);   // the derived

// B5 (W.R19): derive Clone and derive Default — the gates and the
// body mints (check_derive.c; the Debug lane's own shape)
bool ck_default_derive_ok(Ck *c, Node *decl, const char **bad);
Node *ck_mint_clone_method(Ck *c, Node *im, Node *decl);
Node *ck_mint_default_method(Ck *c, Node *im, Node *decl);
void ck_seat_derived_mints(Ck *c, Node *im, Node *trait, Module *m,
                           TypeSym *tts);
                                                // body (check_debug.c)
bool ck_impl_visible(Ck *c, Node *trait, Ty *t, Module *from);
Node *ck_from_method(Ck *c, Ty *ftarget, Ty *ferr, Module *from);   // B1:
                        // the ONE visible From[E] for F (§12)
Node *prelude_trait(Ck *c, const char *name);   // the prelude's own
                                                // trait decl (identity key)
Node *ck_impl_method(Ck *c, const char *trait, Ty *t, Module *from,
                     const char *mname);
void ck_record_struct_inst(Ck *c, Node *decl, Ty *inst);
// generic-struct instance records (check_expr.c)
typedef struct { Ty **args; } InstArgs;
typedef struct { InstArgs *items; } InstList;
InstList *ck_struct_insts_of(Ck *c, Node *decl);
void ck_record_slice_elem(Ck *c, Ty *elem);
Map *ck_slice_elems(Ck *c);      // fmt(Ty*) -> Ty*

// a folded comptime value (constfold), public shape for the emitter
typedef struct {
    int kind;          // 0 int, 1 float, 2 bool, 3 string
    u64 i;
    double f;
    bool b;
    const char *s;
    usize slen;
} CkCv;
bool ck_const_value(Node *decl, CkCv *out);
bool ck_default_hash_ok(Ck *c, Ty *t);          // pure: default hash applies
                                               // (locked list + disabling
                                               // slots + the Eq retire law)
void ck_check_trait_decl(Ck *c, Node *tr);
void ck_enum_cycles(Ck *c, Node *d);   // the no-direct-recursion law
void ck_check_impl_decl(Ck *c, Node *im, Module *home);
void ck_walk_pin_annotation(Ck *c, Node *pin, GParam *gps);   // 2b: a seat
                                               // pin's type walks as an
                                               // annotation (impl gparams
                                               // + Self; unknown names
                                               // name the seat)
// check_ann.c — the annotation family's module walk (the carve's
// one de-static'd entry; check_graph's annotation pass rides it)
void check_module_annotations(Ck *c, Module *m);
bool ck_impl_visible_hand(Ck *c, Node *trait, Ty *t, Module *from);
void ck_register_impl(Ck *c, Node *im, Module *home);
Subst *ck_tvar_subst(Ck *c, GParam *gps);
void ck_check_generic_fn(Ck *c, Node *fn);
bool ck_unify(Ty *param, Ty *arg, Subst **subs);
bool ck_verify_bounds(Ck *c, Node *fn, Subst *subs, Node *at);
void ck_reset_registry(void);
Ty **subst_targets(Ck *c, Node *fn, Subst *subs);
// the variable-identity seats (rung (3), pick (A)) — the
// inference seams' fresh-name tables and their read-outs
Sym ck_fresh_tvar(Ck *c);
void ck_fresh_subst(Ck *c, GParam *gps, Subst **ren, Subst **subs,
                    Subst **back);
Ty **subst_targets_fresh(Ck *c, GParam *gps, Subst *ren, Subst *subs,
                         Subst *back);
Ty *ck_subst_ty_fresh(Ck *c, Ty *t, Subst *ren, Subst *subs, Subst *back);
bool ck_verify_bounds_tgs(Ck *c, Node *fn, Ty **tgs, Node *at);
Ty *ck_subst_ret(Ck *c, Node *fn, Ty *ret, Node *at, Ty *want);
Node *ck_instantiate(Ck *c, Node *fn, Module *home, Ty **targs);
usize ck_inst_list(Node ***clones, Module ***ctxs, Module ***homes);
Node *ck_drop_method_of(Ck *c, Node *struct_decl, Module *home, Ty *inst);
void ck_drop_inst_for(Ck *c, Node *decl, Ty *inst);
bool ck_is_drop_method(Ck *c, Node *method);
void ck_check_drop_body(Ck *c, Node *method);

// the satisfaction set (check2.c) — the instantiation registry
// (check2_mono.c) consults it for existing impls; both TUs share
// the one registry
extern ImplSym **all_impls;
bool ck_trait_supers_contain(Ck *c, Node *trait, Sym bound, int depth);
Node *ck_impl_of_method(Node *method);   // the impl carrying a method

extern Ck *g_ck;   // the active checker (diagnostic helpers)

#endif // CHECK_I_H
