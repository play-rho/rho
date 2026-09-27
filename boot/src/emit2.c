// emit2.c — the aggregate + rc wave: struct layout (heap blocks with
// the {rc,wrc,drop} header behind *T), value slot blocks in locals,
// new/deref/field access and stores, scalarized struct parameters,
// sret returns, method receivers, and the pure-local counting law
// (retain on copy into longer-lived places, release at destruction,
// drop walkers at the rc==1 death check).

#include "emit_i.h"

void em_emit_star_new(Expr *e);

static Ck g_emck; // arena-bearing context for ck_field_type_at

Ck *em_ck(void) { return &g_emck; }

void em_init_ck(Arena *ar, ModGraph *g) {
  extern Ck g_any_ck;
  memset(&g_emck, 0, sizeof g_emck);
  g_emck.ar = ar;
  g_emck.g = g;
  memset((void *)&g_any_ck, 0, sizeof g_any_ck);
  g_any_ck.ar = ty_composite_arena();
  g_any_ck.g = g;
  extern void ck_init_intrinsics(Ck * ck, Arena * ar);
  ck_init_intrinsics(&g_emck, ar);
  ck_init_intrinsics(&g_any_ck, ar);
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
  (void)n;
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

// resolved field type under the instantiation (shared with emit3/4)
Ty *em_field_type(Ty *agg, size_t fi) {
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg2, size_t fi2);
  return ck_field_type_at(&g_emck, agg->decl, agg, fi);
}

// byte offset of slot k within aggregate ft's heap layout
// (scalars occupy their lane size; enums are tag@0, payload@4)
static size_t slot_lane_off(Ty *ft, size_t k) {
  if (ft->k == TY_ENUM) return k == 0 ? 0 : 4;
  Decl *d = ft->decl;
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
  size_t off = 0, slot = 0;
  for (size_t i = 0; i < d->u.str.nfields; i++) {
    Ty *t2 = ck_field_type_at(&g_emck, d, ft, i);
    size_t n = agg_is_aggregate(t2) ? agg_slot_count(t2) : 1;
    size_t sz = agg_is_aggregate(t2) ? field_type_size(t2)
                                     : lane_size(lane_of(t2));
    if (k < slot + n)
      return off + (agg_is_aggregate(t2) ? slot_lane_off(t2, k - slot) : 0);
    off += sz;
    slot += n;
  }
  return off;
}

// byte offset of slot k of field fi inside a heap block payload
size_t agg_lane_off(Ty *agg, size_t fi, size_t k) {
  Decl *d = agg->decl;
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
  Ty *ft = ck_field_type_at(&g_emck, d, agg, fi);
  return field_heap_offset(agg, fi, NULL) + slot_lane_off(ft, k);
}

// byte offset of slot k within an aggregate's own heap layout
// (shared with the slice-element wave)
size_t em_slot_off(Ty *ft, size_t k) { return slot_lane_off(ft, k); }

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
  if (E_ncur_caps_pub) {
    // a captured aggregate reads its slot block from the env box
    extern uint32_t em_cap_load(Local * l);
    uint32_t cap = em_cap_load(l);
    if (cap != UINT32_MAX) {
      map_put(&E.cur.local_idx, (Sym)l, (void *)(uintptr_t)(cap + 1));
      return cap;
    }
  }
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
static WFunc *k_retain, *k_release;

// drop-walker registry: one walker per container type with managed
// members (struct fields / slice elements). Index 0 = plain block.
typedef struct {
  Ty *t;
  WFunc *wf;
  uint32_t idx;
} WalkerReg;
static WalkerReg *g_walkers;
static size_t g_nwalkers;
static Map g_walker_idx;

void em_rc_emit(void) {
  static ValType p1i[1] = {VT_I32};

  map_init(&g_walker_idx, E.ar);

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
    wcall(f, E.k.drop_dispatch);
    wend(f);
    wend(f);
  }
}

