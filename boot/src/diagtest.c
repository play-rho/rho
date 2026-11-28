// diagtest.c — diagnostics rendering and state tests.

#include "selftest.h"
#include "diag.h"

static char cap[2048];

static void setup(void) {
    diag_reset();
    diag_set_sink(cap, sizeof cap);
}

static void err_with_location(void) {
    setup();
    diag_register_file("t.rho", "ab\ncd\nef");
    Span sp = { .file = "t.rho", .off = 4, .len = 1 };   // 'd' — line 2, col 2
    diag_err(sp, "boom %d", 7);
    T_CHECK(strstr(cap, "t.rho:2:2: error: boom 7\n") != NULL);
    t_eq_i64(diag_errors(), 1);
    t_eq_str(cap, "t.rho:2:2: error: boom 7\n");
}

static void err_first_line_first_col(void) {
    setup();
    diag_register_file("t.rho", "ab\ncd");
    Span sp = { .file = "t.rho", .off = 0, .len = 2 };
    diag_err(sp, "start");
    t_eq_str(cap, "t.rho:1:1: error: start\n");
}

static void err_no_location(void) {
    setup();
    diag_err(SPAN_NONE, "synthetic");
    t_eq_str(cap, "rho: error: synthetic\n");
    t_eq_i64(diag_errors(), 1);
}

static void usage_records(void) {
    setup();
    T_CHECK(!diag_usage_hit());
    diag_usage("bad %d", 7);
    T_CHECK(diag_usage_hit());
    T_CHECK(strstr(cap, "rho: bad 7\n") != NULL);
    T_CHECK(diag_errors() == 0);   // a usage refusal is not a compile error
}

static void say_and_reset(void) {
    setup();
    diag_say("plain line");
    T_CHECK(strstr(cap, "plain line\n") != NULL);
    T_CHECK(diag_errors() == 0);
    diag_err(SPAN_NONE, "counted");
    T_CHECK(diag_errors() == 1);
    diag_reset();
    T_CHECK(diag_errors() == 0 && !diag_usage_hit());
}

static void capture_truncates_not_overflows(void) {
    char small[16];
    diag_reset();
    diag_set_sink(small, sizeof small);
    diag_err(SPAN_NONE, "a very long message that cannot possibly fit");
    T_CHECK(strlen(small) < sizeof small);
}

// W.D7a: the advisory channel — rendered like an error, counted
// like a log line: never in diag_errors, never an exit code
static void warn_not_an_error(void) {
    diag_reset();
    static char wcap[512];
    diag_set_sink(wcap, sizeof wcap);
    diag_warn(SPAN_NONE, "string '+=' allocates each append");
    T_CHECK(strstr(wcap, "warning: string '+=' allocates each append") != NULL);
    T_CHECK(diag_errors() == 0);
    // the mute
    diag_set_warnings(false);
    wcap[0] = 0;
    diag_warn(SPAN_NONE, "muted");
    T_CHECK(strlen(wcap) == 0);
    diag_reset();
}

static Test tests[] = {
    { "warn_not_an_error", warn_not_an_error },
    { "err_with_location", err_with_location },
    { "err_first_line_first_col", err_first_line_first_col },
    { "err_no_location", err_no_location },
    { "usage_records", usage_records },
    { "say_and_reset", say_and_reset },
    { "capture_truncates_not_overflows", capture_truncates_not_overflows },
    { 0, 0 },
};

Suite diag_suite(void) {
    Suite s = { "diag", tests };
    return s;
}
