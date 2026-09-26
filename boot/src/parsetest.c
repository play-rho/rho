// parsetest.c — parser unit tests: full-grammar positives and a
// diagnostic battery.

#define _POSIX_C_SOURCE 200809L
#include <unistd.h>
#include <fcntl.h>

#include "parse_i.h"
#include "selftest.h"

static jmp_buf g_jb;
static Arena *g_ar;

static Module *parse_text_raw(const char *text) {
  Diag diag = {.ar = g_ar, .errors = 0, .abort = &g_jb};
  Diag *saved = g_diag;
  g_diag = &diag;
  SrcFile *f = arena_zalloc(g_ar, sizeof(SrcFile), 8);
  f->path = "<ptest>";
  f->text = arena_strn(g_ar, text, strlen(text));
  f->len = strlen(text);
  Module *m = NULL;
  if (setjmp(g_jb) == 0) {
    Lexed *lx = lex_file(g_ar, f);
    m = parse_module(g_ar, lx);
  }
  g_diag = saved;
  return m;
}

static Module *must_parse(const char *text) {
  Module *m = parse_text_raw(text);
  if (!m) st_fail(__FILE__, __LINE__, "parse failed: %.60s", text);
  return m;
}

static Decl *decl_at(Module *m, size_t i) {
  if (i >= m->ndecls) {
    st_fail(__FILE__, __LINE__, "decl %zu out of range (%zu decls)", i, m->ndecls);
    static Decl zero;
    return &zero;
  }
  return m->decls[i];
}

// ---------------------------------------------------------- declarations

static void test_parse_fn_forms(void) {
  g_ar = arena_new();
  Module *m = must_parse(
      "fn main() -> i32 { return 0; }\n"
      "fn add(a: i32, b: i32) -> i32 { return a + b; }\n"
      "fn Rect.area(self: *Rect) -> i32 { return self.w; }\n"
      "fn Rect.square(n: i32) -> *Rect { return new Rect { w: n, h: n }; }\n"
      "fn show[T: Show, Eq](x: T, rest: string...) {}\n"
      "pub fn visible() {}\n");
  CHECK_I64((long long)m->ndecls, 6);
  Decl *d0 = decl_at(m, 0);
  CHECK(d0->k == D_FN && d0->name == sym_cstr(g_ar, "main"));
  CHECK(d0->u.fn.ret->k == TN_APP && d0->u.fn.ret->name == sym_cstr(g_ar, "i32"));
  CHECK(d0->u.fn.nparams == 0);
  CHECK(d0->u.fn.body->nstmts == 1);
  CHECK(d0->u.fn.body->stmts[0]->k == S_RETURN);

  Decl *d2 = decl_at(m, 2);
  CHECK(d2->owner == sym_cstr(g_ar, "Rect"));
  CHECK(d2->name == sym_cstr(g_ar, "area"));
  CHECK(d2->u.fn.params[0].name == sym_cstr(g_ar, "self"));

  Decl *d3 = decl_at(m, 3);
  CHECK(d3->owner != NULL && d3->u.fn.params[0].name == sym_cstr(g_ar, "n"));

  Decl *d4 = decl_at(m, 4);
  CHECK_I64((long long)d4->u.fn.ngenerics, 1);
  CHECK(d4->u.fn.generics[0]->name == sym_cstr(g_ar, "T"));
  CHECK_I64((long long)d4->u.fn.generics[0]->nbounds, 2); // Show, Eq
  CHECK(d4->u.fn.variadic);
  CHECK(d4->u.fn.params[1].variadic);

  CHECK(decl_at(m, 5)->is_pub);
}

static void test_parse_generics_bounds(void) {
  g_ar = arena_new();
  // [A, B: Eq] = two params; [T: Show, Eq] = one param, two bounds
  Module *m = must_parse("fn f[A, B: Eq](x: A, y: B) {}\n"
                         "fn g[T: Show, Eq](x: T) {}\n");
  Decl *f = decl_at(m, 0);
  CHECK_I64((long long)f->u.fn.ngenerics, 2);
  CHECK(f->u.fn.generics[1]->nbounds == 1);
  Decl *g = decl_at(m, 1);
  CHECK_I64((long long)g->u.fn.ngenerics, 1);
  CHECK_I64((long long)g->u.fn.generics[0]->nbounds, 2);
}

