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
//    156..  free-list heads: K_NCLASS × u32
//    1024   panic message buffer (256 bytes)
//    1280   number text buffer (512 bytes)
//    1792   iovec/nwritten scratch (64 bytes)
//    2048   eq/hash walker state lands with B7.5
//    4096   float text scratch: bignum R,S (384 bytes each) + digits
//    8192   string pool begins (data segments)
//    65536  heap blocks begin (page 1)
#define K_OFF_BUMP     0
#define K_OFF_END      4
/* the literal pool's exclusive top (>= K_HEAP_BASE once the pool
 * outgrows its budget and the heap relocates past it — defect 78):
 * the retain/release guards load this word, never a baked const */
#define K_OFF_POOLTOP  12
#define K_OFF_SCRATCH  8
// THE CLASS LADDER (session 57): the B6-era table stopped at
// 2048 — every block past 2 KiB bypassed the free lists entirely
// (over-class frees leak, each realloc bumps fresh), which is
// the child-scale high-water law's teeth: the self build's churn
// passed the 4 GiB wasm32 ceiling while its live set sat at
// ~0.6 GiB. The ladder now climbs geometrically to 2 MiB (35
// classes); blocks past 2 MiB stay over-class (few, huge, fine).
#define K_NCLASS       35
#define K_OFF_HEADS     (16 + K_NCLASS * 4)   // 156

// Block header (words): rc, wrc, vt, size → data at +16.
// §1.6 (W.0.2.3g): word 2 is the VTABLE POINTER — a data-section
// offset of the block type's vtable record (8 u32 seats; seat 2
// is the drop walker's table index, the value the old walker id
// held). The records sit at K_VT_BASE, one per walker id plus the
// all-zero record 0; the string pool shifts past them.
#define K_HDR_WORDS    4
#define K_HDR_BYTES    16

#define K_HEAP_BASE    65536
#define K_VT_BASE      8192
#define K_VT_REC       32
// W.0.2.3h h4 (§27-6): the spawn handshake's FIXED, allocator-free
// seats — 64 [fnidx, box] slots (the parent claims one atomically
// and parks the closure pair; the wasi start_arg carries the SLOT
// INDEX, never a pointer), then the u64 join mask (the entry ORs
// 1<<tid on completion; thread_join waits on it through the futex
// wait64) and the slot-claim counter. The region 7168..8192 is
// free state (the float scratch ends well below 7168); wasm's
// zero-fill is the initializer, fresh per instantiation
#define K_THR_SLOTS    64
#define K_THR_BASE     7168
#define K_THR_DONE     (K_THR_BASE + K_THR_SLOTS * 8)   // 7680: u64
#define K_THR_CLAIM    (K_THR_DONE + 8)                 // 7688: u32
// W.0.2.3h h4 (§27-8): the kernel allocator's spin lock — u32,
// cas-acquired (0 -> 1), release-stored back to 0. Held across
// the allocator's state mutations (the class heads, the bump,
// the free-list pushes); the death tail's WALKER runs OUTSIDE it
// (a nested release would self-deadlock inside)
#define K_THR_LOCK     (K_THR_CLAIM + 4)                 // 7692: u32
// the pool's base once the records region is sized (1 + nwalkers)
#define K_POOL_BASE_OF(nw) (K_VT_BASE + K_VT_REC * (1 + (u32)(nw)))

// ---- the comparison engines (B7.5, kernel_eq.c) -----------------------------------
//
// Eq and hash each keep a fixed state word block, a stack region,
// and a pair/address memo table, all carved from over-class heap
// blocks (grown geometrically; retired regions are leak-guarded
// scratch, never rc-observable data). States are separate so a user
// eq/hash impl may nest engine runs (save/restore per entry).
//
// eq state words (at K_OFF_EQ):   hash state words (at K_OFF_HASH):
//   +0  sp (top entry addr)          +0  sp (top frame addr)
//   +4  stack_base                   +4  stack_base
//   +8  stack_top                    +8  stack_top
//   +12 memo_base                    +12 memo_base
//   +16 memo_cap (entries, pow2)     +16 memo_cap
//   +20 memo_fill                    +20 memo_fill
//   +24 run id (u64)                 +24 run id (u64)
//   +32 result (0/1)                 (frame: {step,ptr,nslots,next,acc u64})
// eq stack entry: {step,a,b} 16B     hash frame: 32B, acc at +24
// eq memo entry: 24B {stamp u64, a, b, color}
// hash memo entry: 24B {stamp u64, addr, color, subhash u64}
// memo colors: 1 grey (in progress), 2 black (done). Stale stamps
// (a different run) read as empty; grey entries of ANY live run are
// never overwritten (cycle detection depends on them).
#define K_OFF_EQ      2048
#define K_OFF_HASH    2112
#define K_MSG_EQCYCLE 2176          // "eq cycle\0"
#define K_MSG_HASHCYCLE 2188        // "hash cycle\0"

