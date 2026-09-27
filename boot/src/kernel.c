// kernel.c — the emitted runtime kernel: wasi tails, panic, decimal
// printing, the zero-fresh bump allocator. Emitted as ordinary wasm
// functions in every program.
//
// Memory layout (wasm32):
//   0x0000 .. 0x0FFF   kernel scratch (iovec at 0, number buffer at 0x100)
//   0x1000 .. heap     string pool (data segments)
//   0x10000 ..         heap (bump, page-grown; fresh pages read zero)
//
// Packed string lane: one i64 = (ptr << 32) | len.

#include "kernel.h"

#define SCRATCH_IOVEC 0
#define SCRATCH_NUM 0x100
#define POOL_BASE 0x1000
#define HEAP_BASE 0x10000

static uint32_t str_ptr(WModule *m, const char *s) {
  return wpool_str(m, s, strlen(s));
}

// unpack: push ptr of local pair
static void pair_ptr_of_local(WFunc *f, uint32_t l) {
  wget_local(f, l);
  wop_i64(f, OP_I64_CONST, 32);
  wop(f, OP_I64_SHR_U);
  wop(f, OP_I32_WRAP_I64);
}
static void pair_len_of_local(WFunc *f, uint32_t l) {
  wget_local(f, l);
  wop(f, OP_I32_WRAP_I64);
}

