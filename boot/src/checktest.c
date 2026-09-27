// checktest.c — checker tests: positive programs pass `check`;
// negative programs produce the named diagnostic.

#define _POSIX_C_SOURCE 200809L
#include <unistd.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <stdlib.h>

#include "mods.h"
#include "sem.h"
#include "selftest.h"

static jmp_buf g_jb;
static Arena *g_ar;
static char *g_capture;
static int g_seq = 0;

static char *write_fixture(const char *text) {
  char *path = malloc(64);
  snprintf(path, 64, "/tmp/rhock%d_%d.rho", (int)getpid(), g_seq++);
  FILE *f = fopen(path, "w");
  fputs(text, f);
  fclose(f);
  return path;
}

// runs check with --set overrides; returns captured stderr, sets *ok,
// copies the first refusal (if any) into refusal_out (may be NULL)
static char *run_check_sets(const char *text, const char **set_pairs,
                            size_t nsets, bool *ok, char *refusal_out) {
  char *path = write_fixture(text);
  SetArg *sets = nsets ? malloc(nsets * sizeof(SetArg)) : NULL;
  for (size_t i = 0; i < nsets; i++) {
    const char *eq = strchr(set_pairs[i], '=');
    size_t nlen = (size_t)(eq - set_pairs[i]);
    char *name = malloc(nlen + 1);
    memcpy(name, set_pairs[i], nlen);
    name[nlen] = 0;
    sets[i].name = sym_cstr(NULL, name);
    sets[i].text = eq + 1;
    sets[i].consumed = false;
    free(name);
  }
  fflush(stderr);
  int efd = dup(fileno(stderr));
  char tmpl[] = "/tmp/rhockerrXXXXXX";
  int tfd = mkstemp(tmpl);
  dup2(tfd, fileno(stderr));
  Diag diag = {.ar = g_ar, .errors = 0, .abort = &g_jb};
  Diag *saved = g_diag;
  g_diag = &diag;
  char set_err[256] = {0};
  bool passed = false;
  if (setjmp(g_jb) == 0) {
    g_ar = arena_new();
    ModGraph *g = load_program(g_ar, path);
    check_program(g_ar, g, sets, nsets, set_err);
    passed = diag.errors == 0 && !set_err[0];
  }
  g_diag = saved;
  if (refusal_out) {
    memcpy(refusal_out, set_err, 256);
    refusal_out[255] = 0;
  }
  fflush(stderr);
  dup2(efd, fileno(stderr));
  close(efd);
  off_t sz = lseek(tfd, 0, SEEK_END);
  free(g_capture);
  g_capture = malloc((size_t)sz + 1);
  if (sz > 0) pread(tfd, g_capture, (size_t)sz, 0);
  g_capture[sz > 0 ? sz : 0] = 0;
  close(tfd);
  unlink(tmpl);
  unlink(path);
  free(path);
  free(sets);
  *ok = passed;
  return g_capture;
}

// returns the captured stderr; sets *ok
static char *run_check(const char *text, bool *ok) {
  char *path = write_fixture(text);
  fflush(stderr);
  int efd = dup(fileno(stderr));
  char tmpl[] = "/tmp/rhockerrXXXXXX";
  int tfd = mkstemp(tmpl);
  dup2(tfd, fileno(stderr));
  Diag diag = {.ar = g_ar, .errors = 0, .abort = &g_jb};
  Diag *saved = g_diag;
  g_diag = &diag;
  bool passed = false;
  if (setjmp(g_jb) == 0) {
    g_ar = arena_new();
    ModGraph *g = load_program(g_ar, path);
    check_program(g_ar, g, NULL, 0, NULL);
    passed = diag.errors == 0;
  }
  g_diag = saved;
  fflush(stderr);
  dup2(efd, fileno(stderr));
  close(efd);
  off_t sz = lseek(tfd, 0, SEEK_END);
  free(g_capture);
  g_capture = malloc((size_t)sz + 1);
  if (sz > 0) pread(tfd, g_capture, (size_t)sz, 0);
  g_capture[sz > 0 ? sz : 0] = 0;
  close(tfd);
  unlink(tmpl);
  unlink(path);
  free(path);
  *ok = passed;
  return g_capture;
}

static bool passes(const char *text) {
  bool ok = false;
  run_check(text, &ok);
  if (!ok)
    fprintf(stdout, "\n  [unexpected refusal]\n%s\n", g_capture);
  return ok;
}

