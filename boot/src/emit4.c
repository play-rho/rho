// emit4.c — the slices & strings wave: make, slice literals,
// indexing (bounds panic), slicing (open ends, fresh owning copy),
// element stores (retain-new/release-old), string concat and the
// packed-pair helpers shared with the kernel's data blocks.
//
// Data blocks: [rc, wrc, walker, len][elements...]; the packed pair
// (ptr << 32 | len) points at the elements. Slicing copies into a
// fresh block (everything is a value; no aliasing).

#include "emit_i.h"

// ------------------------------------------------------------ sizes

size_t em_lane_bytes(ValType l) { return l == VT_I32 || l == VT_F32 ? 4 : 8; }

// element byte size inside a data block (exact widths, not lanes)
size_t em_elem_size(Ty *t) {
  if (agg_is_aggregate(t)) return agg_payload_size(t);
  switch (t->k) {
    case TY_BOOL: return 1;
    case TY_INT: return (size_t)em_width_bits(t) / 8;
    case TY_FLOAT: return t->w == FW_F32 ? 4 : 8;
    default: return em_lane_bytes(lane_of(t));
  }
}

static uint8_t elem_ldop(Ty *t) {
  switch (em_elem_size(t)) {
    case 1: return OP_I32_LOAD8_U; // canonical masked lane form
    case 2: return OP_I32_LOAD16_U;
    case 4: return lane_of(t) == VT_F32 ? OP_F32_LOAD : OP_I32_LOAD;
    default:
      return lane_of(t) == VT_F64 ? OP_F64_LOAD : OP_I64_LOAD;
  }
}

static uint8_t elem_stop(Ty *t) {
  switch (em_elem_size(t)) {
    case 1: return OP_I32_STORE8;
    case 2: return OP_I32_STORE16;
    case 4: return lane_of(t) == VT_F32 ? OP_F32_STORE : OP_I32_STORE;
    default:
      return lane_of(t) == VT_F64 ? OP_F64_STORE : OP_I64_STORE;
  }
}

// memarg alignment exponent for the element width (never above
// natural)
static uint32_t em_align(Ty *t) {
  switch (em_elem_size(t)) {
    case 1: return 0;
    case 2: return 1;
    default: return 2;
  }
}

// ------------------------------------------------------------ helpers

// panics with the pooled message (does not return)
static void em_panic_str(const char *msg, size_t n) {
  WFunc *f = E.cur.wf;
  wop(f, OP_I64_CONST);
  uint32_t off = wpool_str(E.m, msg, n);
  w_leb_i64(f, (int64_t)(((uint64_t)off << 32) | (uint32_t)n));
  wcall(f, E.k.panic);
  wunreachable(f);
}

// packed pair staged at p, index staged at i (i32): panic unless
// i < len (usize compare — both sides non-negative)
static void em_bounds_check(uint32_t p, uint32_t i) {
  WFunc *f = E.cur.wf;
  wget_local(f, i);
  wget_local(f, p);
  wop(f, OP_I32_WRAP_I64);
  wop(f, OP_I32_GE_U);
  wif_void(f);
  em_panic_str("index out of bounds", 19);
  wend(f);
}

// push the ptr half of a packed pair local
static void push_pair_ptr(uint32_t p) {
  WFunc *f = E.cur.wf;
  wget_local(f, p);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHR_U);
  wop(f, OP_I32_WRAP_I64);
}

// push (ptr << 32 | len) from i32 locals
static void push_packed(uint32_t ptr_l, uint32_t len_l) {
  WFunc *f = E.cur.wf;
  wget_local(f, ptr_l);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wget_local(f, len_l);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_OR);
}

// allocate + header a data block for the element count in n (i32
// local) and element type et; walker comes from the container type.
// Returns the BLOCK base local (elements sit at +16).
static uint32_t em_new_block(Ty *container, Ty *et, uint32_t n) {
  WFunc *f = E.cur.wf;
  wget_local(f, n);
  wop_i32(f, OP_I32_CONST, (int32_t)em_elem_size(et));
  wop(f, OP_I32_MUL);
  wop_i32(f, OP_I32_CONST, K_DATA_HDR);
  wop(f, OP_I32_ADD);
  wcall(f, E.k.alloc);
  uint32_t blk = em_temp(ty_int(IW_I32));
  wset_local(f, blk);
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, 1);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, 0);
  wmem(f, OP_I32_STORE, 2, 4);
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, (int32_t)em_drop_walker(container));
  wmem(f, OP_I32_STORE, 2, 8);
  wget_local(f, blk);
  wget_local(f, n);
  wmem(f, OP_I32_STORE, 2, 12);
  wget_local(f, blk); // cap == len (exact-size block)
  wget_local(f, n);
  wop_i32(f, OP_I32_CONST, (int32_t)em_elem_size(et));
  wop(f, OP_I32_MUL);
  wmem(f, OP_I32_STORE, 2, 16);
  return blk;
}

