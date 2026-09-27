// kernel.h — the emitted runtime kernel surface.

#ifndef KERNEL_H
#define KERNEL_H

#include "wasm.h"

// Data blocks (strings/slices): the packed pair's ptr half points at
// the DATA bytes; the rc header sits just before them.
//
//   block+0   rc (i32)
//   block+4   wrc (i32)
//   block+8   drop-walker index (i32; 0 = plain bytes)
//   block+12  element/byte count (i32; the walker's length)
//   block+16  capacity (i32; bytes fit without reallocation — the
//             amortized append's slack; cat results carry half-again
//             headroom, exact-size blocks carry cap == len)
//   block+20  data
//
// Struct blocks (*T) keep the B7.1 convention: the pointer IS the
// block start and the payload sits at +12 behind {rc,wrc,walker}.
#define K_DATA_HDR 20

// Emits the kernel functions into the module and returns the
// function handles through Kfns.
typedef struct Kfns {
  WFunc *write;     // (fd, ptr, len)
  WFunc *exit;      // (code)
  WFunc *panic;     // (packed msg)
  WFunc *itoa_u64;  // (u64) -> packed
  WFunc *itoa_i64;  // (i64) -> packed
  WFunc *alloc;     // (size) -> ptr (zero-fresh bump)
  WFunc *cat2;      // (packed a, packed b) -> packed concat
  WFunc *streq;     // (packed a, packed b) -> i32 content eq
  WFunc *dretain;   // (data ptr) rc += 1 (header at ptr-16)
  WFunc *drelease;  // (data ptr) rc -= 1; at 0 run the walker
  WFunc *drop_dispatch; // (walker idx, block) — walkers register later
  WFunc *ftoa;      // (f64, sig) -> packed %.17g/%.9g text
  WFunc *copy;      // (dst, src, n) byte copy
  WFunc *grow;      // (buf, cur_len, need) -> buf, the tapered policy
  WFunc *mkstr;     // (ptr, len) -> packed, fresh managed string
  WFunc *append;    // (packed s, packed tail) -> packed, amortized
  WFunc *weak_new;  // (box) wrc += 1, returns box as weak
  WFunc *weak_get;  // (weak box) -> (tag, payload): Some(box) iff rc>0
} Kfns;

void kernel_emit(WModule *m, Kfns *k);

#endif // KERNEL_H