static void test_parse_aggregates(void) {
  g_ar = arena_new();
  Module *m = must_parse(
      "struct Pt { x: i32, y: i32 }\n"
      "struct Pair[A, B] { a: A, b: B }\n"
      "enum Shape { Unit, Circle(f64), Rect { w: i32, h: i32 } }\n"
      "enum Opt[T] { None, Some(T) }\n"
      "trait Show { fn to_str(self) -> string }\n"
      "impl Show for Pt { fn to_str(self) -> string { return \"pt\"; } }\n");
  Decl *pt = decl_at(m, 0);
  CHECK(pt->k == D_STRUCT && pt->u.str.nfields == 2);
  Decl *pair = decl_at(m, 1);
  CHECK_I64((long long)pair->u.str.ngenerics, 2);
  Decl *shape = decl_at(m, 2);
  CHECK(shape->k == D_ENUM && shape->u.enu.nvariants == 3);
  CHECK(shape->u.enu.variants[0].npayload == 0 && shape->u.enu.variants[0].nfields == 0);
  CHECK(shape->u.enu.variants[1].npayload == 1);
  CHECK(shape->u.enu.variants[2].nfields == 2);
  Decl *tr = decl_at(m, 4);
  CHECK(tr->k == D_TRAIT && tr->u.trait.nsigs == 1);
  Decl *im = decl_at(m, 5);
  CHECK(im->k == D_IMPL && im->u.impl_.nfns == 1);
  CHECK(im->u.impl_.trait == sym_cstr(g_ar, "Show"));
}

static void test_parse_consts_use_test(void) {
  g_ar = arena_new();
  Module *m = must_parse(
      "const N = 4;\n"
      "const M: i64 = 1 << 40;\n"
      "static mut COUNT: i32 = 0;\n"
      "extern abs_i : fn(i32) -> i32;\n"
      "use std.io;\n"
      "use geom.shapes as gs;\n"
      "use geom.{a, b as c};\n"
      "pub use geom.*;\n"
      "test \"it works\" { assert(true, \"ok\"); }\n");
  CHECK_I64((long long)m->ndecls, 9);
  Decl *c0 = decl_at(m, 0);
  CHECK(c0->k == D_CONST && c0->u.const_.ty == NULL);
  Decl *c1 = decl_at(m, 1);
  CHECK(c1->u.const_.ty != NULL && c1->u.const_.init->k == X_BIN);
  CHECK(decl_at(m, 2)->k == D_STATIC);
  CHECK(decl_at(m, 3)->k == D_EXTERN);
  Decl *u0 = decl_at(m, 4);
  CHECK(u0->k == D_USE && u0->u.use_.path.nsegs == 2);
  Decl *u1 = decl_at(m, 5);
  CHECK(u1->u.use_.path.alias == sym_cstr(g_ar, "gs"));
  Decl *u2 = decl_at(m, 6);
  CHECK_I64((long long)u2->u.use_.path.nitems, 2);
  CHECK(u2->u.use_.path.items[1].alias == sym_cstr(g_ar, "c"));
  Decl *u3 = decl_at(m, 7);
  CHECK(u3->is_pub && u3->u.use_.path.star);
  Decl *t = decl_at(m, 8);
  CHECK(t->k == D_TEST && t->u.test_.body != NULL);
}

// ---------------------------------------------------------- statements

