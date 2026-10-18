// parsetest.c — the parser battery (B2.1 declarations, B2.2
// statements/expressions/patterns, B2.3 stamps). Assertions pin the
// deterministic dump exactly; error cases pin the named diagnostics.

#include "selftest.h"
#include "parse.h"
#include "parse_i.h"   // W.TV6: P + the line-start table under test
#include "diag.h"

static ParsedFile *parse_ok(const char *src) {
    diag_reset();
    char *norm = lex_normalize(src);
    T_CHECK(norm != NULL);
    if (!norm) return NULL;
    diag_register_file("t.rho", norm);
    ParsedFile *pf = parse_file("t.rho", norm);
    t_ok(pf->ok && diag_errors() == 0, "parse failed for:\n%s", src);
    return (pf->ok && diag_errors() == 0) ? pf : NULL;
}

static const char *dump_of(const char *src) {
    ParsedFile *pf = parse_ok(src);
    return pf ? dump_file(pf) : "";
}

static void parse_fail(const char *src, const char *want_sub) {
    static char cap[4096];
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    char *norm = lex_normalize(src);
    T_CHECK(norm != NULL);
    if (!norm) return;
    ParsedFile *pf = parse_file("t.rho", norm);
    t_ok(!pf->ok || diag_errors() > 0, "expected a diagnostic for:\n%s", src);
    t_ok(strstr(cap, want_sub) != NULL,
         "diagnostic missing [%s]; got:\n%s", want_sub, cap);
    diag_reset();
}

// ---- B2.1: declarations ------------------------------------------------------

static void fn_forms(void) {
    t_eq_str(dump_of("fn main() { return; }"),
"file t.rho\n"
"  fn main [] ()\n"
"    block\n"
"      return\n");
    t_eq_str(dump_of("fn f(mut x: i32, rest: string...) -> i32 { return 0; }"),
"file t.rho\n"
"  fn f [] (mut x: i32 rest: string...) -> i32\n"
"    block\n"
"      return\n"
"        int 0\n");
    t_eq_str(dump_of("fn Pt.scale(self, f: f64) { return; }"),
"file t.rho\n"
"  fn Pt.scale [] (self: _bare f: f64)\n"
"    block\n"
"      return\n");
    t_eq_str(dump_of("fn Pt.set(mut self) { return; }"),
"file t.rho\n"
"  fn Pt.set [] (mut self: _bare)\n"
"    block\n"
"      return\n");
    t_eq_str(dump_of("fn Pt.get(self: Option[i32]) -> i32 { return 0; }"),
"file t.rho\n"
"  fn Pt.get [] (self: Option[i32]) -> i32\n"
"    block\n"
"      return\n"
"        int 0\n");
}

static void generics_bounds_grammar(void) {
    // [A, B: Eq] = two parameters
    t_eq_str(dump_of("fn f[A, B: Eq](x: A, y: B) { return; }"),
"file t.rho\n"
"  fn f [A: B: Eq] (x: A y: B)\n"
"    block\n"
"      return\n");
    // [T: Show, Eq] = one parameter, two bounds
    t_eq_str(dump_of("fn g[T: Show, Eq](x: T) { return; }"),
"file t.rho\n"
"  fn g [T: Show Eq] (x: T)\n"
"    block\n"
"      return\n");
    // [A: Show, B] = one parameter with bounds Show and B
    t_eq_str(dump_of("fn h[A: Show, B](x: A) { return; }"),
"file t.rho\n"
"  fn h [A: Show B] (x: A)\n"
"    block\n"
"      return\n");
}

