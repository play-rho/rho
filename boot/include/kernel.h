// kernel.h — the runtime kernel emitted into every program (B6.2).
//
// Law (spec §9): exactly the mechanism-required kernel — the
// reclaiming allocator (a block is reusable exactly when rc AND wrc
// have both reached 0; zeroed on reuse per §1.3; memory.grow failure
// is the defined panic: out of memory; tapered growth at large
// sizes), rc/weak glue on both counts, panic (exit 101, one stderr
// line), decimal/float printers, string primitives, the accumulation
// tails, fd_write/proc_exit. Everything lives in the module's linear
// memory at fixed offsets; kernel functions are ordinary wasm
// functions appended before user code.

#ifndef KERNEL_H
#define KERNEL_H

#include "wasm.h"

// Linear-memory layout (byte offsets, word-aligned):
//    0      heap bump pointer (u32)
//    4      heap end (u32)
//    8      scratch: number-to-text buffer cursor
//    12     scratch: panic line buffer cursor
//    16..   size-class table: K_NCLASS × u32 (total block bytes)
//    76..   free-list heads: K_NCLASS × u32
//    1024   panic message buffer (256 bytes)
//    1280   number text buffer (512 bytes)
//    1792   iovec/nwritten scratch (64 bytes)
//    2048   eq/hash walker state lands with B7.5
//    4096   float text scratch: bignum R,S (384 bytes each) + digits
//    8192   string pool begins (data segments)
//    65536  heap blocks begin (page 1)
#define K_OFF_BUMP     0
#define K_OFF_END      4
#define K_OFF_SCRATCH  8
#define K_NCLASS       15
#define K_OFF_HEADS     (16 + K_NCLASS * 4)   // 76

// Block header (words): rc, wrc, walker_id, size → data at +16.
#define K_HDR_WORDS    4
#define K_HDR_BYTES    16

#define K_HEAP_BASE    65536
#define K_POOL_BASE    8192
#define K_FLT_R        4096        // float bignums (96 u32 limbs each)
#define K_FLT_S        (K_FLT_R + 384)
#define K_FLT_DIG      (K_FLT_S + 384)   // 24 digit bytes
#define K_FLT_LIMBS    96

// Append the kernel's functions and state to a module being built.
// `nwalkers` pre-declares the drop-walker table size (B7.1): when
// nonzero the kernel's release dispatches per-type walkers through
// table 0 via call_indirect, and the caller appends one element
// segment listing the walker functions in walker-id order (id 0 is
// a never-called dummy). Returns the kernel function count.
u32 kernel_install(WModule *m, u32 nwalkers);

// Kernel function indices within an installed module (filled by
// kernel_install; read these, not hardcoded numbers).
typedef struct KernelIds {
    u32 alloc, retain, release, wretain, wrelease;
    u32 panic, print_i64, print_u64, print_f64;
    u32 strequal, strcat2;
    u32 buf_alloc, buf_fill, append, slice_copy, sretain, srelease;
    u32 sprint_i64, sprint_u64, sprint_f64, sb_cat;
    u32 bn_set64, bn_shl, bn_mul10, bn_cmp, bn_sub, bn_is_zero;
    u32 n;
} KernelIds;

extern KernelIds k_ids;

#endif // KERNEL_H
