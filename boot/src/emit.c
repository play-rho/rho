// emit.c — the wasm emitter, scalar core.
//
// ABI (this wave): one wasm value per rho scalar — i8..u32/usize and
// bool on the i32 lane (sub-word values stay masked to width),
// i64/u64 on the i64 lane, f32/f64 on their lanes, strings/slices
// as packed pairs (ptr << 32 | len) on the i64 lane, *T on i32.
// Every binary operand stages through a typed temp local — operand
// order and sub-word extension are then trivially exact.

#include "emit_i.h"

void emit_closure(Expr *e);
extern Local **E_cur_caps_pub;
extern size_t E_ncur_caps_pub;

// ------------------------------------------------------------ lanes

ValType lane_of(Ty *t) {
  switch (t->k) {
    case TY_BOOL: case TY_PTR: case TY_WEAK:
      return VT_I32;
    case TY_INT:
      return (t->w == IW_I64 || t->w == IW_U64) ? VT_I64 : VT_I32;
    case TY_FLOAT:
      return t->w == FW_F32 ? VT_F32 : VT_F64;
    case TY_STRING: case TY_SLICE: case TY_FN:
      return VT_I64; // fn values ride packed (idx, env) pairs
    case TY_DYN:
      return VT_I64; // fat pair
    default:
      return VT_I32; // aggregates: slot blocks in the B7 waves
  }
}

bool em_is_signed(Ty *t) { return t->k == TY_INT && t->w <= IW_I64; }

int em_width_bits(Ty *t) {
  switch (t->w) {
    case IW_I8: case IW_U8: return 8;
    case IW_I16: case IW_U16: return 16;
    case IW_I32: case IW_U32: case IW_USIZE: return 32;
    default: return 64;
  }
}

// ------------------------------------------------------------ context

EmCtx E; // shared with the aggregate/rc waves (emit2.c)

void em_err(Span at, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));
void em_err(Span at, const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  char tmp[1];
  int n = vsnprintf(tmp, 0, fmt, ap);
  va_end(ap);
  char *msg = malloc((size_t)n + 1);
  va_start(ap, fmt);
  vsnprintf(msg, (size_t)n + 1, fmt, ap);
  va_end(ap);
  d_err(at, "%s", msg);
}

uint32_t local_of(Local *l) {
  void *hit = map_get(&E.cur.local_idx, (Sym)l);
  if (!hit && E_ncur_caps_pub) {
    extern uint32_t em_cap_load(Local * l);
    uint32_t cap = em_cap_load(l);
    if (cap != UINT32_MAX) return cap;
  }
  if (hit) return (uint32_t)(uintptr_t)hit - 1;
  uint32_t idx = (uint32_t)(E.cur.wf->nparams + E.cur.wf->nlocals);
  wlocal(E.cur.wf, lane_of(l->ty));
  map_put(&E.cur.local_idx, (Sym)l, (void *)(uintptr_t)(idx + 1));
  return idx;
}

// a fresh i32 temp (raw pointers/lengths — the accumulator engine)
uint32_t em_temp_i32(void) {
  uint32_t idx = (uint32_t)(E.cur.wf->nparams + E.cur.wf->nlocals);
  wlocal(E.cur.wf, VT_I32);
  return idx;
}

// a fresh temp of the given lane
uint32_t em_temp(Ty *t) {
  uint32_t idx = (uint32_t)(E.cur.wf->nparams + E.cur.wf->nlocals);
  wlocal(E.cur.wf, lane_of(t));
  return idx;
}

void push_str_lit(const char *s, size_t n) {
  uint32_t off = wpool_str(E.m, s, n);
  wop(E.cur.wf, OP_I64_CONST);
  w_leb_i64(E.cur.wf, (int64_t)(((uint64_t)off << 32) | (uint32_t)n));
}

// normalize the sub-word integer on the stack (mask to width)
void mask_to_width(Ty *t) {
  if (t->k != TY_INT || lane_of(t) == VT_I64) return;
  WFunc *f = E.cur.wf;
  if (em_width_bits(t) == 8) {
    wop_i32(f, OP_I32_CONST, 0xFF);
    wop(f, OP_I32_AND);
  } else if (em_width_bits(t) == 16) {
    wop_i32(f, OP_I32_CONST, 0xFFFF);
    wop(f, OP_I32_AND);
  }
}

// sign-extend the sub-word integer on the stack
void sext_to_width(Ty *t) {
  if (t->k != TY_INT || lane_of(t) == VT_I64) return;
  int bits = em_width_bits(t);
  if (bits >= 32) return;
  wop(E.cur.wf, OP_I32_CONST);
  w_leb_i32(E.cur.wf, bits);
  wop(E.cur.wf, OP_I32_SHL);
  wop(E.cur.wf, OP_I32_CONST);
  w_leb_i32(E.cur.wf, bits);
  wop(E.cur.wf, OP_I32_SHR_S);
}

// compound shift with the count masked by the operand width (§4);
// operands staged at lt/rt, result lands on the stack
void em_shift_operands(Ty *t, OpKind op, uint32_t lt, uint32_t rt) {
  WFunc *f = E.cur.wf;
  bool sub_word =
      t->k == TY_INT && lane_of(t) == VT_I32 && em_width_bits(t) < 32;
  bool sg = em_is_signed(t);
  ValType lane = lane_of(t);
  wget_local(f, lt);
  if (op == OP_SHR && sg && sub_word) sext_to_width(t);
  wget_local(f, rt);
  if (sub_word) {
    wop_i32(f, OP_I32_CONST, em_width_bits(t) - 1);
    wop(f, OP_I32_AND);
  } else if (lane == VT_I32) {
    wop_i32(f, OP_I32_CONST, 31);
    wop(f, OP_I32_AND);
  } else {
    wop_i64(f, OP_I64_CONST, 63);
    wop(f, OP_I64_AND);
  }
  wop(f, lane == VT_I64
             ? (op == OP_SHL ? OP_I64_SHL
                             : (sg ? OP_I64_SHR_S : OP_I64_SHR_U))
             : (op == OP_SHL ? OP_I32_SHL
                             : (sg ? OP_I32_SHR_S : OP_I32_SHR_U)));
  if (op == OP_SHR && sg && sub_word) sext_to_width(t);
  else mask_to_width(t);
}

// ------------------------------------------------------------ exprs

void *ck_const_value_of(Decl *d);

// emit e then stage into a fresh temp; returns the temp index
uint32_t em_stage(Expr *e) {
  Ty *t = e->ty;
  uint32_t tmp = em_temp(t);
  emit_expr(e);
  wset_local(E.cur.wf, tmp);
  return tmp;
}

// push local i, sub-word sign-extended when the consumer is signed
static void get_sext(Ty *t, uint32_t i) {
  wget_local(E.cur.wf, i);
  if (em_is_signed(t) && em_width_bits(t) < 32) sext_to_width(t);
}

// Collect the left spine of a string concat chain (leftmost leaf
// first, evaluation order). Returns the leaf count, or 0 when the
// spine exceeds max (the caller falls back to pair-wise cat2).
size_t em_collect_cat_spine(Expr *e, Expr **out, size_t max) {
  if (e->k == X_BIN && e->u.bin.op == OP_ADD && e->ty &&
      e->ty->k == TY_STRING) {
    size_t n = em_collect_cat_spine(e->u.bin.l, out, max);
    if (n == 0 || n + 1 > max) return 0;
    out[n] = e->u.bin.r;
    return n + 1;
  }
  if (max < 1) return 0;
  out[0] = e;
  return 1;
}

// Flat concat of staged packed leaves: one allocation with half-again
// headroom (append-ready) + N copies. The result rides the stack.
void em_cat_flat(uint32_t *leaves, size_t n) {
  WFunc *f = E.cur.wf;
  uint32_t total = em_temp_i32();
  uint32_t blk = em_temp_i32();
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, total);
  for (size_t i = 0; i < n; i++) {
    wget_local(f, total);
    wget_local(f, leaves[i]);
    wop(f, OP_I32_WRAP_I64);
    wop(f, OP_I32_ADD);
    wset_local(f, total);
  }
  // blk = alloc(HDR + total + total/2)
  wget_local(f, total);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SHR_U);
  wget_local(f, total);
  wop(f, OP_I32_ADD);
  wop_i32(f, OP_I32_CONST, K_DATA_HDR);
  wop(f, OP_I32_ADD);
  wcall(f, E.k.alloc);
  wset_local(f, blk);
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, 1);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, 0);
  wmem(f, OP_I32_STORE, 2, 4);
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, 0);
  wmem(f, OP_I32_STORE, 2, 8);
  wget_local(f, blk);
  wget_local(f, total);
  wmem(f, OP_I32_STORE, 2, 12);
  wget_local(f, blk); // cap = total + total/2
  wget_local(f, total);
  wop_i32(f, OP_I32_CONST, 1);
  wop(f, OP_I32_SHR_U);
  wget_local(f, total);
  wop(f, OP_I32_ADD);
  wmem(f, OP_I32_STORE, 2, 16);
  // copy each leaf behind the running tail
  uint32_t off = em_temp_i32();
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, off);
  for (size_t i = 0; i < n; i++) {
    wget_local(f, blk);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wget_local(f, off);
    wop(f, OP_I32_ADD);
    wget_local(f, leaves[i]);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wget_local(f, leaves[i]);
    wop(f, OP_I32_WRAP_I64);
    wcall(f, E.k.copy);
    wget_local(f, off);
    wget_local(f, leaves[i]);
    wop(f, OP_I32_WRAP_I64);
    wop(f, OP_I32_ADD);
    wset_local(f, off);
  }
  // packed (blk+HDR, total)
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, K_DATA_HDR);
  wop(f, OP_I32_ADD);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wget_local(f, total);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_OR);
}

static void emit_div_rem(Expr *e) {
  Ty *t = e->u.bin.l->ty;
  WFunc *f = E.cur.wf;
  if (t->k == TY_FLOAT) {
    // IEEE: no traps — /0.0 is ±inf or NaN
    uint32_t r = em_stage(e->u.bin.r);
    uint32_t l = em_stage(e->u.bin.l);
    wget_local(f, l);
    wget_local(f, r);
    wop(f, t->w == FW_F32 ? OP_F32_DIV : OP_F64_DIV);
    return;
  }
  uint32_t r = em_stage(e->u.bin.r);
  uint32_t l = em_stage(e->u.bin.l);
  // zero divisor is a defined panic
  wget_local(f, r);
  if (lane_of(t) == VT_I64) wop(f, OP_I64_EQZ);
  else wop(f, OP_I32_EQZ);
  wif_void(f);
  wop(f, OP_I64_CONST);
  {
    uint32_t off = wpool_str(E.m, "division by zero", 16);
    w_leb_i64(f, (int64_t)(((uint64_t)off << 32) | 16));
  }
  wcall(f, E.k.panic);
  wunreachable(f);
  wend(f);
  bool sg = em_is_signed(t);
  if (lane_of(t) == VT_I64) {
    wget_local(f, l);
    wget_local(f, r);
    wop(f, e->u.bin.op == OP_DIV ? (sg ? OP_I64_DIV_S : OP_I64_DIV_U)
                                  : (sg ? OP_I64_REM_S : OP_I64_REM_U));
  } else {
    if (sg && em_width_bits(t) < 32) {
      get_sext(t, l);
      get_sext(t, r);
    } else {
      wget_local(f, l);
      wget_local(f, r);
    }
    wop(f, e->u.bin.op == OP_DIV ? (sg ? OP_I32_DIV_S : OP_I32_DIV_U)
                                  : (sg ? OP_I32_REM_S : OP_I32_REM_U));
    if (sg && em_width_bits(t) < 32) sext_to_width(t); // keep canonical
    else mask_to_width(t);
  }
}