static void aggregate_decls(void) {
    t_eq_str(dump_of(
        "struct Pair[A, B] { a: A, b: B, }\n"
        "enum Shape { Unit, Circle(f64), Rect { w: u32, h: u32 } }\n"
        "trait Show2 { fn to_str(self) -> string, fn d(self) { return; }, }"),
"file t.rho\n"
"  struct Pair [A: B:]\n"
"    field a: A\n"
"    field b: B\n"
"  enum Shape []\n"
"    variant Unit form=0\n"
"    variant Circle form=1 (f64)\n"
"    variant Rect form=2 {w: u32, h: u32}\n"
"  trait Show2\n"
"    fn to_str [] (self: _bare) -> string\n"
"    fn d [] (self: _bare)\n"
"      block\n"
"        return\n");
    t_eq_str(dump_of("impl[T: Eq, Hash] Eq for Vec[T] { fn eq(self, o: Self) -> bool { return true; } }"),
"file t.rho\n"
"  impl [T: Eq Hash] Eq for Vec[T]\n"
"    fn Vec.eq [] (self: _bare o: Self) -> bool\n"
"      block\n"
"        return\n"
"          bool true\n");
}

static void const_static_extern_use(void) {
    t_eq_str(dump_of(
        "const N = 4;\n"
        "const M: i64 = 8;\n"
        "static mut S: u32 = 0;\n"
        "extern putc: fn(u8);\n"
        "use geom.point;\n"
        "use geom.{a, b as c};\n"
        "pub use geom.*;\n"
        "pub use geom.Point as P;\n"
        "test \"demo\" { }"),
"file t.rho\n"
"  const N\n"
"    int 4\n"
"  const M : i64\n"
"    int 8\n"
"  static mut S : u32\n"
"    int 0\n"
"  extern putc : fn(u8)\n"
"  use.geom.point\n"
"  use.geom.a\n"
"  use.geom.b as c\n"
"  use pub.geom.*\n"
"  use pub.geom.Point as P\n"
"  test \"demo\"\n"
"    block\n");
}

// ---- B2.2: statements & expressions ---------------------------------------------

static void precedence(void) {
    t_eq_str(dump_of("fn f() -> i32 { return 1 + 2 * 3; }"),
"file t.rho\n"
"  fn f [] () -> i32\n"
"    block\n"
"      return\n"
"        binary +\n"
"          int 1\n"
"          binary *\n"
"            int 2\n"
"            int 3\n");
    t_eq_str(dump_of("fn f() -> bool { return a || b && c | d ^ e & f == g < h << i + j * k; }"),
"file t.rho\n"
"  fn f [] () -> bool\n"
"    block\n"
"      return\n"
"        binary ||\n"
"          path a\n"
"          binary &&\n"
"            path b\n"
"            binary |\n"
"              path c\n"
"              binary ^\n"
"                path d\n"
"                binary &\n"
"                  path e\n"
"                  binary ==\n"
"                    path f\n"
"                    binary <\n"
"                      path g\n"
"                      binary <<\n"
"                        path h\n"
"                        binary +\n"
"                          path i\n"
"                          binary *\n"
"                            path j\n"
"                            path k\n");
    t_eq_str(dump_of("fn f(x: i32) -> i32 { return -x as u8 as i64; }"),
"file t.rho\n"
"  fn f [] (x: i32) -> i32\n"
"    block\n"
"      return\n"
"        as i64\n"
"          as u8\n"
"            unary -\n"
"              path x\n");
    t_eq_str(dump_of("fn f() -> bool { return !(1 << 2 >= 3) != true; }"),
"file t.rho\n"
"  fn f [] () -> bool\n"
"    block\n"
"      return\n"
"        binary !=\n"
"          unary !\n"
"            binary >=\n"
"              binary <<\n"
"                int 1\n"
"                int 2\n"
"              int 3\n"
"          bool true\n");
}

static void blocks_and_tails(void) {
    t_eq_str(dump_of("fn f() -> i32 { let x = 1; x + 1 }"),
"file t.rho\n"
"  fn f [] () -> i32\n"
"    block\n"
"      let x : _\n"
"        int 1\n"
"      tail\n"
"        binary +\n"
"          path x\n"
"          int 1\n");
    // semicolon discards: unit block
    t_eq_str(dump_of("fn f() { g(); }"),
"file t.rho\n"
"  fn f [] ()\n"
"    block\n"
"      expr;\n"
"        call\n"
"          path g\n");
    // nested block value
    t_eq_str(dump_of("fn f() -> i32 { let x = { 1 + 2 }; return x; }"),
"file t.rho\n"
"  fn f [] () -> i32\n"
"    block\n"
"      let x : _\n"
"        block\n"
"          tail\n"
"            binary +\n"
"              int 1\n"
"              int 2\n"
"      return\n"
"        path x\n");
}

