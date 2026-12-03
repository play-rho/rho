// checktest.c — the checker battery. B4.1: the symbol layer —
// prelude identity, tables, resolution ladder, method candidates.

#define _DEFAULT_SOURCE   // mkdtemp: hidden on strict-C11 musl
#include "selftest.h"
#include "check.h"
#include "check_i.h"
#include "mods.h"
#include "diag.h"

#include <unistd.h>
#include <stdio.h>
#include <stdlib.h>

static char tree[128];

static void wf(const char *rel, const char *content) {
    char path[256];
    snprintf(path, sizeof path, "%s/%s", tree, rel);
    char cmd[300];
    snprintf(cmd, sizeof cmd, "mkdir -p $(dirname %s)", path);
    system(cmd);
    FILE *f = fopen(path, "w");
    T_CHECK(f != NULL);
    if (f) {
        fputs(content, f);
        fclose(f);
    }
}

static Sym *syms1(Sym a) { Sym *v = NULL; APUSH(v, a); return v; }
static Sym *syms2(Sym a, Sym b) { Sym *v = NULL; APUSH(v, a); APUSH(v, b); return v; }

static Ck *build_inner(const char *name, const char *main_src) {
    snprintf(tree, sizeof tree, "/tmp/rho-checktest-%s", name);
    char cmd[1024];
    snprintf(cmd, sizeof cmd, "rm -rf %s && mkdir -p %s", tree, tree);
    system(cmd);
    wf("main.rho", main_src);
    ModGraph *g = mods_load(arena_sprintf(g_ar, "%s/main.rho", tree));
    if (!g->ok) return NULL;
    if (!check_graph(g)) return NULL;
    return g_ck;
}

static void expect_fail(const char *name, const char *main_src,
                        const char *want) {
    static char cap[4096];
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    Ck *ck = build_inner(name, main_src);
    (void)ck;
    t_ok(diag_errors() > 0, "expected a diagnostic for %s", main_src);
    t_ok(strstr(cap, want) != NULL, "missing [%s] in:\n%s", want, cap);
    diag_reset();
}

// W.R19 C1: the acceptance twin — the source compiles clean (the
// widened seats' positive pins)
static void expect_ok(const char *name, const char *main_src) {
    diag_reset();
    diag_set_sink(NULL, 0);
    Ck *ck = build_inner(name, main_src);
    t_ok(ck != NULL && ck->ok, "expected %s to compile, got a refusal",
         name);
    diag_reset();
}

// ---- B4.1: symbols ----------------------------------------------------------------

static void prelude_identity(void) {
    Ck *ck = build_inner("prelude", "fn main() { return; }\n");
    if (!ck) return;
    T_CHECK(ck->prelude != NULL);
    T_CHECK(ck->pre != NULL);
    TypeSym *opt = map_get(ck->pre->types, "Option");
    TypeSym *res = map_get(ck->pre->types, "Result");
    TypeSym *eq = map_get(ck->pre->types, "Eq");
    TypeSym *sh = map_get(ck->pre->types, "Show");
    T_CHECK(opt && opt->decl->kind == ND_ENUM);
    T_CHECK(res && res->decl->kind == ND_ENUM);
    T_CHECK(eq && eq->decl->kind == ND_TRAIT);
    T_CHECK(sh && sh->decl->kind == ND_TRAIT);
    // the prelude's own types resolve from user modules
    Module *root = ck->g->root;
    T_CHECK(ck_lookup_type(ck, root, intern("Option")) == opt);
    T_CHECK(ck_lookup_type(ck, root, intern("Hash")) != NULL);
}

static void duplicate_type_refused(void) {
    expect_fail("dup", "struct S { a: u32 }\nenum S { A }\nfn main() { return; }\n",
                "'S' is declared twice");
}

static void method_candidates_native(void) {
    Ck *ck = build_inner("meth",
        "struct S { a: u32 }\n"
        "fn S.get(self) -> u32 { return self.a; }\n"
        "fn S.set(mut self, v: u32) { self.a = v; }\n"
        "fn get() -> u32 { return 0; }\n"
        "fn main() { return; }\n");
    if (!ck) return;
    usize n = 0;
    Overload *cands = ck_method_candidates(ck, ck->g->root, intern("S"),
                                           intern("get"), &n);
    t_eq_i64((i64)n, 1);   // the free fn get() is not a candidate
    T_CHECK(cands && cands[0].fn->u.fn.params[0].ty == NULL);   // bare self

    cands = ck_method_candidates(ck, ck->g->root, intern("S"), intern("set"), &n);
    t_eq_i64((i64)n, 1);
    T_CHECK(cands && cands[0].fn->u.fn.params[0].is_mut);
}

static void method_candidates_extension_scoped(void) {
    // extension methods participate only through the use closure
    snprintf(tree, sizeof tree, "/tmp/rho-checktest-ext");
    char cmd[1024];
    snprintf(cmd, sizeof cmd, "rm -rf %s && mkdir -p %s", tree, tree);
    system(cmd);
    wf("main.rho", "use ext;\nstruct S { a: u32 }\nfn main() { return; }\n");
    wf("ext.rho", "pub fn S.ext(self) -> u32 { return 1; }\n");
    diag_reset();
    ModGraph *g = mods_load(arena_sprintf(g_ar, "%s/main.rho", tree));
    T_CHECK(g->ok);
    bool ok = check_graph(g);
    T_CHECK(ok);
    Ck *ck = g_ck;
    usize n = 0;
    ck_method_candidates(ck, g->root, intern("S"), intern("ext"), &n);
    t_eq_i64((i64)n, 1);   // ext is in the use closure

    // without the use: zero candidates
    wf("main.rho", "struct S { a: u32 }\nfn main() { return; }\n");
    wf("ext.rho", "pub fn S.ext(self) -> u32 { return 1; }\n");
    diag_reset();
    g = mods_load(arena_sprintf(g_ar, "%s/main.rho", tree));
    T_CHECK(g->ok);
    T_CHECK(check_graph(g));
    ck = g_ck;
    ck_method_candidates(ck, g->root, intern("S"), intern("ext"), &n);
    t_eq_i64((i64)n, 0);
}