static void emit_binop(Expr *e) {
  OpKind op = e->u.bin.op;
  Ty *t = e->u.bin.l->ty;
  WFunc *f = E.cur.wf;
  ValType lane = lane_of(t);

  if (op == OP_LAND || op == OP_LOR) {
    emit_expr(e->u.bin.l);
    wop(f, OP_IF);
    buf_putc(&f->body, 0x7F); // i32
    if (op == OP_LAND) emit_expr(e->u.bin.r);
    else wop_i32(f, OP_I32_CONST, 1);
    welse(f);
    if (op == OP_LAND) wop_i32(f, OP_I32_CONST, 0);
    else emit_expr(e->u.bin.r);
    wend(f);
    return;
  }
  if (op == OP_DIV || op == OP_MOD) {
    emit_div_rem(e);
    return;
  }

  // string concat: the left spine flattens — one allocation with
  // half-again headroom + N copies; intermediates never exist
  if (op == OP_ADD && t->k == TY_STRING) {
    Expr *leaves[64];
    size_t nleaves = em_collect_cat_spine(e, leaves, 64);
    if (nleaves == 0) {
      // spine too wide: pair-wise cat2 (static code, bounded width)
      uint32_t r = em_stage(e->u.bin.r);
      uint32_t l = em_stage(e->u.bin.l);
      wget_local(f, l);
      wget_local(f, r);
      wcall(f, E.k.cat2);
      return;
    }
    uint32_t tmps[64];
    for (size_t i = 0; i < nleaves; i++) tmps[i] = em_stage(leaves[i]);
    em_cat_flat(tmps, nleaves);
    return;
  }

  // the == law: strings by content, aggregates slotwise or through
  // the user's impl Eq; ordering on aggregates goes through impl Ord
  if (op == OP_EQ || op == OP_NE) {
    if (t->k == TY_STRING || agg_is_aggregate(t)) {
      ESem *s = e->sem;
      if (s && s->k == ES_EQ_IMPL) {
        WFunc *impl = map_get(&E.fn_of, (Sym)s->p);
        if (!impl) em_err(e->span, "internal: no wasm fn for impl eq");
        emit_expr(e->u.bin.l);
        emit_expr(e->u.bin.r);
        wcall(f, impl);
        if (op == OP_NE) wop(f, OP_I32_EQZ);
        return;
      }
      emit_eq_default(e);
      return;
    }
  }
  if ((op == OP_LT || op == OP_GT || op == OP_LE || op == OP_GE) &&
      agg_is_aggregate(t)) {
    ESem *s = e->sem;
    if (!s || s->k != ES_ORD_IMPL)
      em_err(e->span, "internal: ordering without the impl Ord resolution");
    WFunc *impl = map_get(&E.fn_of, (Sym)s->p);
    if (!impl) em_err(e->span, "internal: no wasm fn for impl lt");
    // lt is the only implementable ordering: a<b calls lt(a,b);
    // a>b is lt(b,a); a<=b is !lt(b,a); a>=b is !lt(a,b) (§15)
    if (op == OP_LT || op == OP_GE) {
      emit_expr(e->u.bin.l);
      emit_expr(e->u.bin.r);
    } else {
      emit_expr(e->u.bin.r);
      emit_expr(e->u.bin.l);
    }
    wcall(f, impl);
    if (op == OP_LE || op == OP_GE) wop(f, OP_I32_EQZ);
    return;
  }

  uint32_t r = em_stage(e->u.bin.r);
  uint32_t l = em_stage(e->u.bin.l);
  bool sub_word = t->k == TY_INT && lane == VT_I32 && em_width_bits(t) < 32;

  switch (op) {
    case OP_ADD:
      wget_local(f, l);
      wget_local(f, r);
      wop(f, lane == VT_I64 ? OP_I64_ADD
                            : lane == VT_F32 ? OP_F32_ADD
                            : lane == VT_F64 ? OP_F64_ADD : OP_I32_ADD);
      mask_to_width(t);
      break;
    case OP_SUB:
      wget_local(f, l);
      wget_local(f, r);
      wop(f, lane == VT_I64 ? OP_I64_SUB
                            : lane == VT_F32 ? OP_F32_SUB
                            : lane == VT_F64 ? OP_F64_SUB : OP_I32_SUB);
      mask_to_width(t);
      break;
    case OP_MUL:
      wget_local(f, l);
      wget_local(f, r);
      wop(f, lane == VT_I64 ? OP_I64_MUL
                            : lane == VT_F32 ? OP_F32_MUL
                            : lane == VT_F64 ? OP_F64_MUL : OP_I32_MUL);
      mask_to_width(t);
      break;
    case OP_SHL:
      wget_local(f, l);
      wget_local(f, r);
      if (sub_word) {
        wop_i32(f, OP_I32_CONST, em_width_bits(t) - 1);
        wop(f, OP_I32_AND);
      } else if (lane == VT_I32) {
        wop_i32(f, OP_I32_CONST, 31);
        wop(f, OP_I32_AND);
      } else {
        wop_i64(f, OP_I64_CONST, 63);
        wop(f, OP_I64_AND);
      }
      wop(f, lane == VT_I64 ? OP_I64_SHL : OP_I32_SHL);
      mask_to_width(t);
      break;
    case OP_SHR: {
      bool sg = em_is_signed(t);
      wget_local(f, l);
      if (sg && sub_word) sext_to_width(t);
      wget_local(f, r);
      if (sub_word) {
        wop_i32(f, OP_I32_CONST, em_width_bits(t) - 1);
        wop(f, OP_I32_AND);
      } else if (lane == VT_I32) {
        wop_i32(f, OP_I32_CONST, 31);
        wop(f, OP_I32_AND);
      } else {
        wop_i64(f, OP_I64_CONST, 63);
        wop(f, OP_I64_AND);
      }
      wop(f, lane == VT_I64 ? (sg ? OP_I64_SHR_S : OP_I64_SHR_U)
                            : (sg ? OP_I32_SHR_S : OP_I32_SHR_U));
      if (sg && sub_word) sext_to_width(t);
      else mask_to_width(t);
      break;
    }
    case OP_AND: case OP_OR: case OP_XOR: {
      uint8_t i64op = op == OP_AND ? OP_I64_AND : op == OP_OR ? OP_I64_OR : OP_I64_XOR;
      uint8_t i32op = op == OP_AND ? OP_I32_AND : op == OP_OR ? OP_I32_OR : OP_I32_XOR;
      wget_local(f, l);
      wget_local(f, r);
      wop(f, lane == VT_I64 ? i64op : i32op);
      break;
    }
    case OP_LT: case OP_GT: case OP_LE: case OP_GE: case OP_EQ: case OP_NE: {
      bool sg = em_is_signed(t);
      // comparison consumes sign-extended lanes for sub-word signed
      if (lane == VT_F32 || lane == VT_F64) {
        wget_local(f, l);
        wget_local(f, r);
        uint8_t base = lane == VT_F32 ? OP_F32_EQ : OP_F64_EQ;
        if (op == OP_EQ) wop(f, base);
        else if (op == OP_NE) {
          wop(f, base);
          wop(f, OP_I32_EQZ);
        } else {
          uint8_t cmp = op == OP_LT ? (lane == VT_F32 ? OP_F32_LT : OP_F64_LT)
                      : op == OP_GT ? (lane == VT_F32 ? OP_F32_GT : OP_F64_GT)
                      : op == OP_LE ? (lane == VT_F32 ? OP_F32_LE : OP_F64_LE)
                                    : (lane == VT_F32 ? OP_F32_GE : OP_F64_GE);
          wop(f, cmp);
        }
        break;
      }
      wget_local(f, l);
      if (sg && sub_word) sext_to_width(t);
      wget_local(f, r);
      if (sg && sub_word) sext_to_width(t);
      uint8_t base = lane == VT_I64 ? OP_I64_EQ : OP_I32_EQ;
      if (op == OP_EQ) {
        wop(f, base);
      } else if (op == OP_NE) {
        wop(f, base);
        wop(f, OP_I32_EQZ);
      } else {
        uint8_t cmp;
        if (lane == VT_I64)
          cmp = op == OP_LT ? (sg ? OP_I64_LT_S : OP_I64_LT_U)
              : op == OP_GT ? (sg ? OP_I64_GT_S : OP_I64_GT_U)
              : op == OP_LE ? (sg ? OP_I64_LE_S : OP_I64_LE_U)
                            : (sg ? OP_I64_GE_S : OP_I64_GE_U);
        else
          cmp = op == OP_LT ? (sg ? OP_I32_LT_S : OP_I32_LT_U)
              : op == OP_GT ? (sg ? OP_I32_GT_S : OP_I32_GT_U)
              : op == OP_LE ? (sg ? OP_I32_LE_S : OP_I32_LE_U)
                            : (sg ? OP_I32_GE_S : OP_I32_GE_U);
        wop(f, cmp);
      }
      break;
    }
    default:
      em_err(e->span, "operator not emittable in this wave");
  }
}

// write one formatted value to fd; the value is on the stack
// Renders one {} value to a packed (ptr<<32|len) string staged in a
// fresh i64 temp — the shared engine under printf (write) and format
// (copy into the accumulator).
static uint32_t render_value_packed(Expr *v) {
  WFunc *f = E.cur.wf;
  Ty *t = v->ty;
  uint32_t tp = em_temp(&(Ty){.k = TY_STRING});
  if (t->k == TY_INT) {
    uint32_t val = em_stage(v);
    if (lane_of(t) == VT_I32) {
      wget_local(f, val);
      if (em_is_signed(t)) {
        if (em_width_bits(t) < 32) sext_to_width(t);
        wop(f, OP_I64_EXTEND_I32_S);
      } else {
        wop(f, OP_I64_EXTEND_I32_U);
      }
    } else {
      wget_local(f, val);
    }
    wcall(f, em_is_signed(t) ? E.k.itoa_i64 : E.k.itoa_u64);
    wset_local(f, tp);
    return tp;
  }
  if (t->k == TY_STRING) {
    emit_expr(v);
    wset_local(f, tp);
    return tp;
  }
  if (t->k == TY_BOOL) {
    uint32_t b = em_stage(v);
    wget_local(f, b);
    wif_void(f);
    wop(f, OP_I64_CONST);
    w_leb_i64(f, (int64_t)(((uint64_t)wpool_str(E.m, "true", 4) << 32) | 4));
    wset_local(f, tp);
    welse(f);
    wop(f, OP_I64_CONST);
    w_leb_i64(f, (int64_t)(((uint64_t)wpool_str(E.m, "false", 5) << 32) | 5));
    wset_local(f, tp);
    wend(f);
    return tp;
  }
  if (t->k == TY_FLOAT) {
    // %.17g / %.9g text via the kernel printer; f32 promotes exact
    uint32_t fv = em_stage(v);
    wget_local(f, fv);
    if (t->w == FW_F32) wop(f, OP_F64_PROMOTE_F32);
    wop_i32(f, OP_I32_CONST, t->w == FW_F32 ? 9 : 17);
    wcall(f, E.k.ftoa);
    wset_local(f, tp);
    return tp;
  }
  em_err(v->span, "printing %s lands in a later wave", ty_str(t));
  return tp;
}