static void test_parse_statements(void) {
  g_ar = arena_new();
  Module *m = must_parse(
      "fn flow(x: i32) -> i32 {\n"
      "  let a = 1;\n"
      "  let mut b: i64 = 2;\n"
      "  a = 3;\n"
      "  b += 4;\n"
      "  b <<= 1;\n"
      "  if x > 0 { a = 1; } else if x < 0 { a = 2; } else { a = 3; }\n"
      "  outer: while x < 10 {\n"
      "    loop { break outer; }\n"
      "    continue outer;\n"
      "  }\n"
      "  match x { 0 => { a = 1; }, 1 | 2 => { a = 2; }, _ if a > 0 => { a = 3; }, _ => { a = 4; } }\n"
      "  defer printf(\"bye\\n\");\n"
      "  defer b += 1;\n"
      "  return a;\n"
      "}\n");
  Decl *f = decl_at(m, 0);
  Block *b = f->u.fn.body;
  CHECK_I64((long long)b->nstmts, 11);
  CHECK(b->stmts[0]->k == S_LET && !b->stmts[0]->u.let_.is_mut);
  CHECK(b->stmts[1]->u.let_.is_mut && b->stmts[1]->u.let_.ty != NULL);
  CHECK(b->stmts[2]->k == S_ASSIGN && b->stmts[2]->u.assign.plain);
  CHECK(b->stmts[3]->k == S_ASSIGN && b->stmts[3]->u.assign.op == OP_ADD);
  CHECK(b->stmts[4]->u.assign.op == OP_SHL);
  Stmt *sif = b->stmts[5];
  CHECK(sif->k == S_IF && sif->u.if_.else_if != NULL);
  CHECK(sif->u.if_.else_if->k == S_IF);
  CHECK(sif->u.if_.else_if->u.if_.else_block != NULL);
  Stmt *sw = b->stmts[6];
  CHECK(sw->k == S_WHILE && sw->u.while_.label == sym_cstr(g_ar, "outer"));
  CHECK(sw->u.while_.body->stmts[0]->k == S_LOOP);
  CHECK(sw->u.while_.body->stmts[0]->u.loop_.body->stmts[0]->k == S_BREAK);
  CHECK(sw->u.while_.body->stmts[0]->u.loop_.body->stmts[0]->u.brk.label == sym_cstr(g_ar, "outer"));
  CHECK(sw->u.while_.body->stmts[1]->k == S_CONTINUE);
  Stmt *sm = b->stmts[7];
  CHECK(sm->k == S_MATCH && sm->u.match.narms == 4);
  CHECK_I64((long long)sm->u.match.arms[1].nalts, 2); // 1 | 2
  CHECK(sm->u.match.arms[2].guard != NULL);
  CHECK(sm->u.match.arms[1].body != NULL && sm->u.match.arms[0].body != NULL);
  CHECK(b->stmts[8]->k == S_DEFER && !b->stmts[8]->u.defer_.is_assign);
  CHECK(b->stmts[9]->k == S_DEFER && b->stmts[9]->u.defer_.is_assign);
  CHECK(b->stmts[10]->k == S_RETURN);
}

static void test_parse_tail_expr(void) {
  g_ar = arena_new();
  Module *m = must_parse("fn three() -> i32 { 3 }\n"
                         "fn add(a: i32, b: i32) -> i32 { a + b }\n");
  CHECK(decl_at(m, 0)->u.fn.body->tail != NULL);
  CHECK(decl_at(m, 0)->u.fn.body->tail->k == X_INT);
  CHECK(decl_at(m, 1)->u.fn.body->tail->k == X_BIN);
}

// ---------------------------------------------------------- expressions

static void test_parse_expr_ladder(void) {
  g_ar = arena_new();
  Module *m = must_parse("fn p() -> i32 { return 1 + 2 * 3 << 2 & 7 | 8 ^ 9 < 10 == true && false || true; }\n");
  Decl *f = decl_at(m, 0);
  Expr *e = f->u.fn.body->stmts[0]->u.ret.val;
  // outermost: || ; left is && chain — spot-check shape and precedence
  CHECK(e->k == X_BIN && e->u.bin.op == OP_LOR);
  CHECK(e->u.bin.l->k == X_BIN && e->u.bin.l->u.bin.op == OP_LAND);
  // C-style ladder: | binds looser than ^ which binds looser than
  // comparisons, so the bit-chains live inside the relational operands.
  Expr *bor = e->u.bin.l->u.bin.l; // |.l — wait: land.l is the | chain
  CHECK(bor->k == X_BIN && bor->u.bin.op == OP_OR);
  Expr *bxor = bor->u.bin.r;
  CHECK(bxor->k == X_BIN && bxor->u.bin.op == OP_XOR);
  Expr *eq = bxor->u.bin.r;
  CHECK(eq->k == X_BIN && eq->u.bin.op == OP_EQ);
  Expr *lt = eq->u.bin.l;
  CHECK(lt->k == X_BIN && lt->u.bin.op == OP_LT);
  CHECK(lt->u.bin.l->k == X_INT);
  Expr *band = bor->u.bin.l;
  CHECK(band->k == X_BIN && band->u.bin.op == OP_AND);
  CHECK(band->u.bin.r->k == X_INT);
  Expr *shl = band->u.bin.l;
  CHECK(shl->k == X_BIN && shl->u.bin.op == OP_SHL);
  CHECK(shl->u.bin.r->k == X_INT);
  Expr *add = shl->u.bin.l;
  CHECK(add->k == X_BIN && add->u.bin.op == OP_ADD);
  Expr *mul = add->u.bin.r;
  CHECK(mul->k == X_BIN && mul->u.bin.op == OP_MUL);
  CHECK(mul->u.bin.l->k == X_INT);
}

