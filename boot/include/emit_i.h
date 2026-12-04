// emit_i.h — internals shared between emit.c (the scalar/struct core)
// and emit_enum.c (the enum layer, B7.2). Not for anything else.

#ifndef RHO_EMIT_I_H
#define RHO_EMIT_I_H

#include "wasm.h"
#include "check_i.h"
#include "ast.h"
#include "kernel.h"

typedef struct Frame {
    u8 kind;        // 0 block, 1 loop, 2 if
    Sym label;      // loops only; SYM_NONE = innermost
    u32 depth;      // frames open at entry (for labeled breaks)
    usize scope_base;   // scopes open at entry (break/continue unwind)
    u32 res_slot;   // B3: a value-loop's result slots (kind 1 only)
    Ty *res_ty;     // the break values' type (the loop's own type)
} Frame;

typedef struct ScopeEnt { Local *loc; u32 slot; Ty *ty; } ScopeEnt;
typedef struct Scope { ScopeEnt *ents; Node **defers; } Scope;

typedef struct Layout {
    Node *decl;         // the struct declaration
    Ty *inst;           // the instance (NULL for non-generic decls) —
                        // generic instances size and walk by their
                        // substituted field types
    Ty **ftys;          // per-field types (substituted when inst)
    u32 *offs;          // per-field byte offsets (data at +K_HDR_BYTES)
    u32 size;           // total block bytes
    u32 walker;         // walker id (0 = no rc fields)
    Node *drop_fn;      // §24: the Drop impl's method (NULL = none)
                        // — the walker calls it before the releases
} Layout;

#define EM_NO_RES 0xFFFFFFFFu   // emit_block_res: tail stays on the stack

// W.R3: an active frame-slot binding — a let whose scalar
// aggregate never allocates; each field parks in its own temp
typedef struct FrameSlot {
    Sym name;
    Node *decl;        // the struct decl
    u32 temps[8];      // per-field temp slots (decl field order)
    usize nfields;
} FrameSlot;

typedef struct Em {
    ModGraph *g;
    WModule *m;
    Module *cur_mod;    // the module whose decls are being emitted
    Map *fn_idx;        // Node* -> u32 index
    Map *anchors;       // prelude fns desugared at call sites (printf family)
    Map *layouts;       // struct decl Node* -> Layout
    Map *elayouts;      // enum instance ty_fmt -> ELayout (emit_enum.c)
    Map *elayouts_inflight;   // recursion guard: layout under construction
    Map *closure_idx;   // closure Node* -> table slot + 1 (emit_fn.c)
    Map *closure_walker;// managed-capture closure Node* -> walker id
    Map *closure_fnidx; // closure Node* -> its wasm fn idx + 1
    Node **closures;    // pre-scan order (the table slot order)
    Map *fnref_slot;    // fn Node* -> table slot + 1 (a named fn
                        // referenced in VALUE position — defect 18)
    Map *fnref_fnidx;   // fn Node* -> its trampoline's idx + 1
    Node **fnrefs;      // pre-scan order (first-reference order)
    usize nfnrefs;
    Node *cur_closure;  // the closure whose body is being emitted
    Node *cur_fn;       // the function being emitted (TCO detection)
    u32 slicebuf_walker;    // the []string rest-buffer walker id
    bool need_slicebuf_walker;
    u32 thr_spawn_import;   // W.0.2.3h h4 (§27-6): the wasi
                            // thread-spawn import's index + 1 (0 =
                            // absent — the plain profile or an
                            // unused anchor)
    bool thr_spawn_used;    // a thread_spawn call site exists: the
                            // entry fn + export ride it
    u32 shared_walker;   // W.0.2.3h h4: the Shared[T] cell's walker
                         // id (0 = none; one fn for every Shared[T]
                         // — the shape is T-independent)
    usize nclosures;
    usize nclosure_walkers;
    Layout **walkers;   // walker-id order (id 1..n)
    Node **cmp_decls;   // comparison-step structs (B7.5, emit_eq.c)
    Module **cmp_homes; // their home modules
    Ty **cmp_insts;     // their instances (NULL = the decl itself)
    Map *static_globals;     // static decl ptr -> first global idx
    Map *slice_walker_ids;   // managed elem fmt -> walker table id
    u32 nslice_walkers;      // the family size (base math)
    bool has_dyn_pair_walker;   // D1 §32.1: ONE pair walker serves
    u32 dyn_pair_walker;        // every (trait, target) row — the
                                // obj field's release self-dispatches
    Map *dyn_pair_fn_slots;
    u32 ndyn_pair_fns;
    Map *eq_step_of;    // struct decl -> table id (emit_eq.c)
    Map *hash_step_of;
    usize n_cmp_steps;
    Scope *scopes;      // lexical scope stack (rc cleanups + defers)
    usize nscopes;
    FrameSlot *fs;      // W.R3: active frame-slot bindings
    usize nfs;          // (mark/restored at block boundaries)
    Map *pool_by_key;   // bytes+len -> offset
    WData *pool_segs;   // one segment per pooled string
    usize pool_top;
    u32 pool_base;      // W.0.2.3g: dynamic — past the vtable records
    u32 nkernel;
    // current function
    WInstr *code;
    ValType *locals;
    Map *slots;         // Local* -> slot base
    u32 nlocals_alloc;
    Frame frames[64];
    u32 nframes;
    bool bad;
} Em;