static void emit_print_value(Expr *v, int fd) {
  WFunc *f = E.cur.wf;
  uint32_t tp = render_value_packed(v);
  wop_i32(f, OP_I32_CONST, fd);
  wget_local(f, tp);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHR_U);
  wop(f, OP_I32_WRAP_I64);
  wget_local(f, tp);
  wop(f, OP_I32_WRAP_I64);
  wcall(f, E.k.write);
}

// format(fmt, ...) -> string: one accumulator pass over the segments
// — literals copy from the pool, rendered values copy from scratch —
// then $w_mkstr seals the buffer into a fresh managed string. The
// capacity starts at the literal total + slack and rides $w_grow.
static void emit_format(Expr *e) {
  WFunc *f = E.cur.wf;
  CallArg *args = e->u.call.args;
  Expr *fmt = args[0].val;
  const char *s = fmt->u.lstr.v;
  size_t len = fmt->u.lstr.len;
  uint32_t buf = em_temp_i32();
  uint32_t blen = em_temp_i32();
  uint32_t bcap = em_temp_i32();
  // literal total decides the initial capacity (deterministic)
  size_t lit_total = 0;
  for (size_t i = 0; i < len; i++)
    if (!(i + 1 < len && s[i] == '{' && s[i + 1] == '}'))
      lit_total++;
  wop_i32(f, OP_I32_CONST, (int32_t)(lit_total + 48));
  wcall(f, E.k.alloc);
  wset_local(f, buf);
  wop_i32(f, OP_I32_CONST, 0);
  wset_local(f, blen);
  wop_i32(f, OP_I32_CONST, (int32_t)(lit_total + 48));
  wset_local(f, bcap);
  size_t ai = 1, i = 0;
  while (i < len) {
    if (i + 1 < len && s[i] == '{' && s[i + 1] == '}') {
      // render the value, then copy its bytes behind the tail
      uint32_t tp = render_value_packed(args[ai++].val);
      // ensure(len + low32(tp)): grow, then cap = len + need
      wget_local(f, blen);
      wget_local(f, tp);
      wop(f, OP_I32_WRAP_I64);
      wop(f, OP_I32_ADD);
      wget_local(f, bcap);
      wop(f, OP_I32_GT_U);
      wif_void(f);
      wget_local(f, buf);
      wget_local(f, blen);
      wget_local(f, tp);
      wop(f, OP_I32_WRAP_I64);
      wcall(f, E.k.grow);
      wset_local(f, buf);
      wget_local(f, blen);
      wget_local(f, tp);
      wop(f, OP_I32_WRAP_I64);
      wop(f, OP_I32_ADD);
      wset_local(f, bcap);
      wend(f);
      // copy(buf+len, tp.ptr, tp.len); len += tp.len
      wget_local(f, buf);
      wget_local(f, blen);
      wop(f, OP_I32_ADD);
      wget_local(f, tp);
      wop_i64(f, OP_I64_CONST, 32);
      wop(f, OP_I64_SHR_U);
      wop(f, OP_I32_WRAP_I64);
      wget_local(f, tp);
      wop(f, OP_I32_WRAP_I64);
      wcall(f, E.k.copy);
      wget_local(f, blen);
      wget_local(f, tp);
      wop(f, OP_I32_WRAP_I64);
      wop(f, OP_I32_ADD);
      wset_local(f, blen);
      i += 2;
      continue;
    }
    size_t j = i;
    while (j < len && !(j + 1 < len && s[j] == '{' && s[j + 1] == '}'))
      j++;
    size_t seglen = j - i;
    uint32_t off = wpool_str(E.m, s + i, seglen);
    if (seglen > 0) {
      wget_local(f, blen);
      wop_i32(f, OP_I32_CONST, (int32_t)seglen);
      wop(f, OP_I32_ADD);
      wget_local(f, bcap);
      wop(f, OP_I32_GT_U);
      wif_void(f);
      wget_local(f, buf);
      wget_local(f, blen);
      wop_i32(f, OP_I32_CONST, (int32_t)seglen);
      wcall(f, E.k.grow);
      wset_local(f, buf);
      wget_local(f, blen);
      wop_i32(f, OP_I32_CONST, (int32_t)seglen);
      wop(f, OP_I32_ADD);
      wset_local(f, bcap);
      wend(f);
      wget_local(f, buf);
      wget_local(f, blen);
      wop(f, OP_I32_ADD);
      wop_i32(f, OP_I32_CONST, (int32_t)off);
      wop_i32(f, OP_I32_CONST, (int32_t)seglen);
      wcall(f, E.k.copy);
      wget_local(f, blen);
      wop_i32(f, OP_I32_CONST, (int32_t)seglen);
      wop(f, OP_I32_ADD);
      wset_local(f, blen);
    }
    i = j;
  }
  wget_local(f, buf);
  wget_local(f, blen);
  wcall(f, E.k.mkstr);
}

static void emit_printf(Expr *e, int fd) {
  WFunc *f = E.cur.wf;
  CallArg *args = e->u.call.args;
  Expr *fmt = args[0].val;
  const char *s = fmt->u.lstr.v;
  size_t len = fmt->u.lstr.len;
  size_t ai = 1, i = 0;
  while (i < len) {
    if (i + 1 < len && s[i] == '{' && s[i + 1] == '}') {
      emit_print_value(args[ai++].val, fd);
      i += 2;
      continue;
    }
    size_t j = i;
    while (j < len && !(j + 1 < len && s[j] == '{' && s[j + 1] == '}'))
      j++;
    wop_i32(f, OP_I32_CONST, fd);
    wop_i32(f, OP_I32_CONST, (int32_t)wpool_str(E.m, s + i, j - i));
    wop_i32(f, OP_I32_CONST, (int32_t)(j - i));
    wcall(f, E.k.write);
    i = j;
  }
}

// emit v, then keep (retain) the copy that passes to the callee;
// the value stays on the stack for the call (§1.4: argument passing
// is a copy into a longer-lived place)
static void emit_arg_kept(Expr *v) {
  Ty *t = v->ty;
  emit_expr(v);
  if (!ty_has_managed(t)) return;
  WFunc *f = E.cur.wf;
  if (agg_is_aggregate(t)) {
    size_t n = agg_slot_count(t);
    uint32_t base = (uint32_t)(f->nparams + f->nlocals);
    for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(t, k));
    for (size_t k = n; k > 0; k--) wset_local(f, base + k - 1);
    em_retain_value_slots(t, base);
    for (size_t k = 0; k < n; k++) wget_local(f, base + k);
    return;
  }
  uint32_t tmp = em_temp(t);
  wset_local(f, tmp);
  em_keep_local(t, tmp, true); // the copy into the callee is kept
  wget_local(f, tmp);
}

static void emit_arg_kept(Expr *v);
void emit_arg_kept_pub(Expr *v) { emit_arg_kept(v); }

