// interp.c — the wasm interpreter: bytecode decoder (with branch
// target pre-computation), a stack-machine executor, and the wasi
// host imports. Deterministic; traps map to the panic catalog.

#include "interp.h"
#include "wasm.h"

#include <math.h>

#define STACK_CAP (1 << 20)
#define FRAME_LOCAL_CAP 1024

typedef struct Val {
  uint64_t raw; // i32/f32 in low bits, i64/f64 whole, by lane
} Val;

typedef struct Insn {
  uint8_t op;
  uint32_t a, b; // immediates: index/depth/align/offset or targets
  int64_t i64;
  double f64;
  uint32_t *targets; // br_table
  uint32_t ntargets;
} Insn;

typedef struct Ctrl {
  uint32_t start; // pc of the BLOCK/LOOP/IF
  uint32_t end;   // pc of the matching END
  bool is_loop;
  size_t height;  // value-stack height at entry
  uint32_t nres;  // block result arity (br carries them)
} Ctrl;

typedef struct Func {
  uint32_t type_idx;
  Insn *code;
  size_t ncode;
  uint8_t vt_locals[FRAME_LOCAL_CAP]; // 0..3 = VT_*
  size_t nlocals;
  bool is_import;
  int import_host; // host fn id
} Func;

#define MAX_RESULTS 2

typedef struct Type {
  uint8_t params[16], results[16];
  size_t np, nr;
} Type;

typedef struct Module {
  Func *funcs;
  uint32_t *table; // funcref indices (call_indirect targets)
  size_t ntable;
  size_t nfuncs;
  Type *types;
  size_t ntypes;
  uint8_t *mem;
  size_t mem_cap;   // bytes
  size_t mem_pages;
  Val *globals;
  size_t nglobals;
  Func *start;
} Module;

// ------------------------------------------------------------ decode

typedef struct {
  const uint8_t *p;
  size_t n, i;
} Rd;

