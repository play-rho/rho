// emit5.c — the closure wave. A closure value is the packed pair
// (table_idx << 32 | env_ptr) on the i64 lane; the env is a capture
// box ([rc, wrc, walker][cap0][cap1]..., one lane slot per capture;
// managed captures retained by the box, released by its walker in
// the SHARED drop-dispatch table, id space 0x40000000+). Closure
// bodies compile as wasm fns taking env as param 0; captured
// identifiers load lazily from the env (local_of routes them). Calls
// through fn-typed values push (env, args..., idx) and ride
// call_indirect — no trampolines. Table indices assign eagerly.

#include "emit_i.h"

// public mirror of the checker's CapList
typedef struct CapListPub {
  Local **caps;
  size_t ncaps;
} CapListPub;

typedef struct CloInfo {
  Expr *site;
  WFunc *wf; // (env, params...) -> ret
  Local **caps;
  size_t ncaps;
  uint32_t table_idx;
  bool emitted;
} CloInfo;

static CloInfo *g_clos;
static size_t g_nclos;
static uint32_t g_clos_next;

typedef struct {
  Local **caps;
  size_t n;
  WFunc *wf;
  uint32_t idx; // 0x40000000-based
} CapWalk;
static CapWalk *g_capwalks;
static size_t g_ncapwalks;

// the closure being emitted (captured reads route through local_of)
Local **E_cur_caps_pub;
size_t E_ncur_caps_pub;
static uint32_t E_env_local;

// capture byte sizes: scalars take their lane; aggregates take the
// sum of their slot lanes (by-copy, spec/syntax 6.8)
static size_t cap_bytes(Ty *t) {
  if (agg_is_aggregate(t)) {
    size_t b = 0;
    for (size_t k = 0; k < agg_slot_count(t); k++)
      b += em_lane_bytes(agg_slot_lane(t, k));
    return b;
  }
  return em_lane_bytes(lane_of(t));
}

// byte offset of capture i's field inside the box data
static size_t cap_off(Local **caps, size_t i) {
  size_t off = 0;
  for (size_t k = 0; k < i; k++) off += cap_bytes(caps[k]->ty);
  return off;
}

// walker id in the shared dispatch (0x40000000 space, dedup+emit now)
static uint32_t cap_walker_of(Local **caps, size_t n) {
  for (size_t i = 0; i < g_ncapwalks; i++)
    if (g_capwalks[i].n == n) {
      bool same = true;
      for (size_t k = 0; k < n; k++)
        if (g_capwalks[i].caps[k]->ty != caps[k]->ty) same = false;
      if (same) return g_capwalks[i].idx;
    }
  static ValType p1i[1] = {VT_I32};
  WFunc *wf = wfunc_new(E.m, "$w_cap_walk", p1i, 1, NULL, 0);
  for (size_t i = 0; i < n; i++) {
    Ty *t = caps[i]->ty;
    if (agg_is_aggregate(t)) {
      if (!ty_is_managed(t)) continue;
      // load the slot block, then release managed fields
      size_t sn = agg_slot_count(t);
      uint32_t base = (uint32_t)(wf->nparams + wf->nlocals);
      for (size_t k = 0; k < sn; k++) wlocal(wf, agg_slot_lane(t, k));
      size_t soff = 0;
      for (size_t k = 0; k < sn; k++) {
        ValType ln = agg_slot_lane(t, k);
        wget_local(wf, 0);
        wop_i32(wf, OP_I32_CONST,
                (int32_t)(12 + cap_off(caps, i) + soff));
        wop(wf, OP_I32_ADD);
        wmem(wf, ln == VT_I64 ? OP_I64_LOAD
                              : ln == VT_F32 ? OP_F32_LOAD
                              : ln == VT_F64 ? OP_F64_LOAD
                                             : OP_I32_LOAD,
             2, 0);
        wset_local(wf, base + k);
        soff += em_lane_bytes(ln);
      }
      em_release_value_slots(t, base);
      continue;
    }
    if (!ty_is_managed(t)) continue;
    size_t off = 12 + cap_off(caps, i);
    uint32_t v = (uint32_t)(wf->nparams + wf->nlocals);
    wlocal(wf, lane_of(t));
    wget_local(wf, 0);
    wop_i32(wf, OP_I32_CONST, (int32_t)off);
    wop(wf, OP_I32_ADD);
    wmem(wf, lane_of(t) == VT_I64 ? OP_I64_LOAD : OP_I32_LOAD, 2, 0);
    wset_local(wf, v);
    wget_local(wf, v);
    if (t->k == TY_STRING || t->k == TY_SLICE) {
      wop_i64(wf, OP_I64_CONST, 32);
      wop(wf, OP_I64_SHR_U);
      wop(wf, OP_I32_WRAP_I64);
      wcall(wf, E.k.drelease);
    } else if (t->k == TY_FN) {
      wcall(wf, E.k.drelease);
    } else {
      wcall(wf, em_release_fn());
    }
  }
  wend(wf);
  uint32_t idx = 0x40000000u + (uint32_t)g_ncapwalks;
  CapWalk cw = {.caps = caps, .n = n, .wf = wf, .idx = idx};
  APUSH_AR(E.ar, g_capwalks, g_ncapwalks, cw);
  return idx;
}