static void test_parse_expr_forms(void) {
  g_ar = arena_new();
  Module *m = must_parse(
      "fn e() {\n"
      "  let a = x.y.z;\n"
      "  let b = f(1, mut p, Rect(w: 7, h: 3));\n"
      "  let c = xs[i];\n"
      "  let d = xs[1..];\n"
      "  let g = xs[..n];\n"
      "  let h = xs[a..b];\n"
      "  let i = -x;\n"
      "  let j = !b2;\n"
      "  let k = *p;\n"
      "  let l = ~m;\n"
      "  let n2 = 3 as u8;\n"
      "  let o = new Pair[i32, i64] { a: 1, b: 2 };\n"
      "  let q = *new Pt { x: 1, y: 2 };\n"
      "  let r = make([]i32, 10);\n"
      "  let s = [1, 2, 3];\n"
      "  let t = [];\n"
      "  let u = fn(x: i32) -> i32 { return x + 1; };\n"
      "  let v = maybe()?;\n"
      "  let w = if c { 1 } else { 2 };\n"
      "  let y2 = match o { Some(v) => v, None => 0 };\n"
      "  let z = Shape.Circle(1.5);\n"
      "  let a2 = (1 + 2) * 3;\n"
      "}\n");
  Decl *f = decl_at(m, 0);
  Block *b = f->u.fn.body;
  CHECK_I64((long long)b->nstmts, 22);
  CHECK(b->stmts[0]->u.let_.init->k == X_FIELD);
  CHECK(b->stmts[1]->u.let_.init->k == X_CALL);
  Expr *call = b->stmts[1]->u.let_.init;
  CHECK_I64((long long)call->u.call.nargs, 3);
  CHECK(call->u.call.args[1].mut);
  Expr *inner = call->u.call.args[2].val; // Rect(w: 7, h: 3)
  CHECK(inner->k == X_CALL && inner->u.call.nargs == 2);
  CHECK(inner->u.call.args[0].named && inner->u.call.args[0].name == sym_cstr(g_ar, "w"));
  CHECK(b->stmts[2]->u.let_.init->k == X_INDEX);
  CHECK(b->stmts[3]->u.let_.init->k == X_SLICE && b->stmts[3]->u.let_.init->u.slice.lo != NULL);
  CHECK(b->stmts[3]->u.let_.init->u.slice.hi == NULL);
  CHECK(b->stmts[4]->u.let_.init->u.slice.lo == NULL && b->stmts[4]->u.let_.init->u.slice.hi != NULL);
  CHECK(b->stmts[5]->u.let_.init->u.slice.lo != NULL && b->stmts[5]->u.let_.init->u.slice.hi != NULL);
  CHECK(b->stmts[6]->u.let_.init->k == X_UN && b->stmts[6]->u.let_.init->u.un.op == OP_NEG);
  CHECK(b->stmts[7]->u.let_.init->u.un.op == OP_NOT);
  CHECK(b->stmts[8]->u.let_.init->u.un.op == OP_DEREF);
  CHECK(b->stmts[9]->u.let_.init->u.un.op == OP_BNOT);
  CHECK(b->stmts[10]->u.let_.init->k == X_AS);
  CHECK(b->stmts[11]->u.let_.init->k == X_NEW && b->stmts[11]->u.let_.init->u.new_.ty->nargs == 2);
  { Expr *dn = b->stmts[12]->u.let_.init;
  CHECK(dn->k == X_UN && dn->u.un.op == OP_DEREF && dn->u.un.e->k == X_NEW); }
  CHECK(b->stmts[13]->u.let_.init->k == X_MAKE);
  CHECK(b->stmts[13]->u.let_.init->u.make_.elem->k == TN_SLICE);
  CHECK(b->stmts[14]->u.let_.init->k == X_ARRAY && b->stmts[14]->u.let_.init->u.array.nitems == 3);
  CHECK(b->stmts[15]->u.let_.init->u.array.nitems == 0);
  CHECK(b->stmts[16]->u.let_.init->k == X_CLOSURE);
  CHECK(b->stmts[16]->u.let_.init->u.closure.ret != NULL);
  CHECK(b->stmts[17]->u.let_.init->k == X_Q);
  CHECK(b->stmts[18]->u.let_.init->k == X_IF);
  CHECK(b->stmts[18]->u.let_.init->u.if_.els != NULL);
  CHECK(b->stmts[19]->u.let_.init->k == X_MATCH);
  CHECK(b->stmts[20]->u.let_.init->k == X_CALL); // Shape.Circle(1.5)
  CHECK(b->stmts[21]->u.let_.init->k == X_BIN);
}