// stage the et-typed value riding the stack into temps (aggregates
// stage their slot block); returns the base local
uint32_t em_stage_elem_staged(Ty *et) {
  WFunc *f = E.cur.wf;
  if (!agg_is_aggregate(et)) {
    uint32_t v = em_temp(et);
    wset_local(f, v);
    return v;
  }
  size_t n = agg_slot_count(et);
  uint32_t base = (uint32_t)(f->nparams + f->nlocals);
  for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(et, k));
  for (size_t k = n; k > 0; k--) wset_local(f, base + k - 1);
  return base;
}

// store the staged et-typed value at base into the element address
// held by local a, retaining managed content
void em_store_elem_staged(Ty *et, uint32_t a, uint32_t base) {
  WFunc *f = E.cur.wf;
  if (!agg_is_aggregate(et)) {
    if (ty_is_managed(et)) em_keep_local(et, base, true);
    wget_local(f, a);
    wget_local(f, base);
    wmem(f, elem_stop(et), em_align(et), 0);
    return;
  }
  em_retain_value_slots(et, base);
  size_t n = agg_slot_count(et);
  for (size_t k = 0; k < n; k++) {
    wget_local(f, a);
    wop_i32(f, OP_I32_CONST, (int32_t)em_slot_off(et, k));
    wop(f, OP_I32_ADD);
    wget_local(f, base + k);
    wmem(f, agg_slot_lane(et, k) == VT_I64 ? OP_I64_STORE : OP_I32_STORE,
         2, 0);
  }
}

// load + stage the element at address local a; returns the base
static uint32_t load_elem_staged(Ty *et, uint32_t a) {
  WFunc *f = E.cur.wf;
  if (!agg_is_aggregate(et)) {
    uint32_t v = em_temp(et);
    wget_local(f, a);
    wmem(f, elem_ldop(et), em_align(et), 0);
    wset_local(f, v);
    return v;
  }
  size_t n = agg_slot_count(et);
  uint32_t b = (uint32_t)(f->nparams + f->nlocals);
  for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(et, k));
  for (size_t k = 0; k < n; k++) {
    wget_local(f, a);
    wop_i32(f, OP_I32_CONST, (int32_t)em_slot_off(et, k));
    wop(f, OP_I32_ADD);
    wmem(f, agg_slot_lane(et, k) == VT_I64 ? OP_I64_LOAD : OP_I32_LOAD,
         2, 0);
    wset_local(f, b + k);
  }
  return b;
}

// element address = data ptr + i*esz, staged into a fresh i32 temp
static uint32_t em_elem_addr(Ty *et, uint32_t p, uint32_t i) {
  WFunc *f = E.cur.wf;
  uint32_t a = em_temp(ty_int(IW_I32));
  push_pair_ptr(p);
  wget_local(f, i);
  wop_i32(f, OP_I32_CONST, (int32_t)em_elem_size(et));
  wop(f, OP_I32_MUL);
  wop(f, OP_I32_ADD);
  wset_local(f, a);
  return a;
}

// ------------------------------------------------------------ exprs

// make([]T, n): zeroed data block (the bump is zero-fresh)
static void emit_make(Expr *e) {
  WFunc *f = E.cur.wf;
  Ty *et = e->ty->elem;
  uint32_t n = em_stage(e->u.make_.count);
  uint32_t blk = em_new_block(e->ty, et, n);
  uint32_t d = em_temp(ty_int(IW_I32));
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, K_DATA_HDR);
  wop(f, OP_I32_ADD);
  wset_local(f, d);
  push_packed(d, n);
}

// [a, b, c]: fresh block, elements stored in order
static void emit_array_lit(Expr *e) {
  WFunc *f = E.cur.wf;
  Ty *et = e->ty->elem;
  wop_i32(f, OP_I32_CONST, (int32_t)e->u.array.nitems);
  uint32_t n = em_temp(ty_int(IW_USIZE));
  wset_local(f, n);
  uint32_t blk = em_new_block(e->ty, et, n);
  for (size_t i = 0; i < e->u.array.nitems; i++) {
    uint32_t a = em_temp(ty_int(IW_I32));
    wget_local(f, blk);
    wop_i32(f, OP_I32_CONST,
            (int32_t)(K_DATA_HDR + i * em_elem_size(et)));
    wop(f, OP_I32_ADD);
    wset_local(f, a);
    emit_expr(e->u.array.items[i]);
    em_store_elem_staged(et, a, em_stage_elem_staged(et));
  }
  uint32_t d = em_temp(ty_int(IW_I32));
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, K_DATA_HDR);
  wop(f, OP_I32_ADD);
  wset_local(f, d);
  push_packed(d, n);
}