// does any variant of this enum carry a managed payload?
static bool enum_has_managed_payload(Ty *t) {
  Decl *ed = t->decl;
  extern Ty *ck_variant_payload_ty(Ty * inst, Decl * ed, VariantDef * v);
  for (size_t i = 0; i < ed->u.enu.nvariants; i++) {
    Ty *pt = ck_variant_payload_ty(t, ed, &ed->u.enu.variants[i]);
    if (pt && ty_is_managed(pt)) return true;
  }
  return false;
}

// the raw pointer-release kernel fn (capture walkers in emit5.c)
WFunc *em_release_fn(void) { return k_release; }
WFunc *em_retain_fn(void) { return k_retain; }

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

// retain/release (dir) the managed value riding local v (lane form)
void em_keep_local(Ty *t, uint32_t v, bool retain) {
  WFunc *f = E.cur.wf;
  wget_local(f, v);
  if (t->k == TY_STRING || t->k == TY_SLICE) {
    // packed pair: keep the pointer half (header at ptr-16)
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wcall(f, retain ? E.k.dretain : E.k.drelease);
  } else if (t->k == TY_FN) {
    // packed (idx, env): the env box is a data block (low half)
    wop(f, OP_I32_WRAP_I64);
    wcall(f, retain ? E.k.dretain : E.k.drelease);
  } else if (t->k == TY_DYN) {
    // fat pair (vtable_id, obj): the object is a struct box riding
    // the low half (k_retain/k_release take the box pointer)
    wop(f, OP_I32_WRAP_I64);
    wcall(f, retain ? k_retain : k_release);
  } else {
    wcall(f, retain ? k_retain : k_release);
  }
}

// the payload slot of an enum staged at [tag=base, payload=base+1]:
// dispatch on the tag — only variants with managed payloads keep
static void keep_enum_slots(Ty *t, uint32_t base, bool retain) {
  if (!enum_has_managed_payload(t)) return;
  WFunc *f = E.cur.wf;
  Decl *ed = t->decl;
  extern Ty *ck_variant_payload_ty(Ty * inst, Decl * ed, VariantDef * v);
  for (size_t i = 0; i < ed->u.enu.nvariants; i++) {
    VariantDef *v = &ed->u.enu.variants[i];
    Ty *pt = ck_variant_payload_ty(t, ed, v);
    if (!pt || !ty_is_managed(pt)) continue;
    wget_local(f, base);
    wop_i32(f, OP_I32_CONST, (int32_t)i);
    wop(f, OP_I32_EQ);
    wif_void(f);
    if (pt->k == TY_STRING || pt->k == TY_SLICE) {
      wget_local(f, base + 1); // packed pair rides the i64 slot
      wop_i64(f, OP_I64_CONST, 32);
      wop(f, OP_I64_SHR_U);
      wop(f, OP_I32_WRAP_I64);
      wcall(f, retain ? E.k.dretain : E.k.drelease);
    } else {
      wget_local(f, base + 1);
      wop(f, OP_I32_WRAP_I64);
      wcall(f, retain ? k_retain : k_release);
    }
    wend(f);
  }
}

// retain/release every managed slot of the value at base
static void keep_value_slots(Ty *t, uint32_t base, bool retain) {
  if (!ty_has_managed(t)) return;
  if (!agg_is_aggregate(t)) {
    if (ty_is_managed(t)) em_keep_local(t, base, retain);
    return;
  }
  if (t->k == TY_ENUM) {
    keep_enum_slots(t, base, retain);
    return;
  }
  Decl *d = t->decl;
  extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
  size_t at = 0;
  for (size_t i = 0; i < d->u.str.nfields; i++) {
    Ty *ft = ck_field_type_at(&g_emck, d, t, i);
    if (agg_is_aggregate(ft)) keep_value_slots(ft, base + at, retain);
    else if (ty_is_managed(ft)) em_keep_local(ft, base + at, retain);
    at += agg_is_aggregate(ft) ? agg_slot_count(ft) : 1;
  }
}