// FNV-1a over the value bytes (the byte law, type-system §15)
#define K_FNV_OFFSET  0xcbf29ce484222325ULL
#define K_FNV_PRIME   0x100000001b3ULL

// the 64-lane mix rounds (k.fnv_i64's body — P6's hash-function
// cut): splitmix64's finalizer constants, the multiply-shift form
// that replaced the 8-round byte decomposition on the hashwalk
// measurement
#define K_MIX64_A  0xbf58476d1ce4e5b9ULL
#define K_MIX64_B  0x94d049bb133111ebULL

// hash-engine frame access from emitted step fns: the top frame's
// address lives at K_HASH_SP (state +0); its FNV accumulator is the
// u64 at frame+K_HASH_ACC_OFF (steps fold one slot per phase call)
#define K_HASH_SP      (K_OFF_HASH + 0)
#define K_HASH_ACC_OFF 24

#define K_FLT_R        4096        // float bignums (96 u32 limbs each)
#define K_FLT_S        (K_FLT_R + 384)
#define K_FLT_DIG      (K_FLT_S + 384)   // 24 digit bytes
#define K_FLT_LIMBS    96

// The F1.5 fixed-precision render tails: the significant-digit
// scratch runs at K_FLT_DIG (up to 324+99+1 bytes), the laid-out
// text digits at K_FLT_A; both live in the free span before the
// pool (8192) — single-occupancy per render, like the number
// buffer (the emitter copies each piece out before the next).
#define K_FLT_A        (K_FLT_DIG + 2048)   // laid-out text digits

// Append the kernel's functions and state to a module being built.
// `nwalkers` pre-declares the drop-walker table size (B7.1): when
// nonzero the kernel's release dispatches per-type walkers through
// table 0 via call_indirect, and the caller appends one element
// segment listing the walker functions in walker-id order (id 0 is
// a never-called dummy). Returns the kernel function count.
u32 kernel_install(WModule *m, u32 nwalkers);
// W.R4: floats=false skips the f64 text family (the pre-pass
// proved no float-typed value flows); threads=true (W.0.2.3h h4)
// installs the Shared counting twins (k.atain/k.atrelease — never
// on a profile whose modules would not validate, D19)
u32 kernel_install_f(WModule *m, u32 nwalkers, bool floats,
                     bool threads);
// PERF P7 (the kernel-floor trim): after emission, prune the
// module's kernel-name exports to the program's real surface —
// k.panic always (the trap target), plus every kernel a
// non-kernel function actually calls. `nkernel` is install's
// return (the kernel fn count). Only the export section moves.
void kernel_prune_exports(WModule *m, u32 nkernel);

// Kernel function indices within an installed module (filled by
// kernel_install; read these, not hardcoded numbers).
typedef struct KernelIds {
    u32 fd_write, proc_exit;   // W.R10: the live import indices
                    // (user imports may occupy the section's head)
    u32 alloc, retain, release, release_dead, wretain, wrelease, weak_get;
    // W.0.2.3h h4 (§27-1): the Shared cell's atomic counting twins
    // (0 on the plain profile — never installed, never called)
    u32 atain, atrelease;
    u32 panic, print_i64, print_u64, print_f64;
    u32 strequal, strcat2;
    u32 buf_alloc, buf_fill, append, slice_copy, sretain, srelease;
    u32 sprint_i64, sprint_u64, sprint_f64, sb_cat;
    u32 sprint_bits, sprint_f64_fix, sb_fill, sb_zfill;   // F1.5
    u32 bn_set64, bn_shl, bn_mul10, bn_cmp, bn_sub, bn_is_zero;
    // comparison engines (B7.5)
    u32 eq, eq_push, eq_fail;
    u32 hash, h_push;
    u32 fnv_bool, fnv_i32, fnv_i64, fnv_f32, fnv_f64, fnv_str;
    // the std.io syscall tails (S1.1): mechanism growth, audited
    u32 io_read, io_open, io_close, io_write;
    // W.R11: the unsafe memory mechanism (raw bytes over the
    // linear memory; §9's audited growth)
    u32 memcpy, memmove, memset, realloc;
    u32 n;
} KernelIds;

extern KernelIds k_ids;

#endif // KERNEL_H