static void resolution_ladder(void) {
    // module items resolve; root consts visible from other modules
    snprintf(tree, sizeof tree, "/tmp/rho-checktest-ladder");
    char cmd[1024];
    snprintf(cmd, sizeof cmd, "rm -rf %s && mkdir -p %s", tree, tree);
    system(cmd);
    wf("main.rho", "use side;\nconst TOP: i32 = 7;\nfn main() { return; }\n");
    wf("side.rho", "pub const SIDE: i32 = 8;\npub fn sf() -> i32 { return 9; }\n");
    diag_reset();
    ModGraph *g = mods_load(arena_sprintf(g_ar, "%s/main.rho", tree));
    T_CHECK(g->ok && check_graph(g));
    Ck *ck = g_ck;
    Module *side = map_get(g->by_path, arena_sprintf(g_ar, "%s/side.rho", tree));
    T_CHECK(side != NULL);
    Sem *s = ck_resolve_path(ck, side, syms1(intern("TOP")));
    T_CHECK(s && s->item && s->item->kind == ND_CONST);   // root const, prelude status
    T_CHECK(s && s->ty && s->ty->kind == TY_I32);
    s = ck_resolve_path(ck, g->root, syms1(intern("SIDE")));
    T_CHECK(s == NULL);   // side's consts need use — not global
    Binding *b = map_get(g->root->imports, "side");
    T_CHECK(b && b->kind == BIND_MODULE);
    s = ck_resolve_path(ck, g->root, syms2(intern("side"), intern("sf")));
    T_CHECK(s && s->fn && s->fn->kind == ND_FN);
    T_CHECK(s->ty && s->ty->kind == TY_FN);
    // prelude functions resolve from anywhere
    s = ck_resolve_path(ck, side, syms1(intern("assert")));
    T_CHECK(s && s->fn && s->home == ck->prelude);
}

static void overloads_share_name(void) {
    Ck *ck = build_inner("ovl",
        "fn f(x: i32) -> i32 { return x; }\n"
        "fn f(x: string) -> string { return x; }\n"
        "fn main() { return; }\n");
    if (!ck) return;
    ModSyms *ms = ck_syms_of(ck, ck->g->root);
    FnSym *fs = map_get(ms->fns, "f");
    T_CHECK(fs && ALEN(fs->overs) == 2);
}


// ---- B4.2: the type law battery -----------------------------------------------

static void literal_fit(void) {
    Ck *ck = build_inner("fit",
        "fn main() {\n"
        "  let a: i8 = 100;\n"
        "  let b: i8 = -128;\n"
        "  let c: u8 = 255;\n"
        "  let d = 5;\n"
        "  let e = 1.5;\n"
        "  let f: f32 = 1.5;\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("fit-bad", "fn main() { let a: i8 = 200; return; }\n",
                "does not fit 'i8'");
    expect_fail("fit-min", "fn main() { let a: i8 = -129; return; }\n",
                "does not fit 'i8'");
    expect_fail("fit-u8", "fn main() { let a: u8 = 256; return; }\n",
                "does not fit 'u8'");
    expect_fail("fit-f32", "fn main() { let a: f32 = 1e40; return; }\n",
                "out of range for 'f32'");
}

static void same_type_law(void) {
    expect_fail("mixed", "fn main() { let x = 1 + 2.5; return; }\n",
                "both sides the same type");
    // the literal adapts to the determined other side (consumer law)
    Ck *ck = build_inner("sametypes",
        "fn main() { let x: i64 = 1; let y = x + 1; return; }\n");
    T_CHECK(ck != NULL);
}

static void as_matrix(void) {
    Ck *ck = build_inner("asok",
        "fn main() { let a = 1 as f64; let b = 1.5 as i32; let c = 7 as u8; return; }\n");
    T_CHECK(ck != NULL);
    expect_fail("as-str", "fn main() { let a = \"s\" as i32; return; }\n",
                "'as' cannot convert");
    expect_fail("as-bool", "fn main() { let a = true as i32; return; }\n",
                "'as' cannot convert");
}

static void eq_law(void) {
    Ck *ck = build_inner("eqok",
        "struct Pt { x: i32, y: i32 }\n"
        "fn main() { let a = Pt { x: 1, y: 2 }; let b = Pt { x: 1, y: 2 };\n"
        "  if a == b { return; } return; }\n");
    T_CHECK(ck != NULL);
    expect_fail("eq-slice-slot",
        "struct Bad { s: []i32 }\n"
        "fn main() { let a = Bad { s: [1] }; if a == a { return; } return; }\n",
                "never-comparable slot");
    expect_fail("eq-slices",
        "fn main() { if [1] == [1] { return; } return; }\n",
                "slices are never comparable");
    expect_fail("eq-order-slice",
        "fn main() { if [1] < [1] { return; } return; }\n",
                "requires impl Ord");
    expect_fail("eq-order-bool",
        "fn main() { if true < false { return; } return; }\n",
                "bools are not ordered");
    // B7.5: an Option instance's args are its payload graph — a
    // disabling arg disables the aggregate's default (the old law
    // let Option[[]T] compare raw pair lanes)
    expect_fail("eq-option-slice-arg",
        "fn f(o: Option[[]i32]) { if o == o { return; } return; }\n"
        "fn main() { return; }\n",
                "never-comparable payload");
    expect_fail("eq-option-fn-arg",
        "fn f(o: Option[fn() -> i32]) { if o == o { return; } return; }\n"
        "fn main() { return; }\n",
                "never-comparable payload");
    // B7.5: the hash law — locked types, disabling slots, and the
    // impl-Eq retire law
    expect_fail("hash-slice",
        "fn f(s: []i32) { let h = s.hash(); return; }\n"
        "fn main() { return; }\n",
                "slices are never hashable");
    expect_fail("hash-fn",
        "fn f(g: fn() -> i32) { let h = g.hash(); return; }\n"
        "fn main() { return; }\n",
                "fn types are never hashable");
    expect_fail("hash-weak",
        "fn f(w: weak[i32]) { let h = w.hash(); return; }\n"
        "fn main() { return; }\n",
                "weak views are never hashable");
    expect_fail("hash-option-slice",
        "fn f(o: Option[[]i32]) { let h = o.hash(); return; }\n"
        "fn main() { return; }\n",
                "never-hashable payload");
    expect_fail("hash-struct-slice-slot",
        "struct S { d: []i32, k: i32 }\n"
        "fn f(s: S) { let h = s.hash(); return; }\n"
        "fn main() { return; }\n",
                "never-hashable slot");
    // B7.5 part 2: free ctor inference laws
    expect_fail("ctor-infer-unit",
        "enum W[T] { No }\n"
        "fn main() { let w = W.No; return; }\n",
                "needs an explicit instance");
    expect_fail("ctor-infer-empty",
        "fn main() { let o = Option.None; return; }\n",
                "needs an explicit instance");
    expect_fail("fn-infer-unbound",
        "fn f[T]() -> T { panic(\"unreachable\"); }\n"
        "fn main() { let v = f(); return; }\n",
                "cannot infer the type argument");
    expect_fail("hash-retired-by-eq",
        "struct P { x: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, other: P) -> bool { return self.x == other.x; }\n"
        "}\n"
        "fn f(p: P) { let h = p.hash(); return; }\n"
        "fn main() { return; }\n",
                "the default hash is retired");
}

