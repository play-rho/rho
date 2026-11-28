// driver.h — the CLI grammar and verb entry points.
//
// The documented surface (docs/development.md):
//   rho build <file.rho> -o out.wasm [--set k=v] [-g] [--emit-wat]
//   rho run   <file.rho> [--set k=v]
//   rho check <file.rho> [--set k=v] [--dump-ast] [--dump-tokens] [--dump-types]
//   rho fmt   <file.rho>
//   rho test  <path>... [filter]
//   rho --selftest
//   rho --fmtbatch [--check] <list-file>   (the batch fmt walk)
// Everything outside this surface refuses with exit 2.

#ifndef DRIVER_H
#define DRIVER_H

#include "rho.h"

typedef struct {
    const char *key, *val;
} SetArg;

typedef struct {
    const char *verb;
    const char **paths;      // positional inputs (files/dirs); ALEN(paths)
    const char *out;         // -o (build only)
    SetArg *sets;            // --set pairs, in command-line order; ALEN(sets)
    const char *filter;      // test only: the trailing [filter] word
    bool flag_g, flag_wat, flag_ast, flag_tokens, flag_types;
    bool fmt_write, fmt_check;   // F5: fmt's in-place and CI seats
    bool flag_o;                 // F5: the pinned wasm-opt -O stage
    // F5: `rho run x.rho -- a b c` — the interpreter's host-args
    // seat (the user pins argv explicitly; the default stays the
    // deterministic empty shim)
    const char **run_args;
    usize nrun_args;
    bool flag_timing;        // W.TV4: --timing (test only) — the per-case wall
                             // time rides each ok line (ms, one decimal)
    bool flag_header;       // W.0.2.3g: --emit-header (rho_abi.h beside the artifact)
    const char **exports;   // W.R10: --export f (repeatable, in order)
    bool no_entry;          // W.R10: --no-entry (no _start synthesis)
    long initial_memory;    // W.R10: --initial-memory pages (0 = default)
    bool import_memory;     // W.R10: --import-memory (memory rides imports)
    const char *import_module; // W.R10: --import-module (memory's module; default "env")
    const char *target;     // W.0.2.3h h4: --target= (build only) — the
                            // wasm profiles: wasm32/wasi (default),
                            // wasm32/wasi-threads (shared memory; D19's
                            // build-time law, never probed)
    const char **dylibs;    // D2e cut 3: --dylib=path (repeatable, in
                            // order) — the native lane's shared-library
                            // deps; refused on the wasm road by name
    const char **sysdyns;   // the mac system-dylib row: --system-dylib=
                            // (the by-name fallback for cache-only
                            // system libraries; mac lane alone)
} Cli;

int cli_run(int argc, char **argv);   // returns the process exit code

int drv_build(const Cli *c);
int drv_run(const Cli *c);
int drv_check(const Cli *c);
int drv_fmt(const Cli *c);
int drv_fmtbatch(int argc, char **argv);   // the batch walk (W.R20/I6)
int drv_test(const Cli *c);

#endif // DRIVER_H