// s[i] with the bounds panic
static void emit_index(Expr *e) {
  WFunc *f = E.cur.wf;
  Ty *bt = e->u.index.base->ty;
  Ty *et = bt->k == TY_STRING ? ty_int(IW_U8) : bt->elem;
  uint32_t p = em_stage(e->u.index.base);
  uint32_t i = em_stage(e->u.index.idx);
  em_bounds_check(p, i);
  uint32_t a = em_elem_addr(et, p, i);
  if (!agg_is_aggregate(et)) {
    wget_local(f, a);
    wmem(f, elem_ldop(et), em_align(et), 0);
    return;
  }
  // aggregate element: stage the slot block, then push its slots
  uint32_t b = load_elem_staged(et, a);
  for (size_t k = 0; k < agg_slot_count(et); k++)
    wget_local(f, b + k);
}

// s[a..b]: fresh owning copy (open ends default 0 / len)
static void emit_slice(Expr *e) {
  WFunc *f = E.cur.wf;
  Ty *bt = e->u.slice.base->ty;
  Ty *et = bt->k == TY_STRING ? ty_int(IW_U8) : bt->elem;
  uint32_t p = em_stage(e->u.slice.base);

  // lo (default 0), len, hi (default len) — all i32 temps
  uint32_t len = em_temp(ty_int(IW_USIZE));
  wget_local(f, p);
  wop(f, OP_I32_WRAP_I64);
  wset_local(f, len);
  uint32_t lo = em_temp(ty_int(IW_USIZE));
  if (e->u.slice.lo) {
    emit_expr(e->u.slice.lo);
    wset_local(f, lo);
  } else {
    wop_i32(f, OP_I32_CONST, 0);
    wset_local(f, lo);
  }
  uint32_t hi = em_temp(ty_int(IW_USIZE));
  if (e->u.slice.hi) {
    emit_expr(e->u.slice.hi);
    wset_local(f, hi);
  } else {
    wget_local(f, len);
    wset_local(f, hi);
  }
  // lo <= hi <= len, else the defined bounds panic
  wget_local(f, lo);
  wget_local(f, hi);
  wop(f, OP_I32_GT_U);
  wif_void(f);
  em_panic_str("index out of bounds", 19);
  wend(f);
  wget_local(f, hi);
  wget_local(f, len);
  wop(f, OP_I32_GT_U);
  wif_void(f);
  em_panic_str("index out of bounds", 19);
  wend(f);

  uint32_t n = em_temp(ty_int(IW_USIZE));
  wget_local(f, hi);
  wget_local(f, lo);
  wop(f, OP_I32_SUB);
  wset_local(f, n);

  uint32_t blk = em_new_block(e->ty, et, n);
  // copy n elements from (p.ptr + (lo+i)*esz)
  wget_local(f, n);
  wif_void(f);
  {
    uint32_t ic = em_temp(ty_int(IW_USIZE)); // running elem index
    wop_i32(f, OP_I32_CONST, 0);
    wset_local(f, ic);
    wloop(f);
    // src = p.ptr + (lo + ic)*esz ; dst = blk + 16 + ic*esz
    uint32_t src = em_temp(ty_int(IW_I32));
    push_pair_ptr(p);
    wget_local(f, lo);
    wget_local(f, ic);
    wop(f, OP_I32_ADD);
    wop_i32(f, OP_I32_CONST, (int32_t)em_elem_size(et));
    wop(f, OP_I32_MUL);
    wop(f, OP_I32_ADD);
    wset_local(f, src);
    uint32_t dst = em_temp(ty_int(IW_I32));
    wget_local(f, blk);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wget_local(f, ic);
    wop_i32(f, OP_I32_CONST, (int32_t)em_elem_size(et));
    wop(f, OP_I32_MUL);
    wop(f, OP_I32_ADD);
    wset_local(f, dst);
    if (!agg_is_aggregate(et)) {
      uint32_t v = em_temp(et);
      wget_local(f, src);
      wmem(f, elem_ldop(et), em_align(et), 0);
      wset_local(f, v);
      if (ty_is_managed(et)) em_keep_local(et, v, true); // own the copy
      wget_local(f, dst);
      wget_local(f, v);
      wmem(f, elem_stop(et), em_align(et), 0);
    } else {
      uint32_t b = load_elem_staged(et, src);
      em_store_elem_staged(et, dst, b);
    }
    wget_local(f, ic);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wset_local(f, ic);
    wget_local(f, ic);
    wget_local(f, n);
    wop(f, OP_I32_LT_U);
    wbr_if(f, 0);
    wend(f); // loop
  }
  wend(f);   // the n > 0 copy guard
  uint32_t d = em_temp(ty_int(IW_I32));
  wget_local(f, blk);
  wop_i32(f, OP_I32_CONST, K_DATA_HDR);
  wop(f, OP_I32_ADD);
  wset_local(f, d);
  push_packed(d, n);
}