static uint32_t rd_u32(Rd *r) {
  uint32_t v = 0;
  int shift = 0;
  for (;;) {
    uint8_t b = r->p[r->i++];
    v |= (uint32_t)(b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7;
  }
  return v;
}
static int64_t rd_i64(Rd *r) {
  int64_t v = 0;
  int shift = 0;
  for (;;) {
    uint8_t b = r->p[r->i++];
    v |= (uint64_t)(b & 0x7f) << shift;
    shift += 7;
    if (!(b & 0x80)) {
      if (shift < 64 && (b & 0x40)) v |= -(1LL << shift);
      break;
    }
  }
  return v;
}
static uint32_t rd_fixed(Rd *r, size_t n) {
  uint32_t v = 0;
  for (size_t k = 0; k < n; k++) v |= (uint32_t)r->p[r->i++] << (8 * k);
  return v;
}
static double rd_f64(Rd *r) {
  uint64_t bits = 0;
  for (int k = 0; k < 8; k++) bits |= (uint64_t)r->p[r->i++] << (8 * k);
  double d;
  memcpy(&d, &bits, 8);
  return d;
}

static void fatal_decode(const char *msg) {
  fprintf(stderr, "error: malformed wasm module (%s)\n", msg);
  exit(70);
}

// pre-decode one function body with branch target computation
static void decode_body(Arena *ar, Func *f, const uint8_t *body, size_t n) {
  Rd r = {.p = body, .n = n, .i = 0};
  Insn *ins = NULL;
  size_t nin = 0;
  size_t ctrl_stk[512];
  size_t ctrl_n = 0;
  for (;;) {
    if (r.i >= r.n) break;
    uint8_t op = r.p[r.i++];
    Insn in = {0};
    in.op = op;
    switch (op) {
      case OP_BLOCK: case OP_LOOP: case OP_IF: {
        uint32_t bt = rd_u32(&r);
        in.a = op == OP_LOOP ? 0 : (bt == 0x40 ? 0 : 1);
        ctrl_stk[ctrl_n++] = nin;
        if (ctrl_n == 512) fatal_decode("control nesting");
        break;
      }
      case OP_ELSE: {
        if (ctrl_n == 0) fatal_decode("else without if");
        // tell the owning IF where its ELSE lives
        ins[ctrl_stk[ctrl_n - 1]].a = (uint32_t)nin;
        break;
      }
      case OP_END: {
        if (ctrl_n > 0) {
          size_t owner = ctrl_stk[--ctrl_n];
          ins[owner].b = (uint32_t)nin; // matching END index
        }
        break;
      }
      case OP_BR: case OP_BR_IF: in.a = rd_u32(&r); break;
      case OP_BR_TABLE: {
        uint32_t nt = rd_u32(&r);
        in.targets = arena_alloc(ar, (nt + 1) * sizeof(uint32_t), 8);
        for (uint32_t k = 0; k <= nt; k++) in.targets[k] = rd_u32(&r);
        in.ntargets = nt + 1;
        break;
      }
      case OP_CALL: case OP_LOCAL_GET: case OP_LOCAL_SET: case OP_LOCAL_TEE:
      case OP_GLOBAL_GET: case OP_GLOBAL_SET:
        in.a = rd_u32(&r);
        break;
      case OP_CALL_INDIRECT:
        in.a = rd_u32(&r); // type
        in.b = rd_u32(&r); // table (0)
        break;
      case OP_I32_LOAD: case OP_I64_LOAD: case OP_F32_LOAD: case OP_F64_LOAD:
      case OP_I32_LOAD8_S: case OP_I32_LOAD8_U: case OP_I32_LOAD16_S:
      case OP_I32_LOAD16_U:
      case OP_I32_STORE: case OP_I64_STORE: case OP_F32_STORE:
      case OP_F64_STORE: case OP_I32_STORE8: case OP_I32_STORE16: {
        in.a = rd_u32(&r); // align
        in.b = rd_u32(&r); // offset
        break;
      }
      case OP_MEMORY_SIZE: case OP_MEMORY_GROW:
        rd_u32(&r);
        break;
      case OP_I32_CONST: in.i64 = rd_i64(&r); break;
      case OP_I64_CONST: in.i64 = rd_i64(&r); break;
      case OP_F32_CONST: {
        uint32_t bits = rd_fixed(&r, 4);
        float fv;
        memcpy(&fv, &bits, 4);
        in.f64 = fv;
        break;
      }
      case OP_F64_CONST: in.f64 = rd_f64(&r); break;
      default: break; // all remaining ops carry no immediates
    }
    APUSH_AR(ar, ins, nin, in);
    if (op == OP_END && ctrl_n == 0 && r.i >= r.n) break;
  }
  f->code = ins;
  f->ncode = nin;
}

// ------------------------------------------------------------ module

static Module *load_module(Arena *ar, const uint8_t *img, size_t len) {
  if (len < 8 || memcmp(img, "\0asm", 4) != 0) fatal_decode("magic");
  Module *m = arena_zalloc(ar, sizeof(Module), 8);
  m->mem_pages = 1;
  m->mem_cap = 65536;

  Rd r = {.p = img, .n = len, .i = 8};
  uint32_t table_min = 0;
  while (r.i < r.n) {
    uint8_t sec = r.p[r.i++];
    uint32_t size = rd_u32(&r);
    size_t end = r.i + size;
    switch (sec) {
      case 1: { // types
        m->ntypes = rd_u32(&r);
        m->types = arena_alloc(ar, m->ntypes * sizeof(Type), 8);
        for (size_t t = 0; t < m->ntypes; t++) {
          if (r.p[r.i++] != 0x60) fatal_decode("type form");
          Type *ty = &m->types[t];
          ty->np = rd_u32(&r);
          for (size_t k = 0; k < ty->np; k++) ty->params[k] = r.p[r.i++];
          ty->nr = rd_u32(&r);
          for (size_t k = 0; k < ty->nr; k++) ty->results[k] = r.p[r.i++];
        }
        break;
      }
      case 2: { // imports
        uint32_t nimp = rd_u32(&r);
        for (uint32_t k = 0; k < nimp; k++) {
          uint32_t mn = rd_u32(&r);
          r.i += mn;
          uint32_t fn = rd_u32(&r);
          const uint8_t *field = r.p + r.i;
          r.i += fn;
          uint8_t kind = r.p[r.i++];
          uint32_t tidx = rd_u32(&r);
          if (kind != 0x00) fatal_decode("non-func import");
          Func *f = arena_zalloc(ar, sizeof(Func), 8);
          f->type_idx = tidx;
          f->is_import = true;
          char name[64];
          snprintf(name, sizeof name, "%.*s", (int)(fn > 63 ? 63 : fn), field);
          if (strstr(name, "fd_write")) f->import_host = 1;
          else if (strstr(name, "proc_exit")) f->import_host = 2;
          else if (strstr(name, "fd_read")) f->import_host = 3;
          else if (strstr(name, "args_sizes_get")) f->import_host = 4;
          else if (strstr(name, "args_get")) f->import_host = 5;
          else f->import_host = 0; // unknown import: refuse at call
          APUSH_AR(ar, m->funcs, m->nfuncs, *f);
        }
        break;
      }
      case 3: { // function declarations
        uint32_t nf = rd_u32(&r);
        for (uint32_t k = 0; k < nf; k++) {
          Func *f = arena_zalloc(ar, sizeof(Func), 8);
          f->type_idx = rd_u32(&r);
          APUSH_AR(ar, m->funcs, m->nfuncs, *f);
        }
        break;
      }
      case 4: { // table (funcref only)
        uint32_t nt = rd_u32(&r);
        (void)nt;
        uint8_t rt = r.p[r.i++];
        if (rt != 0x70) fatal_decode("non-funcref table");
        uint8_t flags = r.p[r.i++];
        table_min = rd_u32(&r);
        if (flags & 1) rd_u32(&r);
        if (table_min) {
          m->table = arena_zalloc(ar, table_min * sizeof(uint32_t), 8);
          m->ntable = table_min;
        }
        break;
      }
      case 5: { // memory
        uint32_t nm = rd_u32(&r);
        (void)nm;
        uint8_t flags = r.p[r.i++];
        m->mem_pages = rd_u32(&r);
        if (flags & 1) rd_u32(&r); // max
        m->mem_cap = (size_t)m->mem_pages * 65536;
        break;
      }
      case 6: { // globals
        m->nglobals = rd_u32(&r);
        m->globals = arena_zalloc(ar, m->nglobals * sizeof(Val), 8);
        for (size_t g = 0; g < m->nglobals; g++) {
          uint8_t vt = r.p[r.i++];
          r.i++; // mutability
          Val v = {0};
          uint8_t initop = r.p[r.i++];
          if (initop == OP_I32_CONST || initop == OP_I64_CONST) {
            v.raw = (uint64_t)rd_i64(&r);
          } else if (initop == OP_F32_CONST) {
            uint32_t bits = rd_fixed(&r, 4);
            float fv;
            memcpy(&fv, &bits, 4);
            v.raw = bits;
          } else if (initop == OP_F64_CONST) {
            v.raw = (uint64_t)rd_f64(&r) == 0 ? 0 : 0;
            // re-read properly below
          }
          if (initop == OP_F64_CONST) {
            r.i -= 8;
            double d = rd_f64(&r);
            memcpy(&v.raw, &d, 8);
          }
          r.i++; // END
          (void)vt;
          m->globals[g] = v;
        }
        break;
      }
      case 9: { // elements
        uint32_t ne = rd_u32(&r);
        for (uint32_t k = 0; k < ne; k++) {
          uint32_t tidx = rd_u32(&r);
          (void)tidx;
          // offset const-expr: i32.const N end
          if (r.p[r.i++] != OP_I32_CONST) fatal_decode("elem offset");
          uint32_t off = (uint32_t)rd_i64(&r);
          r.i++; // END
          uint32_t n = rd_u32(&r);
          for (uint32_t j = 0; j < n; j++) {
            uint32_t fi = rd_u32(&r);
            if (m->table) m->table[off + j] = fi;
          }
        }
        break;
      }
      case 8: { // start
        uint32_t si = rd_u32(&r);
        m->start = m->funcs ? &m->funcs[si] : NULL;
        break;
      }
      case 10: { // code
        uint32_t nf = rd_u32(&r);
        size_t defined = 0;
        for (size_t k = 0; k < m->nfuncs; k++)
          if (!m->funcs[k].is_import) defined++;
        Func *cur = NULL;
        size_t fi = 0;
        for (size_t k = 0; k < m->nfuncs && fi < nf; k++) {
          if (m->funcs[k].is_import) continue;
          uint32_t bsize = rd_u32(&r);
          size_t bend = r.i + bsize;
          uint32_t ngroups = rd_u32(&r);
          Func *f = &m->funcs[k];
          for (uint32_t g = 0; g < ngroups; g++) {
            uint32_t cnt = rd_u32(&r);
            uint8_t vt = r.p[r.i++];
            for (uint32_t c = 0; c < cnt && f->nlocals < FRAME_LOCAL_CAP; c++)
              f->vt_locals[f->nlocals++] = vt;
          }
          decode_body(ar, f, r.p + r.i, bend - r.i);
          r.i = bend;
          fi++;
          cur = f;
        }
        (void)cur;
        (void)defined;
        break;
      }
      case 11: { // data
        uint32_t nd = rd_u32(&r);
        for (uint32_t k = 0; k < nd; k++) {
          uint32_t memidx = rd_u32(&r);
          (void)memidx;
          uint8_t op = r.p[r.i++];
          uint32_t off = 0;
          if (op == OP_I32_CONST) off = (uint32_t)rd_i64(&r);
          r.i++; // END
          uint32_t dlen = rd_u32(&r);
          size_t need = (size_t)off + dlen;
          if (need > m->mem_cap) m->mem_cap = (need + 65535) & ~(size_t)65535;
          if (!m->mem) m->mem = arena_zalloc(ar, m->mem_cap, 8);
          memcpy(m->mem + off, r.p + r.i, dlen);
          r.i += dlen;
        }
        break;
      }
      default:
        r.i = end; // skip unknown sections (export/elem/names…)
        break;
    }
    r.i = end;
  }
  if (!m->mem) m->mem = arena_zalloc(ar, m->mem_cap, 8);
  return m;
}

// ------------------------------------------------------------ executor

static void panic(const char *msg) {
  fprintf(stderr, "panic: %s\n", msg);
  exit(101);
}

#define LOC_PER_FRAME 1024
#define MAX_FRAMES 2048

typedef struct Exe {
  Module *m;
  Val *stack;
  size_t sp;
  int depth;
  Arena *ar;
  Val *locals_pool; // MAX_FRAMES * LOC_PER_FRAME
} Exe;

static void push(Exe *x, Val v) {
  if (x->sp >= STACK_CAP) panic("stack overflow");
  x->stack[x->sp++] = v;
}
static Val pop(Exe *x) { return x->sp > 0 ? x->stack[--x->sp] : (Val){0}; }
static Val peek(Exe *x) { return x->sp > 0 ? x->stack[x->sp - 1] : (Val){0}; }

static uint32_t mem_read32(Exe *x, uint32_t addr) {
  if ((size_t)addr + 4 > x->m->mem_cap) panic("out of bounds memory access");
  uint32_t v;
  memcpy(&v, x->m->mem + addr, 4);
  return v;
}
static void mem_write32(Exe *x, uint32_t addr, uint32_t v) {
  if ((size_t)addr + 4 > x->m->mem_cap) panic("out of bounds memory access");
  memcpy(x->m->mem + addr, &v, 4);
}

static Val call_func(Exe *x, Func *f, Val *args);
static size_t call_func_mv(Exe *x, Func *f, Val *args, Val *out);

static float f32_of(Val v) {
  uint32_t b = (uint32_t)v.raw;
  float f;
  memcpy(&f, &b, 4);
  return f;
}
static double f64_of(Val v) {
  double d;
  memcpy(&d, &v.raw, 8);
  return d;
}
static Val of_f32(float f) {
  uint32_t b;
  memcpy(&b, &f, 4);
  return (Val){.raw = b};
}
static Val of_f64(double d) {
  Val v;
  memcpy(&v.raw, &d, 8);
  return v;
}
static int32_t sat_i32(double d) {
  if (d != d) return 0;
  if (d >= 2147483647.0) return INT32_MAX;
  if (d <= -2147483648.0) return INT32_MIN;
  return (int32_t)d;
}
static uint32_t sat_u32(double d) {
  if (d != d || d <= 0) return 0;
  if (d >= 4294967295.0) return UINT32_MAX;
  return (uint32_t)d;
}
static int64_t sat_i64(double d) {
  if (d != d) return 0;
  if (d >= 9223372036854775807.0) return INT64_MAX;
  if (d <= -9223372036854775808.0) return INT64_MIN;
  return (int64_t)d;
}
static uint64_t sat_u64(double d) {
  if (d != d || d <= 0) return 0;
  if (d >= 18446744073709551615.0) return UINT64_MAX;
  return (uint64_t)d;
}

// host wasi imports
static Val call_host(Exe *x, int host, Val *args, size_t nargs) {
  (void)nargs;
  Val ret = {0};
  switch (host) {
    case 1: { // fd_write(fd, iovs, iovs_len, nwritten) -> errno
      uint32_t fd = (uint32_t)args[0].raw;
      uint32_t iovs = (uint32_t)args[1].raw;
      uint32_t iovn = (uint32_t)args[2].raw;
      uint32_t nwptr = (uint32_t)args[3].raw;
      size_t total = 0;
      FILE *out = fd == 2 ? stderr : stdout;
      for (uint32_t k = 0; k < iovn; k++) {
        uint32_t ptr = mem_read32(x, iovs + k * 8);
        uint32_t len = mem_read32(x, iovs + k * 8 + 4);
        if ((size_t)ptr + len > x->m->mem_cap)
          panic("out of bounds memory access");
        fwrite(x->m->mem + ptr, 1, len, out);
        total += len;
      }
      fflush(out);
      mem_write32(x, nwptr, (uint32_t)total);
      ret.raw = 0;
      return ret;
    }
    case 2: // proc_exit(code)
      fflush(stdout);
      exit((int)((uint32_t)args[0].raw & 0xff));
    case 3: { // fd_read(fd, iovs, iovn, nread) -> errno: stdin EOF
      uint32_t nwptr = (uint32_t)args[3].raw;
      mem_write32(x, nwptr, 0);
      ret.raw = 8; // WASI_EBADF for now: read_line grows with std.io
      return ret;
    }
    case 4: { // args_sizes_get(argc, argv_buf_size)
      mem_write32(x, (uint32_t)args[0].raw, 0);
      mem_write32(x, (uint32_t)args[1].raw, 0);
      ret.raw = 0;
      return ret;
    }
    case 5:
      ret.raw = 0;
      return ret;
    default:
      panic("call to an unimplemented host import");
  }
  return ret;
}

static Val call_func(Exe *x, Func *f, Val *args) {
  if (f->is_import) {
    Type *t = &x->m->types[f->type_idx];
    return call_host(x, f->import_host, args, t->np);
  }
  Type *t = &x->m->types[f->type_idx];
  if (++x->depth >= MAX_FRAMES) panic("stack overflow");
  if (t->np + f->nlocals > LOC_PER_FRAME)
    panic("function frame too large");
  Val *locals = x->locals_pool + (size_t)(x->depth - 1) * LOC_PER_FRAME;
  memset(locals, 0, sizeof(Val) * (t->np + f->nlocals));
  for (size_t i = 0; i < t->np; i++) locals[i] = args[i];

  Ctrl ctrl[512];
  size_t nctrl = 0;
  size_t pc = 0;
  Val v0 = {0}, v1 = {0};
#define I32(x_) ((uint32_t)(x_).raw)
#define SI32(x_) ((int32_t)(uint32_t)(x_).raw)
#define I64(x_) (x_).raw
#define F32v(x_) f32_of(x_)
#define F64v(x_) f64_of(x_)

  for (;;) {
    if (pc >= f->ncode) break;
    Insn *in = &f->code[pc];
    switch (in->op) {
      case OP_UNREACHABLE:
        panic("unreachable executed");
      case OP_NOP:
        break;
      case OP_BLOCK:
        ctrl[nctrl++] = (Ctrl){.start = (uint32_t)pc, .end = in->b,
                               .is_loop = false, .height = x->sp,
                               .nres = in->a};
        break;
      case OP_LOOP:
        ctrl[nctrl++] = (Ctrl){.start = (uint32_t)pc, .end = in->b,
                               .is_loop = true, .height = x->sp,
                               .nres = 0};
        break;
      case OP_IF: {
        Val c = pop(x);
        ctrl[nctrl++] = (Ctrl){.start = (uint32_t)pc, .end = in->b,
                               .is_loop = false, .height = x->sp,
                               .nres = in->a};
        if (!(uint32_t)c.raw) {
          if (in->a != 0)
            pc = in->a; // land ON the ELSE; pc++ moves past it
          else
            pc = in->b - 1; // land just BEFORE the END so it pops the frame
        }
        break;
      }
      case OP_ELSE: {
        // fell through from the then-branch: leave the if, go past END
        uint32_t e = ctrl[nctrl - 1].end;
        nctrl--;
        pc = e;
        break;
      }
      case OP_END:
        if (nctrl > 0) nctrl--;
        if (pc + 1 >= f->ncode) goto done;
        break;
      case OP_BR: {
        uint32_t depth = in->a;
        Ctrl *fr = &ctrl[nctrl - 1 - depth];
        if (fr->is_loop) {
          x->sp = fr->height; // loops carry no params in our output
          pc = fr->start + 1;
          nctrl -= depth; // drop the frames the branch unwound
        } else {
          // keep the block's result values (they ride the br)
          for (uint32_t k = 0; k < fr->nres; k++) {
            Val rv = x->stack[x->sp - 1 - (fr->nres - 1 - k)];
            x->stack[fr->height + k] = rv;
          }
          x->sp = fr->height + fr->nres;
          pc = fr->end + 1;
          nctrl = nctrl - 1 - depth;
          if (pc >= f->ncode) goto done;
        }
        continue;
      }
      case OP_BR_IF: {
        Val c = pop(x);
        if ((uint32_t)c.raw) {
          uint32_t depth = in->a;
          Ctrl *fr = &ctrl[nctrl - 1 - depth];
          if (fr->is_loop) {
            x->sp = fr->height;
            pc = fr->start + 1;
            nctrl -= depth; // drop the frames the branch unwound
          } else {
            for (uint32_t k = 0; k < fr->nres; k++) {
              Val rv = x->stack[x->sp - 1 - (fr->nres - 1 - k)];
              x->stack[fr->height + k] = rv;
            }
            x->sp = fr->height + fr->nres;
            pc = fr->end + 1;
            nctrl = nctrl - 1 - depth;
            if (pc >= f->ncode) goto done;
          }
          continue;
        }
        break;
      }
      case OP_RETURN:
        goto done;
      case OP_CALL_INDIRECT: {
        Val iv = pop(x); // table index on top
        uint32_t ti = (uint32_t)iv.raw;
        if (ti >= x->m->ntable) { fprintf(stderr, "DBG ti=%u ntable=%zu\n", ti, x->m->ntable); panic("undefined table index"); }
        uint32_t fi = x->m->table[ti];
        Func *g = &x->m->funcs[fi];
        Type *gt = &x->m->types[in->a];
        (void)gt;
        Type *g2 = &x->m->types[g->type_idx];
        Val fargs[64];
        for (size_t k = g2->np; k > 0; k--)
          fargs[k - 1] = pop(x);
        Val rv[MAX_RESULTS];
        size_t nrv = call_func_mv(x, g, fargs, rv);
        for (size_t k = 0; k < nrv; k++) push(x, rv[k]);
        break;
      }
      case OP_CALL: {
        Func *g = &x->m->funcs[in->a];
        Type *gt = &x->m->types[g->type_idx];
        Val fargs[64];
        for (size_t k = gt->np; k > 0; k--)
          fargs[k - 1] = pop(x);
        Val rv[MAX_RESULTS];
        size_t nrv = call_func_mv(x, g, fargs, rv);
        for (size_t k = 0; k < nrv; k++) push(x, rv[k]);
        break;
      }
      case OP_DROP:
        (void)pop(x);
        break;
      case OP_SELECT: {
        Val c = pop(x), b = pop(x), a_ = pop(x);
        push(x, (uint32_t)c.raw ? a_ : b);
        break;
      }
      case OP_LOCAL_GET:
        push(x, locals[in->a]);
        break;
      case OP_LOCAL_SET:
        locals[in->a] = pop(x);
        break;
      case OP_LOCAL_TEE:
        locals[in->a] = peek(x);
        break;
      case OP_GLOBAL_GET:
        push(x, x->m->globals[in->a]);
        break;
      case OP_GLOBAL_SET:
        x->m->globals[in->a] = pop(x);
        break;

      case OP_I32_LOAD: {
        uint32_t addr = I32(pop(x)) + in->b;
        Val v = {.raw = mem_read32(x, addr)};
        push(x, v);
        break;
      }
      case OP_I32_LOAD8_S: case OP_I32_LOAD8_U: {
        uint32_t addr = I32(pop(x)) + in->b;
        if ((size_t)addr + 1 > x->m->mem_cap) panic("out of bounds memory access");
        uint8_t b = x->m->mem[addr];
        Val v = {.raw = in->op == OP_I32_LOAD8_S ? (uint32_t)(int32_t)(int8_t)b
                                                 : (uint32_t)b};
        push(x, v);
        break;
      }
      case OP_I32_LOAD16_S: case OP_I32_LOAD16_U: {
        uint32_t addr = I32(pop(x)) + in->b;
        if ((size_t)addr + 2 > x->m->mem_cap) panic("out of bounds memory access");
        uint16_t w;
        memcpy(&w, x->m->mem + addr, 2);
        Val v = {.raw = in->op == OP_I32_LOAD16_S ? (uint32_t)(int32_t)(int16_t)w
                                                  : (uint32_t)w};
        push(x, v);
        break;
      }
      case OP_I64_LOAD: {
        uint32_t addr = I32(pop(x)) + in->b;
        if ((size_t)addr + 8 > x->m->mem_cap) panic("out of bounds memory access");
        uint64_t w;
        memcpy(&w, x->m->mem + addr, 8);
        push(x, (Val){.raw = w});
        break;
      }
      case OP_F32_LOAD: {
        uint32_t addr = I32(pop(x)) + in->b;
        Val v = {.raw = mem_read32(x, addr)};
        push(x, v);
        break;
      }
      case OP_F64_LOAD: {
        uint32_t addr = I32(pop(x)) + in->b;
        if ((size_t)addr + 8 > x->m->mem_cap) panic("out of bounds memory access");
        uint64_t w;
        memcpy(&w, x->m->mem + addr, 8);
        push(x, (Val){.raw = w});
        break;
      }
      case OP_I32_STORE: {
        Val val = pop(x);
        uint32_t addr = I32(pop(x)) + in->b;
        mem_write32(x, addr, (uint32_t)val.raw);
        break;
      }
      case OP_I32_STORE8: {
        Val val = pop(x);
        uint32_t addr = I32(pop(x)) + in->b;
        if ((size_t)addr + 1 > x->m->mem_cap) panic("out of bounds memory access");
        x->m->mem[addr] = (uint8_t)val.raw;
        break;
      }
      case OP_I32_STORE16: {
        Val val = pop(x);
        uint32_t addr = I32(pop(x)) + in->b;
        if ((size_t)addr + 2 > x->m->mem_cap) panic("out of bounds memory access");
        uint16_t w = (uint16_t)val.raw;
        memcpy(x->m->mem + addr, &w, 2);
        break;
      }
      case OP_I64_STORE: case OP_F64_STORE: {
        Val val = pop(x);
        uint32_t addr = I32(pop(x)) + in->b;
        if ((size_t)addr + 8 > x->m->mem_cap) panic("out of bounds memory access");
        memcpy(x->m->mem + addr, &val.raw, 8);
        break;
      }
      case OP_F32_STORE: {
        Val val = pop(x);
        uint32_t addr = I32(pop(x)) + in->b;
        mem_write32(x, addr, (uint32_t)val.raw);
        break;
      }
      case OP_MEMORY_GROW: {
        uint32_t delta = I32(pop(x));
        uint32_t old = (uint32_t)(x->m->mem_cap / 65536);
        size_t want = x->m->mem_cap + (size_t)delta * 65536;
        if (want <= ((size_t)4 << 30)) {
          uint8_t *nm = arena_zalloc(x->ar, want, 8);
          memcpy(nm, x->m->mem, x->m->mem_cap);
          x->m->mem = nm;
          x->m->mem_cap = want;
          push(x, (Val){.raw = old});
        } else {
          push(x, (Val){.raw = (uint32_t)-1});
        }
        break;
      }
      case OP_MEMORY_SIZE:
        push(x, (Val){.raw = x->m->mem_cap / 65536});
        break;

      case OP_I32_CONST: push(x, (Val){.raw = (uint32_t)in->i64}); break;
      case OP_I64_CONST: push(x, (Val){.raw = (uint64_t)in->i64}); break;
      case OP_F32_CONST: push(x, of_f32((float)in->f64)); break;
      case OP_F64_CONST: push(x, of_f64(in->f64)); break;

      case OP_I32_EQZ: {
        Val a_ = pop(x);
        push(x, (Val){.raw = (uint32_t)(I32(a_) == 0)});
        break;
      }
      case OP_I32_EQ: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) == I32(v1))}); break;
      case OP_I32_NE: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) != I32(v1))}); break;
      case OP_I32_LT_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(SI32(v0) < SI32(v1))}); break;
      case OP_I32_LT_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) < I32(v1))}); break;
      case OP_I32_GT_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(SI32(v0) > SI32(v1))}); break;
      case OP_I32_GT_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) > I32(v1))}); break;
      case OP_I32_LE_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(SI32(v0) <= SI32(v1))}); break;
      case OP_I32_LE_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) <= I32(v1))}); break;
      case OP_I32_GE_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(SI32(v0) >= SI32(v1))}); break;
      case OP_I32_GE_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) >= I32(v1))}); break;

      case OP_I64_EQZ: v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I64(v0) == 0)}); break;
      case OP_I64_EQ: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I64(v0) == I64(v1))}); break;
      case OP_I64_NE: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I64(v0) != I64(v1))}); break;
      case OP_I64_LT_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)((int64_t)I64(v0) < (int64_t)I64(v1))}); break;
      case OP_I64_LT_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I64(v0) < I64(v1))}); break;
      case OP_I64_GT_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)((int64_t)I64(v0) > (int64_t)I64(v1))}); break;
      case OP_I64_GT_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I64(v0) > I64(v1))}); break;
      case OP_I64_LE_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)((int64_t)I64(v0) <= (int64_t)I64(v1))}); break;
      case OP_I64_LE_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I64(v0) <= I64(v1))}); break;
      case OP_I64_GE_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)((int64_t)I64(v0) >= (int64_t)I64(v1))}); break;
      case OP_I64_GE_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I64(v0) >= I64(v1))}); break;

      case OP_F32_EQ: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F32v(v0) == F32v(v1))}); break;
      case OP_F32_NE: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F32v(v0) != F32v(v1))}); break;
      case OP_F32_LT: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F32v(v0) < F32v(v1))}); break;
      case OP_F32_GT: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F32v(v0) > F32v(v1))}); break;
      case OP_F32_LE: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F32v(v0) <= F32v(v1))}); break;
      case OP_F32_GE: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F32v(v0) >= F32v(v1))}); break;
      case OP_F64_EQ: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F64v(v0) == F64v(v1))}); break;
      case OP_F64_NE: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F64v(v0) != F64v(v1))}); break;
      case OP_F64_LT: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F64v(v0) < F64v(v1))}); break;
      case OP_F64_GT: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F64v(v0) > F64v(v1))}); break;
      case OP_F64_LE: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F64v(v0) <= F64v(v1))}); break;
      case OP_F64_GE: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(F64v(v0) >= F64v(v1))}); break;

      case OP_I32_ADD: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) + I32(v1))}); break;
      case OP_I32_SUB: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) - I32(v1))}); break;
      case OP_I32_MUL: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(I32(v0) * I32(v1))}); break;
      case OP_I32_DIV_S: {
        v1 = pop(x); v0 = pop(x);
        if (I32(v1) == 0) panic("division by zero");
        if (SI32(v0) == INT32_MIN && SI32(v1) == -1) { push(x, (Val){.raw = (uint32_t)INT32_MIN}); break; }
        push(x, (Val){.raw = (uint32_t)(SI32(v0) / SI32(v1))});
        break;
      }
      case OP_I32_DIV_U: {
        v1 = pop(x); v0 = pop(x);
        if (I32(v1) == 0) panic("division by zero");
        push(x, (Val){.raw = I32(v0) / I32(v1)});
        break;
      }
      case OP_I32_REM_S: {
        v1 = pop(x); v0 = pop(x);
        if (I32(v1) == 0) panic("division by zero");
        if (SI32(v0) == INT32_MIN && SI32(v1) == -1) { push(x, (Val){.raw = 0}); break; }
        push(x, (Val){.raw = (uint32_t)(SI32(v0) % SI32(v1))});
        break;
      }
      case OP_I32_REM_U: {
        v1 = pop(x); v0 = pop(x);
        if (I32(v1) == 0) panic("division by zero");
        push(x, (Val){.raw = I32(v0) % I32(v1)});
        break;
      }
      case OP_I32_AND: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I32(v0) & I32(v1)}); break;
      case OP_I32_OR: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I32(v0) | I32(v1)}); break;
      case OP_I32_XOR: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I32(v0) ^ I32(v1)}); break;
      case OP_I32_SHL: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I32(v0) << (I32(v1) & 31)}); break;
      case OP_I32_SHR_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint32_t)(SI32(v0) >> (I32(v1) & 31))}); break;
      case OP_I32_SHR_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I32(v0) >> (I32(v1) & 31)}); break;

      case OP_I64_ADD: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I64(v0) + I64(v1)}); break;
      case OP_I64_SUB: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I64(v0) - I64(v1)}); break;
      case OP_I64_MUL: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I64(v0) * I64(v1)}); break;
      case OP_I64_DIV_S: {
        v1 = pop(x); v0 = pop(x);
        if (I64(v1) == 0) panic("division by zero");
        if ((int64_t)I64(v0) == INT64_MIN && (int64_t)I64(v1) == -1) { push(x, (Val){.raw = (uint64_t)INT64_MIN}); break; }
        push(x, (Val){.raw = (uint64_t)((int64_t)I64(v0) / (int64_t)I64(v1))});
        break;
      }
      case OP_I64_DIV_U: {
        v1 = pop(x); v0 = pop(x);
        if (I64(v1) == 0) panic("division by zero");
        push(x, (Val){.raw = I64(v0) / I64(v1)});
        break;
      }
      case OP_I64_REM_S: {
        v1 = pop(x); v0 = pop(x);
        if (I64(v1) == 0) panic("division by zero");
        if ((int64_t)I64(v0) == INT64_MIN && (int64_t)I64(v1) == -1) { push(x, (Val){.raw = 0}); break; }
        push(x, (Val){.raw = (uint64_t)((int64_t)I64(v0) % (int64_t)I64(v1))});
        break;
      }
      case OP_I64_REM_U: {
        v1 = pop(x); v0 = pop(x);
        if (I64(v1) == 0) panic("division by zero");
        push(x, (Val){.raw = I64(v0) % I64(v1)});
        break;
      }
      case OP_I64_AND: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I64(v0) & I64(v1)}); break;
      case OP_I64_OR: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I64(v0) | I64(v1)}); break;
      case OP_I64_XOR: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I64(v0) ^ I64(v1)}); break;
      case OP_I64_SHL: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I64(v0) << (I64(v1) & 63)}); break;
      case OP_I64_SHR_S: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = (uint64_t)((int64_t)I64(v0) >> (I64(v1) & 63))}); break;
      case OP_I64_SHR_U: v1 = pop(x); v0 = pop(x); push(x, (Val){.raw = I64(v0) >> (I64(v1) & 63)}); break;

      case OP_F32_ADD: v1 = pop(x); v0 = pop(x); push(x, of_f32(F32v(v0) + F32v(v1))); break;
      case OP_F32_SUB: v1 = pop(x); v0 = pop(x); push(x, of_f32(F32v(v0) - F32v(v1))); break;
      case OP_F32_MUL: v1 = pop(x); v0 = pop(x); push(x, of_f32(F32v(v0) * F32v(v1))); break;
      case OP_F32_DIV: v1 = pop(x); v0 = pop(x); push(x, of_f32(F32v(v0) / F32v(v1))); break;
      case OP_F64_ADD: v1 = pop(x); v0 = pop(x); push(x, of_f64(F64v(v0) + F64v(v1))); break;
      case OP_F64_SUB: v1 = pop(x); v0 = pop(x); push(x, of_f64(F64v(v0) - F64v(v1))); break;
      case OP_F64_MUL: v1 = pop(x); v0 = pop(x); push(x, of_f64(F64v(v0) * F64v(v1))); break;
      case OP_F64_DIV: v1 = pop(x); v0 = pop(x); push(x, of_f64(F64v(v0) / F64v(v1))); break;
      case OP_F32_SQRT: v0 = pop(x); push(x, of_f32(sqrtf(F32v(v0)))); break;
      case OP_F64_SQRT: v0 = pop(x); push(x, of_f64(sqrt(F64v(v0)))); break;
      case OP_F32_MIN: v1 = pop(x); v0 = pop(x); push(x, of_f32(fminf(F32v(v0), F32v(v1)))); break;
      case OP_F32_MAX: v1 = pop(x); v0 = pop(x); push(x, of_f32(fmaxf(F32v(v0), F32v(v1)))); break;
      case OP_F64_MIN: v1 = pop(x); v0 = pop(x); push(x, of_f64(fmin(F64v(v0), F64v(v1)))); break;
      case OP_F64_MAX: v1 = pop(x); v0 = pop(x); push(x, of_f64(fmax(F64v(v0), F64v(v1)))); break;
      case OP_F32_COPYSIGN: v1 = pop(x); v0 = pop(x); push(x, of_f32(copysignf(F32v(v0), F32v(v1)))); break;
      case OP_F64_COPYSIGN: v1 = pop(x); v0 = pop(x); push(x, of_f64(copysign(F64v(v0), F64v(v1)))); break;
      case OP_F32_ABS: v0 = pop(x); push(x, of_f32(fabsf(F32v(v0)))); break;
      case OP_F64_ABS: v0 = pop(x); push(x, of_f64(fabs(F64v(v0)))); break;
      case OP_F32_NEG: v0 = pop(x); push(x, of_f32(-F32v(v0))); break;
      case OP_F64_NEG: v0 = pop(x); push(x, of_f64(-F64v(v0))); break;
      case OP_F32_FLOOR: v0 = pop(x); push(x, of_f32(floorf(F32v(v0)))); break;
      case OP_F64_FLOOR: v0 = pop(x); push(x, of_f64(floor(F64v(v0)))); break;
      case OP_F32_CEIL: v0 = pop(x); push(x, of_f32(ceilf(F32v(v0)))); break;
      case OP_F64_CEIL: v0 = pop(x); push(x, of_f64(ceil(F64v(v0)))); break;
      case OP_F32_TRUNC: v0 = pop(x); push(x, of_f32(truncf(F32v(v0)))); break;
      case OP_F64_TRUNC: v0 = pop(x); push(x, of_f64(trunc(F64v(v0)))); break;
      case OP_F32_NEAREST: v0 = pop(x); push(x, of_f32(nearbyintf(F32v(v0)))); break;
      case OP_F64_NEAREST: v0 = pop(x); push(x, of_f64(nearbyint(F64v(v0)))); break;

      case OP_I32_WRAP_I64: v0 = pop(x); push(x, (Val){.raw = (uint32_t)I64(v0)}); break;
      case OP_I64_EXTEND_I32_S: v0 = pop(x); push(x, (Val){.raw = (uint64_t)(int64_t)SI32(v0)}); break;
      case OP_I64_EXTEND_I32_U: v0 = pop(x); push(x, (Val){.raw = I32(v0)}); break;
      case OP_I32_TRUNC_F32_S: v0 = pop(x); push(x, (Val){.raw = (uint32_t)(int32_t)sat_i32((double)F32v(v0))}); break;
      case OP_I32_TRUNC_F32_U: v0 = pop(x); push(x, (Val){.raw = (uint32_t)sat_u32((double)F32v(v0))}); break;
      case OP_I32_TRUNC_F64_S: v0 = pop(x); push(x, (Val){.raw = (uint32_t)sat_i32(F64v(v0))}); break;
      case OP_I32_TRUNC_F64_U: v0 = pop(x); push(x, (Val){.raw = sat_u32(F64v(v0))}); break;
      case OP_I64_TRUNC_F32_S: v0 = pop(x); push(x, (Val){.raw = (uint64_t)sat_i64((double)F32v(v0))}); break;
      case OP_I64_TRUNC_F32_U: v0 = pop(x); push(x, (Val){.raw = sat_u64((double)F32v(v0))}); break;
      case OP_I64_TRUNC_F64_S: v0 = pop(x); push(x, (Val){.raw = (uint64_t)sat_i64(F64v(v0))}); break;
      case OP_I64_TRUNC_F64_U: v0 = pop(x); push(x, (Val){.raw = sat_u64(F64v(v0))}); break;
      case OP_F32_CONVERT_I32_S: v0 = pop(x); push(x, of_f32((float)SI32(v0))); break;
      case OP_F32_CONVERT_I32_U: v0 = pop(x); push(x, of_f32((float)I32(v0))); break;
      case OP_F32_CONVERT_I64_S: v0 = pop(x); push(x, of_f32((float)(int64_t)I64(v0))); break;
      case OP_F32_CONVERT_I64_U: v0 = pop(x); push(x, of_f32((float)I64(v0))); break;
      case OP_F64_CONVERT_I32_S: v0 = pop(x); push(x, of_f64((double)SI32(v0))); break;
      case OP_F64_CONVERT_I32_U: v0 = pop(x); push(x, of_f64((double)I32(v0))); break;
      case OP_F64_CONVERT_I64_S: v0 = pop(x); push(x, of_f64((double)(int64_t)I64(v0))); break;
      case OP_F64_CONVERT_I64_U: v0 = pop(x); push(x, of_f64((double)I64(v0))); break;
      case OP_F32_DEMOTE_F64: v0 = pop(x); push(x, of_f32((float)F64v(v0))); break;
      case OP_F64_PROMOTE_F32: v0 = pop(x); push(x, of_f64((double)F32v(v0))); break;
      case OP_I32_REINTERPRET_F32: v0 = pop(x); push(x, v0); break;
      case OP_I64_REINTERPRET_F64: v0 = pop(x); push(x, v0); break;
      case OP_F32_REINTERPRET_I32: v0 = pop(x); push(x, v0); break;
      case OP_F64_REINTERPRET_I64: v0 = pop(x); push(x, v0); break;

      default:
        panic("unimplemented wasm opcode in interpreter");
    }
    pc++;
  }
