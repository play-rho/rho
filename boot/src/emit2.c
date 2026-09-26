// emit2.c — the aggregate + rc wave: struct layout (heap blocks with
// the {rc,wrc,drop} header behind *T), value slot blocks in locals,
// new/deref/field access and stores, scalarized struct parameters,
// sret returns, method receivers, and the pure-local counting law
// (retain on copy into longer-lived places, release at destruction,
// drop walkers at the rc==1 death check).

#include "emit_i.h"

static Ck g_emck; // arena-bearing context for ck_field_type_at

void em_init_ck(Arena *ar, ModGraph *g) {
  extern Ck g_any_ck;
  memset(&g_emck, 0, sizeof g_emck);
  g_emck.ar = ar;
  g_emck.g = g;
  memset((void *)&g_any_ck, 0, sizeof g_any_ck);
  g_any_ck.ar = ty_composite_arena();
  g_any_ck.g = g;
}

// ------------------------------------------------------------ layout

#define HDR_SIZE 12

static size_t lane_size(ValType l);
static size_t field_type_size(Ty *ft);

bool agg_is_aggregate(Ty *t) {
  return t && (t->k == TY_STRUCT || t->k == TY_ENUM);
}

size_t agg_slot_count(Ty *t) {
  if (!agg_is_aggregate(t)) return 1;
  if (t->k == TY_STRUCT) {
    Decl *d = t->decl;
    size_t n = 0;
    for (size_t i = 0; i < d->u.str.nfields; i++) {
      // resolve the field type under the instantiation
      extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi); // field_type_at uses only ck->ar
      Ty *ft = ck_field_type_at(&g_emck, d, t, i);
      n += agg_is_aggregate(ft) ? agg_slot_count(ft) : 1;
    }
    return n;
  }
  return 2; // enums: tag + one payload slot (widened wave refines)
}

ValType agg_slot_lane(Ty *t, size_t slot) {
  if (!agg_is_aggregate(t)) return lane_of(t);
  if (t->k == TY_ENUM) return slot == 0 ? VT_I32 : VT_I64;
  Decl *d = t->decl;
  size_t at = 0;
  for (size_t i = 0; i < d->u.str.nfields; i++) {
    extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
    Ty *ft = ck_field_type_at(&g_emck, d, t, i);
    size_t n = agg_is_aggregate(ft) ? agg_slot_count(ft) : 1;
    if (slot < at + n)
      return agg_is_aggregate(ft) ? agg_slot_lane(ft, slot - at) : lane_of(ft);
    at += n;
  }
  return VT_I32;
}

// byte offset of field fi inside a heap block payload (after header)
static size_t field_heap_offset(Ty *agg, size_t fi, Ty **ft_out) {
  Decl *d = agg->decl;
  size_t off = 0;
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
  for (size_t i = 0; i < fi; i++) {
    Ty *ft = ck_field_type_at(&g_emck, d, agg, i);
    off += agg_is_aggregate(ft) ? field_type_size(ft) : lane_size(lane_of(ft));
  }
  if (ft_out) *ft_out = ck_field_type_at(&g_emck, d, agg, fi);
  return off;
}

size_t lane_size(ValType l) {
  return l == VT_I32 || l == VT_F32 ? 4 : 8;
}

size_t field_type_size(Ty *ft) {
  if (!agg_is_aggregate(ft)) return lane_size(lane_of(ft));
  if (ft->k == TY_ENUM) return 12; // tag + payload slot
  Decl *d = ft->decl;
  size_t off = 0;
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
  for (size_t i = 0; i < d->u.str.nfields; i++)
    off += field_type_size(ck_field_type_at(&g_emck, d, ft, i));
  return off;
}

size_t agg_payload_size(Ty *t) { return field_type_size(t); }

// slot index of field fi within a value's slot block
static size_t field_slot_base(Ty *agg, size_t fi) {
  Decl *d = agg->decl;
  size_t at = 0;
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
  for (size_t i = 0; i < fi; i++) {
    Ty *ft = ck_field_type_at(&g_emck, d, agg, i);
    at += agg_is_aggregate(ft) ? agg_slot_count(ft) : 1;
  }
  return at;
}

// ------------------------------------------------------------ locals