void em_retain_value_slots(Ty *t, uint32_t base) {
  keep_value_slots(t, base, true);
}
void em_release_value_slots(Ty *t, uint32_t base) {
  keep_value_slots(t, base, false);
}

// ------------------------------------------------------------ heap fields

// the ft-typed value rides the stack (N slots for aggregates): stage
// it, retain managed content, and store into the address in local a
// (slot lane offsets come from the container field agg/fi)
void em_store_field_staged(Ty *ft, uint32_t a, Ty *agg, size_t fi) {
  WFunc *f = E.cur.wf;
  if (agg_is_aggregate(ft)) {
    size_t n = agg_slot_count(ft);
    uint32_t base = (uint32_t)(f->nparams + f->nlocals);
    for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(ft, k));
    for (size_t k = n; k > 0; k--) wset_local(f, base + k - 1);
    em_retain_value_slots(ft, base);
    for (size_t k = 0; k < n; k++) {
      wget_local(f, a);
      wop_i32(f, OP_I32_CONST, (int32_t)agg_lane_off(agg, fi, k));
      wop(f, OP_I32_ADD);
      wget_local(f, base + k);
      wmem(f, agg_slot_lane(ft, k) == VT_I64 ? OP_I64_STORE : OP_I32_STORE,
           2, 0);
    }
    return;
  }
  ValType lane = lane_of(ft);
  uint8_t st = lane == VT_I64 ? OP_I64_STORE : lane == VT_F32 ? OP_F32_STORE
               : lane == VT_F64 ? OP_F64_STORE : OP_I32_STORE;
  uint32_t v = em_temp(ft);
  wset_local(f, v);
  if (ty_is_managed(ft)) em_keep_local(ft, v, true);
  wget_local(f, a);
  wget_local(f, v);
  wmem(f, st, 2, 0);
}

// stage the current heap value of type ft at address local a into
// fresh temps (aggregates stage N slots); returns the base local
uint32_t em_load_field_staged(Ty *ft, uint32_t a, Ty *agg, size_t fi) {
  WFunc *f = E.cur.wf;
  if (agg_is_aggregate(ft)) {
    size_t n = agg_slot_count(ft);
    uint32_t base = (uint32_t)(f->nparams + f->nlocals);
    for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(ft, k));
    for (size_t k = 0; k < n; k++) {
      wget_local(f, a);
      wop_i32(f, OP_I32_CONST, (int32_t)agg_lane_off(agg, fi, k));
      wop(f, OP_I32_ADD);
      wmem(f, agg_slot_lane(ft, k) == VT_I64 ? OP_I64_LOAD : OP_I32_LOAD,
           2, 0);
      wset_local(f, base + k);
    }
    return base;
  }
  ValType lane = lane_of(ft);
  uint8_t ld = lane == VT_I64 ? OP_I64_LOAD : lane == VT_F32 ? OP_F32_LOAD
               : lane == VT_F64 ? OP_F64_LOAD : OP_I32_LOAD;
  uint32_t v = em_temp(ft);
  wget_local(f, a);
  wmem(f, ld, 2, 0);
  wset_local(f, v);
  return v;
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
        em_emit_star_new(e);
        break;
      }

      size_t size = agg_payload_size(elem) + HDR_SIZE;
      // align size to 8 for stable blocks
      size = (size + 7) & ~(size_t)7;
      wop_i32(f, OP_I32_CONST, (int32_t)size);
      wcall(f, E.k.alloc);
      uint32_t p = em_temp(t);
      wset_local(f, p);
      // header: rc=0, wrc=0 (the zero-fresh allocation law), drop=this
      // struct's walker. A fresh box is born UNOWNED: the consumer
      // (binding, arg, field store) keeps it — that keep is its only
      // owner, so exact counts make death observable through weak
      // (the creator expression holds no hidden reference)
      uint32_t widx = em_drop_walker(elem);
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST, (int32_t)widx);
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
        size_t off = field_heap_offset(elem, fi, NULL) + HDR_SIZE;
        // the field address rides a temp; [addr] then value, staged
        // + retained + stored by the shared helper (§1.4)
        uint32_t a = em_temp(ty_int(IW_I32));
        wget_local(f, p);
        wop_i32(f, OP_I32_CONST, (int32_t)off);
        wop(f, OP_I32_ADD);
        wset_local(f, a);
        emit_expr(e->u.new_.fields[i].val);
        extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi2);
        Ty *ft = ck_field_type_at(&g_emck, d, elem, fi);
        em_store_field_staged(ft, a, elem, fi);
      }
      wget_local(f, p);
      break;
    }
    default:
      emit_expr_slice(e); // slices/strings (emit4.c)
  }
}

