// emit3.c — the enum wave: variant construction, match statements
// and expressions (tag dispatch, binders, or-patterns, guards,
// exhaustiveness already checked), Option/Result + `?` propagation,
// enum == (tag + payload slots) and enum as i32 (the tag).
//
// Value enums ride two locals: [tag:i32][payload:i64]. Narrow
// payloads sign-extend into the i64 slot on store and truncate on
// load; float payloads ride their bit patterns.

#include "emit_i.h"

size_t em_variant_tag(VariantDef *v, Decl *ed) {
  for (size_t i = 0; i < ed->u.enu.nvariants; i++)
    if (&ed->u.enu.variants[i] == v) return i;
  return 0;
}

// push the i64-lane form of a value already staged at temp `src`
// (lane-converted into the payload slot)
static void payload_into_i64(Ty *ft, uint32_t src) {
  WFunc *f = E.cur.wf;
  wget_local(f, src);
  ValType l = lane_of(ft);
  if (l == VT_I32) {
    if (ft->k == TY_INT && em_is_signed(ft) && em_width_bits(ft) < 32)
      sext_to_width(ft);
    wop(f, em_is_signed(ft) && ft->k == TY_INT ? OP_I64_EXTEND_I32_S
                                               : OP_I64_EXTEND_I32_U);
  } else if (l == VT_F32) {
    wop(f, OP_I32_REINTERPRET_F32); // bits
    wop(f, OP_I64_EXTEND_I32_U);    // zero-extended into the slot
  }
  // i64/f64 already ride the lane
}

// load the payload slot back onto its native lane
static void payload_from_i64(Ty *ft) {
  ValType l = lane_of(ft);
  if (l == VT_I32) {
    wop(E.cur.wf, OP_I32_WRAP_I64);
    mask_to_width(ft);
  } else if (l == VT_F32) {
    wop(E.cur.wf, OP_I32_WRAP_I64);
    wop(E.cur.wf, OP_F32_REINTERPRET_I32);
  }
  // i64/f64 stay as they ride
}

// construct an enum value into [tag,payload] staging: returns base
static uint32_t enum_temp(Ty *t) {
  WFunc *f = E.cur.wf;
  uint32_t base = (uint32_t)(f->nparams + f->nlocals);
  wlocal(f, VT_I32);
  wlocal(f, VT_I64);
  (void)t;
  return base;
}

void emit_enum_ctor(Expr *e) {
  // e->sem = ES_VARIANT {VariantDef*, Decl*}
  ESem *s = e->sem;
  VariantDef *v = s->p;
  Decl *ed = s->p2;
  Ty *t = e->ty; // the (possibly instantiated) enum
  WFunc *f = E.cur.wf;
  uint32_t base = enum_temp(t);
  wop_i32(f, OP_I32_CONST, (int32_t)em_variant_tag(v, ed));
  wset_local(f, base);
  // payload: the last positional arg rides the payload slot
  if (v->npayload == 1) {
    extern Ty *ck_variant_payload_ty(Ty * inst, Decl * ed, VariantDef * v);
    Ty *pt = ck_variant_payload_ty(t, ed, v);
    if (!pt) pt = ty_int(IW_I32);
    uint32_t p = em_stage(e->u.call.args[0].val);
    payload_into_i64(pt, p);
    wset_local(f, base + 1);
  } else if (v->nfields > 0) {
    em_err(e->span, "struct-form variant payloads land in the next cut");
  } else {
    wop_i64(f, OP_I64_CONST, 0);
    wset_local(f, base + 1);
  }
  wget_local(f, base);
  wget_local(f, base + 1);
}

// the enum value already on the stack ([tag,payload]) staged to base
static uint32_t stage_enum(Expr *e) {
  uint32_t base = enum_temp(e->ty);
  wset_local(E.cur.wf, base + 1);
  wset_local(E.cur.wf, base);
  return base;
}

// ------------------------------------------------------------ match

typedef struct {
  Ty *st;         // scrutinee type (instantiated)
  Decl *ed;       // enum decl (NULL for non-enum scrutinees)
  uint32_t stag;  // staged tag local
  uint32_t spay;  // staged payload local
} MatchCtx;

// bind pattern p (already type-checked) against the staged scrutinee
static void bind_pattern(MatchCtx *mc, Pattern *p);

