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
    // W.R14 (spec/formatting.md §3): the braces own their lines —
    // no width ever decides a fold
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

static void braces_always_break(void) {
    // W.R14 (spec/formatting.md §3): a brace is not an opportunity
    // to save a line — the `{` and `}` of every control body own
    // their lines, whatever the width; a body binding a name
    // breaks; no column budget exists. Idempotence still holds.
    const char *src =
        "fn f(x: i32, long_name: i32) -> i32 {\n"
        "  if x > 0 { return 1; }\n"
        "  while x < 3 { x = x + 1; }\n"
        "  loop { x = x - 1; }\n"
        "  if x == 5 {\n"
        "    x = x + 1;\n"
        "    x = x + 2;\n"
        "  }\n"
        "  if long_name > 100000 { x = x + long_name + long_name + 9; }\n"
        "  if x > 1 { if x > 2 { x = 3; } }\n"
        "  return x;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    t_ok(strstr(a, "  if x > 0 {\n    return 1;\n  }\n") != NULL,
         "a short if must break: %s", a);
    t_ok(strstr(a, "  while x < 3 {\n    x = x + 1;\n  }\n") != NULL,
         "a short while must break: %s", a);
    t_ok(strstr(a, "  loop {\n    x = x - 1;\n  }\n") != NULL,
         "a short loop must break: %s", a);
    t_ok(strstr(a, "    x = x + 1;\n") != NULL
         && strstr(a, "    x = x + 2;\n") != NULL,
         "two statements expand as before: %s", a);
    t_ok(strstr(a, "  if long_name > 100000 {\n") != NULL,
         "a wide body breaks with no budget to consult: %s", a);
    t_ok(strstr(a, "  if x > 1 {\n") != NULL,
         "a nested control statement breaks: %s", a);
    // the one-line form is GONE — no fold survives anywhere
    t_ok(strstr(a, "{ return 1; }") == NULL
         && strstr(a, "{ x = x + 1; }") == NULL,
         "no single-line control body may survive: %s", a);
    // idempotence: the broken text is a fixpoint
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) {
        t_eq_str(b, a);
        free(b);
    }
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

// W.0.2.4b: float literals REPLAY their source spelling (the
// exponent letter, the sign, the groupings ride verbatim); the
// 17-digit canonical text remains the runtime/print law only.
// The old row asserted value re-rendering (0.1 printing as its
// 17-digit expansion) — exactly the deletion this law retires
static void float_spelling_preservation(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let a = 0.1;\n"
        "  let b = 1e16;\n"
        "  let c = 1.7976931348623157e308;\n"
        "  let d = 4503599627370496.0;\n"
        "  let e = 1.5e-5;\n"
        "  let f = 1.5E-3;\n"
        "  let g = 1.23e21;\n"
        "  let h = 123.456;\n"
        "  let i = 3.14159;\n"
        "  let j = 5e-324;\n"
        "  let k = 1_0.5;\n"
        "  let m = 0.0;\n"
        "  let n = 2.5E+8;\n"
        "  return 0;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    // every spelling sits at its own fixpoint
    const char *want[] = {
        "0.1", "1e16", "1.7976931348623157e308",
        "4503599627370496.0", "1.5e-5", "1.5E-3", "1.23e21",
        "123.456", "3.14159", "5e-324", "1_0.5", "0.0", "2.5E+8",
    };
    for (usize k = 0; k < sizeof want / sizeof want[0]; k++) {
        char pat[64];
        snprintf(pat, sizeof pat, "= %s;", want[k]);
        t_ok(strstr(a, pat) != NULL,
             "float spelling must ride verbatim: %s", pat + 2);
    }
    free(a);
}

// W.0.2.4b's preservation pins: the annotation the user wrote is
// never deleted, an unannotated let gains nothing, and the
// qualified enum path stays qualified (the bare form stays bare)
static void preservation_pins(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let x: i64 = 4;\n"
        "  let y = 4;\n"
        "  let mut z: usize = 0usize;\n"
        "  match Result.Ok(3) {\n"
        "    Result.Ok(v) => { return v; },\n"
        "    Result.Err(_) => { return 1; },\n"
        "  }\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    t_ok(strstr(a, "let x: i64 = 4;") != NULL,
         "the written annotation must stay");
    t_ok(strstr(a, "let y = 4;") != NULL,
         "the bare let must gain no annotation");
    t_ok(strstr(a, "let mut z: usize = 0usize;") != NULL,
         "the suffix spelling must stay");
    t_ok(strstr(a, "match Result.Ok(3) {") != NULL,
         "the qualified scrutinee path must stay");
    t_ok(strstr(a, "Result.Ok(v) =>") != NULL,
         "the qualified arm path must stay");
    t_ok(strstr(a, "Result.Err(_) =>") != NULL,
         "the qualified variant path must stay");
    free(a);
}