static bool refuses(const char *text, const char *needle) {
  bool ok = false;
  char *err = run_check(text, &ok);
  bool hit = !ok && strstr(err, needle) != NULL;
  if (!hit)
    fprintf(stdout, "\n  [check diag mismatch] want '%s' in:\n%s\n", needle,
            err);
  return hit;
}

// ---------------------------------------------------------- positives

static void test_check_scalars(void) {
  CHECK(passes("fn main() -> i32 { return 0; }"));
  CHECK(passes("fn main() -> i32 {\n"
               "  let a = 1;\n"
               "  let b: i64 = 2;\n"
               "  let c = a + 1;\n"
               "  let d = 1.5 + 2.5;\n"
               "  let e = b as i32;\n"
               "  let f = 3 as u8;\n"
               "  let g = true && false;\n"
               "  let h = ~1;\n"
               "  let i = -a;\n"
               "  return c;\n"
               "}\n"));
  CHECK(passes("fn main() -> i32 {\n"
               "  let x: u8 = 255;\n"
               "  let y: i8 = 127;\n"
               "  let z = 2147483647;\n"
               "  return 0;\n"
               "}\n"));
  CHECK(passes("fn main() -> f64 { return 1.5e10; }\n"));
}

static void test_check_control(void) {
  CHECK(passes("fn main() -> i32 {\n"
               "  let mut i = 0;\n"
               "  outer: while i < 10 {\n"
               "    loop {\n"
               "      i += 1;\n"
               "      if i > 5 { break outer; }\n"
               "      continue outer;\n"
               "    }\n"
               "  }\n"
               "  if i > 3 { return 1; } else { return 2; }\n"
               "}\n"));
  CHECK(passes("fn main() -> i32 {\n"
               "  let v = match 3 { 1 => 10, 2 | 3 => 20, n if n > 5 => 30, _ => 40 };\n"
               "  return v;\n"
               "}\n"));
  CHECK(passes("fn main() {\n"
               "  defer printf(\"bye\\n\");\n"
               "  printf(\"hi\\n\");\n"
               "}\n"));
  CHECK(passes("fn three() -> i32 { 3 }\n"
               "fn main() -> i32 { three() + three() }\n"));
}

static void test_check_structs(void) {
  CHECK(passes("struct Pt { x: i32, y: i32 }\n"
               "fn Pt.sum(self: *Pt) -> i32 { return self.x + self.y; }\n"
               "fn main() -> i32 {\n"
               "  let p = new Pt { x: 1, y: 2 };\n"
               "  let q = *new Pt { x: 3, y: 4 };\n"
               "  return p.sum() + q.x;\n"
               "}\n"));
  CHECK(passes("struct Box { name: string, n: i32 }\n"
               "fn main() {\n"
               "  let b = new Box { name: \"x\", n: 1 };\n"
               "  printf(\"{} {}\\n\", b.name, b.n);\n"
               "}\n"));
}

static void test_check_enums_match(void) {
  CHECK(passes("enum Shape { Unit, Circle(f64), Rect { w: i32, h: i32 } }\n"
               "fn area(s: *Shape) -> i32 {\n"
               "  return match *s {\n"
               "    Shape.Unit => 0,\n"
               "    Shape.Circle(r) => r as i32,\n"
               "    Shape.Rect { w, h } => w * h,\n"
               "  };\n"
               "}\n"
               "fn main() -> i32 { return 0; }\n"));
  CHECK(passes("fn main() -> i32 {\n"
               "  let x: ?i32 = Option.Some(5);\n"
               "  return match x { Option.Some(v) => v, Option.None => 0 };\n"
               "}\n"));
}

static void test_check_fns_overloads(void) {
  CHECK(passes("fn show(x: i32) -> i32 { return x; }\n"
               "fn show(s: string) -> i32 { return len(s) as i32; }\n"
               "fn main() -> i32 {\n"
               "  let a = show(1);\n"
               "  let c = show(\"x\");\n"
               "  return a + c;\n"
               "}\n"));
  CHECK(passes("fn twice(f: fn(i32) -> i32, x: i32) -> i32 { return f(f(x)); }\n"
               "fn inc(x: i32) -> i32 { return x + 1; }\n"
               "fn main() -> i32 { return twice(inc, 5); }\n"));
  CHECK(passes("fn main() -> i32 {\n"
               "  let add = fn(a: i32, b: i32) -> i32 { return a + b; };\n"
               "  return add(2, 3);\n"
               "}\n"));
}