static void test_parse_types(void) {
  g_ar = arena_new();
  Module *m = must_parse(
      "fn t(a: *Pt, b: ?i32, c: []string, d: fn(i32) -> i32, e: dyn Show, "
      "f: Pair[i32, *Opt], g: [][][]u8, h: *?*u8, i: fn() -> fn() -> i32) -> ?string { return None; }\n");
  Decl *f = decl_at(m, 0);
  Param *ps = f->u.fn.params;
  CHECK_I64((long long)f->u.fn.nparams, 9);
  CHECK(ps[0].ty->k == TN_PTR);
  // ?i32 parses as Option[i32]
  CHECK(ps[1].ty->k == TN_APP && ps[1].ty->name == sym_cstr(g_ar, "Option"));
  CHECK(ps[2].ty->k == TN_SLICE && ps[2].ty->elem->k == TN_APP);
  CHECK(ps[3].ty->k == TN_FN && ps[3].ty->ret != NULL);
  CHECK(ps[4].ty->k == TN_DYN);
  CHECK(ps[5].ty->nargs == 2);
  CHECK(ps[6].ty->k == TN_SLICE && ps[6].ty->elem->k == TN_SLICE);
  CHECK(ps[7].ty->k == TN_PTR && ps[7].ty->elem->k == TN_APP); // *?*u8 = *Option[*u8]
  CHECK(ps[8].ty->ret->ret != NULL);
  CHECK(f->u.fn.ret->name == sym_cstr(g_ar, "Option"));
}

// ---------------------------------------------------------- patterns

static void test_parse_patterns(void) {
  g_ar = arena_new();
  Module *m = must_parse(
      "fn p(o: Option[i32], s: Shape, u: User) {\n"
      "  match o { Some(v) => 0, None => 1 }\n"
      "  match s { Circle(r) => 0, Rect { w, h } => 1, Unit => 2, Shape.Rect { w: 1, h: hh } => 3 }\n"
      "  match u { 3 => 0, 1.5 => 1, true => 2, \"lit\" => 3, x => 4, _ => 5 }\n"
      "}\n");
  Decl *f = decl_at(m, 0);
  Block *b = f->u.fn.body;
  MatchArm *a0 = b->stmts[0]->u.match.arms;
  CHECK(a0[0].alts[0]->k == P_TUPLE && a0[0].alts[0]->u.tuple.nsegs == 1);
  CHECK(a0[0].alts[0]->u.tuple.segs[0] == sym_cstr(g_ar, "Some"));
  CHECK_I64((long long)a0[0].alts[0]->u.tuple.nitems, 1);
  CHECK(a0[1].alts[0]->k == P_BIND);
  MatchArm *a1 = b->stmts[1]->u.match.arms;
  CHECK(a1[0].alts[0]->u.tuple.nsegs == 1);
  CHECK(a1[1].alts[0]->k == P_BRACED && a1[1].alts[0]->u.braced.nfields == 2);
  CHECK(a1[1].alts[0]->u.braced.fields[0].pat == NULL); // bare binder
  CHECK(a1[2].alts[0]->k == P_BIND); // Unit — bare variant, checker resolves
  CHECK(a1[3].alts[0]->u.braced.nsegs == 2); // Shape.Rect { w: 1, h: hh }
  CHECK(a1[3].alts[0]->u.braced.fields[0].pat != NULL); // literal sub-pattern
  MatchArm *a2 = b->stmts[2]->u.match.arms;
  CHECK(a2[0].alts[0]->k == P_LIT && a2[0].alts[0]->u.lit.lit->k == X_INT);
  CHECK(a2[1].alts[0]->u.lit.lit->k == X_FLOAT);
  CHECK(a2[2].alts[0]->u.lit.lit->k == X_BOOL);
  CHECK(a2[3].alts[0]->u.lit.lit->k == X_STRING);
  CHECK(a2[4].alts[0]->k == P_BIND);
  CHECK(a2[5].alts[0]->k == P_WILD);
}