uint32_t em_struct_local(Local *l) {
  void *hit = map_get(&E.cur.local_idx, (Sym)l);
  if (hit) return (uint32_t)(uintptr_t)hit - 1;
  Ty *t = l->ty;
  size_t n = agg_slot_count(t);
  uint32_t base = (uint32_t)(E.cur.wf->nparams + E.cur.wf->nlocals);
  for (size_t i = 0; i < n; i++)
    wlocal(E.cur.wf, agg_slot_lane(t, i));
  map_put(&E.cur.local_idx, (Sym)l, (void *)(uintptr_t)(base + 1));
  return base;
}

// ------------------------------------------------------------ kernel rc

// $w_retain(p i32): statics (pool) and null never count
static WFunc *k_retain, *k_release, *k_drop_dispatch;

void em_rc_emit(void) {
  static ValType p1i[1] = {VT_I32};
  static ValType p2i[2] = {VT_I32, VT_I32};

  // $w_drop_dispatch(drop_idx, ptr): index 0 = plain block
  k_drop_dispatch = wfunc_new(E.m, "$w_drop_dispatch", p2i, 2, NULL, 0);
  wend(k_drop_dispatch); // walkers append their cases as they register

  // $w_retain(p): statics (pool region) and zero never count
  k_retain = wfunc_new(E.m, "$w_retain", p1i, 1, NULL, 0);
  {
    WFunc *f = k_retain;
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, 0x10000); // HEAP_BASE
    wop(f, OP_I32_GE_U); // heap blocks count
    wif_void(f);
    wget_local(f, 0); // [addr
    wget_local(f, 0);
    wmem(f, OP_I32_LOAD, 2, 0);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD); // value]
    wmem(f, OP_I32_STORE, 2, 0);
    wend(f); // closes the statics guard
    wend(f); // closes the function
  }

  // $w_release(p): rc -= 1; at zero run the registered walker
  k_release = wfunc_new(E.m, "$w_release", p1i, 1, NULL, 0);
  {
    WFunc *f = k_release;
    wlocal(f, VT_I32); // 1: new rc
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, 0x10000);
    wop(f, OP_I32_GE_U); // heap blocks count
    wif_void(f);
    wend(f);
    // new = [p] - 1; [p] = new
    wget_local(f, 0);
    wmem(f, OP_I32_LOAD, 2, 0);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_SUB);
    wset_local(f, 1);
    wget_local(f, 0); // [addr
    wget_local(f, 1); // value]
    wmem(f, OP_I32_STORE, 2, 0);
    // at zero: walker = [p+8]; dispatch(walker, p)
    wget_local(f, 1);
    wop(f, OP_I32_EQZ);
    wif_void(f);
    wget_local(f, 0);
    wmem(f, OP_I32_LOAD, 2, 8); // walker index
    wget_local(f, 0);           // ptr
    wcall(f, k_drop_dispatch);
    wend(f);
    wend(f);
  }
}

// does a type carry managed values needing release?
bool ty_has_managed(Ty *t) {
  if (!t) return false;
  if (ty_is_managed(t)) return true;
  if (t->k == TY_STRUCT) {
    Decl *d = t->decl;
    extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
    for (size_t i = 0; i < d->u.str.nfields; i++)
      if (ty_has_managed(ck_field_type_at(&g_emck, d, t, i))) return true;
    return false;
  }
  if (t->k == TY_ENUM) return true; // payloads may carry (walk at runtime)
  return false;
}

// ------------------------------------------------------------ exprs

// retain every managed slot of the value at base
void em_retain_value_slots(Ty *t, uint32_t base) {
  if (!ty_has_managed(t)) return;
  WFunc *f = E.cur.wf;
  if (!agg_is_aggregate(t)) {
    if (!ty_is_managed(t)) return;
    wget_local(f, base);
    if (t->k == TY_STRING || t->k == TY_SLICE) {
      // packed pair: retain the pointer half
      wop_i64(f, OP_I64_CONST, 32);
      wop(f, OP_I64_SHR_U);
      wop(f, OP_I32_WRAP_I64);
    }
    wcall(f, k_retain);
    return;
  }
  Decl *d = t->decl;
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
  size_t at = 0;
  for (size_t i = 0; i < d->u.str.nfields; i++) {
    Ty *ft = ck_field_type_at(&g_emck, d, t, i);
    if (agg_is_aggregate(ft)) em_retain_value_slots(ft, base + at);
    else if (ty_is_managed(ft)) {
      wget_local(f, base + at);
      if (ft->k == TY_STRING || ft->k == TY_SLICE) {
        wop_i64(f, OP_I64_CONST, 32);
        wop(f, OP_I64_SHR_U);
        wop(f, OP_I32_WRAP_I64);
      }
      wcall(f, k_retain);
    }
    at += agg_is_aggregate(ft) ? agg_slot_count(ft) : 1;
  }
}