// captured read: load the env field into a fresh temp; aggregates
// load their slot block and return its base
uint32_t em_cap_load(Local *l) {
  for (size_t i = 0; i < E_ncur_caps_pub; i++)
    if (E_cur_caps_pub[i] == l) {
      WFunc *f = E.cur.wf;
      Ty *t = l->ty;
      size_t n = agg_is_aggregate(t) ? agg_slot_count(t) : 1;
      uint32_t v = (uint32_t)(f->nparams + f->nlocals);
      if (agg_is_aggregate(t))
        for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(t, k));
      else
        wlocal(f, lane_of(t));
      size_t soff = 0;
      for (size_t k = 0; k < n; k++) {
        ValType ln = agg_is_aggregate(t) ? agg_slot_lane(t, k)
                                         : lane_of(t);
        wget_local(f, E_env_local);
        wop_i32(f, OP_I32_CONST,
                (int32_t)(12 + cap_off(E_cur_caps_pub, i) + soff));
        wop(f, OP_I32_ADD);
        wmem(f, ln == VT_I64 ? OP_I64_LOAD
                             : ln == VT_F32 ? OP_F32_LOAD
                             : ln == VT_F64 ? OP_F64_LOAD
                                            : OP_I32_LOAD,
             2, 0);
        wset_local(f, v + k);
        soff += em_lane_bytes(ln);
      }
      return v;
    }
  return UINT32_MAX;
}

// a call through a fn-typed value
void emit_indirect_call(Expr *e) {
  WFunc *f = E.cur.wf;
  Expr *callee = e->u.call.callee;
  Ty *sig = callee->ty;
  uint32_t pv = em_stage(callee);
  // pack: (table_idx << 32) | env — high idx, low env
  uint32_t env = em_temp(ty_int(IW_I32));
  wget_local(f, pv);
  wop(f, OP_I32_WRAP_I64);
  wset_local(f, env);
  uint32_t idx = em_temp(ty_int(IW_I32));
  wget_local(f, pv);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHR_U);
  wop(f, OP_I32_WRAP_I64);
  wset_local(f, idx);
  wget_local(f, env);
  for (size_t i = 0; i < e->u.call.nargs; i++)
    emit_arg_kept_pub(e->u.call.args[i].val);
  ValType params[36];
  size_t np = 0;
  params[np++] = VT_I32;
  for (size_t i = 0; i < sig->nparams && np < 35; i++) {
    Ty *pt = sig->params[i];
    size_t n = agg_is_aggregate(pt) ? agg_slot_count(pt) : 1;
    for (size_t k = 0; k < n && np < 35; k++)
      params[np++] = agg_is_aggregate(pt) ? agg_slot_lane(pt, k)
                                         : lane_of(pt);
  }
  ValType results[4];
  size_t nr = 0;
  if (!ty_eq(sig->ret, ty_unit())) {
    size_t n = agg_is_aggregate(sig->ret) ? agg_slot_count(sig->ret) : 1;
    for (size_t k = 0; k < n && nr < 4; k++)
      results[nr++] = agg_is_aggregate(sig->ret)
                          ? agg_slot_lane(sig->ret, k)
                          : lane_of(sig->ret);
  }
  uint32_t tidx =
      wmod_intern_type(E.m, params, np, nr ? results : NULL, nr);
  wget_local(f, idx);
  wcall_indirect(f, tidx, 0);
}