static void test_check_consts(void) {
  CHECK(passes("const N = 4;\n"
               "const M: i64 = N * 2;\n"
               "fn main() -> i32 { return N + (M as i32); }\n"));
}

static void test_check_q(void) {
  CHECK(passes("fn find(n: i32) -> ?i32 {\n"
               "  if n > 0 { return Option.Some(n); }\n"
               "  return Option.None;\n"
               "}\n"
               "fn main() -> i32 {\n"
               "  let v = match find(3) { Option.Some(x) => x, Option.None => 0 };\n"
               "  return v;\n"
               "}\n"));
  CHECK(passes("fn parse(s: string) -> Result[i32, string] {\n"
               "  if len(s) > 0 { return Result.Ok(1); }\n"
               "  return Result.Err(\"empty\");\n"
               "}\n"
               "fn take(s: string) -> Result[i32, string] {\n"
               "  let v = parse(s)?;\n"
               "  return Result.Ok(v + 1);\n"
               "}\n"
               "fn main() -> i32 { return 0; }\n"));
}

static void test_check_traits(void) {
  CHECK(passes("struct Pt { x: i32, y: i32 }\n"
               "impl Show for Pt {\n"
               "  fn to_str(self) -> string { return format(\"{}\", self.x); }\n"
               "}\n"
               "fn main() -> string {\n"
               "  let p = *new Pt { x: 1, y: 2 };\n"
               "  return p.to_str();\n"
               "}\n"));
  CHECK(passes("struct V { n: i64 }\n"
               "impl Eq for V {\n"
               "  fn eq(self, other: *Self) -> bool { return self.n == other.n; }\n"
               "}\n"
               "fn main() -> bool {\n"
               "  let a = new V { n: 1 };\n"
               "  let b = new V { n: 1 };\n"
               "  return a == b;\n"
               "}\n"));
  // bare self = the header type exactly as written: value receivers
  // satisfy the operator traits on struct values
  CHECK(passes("struct P { x: i32, y: i32 }\n"
               "impl Eq for P { fn eq(self, other: Self) -> bool {\n"
               "  return self.x == other.x;\n"
               "} }\n"
               "impl Ord for P { fn lt(self, other: Self) -> bool {\n"
               "  return self.x < other.x;\n"
               "} }\n"
               "fn main() -> bool {\n"
               "  let a = *new P { x: 1, y: 2 };\n"
               "  let b = *new P { x: 1, y: 9 };\n"
               "  return a == b && a < b || a >= b;\n"
               "}\n"));
  // impls may target builtin and pointer types (pointer targets
  // register under the pointee; the receiver is the handle)
  CHECK(passes("trait Bump { fn bump(mut self) -> i32 }\n"
               "struct P { x: i32 }\n"
               "impl Bump for *P { fn bump(mut self) -> i32 {\n"
               "  self.x += 1; return self.x;\n"
               "} }\n"
               "fn main() -> i32 {\n"
               "  let mut p = new P { x: 1 };\n"
               "  return p.bump();\n"
               "}\n"));
  CHECK(passes("trait F { fn f(self) -> i32 }\n"
               "impl F for i32 { fn f(self) -> i32 { return self + 1; } }\n"
               "fn main() -> i32 { return (3).f(); }\n"));
  CHECK(refuses("trait B { fn bump(mut self) -> i32 }\n"
                "struct P { x: i32 }\n"
                "impl B for P { fn bump(mut self) -> i32 { return 1; } }\n"
                "fn main() -> i32 { return 0; }\n",
                "'mut self' needs a handle receiver"));
  CHECK(refuses("struct P { x: i32 }\n"
                "impl Ord for P { fn lt(self, other: *Self) -> bool {\n"
                "  return self.x < other.x;\n"
                "} }\n"
                "fn main() -> bool { return *new P { x: 1 } < *new P { x: 2 }; }\n",
                "does not satisfy Ord"));
}

// ------------------------------------------- comptime params (B5.1)

