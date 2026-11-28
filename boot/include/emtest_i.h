// emtest_i.h — the emitter battery's shared harness (the
// emtest.c / emtest_traits.c split's seam): the compile-and-run
// probes both TUs judge through. Defined in emtest.c; bodies and
// laws unchanged by the split.
#ifndef RHO_EMTEST_I_H
#define RHO_EMTEST_I_H

#include "rho.h"

// Run `rho run <file>` (capture stdout); returns the exit code.
int run_prog(const char *src, const char *extra_arg,
             char *out_buf, usize out_cap, usize *out_len);

// Run capturing stderr instead (panic lines ride fd 2).
int run_prog_err(const char *src, char *out_buf, usize out_cap,
                 usize *out_len);

#endif
