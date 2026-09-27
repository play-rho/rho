// wasm_writer.c — wasm32 binary serialization: LEB128, canonical
// section order, pooled string data.

#include "wasm.h"

void welem_seg(WModule *m, WFunc **fns, size_t nfns, uint32_t base) {
  WElem el = {.fns = fns, .nfns = nfns, .base = base};
  APUSH_AR(m->ar, m->elems, m->nelems, el);
}

WModule *wmod_new(Arena *ar) {
  WModule *m = arena_zalloc(ar, sizeof(WModule), 8);
  m->ar = ar;
  m->mem_min_pages = 1;
  map_init(&m->pool, ar);
  return m;
}

WFunc *wfunc_new(WModule *m, const char *name, ValType *params, size_t np,
                 ValType *results, size_t nr) {
  WFunc *f = arena_zalloc(m->ar, sizeof(WFunc), 8);
  f->name = name;
  // copy: callers legitimately pass stack arrays
  f->params = arena_alloc(m->ar, (np ? np : 1) * sizeof(ValType), 4);
  for (size_t i = 0; i < np; i++) f->params[i] = params[i];
  f->nparams = np;
  f->results = arena_alloc(m->ar, (nr ? nr : 1) * sizeof(ValType), 4);
  for (size_t i = 0; i < nr; i++) f->results[i] = results[i];
  f->nresults = nr;
  buf_init(&f->body);
  // the function index is the creation order — callers emit `call`
  // with these indices while building bodies
  f->findex = (uint32_t)m->nfuncs;
  APUSH_AR(m->ar, m->funcs, m->nfuncs, f);
  return f;
}

WFunc *wfunc_import(WModule *m, const char *mod, const char *field,
                    ValType *params, size_t np, ValType *results, size_t nr) {
  WFunc *f = wfunc_new(m, field, params, np, results, nr);
  f->is_import = true;
  f->import_module = mod;
  f->import_field = field;
  return f;
}

uint32_t wglobal_new(WModule *m, ValType ty, bool mutable_, uint64_t init) {
  WGlobal g = {.ty = ty, .mutable_ = mutable_, .has_init_bytes = false,
               .init_bytes = NULL, .init_len = 0};
  g.init_bytes = arena_dup(m->ar, &init, 8);
  g.init_len = 8;
  g.has_init_bytes = true;
  APUSH_AR(m->ar, m->globals, m->nglobals, g);
  return (uint32_t)(m->nglobals - 1);
}

void wdata_seg(WModule *m, uint32_t offset, const void *bytes, size_t len) {
  WDataSeg d = {.offset = offset, .bytes = arena_dup(m->ar, bytes, len),
                .len = len};
  APUSH_AR(m->ar, m->data, m->ndata, d);
}

uint32_t wpool_str(WModule *m, const char *bytes, size_t len) {
  Sym key = sym_intern(m->ar, bytes, len);
  void *hit = map_get(&m->pool, key);
  if (hit) return (uint32_t)((uintptr_t)hit - 1);
  // align pool to 8
  m->pool_top = (m->pool_top + 7) & ~7u;
  uint32_t off = m->pool_top;
  wdata_seg(m, off, bytes, len);
  m->pool_top += (uint32_t)((len + 7) & ~7ull);
  map_put(&m->pool, key, (void *)(uintptr_t)(off + 1));
  return off;
}

// ------------------------------------------------------------ emitters

void wop(WFunc *f, uint8_t op) {
  buf_putc(&f->body, (char)op);
  // label math: structured contexts are counted at the single
  // opcode chokepoint (break/continue compute relative depths)
  if (op == OP_IF || op == OP_BLOCK || op == OP_LOOP) f->nctrl++;
}

static void leb_u32(Buf *b, uint32_t v) {
  do {
    uint8_t byte = v & 0x7f;
    v >>= 7;
    if (v) byte |= 0x80;
    buf_putc(b, (char)byte);
  } while (v);
}

static void leb_i64s(Buf *b, int64_t v) {
  bool more = true;
  while (more) {
    uint8_t byte = v & 0x7f;
    v >>= 7;
    if ((v == 0 && !(byte & 0x40)) || (v == -1 && (byte & 0x40)))
      more = false;
    else
      byte |= 0x80;
    buf_putc(b, (char)byte);
  }
}

static void leb_i32s(Buf *b, int32_t v) { leb_i64s(b, v); }