done:
  x->depth--;
  if (t->nr == 1) return x->sp > 0 ? pop(x) : (Val){0};
  // multi-result: both values stay on the shared stack; the caller
  // (call_func_mv) harvests them — return a dummy
  return (Val){0};
}

// multi-value wrapper: results land in out, returns the count
static size_t call_func_mv(Exe *x, Func *f, Val *args, Val *out) {
  Type *t = &x->m->types[f->type_idx];
  if (t->nr <= 1) {
    out[0] = call_func(x, f, args);
    return (size_t)t->nr;
  }
  // multi-result: the callee leaves them on our shared value stack
  size_t base = x->sp;
  call_func(x, f, args);
  size_t n = (size_t)t->nr;
  for (size_t k = 0; k < n && k < MAX_RESULTS; k++)
    out[k] = x->stack[base + k];
  x->sp = base;
  return n;
}

int interp_run(const uint8_t *image, size_t len) {
  Arena *ar = arena_new();
  Module *m = load_module(ar, image, len);
  static Val locals_pool[MAX_FRAMES * LOC_PER_FRAME];
  Exe x = {.m = m, .stack = malloc(STACK_CAP * sizeof(Val)), .sp = 0,
           .depth = 0, .ar = ar, .locals_pool = locals_pool};
  if (!x.stack) {
    fprintf(stderr, "fatal: out of memory (interpreter stack)\n");
    exit(70);
  }
  if (!m->start) {
    fprintf(stderr, "error: module has no _start\n");
    free(x.stack);
    return 1;
  }
  Val args[1] = {0};
  call_func(&x, m->start, args);
  free(x.stack);
  return 0;
}