// ---- instructions (emit.c) --------------------------------------------------------

void e(Em *em, WOp op, u64 imm);
void ebt(Em *em, WOp op, ValType bt);
void ebtv(Em *em, WOp op);               // void-block control instruction
void ef(Em *em, WOp op, double v);

// ---- frames & scopes (emit.c) -----------------------------------------------------

void frame_open(Em *em, u8 kind, Sym label);
void frame_close(Em *em);
void scope_push(Em *em);
void scope_track(Em *em, Local *loc, u32 slot, bool rc);
void scope_defer(Em *em, Node *d);
void emit_cleanup(Em *em, usize down_to);

// ---- slots (emit.c / emit_enum.c) -------------------------------------------------

ValType lane_of(Ty *t);                  // emit.c
bool ty_is_pair(Ty *t);                  // emit.c
bool ty_is_rc(Em *em, Ty *t);            // emit.c: a struct reference
u32 new_slot(Em *em, Ty *t);             // emit.c
u32 slot_of(Em *em, Local *loc);         // emit.c

// enum-aware slot count: pairs 2, an enum instance its uniform slot
// count, scalars 1 (emit_enum.c)
int slots_of_ty(Em *em, Ty *t);
// the value lanes a ty occupies on the stack/locals (emit_enum.c);
// the array is arena-owned, *n its length
ValType *lanes_of_ty(Em *em, Ty *t, u32 *n);
// multi-slot lane-typed temp sized for t (emit_enum.c)
u32 new_slots_for(Em *em, Ty *t);
// store a type's pending stack slots into base..base+n-1 (top first)
void emit_store_local(Em *em, u32 base, Ty *ty);

// ---- walk (emit.c) ----------------------------------------------------------------

void emit_expr(Em *em, Node *n);
void emit_stmt(Em *em, Node *n);
// PERF I4: the field-read/temp-death elision seat. Emits a field
// read; FR_* says what the caller owes the stack-top value (its own
// death seat keeps or skips). FR_NOT_FIELD emitted nothing.
enum { FR_NOT_FIELD = 0, FR_NO_KEEP = 1, FR_KEPT = 2 };
int emit_field_read(Em *em, Node *n, bool want_no_keep);
// PERF P8 lever 1 cut 3: the receiver-borrow pair's shared seats —
// the pair-1 predicate (a plain single-segment non-captured rc
// local receiver) and its borrow-shaped read. The field read
// (emit.c) and the field store (emit_assign.c) both ride them: the
// receiver's keep and the store tail's release net zero, so both
// halves skip under one answer.
bool emit_recv_borrow_elidable(Em *em, Node *recv, Sem *rs);
void emit_recv_borrow_read(Em *em, Sem *rs);
// emit_block with an optional result target: res != EM_NO_RES parks
// the block's tail value into the res slots before the scope cleanup
void emit_block_res(Em *em, Node *b, u32 res, Ty *res_ty);
FrameSlot *fs_active(Em *em, Sym name);   // W.R3: innermost frame-slot binding

// ---- the string pool (emit.c) -----------------------------------------------------

u32 pool_add(Em *em, const char *bytes, usize len);
ValType *payload_lanes(Em *em, Ty *t, u32 *n);   // B3: _start's
                                    // protocol arm sizes its rows