static void expr17(void) {
    Ck *ck = build_inner("blocks",
        "fn f() -> i32 { { 1 } }\n"
        "fn g() -> i32 { let x = 1; x + 1 }\n"
        "fn h(c: bool) -> i32 { if c { 1 } else { panic(\"no\") } }\n"
        "fn main() { return; }\n");
    T_CHECK(ck != NULL);
    expect_fail("arm-mismatch",
        "fn h(c: bool) -> i32 { if c { 1 } else { \"s\" } }\nfn main() { return; }\n",
                "arms must unify");
    expect_fail("missing-return",
        "fn f(c: bool) -> i32 { if c { return 1; } }\nfn main() { return; }\n",
                "must return 'i32'");
    Ck *ck2 = build_inner("breakfree",
        "fn f() -> i32 { loop { return 5; } }\nfn main() { return; }\n");
    T_CHECK(ck2 != NULL);
    expect_fail("unit-bind",
        "fn u() { return; }\nfn main() { let x = u(); return; }\n",
                "unit cannot be bound");
}

static void calls_and_variants(void) {
    Ck *ck = build_inner("calls",
        "enum E { A, B(i32), C { x: u32 } }\n"
        "fn f(x: i32) -> i32 { return x; }\n"
        "fn f(x: string) -> string { return x; }\n"
        "fn main() {\n"
        "  let a = f(1);\n"
        "  let b = f(\"s\");\n"
        "  let c = E.B(5);\n"
        "  let d = E.C(x: 7);\n"
        "  let e = E.A;\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("no-overload",
        "fn f(x: i32) -> i32 { return x; }\n"
        "fn main() { let a = f(true); return; }\n",
                "no overload of 'f' matches");
    expect_fail("variant-arity",
        "enum E { B(i32) }\nfn main() { let c = E.B(1, 2); return; }\n",
                "takes 1 payload");
    expect_fail("variant-field",
        "enum E { C { x: u32 } }\nfn main() { let c = E.C(z: 1); return; }\n",
                "no payload field");
    expect_fail("variant-field-type",
        "enum E { C { x: u32 } }\nfn main() { let c = E.C(x: \"s\"); return; }\n",
                "must be 'u32', got 'string'");
}

static void methods_fields(void) {
    Ck *ck = build_inner("meth2",
        "struct Pt { x: i32, y: i32 }\n"
        "fn Pt.get(self) -> i32 { return self.x; }\n"
        "fn Pt.sum(self, z: i32) -> i32 { return self.x + self.y + z; }\n"
        "fn main() {\n"
        "  let p = Pt { x: 1, y: 2 };\n"
        "  let a = p.get();\n"
        "  let b = p.sum(3);\n"
        "  let c = p.x + p.y;\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("no-field",
        "struct Pt { x: i32 }\nfn main() { let p = Pt { x: 1 }; let c = p.z; return; }\n",
                "no field 'z'");
    expect_fail("no-method",
        "struct Pt { x: i32 }\nfn main() { let p = Pt { x: 1 }; p.zap(); return; }\n",
                "no method 'zap'");
    expect_fail("self-free",
        "fn f(self) { return; }\nfn main() { return; }\n",
                "'self' is legal only in methods");
}

static void scopes_and_patterns(void) {
    Ck *ck = build_inner("scopes",
        "enum E { A, B(i32) }\n"
        "fn main() {\n"
        "  let x = 1;\n"
        "  { let x = \"s\"; };\n"      // inner shadowing: legal
        "  let e = E.B(5);\n"
        "  let r = match e { E.B(v) => v, E.A => 0, };\n"
        "  let r2 = r + 1;\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("dup-let",
        "fn main() { let x = 1; let x = 2; return; }\n",
                "declared twice in this scope");
    expect_fail("bad-pat-variant",
        "enum E { A }\nfn main() { let e = E.A; let r = match e { E.Z => 0, }; return; }\n",
                "has no variant 'Z'");
}

static void misc_laws(void) {
    Ck *ck = build_inner("miscok",
        "struct P { a: u32 }\n"
        "fn main() {\n"
        "  let s = \"ab\";\n"
        "  let c = s[0];\n"
        "  let t = s[0..1];\n"
        "  let v = [1, 2, 3];\n"
        "  let m = make([]i32, 4);\n"
        "  let n = make([]P, 4, P { a: 1 });\n"
        "  let cnt: usize = 4;\n"
        "  let mu = make([]i32, cnt);\n"
        "  let p = P { a: 1 };\n"
        "  let w = weak.from(p);\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("make-nonzero",
        "struct P { a: u32 }\nfn main() { let m = make([]P, 4); return; }\n",
                "needs a zero-safe element");
    // the count lane is i32/usize only (self's law; the 2026-10-05
    // parity gap — boot silently wrapped i64/u64 counts)
    // W.R19 C1: any integer count converts checked (the 2026-10-05
    // parity gap's silent wrap is now the defined conversion panic
    // for negatives and over-range values) — the in-range i64/u64
    // counts compile
    expect_ok("make-count-i64",
        "fn main() { let n: i64 = 4; let m = make([]i32, n); return; }\n");
    expect_ok("make-count-u64",
        "fn main() { let n: u64 = 4; let m = make([]i32, n); return; }\n");
    // law 3's adaptive arm at the index/bound sites (the defect-94
    // closure): a negated BARE literal cannot adopt the usize those
    // sites demand — the suffixed -1i32 keeps law 1's own refusal,
    // and the annotated-let wrap is §4's (pinned by the fuzz twin)
    expect_fail("index-neg-bare",
        "fn main() { let xs = make([]i32, 4); let v = xs[-1]; return; }\n",
                "a negated literal cannot be 'usize'");
    expect_fail("string-index-neg-bare",
        "fn main() { let s = \"ab\"; let c = s[-1]; return; }\n",
                "a negated literal cannot be 'usize'");
    expect_fail("array-index-neg-bare",
        "fn main() { let a = [1, 2]; let v = a[-1]; return; }\n",
                "a negated literal cannot be 'usize'");
    expect_fail("slice-bound-neg-bare",
        "fn main() { let xs = make([]i32, 4); let s = xs[0..-1]; return; }\n",
                "a negated literal cannot be 'usize'");
    expect_fail("slice-bound-neg-bare-lo",
        "fn main() { let xs = make([]i32, 4); let s = xs[-1..2]; return; }\n",
                "a negated literal cannot be 'usize'");
    // W.R19 C1: the suffixed negative keeps its lane and compiles —
    // the runtime conversion guard owns the negative (the in-range
    // and panic shapes pin at lang/index_signed_test)
    expect_ok("index-neg-suffixed-keeps-lane",
        "fn main() { let xs = make([]i32, 4); let v = xs[-1i32]; return; }\n");
    expect_fail("q-channel",
        "fn f(o: Option[i32]) -> i32 { let x = o?; return x; }\nfn main() { return; }\n",
                "same channel");
    // B3: the flip — a bare IDENT after break is the carried VALUE,
    // so the unresolved name refuses through the name ladder
    expect_fail("bad-label",
        "fn main() { loop { break nope; } return; }\n",
                "unknown name 'nope'");
    // the old unsigiled loop prefix refuses by name
    expect_fail("b3-old-prefix",
        "fn main() -> i32 {\n"
        "  outer: loop { break 'outer; }\n"
        "  return 0;\n"
        "}\n",
        "a loop label carries the sigil");
    // the old unsigiled continue refuses ('continue' takes a label
    // and nothing else)
    expect_fail("b3-old-continue",
        "fn main() -> i32 {\n"
        "  'l: loop { continue l; }\n"
        "  return 0;\n"
        "}\n",
        "'continue' takes a label and nothing else");
    // the bare value break: `break 5;` targets the innermost loop
    // and its value types the loop (no label needed)
    expect_ok("b3-bare-value-break",
        "fn main() -> i32 {\n"
        "  let x: i32 = loop { break 5; };\n"
        "  return x;\n"
        "}\n");
    expect_fail("unknown-type",
        "fn main() { let x: Wat = 1; return; }\n",
                "unknown type 'Wat'");
}