void kernel_emit(WModule *m, Kfns *k) {
  m->pool_top = POOL_BASE;
  m->mem_min_pages = 16;

  // $g_heap (i32, mutable) = HEAP_BASE — global index 0
  {
    WGlobal g = {.ty = VT_I32, .mutable_ = true, .has_init_bytes = true,
                 .init_len = 8};
    uint64_t init = HEAP_BASE;
    g.init_bytes = arena_dup(m->ar, &init, 8);
    APUSH_AR(m->ar, m->globals, m->nglobals, g);
  }

  // imports
  static ValType p4i[4] = {VT_I32, VT_I32, VT_I32, VT_I32};
  static ValType r1i[1] = {VT_I32};
  static ValType p1i[1] = {VT_I32};
  WFunc *fd_write = wfunc_import(m, "wasi_snapshot_preview1", "fd_write",
                                 p4i, 4, r1i, 1);
  WFunc *proc_exit = wfunc_import(m, "wasi_snapshot_preview1", "proc_exit",
                                  p1i, 1, NULL, 0);

  // $w_write(fd, ptr, len): one iov at SCRATCH_IOVEC
  k->write = wfunc_new(m, "$w_write", p4i, 3, NULL, 0);
  {
    WFunc *f = k->write;
    wop_i32(f, OP_I32_CONST, SCRATCH_IOVEC); // addr
    wget_local(f, 1);                        // value (ptr)
    wmem(f, OP_I32_STORE, 2, 0);
    wop_i32(f, OP_I32_CONST, SCRATCH_IOVEC + 4); // addr
    wget_local(f, 2);                            // value (len)
    wmem(f, OP_I32_STORE, 2, 0);
    wget_local(f, 0); // fd
    wop_i32(f, OP_I32_CONST, SCRATCH_IOVEC);
    wop_i32(f, OP_I32_CONST, 1);
    wop_i32(f, OP_I32_CONST, SCRATCH_IOVEC + 8); // nwritten out slot
    wcall(f, fd_write);
    wdrop(f);
    wend(f);
  }

  // $w_exit(code)
  k->exit = wfunc_new(m, "$w_exit", p1i, 1, NULL, 0);
  {
    WFunc *f = k->exit;
    wget_local(f, 0);
    wcall(f, proc_exit);
    wunreachable(f);
    wend(f);
  }

  // $w_panic(msg: packed): "panic: " + msg + "\n" to stderr, exit 101
  {
    static ValType p1l[1] = {VT_I64};
    k->panic = wfunc_new(m, "$w_panic", p1l, 1, NULL, 0);
    WFunc *f = k->panic;
    wop_i32(f, OP_I32_CONST, 2);
    wop_i32(f, OP_I32_CONST, (int32_t)str_ptr(m, "panic: "));
    wop_i32(f, OP_I32_CONST, 7);
    wcall(f, k->write);
    wop_i32(f, OP_I32_CONST, 2);
    pair_ptr_of_local(f, 0);
    pair_len_of_local(f, 0);
    wcall(f, k->write);
    wop_i32(f, OP_I32_CONST, 2);
    wop_i32(f, OP_I32_CONST, (int32_t)str_ptr(m, "\n"));
    wop_i32(f, OP_I32_CONST, 1);
    wcall(f, k->write);
    wop_i32(f, OP_I32_CONST, 101);
    wcall(f, k->exit);
    wunreachable(f);
    wend(f);
  }

  // $w_itoa_u64(v: i64) -> packed: backward digits at SCRATCH_NUM
  {
    static ValType p1l[1] = {VT_I64};
    static ValType r1l[1] = {VT_I64};
    k->itoa_u64 = wfunc_new(m, "$w_itoa_u64", p1l, 1, r1l, 1);
  }
  {
    WFunc *f = k->itoa_u64;
    wlocal(f, VT_I32); // 1: pos
    wlocal(f, VT_I64); // 2: v
    wget_local(f, 0); // the incoming value rides local 0
    wset_local(f, 2);
    wop_i32(f, OP_I32_CONST, SCRATCH_NUM + 31);
    wset_local(f, 1);
    wloop(f);
    wget_local(f, 1);
    wget_local(f, 2);
    wop_i64(f, OP_I64_CONST, 10);
    wop(f, OP_I64_REM_U);
    wop_i64(f, OP_I64_CONST, 48);
    wop(f, OP_I64_ADD);
    wop(f, OP_I32_WRAP_I64);
    wmem(f, OP_I32_STORE8, 0, 0);
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_SUB);
    wset_local(f, 1);
    wget_local(f, 2);
    wop_i64(f, OP_I64_CONST, 10);
    wop(f, OP_I64_DIV_U);
    wtee_local(f, 2);
    wop(f, OP_I64_EQZ);
    wop(f, OP_I32_EQZ); // continue while v != 0
    wbr_if(f, 0);
    wend(f);
    // pack (pos+1, 32-(pos+1)+SCRATCH_NUM... len = buf_end - (pos+1))
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wop(f, OP_I64_EXTEND_I32_U);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHL);
    wop_i32(f, OP_I32_CONST, SCRATCH_NUM + 32);
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wop(f, OP_I32_SUB);
    wop(f, OP_I64_EXTEND_I32_U);
    wop(f, OP_I64_OR);
    wend(f);
  }

  // $w_itoa_i64(v: i64) -> packed (sign prefixed)
  {
    static ValType p1l[1] = {VT_I64};
    static ValType r1l[1] = {VT_I64};
    k->itoa_i64 = wfunc_new(m, "$w_itoa_i64", p1l, 1, r1l, 1);
  }
  {
    WFunc *f = k->itoa_i64;
    wlocal(f, VT_I32); // 1: neg
    wget_local(f, 0);
    wop_i64(f, OP_I64_CONST, 0);
    wop(f, OP_I64_LT_S);
    wset_local(f, 1);
    wget_local(f, 1);
    wif_void(f);
    wop_i64(f, OP_I64_CONST, 0); // 0 - v: const is the lhs
    wget_local(f, 0);
    wop(f, OP_I64_SUB);
    wset_local(f, 0);
    wend(f);
    wget_local(f, 0);
    wcall(f, k->itoa_u64);
    wlocal(f, VT_I64); // 2: packed digits
    wset_local(f, 2);
    wget_local(f, 1);
    wif_void(f);
    pair_ptr_of_local(f, 2);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_SUB);
    wop_i32(f, OP_I32_CONST, 45); // '-'
    wmem(f, OP_I32_STORE8, 0, 0);
    pair_ptr_of_local(f, 2);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_SUB);
    wop(f, OP_I64_EXTEND_I32_U);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHL);
    pair_len_of_local(f, 2);
    wop(f, OP_I64_EXTEND_I32_U);
    wop_i64(f, OP_I64_CONST, 1);
    wop(f, OP_I64_ADD);
    wop(f, OP_I64_OR);
    wret(f);
    wend(f);
    wget_local(f, 2);
    wend(f);
  }

  // $w_alloc(size) -> ptr: align 8, bump, grow on demand
  {
    static ValType p1i[1] = {VT_I32};
    static ValType r1i2[1] = {VT_I32};
    k->alloc = wfunc_new(m, "$w_alloc", p1i, 1, r1i2, 1);
  }
  {
    WFunc *f = k->alloc;
    wlocal(f, VT_I32); // 1: old
    wlocal(f, VT_I32); // 2: new
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, 7);
    wop(f, OP_I32_ADD);
    wop_i32(f, OP_I32_CONST, -8);
    wop(f, OP_I32_AND);
    wset_local(f, 0);
    wloop(f);
    wop_u32(f, OP_GLOBAL_GET, 0);
    wset_local(f, 1);
    wget_local(f, 1);
    wget_local(f, 0);
    wop(f, OP_I32_ADD);
    wset_local(f, 2);
    wget_local(f, 2);
    wop(f, OP_MEMORY_SIZE);
    w_leb_u32(f, 0);
    wop_i32(f, OP_I32_CONST, 16);
    wop(f, OP_I32_SHL);
    wop(f, OP_I32_LE_U);
    wif_void(f);
    wget_local(f, 2);
    wop_u32(f, OP_GLOBAL_SET, 0);
    wget_local(f, 1);
    wret(f);
    wend(f);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_MEMORY_GROW);
    w_leb_u32(f, 0);
    wop_i32(f, OP_I32_CONST, -1);
    wop(f, OP_I32_EQ);
    wif_void(f);
    // out of memory is a defined panic
    wop(f, OP_I64_CONST);
    w_leb_i64(f, (int64_t)(((uint64_t)str_ptr(m, "out of memory") << 32) | 13));
    wcall(f, k->panic);
    wunreachable(f);
    wend(f);
    wbr(f, 0);
    wend(f);
    wunreachable(f);
    wend(f);
  }

  // $w_drop_dispatch(walker_idx, block): user-type walkers append
  // their cases when registered; the body closes at finalization
  // (emit2.c) so an empty registry is also valid.
  {
    static ValType p2i[2] = {VT_I32, VT_I32};
    k->drop_dispatch = wfunc_new(m, "$w_drop_dispatch", p2i, 2, NULL, 0);
  }

  // $w_dretain(p i32): data-block rc += 1 (header at p-K_DATA_HDR)
  {
    k->dretain = wfunc_new(m, "$w_dretain", p1i, 1, NULL, 0);
    WFunc *f = k->dretain;
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, 0x10000);
    wop(f, OP_I32_GE_U); // heap data blocks count
    wif_void(f);
    wget_local(f, 0); // [addr
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_SUB);
    wget_local(f, 0); // value: [p-K_DATA_HDR] + 1
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_SUB);
    wmem(f, OP_I32_LOAD, 2, 0);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD); // value]
    wmem(f, OP_I32_STORE, 2, 0);
    wend(f);
    wend(f);
  }

  // $w_drelease(p i32): data-block rc -= 1; at zero run the walker
  {
    k->drelease = wfunc_new(m, "$w_drelease", p1i, 1, NULL, 0);
    WFunc *f = k->drelease;
    wlocal(f, VT_I32); // 1: new rc
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, 0x10000);
    wop(f, OP_I32_GE_U);
    wif_void(f);
    // new = [p-K_DATA_HDR] - 1; store back
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_SUB);
    wmem(f, OP_I32_LOAD, 2, 0);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_SUB);
    wset_local(f, 1);
    wget_local(f, 0); // [addr
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_SUB);
    wget_local(f, 1); // value]
    wmem(f, OP_I32_STORE, 2, 0);
    // at zero: walker = [p-12]; dispatch(walker, p-K_DATA_HDR)
    wget_local(f, 1);
    wop(f, OP_I32_EQZ);
    wif_void(f);
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, 12);
    wop(f, OP_I32_SUB);
    wmem(f, OP_I32_LOAD, 2, 0); // walker index
    wget_local(f, 0);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_SUB); // block ptr
    wcall(f, k->drop_dispatch);
    wend(f);
    wend(f);
    wend(f);
  }

  // $w_cat2(a, b: packed) -> packed: fresh data block with a ++ b
  {
    static ValType p2l[2] = {VT_I64, VT_I64};
    static ValType r1l2[1] = {VT_I64};
    k->cat2 = wfunc_new(m, "$w_cat2", p2l, 2, r1l2, 1);
    WFunc *f = k->cat2;
    wlocal(f, VT_I32); // 2: la
    wlocal(f, VT_I32); // 3: lb
    wlocal(f, VT_I32); // 4: total
    wlocal(f, VT_I32); // 5: blk
    wlocal(f, VT_I32); // 6: i
    wlocal(f, VT_I32); // 7: headroom
    wget_local(f, 0);
    wop(f, OP_I32_WRAP_I64);
    wset_local(f, 2);
    wget_local(f, 1);
    wop(f, OP_I32_WRAP_I64);
    wset_local(f, 3);
    wget_local(f, 2);
    wget_local(f, 3);
    wop(f, OP_I32_ADD);
    wset_local(f, 4);
    // cat results carry half-again headroom so they are append-ready
    // (the amortized append's slack)
    wget_local(f, 4);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_SHR_U);
    wset_local(f, 7);
    wget_local(f, 4);
    wget_local(f, 7);
    wop(f, OP_I32_ADD);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wcall(f, k->alloc);
    wset_local(f, 5);
    // header: rc=1, wrc=0, walker=0 (plain bytes), len=total,
    // cap=total+total/2
    wget_local(f, 5);
    wop_i32(f, OP_I32_CONST, 1);
    wmem(f, OP_I32_STORE, 2, 0);
    wget_local(f, 5);
    wop_i32(f, OP_I32_CONST, 0);
    wmem(f, OP_I32_STORE, 2, 4);
    wget_local(f, 5);
    wop_i32(f, OP_I32_CONST, 0);
    wmem(f, OP_I32_STORE, 2, 8);
    wget_local(f, 5);
    wget_local(f, 4);
    wmem(f, OP_I32_STORE, 2, 12);
    wget_local(f, 5);
    wget_local(f, 4);
    wget_local(f, 7);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_STORE, 2, 16);
    // copy A: i counts 0..la (load before the increment)
    wget_local(f, 2);
    wif_void(f);
    wloop(f);
    wget_local(f, 5); // [dst = blk+16+i
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wget_local(f, 6);
    wop(f, OP_I32_ADD);
    wget_local(f, 0); // val = a.ptr + i
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wget_local(f, 6);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_LOAD8_U, 0, 0);
    wmem(f, OP_I32_STORE8, 0, 0);
    wget_local(f, 6);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wset_local(f, 6);
    wget_local(f, 6);
    wget_local(f, 2);
    wop(f, OP_I32_LT_U);
    wbr_if(f, 0);
    wend(f);
    wend(f);
    // copy B at offset la
    wget_local(f, 3);
    wif_void(f);
    wop_i32(f, OP_I32_CONST, 0);
    wset_local(f, 6); // i = 0 (dst already carries the +la offset)
    wloop(f);
    wget_local(f, 5); // [dst = blk+16+la+i
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wget_local(f, 2);
    wop(f, OP_I32_ADD);
    wget_local(f, 6);
    wop(f, OP_I32_ADD);
    wget_local(f, 1); // val = b.ptr + i
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wget_local(f, 6);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_LOAD8_U, 0, 0);
    wmem(f, OP_I32_STORE8, 0, 0);
    wget_local(f, 6);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wset_local(f, 6);
    wget_local(f, 6);
    wget_local(f, 3);
    wop(f, OP_I32_LT_U);
    wbr_if(f, 0);
    wend(f);
    wend(f);
    // pack (blk+16, total)
    wget_local(f, 5);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wop(f, OP_I64_EXTEND_I32_U);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHL);
    wget_local(f, 4);
    wop(f, OP_I64_EXTEND_I32_U);
    wop(f, OP_I64_OR);
    wend(f);
  }

  // $w_streq(a, b: packed) -> i32: content equality
  {
    static ValType p2l[2] = {VT_I64, VT_I64};
    static ValType r1i2[1] = {VT_I32};
    k->streq = wfunc_new(m, "$w_streq", p2l, 2, r1i2, 1);
    WFunc *f = k->streq;
    wlocal(f, VT_I32); // 2: i
    // differing lengths are unequal
    wget_local(f, 0);
    wop(f, OP_I32_WRAP_I64);
    wget_local(f, 1);
    wop(f, OP_I32_WRAP_I64);
    wop(f, OP_I32_NE);
    wif_void(f);
    wop_i32(f, OP_I32_CONST, 0);
    wret(f);
    wend(f);
    // empty strings are equal without touching the pointers
    wget_local(f, 0);
    wop(f, OP_I32_WRAP_I64);
    wop(f, OP_I32_EQZ);
    wif_void(f);
    wop_i32(f, OP_I32_CONST, 1);
    wret(f);
    wend(f);
    wop(f, OP_BLOCK);
    buf_putc(&f->body, 0x7F); // block (result i32)
    wloop(f);
    wget_local(f, 0); // a[i] != b[i]?
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wget_local(f, 2);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_LOAD8_U, 0, 0);
    wget_local(f, 1);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wget_local(f, 2);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_LOAD8_U, 0, 0);
    wop(f, OP_I32_NE);
    wif_void(f);
    wop_i32(f, OP_I32_CONST, 0);
    wbr(f, 2); // deliver 0 through the result block
    wend(f);
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wset_local(f, 2);
    wget_local(f, 2);
    wget_local(f, 0);
    wop(f, OP_I32_WRAP_I64);
    wop(f, OP_I32_LT_U);
    wbr_if(f, 0); // continue while i < len
    wend(f);
    wop_i32(f, OP_I32_CONST, 1);
    wend(f);
    wend(f);
  }

  // $w_copy(dst, src, n): the byte-copy mechanism tail
  {
    static ValType p3i[3] = {VT_I32, VT_I32, VT_I32};
    k->copy = wfunc_new(m, "$w_copy", p3i, 3, NULL, 0);
    WFunc *f = k->copy;
    wlocal(f, VT_I32); // 3: i
    wget_local(f, 2);
    wif_void(f);
    wloop(f);
    wget_local(f, 0);
    wget_local(f, 3);
    wop(f, OP_I32_ADD);
    wget_local(f, 1);
    wget_local(f, 3);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_LOAD8_U, 0, 0);
    wmem(f, OP_I32_STORE8, 0, 0);
    wget_local(f, 3);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wset_local(f, 3);
    wget_local(f, 3);
    wget_local(f, 2);
    wop(f, OP_I32_LT_U);
    wbr_if(f, 0);
    wend(f);
    wend(f);
    wend(f);
  }

  // $w_grow(buf, cur_len, need) -> buf — one growth policy for every
  // accumulation path: a block riding the heap top extends in place
  // (zero copy, zero garbage); otherwise the copy path tapers its
  // increment as blocks grow (copies are cheap memmoves, abandoned
  // buffers are permanent in the no-reuse arena — large sizes trade
  // copies for memory). The result always holds cur_len+need bytes;
  // callers track capacity conservatively as exactly that.
  {
    static ValType p3i[3] = {VT_I32, VT_I32, VT_I32};
    static ValType r1i[1] = {VT_I32};
    k->grow = wfunc_new(m, "$w_grow", p3i, 3, r1i, 1);
    WFunc *f = k->grow;
    wlocal(f, VT_I32); // 3: room (copy path)
    // in place iff buf+cur_len == $g_heap
    wget_local(f, 0);
    wget_local(f, 1);
    wop(f, OP_I32_ADD);
    wop_u32(f, OP_GLOBAL_GET, 0);
    wop(f, OP_I32_EQ);
    wif_void(f);
    wget_local(f, 2);
    wcall(f, k->alloc);
    wdrop(f); // bump the top by need; the block now rides it
    wget_local(f, 0);
    wret(f);
    wend(f);
    // copy path: room = need + tapered headroom over cur_len
    //   cur < 4 KiB   -> +cur/8   (12.5%)
    //   cur < 64 KiB  -> +cur/32  (3.1%)
    //   larger        -> +cur/128 (0.8%)
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 3);
    wop(f, OP_I32_SHR_U);
    wset_local(f, 3);
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 4096);
    wop(f, OP_I32_GE_U);
    wif_void(f);
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 5);
    wop(f, OP_I32_SHR_U);
    wset_local(f, 3);
    wend(f);
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 65536);
    wop(f, OP_I32_GE_U);
    wif_void(f);
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, 7);
    wop(f, OP_I32_SHR_U);
    wset_local(f, 3);
    wend(f);
    wget_local(f, 3);
    wop_i32(f, OP_I32_CONST, 16);
    wop(f, OP_I32_LT_U);
    wif_void(f);
    wop_i32(f, OP_I32_CONST, 16);
    wset_local(f, 3);
    wend(f);
    // newbuf = alloc(cur_len + need + room); copy cur_len bytes
    wget_local(f, 1);
    wget_local(f, 2);
    wop(f, OP_I32_ADD);
    wget_local(f, 3);
    wop(f, OP_I32_ADD);
    wcall(f, k->alloc);
    wset_local(f, 3); // reuse as newbuf
    wget_local(f, 3);
    wget_local(f, 0);
    wget_local(f, 1);
    wcall(f, k->copy);
    wget_local(f, 3);
    wret(f);
    wend(f);
  }

  // $w_mkstr(ptr, len) -> packed: fresh managed string holding the
  // buffer's bytes (the format accumulator's final step)
  {
    static ValType p2i[2] = {VT_I32, VT_I32};
    static ValType r1l[1] = {VT_I64};
    k->mkstr = wfunc_new(m, "$w_mkstr", p2i, 2, r1l, 1);
    WFunc *f = k->mkstr;
    wlocal(f, VT_I32); // 2: blk
    wget_local(f, 1);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wcall(f, k->alloc);
    wset_local(f, 2);
    // header: rc=1, wrc=0, walker=0 (plain bytes), len
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, 1);
    wmem(f, OP_I32_STORE, 2, 0);
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, 0);
    wmem(f, OP_I32_STORE, 2, 4);
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, 0);
    wmem(f, OP_I32_STORE, 2, 8);
    wget_local(f, 2);
    wget_local(f, 1);
    wmem(f, OP_I32_STORE, 2, 12);
    wget_local(f, 2); // cap == len (exact-size block)
    wget_local(f, 1);
    wmem(f, OP_I32_STORE, 2, 16);
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wget_local(f, 0);
    wget_local(f, 1);
    wcall(f, k->copy);
    // packed (data_ptr << 32) | len
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wop(f, OP_I64_EXTEND_I32_U);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHL);
    wget_local(f, 1);
    wop(f, OP_I64_EXTEND_I32_U);
    wop(f, OP_I64_OR);
    wret(f);
    wend(f);
  }

  // $w_append(s, tail: packed) -> packed — the amortized append for
  // the single-tail shapes (s += e / s = s + e). Takes ownership of
  // the s ref: writes in place when the block is heap-resident,
  // unaliased (rc == 1 — the counting law proves no other view),
  // and the tail fits the capacity slack; otherwise allocates a
  // fresh block with half-again headroom, copies, and releases the
  // old ref. The result arrives owned (rc 1) — callers store it
  // without retain/release.
  {
    static ValType p2l[2] = {VT_I64, VT_I64};
    static ValType r1l[1] = {VT_I64};
    k->append = wfunc_new(m, "$w_append", p2l, 2, r1l, 1);
    WFunc *f = k->append;
    wlocal(f, VT_I32); // 2: sp (s ptr)
    wlocal(f, VT_I32); // 3: sl (s len)
    wlocal(f, VT_I32); // 4: tp (tail ptr)
    wlocal(f, VT_I32); // 5: tl (tail len)
    wlocal(f, VT_I32); // 6: cap
    wlocal(f, VT_I32); // 7: blk
    wget_local(f, 0);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wset_local(f, 2);
    wget_local(f, 0);
    wop(f, OP_I32_WRAP_I64);
    wset_local(f, 3);
    wget_local(f, 1);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHR_U);
    wop(f, OP_I32_WRAP_I64);
    wset_local(f, 4);
    wget_local(f, 1);
    wop(f, OP_I32_WRAP_I64);
    wset_local(f, 5);
    // in place iff sp >= HEAP_BASE && rc==1 && sl+tl <= cap
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, 0x10000);
    wop(f, OP_I32_GE_U);
    wif_void(f);
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_SUB);
    wmem(f, OP_I32_LOAD, 2, 0); // rc
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_EQ);
    wif_void(f);
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, 4);
    wop(f, OP_I32_SUB);
    wmem(f, OP_I32_LOAD, 2, 0);
    wset_local(f, 6); // cap at [sp-4]
    wget_local(f, 3);
    wget_local(f, 5);
    wop(f, OP_I32_ADD);
    wget_local(f, 6);
    wop(f, OP_I32_LE_U);
    wif_void(f);
    // write the tail at sp+sl; len = sl+tl; return (sp, sl+tl)
    wget_local(f, 2);
    wget_local(f, 3);
    wop(f, OP_I32_ADD);
    wget_local(f, 4);
    wget_local(f, 5);
    wcall(f, k->copy);
    wget_local(f, 2); // the len slot rides at block+12 = sp-8
    wop_i32(f, OP_I32_CONST, 8);
    wop(f, OP_I32_SUB);
    wget_local(f, 3);
    wget_local(f, 5);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_STORE, 2, 0);
    wget_local(f, 2);
    wop(f, OP_I64_EXTEND_I32_U);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHL);
    wget_local(f, 3);
    wget_local(f, 5);
    wop(f, OP_I32_ADD);
    wop(f, OP_I64_EXTEND_I32_U);
    wop(f, OP_I64_OR);
    wret(f);
    wend(f); // fits slack
    wend(f); // rc == 1
    wend(f); // heap resident
    // fresh path: blk = alloc(HDR + total + total/2); copy s then
    // tail; header rc=1 wrc=0 walker=0 len=total cap; release old
    wop_i32(f, OP_I32_CONST, 0);
    wset_local(f, 7); // walker 0 (plain bytes)
    wget_local(f, 3);
    wget_local(f, 5);
    wop(f, OP_I32_ADD);
    wset_local(f, 6); // total
    wget_local(f, 6);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_SHR_U);
    wset_local(f, 7); // headroom
    wget_local(f, 6);
    wget_local(f, 7);
    wop(f, OP_I32_ADD);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wcall(f, k->alloc);
    wset_local(f, 7); // blk (reuse)
    // header: len=total at +12, cap=total+half at +16
    wget_local(f, 7);
    wop_i32(f, OP_I32_CONST, 1);
    wmem(f, OP_I32_STORE, 2, 0);
    wget_local(f, 7);
    wop_i32(f, OP_I32_CONST, 0);
    wmem(f, OP_I32_STORE, 2, 4);
    wget_local(f, 7);
    wop_i32(f, OP_I32_CONST, 0);
    wmem(f, OP_I32_STORE, 2, 8);
    wget_local(f, 7);
    wget_local(f, 6);
    wmem(f, OP_I32_STORE, 2, 12);
    wget_local(f, 7);
    wget_local(f, 6);
    wget_local(f, 6);
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_SHR_U);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_STORE, 2, 16);
    // copy s, then tail
    wget_local(f, 7);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wget_local(f, 2);
    wget_local(f, 3);
    wcall(f, k->copy);
    wget_local(f, 7);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wget_local(f, 3);
    wop(f, OP_I32_ADD);
    wget_local(f, 4);
    wget_local(f, 5);
    wcall(f, k->copy);
    // the old ref was owned: release it (heap blocks only)
    wget_local(f, 2);
    wop_i32(f, OP_I32_CONST, 0x10000);
    wop(f, OP_I32_GE_U);
    wif_void(f);
    wget_local(f, 2);
    wcall(f, k->drelease);
    wend(f);
    // return (blk+HDR, total)
    wget_local(f, 7);
    wop_i32(f, OP_I32_CONST, K_DATA_HDR);
    wop(f, OP_I32_ADD);
    wop(f, OP_I64_EXTEND_I32_U);
    wop_i64(f, OP_I64_CONST, 32);
    wop(f, OP_I64_SHL);
    wget_local(f, 6);
    wop(f, OP_I64_EXTEND_I32_U);
    wop(f, OP_I64_OR);
    wret(f);
    wend(f);
  }

  // $w_weak_new(box): wrc += 1 at box+4; the weak value IS the box
  // pointer (the header outlives death — the arena never reuses)
  {
    static ValType p1i[1] = {VT_I32};
    static ValType r1i[1] = {VT_I32};
    k->weak_new = wfunc_new(m, "$w_weak_new", p1i, 1, r1i, 1);
    WFunc *f = k->weak_new;
    wget_local(f, 0);
    wget_local(f, 0);
    wmem(f, OP_I32_LOAD, 2, 4); // wrc
    wop_i32(f, OP_I32_CONST, 1);
    wop(f, OP_I32_ADD);
    wmem(f, OP_I32_STORE, 2, 4);
    wget_local(f, 0);
    wret(f);
    wend(f);
  }

  // $w_weak_get(weak) -> (tag, payload): Some(box) iff rc > 0, else
  // None (tag 0). The payload is i64 — the enum ABI's payload slot —
  // and is MASKED to 0 when absent: enum equality compares payload
  // slots, so a dead box's None must equal the None literal. The
  // Some half is a PEEK (no retain): the consumer's keep (binding,
  // arg, field store) owns it — exact counts make death observable.
  {
    static ValType p1i[1] = {VT_I32};
    static ValType r2i[2] = {VT_I32, VT_I64};
    k->weak_get = wfunc_new(m, "$w_weak_get", p1i, 1, r2i, 2);
    WFunc *f = k->weak_get;
    wlocal(f, VT_I32); // 1: alive
    wget_local(f, 0);
    wmem(f, OP_I32_LOAD, 2, 0); // rc
    wop_i32(f, OP_I32_CONST, 0);
    wop(f, OP_I32_GT_S);
    wset_local(f, 1);
    // tag: Some(1) iff alive, None(0)
    wget_local(f, 1);
    // payload: the box AND (0 - alive) — the box when alive, 0 when
    // dead (0 - alive sign-widened is all-ones iff alive)
    wop_i32(f, OP_I32_CONST, 0);
    wget_local(f, 1);
    wop(f, OP_I32_SUB);
    wop(f, OP_I64_EXTEND_I32_U);
    wget_local(f, 0);
    wop(f, OP_I64_EXTEND_I32_U);
    wop(f, OP_I64_AND);
    wend(f);
  }

  // the float text printer (kernel_float.c)
  extern void kernel_float_emit(WModule * m, Kfns * k);
  kernel_float_emit(m, k);
}