static void test_check_setparams(void) {
  bool ok;
  char refusal[256];
  // dead branches are skipped whole: the dead arms name unknown fns
  CHECK(passes("const FLAG: bool = false;\n"
               "fn main() -> i32 {\n"
               "  if FLAG {\n"
               "    let x: i32 = missing_fn(3);\n"
               "    printf(\"{}\\n\", x);\n"
               "  } else {\n"
               "    printf(\"live\\n\");\n"
               "  }\n"
               "  return 0;\n"
               "}\n"));
  // the override flips the fold: the branch goes live and its
  // unknown name is now a checker error (the proof the override
  // landed in the fold)
  const char *sets1[] = {"FLAG=true"};
  run_check_sets("const FLAG: bool = false;\n"
                 "fn main() -> i32 {\n"
                 "  if FLAG {\n"
                 "    let x: i32 = missing_fn(3);\n"
                 "    return x;\n"
                 "  }\n"
                 "  return 0;\n"
                 "}\n",
                 sets1, 1, &ok, refusal);
  CHECK(!ok);
  // overridden values flow into dependents (M folds from the
  // overridden N)
  const char *sets2[] = {"N=41"};
  char *err = run_check_sets("const N: i32 = 1;\n"
                             "const M: i32 = N + 1;\n"
                             "fn main() -> i32 {\n"
                             "  if M == 42 { printf(\"ok\\n\"); }\n"
                             "  return 0;\n"
                             "}\n",
                             sets2, 1, &ok, refusal);
  CHECK(ok);
  // refusals: unknown name, malformed bool, out of range
  const char *sets3[] = {"NOPE=1"};
  run_check_sets("const N: i32 = 1;\n"
                 "fn main() -> i32 { return 0; }\n",
                 sets3, 1, &ok, refusal);
  CHECK(!ok && strstr(refusal, "unknown name"));
  const char *sets4[] = {"B=1"};
  run_check_sets("const B: bool = false;\n"
                 "fn main() -> i32 { return 0; }\n",
                 sets4, 1, &ok, refusal);
  CHECK(!ok && strstr(refusal, "the bool face"));
  const char *sets5[] = {"A=256"};
  run_check_sets("const A: u8 = 1;\n"
                 "fn main() -> i32 { return 0; }\n",
                 sets5, 1, &ok, refusal);
  CHECK(!ok && strstr(refusal, "out of range for u8"));
  (void)err;
}

// --------------------------------------------- generics (B7.5a)

static void test_check_generics(void) {
  CHECK(passes("fn id[T](v: T) -> T { return v; }\n"
               "fn main() -> i32 { return id(1) + id(2); }\n"));
  CHECK(passes("trait S { fn t(self) -> i32 }\n"
               "impl S for i32 { fn t(self) -> i32 { return 1; } }\n"
               "fn f[T: S](v: T) -> i32 { return v.t(); }\n"
               "fn main() -> i32 { return f(3); }\n"));
  // literals adapt to the inferred variable (300 fits i32)
  CHECK(passes("fn f[T](v: T) -> T { return v; }\n"
               "fn main() -> i32 { return f(300); }\n"));
  CHECK(refuses("fn f[T, U](x: T, y: U) -> i32 { return 0; }\n"
                "fn main() -> i32 { return f(1); }\n",
                "wants 2 arguments"));
  CHECK(refuses("trait Nope { fn z(self) -> i32 }\n"
                "fn f[T: Nope](x: T) -> i32 { return 0; }\n"
                "fn main() -> i32 { return f(1); }\n",
                "does not satisfy 'Nope'"));
  // [A: Show, B] is ONE parameter with bounds Show and B (the bounds
  // grammar swallows to ']') — B used as a trait is the named error
  CHECK(refuses("fn f[A: Show, B](a: A, b: B) -> i32 { return 0; }\n"
                "fn main() -> i32 { return 0; }\n",
                "unknown type 'B'"));
  // printing an unbounded type variable refuses
  CHECK(refuses("fn w[T](v: T) -> string { return format(\"{}\", v); }\n"
                "fn main() -> i32 { return 0; }\n",
                "not printable"));
}

// ---------------------------------------------------------- refusals

static void test_check_refusals_types(void) {
  CHECK(refuses("fn main() -> i32 { return nope; }", "unknown name 'nope'"));
  CHECK(refuses("fn main() -> i32 { let a = 1; let b = a + true; return 0; }",
                "operands differ"));
  CHECK(refuses("fn main() -> i32 { let a: i8 = 300; return 0; }", "does not fit"));
  CHECK(refuses("fn main() -> i32 { let a = 3000000000; return 0; }", "does not fit"));
  CHECK(refuses("fn main() -> f64 { return 1e999; }", "out of range"));
  CHECK(refuses("fn main() -> i32 { let s = \"a\" + 1; return 0; }", "cannot take type string"));
  CHECK(refuses("fn main() -> i32 { let a: bool = 1; return 0; }", "cannot"));
  CHECK(refuses("fn f() -> i32 { return 1.5; } fn main() -> i32 { return 0; }",
                "float literal cannot take type i32"));
  CHECK(refuses("fn main() -> i32 { if 1 { } return 0; }", "cannot take type bool"));
  CHECK(refuses("fn main() -> i32 { return true as i32; }", "bool does not participate"));
}