// W.FMT-BASE (spec/formatting.md §4.1): the BASE, the `_` grouping,
// and the width suffix ride verbatim; only the prefix case and the
// hex-digit case canonicalize. The spelling is the literal's own
// source slice, so nothing decimalizes in review.
static void literal_base_law(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let a = 0x1F;\n"
        "  let b = 0Xdead_beef;\n"
        "  let c = 1_000_000;\n"
        "  let d = 0xFFu8;\n"
        "  let e = 0B1010;\n"
        "  let f = 0xff;\n"
        "  let g = 0b1010_1010u16;\n"
        "  let h = -3i64;\n"
        "  return 0;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    const char *want[] = {
        "0x1F", "0xDEAD_BEEF", "1_000_000", "0xFFu8", "0b1010",
        "0xFF", "0b1010_1010u16", "-3i64",
    };
    for (usize k = 0; k < sizeof want / sizeof want[0]; k++) {
        char pat[64];
        snprintf(pat, sizeof pat, "= %s;", want[k]);
        t_ok(strstr(a, pat) != NULL,
             "integer literal must keep its spelling: %s", pat + 2);
    }
    // the two canonicalizations: no uppercase prefix survives, and
    // no lowercase hex digit survives — and never a decimalization
    t_ok(strstr(a, "0X") == NULL, "prefix case must canonicalize");
    t_ok(strstr(a, "0B") == NULL, "prefix case must canonicalize");
    t_ok(strstr(a, "= 31;") == NULL, "base must not decimalize");
    t_ok(strstr(a, "= 3735928559;") == NULL, "base must not decimalize");
    t_ok(strstr(a, "= 255u8;") == NULL, "hex must not decimalize");
    t_ok(strstr(a, "0xdead") == NULL, "hex digits must canonicalize");
    t_ok(strstr(a, "0xff") == NULL, "hex digits must canonicalize");
    // the law is a fixpoint: the canonical text reprints identically
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) t_eq_str(b, a);
    free(a);
    free(b);
}

// W.R19 A1: the closed for-head keeps its `..=` — the printer
// preserves the authored form (a half-open rewrite silently drops
// the final iteration and re-parses as a different program;
// formatting.md §8's authored-form policy). The self twin of this
// row rides battery_selfrun_floor's fmt block.
static void for_head_closed_range(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let mut s = 0;\n"
        "  for i in 0..=4 {\n"
        "    s = s + i;\n"
        "  }\n"
        "  let _ = s;\n"
        "  return 0;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    t_ok(strstr(a, "for i in 0..=4 {") != NULL,
         "closed for-head must keep ..=");
    t_ok(strstr(a, "0..4") == NULL,
         "closed for-head must not print half-open");
    // the authored form is a fixpoint
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) t_eq_str(b, a);
    free(a);
    free(b);
}

// W.R19 A9: the closed slice keeps its authored `..=` — the
// parse's textual +1 desugar used to leak `1 + 1usize` into the
// printed source (a B1 authored-form violation that re-parsed as
// a different program). The self twin rides battery_selfrun_floor.
static void slice_closed_authored(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let a = [1, 2, 3];\n"
        "  let s = a[0..=1];\n"
        "  let t = a[..=2];\n"
        "  let _ = s;\n"
        "  let _ = t;\n"
        "  return 0;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    t_ok(strstr(a, "a[0..=1]") != NULL,
         "closed slice must keep ..= (both bounds)");
    t_ok(strstr(a, "a[..=2]") != NULL,
         "closed open-lo slice must keep ..=");
    t_ok(strstr(a, "1 + 1usize") == NULL,
         "the +1 desugar must not leak into the output");
    // the authored form is a fixpoint
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) t_eq_str(b, a);
    free(a);
    free(b);
}

