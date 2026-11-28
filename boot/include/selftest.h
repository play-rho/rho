// selftest.h — the white-box test harness (`rho --selftest`).
//
// Suites are explicit and deterministic: each test file exports one
// Suite; selftest.c runs them in registration order and prints one
// summary line. No skips, no ignored cases, no known-failure
// markers — a red test blocks the commit (the protocol law).

#ifndef SELFTEST_H
#define SELFTEST_H

#include "rho.h"

typedef struct {
    const char *name;
    void (*fn)(void);
} Test;

typedef struct {
    const char *name;   // "util", "diag", ... — prefixes failures
    Test *tests;        // NULL-terminated array
} Suite;

// Checks — usable inside tests only.
void t_ok(bool cond, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));
#define T_CHECK(cond) t_ok((cond), "check failed: %s", #cond)
void t_eq_i64(i64 got, i64 want);
void t_eq_str(const char *got, const char *want);

int selftest_main(void);   // process exit code: 0 all green, 1 failure

// Suite constructors — one per test file; selftest.c registers them.
Suite util_suite(void);
Suite ty_suite(void);
Suite diag_suite(void);
// ---- the checktest split (2026-11-06): the wr5 file-fixture seats ---
void for_access_check_free(void);
void while_guard_check_free(void);
void while_guard_fuzz(void);
void while_signed_check_free(void);
void while_signed_guard_fuzz(void);
void while_snapshot_check_free(void);
void while_snapshot_guard_fuzz(void);
void if_guard_check_free(void);
void if_guard_fuzz(void);
void const_width_check_free(void);
void const_width_fuzz(void);
void comptime_width_fuzz(void);
void pattern_shadow_keeps_check(void);
void frame_slot_check_free(void);
void cmp_steps_on_demand(void);

Suite cli_suite(void);
Suite lex_suite(void);
Suite parse_suite(void);
Suite mod_suite(void);
Suite check_suite(void);
Suite wasm_suite(void);
Suite kernel_suite(void);
Suite fmt_suite(void);
Suite dump_suite(void);
Suite fmtdir_suite(void);
Suite emit_suite(void);
Suite emit_traits_suite(void);
Suite testrun_suite(void);
Suite sym_suite(void);
Suite pkg_suite(void);
Suite lsp_suite(void);

#endif // SELFTEST_H