static void bind_variant_payload(MatchCtx *mc, Pattern *p, VariantDef *v) {
  WFunc *f = E.cur.wf;
  Decl *ed = mc->ed;
  extern Ty *ck_variant_payload_ty(Ty * inst, Decl * ed2, VariantDef * v2);
  Ty *pt = ck_variant_payload_ty(mc->st, ed, v);
  if (v->npayload == 1) {
    Pattern *ip = p->u.tuple.items[0];
    // payload rides the i64 slot; convert to its lane in a temp
    uint32_t t2 = em_temp(pt ? pt : ty_int(IW_I32));
    wget_local(f, mc->spay);
    ValType l = lane_of(pt);
    if (l == VT_I32) wop(f, OP_I32_WRAP_I64);
    wset_local(f, t2);
    if (ip->k == P_BIND) {
      Local *l2 = ip->sem; // the checker stores the Local directly
      if (!l2) em_err(p->span, "internal: binder without a local");
      wget_local(f, t2);
      wset_local(f, local_of(l2));
    } else if (ip->k == P_WILD) {
      // nothing
    } else {
      em_err(p->span, "nested payload patterns land in the next cut");
    }
  } else if (v->nfields > 0) {
    em_err(p->span, "struct-form variant patterns land in the next cut");
  }
}

static void bind_pattern(MatchCtx *mc, Pattern *p) {
  WFunc *f = E.cur.wf;
  switch (p->k) {
    case P_WILD:
      break;
    case P_BIND: {
      Local *l = p->sem; // the checker stores the Local directly
      if (!l) em_err(p->span, "internal: binder without a local");
      // whole-scrutinee bind
      if (mc->st->k == TY_ENUM) {
        wget_local(f, mc->stag);
        wset_local(f, local_of(l));
        wget_local(f, mc->spay);
        wset_local(f, local_of(l) + 1);
      } else {
        // scalar scrutinee: the staged value IS the binding
        wget_local(f, mc->stag);
        wset_local(f, local_of(l));
      }
      break;
    }
    case P_LIT:
      break; // literal tests handled by the matcher, not the binder
    case P_TUPLE:
    case P_BRACED: {
      VariantDef *v = p->sem;
      if (mc->st->k != TY_ENUM || !v)
        em_err(p->span, "internal: variant pattern on non-enum");
      bind_variant_payload(mc, p, v);
      break;
    }
  }
}

// does pattern p match the staged scrutinee? leaves bool on stack
static void test_pattern(MatchCtx *mc, Pattern *p);

static void test_pattern(MatchCtx *mc, Pattern *p) {
  WFunc *f = E.cur.wf;
  switch (p->k) {
    case P_WILD:
    case P_BIND:
      wop_i32(f, OP_I32_CONST, 1);
      return;
    case P_LIT: {
      Expr *lit = p->u.lit.lit;
      Ty *st = mc->st;
      if (st->k == TY_INT) {
        wget_local(f, mc->stag); // ints ride the tag slot when staged
        wop_i32(f, OP_I32_CONST, (int32_t)(uint32_t)lit->u.lint.v);
        wop(f, OP_I32_EQ);
      } else if (st->k == TY_BOOL) {
        wget_local(f, mc->stag);
        wop_i32(f, OP_I32_CONST, lit->u.lbool.v ? 1 : 0);
        wop(f, OP_I32_EQ);
      } else if (st->k == TY_STRING) {
        em_err(p->span, "string literal patterns land in the slices wave");
      } else {
        em_err(p->span, "this literal pattern lands in a later wave");
      }
      return;
    }
    case P_TUPLE:
    case P_BRACED: {
      VariantDef *v = p->sem;
      Decl *ed = mc->ed;
      wget_local(f, mc->stag);
      wop_i32(f, OP_I32_CONST, (int32_t)em_variant_tag(v, ed));
      wop(f, OP_I32_EQ);
      return;
    }
  }
}

// emit one arm's tests+binder+guard+body; branches to `arm_done` on
// fall-through (no match). matched-flag discipline: flag local set
// when an alternative matched.
static void emit_arm(MatchCtx *mc, MatchArm *a, uint32_t matched,
                     void (*body_fn)(MatchArm *, void *), void *ctx) {
  WFunc *f = E.cur.wf;
  // test the alternatives; first match binds
  for (size_t j = 0; j < a->nalts; j++) {
    test_pattern(mc, a->alts[j]);
    wif_void(f);
    bind_pattern(mc, a->alts[j]);
    wop_i32(f, OP_I32_CONST, 1);
    wset_local(f, matched);
    wend(f);
  }
  // run the body only when matched
  wget_local(f, matched);
  wif_void(f);
  // blocks from innermost: [matched-if][arm-block][match-outer]
  if (a->guard) {
    uint32_t g = em_stage(a->guard);
    wget_local(f, g);
    wif_void(f);
    body_fn(a, ctx);
    wbr(f, 3); // out of guard-if + matched-if + arm block
    wend(f);
  } else {
    body_fn(a, ctx);
    wbr(f, 2); // out of matched-if + arm block (into the outer)
  }
  wend(f);
}

