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

typedef struct EmCtx {
  Arena *ar;
  ModGraph *g;
  WModule *m;
  Kfns k;
  Map fn_of; // FnSym* -> WFunc*
  FnCtx cur;
  Local **cur_block_owned; // bindings owned by the block being emitted
  size_t cur_block_nowned;
} EmCtx;

extern EmCtx E;

void em_err(Span at, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));

ValType lane_of(Ty *t);
bool em_is_signed(Ty *t);
int em_width_bits(Ty *t);

uint32_t local_of(Local *l);   // emit.c
uint32_t em_temp(Ty *t);       // emit.c (lane temp)
void push_str_lit(const char *s, size_t n); // emit.c
void mask_to_width(Ty *t);     // emit.c
void sext_to_width(Ty *t);     // emit.c
void emit_expr(Expr *e);       // dispatches into waves
void emit_const_value(void *cv, Ty *t); // emit.c
uint32_t em_stage(Expr *e);    // emit.c: stage into temp, returns idx

// emit3.c: enum + match + ? waves
void emit_enum_ctor(Expr *e);
void emit_match_stmt(Stmt *s);
void emit_match_expr(Expr *e);
void emit_q(Expr *e);
void emit_enum_eq(Expr *e);
void emit_enum_as_tag(Expr *e);
size_t em_variant_tag(VariantDef *v, Decl *ed);

// emit2.c: aggregate + rc waves
void emit_expr_agg(Expr *e);
void emit_stmt_chain_agg(Stmt *s);
bool agg_is_aggregate(Ty *t);
size_t agg_slot_count(Ty *t);
ValType agg_slot_lane(Ty *t, size_t slot);
void em_emit_block(Block *b);
void em_retain_local(Local *l);
void em_release_local(Local *l);
bool ty_has_managed(Ty *t);
void em_emit_stmt(Stmt *s);
uint32_t em_struct_local(Local *l); // slot-block local base

#endif // EMIT_I_H