// ---- B4.3: the mut view, captures, exhaustiveness, binder laws ------------------

static void mut_view_law(void) {
    Ck *ck = build_inner("mutok",
        "struct Pt { x: i32 }\n"
        "fn Pt.set(mut self, v: i32) { self.x = v; return; }\n"
        "fn app(mut s: []i32) { s[0] = 1; return; }\n"
        "fn main() {\n"
        "  let mut p = Pt { x: 1 };\n"
        "  p.x = 2;\n"
        "  p.set(3);\n"
        "  let mut v = [1, 2];\n"
        "  v[1] = 9;\n"
        "  let mut q = p;\n"
        "  q = p;\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("mut-imm",
        "struct Pt { x: i32 }\nfn main() { let p = Pt { x: 1 }; p.x = 2; return; }\n",
                "requires a mut binding");
    expect_fail("mut-recv",
        "struct Pt { x: i32 }\n"
        "fn Pt.set(mut self) { return; }\n"
        "fn main() { let p = Pt { x: 1 }; p.set(); return; }\n",
                "takes a mut receiver");
    expect_fail("mut-let-rebind",
        "fn main() { let x = 1; x = 2; return; }\n",
                "requires a mut binding");
    expect_fail("mut-param-scalar",
        "fn f(mut x: i32) { return; }\nfn main() { return; }\n",
                "handles-only");
    expect_fail("mut-param-enum",
        "enum E { A }\nfn f(mut x: E) { return; }\nfn main() { return; }\n",
                "handles-only");
    expect_fail("mut-self-enum",
        "enum E { A }\nfn E.bump(mut self) { return; }\nfn main() { return; }\n",
                "needs a handle owner");
}

static void mut_markers_pair(void) {
    Ck *ck = build_inner("markok",
        "struct Pt { x: i32 }\n"
        "fn Pt.set(mut self, v: i32) { self.x = v; return; }\n"
        "fn take(mut s: []i32) { s[0] = 1; return; }\n"
        "fn main() {\n"
        "  let mut p = Pt { x: 1 };\n"
        "  p.set(2);\n"
        "  let mut v = [1];\n"
        "  take(mut v);\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("mark-missing",
        "fn take(mut s: []i32) { s[0] = 1; return; }\n"
        "fn main() { let mut v = [1]; take(v); return; }\n",
                "no overload of 'take' matches");
    expect_fail("mark-extra",
        "fn take(s: []i32) { return; }\n"
        "fn main() { let mut v = [1]; take(mut v); return; }\n",
                "no overload of 'take' matches");
}

static void captures_law(void) {
    Ck *ck = build_inner("capok",
        "struct Pt { x: i32 }\n"
        "fn main() {\n"
        "  let a = 1;\n"
        "  let s = \"txt\";\n"
        "  let mut p = Pt { x: 1 };\n"
        "  let f = fn() -> i32 { p.x };\n"       // managed capture: legal
        "  let g = fn() -> i32 { a };\n"          // value copy: legal
        "  let h = fn() -> string { s };\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("cap-mut-value",
        "fn main() { let mut n = 1; let f = fn() -> i32 { n }; return; }\n",
                "cannot capture the mut value binding");
}

static void exhaustiveness_law(void) {
    Ck *ck = build_inner("exh-ok",
        "enum E { A, B(i32), C { x: u32 } }\n"
        "struct Pt { x: i32, s: string }\n"
        "fn f(e: E, p: Pt, n: i32, b: bool) -> i32 {\n"
        "  let a = match e { E.A => 0, E.B(v) => v, E.C { x } => x as i32, };\n"
        "  let b2 = match b { true => 1, false => 0, };\n"
        "  let c = match n { 0 => a, _ => b2, };\n"
        "  let d = match p { _ => c, };\n"
        "  return d;\n"
        "}\n"
        "fn g(p: Pt) -> i32 { return match p { Pt { x: x, s: _ } => x, }; }\n"
        "fn main() { return; }\n");
    T_CHECK(ck != NULL);
    expect_fail("exh-miss-variant",
        "enum E { A, B }\nfn f(e: E) -> i32 { return match e { E.A => 0, }; }\n"
        "fn main() { return; }\n",
                "variant 'B' uncovered");
    expect_fail("exh-int",
        "fn f(n: i32) -> i32 { return match n { 0 => 0, 1 => 1, }; }\n"
        "fn main() { return; }\n",
                "needs a '_' arm");
    // a guarded wildcard alone never closes; an unguarded one does
    Ck *ck3 = build_inner("exh-guard-ok",
        "fn f(n: i32) -> i32 { return match n { _ if n > 0 => 0, _ => 1, }; }\n"
        "fn main() { return; }\n");
    T_CHECK(ck3 != NULL);
    expect_fail("exh-bool",
        "fn f(b: bool) -> i32 { return match b { true => 0, }; }\n"
        "fn main() { return; }\n",
                "both 'true' and 'false'");
}

