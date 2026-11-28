// selftest.c — the harness: runs every suite in registration order,
// prints one summary line, exits 1 on any failure.

#include "selftest.h"

#include <stdarg.h>

static const char *cur;    // "<suite>/<test>" of the running test
static u32 passed, failed;

void t_ok(bool cond, const char *fmt, ...) {
    if (cond) {
        passed++;
        return;
    }
    failed++;
    fprintf(stdout, "FAIL %s: ", cur);
    va_list ap;
    va_start(ap, fmt);
    vfprintf(stdout, fmt, ap);
    va_end(ap);
    fputc('\n', stdout);
}

void t_eq_i64(i64 got, i64 want) {
    t_ok(got == want, "got %lld, want %lld", (long long)got, (long long)want);
}

void t_eq_str(const char *got, const char *want) {
    t_ok(got && want && strcmp(got, want) == 0,
         "got \"%s\", want \"%s\"", got ? got : "(null)", want ? want : "(null)");
}

static Suite (*const ctors[])(void) = {
    util_suite,
    ty_suite,
    diag_suite,
    cli_suite,
    lex_suite,
    parse_suite,
    mod_suite,
    check_suite,
    wasm_suite,
    kernel_suite,
    fmt_suite,
    dump_suite,
    fmtdir_suite,
    emit_suite,
    emit_traits_suite,
    testrun_suite,
    sym_suite,
    pkg_suite,
    lsp_suite,
};

int selftest_main(void) {
    if (!g_ar) g_ar = arena_new();
    for (usize s = 0; s < sizeof ctors / sizeof ctors[0]; s++) {
        Suite su = ctors[s]();
        for (usize i = 0; su.tests[i].fn; i++) {
            char name[256];
            snprintf(name, sizeof name, "%s/%s", su.name, su.tests[i].name);
            cur = name;
            su.tests[i].fn();
        }
    }
    fprintf(stdout, "selftest: %u passed, %u failed\n", passed, failed);
    return failed ? 1 : 0;
}