// ---- shared low-level (emit.c) ------------------------------------------------------

void emit_panic(Em *em, const char *msg);
const char *ptr_key(void *p);
void emit_narrow_wrap(Em *em, Ty *t);   // narrow-lane wrap (int law)

// ---- the string/slice layer (emit_str.c) --------------------------------------------

bool ty_is_buf(Ty *t);                  // string or []T
void emit_value_release(Em *em, Ty *t, u32 slot);
// the death-tail-fold entry (P8 lever 1, stage 2): fold=true from
// the enumerated slot-death seats only — emit_cleanup (scope
// deaths, param deaths, the fn-exit unwind) and the binding
// overwrite; fold=false keeps the mid-expression pair tails and
// the match scrutinee whole
void emit_value_release_f(Em *em, Ty *t, u32 slot, bool fold);
// the assign family (emit_assign.c — the file-size cut's seat):
// the ND_ASSIGN case's body and the target lowerer
void emit_assign_stmt(Em *em, Node *n);
void emit_assign_target(Em *em, Node *lhs);
// PERF P3 cut 1: the let-bound borrow-pair elision's predicate —
// `let x = self.f;` with every use in the borrow set and the field
// never reassigned in this fn (the emitter's own syntactic proof;
// see emit.c beside the walker)
bool borrow_pair_elidable(Em *em, Node *let);
void emit_discard_value(Em *em, Ty *t); // a stack-top value dies
void emit_block_void(Em *em, Node *b); // a block in statement position
// the make/slice-literal family's own TU (emit_make.c, cut from
// emit_str.c at the size law's demand); the shared emit leaves
// stay in emit_str.c
void emit_stamp_slice_walker(Em *em, u32 d, Ty *el);
u32 elem_width(Em *em, Ty *t);
WOp elem_store(Ty *el);
void emit_elem_addr(Em *em, u32 base, u32 idx, u32 scale);

void emit_index(Em *em, Node *n);
void emit_slice(Em *em, Node *n);
void emit_make(Em *em, Node *n);
void emit_slice_lit(Em *em, Node *n);
void emit_pair_eq(Em *em, Node *n, bool ne);
void emit_concat(Em *em, Node *n);
void emit_format(Em *em, Node *call);
void emit_release_fast(Em *em);
// the counted-buffer release's fast path INLINE at the site (the P8
// lever 1 death-tail fold, stage 2): the pool guard, the header
// shift and the decrement are the site's own instructions; only the
// last count calls k.release_dead. Consumes the data pointer from
// the stack exactly like the k.srelease call it replaces.
void emit_srelease_fast(Em *em);

// The shared format walk (F1.5): scan the literal, render every
// placeholder (bare or directed) into the caller's string-builder
// slot — literal runs through the pool, values through the sprint
// family and to_str, directives through the pad/zfill tails.
// printf/eprintf (one fd_write, then the builder retires) and
// format (the builder IS the value) both ride it.
void emit_fmt_walk(Em *em, Node **args, usize nargs, u32 sb);

// ---- the fn-value layer (emit_fn.c) -------------------------------------------------

void emit_closure_fn(Em *em, Node *closure);
void emit_closure_walker(Em *em, Node *closure);
void emit_closure_value(Em *em, Node *n);
void emit_fn_value_call(Em *em, Node *n);
u32 emit_closure_slot(Em *em, Node *closure);
void emit_closure_prescan(Em *em);
void emit_all_closures(Em *em);
void emit_closure_scan_into(Em *em, Node *fn);
// a named fn referenced as a VALUE (defect 18): one forwarding
// trampoline per referenced fn, table slots after the closures
bool emit_fn_is_valueable(Em *em, Node *fn);
u32 emit_fnref_slot(Em *em, Node *fn);
void emit_all_fnrefs(Em *em);
void emit_slicebuf_walker(Em *em);
// W.0.2.3h h4: the 0xFE family's one-instruction push (the spawn
// handshake's own seat)
void atomic(Em *em, u64 subop, u32 off);
// the concurrency + intrinsics family (emit_conc.c — the carve's
// cross-file seats; everything else in the family stays local)
void emit_intrinsic(Em *em, Node *n, int id);
void emit_atomic(Em *em, Node *n, Sem *s, Ty *t);
void emit_shared(Em *em, Node *n, Sem *s, Ty *t);
void emit_atomic_rmw_or64(Em *em);
void emit_thread_spawn(Em *em, Node *n);
void emit_thread_join(Em *em, Node *n);
// the deduping signature-type seat (W.0.2.3h h4: the spawn entry
// reuses it — an identical shape must share the index)
u32 sig_type_idx(Em *em, ValType *ps, usize np, ValType *rs,
                 usize nr);