// the closure expression: capture box + packed value
void emit_closure(Expr *e) {
  WFunc *f = E.cur.wf;
  CloInfo *ci = NULL;
  for (size_t i = 0; i < g_nclos; i++)
    if (g_clos[i].site == e) {
      ci = &g_clos[i];
      break;
    }
  if (!ci) {
    Ty *sig = e->ty;
    ValType params[36];
    size_t np = 0;
    params[np++] = VT_I32; // env
    for (size_t i = 0; i < sig->nparams && np < 35; i++) {
      Ty *pt = sig->params[i];
      size_t n = agg_is_aggregate(pt) ? agg_slot_count(pt) : 1;
      for (size_t k = 0; k < n && np < 35; k++)
        params[np++] = agg_is_aggregate(pt) ? agg_slot_lane(pt, k)
                                           : lane_of(pt);
    }
    ValType results[4];
    size_t nr = 0;
    if (!ty_eq(sig->ret, ty_unit())) {
      size_t n = agg_is_aggregate(sig->ret) ? agg_slot_count(sig->ret) : 1;
      for (size_t k = 0; k < n && nr < 4; k++)
        results[nr++] = agg_is_aggregate(sig->ret)
                            ? agg_slot_lane(sig->ret, k)
                            : lane_of(sig->ret);
    }
    WFunc *wf = wfunc_new(E.m, "$closure", params, np,
                          nr ? results : NULL, nr);
    Local **caps = NULL;
    size_t ncaps = 0;
    if (e->sem) {
      caps = ((CapListPub *)e->sem)->caps;
      ncaps = ((CapListPub *)e->sem)->ncaps;
    }
    CloInfo c = {.site = e,       .wf = wf,       .caps = caps,
                 .ncaps = ncaps,  .table_idx = g_clos_next++,
                 .emitted = false};
    APUSH_AR(E.ar, g_clos, g_nclos, c);
    ci = &g_clos[g_nclos - 1];
  }
  size_t ncaps = ci->ncaps;
  size_t size = 12;
  for (size_t i = 0; i < ncaps; i++)
    size += cap_bytes(ci->caps[i]->ty);
  size = (size + 7) & ~(size_t)7;
  wop_i32(f, OP_I32_CONST, (int32_t)size);
  wcall(f, E.k.alloc);
  uint32_t env = em_temp(ty_int(IW_I32));
  wset_local(f, env);
  bool managed = false;
  for (size_t i = 0; i < ncaps; i++)
    if (ty_is_managed(ci->caps[i]->ty)) managed = true;
  wget_local(f, env);
  wop_i32(f, OP_I32_CONST, 1);
  wmem(f, OP_I32_STORE, 2, 0);
  wget_local(f, env);
  wop_i32(f, OP_I32_CONST, 0);
  wmem(f, OP_I32_STORE, 2, 4);
  uint32_t walk = 0;
  if (managed) walk = cap_walker_of(ci->caps, ncaps);
  wget_local(f, env);
  wop_i32(f, OP_I32_CONST, (int32_t)walk);
  wmem(f, OP_I32_STORE, 2, 8);
  for (size_t i = 0; i < ncaps; i++) {
    Ty *t = ci->caps[i]->ty;
    size_t off = 12 + cap_off(ci->caps, i);
    if (agg_is_aggregate(t)) {
      // by-copy: stage the slot block, retain managed fields, store
      // each slot into the box
      size_t n = agg_slot_count(t);
      uint32_t base = (uint32_t)(f->nparams + f->nlocals);
      for (size_t k = 0; k < n; k++) wlocal(f, agg_slot_lane(t, k));
      for (size_t k = 0; k < n; k++)
        wget_local(f, em_struct_local(ci->caps[i]) + k);
      for (size_t k = n; k > 0; k--) wset_local(f, base + k - 1);
      em_retain_value_slots(t, base);
      size_t soff = 0;
      for (size_t k = 0; k < n; k++) {
        ValType ln = agg_slot_lane(t, k);
        wget_local(f, env);
        wop_i32(f, OP_I32_CONST, (int32_t)(off + soff));
        wop(f, OP_I32_ADD);
        wget_local(f, base + k);
        wmem(f, ln == VT_I64 ? OP_I64_STORE
                             : ln == VT_F32 ? OP_F32_STORE
                             : ln == VT_F64 ? OP_F64_STORE
                                            : OP_I32_STORE,
             2, 0);
        soff += em_lane_bytes(ln);
      }
      continue;
    }
    uint32_t v = em_temp(t);
    wget_local(f, local_of(ci->caps[i]));
    wset_local(f, v);
    if (ty_is_managed(t)) em_keep_local(t, v, true);
    wget_local(f, env);
    wop_i32(f, OP_I32_CONST, (int32_t)off);
    wop(f, OP_I32_ADD);
    wget_local(f, v);
    wmem(f, lane_of(t) == VT_I64 ? OP_I64_STORE : OP_I32_STORE, 2, 0);
  }
  wop_i32(f, OP_I32_CONST, (int32_t)ci->table_idx);
  wop(f, OP_I64_EXTEND_I32_U);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHL);
  wget_local(f, env);
  wop(f, OP_I64_EXTEND_I32_U);
  wop(f, OP_I64_OR);
}