// W.R19 B1: the authored sugar forms print back from their
// parse-time desugars (formatting.md §8). if let / while let keep
// their authored text (the desugared match/loop is the checker's
// and emitter's input only); a let-else keeps its authored line
// and the splice's folded continuation. The self twin of this row
// rides battery_selfrun_floor's fmt block.
static void let_sugar_authored_forms(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let one: Option[i32] = Option.Some(5);\n"
        "  let none: Option[i32] = Option.None;\n"
        "  let mut s = 0;\n"
        "  if let Option.Some(v) = one {\n"
        "    s = s + v;\n"
        "  } else if let Option.Some(w) = none {\n"
        "    s = s + w;\n"
        "  } else {\n"
        "    s = s + 1;\n"
        "  }\n"
        "  while let Option.Some(x) = one {\n"
        "    s = s + x;\n"
        "  }\n"
        "  let Some(y) = none else {\n"
        "    return 1;\n"
        "  };\n"
        "  s = s + y;\n"
        "  let _ = s;\n"
        "  let r = match s {\n"
        "    0..=9 => 1,\n"
        "    10..=99 if s % 2 == 0 => 2,\n"
        "    _ => 3,\n"
        "  };\n"
        "  let _ = r;\n"
        "  return 0;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    t_ok(strstr(a, "if let Option.Some(v) = one {") != NULL,
         "if let must print authored");
    {
        // exactly one authored `match ` — the range-match row; the
        // three if-let desugars print authored, none as match
        usize nmatch = 0;
        const char *p2 = a;
        while ((p2 = strstr(p2, "match ")) != NULL) {
            nmatch++;
            p2 += 6;
        }
        t_ok(nmatch == 1, "only the authored match prints (got %u)",
             (unsigned)nmatch);
    }
    t_ok(strstr(a, "} else if let Option.Some(w) = none {") != NULL,
         "an else-if-let chain prints authored");
    t_ok(strstr(a, "while let Option.Some(x) = one {") != NULL,
         "while let must print authored");
    t_ok(strstr(a, "loop {") == NULL,
         "the while-let desugar must not print as loop");
    t_ok(strstr(a, "let Some(y) = none else {") != NULL,
         "let-else must print authored");
    t_ok(strstr(a, "s = s + y;") != NULL,
         "the let-else splice keeps its folded continuation");
    t_ok(strstr(a, "__rng") == NULL,
         "no synthetic name reaches the text (§8)");
    t_ok(strstr(a, "0..=9 => 1,") != NULL,
         "a pure range arm prints authored");
    t_ok(strstr(a, "10..=99 if s % 2 == 0 => 2,") != NULL,
         "a range arm's authored if rides beside it");
    // the authored forms are a fixpoint
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) t_eq_str(b, a);
    free(a);
    free(b);
}

// B3 (W.R19): the label sigil, the value-carrying break and the loop
// expression print authored — the sigil keeps its apostrophe, the
// break's value rides beside the label, a loop expression's shape
// re-parses (the fixpoint holds)
static void b3_labels_authored(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let mut i = 0;\n"
        "  let x: i32 = 'outer: loop {\n"
        "    i += 1;\n"
        "    if i == 5 { break 'outer i * 2; }\n"
        "  };\n"
        "  'count: while x > 0 {\n"
        "    if x == 3 { continue 'count; }\n"
        "    break 'count;\n"
        "  }\n"
        "  let _ = i;\n"
        "  return x;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    t_ok(strstr(a, "'outer: loop {") != NULL,
         "the sigil label prints authored");
    t_ok(strstr(a, "break 'outer i * 2;") != NULL,
         "a value-carrying break prints label and value");
    t_ok(strstr(a, "continue 'count;") != NULL,
         "the sigil'd continue prints authored");
    t_ok(strstr(a, "'count: while x > 0 {") != NULL,
         "the sigil'd while prints authored");
    t_ok(strstr(a, "= 'outer: loop {") != NULL,
         "the loop expression prints in its let position");
    t_ok(strstr(a, "<expr>") == NULL,
         "no placeholder reaches the text");
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) t_eq_str(b, a);
    free(a);
    free(b);
}

// W.R19 B2: the postfix optional grammar — the authored sugar
// prints back (the seat rides the minted Option app / the Paren
// primary), the prefix form refuses by name, `([]T)?` keeps its
// grouping (the disambiguator against `[]T?`), and `ptr` is a
// reserved word. The self twin rides battery_selfrun_floor.
static void qmark_postfix_authored(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let a: i32? = Option.None;\n"
        "  let b: i32?? = Option.None;\n"
        "  let c: []i32? = Option.None;\n"
        "  let d: ([]i32)? = Option.None;\n"
        "  let _ = a;\n"
        "  let _ = b;\n"
        "  let _ = c;\n"
        "  let _ = d;\n"
        "  return 0;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    t_ok(strstr(a, "i32? =") != NULL, "the postfix sugar prints back");
    t_ok(strstr(a, "i32?? =") != NULL, "the suffix repeats");
    t_ok(strstr(a, "[]i32? =") != NULL,
         "the ? binds the primary: a slice of optionals");
    t_ok(strstr(a, "([]i32)? =") != NULL,
         "the grouping disambiguates an optional slice");
    t_ok(strstr(a, "?i32") == NULL, "the prefix form never prints");
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) t_eq_str(b, a);
    free(a);
    free(b);
    // the retired prefix refuses by name
    char *pre = fmt_once(
        "fn main() -> i32 {\n  let x: ?i32 = Option.None;\n"
        "  return 0;\n}\n");
    t_ok(pre == NULL, "the prefix ?T refuses");
    // ptr is a reserved word
    char *pt = fmt_once(
        "fn main() -> i32 {\n  let ptr = 5;\n  return 0;\n}\n");
    t_ok(pt == NULL, "ptr is a reserved word");
    // the ptr[T] type former survives the reservation
    char *pt2 = fmt_once(
        "fn f(p: ptr[u8]) -> i32 {\n  return 0;\n}\n"
        "fn main() -> i32 {\n  return f(0);\n}\n");
    t_ok(pt2 != NULL, "ptr[T] still parses (the reserved word is the");
    t_ok(strstr(pt2, "ptr[u8]") != NULL, "  identifier, never the type)");
    free(pt2);
}