static void emit_call(Expr *e) {
  ESem *s = e->sem;
  WFunc *f = E.cur.wf;
  if (!s) em_err(e->span, "internal: call without resolution");
  if (s->k == ES_INTRIN) {
    // format-family ids from the checker: 1 printf, 2 format, 3
    // eprintf, 4 len, 5 panic, 6 assert, 7 exit
    uintptr_t id = (uintptr_t)s->p;
    if (id == 1) {
      emit_printf(e, 1);
      return;
    }
    if (id == 2) {
      emit_format(e);
      return;
    }
    if (id == 3) {
      emit_printf(e, 2);
      return;
    }
    if (id == 4) { // len: the packed pair's low half
      emit_expr(e->u.call.args[0].val);
      wop(f, OP_I32_WRAP_I64);
      return;
    }
    if (id == 5) {
      emit_expr(e->u.call.args[0].val);
      wcall(f, E.k.panic);
      wunreachable(f);
      return;
    }
    if (id == 6) { // assert: panic when the condition is false
      uint32_t c = em_stage(e->u.call.args[0].val);
      wget_local(f, c);
      wop(f, OP_I32_EQZ);
      wif_void(f);
      if (e->u.call.nargs == 2) {
        emit_expr(e->u.call.args[1].val);
      } else {
        wop(f, OP_I64_CONST);
        uint32_t off = wpool_str(E.m, "assertion failed", 16);
        w_leb_i64(f, (int64_t)(((uint64_t)off << 32) | 16));
      }
      wcall(f, E.k.panic);
      wunreachable(f);
      wend(f);
      return;
    }
    if (id == 7) {
      emit_expr(e->u.call.args[0].val);
      wcall(f, E.k.exit);
      wunreachable(f);
      return;
    }
    if (id == 10) { // weak.from: wrc += 1, the box rides as the weak
      emit_expr(e->u.call.args[0].val);
      wcall(f, E.k.weak_new);
      return;
    }
    if (id == 9) { // weak.get -> ?*T (tag, payload slots)
      emit_expr(e->u.call.callee->u.field.base);
      wcall(f, E.k.weak_get);
      return;
    }
    em_err(e->span, "intrinsic not emittable in this wave");
  }
  if (s->k == ES_DYNMETH) {
    // virtual dispatch: unpack (obj, vtable_id) from the receiver's
    // fat pair, load the table index from the vtable blob, and ride
    // call_indirect (index on top)
    Expr *base = e->u.call.callee->u.field.base;
    uint32_t d = em_stage(base);
    size_t slot = (size_t)(uintptr_t)s->p2 - 1;
    // receiver param 0: the object pointer
    wget_local(f, d);
    wop(f, OP_I32_WRAP_I64);
    for (size_t i = 0; i < e->u.call.nargs; i++)
      emit_arg_kept(e->u.call.args[i].val);
    // table idx = [VTBASE + vtid*64 + slot*4]
    wget_local(f, d);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wop_i32(f, OP_I32_CONST, 6);
    wop(f, OP_I32_SHL);
    wop_i32(f, OP_I32_CONST, (int32_t)g_vtbase);
    wop(f, OP_I32_ADD);
    wop_i32(f, OP_I32_CONST, (int32_t)(slot * 4));
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_LOAD, 2, 0);
    // the interned signature: receiver i32 + arg lanes -> ret lanes
    Ty *dt = base->ty;
    Decl *td = (Decl *)dt->decl;
    {
      extern Ck *em_ck(void);
      Ck *ck = em_ck();
      Module *thome = ((Symbol *)td->sem)->home;
      TraitSig *sg = &td->u.trait.sigs[slot];
      bool vs = ck->vsub.on;
      ck->vsub.on = false;
      ValType ps[36];
      size_t np = 0;
      ps[np++] = VT_I32;
      for (size_t i = 0; i + 1 < sg->nparams && np < 35; i++) {
        Ty *pt = ck_resolve_type(ck, thome, sg->params[i + 1].ty, NULL);
        ps[np++] = lane_of(pt);
      }
      ValType rs[4];
      size_t nr = 0;
      if (sg->ret) {
        Ty *rt = ck_resolve_type(ck, thome, sg->ret, NULL);
        if (!ty_eq(rt, ty_unit()))
          rs[nr++] = lane_of(rt);
      }
      ck->vsub.on = vs;
      uint32_t tidx = wmod_intern_type(E.m, ps, np, nr ? rs : NULL, nr);
      wcall_indirect(f, tidx, 0);
    }
    return;
  }
  FnSym *fn = s->p;

  if (fn->intrinsic) {
    Sym n = fn->name;
    if (n == sym_cstr(E.ar, "printf")) {
      emit_printf(e, 1);
      return;
    }
    if (n == sym_cstr(E.ar, "eprintf")) {
      emit_printf(e, 2);
      return;
    }
    if (n == sym_cstr(E.ar, "panic")) {
      emit_expr(e->u.call.args[0].val);
      wcall(f, E.k.panic);
      wunreachable(f);
      return;
    }
    if (n == sym_cstr(E.ar, "exit")) {
      emit_expr(e->u.call.args[0].val);
      wcall(f, E.k.exit);
      wunreachable(f);
      return;
    }
    if (n == sym_cstr(E.ar, "len")) {
      emit_expr(e->u.call.args[0].val);
      wop(f, OP_I32_WRAP_I64); // packed length half
      return;
    }
    if (n == sym_cstr(E.ar, "__f32_text") ||
        n == sym_cstr(E.ar, "__f64_text")) {
      // kernel float text: %.9g / %.17g (f32 promotes exact)
      bool f32 = n == sym_cstr(E.ar, "__f32_text");
      emit_expr(e->u.call.args[0].val);
      if (f32) wop(f, OP_F64_PROMOTE_F32);
      wop_i32(f, OP_I32_CONST, f32 ? 9 : 17);
      wcall(f, E.k.ftoa);
      return;
    }
    em_err(e->span, "intrinsic '%s' not emittable in this wave", n);
  }

  WFunc *t = map_get(&E.fn_of, (Sym)fn);
  if (!t) em_err(e->span, "internal: no wasm fn for '%s'", fn->name);
  size_t fixed = fn->nparams;
  if (fn->variadic) {
    // rest args materialize into a fresh slice passed as the packed
    // final parameter (spec: T... is []T in the body)
    fixed = fn->nparams - 1;
    size_t nrest = e->u.call.nargs > fixed ? e->u.call.nargs - fixed : 0;
    Ty *et = fn->params[fn->nparams - 1];
    wop_i32(f, OP_I32_CONST, (int32_t)nrest);
    uint32_t nl = em_temp(ty_int(IW_USIZE));
    wset_local(f, nl);
    uint32_t blk = (uint32_t)(f->nparams + f->nlocals);
    wlocal(f, VT_I32);
    wget_local(f, nl);
    wop_i32(f, OP_I32_CONST, (int32_t)em_elem_size(et));
    wop(f, OP_I32_MUL);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wcall(f, E.k.alloc);
    wset_local(f, blk);
    wget_local(f, blk);
    wop_i32(f, OP_I32_CONST, 1);
    wmem(f, OP_I32_STORE, 2, 0);
    wget_local(f, blk);
    wop_i32(f, OP_I32_CONST, 0);
    wmem(f, OP_I32_STORE, 2, 4);
    wget_local(f, blk);
    wop_i32(f, OP_I32_CONST,
            (int32_t)em_drop_walker(ty_slice(et)));
    wmem(f, OP_I32_STORE, 2, 8);
    wget_local(f, blk);
    wget_local(f, nl);
    wmem(f, OP_I32_STORE, 2, 12);
    wget_local(f, blk); // cap == len (exact-size block)
    wget_local(f, nl);
    wop_i32(f, OP_I32_CONST, (int32_t)em_elem_size(et));
    wop(f, OP_I32_MUL);
    wmem(f, OP_I32_STORE, 2, 16);
    for (size_t i = 0; i < nrest; i++) {
      uint32_t a = em_temp(ty_int(IW_I32));
      wget_local(f, blk);
      wop_i32(f, OP_I32_CONST,
              (int32_t)(K_DATA_HDR + i * em_elem_size(et)));
      wop(f, OP_I32_ADD);
      wset_local(f, a);
      emit_expr(e->u.call.args[fixed + i].val);
      em_store_elem_staged(et, a, em_stage_elem_staged(et));
    }
    // pass fixed args, then the packed pair
    if (s->k == ES_METH && fn->is_method &&
        e->u.call.callee->k == X_FIELD)
      emit_arg_kept(e->u.call.callee->u.field.base);
    for (size_t i = 0; i < fixed; i++)
      emit_arg_kept(e->u.call.args[i].val);
    if (ty_has_managed(ty_slice(et))) {
      // the callee's slice param is kept by the call (arg law)
      wop_i32(f, OP_I32_CONST, K_DATA_HDR);
      wget_local(f, blk);
      wop(f, OP_I32_ADD);
      wop(f, OP_I64_EXTEND_I32_U);
      wop_i64(f, OP_I64_CONST, 32);
      wop(f, OP_I64_SHL);
      wget_local(f, nl);
      wop(f, OP_I64_EXTEND_I32_U);
      wop(f, OP_I64_OR);
      uint32_t pk = em_temp(ty_slice(et));
      wset_local(f, pk);
      wget_local(f, pk);
      wop_i64(f, OP_I64_CONST, 32);
      wop(f, OP_I64_SHR_U);
      wop(f, OP_I32_WRAP_I64);
      wcall(f, E.k.dretain);
      wget_local(f, pk);
    } else {
      wop_i32(f, OP_I32_CONST, K_DATA_HDR);
      wget_local(f, blk);
      wop(f, OP_I32_ADD);
      wop(f, OP_I64_EXTEND_I32_U);
      wop_i64(f, OP_I64_CONST, 32);
      wop(f, OP_I64_SHL);
      wget_local(f, nl);
      wop(f, OP_I64_EXTEND_I32_U);
      wop(f, OP_I64_OR);
    }
    wcall(f, t);
    return;
  }
  if (s->k == ES_METH && fn->is_method && e->u.call.callee->k == X_FIELD)
    emit_arg_kept(e->u.call.callee->u.field.base); // receiver first
  for (size_t i = 0; i < e->u.call.nargs; i++)
    emit_arg_kept(e->u.call.args[i].val);
  wcall(f, t);
}

void emit_const_value(void *cv, Ty *t) {
  CVal *v = cv;
  WFunc *f = E.cur.wf;
  switch (v->k) {
    case 1:
      if (lane_of(t) == VT_I64) {
        wop(f, OP_I64_CONST);
        w_leb_i64(f, (int64_t)v->i);
      } else {
        wop_i32(f, OP_I32_CONST, (int32_t)(uint32_t)v->i);
      }
      break;
    case 2:
      if (t->w == FW_F32) wop_f32(f, OP_F32_CONST, (float)v->f);
      else wop_f64(f, OP_F64_CONST, v->f);
      break;
    case 3:
      wop_i32(f, OP_I32_CONST, v->b ? 1 : 0);
      break;
    case 4:
      push_str_lit(v->s, v->slen);
      break;
    default:
      d_err(NOSPAN, "internal: const value kind %d", v->k);
  }
}