// statement arms
static void arm_body_stmt(MatchArm *a, void *ctx) {
  (void)a;
  Block *b = ctx;
  em_emit_block(b);
}
// expression arms: the arm value rides the stack
static void arm_body_expr(MatchArm *a, void *ctx) {
  (void)ctx;
  emit_expr(a->expr);
}

// shared match emitter; value_fn NULL = statement form
static void emit_match(MatchCtx *mc, MatchArm *arms, size_t narms,
                       Block * (*stmt_of)(MatchArm *), Ty *want) {
  WFunc *f = E.cur.wf;
  uint32_t matched = (uint32_t)(f->nparams + f->nlocals);
  wlocal(f, VT_I32);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, matched);
  // the match-outer carries the match's result (arm bodies land here)
  if (want && want->k != TY_UNIT) {
    wop(f, OP_BLOCK);
    buf_putc(&f->body, lane_of(want) == VT_I64 ? 0x7E
                  : lane_of(want) == VT_F32 ? 0x7D
                  : lane_of(want) == VT_F64 ? 0x7C : 0x7F);
  } else {
    wblock(f, 0x40);
  }
  for (size_t i = 0; i < narms; i++) {
    // wrap each arm so its body's `br` lands after the arm
    wblock(f, 0x40);
    if (stmt_of) {
      Block *b = arms[i].body ? arms[i].body : NULL;
      if (!b) {
        // expression-typed arm used as a statement: evaluate and drop
        emit_arm(mc, &arms[i], matched, arm_body_expr, NULL);
        wdrop(f);
      } else {
        emit_arm(mc, &arms[i], matched, arm_body_stmt, b);
      }
    } else {
      emit_arm(mc, &arms[i], matched, arm_body_expr, NULL);
    }
    wend(f);
    // clear the flag before the next arm tries
    wop_i32(f, OP_I32_CONST, 0);
    wset_local(f, matched);
  }
  // exhaustiveness was checked: reaching past the last arm is
  // unreachable — this also types the fallthrough for the validator
  wunreachable(f);
  wend(f); // closes the match-outer
  (void)want;
  // exhaustiveness was checked: no fallthrough needed
}

void emit_match_stmt(Stmt *s) {
  Ty *st = s->u.match.scrut->ty;
  MatchCtx mc = {0};
  mc.st = st;
  if (st->k == TY_ENUM) {
    mc.ed = st->decl;
    emit_expr(s->u.match.scrut);
    uint32_t base = stage_enum(s->u.match.scrut);
    mc.stag = base;
    mc.spay = base + 1;
  } else if (st->k == TY_INT || st->k == TY_BOOL) {
    uint32_t t = em_stage(s->u.match.scrut);
    mc.stag = t;
    mc.spay = t;
  } else {
    em_err(s->span, "match on %s lands in a later wave", ty_str(st));
  }
  emit_match(&mc, s->u.match.arms, s->u.match.narms,
             (Block * (*)(MatchArm *)) 1, NULL);
}

void emit_match_expr(Expr *e) {
  WFunc *f = E.cur.wf;
  (void)f;
  Ty *st = e->u.match.scrut->ty;
  MatchCtx mc = {0};
  mc.st = st;
  if (st->k == TY_ENUM) {
    mc.ed = st->decl;
    emit_expr(e->u.match.scrut);
    uint32_t base = stage_enum(e);
    mc.stag = base;
    mc.spay = base + 1;
  } else if (st->k == TY_INT || st->k == TY_BOOL) {
    uint32_t t = em_stage(e->u.match.scrut);
    mc.stag = t;
    mc.spay = t;
  } else {
    em_err(e->span, "match on %s lands in a later wave", ty_str(st));
  }
  emit_match(&mc, e->u.match.arms, e->u.match.narms, NULL, e->ty);
}

// ------------------------------------------------------------ ? and ==

void emit_q(Expr *e) {
  // operand staged as an enum; None/Err (tag 0) propagates
  WFunc *f = E.cur.wf;
  emit_expr(e->u.q.e);
  uint32_t base = stage_enum(e->u.q.e);
  wget_local(f, base);
  wop(f, OP_I32_EQZ); // None/Err ride tag 0
  wif_void(f);
  // propagate: unwind the live scope (defers, releases, params),
  // then push the absent form (tag 0, payload as staged)
  em_unwind_return();
  wget_local(f, base);
  wget_local(f, base + 1);
  wret(f);
  wend(f);
  // the present payload rides the result
  wget_local(f, base + 1);
  payload_from_i64(e->ty);
}