// W.0.2.3h h4: the Shared[T] cell's walker fn — one plain release
// of the wrapped reference at +16 (the wrapped object is ordinary)
void emit_shared_walker(Em *em);
void emit_dyn_pair_walker(Em *em);
// `val` is the concrete value node (the let's init at the binding
// seat, the argument node at the call seat)
void emit_dyn_pair_materialize(Em *em, Node *n, Node *val,
                               Node *trait, Ty *target);
void emit_dyn_dispatch(Em *em, Node *n, Ty *dt);
// W.0.2.3h h4 (§27-1): the counting-callee pickers — a Shared[T]
// cell rides the atomic twins (k.atain/k.atrelease), every other
// managed kind the plain pair (spec §1.4's shared amendment)
u32 k_keep_of(Ty *t);
u32 k_drop_of(Ty *t);
void emit_slice_elem_walker(Em *em, Ty *el);
void emit_pack_variadic(Em *em, Node *call, usize from, Ty *elem);
bool emit_capture_info(Em *em, Local *loc, u32 *off, u32 *idx);
void emit_capture_read(Em *em, Local *loc, u32 off);
void emit_append_stmt(Em *em, Local *loc, Node *tail);
void emit_index_store(Em *em, Node *lhs, Node *rhs);
void emit_index_store_target(Em *em, Node *lhs);

// ---- the enum layer (emit_enum.c) -------------------------------------------------
//
// Enum values are uniform slot rows [tag: i32, payload slots...] in
// the widest variant's shape; 8-byte payloads widen their slot's lane
// (i64 preferred over f64, i32 over f32 — the losing kind bit-parks
// via reinterpret, which is exact in both directions). Payloads this
// wave: scalars, pairs (borrowed), nested enums. Struct-ref payloads
// need walkers + Eq dispatch — B7.5.

Node *enum_decl_of(Em *em, Ty *t);       // TY_APP resolving to an ND_ENUM
bool ty_is_enum_inst(Em *em, Ty *t);     // enum_decl_of(t) != NULL

void emit_variant_ctor(Em *em, Node *n, Sem *vs);   // Shape.Circle(r)
void emit_unit_variant(Em *em, Sem *vs);            // Shape.Dot value
void emit_match(Em *em, Node *n, bool want_value);
void emit_q(Em *em, Node *n);                       // e? propagation
void emit_enum_eq(Em *em, Node *n, bool ne);        // == / != slotwise
bool emit_enum_as_tag(Em *em, Node *n);             // enum as i32 (tag)
void emit_tuple_lit(Em *em, Node *n);               // W.0.2.3b: (a, b)
void emit_tuple_ix(Em *em, Node *n);                // W.0.2.3b: t.0
void emit_tuple_eq(Em *em, Node *n, bool ne);       // W.0.2.3b: == elementwise
void emit_array_eq(Em *em, Node *n, bool ne);       // W.0.2.3c: == positionwise
void emit_array_lit(Em *em, Node *n);               // W.0.2.3c: the list literal
void emit_array_rep(Em *em, Node *n);               // W.0.2.3c: [v; N]
void emit_array_ix(Em *em, Node *n);                // W.0.2.3c: a[k] read
void emit_array_ix_store(Em *em, Node *lhs, Node *rhs);  // W.0.2.3c
void emit_as_slice(Em *em, Node *n);                // W.0.2.3c: the dynamic view
void emit_tuple_span_eq(Em *em, Ty *t, u32 a0, u32 b0,
                        ValType *lanes);             // parked-row tuple ==

Layout *layout_of(Em *em, Node *decl, Module *home, Ty *inst);

// ---- the comparison layer (emit_eq.c) ----------------------------------------------