void em_release_value_slots(Ty *t, uint32_t base) {
  // mirror of retain (release) — the counting law is symmetric
  if (!ty_has_managed(t)) return;
  WFunc *f = E.cur.wf;
  if (!agg_is_aggregate(t)) {
    if (!ty_is_managed(t)) return;
    wget_local(f, base);
    if (t->k == TY_STRING || t->k == TY_SLICE) {
      wop_i64(f, OP_I64_CONST, 32);
      wop(f, OP_I64_SHR_U);
      wop(f, OP_I32_WRAP_I64);
    }
    wcall(f, k_release);
    return;
  }
  Decl *d = t->decl;
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
  size_t at = 0;
  for (size_t i = 0; i < d->u.str.nfields; i++) {
    Ty *ft = ck_field_type_at(&g_emck, d, t, i);
    if (agg_is_aggregate(ft)) em_release_value_slots(ft, base + at);
    else if (ty_is_managed(ft)) {
      wget_local(f, base + at);
      if (ft->k == TY_STRING || ft->k == TY_SLICE) {
        wop_i64(f, OP_I64_CONST, 32);
        wop(f, OP_I64_SHR_U);
        wop(f, OP_I32_WRAP_I64);
      }
      wcall(f, k_release);
    }
    at += agg_is_aggregate(ft) ? agg_slot_count(ft) : 1;
  }
}

void emit_expr_agg(Expr *e) {
  WFunc *f = E.cur.wf;
  switch (e->k) {
    case X_MATCH:
      emit_match_expr(e);
      return;
    case X_FIELD: {
      ESem *s = e->sem;
      if (s && s->k == ES_VARIANT) {
        // a unit variant as a value: [tag, 0]
        WFunc *f2 = E.cur.wf;
        VariantDef *v2 = s->p;
        Decl *ed2 = s->p2;
        wop_i32(f2, OP_I32_CONST, (int32_t)em_variant_tag(v2, ed2));
        wop_i64(f2, OP_I64_CONST, 0);
        break;
      }
      if (!s || s->k != ES_FIELD)
        em_err(e->span, "internal: field without resolution");
      Expr *base = e->u.field.base;
      Ty *bt = base->ty;
      FieldDef *fd = s->p;
      Decl *sd = s->p2;
      size_t fi = 0;
      for (size_t i = 0; i < sd->u.str.nfields; i++)
        if (&sd->u.str.fields[i] == fd) fi = i;
      if (bt->k == TY_PTR) {
        // load through the pointer
        size_t off = field_heap_offset(bt->elem, fi, NULL) + HDR_SIZE;
        ValType lane = lane_of(e->ty);
        if (agg_is_aggregate(e->ty))
          em_err(e->span, "nested aggregate loads land in the next wave");
        uint32_t p = em_stage(base);
        wget_local(f, p);
        wop_i32(f, OP_I32_CONST, (int32_t)off);
        wop(f, OP_I32_ADD);
        wmem(f, lane == VT_I64 ? OP_I64_LOAD
                  : lane == VT_F32 ? OP_F32_LOAD
                  : lane == VT_F64 ? OP_F64_LOAD : OP_I32_LOAD, 2, 0);
      } else {
        // value struct: direct slot read
        if (agg_is_aggregate(e->ty))
          em_err(e->span, "nested aggregate field reads land in the next wave");
        ESem *bsem = base->sem;
        Local *l = bsem && bsem->k == ES_LOCAL ? bsem->p : NULL;
        if (!l)
          em_err(e->span, "value field reads need a binding base this wave");
        uint32_t b = em_struct_local(l);
        wget_local(f, b + field_slot_base(bt, fi));
      }
      break;
    }
    case X_NEW: {
      Ty *t = e->ty; // *T
      Ty *elem = t->elem;
      if (e->u.new_.deref) {
        // *new T{...}: construct then copy the payload into a slot
        // block (the box stays owned by the expression)
        em_err(e->span, "*new lands with the value-copy wave");
      }
      size_t size = agg_payload_size(elem) + HDR_SIZE;
      // align size to 8 for stable blocks
      size = (size + 7) & ~(size_t)7;
      wop_i32(f, OP_I32_CONST, (int32_t)size);
      wcall(f, E.k.alloc);
      uint32_t p = em_temp(t);
      wset_local(f, p);
      // header: rc=1, wrc=0, drop=0 (walkers register later)
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST, 1);
      wmem(f, OP_I32_STORE, 2, 0);
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST, 0);
      wmem(f, OP_I32_STORE, 2, 4);
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST, 0);
      wmem(f, OP_I32_STORE, 2, 8);
      // fields
      Decl *d = elem->decl;
      for (size_t i = 0; i < e->u.new_.nfields; i++) {
        Sym fname = e->u.new_.fields[i].name;
        size_t fi = (size_t)-1;
        for (size_t k = 0; k < d->u.str.nfields; k++)
          if (d->u.str.fields[k].name == fname) fi = k;
        if (fi == (size_t)-1)
          em_err(e->span, "internal: unknown field in new");
        extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi2);
          Ty *ft = ck_field_type_at(&g_emck, d, elem, fi);
        size_t off = field_heap_offset(elem, fi, NULL) + HDR_SIZE;
        // [addr, value] then store — the address goes down first
        wget_local(f, p);
        wop_i32(f, OP_I32_CONST, (int32_t)off);
        wop(f, OP_I32_ADD);
        emit_expr(e->u.new_.fields[i].val);
        if (ty_is_managed(ft)) {
          // construction retains shared inits into fields (§1.4)
          // value sits on the stack: stage it, retain, re-push
          uint32_t v = em_temp(ft);
          wset_local(f, v);
          wget_local(f, v);
          if (ft->k == TY_STRING || ft->k == TY_SLICE) {
            wop_i64(f, OP_I64_CONST, 32);
            wop(f, OP_I64_SHR_U);
            wop(f, OP_I32_WRAP_I64);
          }
          wcall(f, k_retain);
          wget_local(f, v);
        }
        {
          ValType lane = lane_of(ft);
          wmem(f, lane == VT_I64 ? OP_I64_STORE
                    : lane == VT_F32 ? OP_F32_STORE
                    : lane == VT_F64 ? OP_F64_STORE : OP_I32_STORE, 2, 0);
        }
      }
      wget_local(f, p);
      break;
    }
    default:
      em_err(e->span, "this aggregate form lands in the next wave");
  }
}

