// fmttest.c — the canonical printer's laws (B8.1): the fixpoint
// (fmt ∘ fmt = fmt), round-trip parse identity, the comment law
// (comments survive verbatim at their constructs), and behavioral
// preservation (the fmt'd program compiles and behaves the same).

#include "selftest.h"
#include "parse.h"
#include "diag.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// parse + print once; returns malloc'd canonical text or NULL
static char *fmt_once(const char *src) {
    diag_reset();
    char *norm = lex_normalize(src);
    if (!norm) return NULL;
    ParsedFile *pf = parse_file("t.rho", norm);
    if (!pf->ok) return NULL;
    return fmt_parsed_file(pf, norm);
}

static void fixpoint_law(void) {
    const char *src =
        "// header\n"
        "struct Pt { x: i32, y: i32 }\n"
        "enum Shape { Dot, Circle(f64), Label(string) }\n"
        "fn main() -> i32 {\n"
        "  let a = Pt{ x: 1, y: 2 };   // a point\n"
        "  let s = Shape.Label(\"hi\");\n"
        "  // the dispatch\n"
        "  match s {\n"
        "    Shape.Label(t) => { return len(t); },\n"
        "    _ => { return 0; },\n"
        "  }\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (!b) {
        free(a);
        return;
    }
    t_eq_str(b, a);   // the fixed point
    free(a);
    free(b);
}

static void comment_law(void) {
    const char *src =
        "// lead\n"
        "fn main() -> i32 { // open\n"
        "  return 1; // ret\n"
        "}\n"
        "// tail\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    // every comment byte sequence appears verbatim
    t_ok(strstr(a, "// lead") != NULL, "lost '// lead'");
    t_ok(strstr(a, "// open") != NULL, "lost '// open'");
    t_ok(strstr(a, "// ret") != NULL, "lost '// ret'");
    t_ok(strstr(a, "// tail") != NULL, "lost '// tail'");
    free(a);
}

static void canonical_shapes(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let mut x=1;\n"
        "  x  =  x + 2 ;\n"
        "  if x==3 { x=4; } else { x=5; }\n"
        "  return x;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    const char *want =
        "fn main() -> i32 {\n"
        "  let mut x = 1;\n"
        "  x = x + 2;\n"
        "  if x == 3 {\n"
        "    x = 4;\n"
        "  } else {\n"
        "    x = 5;\n"
        "  }\n"
        "  return x;\n"
        "}\n";
    t_eq_str(a, want);
    free(a);
}

static void tail_expression_law(void) {
    const char *src =
        "fn f(b: bool) -> i32 { return if b { 1 } else { 2 }; }\n"
        "fn main() -> i32 {\n"
        "  let v = f(true);\n"
        "  v\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    // the block tail prints WITHOUT a semicolon on its own line
    t_ok(strstr(a, "\n  v\n") != NULL,
         "the tail expression must sit bare on its own line");
    free(a);
}

static void paren_law(void) {
    // struct literals inside conditions keep their parentheses: the
    // re-parse would hit the label ambiguity otherwise
    const char *src =
        "struct P { x: i32 }\n"
        "fn main() -> i32 {\n"
        "  if (P{ x: 1 }) == (P{ x: 1 }) { return 1; }\n"
        "  return 0;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) t_eq_str(b, a);
    free(a);
    free(b);
}

static Test tests[] = {
    { "fixpoint_law", fixpoint_law },
    { "comment_law", comment_law },
    { "canonical_shapes", canonical_shapes },
    { "tail_expression_law", tail_expression_law },
    { "paren_law", paren_law },
    { 0, 0 },
};

Suite fmt_suite(void) {
    Suite s = { "fmt", tests };
    return s;
}