static void emit_stmt_chain(Stmt *s);
void emit_expr(Expr *e) {
  WFunc *f = E.cur.wf;
  // *T -> dyn: emit the underlying pointer, then pack the fat pair
  // (vtable_id << 32 | obj)
  if (e->sem && ((ESem *)e->sem)->k == ES_DYNCOERCE) {
    ESem *co = e->sem;
    Vt *vt = co->p;
    ESem **pair = co->p2;
    wop_i64(f, OP_I64_CONST, (int64_t)((uint64_t)vt->id << 32));
    ESem *saved_sem = e->sem;
    Ty *saved_ty = e->ty;
    e->sem = (ESem *)pair[0];
    e->ty = (Ty *)pair[1];
    emit_expr(e); // the *T pointer (i32)
    e->sem = saved_sem;
    e->ty = saved_ty;
    wop(f, OP_I64_EXTEND_I32_U);
    wop(f, OP_I64_OR);
    return;
  }
  switch (e->k) {
    case X_INT: {
      uint64_t v = e->u.lint.v;
      if (lane_of(e->ty) == VT_I64) {
        wop(f, OP_I64_CONST);
        w_leb_i64(f, (int64_t)v);
      } else {
        wop_i32(f, OP_I32_CONST, (int32_t)(uint32_t)v);
      }
      break;
    }
    case X_FLOAT: {
      double d = e->u.lfloat.v;
      if (e->ty && e->ty->w == FW_F32) wop_f32(f, OP_F32_CONST, (float)d);
      else wop_f64(f, OP_F64_CONST, d);
      break;
    }
    case X_BOOL:
      wop_i32(f, OP_I32_CONST, e->u.lbool.v ? 1 : 0);
      break;
    case X_STRING:
      push_str_lit(e->u.lstr.v, e->u.lstr.len);
      break;
    case X_IDENT: {
      ESem *s = e->sem;
      if (s->k == ES_LOCAL) {
        Local *l = s->p;
        if (agg_is_aggregate(l->ty)) {
          uint32_t base = em_struct_local(l);
          size_t n = agg_slot_count(l->ty);
          for (size_t k = 0; k < n; k++)
            wget_local(f, base + k);
        } else {
          wget_local(f, local_of(l));
        }
      } else if (s->k == ES_SYM && ((Symbol *)s->p)->k == SY_CONST) {
        Symbol *sym = s->p;
        void *cv = ck_const_value_of(sym->decl);
        if (!cv) em_err(e->span, "internal: const without a folded value");
        emit_const_value(cv, sym->ty);
      } else {
        em_err(e->span, "this name form lands in a later emit wave");
      }
      break;
    }
    case X_BIN: emit_binop(e); break;
    case X_UN: {
      Ty *t = e->u.un.e->ty;
      if (e->u.un.op == OP_NEG) {
        uint32_t v = em_stage(e->u.un.e);
        if (t->k == TY_FLOAT) {
          wget_local(f, v);
          wop(f, t->w == FW_F32 ? OP_F32_NEG : OP_F64_NEG);
        } else if (lane_of(t) == VT_I64) {
          wop_i64(f, OP_I64_CONST, 0);
          wget_local(f, v);
          wop(f, OP_I64_SUB);
        } else {
          wop_i32(f, OP_I32_CONST, 0);
          wget_local(f, v);
          wop(f, OP_I32_SUB);
          mask_to_width(t);
        }
      } else if (e->u.un.op == OP_NOT) {
        emit_expr(e->u.un.e);
        wop(f, OP_I32_EQZ);
      } else if (e->u.un.op == OP_BNOT) {
        uint32_t v = em_stage(e->u.un.e);
        if (lane_of(t) == VT_I64) {
          wop_i64(f, OP_I64_CONST, -1);
          wget_local(f, v);
          wop(f, OP_I64_XOR);
        } else {
          wop_i32(f, OP_I32_CONST, -1);
          wget_local(f, v);
          wop(f, OP_I32_XOR);
        }
        mask_to_width(t);
      } else if (e->u.un.op == OP_DEREF) {
        // *new rides the star-new path; *p loads the payload
        if (e->u.un.e->k == X_NEW) {
          extern void em_emit_star_new(Expr * e);
          Expr *wrap = e->u.un.e;
          // the X_NEW's own ty is *T; the wrapper's ty is T
          em_emit_star_new(wrap);
          break;
        }
        extern void em_emit_deref(Expr * e);
        em_emit_deref(e);
        break;
      } else {
        em_err(e->span, "unary form lands in a later emit wave");
      }
      break;
    }
    case X_AS: {
      Ty *ft = e->u.as_.e->ty, *tt = e->ty;
      if (ft->k == TY_ENUM && tt->k == TY_INT) {
        emit_enum_as_tag(e);
        break;
      }
      ValType fl = lane_of(ft), tl = lane_of(tt);
      uint32_t v = em_stage(e->u.as_.e);
      wget_local(f, v);
      if (ft->k == TY_INT && tt->k == TY_INT) {
        if (fl == VT_I32 && tl == VT_I64)
          wop(f, em_is_signed(ft) ? OP_I64_EXTEND_I32_S : OP_I64_EXTEND_I32_U);
        else if (fl == VT_I64 && tl == VT_I32)
          wop(f, OP_I32_WRAP_I64);
        else {
          // sub-word target: wrap via the 32-bit lane mask
          if (tl != fl) wop(f, OP_NOP);
        }
        mask_to_width(tt);
      } else if (ft->k == TY_INT && tt->k == TY_FLOAT) {
        if (fl == VT_I32) {
          if (em_is_signed(ft) && em_width_bits(ft) < 32) {
            wdrop(f);
            wget_local(f, v);
            sext_to_width(ft);
          }
          wop(f, em_is_signed(ft) ? (tl == VT_F32 ? OP_F32_CONVERT_I32_S
                                               : OP_F64_CONVERT_I32_S)
                               : (tl == VT_F32 ? OP_F32_CONVERT_I32_U
                                               : OP_F64_CONVERT_I32_U));
        } else {
          wop(f, em_is_signed(ft) ? (tl == VT_F32 ? OP_F32_CONVERT_I64_S
                                               : OP_F64_CONVERT_I64_S)
                               : (tl == VT_F32 ? OP_F32_CONVERT_I64_U
                                               : OP_F64_CONVERT_I64_U));
        }
      } else if (ft->k == TY_FLOAT && tt->k == TY_INT) {
        if (fl == VT_F32)
          wop(f, tl == VT_I32 ? (em_is_signed(tt) ? OP_I32_TRUNC_F32_S : OP_I32_TRUNC_F32_U)
                              : (em_is_signed(tt) ? OP_I64_TRUNC_F32_S : OP_I64_TRUNC_F32_U));
        else
          wop(f, tl == VT_I32 ? (em_is_signed(tt) ? OP_I32_TRUNC_F64_S : OP_I32_TRUNC_F64_U)
                              : (em_is_signed(tt) ? OP_I64_TRUNC_F64_S : OP_I64_TRUNC_F64_U));
        if (tl == VT_I32) mask_to_width(tt);
      } else if (ft->k == TY_FLOAT && tt->k == TY_FLOAT) {
        if (fl == VT_F64 && tl == VT_F32) wop(f, OP_F32_DEMOTE_F64);
        else if (fl == VT_F32 && tl == VT_F64) wop(f, OP_F64_PROMOTE_F32);
      } else {
        em_err(e->span, "conversion lands in a later emit wave");
      }
      break;
    }
    case X_CALL: {
      ESem *cs = e->sem;
      if (cs && cs->k == ES_VARIANT) {
        emit_enum_ctor(e);
        break;
      }
      // a call through a fn-typed VALUE (closure or fn local)
      if ((!cs || (cs->k != ES_FNSYM && cs->k != ES_METH &&
                   cs->k != ES_INTRIN && cs->k != ES_EQ_IMPL &&
                   cs->k != ES_ORD_IMPL)) &&
          e->u.call.callee->ty && e->u.call.callee->ty->k == TY_FN) {
        extern void emit_indirect_call(Expr * e);
        emit_indirect_call(e);
        break;
      }
      emit_call(e);
      break;
    }
    case X_Q:
      emit_q(e);
      break;
    case X_BLOCK: {
      // expression block: statements, then the tail's value rides the
      // stack out; the frame's defers/releases emit after it (pure)
      Block *b = e->u.block.b;
      BlockFrame fr = {0};
      APUSH_AR(E.ar, E.bframes, E.nbframes, fr);
      E.cur_block_owned = NULL;
      E.cur_block_nowned = 0;
      WFunc *f2 = E.cur.wf;
      for (size_t i = 0; i < b->nstmts; i++)
        emit_stmt_chain(b->stmts[i]);
      if (b->tail) emit_expr(b->tail);
      BlockFrame *top = &E.bframes[E.nbframes - 1];
      for (size_t i = top->ndefers; i > 0; i--)
        emit_stmt_chain(top->defers[i - 1]);
      for (size_t i = top->nowned; i > 0; i--)
        em_release_local(top->owned[i - 1]);
      E.nbframes--;
      if (E.nbframes) {
        E.cur_block_owned = E.bframes[E.nbframes - 1].owned;
        E.cur_block_nowned = E.bframes[E.nbframes - 1].nowned;
      } else {
        E.cur_block_owned = NULL;
        E.cur_block_nowned = 0;
      }
      (void)f2;
      break;
    }
    case X_IF: {
      uint32_t c = em_stage(e->u.if_.cond);
      if (agg_is_aggregate(e->ty)) {
        // aggregates cannot ride an if result: stage both arms into
        // a slot-block temp, then push it
        size_t n = agg_slot_count(e->ty);
        uint32_t base = (uint32_t)(f->nparams + f->nlocals);
        for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(e->ty, k));
        wget_local(f, c);
        wif_void(f);
        emit_expr(e->u.if_.then);
        for (size_t k = n; k > 0; k--) wset_local(f, base + k - 1);
        welse(f);
        emit_expr(e->u.if_.els);
        for (size_t k = n; k > 0; k--) wset_local(f, base + k - 1);
        wend(f);
        for (size_t k = 0; k < n; k++) wget_local(f, base + k);
        break;
      }
      wget_local(f, c);
      wop(f, OP_IF);
      buf_putc(&f->body, lane_of(e->ty) == VT_I64 ? 0x7E
                    : lane_of(e->ty) == VT_F32 ? 0x7D
                    : lane_of(e->ty) == VT_F64 ? 0x7C : 0x7F);
      emit_expr(e->u.if_.then);
      welse(f);
      emit_expr(e->u.if_.els);
      wend(f);
      break;
    }
    case X_CLOSURE:
      emit_closure(e);
      break;
    default:
      emit_expr_agg(e); // aggregates/rc/slices/match (emit2.c)
  }
}

// ------------------------------------------------------------ stmts

static void emit_stmt_chain(Stmt *s);
static void emit_block_inner(Block *b);
static void emit_block(Block *b);
static bool em_is_self_tail(FnSym *fn, Stmt *s);
static Ty *em_param_ty(FnSym *fn, size_t i);
void em_emit_stmt(Stmt *s) { emit_stmt_chain(s); }
void em_emit_block(Block *b) { emit_block(b); }

// record l as owned by the innermost live block (the frame tracks
// the array because arena pushes may move it)
void em_block_own(Local *l) {
  APUSH_AR(E.ar, E.cur_block_owned, E.cur_block_nowned, l);
  if (E.nbframes) {
    E.bframes[E.nbframes - 1].owned = E.cur_block_owned;
    E.bframes[E.nbframes - 1].nowned = E.cur_block_nowned;
  }
}

// release the params (LIFO) — the callee-owned copies die at exit
static void em_release_params(void) {
  FnSym *fn = E.cur.fn;
  if (!fn || !fn->param_locals) return;
  for (size_t i = fn->nparams; i > 0; i--)
    if (fn->param_locals[i - 1]) em_release_local(fn->param_locals[i - 1]);
}

// run this block's defers (LIFO), release its owned bindings (LIFO),
// and pop it — the single block-exit path
static void em_pop_frame(void) {
  BlockFrame *top = &E.bframes[E.nbframes - 1];
  for (size_t i = top->ndefers; i > 0; i--)
    emit_stmt_chain(top->defers[i - 1]);
  for (size_t i = top->nowned; i > 0; i--)
    em_release_local(top->owned[i - 1]);
  E.nbframes--;
  if (E.nbframes) {
    E.cur_block_owned = E.bframes[E.nbframes - 1].owned;
    E.cur_block_nowned = E.bframes[E.nbframes - 1].nowned;
  } else {
    E.cur_block_owned = NULL;
    E.cur_block_nowned = 0;
  }
}

// unwind every live block frame (innermost first: defers, then the
// frame's owned bindings), then the params — every return path.
// Pure emission: the frames stay live for their own block-exit code
// (those bytes are unreachable on the return path, which is fine).
void em_unwind_return(void) {
  for (size_t fi = E.nbframes; fi > 0; fi--) {
    BlockFrame *fr = &E.bframes[fi - 1];
    for (size_t i = fr->ndefers; i > 0; i--)
      emit_stmt_chain(fr->defers[i - 1]);
    for (size_t i = fr->nowned; i > 0; i--)
      em_release_local(fr->owned[i - 1]);
  }
  em_release_params();
}

// the next block pushed is a loop body (break/continue unwind
// through it, its frame included)
static bool em_next_is_loop;

static void emit_block_inner(Block *b) {
  WFunc *f = E.cur.wf;
  for (size_t i = 0; i < b->nstmts; i++)
    emit_stmt_chain(b->stmts[i]);
  if (b->tail) {
    emit_expr(b->tail);
    wret(f);
  }
}

static void emit_block(Block *b) {
  // push a frame; the list snapshot lives in the frame because
  // nested pushes may move the array
  BlockFrame fr = {0};
  fr.is_loop_body = em_next_is_loop;
  em_next_is_loop = false;
  APUSH_AR(E.ar, E.bframes, E.nbframes, fr);
  E.cur_block_owned = NULL;
  E.cur_block_nowned = 0;
  emit_block_inner(b);
  em_pop_frame();
}