// helper for the checker's variant payload typing (emit3 uses it)
Ty *ck_variant_payload_ty(Ty *inst, Decl *ed, VariantDef *v);

void emit_stmt_chain_agg(Stmt *s) {
  WFunc *f = E.cur.wf;
  switch (s->k) {
    case S_ASSIGN: {
      Expr *t = s->u.assign.target;
      if (t->k != X_FIELD)
        em_err(s->span, "this store form lands in the next wave");
      ESem *tsem = t->sem;
      if (!tsem || tsem->k != ES_FIELD)
        em_err(s->span, "internal: unresolved field store");
      Expr *base = t->u.field.base;
      Ty *bt = base->ty;
      if (bt->k != TY_PTR)
        em_err(s->span, "value-struct stores land in the next cut");
      FieldDef *fd = tsem->p;
      Decl *sd = tsem->p2;
      size_t fi = 0;
      for (size_t i = 0; i < sd->u.str.nfields; i++)
        if (&sd->u.str.fields[i] == fd) fi = i;
      Ty *ft = ck_field_type_at(&g_emck, sd, bt->elem, fi);
      size_t off = field_heap_offset(bt->elem, fi, NULL) + HDR_SIZE;
      ValType lane = lane_of(ft);
      uint8_t ld = lane == VT_I64 ? OP_I64_LOAD : lane == VT_F32 ? OP_F32_LOAD
                   : lane == VT_F64 ? OP_F64_LOAD : OP_I32_LOAD;
      uint8_t st = lane == VT_I64 ? OP_I64_STORE : lane == VT_F32 ? OP_F32_STORE
                   : lane == VT_F64 ? OP_F64_STORE : OP_I32_STORE;

      if (s->u.assign.plain) {
        // [addr, value, store]; managed: retain-new/release-old around
        uint32_t p = em_stage(base);
        if (ty_is_managed(ft)) {
          // load old for the release, stage it
          uint32_t old = em_temp(ft);
          wget_local(f, p);
          wop_i32(f, OP_I32_CONST, (int32_t)off);
          wop(f, OP_I32_ADD);
          wmem(f, ld, 2, 0);
          wset_local(f, old);
          // value staged + retained (retain first: self-assign safe)
          uint32_t v = em_stage(s->u.assign.val);
          wget_local(f, v);
          if (ft->k == TY_STRING || ft->k == TY_SLICE) {
            wop_i64(f, OP_I64_CONST, 32);
            wop(f, OP_I64_SHR_U);
            wop(f, OP_I32_WRAP_I64);
          }
          wcall(f, k_retain);
          wget_local(f, old);
          if (ft->k == TY_STRING || ft->k == TY_SLICE) {
            wop_i64(f, OP_I64_CONST, 32);
            wop(f, OP_I64_SHR_U);
            wop(f, OP_I32_WRAP_I64);
          }
          wcall(f, k_release);
          // [addr, value]
          wget_local(f, p);
          wop_i32(f, OP_I32_CONST, (int32_t)off);
          wop(f, OP_I32_ADD);
          wget_local(f, v);
          wmem(f, st, 2, 0);
        } else {
          wget_local(f, p);
          wop_i32(f, OP_I32_CONST, (int32_t)off);
          wop(f, OP_I32_ADD);
          emit_expr(s->u.assign.val);
          wmem(f, st, 2, 0);
        }
      } else {
        // compound: load old, op value, store back through a temp
        uint32_t p = em_stage(base);
        uint32_t addr = em_temp(t->ty);
        wget_local(f, p);
        wop_i32(f, OP_I32_CONST, (int32_t)off);
        wop(f, OP_I32_ADD);
        wset_local(f, addr);
        uint32_t nv = em_temp(ft);
        wget_local(f, addr);
        wmem(f, ld, 2, 0); // old
        emit_expr(s->u.assign.val);
        switch (s->u.assign.op) {
          case OP_ADD: wop(f, lane == VT_I64 ? OP_I64_ADD : OP_I32_ADD); break;
          case OP_SUB: wop(f, lane == VT_I64 ? OP_I64_SUB : OP_I32_SUB); break;
          case OP_MUL: wop(f, lane == VT_I64 ? OP_I64_MUL : OP_I32_MUL); break;
          case OP_AND: wop(f, lane == VT_I64 ? OP_I64_AND : OP_I32_AND); break;
          case OP_OR: wop(f, lane == VT_I64 ? OP_I32_OR : OP_I32_OR); break;
          case OP_XOR: wop(f, lane == VT_I64 ? OP_I64_XOR : OP_I32_XOR); break;
          case OP_SHL: case OP_SHR:
            em_err(s->span, "compound shift stores land in the next cut");
            break;
          case OP_DIV: case OP_MOD:
            em_err(s->span, "compound div/mod stores land in the next cut");
            break;
          default:
            em_err(s->span, "compound store op lands in the next cut");
        }
        mask_to_width(ft);
        wset_local(f, nv);
        wget_local(f, addr);
        wget_local(f, nv);
        wmem(f, st, 2, 0);
      }
      break;
    }
    case S_MATCH:
      emit_match_stmt(s);
      break;
    default:
      em_err(s->span, "this statement lands in the next wave");
  }
}