static void binder_laws(void) {
    expect_fail("dup-binder",
        "struct Pt { x: i32, y: i32 }\n"
        "fn f(p: Pt) -> i32 { return match p { Pt { x: a, y: a } => a, }; }\n"
        "fn main() { return; }\n",
                "appears twice");
    expect_fail("or-set",
        "enum E { A(i32), B(i32, i32) }\n"
        "fn f(e: E) -> i32 { return match e { E.A(v) | E.B(v, w) => v, }; }\n"
        "fn main() { return; }\n",
                "same names");
    expect_fail("pat-form",
        "enum E { A }\nfn f(e: E) -> i32 { return match e { E.A() => 0, }; }\n"
        "fn main() { return; }\n",
                "the pattern gives");
}


// ---- B4.4: traits, satisfaction, operator laws, generics -------------------------

static void satisfaction_law(void) {
    Ck *ck = build_inner("sat-ok",
        "trait Speak {\n"
        "  fn word(self) -> string,\n"
        "  fn loud(self) -> string { return self.word(); },\n"
        "}\n"
        "struct Dog { n: u32 }\n"
        "impl Speak for Dog {\n"
        "  fn word(self) -> string { return \"woof\"; }\n"
        "}\n"
        "fn main() { return; }\n");
    T_CHECK(ck != NULL);   // default body resolves; coverage total
    expect_fail("sat-missing",
        "trait T1 { fn a(self) -> i32, }\n"
        "struct S { }\n"
        "impl T1 for S { }\nfn main() { return; }\n",
                "impl is missing 'a'");
    expect_fail("sat-notrait",
        "struct S { }\nstruct T1 { }\n"
        "impl T1 for S { }\nfn main() { return; }\n",
                "is not a visible trait");
    expect_fail("sat-twice",
        "trait T1 { fn a(self) -> i32, }\n"
        "struct S { }\n"
        "impl T1 for S { fn a(self) -> i32 { return 0; } }\n"
        "impl T1 for S { fn a(self) -> i32 { return 1; } }\n"
        "fn main() { return; }\n",
                "more than once");
    expect_fail("seal-user-trait",
        "trait Fake { fn eq(self, other: Self) -> bool, }\n"
        "fn main() { return; }\n",
                "sealed to the prelude");
}