static void member_comment_fixpoint(void) {
    // comments (and blank lines) between aggregate members hold
    // their places: fields, enum variants, and trait members all
    // stamp real spans, so the replay never drifts a comment off
    // its member across passes
    const char *src =
        "struct Node {\n"
        "  // one\n"
        "  a: i32,\n"
        "  // two\n"
        "  b: i32,\n"
        "  // three\n"
        "  c: i32,\n"
        "}\n"
        "enum Color {\n"
        "  // red\n"
        "  Red,\n"
        "  // green\n"
        "  Green(u8),\n"
        "}\n"
        "trait Show {\n"
        "  // render\n"
        "  fn s(self) -> string,\n"
        "}\n"
        "fn main() -> i32 { return 0; }\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (!b) {
        free(a);
        return;
    }
    t_eq_str(b, a);
    // each comment sits directly above its member, not the next one
    T_CHECK(strstr(a, "  // one\n  a: i32,") != NULL);
    T_CHECK(strstr(a, "  // two\n  b: i32,") != NULL);
    T_CHECK(strstr(a, "  // three\n  c: i32,") != NULL);
    T_CHECK(strstr(a, "  // red\n  Red,") != NULL);
    T_CHECK(strstr(a, "  // green\n  Green(u8),") != NULL);
    T_CHECK(strstr(a, "  // render\n  fn s(self) -> string,") != NULL);
    free(a);
    free(b);
}

static void if_expr_statement_arms(void) {
    // an if EXPRESSION whose arm blocks carry statements prints in
    // the multi-line form (the inline arm form cannot hold them —
    // it used to print the literal text <expr>, which then failed
    // to re-parse)
    const char *src =
        "fn f(first: u8) -> bool {\n"
        "  let bump = if first > 53 {\n"
        "    true\n"
        "  } else {\n"
        "    let mut i = 1;\n"
        "    while i < 3 {\n"
        "      i = i + 1;\n"
        "    }\n"
        "    false\n"
        "  };\n"
        "  return bump;\n"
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
    t_eq_str(b, a);
    T_CHECK(strstr(a, "<expr>") == NULL);
    T_CHECK(strstr(a, "while i < 3 {") != NULL);
    free(a);
    free(b);
}

// the control-byte escape law: a string VALUE with control bytes
// prints as \xHH escapes — never raw (the cut-5 fixpoint pass put
// a raw 0x7f into battery_elf_dyn; the source file stays
// printable). The named \n\t\r seats and NUL keep their own
// forms; the escaped output is the fixpoint
static void control_byte_law(void) {
    const char *src = "fn f() -> string {\n"
                      "  return \"a\\x01b\\x1fc\\x7fd\\ne\\x00g\\\"h\";\n"
                      "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    // the escaped spelling, exactly (lowercase hex — the two
    // printers' shared law)
    T_CHECK(strstr(a, "\"a\\x01b\\x1fc\\x7fd\\ne\\x00g\\\"h\"") != NULL);
    // no raw control byte rides in the output (1..0x1f minus the
    // named seats, 0x7f)
    for (const char *p = a; *p; p++) {
        unsigned char c = (unsigned char)*p;
        T_CHECK(!(c < 32 && c != '\n' && c != '\t' && c != '\r'));
        T_CHECK(c != 0x7f);
        if (!(c < 32 && c != '\n' && c != '\t' && c != '\r') && c != 0x7f)
            continue;
        free(a);
        return;
    }
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (!b) {
        free(a);
        return;
    }
    t_eq_str(b, a);
    free(a);
    free(b);
}