static void if_match_loops(void) {
    t_eq_str(dump_of(
        "fn f(n: i32) -> i32 {\n"
        "  if n == 0 { return 1; } else if n < 0 { return 2; } else { n }\n"
        "}"),
"file t.rho\n"
"  fn f [] (n: i32) -> i32\n"
"    block\n"
"      tail\n"
"        if\n"
"          binary ==\n"
"            path n\n"
"            int 0\n"
"          block\n"
"            return\n"
"              int 1\n"
"          if\n"
"            binary <\n"
"              path n\n"
"              int 0\n"
"            block\n"
"              return\n"
"                int 2\n"
"            block\n"
"              tail\n"
"                path n\n");
    t_eq_str(dump_of(
        "fn f(x: Option[i32]) -> i32 {\n"
        "  return match x { Some(v) => v, None => 0, };\n"
        "}"),
"file t.rho\n"
"  fn f [] (x: Option[i32]) -> i32\n"
"    block\n"
"      return\n"
"        match\n"
"          path x\n"
"          arm\n"
"            pat-variant Some form=1\n"
"              pat-bind v\n"
"            body\n"
"              path v\n"
"          arm\n"
"            pat-bind None\n"
"            body\n"
"              int 0\n");
    t_eq_str(dump_of(
        "fn f() {\n"
        "  outer: loop {\n"
        "    while true { continue outer; }\n"
        "    break outer;\n"
        "  }\n"
        "  defer cleanup();\n"
        "}"),
"file t.rho\n"
"  fn f [] ()\n"
"    block\n"
"      loop label\n"
"        block\n"
"          while\n"
"            bool true\n"
"            block\n"
"              continue outer\n"
"          break outer\n"
"      defer\n"
"        call\n"
"          path cleanup\n");
}

static void patterns_full(void) {
    t_eq_str(dump_of(
        "fn f(s: Shape) -> i32 {\n"
        "  return match s {\n"
        "    Shape.Unit | _ if g => 0,\n"
        "    Shape.Circle(r) => r as i32,\n"
        "    Rect { w, h } => w,\n"
        "    Pt { x: 1, y: b } => b,\n"
        "  };\n"
        "}"),
"file t.rho\n"
"  fn f [] (s: Shape) -> i32\n"
"    block\n"
"      return\n"
"        match\n"
"          path s\n"
"          arm\n"
"            pat-or\n"
"              pat-variant Shape.Unit form=0\n"
"              pat-wild\n"
"            guard\n"
"              path g\n"
"            body\n"
"              int 0\n"
"          arm\n"
"            pat-variant Shape.Circle form=1\n"
"              pat-bind r\n"
"            body\n"
"              as i32\n"
"                path r\n"
"          arm\n"
"            pat-variant Rect form=2 :w :h\n"
"            body\n"
"              path w\n"
"          arm\n"
"            pat-struct Pt\n"
"              field x\n"
"                pat-lit\n"
"                  int 1\n"
"              field y\n"
"                pat-bind b\n"
"            body\n"
"              path b\n");
}

