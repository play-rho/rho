// emit_i.h — shared emitter context (emit.c owns the scalar core,
// emit2.c grows aggregates/rc, later waves extend).

#ifndef EMIT_I_H
#define EMIT_I_H

#include "emit.h"
#include "check_i.h"

typedef struct FnCtx {
  FnSym *fn;
  WFunc *wf;
  Map local_idx; // Local* -> (void*)(uintptr_t)(idx+1)
} FnCtx;

// one live lexical block: its owned bindings (released LIFO at
// exit) and its deferred actions (run LIFO before the releases)
typedef struct BlockFrame {
  Local **owned;
  size_t nowned;
  struct Stmt **defers;
  size_t ndefers;
  bool is_loop_body; // break/continue unwind through it, inclusive
} BlockFrame;

typedef struct EmCtx {
  Arena *ar;
  ModGraph *g;
  WModule *m;
  Kfns k;
  Map fn_of; // FnSym* -> WFunc*
  FnCtx cur;
  Local **cur_block_owned; // bindings owned by the block being emitted
  size_t cur_block_nowned;
  BlockFrame *bframes; // live block stack (innermost last)
  size_t nbframes;
  // live loops, innermost last: wasm-context anchor, optional name,
  // and the block-frame count just inside the loop body frame
  struct LoopInfo {
    uint32_t ctrl;
    Sym label;
    size_t body_frame; // nbframes AFTER the body frame pushed
  } *loops;
  size_t nloops;
  int32_t tco_anchor; // wasm-context count at the TCO loop (or -1)
} EmCtx;

extern EmCtx E;

void em_err(Span at, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));

ValType lane_of(Ty *t);
bool em_is_signed(Ty *t);
int em_width_bits(Ty *t);

uint32_t local_of(Local *l);   // emit.c
uint32_t em_temp(Ty *t);       // emit.c (lane temp)
Ck *em_ck(void);              // emit2.c (the emitter-side checker)
extern uint32_t g_vtbase;    // emit5.c (pooled vtable blob base)
void push_str_lit(const char *s, size_t n); // emit.c
void mask_to_width(Ty *t);     // emit.c
void sext_to_width(Ty *t);     // emit.c
void emit_expr(Expr *e);       // dispatches into waves
void emit_const_value(void *cv, Ty *t); // emit.c
uint32_t em_stage(Expr *e);    // emit.c: stage into temp, returns idx

// emit3.c: enum + match + ? waves
void emit_enum_ctor(Expr *e);
void emit_enum_as_tag(Expr *e);
void emit_match_stmt(Stmt *s);
void emit_match_expr(Expr *e);
void emit_q(Expr *e);
void emit_eq_default(Expr *e); // slotwise/content == for structs, enums, strings
size_t em_variant_tag(VariantDef *v, Decl *ed);
Ty *em_field_type(Ty *agg, size_t fi); // resolved field type (emit2.c)

// emit2.c: aggregate + rc waves
void emit_expr_agg(Expr *e);
void emit_stmt_chain_agg(Stmt *s);
bool agg_is_aggregate(Ty *t);
size_t agg_slot_count(Ty *t);
ValType agg_slot_lane(Ty *t, size_t slot);
size_t agg_payload_size(Ty *t);
size_t agg_lane_off(Ty *agg, size_t fi, size_t k);
size_t em_slot_off(Ty *ft, size_t k);
void em_emit_block(Block *b);
void em_retain_local(Local *l);
void em_release_local(Local *l);
bool ty_has_managed(Ty *t);
void em_emit_stmt(Stmt *s);
uint32_t em_struct_local(Local *l); // slot-block local base
void em_keep_local(Ty *t, uint32_t v, bool retain);
void em_retain_value_slots(Ty *t, uint32_t base);
void em_release_value_slots(Ty *t, uint32_t base);
void em_store_field_staged(Ty *ft, uint32_t a, Ty *agg, size_t fi);
uint32_t em_load_field_staged(Ty *ft, uint32_t a, Ty *agg, size_t fi);
uint32_t em_drop_walker(Ty *t);
void em_finalize_drop_dispatch(Kfns *k);
WFunc *em_release_fn(void); // $w_release (ptr-header blocks)
WFunc *em_retain_fn(void);
void emit_arg_kept_pub(Expr *v); // emit + keep for a call

// emit5.c: closures
void emit_closure(Expr *e);
void emit_indirect_call(Expr *e);
void em_finalize_closures(void);
extern Local **E_cur_caps_pub;
extern size_t E_ncur_caps_pub;

// emit4.c: slices & strings
void emit_expr_slice(Expr *e);
void emit_stmt_slice(Stmt *s);
size_t em_elem_size(Ty *t);
size_t em_lane_bytes(ValType l);
uint32_t em_stage_elem_staged(Ty *et); // stage the stack value
void em_store_elem_staged(Ty *et, uint32_t a, uint32_t base);

// emit.c: scope-exit exactness
void em_block_own(Local *l); // register a binding on the live block
void em_unwind_return(void); // defers + releases + params, LIFO
void em_shift_operands(Ty *t, OpKind op, uint32_t lt, uint32_t rt);

#endif // EMIT_I_H
