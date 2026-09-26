// kernel.h — the emitted runtime kernel surface.

#ifndef KERNEL_H
#define KERNEL_H

#include "wasm.h"

// Emits the kernel functions into the module and returns the
// function handles through Kfns.
typedef struct Kfns {
  WFunc *write;     // (fd, ptr, len)
  WFunc *exit;      // (code)
  WFunc *panic;     // (packed msg)
  WFunc *itoa_u64;  // (u64) -> packed
  WFunc *itoa_i64;  // (i64) -> packed
  WFunc *alloc;     // (size) -> ptr (zero-fresh bump)
} Kfns;

void kernel_emit(WModule *m, Kfns *k);

#endif // KERNEL_H