// ------------------------------------------------------------ ==

// equality of the staged slot blocks lb/rb of type t (i32 result).
// Field/payload semantics ride each member's own == law: strings by
// content, everything else slotwise.
static void eq_slots(Ty *t, uint32_t lb, uint32_t rb) {
  WFunc *f = E.cur.wf;
  if (!agg_is_aggregate(t)) {
    if (t->k == TY_STRING) {
      wget_local(f, lb);
      wget_local(f, rb);
      wcall(f, E.k.streq);
      return;
    }
    ValType l = lane_of(t);
    wget_local(f, lb);
    wget_local(f, rb);
    if (l == VT_F32) wop(f, OP_F32_EQ);
    else if (l == VT_F64) wop(f, OP_F64_EQ);
    else if (l == VT_I64) wop(f, OP_I64_EQ);
    else wop(f, OP_I32_EQ);
    return;
  }
  if (t->k == TY_ENUM) {
    wget_local(f, lb);
    wget_local(f, rb);
    wop(f, OP_I32_EQ); // tags
    Decl *ed = t->decl;
    extern Ty *ck_variant_payload_ty(Ty * inst, Decl * ed2, VariantDef * v);
    bool any_str = false;
    for (size_t i = 0; i < ed->u.enu.nvariants && !any_str; i++) {
      Ty *pt = ck_variant_payload_ty(t, ed, &ed->u.enu.variants[i]);
      if (pt && pt->k == TY_STRING) any_str = true;
    }
    if (any_str) {
      // variant dispatch: string payloads compare by content
      wop(f, OP_BLOCK);
      buf_putc(&f->body, 0x7F); // block (result i32)
      for (size_t i = 0; i < ed->u.enu.nvariants; i++) {
        Ty *pt = ck_variant_payload_ty(t, ed, &ed->u.enu.variants[i]);
        if (!pt || pt->k != TY_STRING) continue;
        wget_local(f, lb);
        wop_i32(f, OP_I32_CONST, (int32_t)i);
        wop(f, OP_I32_EQ);
        wif_void(f);
        wget_local(f, lb + 1);
        wget_local(f, rb + 1);
        wcall(f, E.k.streq);
        wbr(f, 1); // deliver through the result block (0=if, 1=block)
        wend(f);
      }
      wget_local(f, lb + 1);
      wget_local(f, rb + 1);
      wop(f, OP_I64_EQ);
      wend(f);
    } else {
      wget_local(f, lb + 1);
      wget_local(f, rb + 1);
      wop(f, OP_I64_EQ);
    }
    wop(f, OP_I32_AND);
    return;
  }
  // struct: AND over the fields (each comparison reads only locals,
  // so the running result simply sits below the next one)
  Decl *d = t->decl;
  size_t at = 0;
  bool first = true;
  for (size_t i = 0; i < d->u.str.nfields; i++) {
    Ty *ft = em_field_type(t, i);
    size_t n = agg_is_aggregate(ft) ? agg_slot_count(ft) : 1;
    eq_slots(ft, lb + at, rb + at);
    if (!first) wop(E.cur.wf, OP_I32_AND);
    first = false;
    at += n;
  }
  if (first) wop_i32(E.cur.wf, OP_I32_CONST, 1); // empty struct
}

// stage a comparison operand (N slots for aggregates); returns base
static uint32_t stage_operand(Expr *e) {
  Ty *t = e->ty;
  if (!agg_is_aggregate(t)) return em_stage(e);
  WFunc *f = E.cur.wf;
  size_t n = agg_slot_count(t);
  uint32_t base = (uint32_t)(f->nparams + f->nlocals);
  for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(t, k));
  emit_expr(e);
  for (size_t k = n; k > 0; k--) wset_local(f, base + k - 1);
  return base;
}

// the default (slotwise) == / != for structs, enums, strings
void emit_eq_default(Expr *e) {
  uint32_t l = stage_operand(e->u.bin.l);
  uint32_t r = stage_operand(e->u.bin.r);
  eq_slots(e->u.bin.l->ty, l, r);
  if (e->u.bin.op == OP_NE) wop(E.cur.wf, OP_I32_EQZ);
}

void emit_enum_as_tag(Expr *e) {
  emit_expr(e->u.as_.e);
  WFunc *f = E.cur.wf;
  uint32_t base = enum_temp(e->u.as_.e->ty);
  wset_local(f, base + 1); // payload
  wset_local(f, base);     // tag
  wget_local(f, base);
}