// ------------------------------------------------------------ scope rc

// retain a newly-bound value (the copy-into-longer-lived-place law)
void em_retain_local(Local *l) {
  if (!ty_has_managed(l->ty)) return;
  if (agg_is_aggregate(l->ty)) {
    em_retain_value_slots(l->ty, em_struct_local(l));
  } else if (l->ty->k == TY_STRING || l->ty->k == TY_SLICE) {
    WFunc *f = E.cur.wf;
    wget_local(f, local_of(l));
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wcall(f, k_retain);
  } else if (l->ty->k == TY_PTR || l->ty->k == TY_DYN) {
    WFunc *f = E.cur.wf;
    wget_local(f, local_of(l));
    wcall(f, k_retain);
  }
}

// release a dying binding (scope exit / overwrite)
void em_release_local(Local *l) {
  if (!ty_has_managed(l->ty)) return;
  if (agg_is_aggregate(l->ty)) {
    em_release_value_slots(l->ty, em_struct_local(l));
  } else if (l->ty->k == TY_STRING || l->ty->k == TY_SLICE) {
    WFunc *f = E.cur.wf;
    wget_local(f, local_of(l));
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wcall(f, k_release);
  } else if (l->ty->k == TY_PTR || l->ty->k == TY_DYN) {
    WFunc *f = E.cur.wf;
    wget_local(f, local_of(l));
    wcall(f, k_release);
  }
}