// helper for the checker's variant payload typing (emit3 uses it)
Ty *ck_variant_payload_ty(Ty *inst, Decl *ed, VariantDef *v);

void emit_stmt_chain_agg(Stmt *s) {
  WFunc *f = E.cur.wf;
  switch (s->k) {
    case S_ASSIGN: {
      Expr *t = s->u.assign.target;
      if (t->k == X_INDEX) {
        emit_stmt_slice(s); // element stores (emit4.c)
        break;
      }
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
        if (ty_has_managed(ft)) {
          uint32_t a = em_temp(ty_int(IW_I32));
          wget_local(f, p);
          wop_i32(f, OP_I32_CONST, (int32_t)off);
          wop(f, OP_I32_ADD);
          wset_local(f, a);
          // stage the old value for the release (retain first: the
          // new value's retain happens before the old release)
          uint32_t old = em_load_field_staged(ft, a, bt->elem, fi);
          emit_expr(s->u.assign.val);
          em_store_field_staged(ft, a, bt->elem, fi);
          em_release_value_slots(ft, old);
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
        uint32_t addr = em_temp(ty_int(IW_I32)); // addresses are i32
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
          case OP_SHL: case OP_SHR: {
            // [old, r] ride the stack: stage, then shift-mask law
            uint32_t rt2 = em_temp(ft);
            uint32_t lt2 = em_temp(ft);
            wset_local(f, rt2);
            wset_local(f, lt2);
            em_shift_operands(ft, s->u.assign.op, lt2, rt2);
            break;
          }
          case OP_DIV: case OP_MOD: {
            // stage [old, r], zero-check r, divide, restore
            uint32_t rt3 = em_temp(ft);
            uint32_t lt3 = em_temp(ft);
            wset_local(f, rt3);
            wset_local(f, lt3);
            if (ft->k == TY_FLOAT) {
              wget_local(f, lt3);
              wget_local(f, rt3);
              wop(f, ft->w == FW_F32 ? OP_F32_DIV : OP_F64_DIV);
              break;
            }
            wget_local(f, rt3);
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
            wget_local(f, lt3);
            wget_local(f, rt3);
            bool sg = em_is_signed(ft);
            wop(f, lane == VT_I64
                       ? (s->u.assign.op == OP_DIV ? (sg ? OP_I64_DIV_S : OP_I64_DIV_U)
                                                   : (sg ? OP_I64_REM_S : OP_I64_REM_U))
                       : (s->u.assign.op == OP_DIV ? (sg ? OP_I32_DIV_S : OP_I32_DIV_U)
                                                   : (sg ? OP_I32_REM_S : OP_I32_REM_U)));
            break;
          }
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
      emit_stmt_slice(s); // element stores (emit4.c)
  }
}


// ------------------------------------------------------------ scope rc

// retain a newly-bound value (the copy-into-longer-lived-place law)
void em_retain_local(Local *l) {
  if (!ty_has_managed(l->ty)) return;
  if (agg_is_aggregate(l->ty)) {
    em_retain_value_slots(l->ty, em_struct_local(l));
  } else {
    em_keep_local(l->ty, local_of(l), true);
  }
}

// release a dying binding (scope exit / overwrite)
void em_release_local(Local *l) {
  if (!ty_has_managed(l->ty)) return;
  if (agg_is_aggregate(l->ty)) {
    em_release_value_slots(l->ty, em_struct_local(l));
  } else {
    em_keep_local(l->ty, local_of(l), false);
  }
}

// *new T{...}: construct the box, copy the payload into N result
// slots (managed fields retained for the value's own ownership),
// then release the transient box
void em_emit_star_new(Expr *e) {
  WFunc *f = E.cur.wf;
  Ty *t = e->ty; // *T
  Ty *elem = t->elem;

      // *new T{...}: construct the box, copy the payload into N
      // result slots (retaining managed fields — the value co-
      // owns them), then release the transient box
      size_t size = agg_payload_size(elem) + HDR_SIZE;
      size = (size + 7) & ~(size_t)7;
      wop_i32(f, OP_I32_CONST, (int32_t)size);
      wcall(f, E.k.alloc);
      uint32_t p = em_temp(t);
      wset_local(f, p);
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST, 1);
      wmem(f, OP_I32_STORE, 2, 0);
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST, 0);
      wmem(f, OP_I32_STORE, 2, 4);
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST, (int32_t)em_drop_walker(elem));
      wmem(f, OP_I32_STORE, 2, 8);
      Decl *d2 = elem->decl;
      for (size_t i = 0; i < e->u.new_.nfields; i++) {
    Sym fname = e->u.new_.fields[i].name;
    size_t fi = (size_t)-1;
    for (size_t kk = 0; kk < d2->u.str.nfields; kk++)
      if (d2->u.str.fields[kk].name == fname) fi = kk;
    if (fi == (size_t)-1)
      em_err(e->span, "internal: unknown field in *new");
    Ty *ft = em_field_type(elem, fi);
    size_t off = field_heap_offset(elem, fi, NULL) + HDR_SIZE;
    uint32_t a = em_temp(ty_int(IW_I32));
    wget_local(f, p);
    wop_i32(f, OP_I32_CONST, (int32_t)off);
    wop(f, OP_I32_ADD);
    wset_local(f, a);
    emit_expr(e->u.new_.fields[i].val);
    em_store_field_staged(ft, a, elem, fi);
      }
      // copy the payload out, field slots in order; managed fields
      // get an extra retain for the value's own ownership
      size_t nslots = agg_slot_count(elem);
      uint32_t base = (uint32_t)(f->nparams + f->nlocals);
      for (size_t k = 0; k < nslots; k++)
    wlocal(f, agg_slot_lane(elem, k));
      for (size_t i = 0; i < d2->u.str.nfields; i++) {
    Ty *ft = em_field_type(elem, i);
    size_t sb = field_slot_base(elem, i);
    if (agg_is_aggregate(ft)) {
      size_t n2 = agg_slot_count(ft);
      for (size_t k = 0; k < n2; k++) {
        wget_local(f, p);
        wop_i32(f, OP_I32_CONST,
            (int32_t)(field_heap_offset(elem, i, NULL) +
                  HDR_SIZE + agg_lane_off(elem, i, k)));
        wop(f, OP_I32_ADD);
        wmem(f, agg_slot_lane(ft, k) == VT_I64 ? OP_I64_LOAD
                          : OP_I32_LOAD,
         2, 0);
        wset_local(f, base + sb + k);
      }
    } else {
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST,
          (int32_t)(field_heap_offset(elem, i, NULL) + HDR_SIZE));
      wop(f, OP_I32_ADD);
      wmem(f, lane_of(ft) == VT_I64 ? OP_I64_LOAD
            : lane_of(ft) == VT_F32 ? OP_F32_LOAD
            : lane_of(ft) == VT_F64 ? OP_F64_LOAD
                        : OP_I32_LOAD,
           2, 0);
      wset_local(f, base + sb);
    }
      }
      // value owns its managed fields now
      em_retain_value_slots(elem, base);
      // the box dies (walker releases its references)
      wget_local(f, p);
      wcall(f, k_release);
      // push the slot block
      for (size_t k = 0; k < nslots; k++)
        wget_local(f, base + k);
}