// ---------------------------------------------------------- diagnostics

static bool parse_fails_with(const char *text, const char *needle) {
  g_ar = arena_new();
  fflush(stderr);
  int efd = dup(fileno(stderr));
  char tmpl[] = "/tmp/rhoparXXXXXX";
  int tfd = mkstemp(tmpl);
  if (tfd < 0) return false;
  dup2(tfd, fileno(stderr));
  Module *m = parse_text_raw(text);
  fflush(stderr);
  dup2(efd, fileno(stderr));
  close(efd);
  off_t sz = lseek(tfd, 0, SEEK_END);
  char *buf = malloc((size_t)sz + 1);
  if (sz > 0) pread(tfd, buf, (size_t)sz, 0);
  buf[sz > 0 ? sz : 0] = 0;
  close(tfd);
  unlink(tmpl);
  bool hit = m == NULL && strstr(buf, needle) != NULL;
  if (!hit)
    fprintf(stdout, "\n  [parse diag mismatch] want '%s' in:\n%s\n", needle, buf);
  free(buf);
  return hit;
}

static void test_parse_diag_battery(void) {
  CHECK(parse_fails_with("fn () {}", "function name"));
  CHECK(parse_fails_with("fn f( {}", "parameter name"));
  CHECK(parse_fails_with("fn f(a) {}", "after parameter name"));
  CHECK(parse_fails_with("fn f(a: , ) {}", "type"));
  CHECK(parse_fails_with("struct S { x i32 }", "after field name"));
  CHECK(parse_fails_with("struct S { x: i32", "close struct body"));
  CHECK(parse_fails_with("enum E { A( }", "a type"));
  CHECK(parse_fails_with("fn f() { let x = ; }", "expression"));
  CHECK(parse_fails_with("fn f() { let x = 1 }", "';'"));
  CHECK(parse_fails_with("fn f() { return }", "expression"));
  CHECK(parse_fails_with("fn f() { x + ; }", "expression"));
  CHECK(parse_fails_with("fn f() { match x { 1 2 } }", "'=>'"));
  CHECK(parse_fails_with("fn f() { match x { 1 => } }", "expression"));
  CHECK(parse_fails_with("const N ;", "const declaration"));
  CHECK(parse_fails_with("static N: i32 = 0;", "'static mut'"));
  CHECK(parse_fails_with("use ;", "use path segment"));
  CHECK(parse_fails_with("use a.{}", "empty use brace"));
  CHECK(parse_fails_with("fn f() { let y = if x { 1 }; }", "requires an else"));
  CHECK(parse_fails_with("test name {}", "test name string"));
  CHECK(parse_fails_with("impl Pt { }", "between trait and type"));
  CHECK(parse_fails_with("fn f[]() {}", "empty generics"));
}

REGISTER_TEST(test_parse_fn_forms)
REGISTER_TEST(test_parse_generics_bounds)
REGISTER_TEST(test_parse_aggregates)
REGISTER_TEST(test_parse_consts_use_test)
REGISTER_TEST(test_parse_statements)
REGISTER_TEST(test_parse_tail_expr)
REGISTER_TEST(test_parse_expr_ladder)
REGISTER_TEST(test_parse_expr_forms)
REGISTER_TEST(test_parse_types)
REGISTER_TEST(test_parse_patterns)
REGISTER_TEST(test_parse_diag_battery)
