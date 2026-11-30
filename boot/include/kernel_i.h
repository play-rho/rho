// kernel_i.h — the kernel's wasm builder internals, shared between
// kernel.c and kernel_eq.c (the B7.5 comparison engines). Not for
// anything outside the kernel sources.

#ifndef KERNEL_I_H
#define KERNEL_I_H

#include "kernel.h"

// ---- builder -----------------------------------------------------------------------

#define KMAX 1024   // F1.5: the fixed-precision tail needs ~780

typedef struct {
    u32 class_of, panic, fd_write, proc_exit, alloc, retain, release;
    u32 buf_alloc, buf_fill, strcat2, append, srelease;
    u32 append_ch;   // F1.5: the fill twin of append
    u32 fmt_digits_sprint;
    // float-text helpers (the k.f64 context)
    u32 bn_set64, bn_shl, bn_mul10, bn_cmp, bn_sub, bn_is_zero, fmt_digits;
    // drop-walker dispatch (B7.1): the (i32)->() call_indirect type
    // and whether any walkers exist
    u32 walker_type;
    u32 nwalkers;
    // comparison-engine dispatch (B7.5, kernel_eq.c): the eq step
    // (i32,i32)->() and hash step (i32,i32)->i32 call_indirect types
    u32 eq_step_type, hash_step_type;
    // std.io imports (S1.1)
    u32 fd_read, path_open, fd_close;
    // W.R11: the raw-memory fns (realloc composes over memcpy)
    u32 memcpy, memmove, memset;
} KCtx;

typedef struct {
    WInstr code[KMAX];
    usize n;
    ValType params[8], results[2], locals[24];   // F1.5: the fixed-precision tail needs 19
    usize nparams, nresults, nlocals;
    const char *name;
} KFn;

extern usize k_dropped;   // instructions lost to the KMAX cap (must stay 0)

void k(KFn *f, WOp op, u64 imm);
void k_v(KFn *f, WOp op);   // void-block control instruction
void k_t(KFn *f, WOp op, ValType bt);   // typed-if: value-producing block

// block { loop { ... br_if 1 exits the loop ... br 0 } } — a bare
// loop's br_if 1 would target the FUNCTION label and skip the rest
#define K_BLOCK_LOOP(f) do { k_v(f, OP_BLOCK); k_v(f, OP_LOOP); } while (0)
#define K_END_BLOCK_LOOP(f) do { k(f, OP_END, 0); k(f, OP_END, 0); } while (0)

// memory[addr] <- value (i32): addr then value are on the stack
#define K_MEM_STORE() k(f, OP_I32_STORE, 0)
#define K_MEM_LOAD()  k(f, OP_I32_LOAD, 0)
#define K_GC(idx)     k(f, OP_GLOBAL_GET, idx)

u32 k_emit(WModule *m, KFn *f, const char *name);

// kernel_flt.c (the kernel.c split): the float-text and directive
// builders kernel_install emits — pure moves, no law changes
void build_bn_set64(KFn *f);
void build_bn_shl(KFn *f);
void build_bn_mul10(KFn *f);
void build_bn_cmp(KFn *f);
void build_bn_sub(KFn *f);
void build_bn_is_zero(KFn *f);
u32 kernel_eq_install_f(WModule *m, KCtx *ctx, bool floats);
u32 kernel_eq_install(WModule *m, KCtx *ctx);
void build_fmt_f64_digits(KFn *f, KCtx ctx, bool sprint);
void build_print_f64(KFn *f, KCtx ctx, bool sprint);
void build_sprint_bits(KFn *f);
void build_sprint_f64_fix(KFn *f, KCtx ctx);
// the string/counted-buffer/decimal-text family (kernel_str.c)
void build_print_i64(KFn *f, KCtx ctx, bool sprint);
void build_print_u64(KFn *f, KCtx ctx, bool sprint);
void build_strequal(KFn *f);
void build_buf_alloc(KFn *f, KCtx ctx);
void build_buf_fill(KFn *f);
void build_strcat2(KFn *f, KCtx ctx);
void build_append(KFn *f, KCtx ctx);
void build_append_ch(KFn *f, KCtx ctx);
void build_slice_copy(KFn *f, KCtx ctx);
void build_sretain(KFn *f, KCtx ctx);
void build_srelease(KFn *f, KCtx ctx);
void build_sb_cat(KFn *f, KCtx ctx);
void build_sb_fill(KFn *f, KCtx ctx);
void build_sb_zfill(KFn *f, KCtx ctx);

// kernel_eq.c — the eq/hash engines; called from kernel_install once
// alloc and panic exist. Appends the engine fns, fills the new k_ids
// fields, and returns the fn count added.
u32 kernel_eq_install(WModule *m, KCtx *ctx);

#endif // KERNEL_I_H