// *p: load the pointee (N slots for aggregates, one lane else)
void em_emit_deref(Expr *e) {
  WFunc *f = E.cur.wf;
  Ty *t = e->ty; // the pointee type
  uint32_t p = em_stage(e->u.un.e);
  if (!agg_is_aggregate(t)) {
    ValType lane = lane_of(t);
    wget_local(f, p);
    wop_i32(f, OP_I32_CONST, HDR_SIZE);
    wop(f, OP_I32_ADD);
    wmem(f, lane == VT_I64 ? OP_I64_LOAD : lane == VT_F32 ? OP_F32_LOAD
                : lane == VT_F64 ? OP_F64_LOAD : OP_I32_LOAD, 2, 0);
    return;
  }
  Decl *d = t->decl;
  for (size_t i = 0; i < d->u.str.nfields; i++) {
    Ty *ft = em_field_type(t, i);
    size_t n = agg_is_aggregate(ft) ? agg_slot_count(ft) : 1;
    if (agg_is_aggregate(ft)) {
      for (size_t k = 0; k < n; k++) {
        wget_local(f, p);
        wop_i32(f, OP_I32_CONST,
                (int32_t)(field_heap_offset(t, i, NULL) + HDR_SIZE +
                          agg_lane_off(t, i, k)));
        wop(f, OP_I32_ADD);
        wmem(f, agg_slot_lane(ft, k) == VT_I64 ? OP_I64_LOAD
                                               : OP_I32_LOAD, 2, 0);
      }
    } else {
      wget_local(f, p);
      wop_i32(f, OP_I32_CONST,
              (int32_t)(field_heap_offset(t, i, NULL) + HDR_SIZE));
      wop(f, OP_I32_ADD);
      wmem(f, lane_of(ft) == VT_I64 ? OP_I64_LOAD
                    : lane_of(ft) == VT_F32 ? OP_F32_LOAD
                    : lane_of(ft) == VT_F64 ? OP_F64_LOAD : OP_I32_LOAD,
           2, 0);
    }
    (void)n;
  }
}