// W.R15 (spec/formatting.md §3.1): a closure body IS a block — it
// breaks like every other block, at the carrying statement's depth;
// the inline survival is closed. Goldens hand-written at TWO depths
// (depth 2 was mis-indented under the deleted branch: the body at
// a hardcoded depth 1, the closing `}` at column 0).
static void closure_bodies_break(void) {
    const char *src =
        "fn main() -> i32 {\n"
        "  let on = true;\n"
        "  let g = fn() -> i32 { return 7; };\n"
        "  let mix = fn() -> i64 { let m = if on { 1 as i64 } else { 0 as i64 }; return m; };\n"
        "  if g() > 0 {\n"
        "    let deep = fn(x: i32) -> i32 {\n"
        "      return x + 1;\n"
        "    };\n"
        "    return deep(1);\n"
        "  }\n"
        "  return 0;\n"
        "}\n";
    char *a = fmt_once(src);
    T_CHECK(a != NULL);
    if (!a) return;
    const char *want =
        "fn main() -> i32 {\n"
        "  let on = true;\n"
        "  let g = fn() -> i32 {\n"
        "    return 7;\n"
        "  };\n"
        "  let mix = fn() -> i64 {\n"
        "    let m = if on {\n"
        "      1 as i64\n"
        "    } else {\n"
        "      0 as i64\n"
        "    };\n"
        "    return m;\n"
        "  };\n"
        "  if g() > 0 {\n"
        "    let deep = fn(x: i32) -> i32 {\n"
        "      return x + 1;\n"
        "    };\n"
        "    return deep(1);\n"
        "  }\n"
        "  return 0;\n"
        "}\n";
    t_eq_str(a, want);
    // the negative law: no one-line closure body survives, no
    // binding hides inline, and a body may never print shallower
    // than its `let` (the column-0 closing was the old defect)
    t_ok(strstr(a, "i32 { return 7; }") == NULL,
         "a one-line closure body must not survive: %s", a);
    t_ok(strstr(a, "i64 { let ") == NULL,
         "a binding must not hide inside an inline body: %s", a);
    t_ok(strstr(a, "\n};\n") == NULL,
         "a closure closing must sit at its statement's depth: %s", a);
    // idempotence: the broken text is a fixpoint
    char *b = fmt_once(a);
    T_CHECK(b != NULL);
    if (b) {
        t_eq_str(b, a);
        free(b);
    }
    free(a);
}

static void bare_block_control_tail(void) {
    // a statement-position bare block whose trailing statement is a
    // control statement: the while parses as the block's unit-typed
    // TAIL expression, and the closure inline branch (deleted by
    // W.R15; the bare-block path never had one) used to print
    // <expr> for the loop and the output never re-parsed
    const char *src =
        "fn f() -> i32 {\n"
        "  let mut a = 0;\n"
        "  {\n"
        "    let mut i = 0;\n"
        "    while i < 3 {\n"
        "      a = a + i;\n"
        "      i = i + 1;\n"
        "    }\n"
        "  };\n"
        "  return a;\n"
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
    t_eq_str(b, a);
    T_CHECK(strstr(a, "<expr>") == NULL);
    T_CHECK(strstr(a, "while i < 3 {") != NULL);
    // the statement block terminates with `;` — without it the
    // re-parse glues the next statement onto the block expression
    T_CHECK(strstr(a, "  };") != NULL);
    free(a);
    free(b);
}

static Test tests[] = {
    { "fixpoint_law", fixpoint_law },
    { "comment_law", comment_law },
    { "member_comment_fixpoint", member_comment_fixpoint },
    { "if_expr_statement_arms", if_expr_statement_arms },
    { "closure_bodies_break (W.R15)", closure_bodies_break },
    { "bare_block_control_tail", bare_block_control_tail },
    { "canonical_shapes", canonical_shapes },
    { "braces_always_break (W.R14)", braces_always_break },
    { "tail_expression_law", tail_expression_law },
    { "paren_law", paren_law },
    { "float_spelling_preservation", float_spelling_preservation },
    { "preservation_pins", preservation_pins },
    { "literal_base_law (W.FMT-BASE)", literal_base_law },
    { "for_head_closed_range (W.R19 A1)", for_head_closed_range },
    { "slice_closed_authored (W.R19 A9)", slice_closed_authored },
    { "let_sugar_authored_forms (W.R19 B1)", let_sugar_authored_forms },
    { "b3_labels_authored (W.R19 B3)", b3_labels_authored },
    { "qmark_postfix_authored (W.R19 B2)", qmark_postfix_authored },
    { "control_byte_law", control_byte_law },
    { 0, 0 },
};

Suite fmt_suite(void) {
    Suite s = { "fmt", tests };
    return s;
}