static void expr_misc(void) {
    t_eq_str(dump_of(
        "fn f(p: Pt, s: string, w: []u8) {\n"
        "  let a = p.x;\n"
        "  let b = s[0];\n"
        "  let c = s[1..];\n"
        "  let d = s[..2];\n"
        "  let e = w[i?];\n"
        "  let g = Pt { x: 1, y: 2, };\n"
        "  let h = Pair[i32, string] { a: 1, b: \"s\", };\n"
        "  let k = make([]i32, n);\n"
        "  let m = make([]Pt, n, p);\n"
        "  let q = [1, 2, 3];\n"
        "  let v = weak.from(p);\n"
        "  let z = fn(x: i32) -> i32 { x };\n"
        "  let u = fn() { };\n"
        "  x += 1;\n"
        "  p.y <<= 2;\n"
        "  w[0] = 3;\n"
        "  panic(\"boom\");\n"
        "  Shape.Circle(1.0);\n"
        "  Rect(w: 1, h: 2);\n"
        "}"),
"file t.rho\n"
"  fn f [] (p: Pt s: string w: []u8)\n"
"    block\n"
"      let a : _\n"
"        field x\n"
"          path p\n"
"      let b : _\n"
"        index\n"
"          path s\n"
"          int 0\n"
"      let c : _\n"
"        slice\n"
"          path s\n"
"          int 1\n"
"          hi-open\n"
"      let d : _\n"
"        slice\n"
"          path s\n"
"          lo-open\n"
"          int 2\n"
"      let e : _\n"
"        index\n"
"          path w\n"
"          q\n"
"            path i\n"
"      let g : _\n"
"        struct-lit Pt\n"
"          field x\n"
"            int 1\n"
"          field y\n"
"            int 2\n"
"      let h : _\n"
"        struct-lit Pair [i32, string]\n"
"          field a\n"
"            int 1\n"
"          field b\n"
"            string \"s\"\n"
"      let k : _\n"
"        make []i32\n"
"          path n\n"
"      let m : _\n"
"        make []Pt\n"
"          path n\n"
"          path p\n"
"      let q : _\n"
"        slice-lit\n"
"          int 1\n"
"          int 2\n"
"          int 3\n"
"      let v : _\n"
"        weak.from\n"
"          path p\n"
"      let z : _\n"
"        closure (x: i32) -> i32\n"
"          block\n"
"            tail\n"
"              path x\n"
"      let u : _\n"
"        closure ()\n"
"          block\n"
"      assign +=\n"
"        path x\n"
"        int 1\n"
"      assign <<=\n"
"        field y\n"
"          path p\n"
"        int 2\n"
"      assign =\n"
"        index\n"
"          path w\n"
"          int 0\n"
"        int 3\n"
"      expr;\n"
"        panic\n"
"          string \"boom\"\n"
"      expr;\n"
"        method Circle\n"
"          path Shape\n"
"          arg\n"
"            float 1\n"
"      expr;\n"
"        call\n"
"          path Rect\n"
"          arg w=\n"
"            int 1\n"
"          arg h=\n"
"            int 2\n");
}

static void assign_ops(void) {
    t_eq_str(dump_of("fn f() { x = 1; x += 1; x -= 1; x *= 1; x /= 1; x %= 1; x &= 1; x |= 1; x ^= 1; x <<= 1; x >>= 1; }"),
"file t.rho\n"
"  fn f [] ()\n"
"    block\n"
"      assign =\n"
"        path x\n"
"        int 1\n"
"      assign +=\n"
"        path x\n"
"        int 1\n"
"      assign -=\n"
"        path x\n"
"        int 1\n"
"      assign *=\n"
"        path x\n"
"        int 1\n"
"      assign /=\n"
"        path x\n"
"        int 1\n"
"      assign %=\n"
"        path x\n"
"        int 1\n"
"      assign &=\n"
"        path x\n"
"        int 1\n"
"      assign |=\n"
"        path x\n"
"        int 1\n"
"      assign ^=\n"
"        path x\n"
"        int 1\n"
"      assign <<=\n"
"        path x\n"
"        int 1\n"
"      assign >>=\n"
"        path x\n"
"        int 1\n");
}

// ---- B2.3: stamps ----------------------------------------------------------------

static void end_line_stamps(void) {
    ParsedFile *pf = parse_ok("fn f() {\n  let x = 1;\n}\nstruct P { a: u32 }\n");
    T_CHECK(pf->decls[0]->end_line == 3);
    T_CHECK(pf->decls[1]->end_line == 4);
    Node *let_stmt = pf->decls[0]->u.fn.body->u.block.stmts[0];
    T_CHECK(let_stmt->end_line == 2);
    T_CHECK(pf->comments == NULL || ALEN(pf->comments) == 0);
}