static void operator_trait_laws(void) {
    Ck *ck = build_inner("op-ok",
        "struct Bad { s: []i32 }\n"
        "impl Eq for Bad { fn eq(self, o: Self) -> bool { return true; } }\n"
        "fn main() {\n"
        "  let a = Bad { s: [1] };\n"
        "  let b = Bad { s: [1] };\n"
        "  if a == b { return; }\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);   // the impl replaces the disabled default
    // the home-module law: an impl of Eq for another module's type
    snprintf(tree, sizeof tree, "/tmp/rho-checktest-op-home");
    char cmd[1024];
    snprintf(cmd, sizeof cmd, "rm -rf %s && mkdir -p %s", tree, tree);
    system(cmd);
    wf("evil.rho",
       "use other.Q;\n"
       "impl Eq for Q { fn eq(self, o: Self) -> bool { return true; } }\n"
       "fn main() { return; }\n");
    wf("other.rho", "pub struct Q { v: u32 }\n");
    {
        static char cap[4096];
        diag_reset();
        diag_set_sink(cap, sizeof cap);
        ModGraph *g = mods_load(arena_sprintf(g_ar, "%s/evil.rho", tree));
        if (g->ok) check_graph(g);
        t_ok(strstr(cap, "live in the target's home module") != NULL,
             "home-module law missing in:\n%s", cap);
    }
    expect_fail("op-ord-needs-eq",
        "struct S { v: u32 }\n"
        "impl Ord for S { fn lt(self, o: Self) -> bool { return self.v < o.v; } }\n"
        "fn main() { return; }\n",
                "requires an impl of supertrait 'Eq'");
    // builtin targets cannot even be written (impltype := ident) — the
    // grammar itself is the dead door; the message names it
    expect_fail("op-builtin",
        "impl Eq for i32 { fn eq(self, o: Self) -> bool { return true; } }\n"
        "fn main() { return; }\n",
                "expected an impl target type");
}

static void generics_basic(void) {
    Ck *ck = build_inner("gen-ok",
        "fn id[T](x: T) -> T { return x; }\n"
        "fn pick[T](c: bool, a: T, b: T) -> T {\n"
        "  return if c { a } else { b };\n"
        "}\n"
        "struct Pair[A, B] { a: A, b: B }\n"
        "fn main() {\n"
        "  let x = id(5);\n"
        "  let y = id(\"s\");\n"
        "  let z = pick(true, 1, 2);\n"
        "  let p = Pair { a: 1, b: \"two\" };\n"
        "  let q = x + z;\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    expect_fail("gen-arity",
        "struct Pair[A, B] { a: A, b: B }\n"
        "fn f(p: Pair[i32]) { return; }\nfn main() { return; }\n",
                "takes 2 type argument(s)");
    expect_fail("gen-bound",
        "fn show[T: Show](x: T) -> string { return x.to_str(); }\n"
        "struct Q { v: u32 }\n"
        "fn main() { let s = show(Q { v: 1 }); return; }\n",
                "does not satisfy 'Show'");
}


// ---- B5.1: comptime ------------------------------------------------------------------

static void folding_basics(void) {
    Ck *ck = build_inner("fold-ok",
        "const A = 4;\n"
        "const B: i64 = A * 2;\n"
        "const C = B as i32 + 1;\n"
        "const S = \"hi\";\n"
        "const EQ = S == \"hi\";\n"
        "const WRAP: i8 = 127 + 1;\n"      // wraps to -128
        "const MINUS: i8 = -128;\n"
        "fn main() { return; }\n");
    T_CHECK(ck != NULL);
    expect_fail("fold-cycle",
        "const A = B;\nconst B = A;\nfn main() { return; }\n",
                "not comptime");
    expect_fail("fold-noncomptime",
        "fn f() -> i32 { return 1; }\nconst A = f();\nfn main() { return; }\n",
                "not comptime");
    expect_fail("fold-div0",
        "const A = 1 / 0;\nfn main() { return; }\n",
                "division by zero is not comptime");
}

static void set_overrides(void) {
    // via the CLI surface: check with --set
    snprintf(tree, sizeof tree, "/tmp/rho-checktest-setov");
    char cmd[1024];
    snprintf(cmd, sizeof cmd, "rm -rf %s && mkdir -p %s", tree, tree);
    system(cmd);
    wf("main.rho",
       "const DEBUG: bool = false;\n"
       "const N: i32 = 3;\n"
       "fn main() {\n"
       "  if DEBUG { let x = \"dead\"; }\n"
       "  let m = N * 2;\n"
       "  return;\n"
       "}\n");
    {
        static char cap[4096];
        diag_reset();
        diag_set_sink(cap, sizeof cap);
        char path[256];
        snprintf(path, sizeof path, "%s/main.rho", tree);
        ModGraph *g = mods_load(path);
        T_CHECK(g->ok);
        const char *names[1] = { "DEBUG" };
        const char *vals[1] = { "true" };
        T_CHECK(check_graph_set(g, names, vals, 1));
        // range refusal and unknown-name refusal
        diag_reset();
        diag_set_sink(cap, sizeof cap);
        g = mods_load(path);
        const char *bn[1] = { "N" };
        const char *bv[1] = { "99999999999" };
        T_CHECK(!check_graph_set(g, bn, bv, 1));
        t_ok(strstr(cap, "out of range") != NULL, "range refusal missing:\n%s", cap);
        diag_reset();
        diag_set_sink(cap, sizeof cap);
        g = mods_load(path);
        const char *un[1] = { "NOPE" };
        const char *uv[1] = { "1" };
        T_CHECK(!check_graph_set(g, un, uv, 1));
        t_ok(strstr(cap, "not a root const") != NULL, "unknown refusal missing");
        diag_reset();
    }
}

static void dead_branch_pruning(void) {
    // the dead branch is parsed but never checked — its errors vanish
    Ck *ck = build_inner("prune-ok",
        "const OFF: bool = false;\n"
        "fn main() {\n"
        "  if OFF { let x: Wat = nope(); x.zzz; }\n"
        "  return;\n"
        "}\n");
    T_CHECK(ck != NULL);
    // the live branch is checked normally
    expect_fail("prune-live",
        "const ON: bool = true;\n"
        "fn main() {\n"
        "  if ON { let x: Wat = 1; }\n"
        "  return;\n"
        "}\n",
                "unknown type 'Wat'");
}

// W.D7b: the two advisories — they warn and the check SUCCEEDS
// (zero errors recorded; the 0.2.0 floor cannot see them)
// W.0.4.0 §31 (3a): the repr(C) boundary layout pins its C shape on
// the boot road — the same declaration, the same offsets (the
// battery_front row pins the self road's twin; this is the parity
// seat for the table itself)
static void repr_c_layout_pins(void) {
    Ck *ck = build_inner("reprc",
        "#[repr(C)]\n"
        "struct P { a: u8, b: i64, c: u16, d: [i8; 3], }\n"
        "enum E { A, B, }\n"
        "#[repr(C)]\n"
        "struct Q { e: E, f: i32, }\n"
        "fn main() -> i32 { return 0; }\n");
    if (!ck) return;
    t_ok(ALEN(ck->clayouts) == 2, "clayouts %zu, want 2", ALEN(ck->clayouts));
    if (ALEN(ck->clayouts) != 2) return;
    CLayout *p = &ck->clayouts[0];
    // the nominal key law: the home module's path + "." + the name
    // (the harness's tree path prefixes it — the suffix pins it)
    usize klen = strlen(p->key);
    t_ok(klen > 2 && strcmp(p->key + klen - 2, ".P") == 0, "P key %s", p->key);
    t_ok(ALEN(p->offs) == 4, "P offs %zu", ALEN(p->offs));
    if (ALEN(p->offs) == 4) {
        t_ok(p->offs[0] == 0 && p->offs[1] == 8 && p->offs[2] == 16
             && p->offs[3] == 18, "P offs %u %u %u %u",
             p->offs[0], p->offs[1], p->offs[2], p->offs[3]);
    }
    t_ok(p->size == 24, "P size %u", p->size);
    t_ok(p->align == 8, "P align %u", p->align);
    CLayout *q = &ck->clayouts[1];
    t_ok(ALEN(q->offs) == 2, "Q offs %zu", ALEN(q->offs));
    if (ALEN(q->offs) == 2)
        t_ok(q->offs[0] == 0 && q->offs[1] == 4, "Q offs %u %u",
             q->offs[0], q->offs[1]);
    t_ok(q->size == 8, "Q size %u", q->size);
    t_ok(q->align == 4, "Q align %u", q->align);
    // 3b: the crossing seats — the C declarator rows, the enum
    // typedef, the sret classification
    t_ok(ALEN(p->fields) == 4, "P fields %zu", ALEN(p->fields));
    if (ALEN(p->fields) == 4) {
        t_ok(strcmp(p->fields[0].cty, "uint8_t") == 0, "P f0 cty");
        t_ok(strcmp(p->fields[1].cty, "int64_t") == 0, "P f1 cty");
        t_ok(strcmp(p->fields[3].cty, "int8_t") == 0, "P f3 cty");
        t_ok(p->fields[3].row_n == 3, "P f3 row %lld",
             (long long)p->fields[3].row_n);
    }
    t_ok(p->sret, "P sret (24 > 16)");
    t_ok(!q->sret, "Q not sret (8)");
    t_ok(ALEN(q->enum_decls) == 1
         && strcmp(q->enum_decls[0], "typedef enum { A, B } E;") == 0,
         "Q enum decl");
    // the emitted header's repr(C) block: the same rows as C text
    // (rho_abi_header_reprc lives in driver.c; the text is pinned
    // end to end — deterministic, check order, the guard tail
    // closes after it)
    {
        extern const char *rho_abi_header_reprc(void);
        const char *txt = rho_abi_header_reprc();
        t_ok(strstr(txt, "typedef struct P { /* 24 bytes, "
                     "align 8 — passes by hidden pointer (sret) */")
             != NULL, "header P row");
        t_ok(strstr(txt, "    uint8_t a; /* off 0 */\n"
                     "    int64_t b; /* off 8 */") != NULL,
             "header P fields");
        t_ok(strstr(txt, "typedef enum { A, B } E;") != NULL,
             "header E typedef");
        t_ok(strstr(txt, "    E e; /* off 0 */") != NULL,
             "header Q field");
    }
    // the refusals through the same harness (the managed field and
    // the Drop impl — the diag rows pin the CLI rendering)
    expect_fail("reprcstr",
        "#[repr(C)]\nstruct B { s: string, }\nfn main() -> i32 { return 0; }\n",
        "repr(C) field 's' has type 'string'");
    expect_fail("reprcdrop",
        "#[repr(C)]\nstruct B { a: i32, }\nimpl Drop for B { fn drop(mut self) { } }\n"
        "fn main() -> i32 { return 0; }\n",
        "a repr(C) struct carries no Drop impl");
}

static void advisories_warn_not_refuse(void) {
    // W.D7b retarget (2026-12-04, the measured law): the amortized
    // shapes warn nothing — the compound append rides the kernel's
    // in-place lane (build_append, capacity-backed) and the single
    // store-consumed rebind with it; the CHAINED self-rebind is
    // the quadratic family the lint names (the chain's intermediate
    // breaks rc==1, so every concat fresh-allocates).
    static char cap[4096];
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    Ck *ck = build_inner("lints-fast-silent",
        "fn b(s: string) -> string {\n"
        "  let mut out = s;\n"
        "  out += \"x\";\n"
        "  out = out + \"y\";\n"
        "  return out;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let None = 1;\n"
        "  return 0;\n"
        "}\n");
    T_CHECK(ck != NULL);
    t_ok(diag_errors() == 0, "advisories never refuse");
    t_ok(strstr(cap, "rebuilt from itself") == NULL,
         "the amortized shapes stay silent (+= and the single rebind)");
    t_ok(strstr(cap, "warning: let 'None' shares a prelude variant's name") != NULL,
         "the variant-name advisory renders");
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    ck = build_inner("lints-chain-warns",
        "fn c(s: string) -> string {\n"
        "  let mut out = s;\n"
        "  out = out + \"a\" + \"b\";\n"
        "  return out;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  return 0;\n"
        "}\n");
    T_CHECK(ck != NULL);
    t_ok(diag_errors() == 0, "advisories never refuse");
    t_ok(strstr(cap, "warning: string rebuilt from itself "
                     "across 'x = x + …' recopies the whole ") != NULL,
         "the chained-rebind advisory renders");
    diag_reset();
}

// ---- B3 (W.R19): the label sigil, value-carrying break, loop as an
// expression — the checker's laws on the boot road

static void b3_labels_law(void) {
    // the sigil forms compile: labeled value-loop, labeled
    // continue/break, labeled while as a unit target
    expect_ok("b3-sigil-loop",
        "fn main() -> i32 {\n"
        "  let x: i64 = 'outer: loop { break 'outer 5 as i64; };\n"
        "  'count: while x > 0 { break 'count; continue 'count; }\n"
        "  return 0;\n"
        "}\n");
    // the loop's type IS its break values' type: an i64 break makes
    // the loop i64, so a bool annotation refuses by name
    expect_fail("b3-loop-type", 
        "fn main() {\n"
        "  let x: bool = 'l: loop { break 'l 5; };\n"
        "  return;\n"
        "}\n",
        "annotated 'bool' but the initializer has type 'i32'");
    // the disagreement law: every break that targets the loop agrees
    expect_fail("b3-disagree",
        "fn main() {\n"
        "  let x: i32 = 'l: loop { break 'l 5; break 'l true; };\n"
        "  return;\n"
        "}\n",
        "the loop's break values disagree");
    // the reversed order disagrees too: a bare break first, then a
    // value break on the same loop
    expect_fail("b3-disagree-reversed",
        "fn main() {\n"
        "  let x: i32 = 'l: loop { break; break 'l 5; };\n"
        "  return;\n"
        "}\n",
        "the loop's break values disagree (unit vs 'i32')");
    // a bare break against a value-carrying loop refuses
    expect_fail("b3-bare-vs-value",
        "fn main() {\n"
        "  let x: i32 = 'l: loop { break 'l 5; break; };\n"
        "  return;\n"
        "}\n",
        "a break targeting this loop must carry a value");
    // while/for are unit: a value-break against them refuses
    expect_fail("b3-while-value",
        "fn main() {\n"
        "  'l: while true { break 'l 5; }\n"
        "  return;\n"
        "}\n",
        "a break targeting 'while'/'for' carries no value");
    // THE NO-OP HEAL: a break outside any loop used to fall through
    // the emitter silently (break_depth 0 emitted no branch)
    expect_fail("b3-outside-loop",
        "fn main() { break; return; }\n",
        "'break' outside a loop");
    expect_fail("b3-outside-loop-cont",
        "fn main() { continue; return; }\n",
        "'continue' outside a loop");
    // sibling labels refuse (the old flat per-fn set passed them,
    // and the emitter's missing frame made them silent no-ops)
    expect_fail("b3-sibling-label",
        "fn main() -> i32 {\n"
        "  'a: loop { break 'a; }\n"
        "  'b: loop { break 'a; }\n"
        "  return 0;\n"
        "}\n",
        "unknown label 'a'");
    // a closure body's loop stack starts empty: a break through the
    // closure boundary refuses (it never had an emit target)
    expect_fail("b3-closure-boundary",
        "fn main() -> i32 {\n"
        "  'a: loop {\n"
        "    let f = fn() -> i32 { break 'a; return 0; };\n"
        "    break 'a;\n"
        "  }\n"
        "  return 0;\n"
        "}\n",
        "unknown label 'a'");
}

// ---- B5 (W.R19): derive Clone and derive Default — the gates and
// the minted-body laws on the boot road

static void b5_derive_law(void) {
    // the lawful shapes compile: deep clone (nested impls), Default
    // over scalars/bool/Option/zero-safe enums
    expect_ok("b5-derive-ok",
        "struct Inner { a: i32, b: bool }\n"
        "struct Pt { x: i32, y: i32 }\n"
        "struct Rec { n: i32, p: Pt, in_: Inner }\n"
        "derive Clone for Inner;\n"
        "derive Clone for Pt;\n"
        "derive Clone for Rec;\n"
        "enum Opt2 { Off, On(i32) }\n"
        "struct Conf { n: i32, flag: bool, tag: Option[i32], e: Opt2 }\n"
        "derive Default for Conf;\n"
        "fn main() -> i32 {\n"
        "  let p = Pt { x: 3, y: 9 };\n"
        "  let q = p.clone();\n"
        "  let r = Rec { n: 1, p: p, in_: Inner { a: 7, b: false } };\n"
        "  let r2 = r.clone();\n"
        "  let c = Conf.default();\n"
        "  printf(\"{}\\n\", q.x + q.y + r2.n + r2.in_.a + r2.p.x + c.n);\n"
        "  return 0;\n"
        "}\n");
    // the trait set: Ord does not derive
    expect_fail("b5-trait-set",
        "struct S { n: i32 }\n"
        "derive Ord for S;\n",
        "only Eq, Hash, Debug, Clone, and Default derive");
    // Default targets a struct: an enum refuses (the zero law)
    expect_fail("b5-default-enum",
        "enum E { A, B(i32) }\n"
        "derive Default for E;\n",
        "derive Default targets a struct in this cut");
    // Clone targets a struct in this cut: an enum's tag dispatch
    // hand-writes
    expect_fail("b5-clone-enum",
        "enum E { A, B(i32) }\n"
        "derive Clone for E;\n",
        "derive Clone targets a struct in this cut");
    // Default's zero law: a non-zero-safe slot refuses (a string, a
    // bare struct)
    expect_fail("b5-default-string",
        "struct S { name: string }\n"
        "derive Default for S;\n",
        "a non-zero-safe slot ('string') refuses");
    expect_fail("b5-default-struct",
        "struct Inner { a: i32 }\n"
        "struct Outer { in_: Inner }\n"
        "derive Default for Outer;\n",
        "a non-zero-safe slot ('Inner') refuses");
    // Clone's slot law rides the minted body's check: a slot with
    // no Clone impl refuses through method resolution
    expect_fail("b5-clone-vec",
        "struct S { xs: []i32 }\n"
        "derive Clone for S;\n"
        "fn main() { let a = S { xs: make([]i32, 2, 0) }; let b = a.clone(); return; }\n",
        "'[]i32' has no methods");
    // the edge: a field NAMED 'clone' rides beside the derived
    // method — the field read and the derived call both resolve
    expect_ok("b5-clone-named-field",
        "struct Cfg { clone: i32 }\n"
        "derive Clone for Cfg;\n"
        "fn main() -> i32 {\n"
        "  let c = Cfg { clone: 5 };\n"
        "  let d = c.clone();\n"
        "  printf(\"{} {}\\n\", c.clone, d.clone);\n"
        "  return 0;\n"
        "}\n");
    // B6 (W.R19): the generic Drop target's laws — the bracketed
    // target must match the struct's own parameter list
    expect_fail("b6-target-arity",
        "struct Wrap { n: i32 }\n"
        "impl[T] Drop for Wrap[T] {\n"
        "  fn drop(mut self) {\n"
        "  }\n"
        "}\n",
        "the target's type-parameter list (1) must match the struct's (0)");
    // the arity law is the target spell's own, every trait alike —
    // a bracketed target on a non-generic struct under a non-Drop
    // trait refuses at the declaration (the emit could never
    // materialize the method; the old answer was the emit's dead
    // callee, one trait too late)
    expect_fail("b6-target-arity-eq",
        "struct Wrap { n: i32 }\n"
        "impl[T] Eq for Wrap[T] {\n"
        "  fn eq(self, other: Wrap) -> bool {\n"
        "    return self.n == other.n;\n"
        "  }\n"
        "}\n",
        "impl Eq for 'Wrap' — the target's type-parameter list (1) "
        "must match the struct's (0)");
    // the instance must be fully determined: an unconstrained
    // parameter refuses at the literal
    expect_fail("b6-unconstrained",
        "struct Wrap[T] { n: i32 }\n"
        "impl[T] Drop for Wrap[T] {\n"
        "  fn drop(mut self) {\n"
        "  }\n"
        "}\n"
        "fn main() { let w = Wrap { n: 5 }; return; }\n",
        "cannot infer 'Wrap'");
    // a duplicate hand twin refuses (the duplicate-impl law covers
    // the pair)
    expect_fail("b5-dup-hand",
        "struct S { n: i32 }\n"
        "derive Clone for S;\n"
        "impl Clone for S {\n"
        "  fn clone(self) -> S { return S { n: self.n }; }\n"
        "}\n",
        "more than once");
}

// system() returns 256*exit (the pkgtest law)
static Test tests[] = {
    { "for_access_check_free (W.R5)", for_access_check_free },
    { "while_guard_check_free (W.R5 cut 2)", while_guard_check_free },
    { "while_guard_fuzz (W.R5 cut 2)", while_guard_fuzz },
    { "while_signed_check_free (W.R5 cut 3)", while_signed_check_free },
    { "while_signed_guard_fuzz (W.R5 cut 3)", while_signed_guard_fuzz },
    { "while_snapshot_check_free (W.R5 cut 4)", while_snapshot_check_free },
    { "while_snapshot_guard_fuzz (W.R5 cut 4)", while_snapshot_guard_fuzz },
    { "if_guard_check_free (W.R5 cut 5)", if_guard_check_free },
    { "if_guard_fuzz (W.R5 cut 5)", if_guard_fuzz },
    { "const_width_check_free (W.R5 cut 6)", const_width_check_free },
    { "const_width_fuzz (W.R5 cut 6)", const_width_fuzz },
    { "comptime_width_fuzz (defects 87/89)", comptime_width_fuzz },
    { "pattern_shadow_keeps_check (defect 86)", pattern_shadow_keeps_check },
    { "frame_slot_check_free (W.R3 boot sync)", frame_slot_check_free },
    { "cmp_steps_on_demand (W.R4 T2)", cmp_steps_on_demand },
    { "advisories_warn_not_refuse", advisories_warn_not_refuse },
    { "repr_c_layout_pins (W.0.4.0 §31)", repr_c_layout_pins },
    { "prelude_identity", prelude_identity },
    { "duplicate_type_refused", duplicate_type_refused },
    { "method_candidates_native", method_candidates_native },
    { "method_candidates_extension_scoped", method_candidates_extension_scoped },
    { "resolution_ladder", resolution_ladder },
    { "overloads_share_name", overloads_share_name },
    { "literal_fit", literal_fit },
    { "same_type_law", same_type_law },
    { "as_matrix", as_matrix },
    { "eq_law", eq_law },
    { "expr17", expr17 },
    { "calls_and_variants", calls_and_variants },
    { "methods_fields", methods_fields },
    { "scopes_and_patterns", scopes_and_patterns },
    { "misc_laws", misc_laws },
    { "mut_view_law", mut_view_law },
    { "mut_markers_pair", mut_markers_pair },
    { "captures_law", captures_law },
    { "exhaustiveness_law", exhaustiveness_law },
    { "binder_laws", binder_laws },
    { "satisfaction_law", satisfaction_law },
    { "operator_trait_laws", operator_trait_laws },
    { "generics_basic", generics_basic },
    { "folding_basics", folding_basics },
    { "set_overrides", set_overrides },
    { "b3_labels_law (W.R19 B3)", b3_labels_law },
    { "b5_derive_law (W.R19 B5)", b5_derive_law },
    { "dead_branch_pruning", dead_branch_pruning },
    { 0, 0 },
};

Suite check_suite(void) {
    Suite s = { "check", tests };
    return s;
}