// one statement; else-if chains nest through here
static void emit_stmt_chain(Stmt *s) {
  WFunc *f = E.cur.wf;
  switch (s->k) {
    case S_LET: {
      Local *l = s->sem;
      if (agg_is_aggregate(l->ty)) {
        emit_expr(s->u.let_.init);
        // the value rides N slots on the stack; store them in order
        uint32_t base = em_struct_local(l);
        size_t n = agg_slot_count(l->ty);
        for (size_t k = n; k > 0; k--)
          wset_local(f, base + k - 1);
        extern void em_retain_local(Local * l);
        em_retain_local(l); // managed slots are kept by the binding
        em_block_own(l);
        break;
      }
      uint32_t idx = local_of(l);
      emit_expr(s->u.let_.init);
      wset_local(f, idx);
      extern void em_retain_local(Local * l);
      em_retain_local(l);
      em_block_own(l);
      break;
    }
    case S_ASSIGN: {
      if (s->u.assign.target->k != X_IDENT) {
        emit_stmt_chain_agg(s); // field/element stores (emit2.c)
        break;
      }
      ESem *tsem = s->u.assign.target->sem;
      Local *l = tsem && tsem->k == ES_LOCAL ? tsem->p : NULL;
      if (!l) em_err(s->span, "internal: assignment target unbound");
      Ty *t = l->ty;
      // the amortized append (B7.3): the single-tail shapes
      //   s += e            (compound)
      //   s = s + e         (plain, the RHS spine's leftmost leaf is
      //                     the target itself)
      // ride $w_append — the result arrives owned (the kernel takes
      // the old ref), so no retain/release dance around the store
      if (t->k == TY_STRING && !s->u.assign.plain &&
          s->u.assign.op == OP_ADD) {
        uint32_t tail = em_stage(s->u.assign.val);
        wget_local(f, local_of(l));
        wget_local(f, tail);
        wcall(f, E.k.append);
        wset_local(f, local_of(l));
        break;
      }
      if (t->k == TY_STRING && s->u.assign.plain &&
          s->u.assign.val->k == X_BIN &&
          s->u.assign.val->u.bin.op == OP_ADD) {
        Expr *leaves[64];
        size_t nleaves =
            em_collect_cat_spine(s->u.assign.val, leaves, 64);
        if (nleaves > 1 && leaves[0]->k == X_IDENT && leaves[0]->sem &&
            ((ESem *)leaves[0]->sem)->k == ES_LOCAL &&
            ((ESem *)leaves[0]->sem)->p == (void *)l) {
          uint32_t tmps[64];
          for (size_t i = 1; i < nleaves; i++)
            tmps[i] = em_stage(leaves[i]);
          uint32_t tail;
          if (nleaves == 2) {
            tail = tmps[1];
          } else {
            tail = (uint32_t)(f->nparams + f->nlocals);
            wlocal(f, VT_I64);
            em_cat_flat(tmps + 1, nleaves - 1);
            wset_local(f, tail);
          }
          wget_local(f, local_of(l));
          wget_local(f, tail);
          wcall(f, E.k.append);
          wset_local(f, local_of(l));
          break;
        }
      }
      if (s->u.assign.plain) {
        if (agg_is_aggregate(t)) {
          // multi-slot rebind: stage the old value, emit the new,
          // store the slots, keep the new / release the old (the
          // binding always owns its current value — same law as the
          // field stores in emit2.c)
          size_t n = agg_slot_count(t);
          uint32_t base = em_struct_local(l);
          uint32_t obase = (uint32_t)(f->nparams + f->nlocals);
          for (size_t k = 0; k < n; k++)
            wlocal(f, agg_slot_lane(t, k));
          for (size_t k = 0; k < n; k++) {
            wget_local(f, base + k);
            wset_local(f, obase + k);
          }
          emit_expr(s->u.assign.val);
          for (size_t k = n; k > 0; k--)
            wset_local(f, base + k - 1);
          extern void em_retain_value_slots(Ty * t, uint32_t base);
          extern void em_release_value_slots(Ty * t, uint32_t base);
          em_retain_value_slots(t, base);
          em_release_value_slots(t, obase);
          break;
        }
        emit_expr(s->u.assign.val);
        wset_local(f, local_of(l));
      } else {
        // compound: load, op, store — staged operands
        uint32_t r = em_stage(s->u.assign.val);
        uint32_t lv = local_of(l);
        OpKind op = s->u.assign.op;
        ValType lane = lane_of(t);
        wget_local(f, lv);
        wget_local(f, r);
        switch (op) {
          case OP_ADD: wop(f, lane == VT_I64 ? OP_I64_ADD : lane == VT_F32 ? OP_F32_ADD : lane == VT_F64 ? OP_F64_ADD : OP_I32_ADD); break;
          case OP_SUB: wop(f, lane == VT_I64 ? OP_I64_SUB : lane == VT_F32 ? OP_F32_SUB : lane == VT_F64 ? OP_F64_SUB : OP_I32_SUB); break;
          case OP_MUL: wop(f, lane == VT_I64 ? OP_I64_MUL : lane == VT_F32 ? OP_F32_MUL : lane == VT_F64 ? OP_F64_MUL : OP_I32_MUL); break;
          case OP_DIV: case OP_MOD: {
            if (t->k == TY_FLOAT) {
              // IEEE division never traps; [old, r] already staged
              wop(f, t->w == FW_F32 ? OP_F32_DIV : OP_F64_DIV);
              break;
            }
            // zero check first
            wget_local(f, r);
            if (lane == VT_I64) wop(f, OP_I64_EQZ);
            else wop(f, OP_I32_EQZ);
            wif_void(f);
            wop(f, OP_I64_CONST);
            {
              uint32_t off = wpool_str(E.m, "division by zero", 16);
              w_leb_i64(f, (int64_t)(((uint64_t)off << 32) | 16));
            }
            wcall(f, E.k.panic);
            wunreachable(f);
            wend(f);
            bool sg = em_is_signed(t);
            wget_local(f, lv);
            wget_local(f, r);
            wop(f, lane == VT_I64
                       ? (op == OP_DIV ? (sg ? OP_I64_DIV_S : OP_I64_DIV_U)
                                       : (sg ? OP_I64_REM_S : OP_I64_REM_U))
                       : (op == OP_DIV ? (sg ? OP_I32_DIV_S : OP_I32_DIV_U)
                                       : (sg ? OP_I32_REM_S : OP_I32_REM_U)));
            break;
          }
          case OP_AND: wop(f, lane == VT_I64 ? OP_I64_AND : OP_I32_AND); break;
          case OP_OR: wop(f, lane == VT_I64 ? OP_I64_OR : OP_I32_OR); break;
          case OP_XOR: wop(f, lane == VT_I64 ? OP_I64_XOR : OP_I32_XOR); break;
          case OP_SHL: case OP_SHR: {
            // [old, r] ride the stack from the shared prefix: stage
            // both, then apply the shift-mask law
            uint32_t rt = em_temp(t);
            uint32_t lt = em_temp(t);
            wset_local(f, rt);
            wset_local(f, lt);
            em_shift_operands(t, op, lt, rt);
            break;
          }
          default:
            em_err(s->span, "compound op lands in a later wave");
        }
        mask_to_width(t);
        wset_local(f, lv);
      }
      break;
    }
    case S_EXPR: {
      Ty *t = s->u.expr.e->ty;
      emit_expr(s->u.expr.e);
      if (!t || (t->k != TY_UNIT)) wdrop(f);
      break;
    }
    case S_RETURN: {
      if (em_is_self_tail(E.cur.fn, s) && E.tco_anchor >= 0) {
        // self tail call: the args become the new params, restart
        Expr *call = s->u.ret.val;
        FnSym *fn = E.cur.fn;
        // slot-assign per param: staged args (kept per the arg law)
        uint32_t slot = 0;
        for (size_t i = 0; i < fn->nparams; i++) {
          Ty *pt = em_param_ty(fn, i);
          size_t n = agg_is_aggregate(pt) ? agg_slot_count(pt) : 1;
          // the old param value dies first (the incoming value is
          // kept by emit_arg_kept, so self-passing is safe)
          if (fn->param_locals && fn->param_locals[i])
            em_release_local(fn->param_locals[i]);
          emit_arg_kept(call->u.call.args[i].val);
          for (size_t k = n; k > 0; k--)
            wset_local(f, slot + k - 1);
          slot += n;
        }
        wbr(f, (int32_t)f->nctrl - E.tco_anchor);
        break;
      }
      if (s->u.ret.val) {
        // stage the value, unwind the live scope, then return it
        Ty *rt = s->u.ret.val->ty;
        if (agg_is_aggregate(rt)) {
          size_t n = agg_slot_count(rt);
          uint32_t base = (uint32_t)(f->nparams + f->nlocals);
          for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(rt, k));
          emit_expr(s->u.ret.val);
          for (size_t k = n; k > 0; k--) wset_local(f, base + k - 1);
          em_unwind_return();
          for (size_t k = 0; k < n; k++) wget_local(f, base + k);
        } else {
          uint32_t tmp = em_temp(rt);
          emit_expr(s->u.ret.val);
          wset_local(f, tmp);
          em_unwind_return();
          wget_local(f, tmp);
        }
        wret(f);
      } else {
        em_unwind_return();
        wret(f);
      }
      break;
    }
    case S_IF: {
      // comptime-pruned: only the live branch is emitted
      if (s->u.if_.fold == 1) {
        emit_block(s->u.if_.then);
        break;
      }
      if (s->u.if_.fold == -1) {
        if (s->u.if_.else_if) emit_stmt_chain(s->u.if_.else_if);
        else if (s->u.if_.else_block) emit_block(s->u.if_.else_block);
        break;
      }
      uint32_t c = em_stage(s->u.if_.cond);
      wget_local(f, c);
      wif_void(f);
      emit_block(s->u.if_.then);
      if (s->u.if_.else_if || s->u.if_.else_block) {
        welse(f);
        if (s->u.if_.else_if) emit_stmt_chain(s->u.if_.else_if);
        else emit_block(s->u.if_.else_block);
      }
      wend(f);
      break;
    }
    case S_WHILE: {
      wblock(f, 0x40);
      wloop(f);
      uint32_t lc = f->nctrl;
      em_next_is_loop = true;
      size_t bf = E.nbframes + 1; // the body frame becomes #nbframes+1
      APUSH_AR(E.ar, E.loops, E.nloops,
               ((struct LoopInfo){.ctrl = lc,
                                  .label = s->u.while_.label,
                                  .body_frame = bf}));
      uint32_t c = em_stage(s->u.while_.cond);
      wget_local(f, c);
      wop(f, OP_I32_EQZ);
      wbr_if(f, 1);
      em_next_is_loop = true;
      emit_block(s->u.while_.body);
      wbr(f, 0);
      wend(f);
      wend(f);
      E.nloops--;
      break;
    }
    case S_LOOP: {
      wblock(f, 0x40);
      wloop(f);
      uint32_t lc = f->nctrl;
      em_next_is_loop = true;
      size_t bf = E.nbframes + 1;
      APUSH_AR(E.ar, E.loops, E.nloops,
               ((struct LoopInfo){.ctrl = lc,
                                  .label = s->u.loop_.label,
                                  .body_frame = bf}));
      em_next_is_loop = true;
      emit_block(s->u.loop_.body);
      wbr(f, 0);
      wend(f);
      wend(f);
      E.nloops--;
      break;
    }
    case S_DEFER: {
      // register the action on the innermost frame; every exit of
      // this block runs the defers LIFO (panic is noreturn and
      // never reaches an exit, so it skips them by construction)
      Stmt *act = arena_alloc(E.ar, sizeof(Stmt), 8);
      memset(act, 0, sizeof *act);
      act->span = s->span;
      if (s->u.defer_.is_assign) {
        act->k = S_ASSIGN;
        act->u.assign.target = s->u.defer_.target;
        act->u.assign.op = s->u.defer_.op;
        act->u.assign.val = s->u.defer_.val;
        act->u.assign.plain = s->u.defer_.plain;
      } else {
        act->k = S_EXPR;
        act->u.expr.e = s->u.defer_.val;
      }
      BlockFrame *fr = &E.bframes[E.nbframes - 1];
      APUSH_AR(E.ar, fr->defers, fr->ndefers, act);
      break;
    }
    case S_BREAK:
    case S_CONTINUE: {
      if (!E.nloops) em_err(s->span, "break/continue outside a loop");
      Sym want = s->k == S_BREAK ? s->u.brk.label : s->u.cont.label;
      size_t li = E.nloops; // innermost by default
      if (want) {
        li = 0;
        for (size_t j = E.nloops; j > 0; j--)
          if (E.loops[j - 1].label == want) {
            li = j;
            break;
          }
        if (!li) em_err(s->span, "unknown label '%s'", want);
      }
      // pure emission: run defers + release bindings of every block
      // frame down to (and including) the target loop's body frame
      size_t stop = E.loops[li - 1].body_frame - 1; // frames to keep
      for (size_t fi = E.nbframes; fi > stop; fi--) {
        BlockFrame *fr = &E.bframes[fi - 1];
        for (size_t i = fr->ndefers; i > 0; i--)
          emit_stmt_chain(fr->defers[i - 1]);
        for (size_t i = fr->nowned; i > 0; i--)
          em_release_local(fr->owned[i - 1]);
      }
      wbr(f, (int32_t)f->nctrl - (int32_t)E.loops[li - 1].ctrl +
                (s->k == S_BREAK ? 1 : 0));
      break;
    }
    default:
      emit_stmt_chain_agg(s); // aggregates/rc/defer/match (emit2.c)
  }
}