static void test_check_refusals_mut(void) {
  CHECK(refuses("fn main() -> i32 {\n"
                "  let p = new Pt { x: 1 };\n"
                "  p.x = 2;\n"
                "  return 0;\n"
                "}\n"
                "struct Pt { x: i32 }",
                "not mut"));
  CHECK(refuses("struct Pt { x: i32 }\n"
                "fn main() -> i32 {\n"
                "  let mut i = 0;\n"
                "  let c = fn() -> i32 { return i; };\n"
                "  return 0;\n"
                "}\n",
                "capturing the mut value"));
  CHECK(refuses("fn f(p: *Pt) { p.x = 1; }\n"
                "struct Pt { x: i32 }\n"
                "fn main() -> i32 { return 0; }\n",
                "not mut"));
}

static void test_check_refusals_match(void) {
  CHECK(refuses("enum E { A, B }\n"
                "fn f(e: E) -> i32 { return match e { E.A => 1 }; }\n"
                "fn main() -> i32 { return 0; }",
                "not exhaustive"));
  CHECK(refuses("enum E { A, B }\n"
                "fn f(e: E) -> i32 {\n"
                "  return match e { E.A => 1, x if true => 2 };\n"
                "}\n"
                "fn main() -> i32 { return 0; }",
                "not exhaustive"));
  CHECK(refuses("fn f(n: i32) -> i32 { return match n { 1 => 1 }; }\n"
                "fn main() -> i32 { return 0; }",
                "not exhaustive"));
  CHECK(refuses("enum E { A(i32) }\n"
                "fn f(e: E) -> i32 { return match e { E.A { x } => x }; }\n"
                "fn main() -> i32 { return 0; }",
                "positionally"));
  CHECK(refuses("fn f(n: i32) -> i32 { return match n { 1 | x => 1, _ => 0 }; }\n"
                "fn main() -> i32 { return 0; }",
                "identical name set"));
}

static void test_check_refusals_neverlist(void) {
  CHECK(refuses("fn main() -> bool { return [1, 2] == [1, 2]; }", "never comparable"));
  CHECK(refuses("fn f(a: Result[i32, string], b: Result[i32, string]) -> bool { return a == b; }\n"
                "fn main() -> bool { return false; }",
                "never compare"));
}

static void test_check_refusals_q(void) {
  CHECK(refuses("fn f(o: ?i32) -> i32 { return o?; }\n"
                "fn main() -> i32 { return 0; }",
                "propagates"));
  CHECK(refuses("fn f(o: ?i32) -> ?i32 { let r = Result.Ok(1)?; return o; }\n"
                "fn main() -> i32 { return 0; }",
                "propagates"));
}

static void test_check_refusals_misc(void) {
  CHECK(refuses("fn main() -> i32 { printf(\"{} {}\", 1); return 0; }", "hole"));
  CHECK(refuses("struct S { a: i32 }\n"
                "fn main() -> i32 { let s = new S { b: 1 }; return 0; }",
                "no field 'b'"));
  CHECK(refuses("struct S { a: string }\n"
                "fn main() -> i32 { let s = new S { }; return 0; }",
                "must be initialized"));
  CHECK(refuses("fn main() -> i32 { let x = ; return 0; }", "expression"));
  CHECK(refuses("fn main() -> i32 { let x: i32 = 1; let x = 2; return x; }",
                "already bound"));
}

REGISTER_TEST(test_check_scalars)
REGISTER_TEST(test_check_control)
REGISTER_TEST(test_check_structs)
REGISTER_TEST(test_check_enums_match)
REGISTER_TEST(test_check_fns_overloads)
REGISTER_TEST(test_check_consts)
REGISTER_TEST(test_check_q)
REGISTER_TEST(test_check_traits)
REGISTER_TEST(test_check_setparams)
REGISTER_TEST(test_check_generics)
REGISTER_TEST(test_check_refusals_types)
REGISTER_TEST(test_check_refusals_mut)
REGISTER_TEST(test_check_refusals_match)
REGISTER_TEST(test_check_refusals_neverlist)
REGISTER_TEST(test_check_refusals_q)
REGISTER_TEST(test_check_refusals_misc)