void wop_i32(WFunc *f, uint8_t op, int32_t v) {
  wop(f, op);
  leb_i32s(&f->body, v);
}
void wop_u32(WFunc *f, uint8_t op, uint32_t v) {
  wop(f, op);
  leb_u32(&f->body, v);
}
void wop_i64(WFunc *f, uint8_t op, int64_t v) {
  wop(f, op);
  leb_i64s(&f->body, v);
}
void wop_f64(WFunc *f, uint8_t op, double v) {
  wop(f, op);
  uint64_t bits;
  memcpy(&bits, &v, 8);
  for (int i = 0; i < 8; i++) buf_putc(&f->body, (char)(bits >> (8 * i)));
}
void wop_f32(WFunc *f, uint8_t op, float v) {
  wop(f, op);
  uint32_t bits;
  memcpy(&bits, &v, 4);
  for (int i = 0; i < 4; i++) buf_putc(&f->body, (char)(bits >> (8 * i)));
}
static Arena *g_wr_arena(void) {
  static Arena *a = NULL;
  if (!a) a = arena_new();
  return a;
}

void wlocal(WFunc *f, ValType ty) {
  APUSH_AR(g_wr_arena(), f->locals, f->nlocals, ty);
}
void wbr(WFunc *f, uint32_t depth) { wop_u32(f, OP_BR, depth); }
void wbr_if(WFunc *f, uint32_t depth) { wop_u32(f, OP_BR_IF, depth); }
void wblock(WFunc *f, uint8_t blocktype) {
  wop(f, OP_BLOCK);
  buf_putc(&f->body, (char)blocktype);
}
void wloop(WFunc *f) {
  wop(f, OP_LOOP);
  buf_putc(&f->body, 0x40);
}
void wif_void(WFunc *f) {
  wop(f, OP_IF);
  buf_putc(&f->body, 0x40);
}
void welse(WFunc *f) { wop(f, OP_ELSE); }
void wend(WFunc *f) {
  wop(f, OP_END);
  if (f->nctrl) f->nctrl--;
}
void wcall(WFunc *f, WFunc *g) { wop_u32(f, OP_CALL, g->findex); }
void wcall_indirect(WFunc *f, uint32_t type_idx, uint32_t table) {
  wop(f, OP_CALL_INDIRECT);
  w_leb_u32(f, type_idx);
  w_leb_u32(f, table);
}
void wget_local(WFunc *f, uint32_t i) { wop_u32(f, OP_LOCAL_GET, i); }
void wset_local(WFunc *f, uint32_t i) { wop_u32(f, OP_LOCAL_SET, i); }
void wtee_local(WFunc *f, uint32_t i) { wop_u32(f, OP_LOCAL_TEE, i); }
void wret(WFunc *f) { wop(f, OP_RETURN); }
void wdrop(WFunc *f) { wop(f, OP_DROP); }
void wunreachable(WFunc *f) { wop(f, OP_UNREACHABLE); }
void w_leb_u32(WFunc *f, uint32_t v) { leb_u32(&f->body, v); }
void w_leb_i32(WFunc *f, int32_t v) { leb_i32s(&f->body, v); }
void w_leb_i64(WFunc *f, int64_t v) { leb_i64s(&f->body, v); }
void wmem(WFunc *f, uint8_t op, uint32_t align, uint32_t offset) {
  wop(f, op);
  leb_u32(&f->body, align);
  leb_u32(&f->body, offset);
}
void wmod_set_start(WModule *m, WFunc *f) { m->start = f; }

// ------------------------------------------------------------ types

typedef struct TypeEnt {
  ValType *params;
  size_t np;
  ValType *results;
  size_t nr;
} TypeEnt;


uint32_t wmod_intern_type(WModule *m, ValType *params, size_t np,
                          ValType *results, size_t nr) {
  for (size_t t = 0; t < m->ntypes; t++) {
    TypeEnt *cur = (TypeEnt *)&m->types[t];
    if (cur->np == np && cur->nr == nr) {
      bool same = true;
      for (size_t i = 0; i < np; i++)
        if (cur->params[i] != params[i]) same = false;
      for (size_t i = 0; i < nr; i++)
        if (cur->results[i] != results[i]) same = false;
      if (same) return (uint32_t)t;
    }
  }
  // the arrays are caller stack memory: copy into the arena
  ValType *ps = arena_alloc(m->ar, (np ? np : 1) * sizeof(ValType), 4);
  for (size_t i = 0; i < np; i++) ps[i] = params[i];
  ValType *rs = arena_alloc(m->ar, (nr ? nr : 1) * sizeof(ValType), 4);
  for (size_t i = 0; i < nr; i++) rs[i] = results[i];
  TypeEnt te = {ps, np, rs, nr};
  APUSH_AR(m->ar, m->types, m->ntypes, te);
  return (uint32_t)(m->ntypes - 1);
}