void emit_expr_slice(Expr *e) {
  switch (e->k) {
    case X_MAKE: emit_make(e); return;
    case X_ARRAY: emit_array_lit(e); return;
    case X_INDEX: emit_index(e); return;
    case X_SLICE: emit_slice(e); return;
    default:
      em_err(e->span, "this slice/string form lands in a later wave");
  }
}

// ------------------------------------------------------------ stores

// a[i] = v / a[i] op= v
void emit_stmt_slice(Stmt *s) {
  if (s->k != S_ASSIGN || s->u.assign.target->k != X_INDEX)
    em_err(s->span, "this statement lands in a later wave");
  WFunc *f = E.cur.wf;
  Expr *t = s->u.assign.target;
  Ty *bt = t->u.index.base->ty;
  Ty *et = bt->k == TY_STRING ? ty_int(IW_U8) : bt->elem;
  uint32_t p = em_stage(t->u.index.base);
  uint32_t i = em_stage(t->u.index.idx);
  em_bounds_check(p, i);
  uint32_t a = em_elem_addr(et, p, i);

  if (s->u.assign.plain) {
    if (ty_has_managed(et)) {
      uint32_t old = load_elem_staged(et, a);
      emit_expr(s->u.assign.val);
      em_store_elem_staged(et, a, em_stage_elem_staged(et)); // retains the new
      em_release_value_slots(et, old);          // then frees the old
    } else if (agg_is_aggregate(et)) {
      emit_expr(s->u.assign.val);
      em_store_elem_staged(et, a, em_stage_elem_staged(et));
    } else {
      wget_local(f, a);
      emit_expr(s->u.assign.val);
      wmem(f, elem_stop(et), em_align(et), 0);
    }
    return;
  }

  // compound: load, op, store (scalars only this wave)
  if (agg_is_aggregate(et))
    em_err(s->span, "compound stores on aggregate elements land later");
  ValType lane = lane_of(et);
  uint32_t r = em_stage(s->u.assign.val);
  uint32_t nv = em_temp(et);
  wget_local(f, a);
  wmem(f, elem_ldop(et), em_align(et), 0); // old
  wget_local(f, r);
  switch (s->u.assign.op) {
    case OP_ADD: wop(f, lane == VT_I64 ? OP_I64_ADD : OP_I32_ADD); break;
    case OP_SUB: wop(f, lane == VT_I64 ? OP_I64_SUB : OP_I32_SUB); break;
    case OP_MUL: wop(f, lane == VT_I64 ? OP_I64_MUL : OP_I32_MUL); break;
    case OP_AND: wop(f, lane == VT_I64 ? OP_I64_AND : OP_I32_AND); break;
    case OP_OR: wop(f, lane == VT_I64 ? OP_I64_OR : OP_I32_OR); break;
    case OP_XOR: wop(f, lane == VT_I64 ? OP_I64_XOR : OP_I32_XOR); break;
    case OP_DIV: case OP_MOD: {
      if (et->k == TY_FLOAT) {
        wop(f, lane == VT_F32 ? OP_F32_DIV : OP_F64_DIV);
        break;
      }
      wget_local(f, r);
      if (lane == VT_I64) wop(f, OP_I64_EQZ);
      else wop(f, OP_I32_EQZ);
      wif_void(f);
      em_panic_str("division by zero", 16);
      wend(f);
      bool sg = em_is_signed(et);
      wop(f, lane == VT_I64
                 ? (s->u.assign.op == OP_DIV ? (sg ? OP_I64_DIV_S : OP_I64_DIV_U)
                                             : (sg ? OP_I64_REM_S : OP_I64_REM_U))
                 : (s->u.assign.op == OP_DIV ? (sg ? OP_I32_DIV_S : OP_I32_DIV_U)
                                             : (sg ? OP_I32_REM_S : OP_I32_REM_U)));
      break;
    }
    case OP_SHL: case OP_SHR: {
      // [old, r] ride the stack: stage, then shift-mask law
      uint32_t rt2 = em_temp(et);
      uint32_t lt2 = em_temp(et);
      wset_local(f, rt2);
      wset_local(f, lt2);
      em_shift_operands(et, s->u.assign.op, lt2, rt2);
      break;
    }
    default:
      em_err(s->span, "compound store op lands in a later wave");
  }
  mask_to_width(et);
  wset_local(f, nv);
  wget_local(f, a);
  wget_local(f, nv);
  wmem(f, elem_stop(et), em_align(et), 0);
}