// ------------------------------------------------------------ walkers

// register (once) a drop walker for a container type with managed
// members; returns the walker index (0 = nothing to walk)
uint32_t em_drop_walker(Ty *t) {
  if (t->k == TY_SLICE) {
    if (!t->elem || !ty_has_managed(t->elem)) return 0;
  } else if (t->k == TY_STRUCT) {
    Decl *d = t->decl;
    extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
    bool any = false;
    for (size_t i = 0; i < d->u.str.nfields && !any; i++)
      any = ty_has_managed(ck_field_type_at(&g_emck, d, t, i));
    if (!any) return 0;
  } else {
    return 0;
  }
  void *hit = map_get(&g_walker_idx, (Sym)t);
  if (hit) return (uint32_t)(uintptr_t)hit;

  static ValType p1i[1] = {VT_I32};
  WFunc *wf = wfunc_new(E.m, "$w_drop_walk", p1i, 1, NULL, 0);
  uint32_t idx = (uint32_t)(g_nwalkers + 1);
  map_put(&g_walker_idx, (Sym)t, (void *)(uintptr_t)idx);
  APUSH_AR(E.ar, g_walkers, g_nwalkers,
           ((WalkerReg){.t = t, .wf = wf, .idx = idx}));

  // the keep helpers emit into E.cur.wf — point it at the walker
  // while its body is built, then restore the interrupted function
  WFunc *saved_wf = E.cur.wf;
  FnCtx saved_cur = E.cur;
  E.cur.wf = wf;

  // body(block): release every managed member
  if (t->k == TY_SLICE) {
    Ty *et = t->elem;
    WFunc *f = wf;
    wlocal(f, VT_I32); // 1: i
    wget_local(f, 0);
    wmem(f, OP_I32_LOAD, 2, 12); // len = [block+12]
    wif_void(f);                 // len > 0 (do-while guard)
    wloop(f);
    // element i staged at 16+i*esz, then kept by its type
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, 16);
    wop(f, OP_I32_ADD);
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, (int32_t)em_elem_size(et));
    wop(f, OP_I32_MUL);
    wop(f, OP_I32_ADD);
    if (agg_is_aggregate(et)) {
      // stage the slots, then walk them
      uint32_t base = (uint32_t)(f->nparams + f->nlocals);
      for (size_t k = 0; k < agg_slot_count(et); k++)
        wlocal(f, agg_slot_lane(et, k));
      for (size_t k = agg_slot_count(et); k > 0; k--)
        wset_local(f, base + k - 1);
      em_release_value_slots(et, base);
    } else {
      uint32_t v = (uint32_t)(f->nparams + f->nlocals);
      wlocal(f, lane_of(et));
      wmem(f, lane_of(et) == VT_I64 ? OP_I64_LOAD : OP_I32_LOAD, 2, 0);
      wset_local(f, v);
      em_keep_local(et, v, false);
    }
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wset_local(f, 1);
    wget_local(f, 1);
    wget_local(f, 0);
    wmem(f, OP_I32_LOAD, 2, 12);
    wop(f, OP_I32_LT_U);
    wbr_if(f, 0);
    wend(f);
    wend(f);
  } else {
    // struct: fixed fields, no loop
    Decl *d = t->decl;
    extern Ty *ck_field_type_at(Ck * ck, Decl * sd, Ty * agg, size_t fi);
    WFunc *f = wf;
    for (size_t i = 0; i < d->u.str.nfields; i++) {
      Ty *ft = ck_field_type_at(&g_emck, d, t, i);
      size_t off = field_heap_offset(t, i, NULL) + HDR_SIZE;
      if (agg_is_aggregate(ft)) {
        uint32_t base = (uint32_t)(f->nparams + f->nlocals);
        for (size_t k = 0; k < agg_slot_count(ft); k++)
          wlocal(f, agg_slot_lane(ft, k));
        for (size_t k = 0; k < agg_slot_count(ft); k++) {
          wget_local(f, 0);
          wop_i32(f, OP_I32_CONST,
                  (int32_t)(off + agg_lane_off(t, i, k)));
          wop(f, OP_I32_ADD);
          wmem(f, agg_slot_lane(ft, k) == VT_I64 ? OP_I64_LOAD : OP_I32_LOAD,
               2, 0);
          wset_local(f, base + k);
        }
        em_release_value_slots(ft, base);
      } else if (ty_is_managed(ft)) {
        uint32_t v = (uint32_t)(f->nparams + f->nlocals);
        wlocal(f, lane_of(ft));
        wget_local(f, 0);
        wop_i32(f, OP_I32_CONST, (int32_t)off);
        wop(f, OP_I32_ADD);
        wmem(f, lane_of(ft) == VT_I64 ? OP_I64_LOAD : OP_I32_LOAD, 2, 0);
        wset_local(f, v);
        em_keep_local(ft, v, false);
      }
    }
  }
  wend(wf);
  E.cur = saved_cur; // back to the interrupted function
  (void)saved_wf;
  return idx;
}

// bake the registered walker cases into $w_drop_dispatch (call after
// all emission; registration order is deterministic)
void em_finalize_drop_dispatch(Kfns *k) {
  WFunc *f = k->drop_dispatch;
  for (size_t i = 0; i < g_nwalkers; i++) {
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, (int32_t)g_walkers[i].idx);
    wop(f, OP_I32_EQ);
    wif_void(f);
    wget_local(f, 1);
    wcall(f, g_walkers[i].wf);
    wend(f);
  }
  wend(f);
}
