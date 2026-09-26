// interp.h — the in-process wasm interpreter: decode + execute +
// the wasi host surface (fd_write, proc_exit). `rho run` and
// `rho test` execute through this — no external runtime, ever.

#ifndef INTERP_H
#define INTERP_H

#include "rho.h"

// Runs a wasm module image. Returns the process exit code.
// Panics (traps, stack overflow) print `panic: <msg>` to stderr and
// return 101 (spec §3: the panic catalog is defined behavior).
int interp_run(const uint8_t *image, size_t len);

#endif // INTERP_H