// one closure body: env is wasm param 0; closure params after it;
// captured identifiers load lazily (local_of -> em_cap_load)
static void emit_closure_body(CloInfo *ci) {
  Expr *e = ci->site;
  Ty *sig = e->ty;
  WFunc *saved_wf = E.cur.wf;
  FnSym *saved_fn = E.cur.fn;
  Map saved_map = E.cur.local_idx;
  Local **saved_caps = E_cur_caps_pub;
  size_t saved_ncaps = E_ncur_caps_pub;
  uint32_t saved_env = E_env_local;
  E.cur.wf = ci->wf;
  E.cur.fn = NULL;
  map_init(&E.cur.local_idx, E.ar);
  E_cur_caps_pub = ci->caps;
  E_ncur_caps_pub = ci->ncaps;
  E_env_local = 0;
  uint32_t slot = 1;
  for (size_t i = 0; i < sig->nparams; i++) {
    Ty *pt = sig->params[i];
    size_t n = agg_is_aggregate(pt) ? agg_slot_count(pt) : 1;
    if (e->u.closure.param_locals && e->u.closure.param_locals[i])
      map_put(&E.cur.local_idx,
              (Sym)e->u.closure.param_locals[i],
              (void *)(uintptr_t)(slot + 1));
    slot += n;
  }
  extern void em_emit_block(Block * b);
  em_emit_block(e->u.closure.body);
  wend(E.cur.wf);
  E.cur.wf = saved_wf;
  E.cur.fn = saved_fn;
  E.cur.local_idx = saved_map;
  E_cur_caps_pub = saved_caps;
  E_ncur_caps_pub = saved_ncaps;
  E_env_local = saved_env;
}

// after all emission: bodies, cap-walker cases into the SHARED
// dispatch (0x40000000 ids), and the fn table (eager order)
void em_finalize_closures(void) {
  for (size_t i = 0; i < g_nclos; i++) {
    if (g_clos[i].emitted) continue;
    g_clos[i].emitted = true;
    emit_closure_body(&g_clos[i]);
  }
  if (g_ncapwalks > 0) {
    WFunc *f = E.k.drop_dispatch;
    for (size_t i = 0; i < g_ncapwalks; i++) {
      wget_local(f, 0);
      wop_i32(f, OP_I32_CONST, (int32_t)g_capwalks[i].idx);
      wop(f, OP_I32_EQ);
      wif_void(f);
      wget_local(f, 1);
      wcall(f, g_capwalks[i].wf);
      wend(f);
    }
  }
  {
    // the fn table: closures at their eager indices, dyn vtable
    // entries continuing after them (deterministic order)
    uint32_t base = g_clos_next;
    size_t ndyn_ent = 0;
    for (size_t i = 0; i < g_nvts; i++) ndyn_ent += g_vts[i].n;
    uint32_t next_idx = base;
    for (size_t i = 0; i < g_nvts; i++) {
      Vt *vt = &g_vts[i];
      for (size_t k = 0; k < vt->n; k++) {
        FnSym *f = vt->entries[k];
        WFunc *wf = map_get(&E.fn_of, (Sym)f);
        if (!wf) {
          em_err(NOSPAN, "internal: dyn vtable entry without a wasm fn");
          f->emit = (void *)(uintptr_t)(next_idx++ + 1);
          continue;
        }
        f->emit = (void *)(uintptr_t)(next_idx++ + 1);
      }
    }
    // the vtable blob: STRIDE 16 slots, entry i32 at vt*64 + slot*4
    size_t blob_n = g_nvts * 64;
    uint8_t *blob = arena_alloc(E.ar, blob_n ? blob_n : 1, 8);
    memset(blob, 0, blob_n ? blob_n : 1);
    for (size_t i = 0; i < g_nvts; i++) {
      Vt *vt = &g_vts[i];
      for (size_t k = 0; k < vt->n && k < 16; k++) {
        FnSym *f = vt->entries[k];
        uint32_t idx = (uint32_t)(uintptr_t)f->emit - 1;
        memcpy(blob + i * 64 + k * 4, &idx, 4);
      }
    }
    // contents land at the base reserved at emit start (call sites
    // already baked it)
    wdata_seg(E.m, g_vtbase, (const char *)blob, blob_n);
    size_t nslots = base + ndyn_ent;
    if (nslots > 0) {
      WFunc **tab = arena_alloc(E.ar, nslots * sizeof(WFunc *), 8);
      memset(tab, 0, nslots * sizeof(WFunc *));
      for (size_t i = 0; i < g_nclos; i++)
        tab[g_clos[i].table_idx] = g_clos[i].wf;
      for (size_t i = 0; i < g_nvts; i++) {
        Vt *vt = &g_vts[i];
        for (size_t k = 0; k < vt->n; k++) {
          FnSym *f = vt->entries[k];
          uint32_t idx = (uint32_t)(uintptr_t)f->emit - 1;
          tab[idx] = map_get(&E.fn_of, (Sym)f);
        }
      }
      welem_seg(E.m, tab, nslots, 0);
    }
  }
}

uint32_t g_vtbase = 0;