void emit_cmp_prescan(Em *em);        // the step set, deterministic order
void emit_cmp_assign_ids(Em *em, u32 base);   // table ids after the base
void emit_cmp_steps(Em *em);          // the eq then hash step fns
void emit_struct_eq(Em *em, Node *n, bool ne); // == on struct references
bool struct_is_scalar_only(Em *em, Ty *t);     // inline-comparable
void emit_enum_span_eq(Em *em, Ty *inst, u32 a0, u32 b0,
                       ValType *lanes);        // tag-dispatched enum ==
void emit_struct_refs_eq(Em *em, Node *decl, u32 ra, u32 rb,
                        Ty *inst);
void emit_builtin_hash(Em *em, Node *n);       // x.hash() by receiver

// emit_enum.c — comparison accessors over the enum layout
ValType *enum_lanes(Em *em, Ty *inst, u32 *n);
ValType *enum_row_lanes(Em *em, Ty *inst, usize vi, u32 *n);
Ty **enum_row_tys(Em *em, Ty *inst, usize vi);
u32 enum_variant_count(Em *em, Ty *inst);
u32 enum_row_nfields(Em *em, Ty *inst, usize vi);
// the S1.3 conversion (CUT 1): the tag-dispatched ref walk over an
// enum row's managed payload lanes — copies retain, deaths release
bool enum_has_managed(Em *em, Ty *inst);   // a managed-payload enum
bool ty_is_managed_enum(Em *em, Ty *t);     // the conversion seat guard
void emit_enum_ref_walk(Em *em, Ty *inst, u32 base, bool retain);
// the walk's death-tail-fold entry (P8 lever 1, stage 2): fold=true
// from the slot-death seats — the walk's release lanes emit the
// inline fast bodies; fold=false keeps every whole call
void emit_enum_ref_walk_f(Em *em, Ty *inst, u32 base, bool retain,
                          bool fold);
void emit_enum_ref_walk_mem(Em *em, Ty *inst, bool retain);  // addr on stack
// the inline-aggregate conversion (the spec's law-6 revisit): the
// tag-less twin — a tuple/array row's managed elements retain on
// copy, release at death
bool ty_agg_managed(Em *em, Ty *t);    // the aggregate seat guard
void emit_agg_ref_walk(Em *em, Ty *t, u32 base, bool retain); // row in slots
void emit_agg_ref_walk_f(Em *em, Ty *t, u32 base, bool retain,
                         bool fold);   // the fold-flag twin
void emit_agg_ref_walk_mem(Em *em, Ty *t, u32 bo, bool retain); // addr+byteoff
bool agg_elem_managed(Em *em, Ty *et); // one element's classification
void agg_lane_walk(Em *em, Ty *et, u32 at, bool retain); // one element's walk
void emit_slot_load_conv(Em *em, u32 slot, ValType have, ValType want);
void emit_lane_conv(Em *em, ValType from, ValType to);
void emit_row_store(Em *em, u32 p, u32 off, u32 v, Ty *ft);
u32 slice_walker_of(Em *em, Ty *el);
void emit_static_read(Em *em, Node *n, Sem *s);
int emit_lane_bytes(ValType v);
// W.0.2.5b: shared with emit_enum.c's struct-pattern arm (the
// field rows load from the referenced object by byte offset)
u32 row_byte_offset(ValType *lanes, u32 n, u32 k);
WOp row_load_op(ValType lane);
u32 elem_width(Em *em, Ty *t);   // emit_str.c: a slice cell's byte width

// emit_stmt.c (the emit.c split): shared helpers the statement layer
// calls across the file boundary (pure moves from emit.c)
u32 break_depth(Em *em, Sym label);
u32 continue_depth(Em *em, Sym label);
Frame *target_frame(Em *em, Sym label);
u32 field_index(Node *decl, Field *f);
WOp bin_wop(BinOp op, ValType lane, bool uns);
u32 ty_int_bits(Ty *t);
bool ty_is_unsigned(Ty *t);
bool emit_static_global(Em *em, Node *d, Module *home);
void emit_while(Em *em, Node *n);
void emit_loop(Em *em, Node *n);
void emit_divmod_uns(Em *em, Node *n, BinOp op, ValType lane);
void emit_divmod(Em *em, Node *n, BinOp op, ValType lane);

#define POOL_BASE (em->pool_base)   // W.0.2.3g: past the vtable records

#endif
