// dumptest.c — the H0.1 dump verbs: --dump-tokens and --dump-types
// are deterministic (byte-identical across runs) and their content
// is pinned over fixed sources; these formats are the byte-parity
// targets the self-hosted compiler must match (H1.2/H1.7).

#include "selftest.h"
#include "parse.h"
#include "mods.h"
#include "check.h"
#include "diag.h"
#include <string.h>

static const char *TOK_SRC =
    "fn main() -> i32 {\n"
    "  let x = 0x10 + 16;\n"
    "  let f = 2.5;\n"
    "  let s = \"a\\\"b\\n\";\n"
    "  return x;\n"
    "}\n";

static void tokens_deterministic(void) {
    diag_reset();
    char *norm = lex_normalize(TOK_SRC);
    T_CHECK(norm != NULL);
    if (!norm) return;
    const char *a = dump_tokens("t.rho", norm);
    const char *b = dump_tokens("t.rho", norm);
    T_CHECK(a != NULL && b != NULL);
    if (!a || !b) return;
    t_eq_str(b, a);
    // bytes-not-spellings: 0x10 and 16 are the same int token
    t_ok(strstr(a, "int 16\n+\nint 16\n") != NULL,
         "0x10 and 16 both print as 16, the + between them");
    t_ok(strstr(a, "float 0x4004000000000000\n") != NULL,
         "2.5 prints its exact bits");
    t_ok(strstr(a, "string 4 a\\\"b\\x0a\n") != NULL,
         "strings escape quotes and newlines");
    t_ok(strstr(a, "\neof\n") != NULL, "the stream ends with eof");
}

static void types_over_fixture(void) {
    diag_reset();
    ModGraph *g = mods_load("tests/lang/qmark_test.rho");
    if (!g->ok) {
        t_ok(false, "fixture must load");
        return;
    }
    const char **names = NULL, **values = NULL;
    if (!check_graph_set(g, names, values, 0)) {
        t_ok(false, "fixture must check");
        return;
    }
    const char *a = dump_types(g);
    const char *b = dump_types(g);
    T_CHECK(a != NULL && b != NULL);
    if (!a || !b) return;
    t_eq_str(b, a);
    t_ok(strstr(a, "module tests/lang/qmark_test.rho\n") != NULL,
         "the module header leads");
    t_ok(strstr(a, "fn widening (step: i32) -> Result[u64, string]\n")
         != NULL, "signatures print resolved");
    t_ok(strstr(a, "  param step: i32\n") != NULL,
         "params print their types");
    t_ok(strstr(a, "  let h: i32\n") != NULL,
         "a ?-let prints the SUCCESS payload type");
}

static void types_escape_test_name(void) {
    // a test name carrying a quote, a backslash, and a control
    // byte dumps ESCAPED (the raw print broke the dump's
    // reparse — session 177's registered edge; self's
    // dump_types_decl_ck twin, byte for byte)
    diag_reset();
    ModGraph *g = mods_load("tests/lang/dump_esc_test.rho");
    if (!g->ok) {
        t_ok(false, "fixture must load");
        return;
    }
    const char **names = NULL, **values = NULL;
    if (!check_graph_set(g, names, values, 0)) {
        t_ok(false, "fixture must check");
        return;
    }
    const char *a = dump_types(g);
    T_CHECK(a != NULL);
    if (!a) return;
    // the value's real quote and 0x1f byte ride \" and \x%02X
    // uppercase escapes (o_string_lit's own law)
    t_ok(strstr(a, "test \"q\\\"uote \\x1F name\"") != NULL,
         "the escaped name must dump escaped: %s", a);
}

static Test tests[] = {
    { "tokens_deterministic", tokens_deterministic },
    { "types_over_fixture", types_over_fixture },
    { "types_escape_test_name", types_escape_test_name },
    { 0, 0 },
};

Suite dump_suite(void) {
    Suite s = { "dump", tests };
    return s;
}