// ------------------------------------------------------------ serialize

static void put_u8(Buf *b, uint8_t v) { buf_putc(b, (char)v); }
static void put_leb_u32(Buf *b, uint32_t v) { leb_u32(b, v); }
static void put_name(Buf *b, const char *s) {
  size_t n = strlen(s);
  put_leb_u32(b, (uint32_t)n);
  buf_write(b, s, n);
}
static void put_vt(Buf *b, ValType t) {
  // wasm binary valtype encodings (not the enum values)
  put_u8(b, t == VT_I32 ? 0x7F : t == VT_I64 ? 0x7E
              : t == VT_F32 ? 0x7D : 0x7C);
}

// a (params, results) signature, canonicalized by content

size_t wmod_serialize(WModule *m, Buf *out) {
  // function indices were assigned at creation (call sites use them)
  size_t nimports = 0;
  for (size_t i = 0; i < m->nfuncs; i++)
    if (m->funcs[i]->is_import) nimports++;

  // intern every fn signature into the module's type table
  uint32_t *func_type = arena_zalloc(m->ar, m->nfuncs * sizeof(uint32_t), 8);
  for (size_t i = 0; i < m->nfuncs; i++) {
    WFunc *f = m->funcs[i];
    func_type[i] =
        wmod_intern_type(m, f->params, f->nparams, f->results, f->nresults);
  }
  TypeEnt *types = (TypeEnt *)m->types;
  size_t ntypes = m->ntypes;

  buf_write(out, "\0asm", 4);
  put_u8(out, 1); // version LE (little-endian bytes 1,0,0,0)
  put_u8(out, 0); put_u8(out, 0); put_u8(out, 0);

  // ---- section 1: types
  {
    Buf s;
    buf_init(&s);
    put_leb_u32(&s, (uint32_t)ntypes);
    for (size_t t = 0; t < ntypes; t++) {
      put_u8(&s, 0x60);
      put_leb_u32(&s, (uint32_t)types[t].np);
      for (size_t i = 0; i < types[t].np; i++) put_vt(&s, types[t].params[i]);
      put_leb_u32(&s, (uint32_t)types[t].nr);
      for (size_t i = 0; i < types[t].nr; i++) put_vt(&s, types[t].results[i]);
    }
    put_u8(out, 1);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 2: imports (wasi)
  if (nimports > 0) {
    Buf s;
    buf_init(&s);
    put_leb_u32(&s, (uint32_t)nimports);
    for (size_t i = 0; i < m->nfuncs; i++) {
      WFunc *f = m->funcs[i];
      if (!f->is_import) continue;
      put_name(&s, f->import_module);
      put_name(&s, f->import_field);
      put_u8(&s, 0x00); // func import
      put_leb_u32(&s, func_type[i]);
    }
    put_u8(out, 2);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 3: functions
  if (m->nfuncs > nimports) {
    Buf s;
    buf_init(&s);
    size_t ndefined = 0;
    for (size_t i = 0; i < m->nfuncs; i++)
      if (!m->funcs[i]->is_import) ndefined++;
    put_leb_u32(&s, (uint32_t)ndefined);
    for (size_t i = 0; i < m->nfuncs; i++)
      if (!m->funcs[i]->is_import)
        put_leb_u32(&s, func_type[i]);
    put_u8(out, 3);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 4: table (one funcref, sized by the elements)
  {
    size_t total = 0;
    for (size_t i = 0; i < m->nelems; i++) {
      size_t end = m->elems[i].base + m->elems[i].nfns;
      if (end > total) total = end;
    }
    if (total > 0) {
      Buf s;
      buf_init(&s);
      put_leb_u32(&s, 1);
      put_u8(&s, 0x70); // funcref
      put_u8(&s, 0x00); // no max
      put_leb_u32(&s, (uint32_t)total);
      put_u8(out, 4);
      put_leb_u32(out, (uint32_t)s.len);
      buf_write(out, s.p, s.len);
      buf_free(&s);
    }
  }

  // ---- section 5: memory (one, min pages)
  {
    Buf s;
    buf_init(&s);
    put_leb_u32(&s, 1);
    put_u8(&s, 0x00); // no max
    put_leb_u32(&s, m->mem_min_pages);
    put_u8(out, 5);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 6: globals
  if (m->nglobals > 0) {
    Buf s;
    buf_init(&s);
    put_leb_u32(&s, (uint32_t)m->nglobals);
    for (size_t i = 0; i < m->nglobals; i++) {
      WGlobal *g = &m->globals[i];
      put_vt(&s, g->ty);
      put_u8(&s, g->mutable_ ? 1 : 0);
      // init const-expr from stored LE bytes of the right width
      if (g->ty == VT_I64) {
        put_u8(&s, OP_I64_CONST);
        uint64_t v = 0;
        memcpy(&v, g->init_bytes, 8);
        int64_t sv = (int64_t)v;
        leb_i64s(&s, sv);
      } else {
        put_u8(&s, OP_I32_CONST);
        uint32_t v = 0;
        memcpy(&v, g->init_bytes, 4);
        int32_t sv = (int32_t)v;
        leb_i32s(&s, sv);
      }
      put_u8(&s, OP_END);
    }
    put_u8(out, 6);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 7: exports (_start + memory for wasi hosts)
  {
    Buf s;
    buf_init(&s);
    size_t nexp = (m->start ? 1 : 0) + 1;
    put_leb_u32(&s, (uint32_t)nexp);
    if (m->start) {
      put_name(&s, "_start");
      put_u8(&s, 0x00);
      put_leb_u32(&s, m->start->findex);
    }
    put_name(&s, "memory");
    put_u8(&s, 0x02); // memory
    put_leb_u32(&s, 0);
    put_u8(out, 7);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 8: start
  if (m->start) {
    Buf s;
    buf_init(&s);
    put_leb_u32(&s, m->start->findex);
    put_u8(out, 8);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 9: elements
  if (m->nelems > 0) {
    Buf s;
    buf_init(&s);
    put_leb_u32(&s, (uint32_t)m->nelems);
    for (size_t i = 0; i < m->nelems; i++) {
      WElem *el = &m->elems[i];
      put_leb_u32(&s, 0); // table 0
      put_u8(&s, OP_I32_CONST);
      leb_i32s(&s, (int32_t)el->base);
      put_u8(&s, OP_END);
      put_leb_u32(&s, (uint32_t)el->nfns);
      for (size_t k = 0; k < el->nfns; k++)
        put_leb_u32(&s, el->fns[k]->findex);
    }
    put_u8(out, 9);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 10: code
  if (m->nfuncs > nimports) {
    Buf s;
    buf_init(&s);
    size_t ndefined = 0;
    for (size_t i = 0; i < m->nfuncs; i++)
      if (!m->funcs[i]->is_import) ndefined++;
    put_leb_u32(&s, (uint32_t)ndefined);
    for (size_t i = 0; i < m->nfuncs; i++) {
      WFunc *f = m->funcs[i];
      if (f->is_import) continue;
      Buf fb;
      buf_init(&fb);
      // locals: run-length groups (unbounded — a big function may
      // interleave lanes far more than 64 times)
      size_t li = 0;
      ValType *groups_v = arena_alloc(m->ar, f->nlocals * sizeof(ValType), 4);
      uint32_t *groups_n =
          arena_alloc(m->ar, f->nlocals * sizeof(uint32_t), 4);
      size_t ng = 0;
      while (li < f->nlocals) {
        ValType t = f->locals[li];
        uint32_t run = 0;
        while (li < f->nlocals && f->locals[li] == t) {
          li++;
          run++;
        }
        groups_v[ng] = t;
        groups_n[ng] = run;
        ng++;
      }
      put_leb_u32(&fb, (uint32_t)ng);
      for (size_t g = 0; g < ng; g++) {
        put_leb_u32(&fb, groups_n[g]);
        put_vt(&fb, groups_v[g]);
      }
      if (f->nctrl != 0) {
        fprintf(stderr,
                "internal: unbalanced control flow in '%s' (%u open)\n",
                f->name ? f->name : "?", f->nctrl);
        exit(1);
      }
      buf_write(&fb, f->body.p, f->body.len);
      put_leb_u32(&s, (uint32_t)fb.len);
      buf_write(&s, fb.p, fb.len);
      buf_free(&fb);
    }
    put_u8(out, 10);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  // ---- section 11: data
  if (m->ndata > 0) {
    Buf s;
    buf_init(&s);
    put_leb_u32(&s, (uint32_t)m->ndata);
    for (size_t i = 0; i < m->ndata; i++) {
      put_u8(&s, 0x00); // active, memory 0
      put_u8(&s, OP_I32_CONST);
      leb_i32s(&s, (int32_t)m->data[i].offset);
      put_u8(&s, OP_END);
      put_leb_u32(&s, (uint32_t)m->data[i].len);
      buf_write(&s, m->data[i].bytes, m->data[i].len);
    }
    put_u8(out, 11);
    put_leb_u32(out, (uint32_t)s.len);
    buf_write(out, s.p, s.len);
    buf_free(&s);
  }

  return out->len;
}