static void comment_side_table_rides(void) {
    ParsedFile *pf = parse_ok("// header\nfn f() {\n  // inner\n  let x = 1; // trailing\n}\n");
    t_eq_i64((i64)ALEN(pf->comments), 3);
    t_eq_i64((i64)pf->comments[0].line, 1);
    t_eq_i64((i64)pf->comments[1].line, 3);
    t_eq_i64((i64)pf->comments[2].line, 4);
}

// W.TV6: the line-start table's own edges — the binary search
// must answer exactly what the old per-stamp newline count did,
// at every boundary the two could part ways: an offset ON a
// newline, the first byte of a line, the last byte, one past the
// end (an EOF token's span), and far past it, over the empty
// text and a file with no trailing newline
static void line_table_edges(void) {
    P p;
    memset(&p, 0, sizeof p);
    p_build_lines(&p, "");
    t_eq_i64((i64)p.nlines, 1);
    t_eq_i64((i64)p_line_of(&p, 0), 1);
    t_eq_i64((i64)p_line_of(&p, 999), 1);

    memset(&p, 0, sizeof p);
    p_build_lines(&p, "a\nbb\nccc");
    t_eq_i64((i64)p.nlines, 3);
    t_eq_i64((i64)p_line_of(&p, 0), 1);   // 'a'
    t_eq_i64((i64)p_line_of(&p, 1), 1);   // the '\n' itself
    t_eq_i64((i64)p_line_of(&p, 2), 2);   // line 2's first byte
    t_eq_i64((i64)p_line_of(&p, 4), 2);   // line 2's '\n'
    t_eq_i64((i64)p_line_of(&p, 5), 3);   // line 3 starts
    t_eq_i64((i64)p_line_of(&p, 7), 3);   // the last byte
    t_eq_i64((i64)p_line_of(&p, 8), 3);   // one past the end
    t_eq_i64((i64)p_line_of(&p, 99999), 3);
}

// ---- the error battery -------------------------------------------------------------

static void parse_errors(void) {
    parse_fail("fn f(x: i32,) { }", "trailing comma in parameter list");
    parse_fail("fn f() { g(1,); }", "trailing comma in call arguments");
    parse_fail("fn f() { let x = [1,]; }", "trailing comma in slice literal");
    parse_fail("fn f() { null; }", "'null' never parses");
    parse_fail("fn f() { bad: x = 1; }", "a label may only prefix 'while', 'loop', or 'for'");
    parse_fail("fn f(c: bool, p: Pt) { if c == p { x: 1 } { } }",
               "must be parenthesized");
    parse_fail("fn f(x: i32) { let y: = x; }", "expected a type");
    parse_fail("fn f() { return }", "expected ';' after return");
    parse_fail("fn f() { x + ; }", "expected an expression");
    // a binary operator with NO left operand must refuse by name,
    // never crash the parser (the folding levels used to deref the
    // NULL left side)
    parse_fail("fn f() { * 2; }", "expected an expression");
    parse_fail("fn f() { return ; && true; }", "expected an expression");
    parse_fail("pub impl Eq for X { }", "'pub' does not apply to impl");
    parse_fail("use a..b;", "expected ';' after use");
}

static Test tests[] = {
    { "fn_forms", fn_forms },
    { "generics_bounds_grammar", generics_bounds_grammar },
    { "aggregate_decls", aggregate_decls },
    { "const_static_extern_use", const_static_extern_use },
    { "precedence", precedence },
    { "blocks_and_tails", blocks_and_tails },
    { "if_match_loops", if_match_loops },
    { "patterns_full", patterns_full },
    { "expr_misc", expr_misc },
    { "assign_ops", assign_ops },
    { "end_line_stamps", end_line_stamps },
    { "comment_side_table_rides", comment_side_table_rides },
    { "line_table_edges", line_table_edges },
    { "parse_errors", parse_errors },
    { 0, 0 },
};

Suite parse_suite(void) {
    Suite s = { "parse", tests };
    return s;
}