// ------------------------------------------------------------ reachability

typedef struct Reach {
  Map keep; // FnSym* -> 1
  FnSym **work;
  size_t nwork;
} Reach;

static void reach_expr(Reach *R, Expr *e);
static void reach_stmt(Reach *R, Stmt *s);
static void reach_block(Reach *R, Block *b) {
  if (!b) return;
  for (size_t i = 0; i < b->nstmts; i++) reach_stmt(R, b->stmts[i]);
  if (b->tail) reach_expr(R, b->tail);
}

static void reach_stmt(Reach *R, Stmt *s) {
  switch (s->k) {
    case S_LET: reach_expr(R, s->u.let_.init); break;
    case S_ASSIGN: reach_expr(R, s->u.assign.target); reach_expr(R, s->u.assign.val); break;
    case S_IF:
      if (s->u.if_.fold == 1) {
        reach_block(R, s->u.if_.then);
        break;
      }
      if (s->u.if_.fold == -1) {
        if (s->u.if_.else_if) reach_stmt(R, s->u.if_.else_if);
        else reach_block(R, s->u.if_.else_block);
        break;
      }
      reach_expr(R, s->u.if_.cond);
      reach_block(R, s->u.if_.then);
      if (s->u.if_.else_if) reach_stmt(R, s->u.if_.else_if);
      reach_block(R, s->u.if_.else_block);
      break;
    case S_WHILE:
      reach_expr(R, s->u.while_.cond);
      reach_block(R, s->u.while_.body);
      break;
    case S_LOOP: reach_block(R, s->u.loop_.body); break;
    case S_MATCH: {
      reach_expr(R, s->u.match.scrut);
      for (size_t i = 0; i < s->u.match.narms; i++) {
        if (s->u.match.arms[i].guard) reach_expr(R, s->u.match.arms[i].guard);
        if (s->u.match.arms[i].expr) reach_expr(R, s->u.match.arms[i].expr);
        reach_block(R, s->u.match.arms[i].body);
      }
      break;
    }
    case S_RETURN: if (s->u.ret.val) reach_expr(R, s->u.ret.val); break;
    case S_DEFER:
      if (s->u.defer_.is_assign) {
        reach_expr(R, s->u.defer_.target);
        reach_expr(R, s->u.defer_.val);
      } else {
        reach_expr(R, s->u.defer_.val);
      }
      break;
    case S_EXPR: reach_expr(R, s->u.expr.e); break;
    default: break;
  }
}

static void reach_expr(Reach *R, Expr *e) {
  if (!e) return;
  // resolved call targets join the reachable set
  ESem *es = e->sem;
  if (es && (es->k == ES_DYNCOERCE || es->k == ES_DYNMETH)) {
    // every vtable entry is reachable (the table rides the module)
    for (size_t i = 0; i < g_nvts; i++)
      for (size_t k = 0; k < g_vts[i].n; k++) {
        FnSym *ef = g_vts[i].entries[k];
        if (ef && ef->decl && ef->decl->u.fn.ngenerics == 0 &&
            !map_has(&R->keep, (Sym)ef)) {
          map_put(&R->keep, (Sym)ef, (void *)1);
          APUSH_AR(E.ar, R->work, R->nwork, ef);
        }
      }
  }
  if (es && (es->k == ES_FNSYM || es->k == ES_METH || es->k == ES_EQ_IMPL ||
             es->k == ES_ORD_IMPL)) {
    FnSym *f = es->p;
    // generic templates are never emitted — only their instances are
    if (f && f->decl && f->decl->u.fn.ngenerics == 0 &&
        !map_has(&R->keep, (Sym)f)) {
      map_put(&R->keep, (Sym)f, (void *)1);
      APUSH_AR(E.ar, R->work, R->nwork, f);
    }
  }
  switch (e->k) {
    case X_INT: case X_FLOAT: case X_BOOL: case X_STRING: case X_IDENT:
      break;
    case X_FIELD: reach_expr(R, e->u.field.base); break;
    case X_CALL: {
      reach_expr(R, e->u.call.callee);
      for (size_t i = 0; i < e->u.call.nargs; i++)
        reach_expr(R, e->u.call.args[i].val);
      break;
    }
    case X_INDEX:
      reach_expr(R, e->u.index.base);
      reach_expr(R, e->u.index.idx);
      break;
    case X_SLICE:
      reach_expr(R, e->u.slice.base);
      reach_expr(R, e->u.slice.lo);
      reach_expr(R, e->u.slice.hi);
      break;
    case X_BIN: reach_expr(R, e->u.bin.l); reach_expr(R, e->u.bin.r); break;
    case X_UN: reach_expr(R, e->u.un.e); break;
    case X_AS: reach_expr(R, e->u.as_.e); break;
    case X_NEW:
      for (size_t i = 0; i < e->u.new_.nfields; i++)
        reach_expr(R, e->u.new_.fields[i].val);
      break;
    case X_MAKE: reach_expr(R, e->u.make_.count); break;
    case X_CLOSURE: reach_block(R, e->u.closure.body); break;
    case X_Q: reach_expr(R, e->u.q.e); break;
    case X_IF:
      reach_expr(R, e->u.if_.cond);
      reach_expr(R, e->u.if_.then);
      reach_expr(R, e->u.if_.els);
      break;
    case X_MATCH:
      reach_expr(R, e->u.match.scrut);
      for (size_t i = 0; i < e->u.match.narms; i++) {
        if (e->u.match.arms[i].guard)
          reach_expr(R, e->u.match.arms[i].guard);
        if (e->u.match.arms[i].expr)
          reach_expr(R, e->u.match.arms[i].expr);
        reach_block(R, e->u.match.arms[i].body);
      }
      break;
    case X_ARRAY:
      for (size_t i = 0; i < e->u.array.nitems; i++)
        reach_expr(R, e->u.array.items[i]);
      break;
    case X_BLOCK: reach_block(R, e->u.block.b); break;
  }
}

// ------------------------------------------------------------ program

// a parameter's slot expansion; the variadic rest param rides its
// packed []T lane (one i64)
static Ty *em_param_ty(FnSym *fn, size_t i) {
  if (fn->variadic && i + 1 == fn->nparams) {
    return ty_slice(fn->params[i]);
  }
  return fn->params[i];
}

// a direct self tail call in return position (TCO scope: exactly
// boot's — direct self calls only, spec-observable)
static bool em_is_self_tail(FnSym *fn, Stmt *s) {
  if (s->k != S_RETURN || !s->u.ret.val) return false;
  Expr *v = s->u.ret.val;
  if (v->k != X_CALL) return false;
  ESem *cs = v->sem;
  if (!cs || (cs->k != ES_FNSYM)) return false;
  FnSym *t = cs->p;
  return t == fn && !fn->variadic && v->u.call.nargs == fn->nparams;
}

static bool tail_scan_stmt(FnSym *fn, Stmt *s);
static bool tail_scan_block(FnSym *fn, Block *b) {
  if (!b) return false;
  for (size_t i = 0; i < b->nstmts; i++)
    if (tail_scan_stmt(fn, b->stmts[i])) return true;
  if (b->tail) {
    // tail expressions returning the fn type may embed calls, but a
    // return-position call is statement-level only
  }
  return false;
}
static bool tail_scan_stmt(FnSym *fn, Stmt *s) {
  if (em_is_self_tail(fn, s)) return true;
  switch (s->k) {
    case S_IF:
      if (s->u.if_.fold == 1) return tail_scan_block(fn, s->u.if_.then);
      if (s->u.if_.fold == -1) {
        if (s->u.if_.else_if) return tail_scan_stmt(fn, s->u.if_.else_if);
        return s->u.if_.else_block ? tail_scan_block(fn, s->u.if_.else_block)
                                   : false;
      }
      if (tail_scan_block(fn, s->u.if_.then)) return true;
      if (s->u.if_.else_if) return tail_scan_stmt(fn, s->u.if_.else_if);
      return tail_scan_block(fn, s->u.if_.else_block);
    case S_WHILE: return tail_scan_block(fn, s->u.while_.body);
    case S_LOOP: return tail_scan_block(fn, s->u.loop_.body);
    case S_MATCH:
      for (size_t i = 0; i < s->u.match.narms; i++)
        if (tail_scan_block(fn, s->u.match.arms[i].body)) return true;
      return false;
    default: return false;
  }
}

// emit one fn body into its WFunc (param mapping, TCO wrap, defers);
// shared by module fns, impl fns, and generic instances
static void em_emit_fn_body(FnSym *f) {
  Arena *ar = E.ar;
  E.cur.fn = f;
  E.cur.wf = map_get(&E.fn_of, (Sym)f);
  map_init(&E.cur.local_idx, ar);
  // the checker's param Locals map onto the slot-expanded wasm
  // params (aggregates span their slot counts)
  {
    uint32_t slot = 0;
    for (size_t i = 0; i < f->nparams; i++) {
      Ty *pt = em_param_ty(f, i);
      size_t n = agg_is_aggregate(pt) ? agg_slot_count(pt) : 1;
      if (f->param_locals && f->param_locals[i])
        map_put(&E.cur.local_idx, (Sym)f->param_locals[i],
                (void *)(uintptr_t)(slot + 1));
      slot += n;
    }
  }
  E.tco_anchor = -1;
  if (tail_scan_block(f, f->decl->u.fn.body)) {
    wblock(E.cur.wf, 0x40);
    wloop(E.cur.wf);
    E.tco_anchor = (int32_t)E.cur.wf->nctrl;
  }
  emit_block(f->decl->u.fn.body);
  em_release_params(); // fallthrough exit (returns unwind above)
  if (E.tco_anchor >= 0) {
    wend(E.cur.wf);
    wend(E.cur.wf);
    wunreachable(E.cur.wf); // every exit is a return
    E.tco_anchor = -1;
  }
  wend(E.cur.wf);
}

uint8_t *emit_program(Arena *ar, ModGraph *g, size_t *out_len) {
  E.ar = ar;
  E.g = g;
  E.m = wmod_new(ar);
  map_init(&E.fn_of, ar);
  extern void em_init_ck(Arena * ar, ModGraph * g);
  em_init_ck(ar, g);
  kernel_emit(E.m, &E.k);
  // the vtable blob rides at a FIXED pool offset (call sites bake
  // the base at emission; contents land at finalize)
  if (g_nvts > 0) {
    E.m->pool_top = (E.m->pool_top + 7) & ~7u;
    g_vtbase = E.m->pool_top;
    E.m->pool_top += (uint32_t)((g_nvts * 64 + 7) & ~7ull);
  }
  extern void em_rc_emit(void);
  em_rc_emit();

  // reachability: only fns reachable from main are emitted
  Reach R = {0};
  map_init(&R.keep, ar);
  {
    Symbol *mainsym = symtab_get(g->root->sem, sym_cstr(ar, "main"));
    if (!mainsym || mainsym->k != SY_FN || !mainsym->fns)
      em_err(NOSPAN, "the entry module needs a fn main");
    map_put(&R.keep, (Sym)mainsym->fns, (void *)1);
    APUSH_AR(ar, R.work, R.nwork, mainsym->fns);
    while (R.nwork > 0) {
      FnSym *f = R.work[--R.nwork];
      if (f->decl && f->decl->u.fn.body) reach_block(&R, f->decl->u.fn.body);
    }
  }

  // generic instances, prep pass (creation order — deterministic,
  // first use): re-check each body under its substitution and fold
  // its reachability into the keep set. Instantiating may create
  // nested instances — loop to the fixpoint. Bodies re-instantiate
  // right before their own emission (the shared AST carries one
  // live checking at a time).
  {
    Ck *ck = em_ck();
    for (size_t i = 0; i < g_ninsts; i++) {
      ck_instantiate(ck, &g_insts[i]);
      if (g_insts[i].syn->decl && g_insts[i].syn->decl->u.fn.body)
        reach_block(&R, g_insts[i].syn->decl->u.fn.body);
    }
  }

  // declare every reachable user fn (calls may be forward)
  for (size_t mi = 0; mi < g->nloaded; mi++) {
    Module *m = g->loaded[mi];
    SymTab *st = m->sem;
    for (MapEnt *e = st->by_name.first; e; e = e->next) {
      Symbol *sym = e->val;
      if (sym->k != SY_FN || sym->home != m) continue;
      for (FnSym *f = sym->fns; f; f = f->next_same_name) {
        if (f->intrinsic || !map_has(&R.keep, (Sym)f)) continue;
        if (f->decl && f->decl->u.fn.ngenerics > 0) continue; // template
        ValType *params = arena_alloc(ar, 32 * sizeof(ValType), 8);
        size_t np = 0;
        for (size_t i = 0; i < f->nparams; i++) {
          Ty *pt = em_param_ty(f, i);
          size_t n = agg_is_aggregate(pt) ? agg_slot_count(pt) : 1;
          for (size_t k = 0; k < n && np < 32; k++)
            params[np++] = agg_is_aggregate(pt) ? agg_slot_lane(pt, k)
                                               : lane_of(pt);
        }
        ValType *results = arena_alloc(ar, 4 * sizeof(ValType), 8);
        size_t nr = 0;
        if (!ty_eq(f->ret, ty_unit())) {
          size_t n = agg_is_aggregate(f->ret) ? agg_slot_count(f->ret) : 1;
          for (size_t k = 0; k < n && nr < 4; k++)
            results[nr++] = agg_is_aggregate(f->ret) ? agg_slot_lane(f->ret, k)
                                                     : lane_of(f->ret);
        }
        WFunc *wf = wfunc_new(E.m, sym_cstr(ar, f->name), params, np,
                              nr ? results : NULL, nr);
        map_put(&E.fn_of, (Sym)f, wf);
      }
    }
    // impl-block members
    for (size_t i = 0; i < m->ndecls; i++) {
      Decl *d = m->decls[i];
      if (d->k != D_IMPL) continue;
      for (size_t j = 0; j < d->u.impl_.nfns; j++) {
        FnSym *f = d->u.impl_.fns[j]->sem;
        if (!f || map_has(&E.fn_of, (Sym)f)) continue;
        ValType params[32];
        size_t np = 0;
        for (size_t i2 = 0; i2 < f->nparams; i2++) {
          size_t n = agg_is_aggregate(f->params[i2])
                         ? agg_slot_count(f->params[i2]) : 1;
          for (size_t k = 0; k < n && np < 32; k++)
            params[np++] = agg_is_aggregate(f->params[i2])
                               ? agg_slot_lane(f->params[i2], k)
                               : lane_of(f->params[i2]);
        }
        ValType results[4];
        size_t nr = 0;
        if (!ty_eq(f->ret, ty_unit())) {
          size_t n = agg_is_aggregate(f->ret) ? agg_slot_count(f->ret) : 1;
          for (size_t k = 0; k < n && nr < 4; k++)
            results[nr++] = agg_is_aggregate(f->ret) ? agg_slot_lane(f->ret, k)
                                                     : lane_of(f->ret);
        }
        WFunc *wf = wfunc_new(E.m, sym_cstr(ar, f->name), params, np,
                              nr ? results : NULL, nr);
        map_put(&E.fn_of, (Sym)f, wf);
      }
    }
  }

  // instance WFuncs (after module fns; creation order)
  for (size_t i = 0; i < g_ninsts; i++) {
    FnSym *f = g_insts[i].syn;
    if (map_has(&E.fn_of, (Sym)f)) continue;
    ValType params[32];
    size_t np = 0;
    for (size_t i2 = 0; i2 < f->nparams; i2++) {
      size_t n = agg_is_aggregate(f->params[i2]) ? agg_slot_count(f->params[i2])
                                                 : 1;
      for (size_t k = 0; k < n && np < 32; k++)
        params[np++] = agg_is_aggregate(f->params[i2])
                           ? agg_slot_lane(f->params[i2], k)
                           : lane_of(f->params[i2]);
    }
    ValType results[4];
    size_t nr = 0;
    if (!ty_eq(f->ret, ty_unit())) {
      size_t n = agg_is_aggregate(f->ret) ? agg_slot_count(f->ret) : 1;
      for (size_t k = 0; k < n && nr < 4; k++)
        results[nr++] = agg_is_aggregate(f->ret) ? agg_slot_lane(f->ret, k)
                                                 : lane_of(f->ret);
    }
    WFunc *wf = wfunc_new(E.m, sym_fmt(ar, "%s$%zu", f->name, i), params, np,
                          nr ? results : NULL, nr);
    map_put(&E.fn_of, (Sym)f, wf);
  }

  // emit bodies (module order, decl order — deterministic)
  for (size_t mi = 0; mi < g->nloaded; mi++) {
    Module *m = g->loaded[mi];
    SymTab *st = m->sem;
    for (MapEnt *e = st->by_name.first; e; e = e->next) {
      Symbol *sym = e->val;
      if (sym->k != SY_FN || sym->home != m) continue;
      for (FnSym *f = sym->fns; f; f = f->next_same_name) {
        if (f->intrinsic || !f->decl || !f->decl->u.fn.body) continue;
        if (f->decl->u.fn.ngenerics > 0) continue; // template
        if (!map_has(&R.keep, (Sym)f)) continue;
        em_emit_fn_body(f);
      }
    }
    for (size_t i = 0; i < m->ndecls; i++) {
      Decl *d = m->decls[i];
      if (d->k != D_IMPL) continue;
      for (size_t j = 0; j < d->u.impl_.nfns; j++) {
        FnSym *f = d->u.impl_.fns[j]->sem;
        if (!f || !f->decl || !f->decl->u.fn.body) continue;
        if (!map_has(&R.keep, (Sym)f)) continue;
        WFunc *wf = map_get(&E.fn_of, (Sym)f);
        if (!wf) continue;
        em_emit_fn_body(f);
      }
    }
  }

  // instance bodies: re-instantiate (fresh sem for THIS instance)
  // then emit immediately — the shared AST carries one live checking
  // at a time
  {
    Ck *ck = em_ck();
    for (size_t i = 0; i < g_ninsts; i++) {
      ck_instantiate(ck, &g_insts[i]);
      em_emit_fn_body(g_insts[i].syn);
    }
  }



  // _start: main() -> exit(code)
  {
    Symbol *mainsym = symtab_get(g->root->sem, sym_cstr(ar, "main"));
    if (!mainsym || mainsym->k != SY_FN || !mainsym->fns)
      em_err(NOSPAN, "the entry module needs a fn main");
    FnSym *main = mainsym->fns;
    WFunc *wf = map_get(&E.fn_of, (Sym)main);
    if (!wf) em_err(NOSPAN, "internal: no fn for main");
    static ValType no_params[1];
    static ValType no_results[1];
    WFunc *start = wfunc_new(E.m, "_start", no_params, 0, no_results, 0);
    wcall(start, wf);
    if (!ty_eq(main->ret, ty_unit())) {
      // main's i32 result is the exit code
    } else {
      wop_i32(start, OP_I32_CONST, 0);
    }
    wcall(start, E.k.exit);
    wunreachable(start);
    wend(start);
    wmod_set_start(E.m, start);
  }

  // closure bodies + the cap-walker dispatch + the fn table
  extern void em_finalize_closures(void);
  em_finalize_closures();
  // the registered drop walkers bake into the dispatch table
  em_finalize_drop_dispatch(&E.k);

  Buf out;
  buf_init(&out);
  wmod_serialize(E.m, &out);
  *out_len = out.len;
  uint8_t *bytes = malloc(out.len ? out.len : 1);
  if (out.len) memcpy(bytes, out.p, out.len);
  buf_free(&out);
  return bytes;
}

// the folded const value rides the initializer's sem
void *ck_const_value_of(Decl *d) { return ck_const_value(d); }
