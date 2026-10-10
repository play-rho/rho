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
    expect_fail("make-count-i64",
        "fn main() { let n: i64 = 4; let m = make([]i32, n); return; }\n",
                "the make count needs usize");
    expect_fail("make-count-u64",
        "fn main() { let n: u64 = 4; let m = make([]i32, n); return; }\n",
                "the make count needs usize");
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
    expect_fail("index-neg-suffixed-keeps-lane",
        "fn main() { let xs = make([]i32, 4); let v = xs[-1i32]; return; }\n",
                "index needs usize, got 'i32'");
    expect_fail("q-channel",
        "fn f(o: Option[i32]) -> i32 { let x = o?; return x; }\nfn main() { return; }\n",
                "same channel");
    expect_fail("bad-label",
        "fn main() { loop { break nope; } return; }\n",
                "unknown label 'nope'");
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
                "second impl");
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
                "impl Ord requires impl Eq");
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
static void advisories_warn_not_refuse(void) {
    static char cap[4096];
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    Ck *ck = build_inner("lints",
        "fn b(s: string) -> string {\n"
        "  let mut out = s;\n"
        "  out += \"x\";\n"
        "  return out;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let None = 1;\n"
        "  return 0;\n"
        "}\n");
    T_CHECK(ck != NULL);
    t_ok(diag_errors() == 0, "advisories never refuse");
    t_ok(strstr(cap, "warning: string '+=' allocates each append") != NULL,
         "the '+=' advisory renders");
    t_ok(strstr(cap, "warning: let 'None' shares a prelude variant's name") != NULL,
         "the variant-name advisory renders");
    diag_reset();
}

// system() returns 256*exit (the pkgtest law)
static int sh(const char *cmd) {
    int rc = system(cmd);
    if (rc == -1) return -1;
    return rc / 256;
}

// W.R5: the for desugar's own access carries its proof — the
// module bytes carry no 'index out of bounds' message; a MANUAL
// index keeps its check (the unproven-access law)
static void write_file(const char *path, const char *txt) {
    FILE *f = fopen(path, "w");
    if (!f) return;
    fputs(txt, f);
    fclose(f);
}

static void for_access_check_free(void) {
    static char dbuf[] = "/tmp/wr5checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    write_file(p1,
        "fn sum2(xs: []i32) -> i32 {\n"
        "  let mut t = 0;\n"
        "  for x in xs {\n"
        "    t += x;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum2(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p2,
        "fn at(xs: []i32, i: usize) -> i32 {\n"
        "  return xs[i];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", at(v, 1));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // grep exit 1 = the message is absent (the check is gone)
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // grep exit 0 = the message is present (the check stays)
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
}

// W.R4 T2: the eq/hash walkers ride the cmp_demand registry — a
// struct nobody compares or hashes emits NO step fns; a compared
// one emits its pair (built with -g so the names ride the module)
static void cmp_steps_on_demand(void) {
    static char dbuf[] = "/tmp/wr4t2checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    write_file(p1,
        "struct S { name: string, n: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = S { name: \"x\", n: 1 };\n"
        "  printf(\"{}\\n\", a.n);\n"
        "  return 0;\n"
        "}\n");
    write_file(p2,
        "struct S { name: string, n: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = S { name: \"x\", n: 1 };\n"
        "  let b = S { name: \"y\", n: 2 };\n"
        "  if a == b { printf(\"eq {}\\n\", a.n); }\n"
        "  printf(\"{}\\n\", a.n);\n"
        "  return 0;\n"
        "}\n");
    write_file(p3,
        "struct S { name: string, n: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = S { name: \"x\", n: 1 };\n"
        "  printf(\"{}\\n\", a.hash() as i64);\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -g -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // the never-used struct's walkers are absent (demand is empty)
    snprintf(cmd, sizeof cmd, "grep -q 'k.cmp.S' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd, "grep -q 'k.hash.S' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // a compared struct emits its eq step
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -g -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'k.cmp.S' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // a hashed struct emits its hash step
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -g -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'k.hash.S' %s/c.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
}

// W.R5 cut 2: a `while i < len(s)` guard proves `s[i]` for the
// prefix of the body before any write to i or rebinding of s —
// the module bytes carry no bounds-check message there; a write
// BEFORE the access, or a shadowing let, keeps the check (the
// unproven-access law)
static void while_guard_check_free(void) {
    static char dbuf[] = "/tmp/wr5c2checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256], p4[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    // the canonical shape: access, then the increment
    write_file(p1,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // the write comes FIRST: the access may see i == len — the
    // check stays (compiled only, never run)
    write_file(p2,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    i += 1;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // the access inside an if branch: still before the increment
    write_file(p3,
        "fn sum(xs: []i32, take: bool) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    if take {\n"
        "      t += xs[i];\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v, true));\n"
        "  return 0;\n"
        "}\n");
    // a shadowing let stops the name from naming the guarded
    // binding — the check stays (compiled only, never run)
    write_file(p4,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    let i: usize = 0;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // W.R5 cut 3 flipped this row's expectation once (the signed
    // idiom with the canonical shape PROVED via the sign
    // induction); N1.0 slice 10 ends the story: the signed idiom
    // no longer COMPILES — the index site demands usize exactly,
    // so the type law now subsumes the sign induction (the
    // refusal text is the row's own pin)
    char p5[256];
    snprintf(p5, sizeof p5, "%s/e.rho", dbuf);
    write_file(p5,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) as i32 {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // p1/p3: no bounds-check message in the module (the guard
    // proved every access — the only index in each program)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/c.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // p2/p4/p5: the check stays
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/d.wasm >/dev/null 2>&1", p4, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/d.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // p5: the signed idiom is REFUSED (slice 10's window — the
    // build itself must fail with the index law's text)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/e.wasm >/dev/null 2>&1", p5, dbuf);
    t_eq_i64((i64)sh(cmd), 1);
}

// W.R5 cut 3, slice-10 migrated: the signed idiom itself no
// longer compiles (the index site demands usize), so this is
// now the guard law's ORDER-rule matrix over the retyped
// shapes — the access is check-free exactly when no write to i
// or shadow of the names falls between the guard and it in
// statement order; the negative-init shape is the refusal pin
// (compiled only, never run)
static void while_signed_check_free(void) {
    static char dbuf[] = "/tmp/wr5c3checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    // the free family: pre-loop const reset + if-branch access
    // (pre-loop writes never defeat the guard — it re-proves)
    char p1[256], p2[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    write_file(p1,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  i = 2;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p2,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    if t == 0 {\n"
        "      t += xs[i];\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // the shape matrix: negative init (the refusal pin — the
    // type law now subsumes the whole negative class), non-+1
    // step, nested-loop write, deferred write, body shadow,
    // accumulating pre-loop write, write-first order
    char p3[256], p4[256], p5[256], p6[256], p7[256], p8[256], p9[256];
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    snprintf(p5, sizeof p5, "%s/e.rho", dbuf);
    snprintf(p6, sizeof p6, "%s/f.rho", dbuf);
    snprintf(p7, sizeof p7, "%s/g.rho", dbuf);
    snprintf(p8, sizeof p8, "%s/h.rho", dbuf);
    snprintf(p9, sizeof p9, "%s/i.rho", dbuf);
    write_file(p3,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i = -1;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) as i32 {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p4,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    t += xs[i];\n"
        "    i = i + 2;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p5,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    while t < 3 {\n"
        "      i += 1;\n"
        "    }\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p6,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    defer i = i + 1;\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p7,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    let i: usize = 1;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p8,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  i = i + 3;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p9,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    i += 1;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // p1/p2: check-free (the guard held through the retyped
    // shapes; pre-loop writes never defeat it)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // p3: the negative-init idiom is REFUSED (slice 10 — the
    // type law subsumes the negative class the sign induction
    // once policed)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // p4/p6/p8: FREE under the guard law — the +2 step, the
    // defer, and the pre-loop write all land AFTER the access
    // (the order rule; the sign induction's stricter write
    // discipline retired with the idiom)
    static const char *frees[] = { "d", "f", "h" };
    for (usize i = 0; i < sizeof frees / sizeof frees[0]; i++) {
        char src[256], out[256];
        snprintf(src, sizeof src, "%s/%s.rho", dbuf, frees[i]);
        snprintf(out, sizeof out, "%s/%s.wasm", dbuf, frees[i]);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1", src, out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 1);
    }
    // p5/p7/p9: the check stays — a nested-loop write, a body
    // shadow, or a write-first order falls between the guard
    // and the access
    static const char *keeps[] = { "e", "g", "i" };
    for (usize i = 0; i < sizeof keeps / sizeof keeps[0]; i++) {
        char src[256], out[256];
        snprintf(src, sizeof src, "%s/%s.rho", dbuf, keeps[i]);
        snprintf(out, sizeof out, "%s/%s.wasm", dbuf, keeps[i]);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1", src, out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
    }
}

// W.R5 cut 2's dedicated fuzz row: random guard-loop programs,
// each built as a TWIN — `while i < len(s)` vs `while i < len(s)
// + 0`. The +0 form is semantically identical but defeats the
// syntactic guard matcher, so its build keeps every bounds
// check. Running both twins through the interpreter, stdout and
// exit must match: an unsound elimination would let one twin
// run past an access the other traps on. (Bodies always end
// with `i += 1` so every loop terminates; early writes and
// nested guards supply the trap-shaped variance.)
static u64 wr5f_seed = 0x5eed20261006ULL;
static u32 wr5f_next(u32 bound) {
    wr5f_seed = wr5f_seed * 6364136223846793005ULL
                + 1442695040888963407ULL;
    return (u32)((wr5f_seed >> 33) % bound);
}

static void while_guard_fuzz(void) {
    static char dbuf[] = "/tmp/wr5fuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 slen = 1 + wr5f_next(5);          // 1..5 elements
        u32 iinit = wr5f_next(slen + 2);      // sometimes == len
        char body[512];
        usize bo = 0;
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    t += s[i];\n");
        u32 nmid = wr5f_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5f_next(4);
            if (shape == 0) {
                // an early write: the following access keeps its
                // check (the sound-but-unproven shape)
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    i += %u;\n    t += s[i];\n",
                                      1 + wr5f_next(2));
            } else if (shape == 1) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if t %% 2 == 0 {\n      t += s[i];\n    }\n");
            } else if (shape == 2) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    while j < len(s) {\n"
                        "      t += s[j];\n      j += 1;\n    }\n");
            } else {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    t += s[i];\n");
            }
        }
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    i += 1;\n");
        char prog[1024], twin[1024];
        char elems[64];
        usize eo = 0;
        for (u32 e = 0; e < slen; e++)
            eo += (usize)snprintf(elems + eo, sizeof elems - eo,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5f_next(9));
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let mut i: usize = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let mut i: usize = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) + 0 {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[1024], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufb, 1, sizeof bufb, fa);
            usize nb2 = fread(body, 1, sizeof body, fb); // reuse body
            // (na/nb2 compared below; buffer roles swapped to
            // keep this within the two scratch buffers)
            if (memcmp(bufb, body, na < nb2 ? na : nb2) != 0
                || na != nb2) {
                same = false;
                break;
            }
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, ra, rb, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// W.R5 cut 3's dedicated fuzz row: the signed idiom as semantic
// twins — `while i < len(s) as i32` vs `while i < len(s) as i32
// + 0`. The +0 form is semantically identical but the rhs is a
// binop, not the cast form, so its build keeps every bounds
// check; stdout+exit must match across both twins (an unsound
// sign induction would let one twin run past an access the
// other traps on). Bodies always end with `i += 1` so every
// loop terminates.
static u64 wr5fs_seed = 0x5eed20261007ULL;
static u32 wr5fs_next(u32 bound) {
    wr5fs_seed = wr5fs_seed * 6364136223846793005ULL
                 + 1442695040888963407ULL;
    return (u32)((wr5fs_seed >> 33) % bound);
}

static void while_signed_guard_fuzz(void) {
    static char dbuf[] = "/tmp/wr5sfuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 slen = 1 + wr5fs_next(5);          // 1..5 elements
        u32 iinit = wr5fs_next(slen + 2);      // sometimes == len
        char body[512];
        usize bo = 0;
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    t += s[i];\n");
        u32 nmid = wr5fs_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5fs_next(4);
            if (shape == 0) {
                // an early write: the following access keeps its
                // check (the sound-but-unproven shape)
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    i += %u;\n    t += s[i];\n",
                                      1 + wr5fs_next(2));
            } else if (shape == 1) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if t %% 2 == 0 {\n      t += s[i];\n    }\n");
            } else if (shape == 2) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    while j < len(s) {\n"
                        "      t += s[j];\n      j += 1;\n    }\n");
            } else {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    t += s[i];\n");
            }
        }
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    i += 1;\n");
        char prog[1024], twin[1024];
        char elems[64];
        usize eo = 0;
        for (u32 e = 0; e < slen; e++)
            eo += (usize)snprintf(elems + eo, sizeof elems - eo,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5fs_next(9));
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let mut i = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) as i32 {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let mut i = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) as i32 + 0 {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[1024], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufb, 1, sizeof bufb, fa);
            usize nb2 = fread(body, 1, sizeof body, fb);
            if (memcmp(bufb, body, na < nb2 ? na : nb2) != 0
                || na != nb2) {
                same = false;
                break;
            }
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, ra, rb, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// W.R5 cut 4: the snapshot form's proof matrix — `let n =
// len(s); ... while i < n` proves exactly what the call form
// proves when nothing between the snapshot and the while rebinds
// the measured binding and the snapshot is an immutable len
// call (compiled only, never run)
static void while_snapshot_check_free(void) {
    static char dbuf[] = "/tmp/wr5c4checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    // the free family: the canonical snapshot; intervening
    // harmless lets between snapshot and loop
    char p1[256], p2[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    write_file(p1,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p2,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let mut t = 0;\n"
        "  let mut i: usize = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // the keep family: a mut snapshot, a non-len init, a base
    // shadow between snapshot and loop, a base reassign, a body
    // shadow of n before the access, write-first order
    char p3[256], p4[256], p5[256], p6[256], p7[256], p8[256];
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    snprintf(p5, sizeof p5, "%s/e.rho", dbuf);
    snprintf(p6, sizeof p6, "%s/f.rho", dbuf);
    snprintf(p7, sizeof p7, "%s/g.rho", dbuf);
    snprintf(p8, sizeof p8, "%s/h.rho", dbuf);
    write_file(p3,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut n = len(xs);\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p4,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs) + 0;\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p5,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let xs = [9, 9];\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p6,
        "fn sum(v: []i32, w: []i32) -> i32 {\n"
        "  let mut s = v;\n"
        "  let n = len(s);\n"
        "  s = w;\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += s[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = [1, 2, 3];\n"
        "  let b = [7];\n"
        "  printf(\"{}\\n\", sum(a, b));\n"
        "  return 0;\n"
        "}\n");
    write_file(p7,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    let n = 9;\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p8,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    i += 1;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    static const struct { const char *tag; } keep[] = {
        { "c" }, { "d" }, { "e" }, { "f" }, { "g" }, { "h" },
    };
    for (usize i = 0; i < sizeof keep / sizeof keep[0]; i++) {
        char src[256], out[256];
        snprintf(src, sizeof src, "%s/%s.rho", dbuf, keep[i].tag);
        snprintf(out, sizeof out, "%s/%s.wasm", dbuf, keep[i].tag);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1", src, out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
    }
}

// W.R5 cut 4's dedicated fuzz row: the snapshot as semantic
// twins — `let n = len(s)` vs `let n = len(s) + 0`. The +0 form
// is semantically identical but the snapshot's init is a binop,
// not the len call form, so its build keeps every bounds check;
// stdout+exit must match across both twins. Bodies always end
// with `i += 1` so every loop terminates.
static u64 wr5ft_seed = 0x5eed20261008ULL;
static u32 wr5ft_next(u32 bound) {
    wr5ft_seed = wr5ft_seed * 6364136223846793005ULL
                 + 1442695040888963407ULL;
    return (u32)((wr5ft_seed >> 33) % bound);
}

static void while_snapshot_guard_fuzz(void) {
    static char dbuf[] = "/tmp/wr5tfuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 slen = 1 + wr5ft_next(5);          // 1..5 elements
        u32 iinit = wr5ft_next(slen + 2);      // sometimes == len
        char body[512];
        usize bo = 0;
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    t += s[i];\n");
        u32 nmid = wr5ft_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5ft_next(4);
            if (shape == 0) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    i += %u;\n    t += s[i];\n",
                                      1 + wr5ft_next(2));
            } else if (shape == 1) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if t %% 2 == 0 {\n      t += s[i];\n    }\n");
            } else if (shape == 2) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    while j < len(s) {\n"
                        "      t += s[j];\n      j += 1;\n    }\n");
            } else {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    t += s[i];\n");
            }
        }
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    i += 1;\n");
        char prog[1024], twin[1024];
        char elems[64];
        usize eo = 0;
        for (u32 e = 0; e < slen; e++)
            eo += (usize)snprintf(elems + eo, sizeof elems - eo,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5ft_next(9));
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let n = len(s);\n"
            "  let mut i: usize = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < n {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let n = len(s) + 0;\n"
            "  let mut i: usize = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < n {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[1024], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufb, 1, sizeof bufb, fa);
            usize nb2 = fread(body, 1, sizeof body, fb);
            if (memcmp(bufb, body, na < nb2 ? na : nb2) != 0
                || na != nb2) {
                same = false;
                break;
            }
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, ra, rb, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// W.R5 cut 5: the if-guard form — `if i < len(t) [as i32]`
// proves t[i] in its remaining conjuncts and its then-branch.
// The usize call form proves everywhere (the type is the sign
// proof); the signed cast form rides a validated sign induction
// of an enclosing while — and the sign source is now ANY
// lhs-signed strict `<` guard (the method form included:
// entering the body pins i <= MAX-1 whatever the rhs evaluates
// to). Every shape without a sign source, with an
// induction-breaking write, or with a poisoning write before the
// access keeps its check.
static void if_guard_check_free(void) {
    static char dbuf[] = "/tmp/wr5c5checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256], p4[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    // the corpus shape: a usize if-guard inside a bound while
    // (the type is the sign proof — no induction rides)
    write_file(p1,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", get(v, 3));\n"
        "  return 0;\n"
        "}\n");
    // the conjunct form: the first conjunct proves the rest of
    // the condition and the then-branch
    write_file(p2,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) && ps[i] == 20 {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", get(v, 3));\n"
        "  return 0;\n"
        "}\n");
    // the usize direct form: no induction, the type is the proof
    write_file(p3,
        "fn get(ps: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  if i < len(ps) {\n"
        "    t += ps[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v));\n"
        "  return 0;\n"
        "}\n");
    // the else-if chain: each guard tests its own
    write_file(p4,
        "fn get(ps: []i32, n: usize, f: bool) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if f {\n"
        "      t += 1;\n"
        "    } else if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", get(v, 3, false));\n"
        "  return 0;\n"
        "}\n");
    // the free tails (slice 10): a PARAM index (no anchor let —
    // the type is the proof), a region write before the while,
    // a +2 step after the access, and a nested-loop write BEFORE
    // the if — none defeat the one-shot guard; the keep family:
    // a +1 write inside the then-branch before the access, a
    // base rebind inside the then-branch, the guard as the
    // SECOND conjunct, and an else-branch access (the else
    // proves nothing)
    char q1[256], q2[256], q3[256], q4[256], q5[256], q6[256],
         q7[256], q8[256];
    snprintf(q1, sizeof q1, "%s/e.rho", dbuf);
    snprintf(q2, sizeof q2, "%s/f.rho", dbuf);
    snprintf(q3, sizeof q3, "%s/g.rho", dbuf);
    snprintf(q4, sizeof q4, "%s/h.rho", dbuf);
    snprintf(q5, sizeof q5, "%s/i.rho", dbuf);
    snprintf(q6, sizeof q6, "%s/j.rho", dbuf);
    snprintf(q7, sizeof q7, "%s/k.rho", dbuf);
    snprintf(q8, sizeof q8, "%s/l.rho", dbuf);
    write_file(q1,
        "fn get(ps: []i32, i: usize) -> i32 {\n"
        "  let mut t = 0;\n"
        "  if i < len(ps) {\n"
        "    t += ps[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 0));\n"
        "  return 0;\n"
        "}\n");
    write_file(q2,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  i = i + 1;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1));\n"
        "  return 0;\n"
        "}\n");
    write_file(q3,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 2;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", get(v, 3));\n"
        "  return 0;\n"
        "}\n");
    write_file(q4,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      i += 1;\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1));\n"
        "  return 0;\n"
        "}\n");
    write_file(q5,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      let ps = [9, 9, 9, 9, 9];\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1));\n"
        "  return 0;\n"
        "}\n");
    write_file(q6,
        "fn get(ps: []i32, n: usize, f: bool) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if f && i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1, true));\n"
        "  return 0;\n"
        "}\n");
    write_file(q7,
        "fn get(ps: []i32, n: usize, m: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    let mut j: usize = 0;\n"
        "    while j < m {\n"
        "      i = i + 1;\n"
        "      j = j + 1;\n"
        "    }\n"
        "    if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1, 1));\n"
        "  return 0;\n"
        "}\n");
    write_file(q8,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      t += 1;\n"
        "    } else {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // p1..p4, q1/q2/q3/q7: no bounds-check message (the guard
    // proved every access — each program's only index; slice 10
    // moved the param, region-write, +2-step, and nested-write
    // shapes HERE from the keep family: none of them falls
    // between a guard and its access)
    const char *frees[] = { p1, p2, p3, p4, q1, q2, q3, q7 };
    for (usize i = 0; i < 8; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/f%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 frees[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 1);
    }
    // the free programs still RUN right (60 / 20 / 10 / 61)
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p2);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p3);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p4);
    t_eq_i64((i64)sh(cmd), 0);
    // q4/q5/q6/q8: the check stays (compiled only, never run) —
    // a write, a base rebind, a second-conjunct guard, or an
    // else-branch access defeats the proof
    const char *keeps[] = { q4, q5, q6, q8 };
    for (usize i = 0; i < 4; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/k%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 keeps[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
    }
}

// W.R5 cut 5's dedicated fuzz row (slice-10 migrated to the
// usize forms): 120 random if-guard programs built as semantic
// twins — `if i < len(p)` (the matcher proves the guarded
// access) vs `if i < len(p) + 0` (the binop rhs defeats the
// matcher, every check stays). p is often SHORTER than s, so
// the if-guard genuinely guards; an unsound elimination
// diverges (stdout+exit must match).
static void if_guard_fuzz(void) {
    static char dbuf[] = "/tmp/wr5c5fuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 slen = 1 + wr5fs_next(5);          // s: 1..5 elements
        u32 plen = 1 + wr5fs_next(4);          // p: 1..4 (often < s)
        char body[512], tbody[640];
        usize bo = 0;
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    if i < len(p) {\n"
                              "      t += p[i];\n"
                              "    }\n");
        u32 nmid = wr5fs_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5fs_next(3);
            if (shape == 0) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if t %% 2 == 0 {\n"
                        "      if i < len(p) {\n"
                        "        t += p[i];\n"
                        "      }\n"
                        "    }\n");
            } else if (shape == 1) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    t += s[i];\n");
            } else {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if i < len(p) && p[i] %% 2 == 0 {\n"
                        "      t += 1;\n"
                        "    }\n");
            }
        }
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    i += 1;\n");
        // the twin body: every `len(p)` gains ` + 0` (the binop
        // rhs defeats the syntactic matcher — its build keeps
        // every check)
        {
            const char *src = body;
            usize ti = 0;
            while (*src && ti < sizeof tbody - 8) {
                if (strncmp(src, "len(p)", sizeof "len(p)" - 1) == 0) {
                    usize n = (usize)snprintf(tbody + ti,
                                              sizeof tbody - ti,
                                              "len(p) + 0");
                    ti += n;
                    src += sizeof "len(p)" - 1;
                } else {
                    tbody[ti++] = *src++;
                }
            }
            tbody[ti] = 0;
        }
        char selem[64], pelem[64];
        usize so = 0, po = 0;
        for (u32 e = 0; e < slen; e++)
            so += (usize)snprintf(selem + so, sizeof selem - so,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5fs_next(9));
        for (u32 e = 0; e < plen; e++)
            po += (usize)snprintf(pelem + po, sizeof pelem - po,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5fs_next(9));
        char prog[1200], twin[1320];
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let p = [%s];\n"
            "  let mut i: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", selem, pelem, body);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let p = [%s];\n"
            "  let mut i: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", selem, pelem, tbody);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[1024], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufb, 1, sizeof bufb, fa);
            usize nb2 = fread(body, 1, sizeof body, fb);
            if (memcmp(bufb, body, na < nb2 ? na : nb2) != 0
                || na != nb2) {
                same = false;
                break;
            }
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, ra, rb, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// defect 86: match-arm patterns BIND — a pattern binding a tracked
// name shadows it inside the arm, and the name-based W.R5 marker
// proved the SHADOW's accesses (a forged proof: the probe read
// garbage silently where the unshadowed twin trapped). Every walk
// now respects the bind: the mark walk poisons the bound name, the
// sign and snapshot scans refuse outright. A pattern binding a
// DIFFERENT name still proves the counter's accesses (precise,
// not blanket).
static void pattern_shadow_keeps_check(void) {
    static char dbuf[] = "/tmp/d86checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256], p4[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    // the shadow row (cut 2 form): the arm binds `i` — xs[i] in
    // the arm names the PAYLOAD (999), not the counter
    write_file(p1,
        "fn sum(xs: []i32, o: Option[usize]) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    match o {\n"
        "      Option.Some(i) => { t += xs[i]; },\n"
        "      Option.None => { t += 1; },\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", sum(v, Option.Some(999)));\n"
        "  return 0;\n"
        "}\n");
    // the shadow row (cut 3 form): the signed idiom no longer
    // compiles (slice 10) — the sign scan's refusal case is
    // subsumed by the index law itself; the row pins the
    // refusal
    write_file(p2,
        "fn sum(xs: []i32, o: Option[i32]) -> i32 {\n"
        "  let mut i = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) as i32 {\n"
        "    match o {\n"
        "      Option.Some(i) => { t += xs[i]; },\n"
        "      Option.None => { t += 1; },\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", sum(v, Option.Some(999)));\n"
        "  return 0;\n"
        "}\n");
    // the precision row: the arm binds k — xs[i] in the arm still
    // names the counter and still proves
    write_file(p3,
        "fn sum(xs: []i32, o: Option[usize]) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    match o {\n"
        "      Option.Some(k) => { t += xs[i]; },\n"
        "      Option.None => { t += 1; },\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", sum(v, Option.Some(9)));\n"
        "  return 0;\n"
        "}\n");
    // the or-pattern row: both alternatives bind the tracked name —
    // the PAT_OR recursion walks the same poison path (struct
    // patterns ride a later wave; when they land the field
    // subpatterns join here)
    write_file(p4,
        "enum E { A(usize), B(usize), N }\n"
        "fn sum(xs: []i32, e: E) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    match e {\n"
        "      E.A(i) | E.B(i) => { t += xs[i]; },\n"
        "      E.N => { t += 1; },\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", sum(v, E.A(999)));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // p1: the check stays and the run traps (the unfixed compiler
    // printed garbage and exited 0)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 101);
    // p2: the signed form is REFUSED (slice 10 — the sign
    // scan's whole case load moved to the type law)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // p3: precise — the counter's access still proves
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/c.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", p3);
    t_eq_i64((i64)sh(cmd), 0);
    // p4: the or-pattern binds the name in both alternatives —
    // check stays and the run traps
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/d.wasm >/dev/null 2>&1", p4, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/d.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", p4);
    t_eq_i64((i64)sh(cmd), 101);
}

// W.R5 cut 6: the const-width window. A binding whose value has
// a checker-known length — make(T, N-literal, fill), a slice
// literal, a string literal — proves every CONSTANT-index
// access x[C] with C < N for as long as the name points at that
// value; only a let/assign/pattern-bind rebinds the name
// (defect 86's law), and unproven shapes keep the check.
static void const_width_check_free(void) {
    static char dbuf[] = "/tmp/wr5c6checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256], p4[256];
    char p5[256], p6[256], p7[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    snprintf(p5, sizeof p5, "%s/e.rho", dbuf);
    snprintf(p6, sizeof p6, "%s/f.rho", dbuf);
    snprintf(p7, sizeof p7, "%s/g.rho", dbuf);
    // the make window: a load at the last valid index
    write_file(p1,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  return buf[3];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // a slice literal's window
    write_file(p2,
        "fn probe() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  return v[2];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // a string literal's window (byte access)
    write_file(p3,
        "fn probe() -> i32 {\n"
        "  let s = \"abc\";\n"
        "  return s[1] as i32;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // the store side: a constant-index STORE drops its check too
    write_file(p4,
        "fn probe() -> i32 {\n"
        "  let mut buf = make([]i32, 4, 7);\n"
        "  buf[2] = 5;\n"
        "  return buf[2];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // intervening harmless lets keep the window open
    write_file(p5,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  let harm = 3;\n"
        "  let harm2 = harm + 1;\n"
        "  return buf[1] + harm2;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // accesses inside nested ifs and whiles still prove
    write_file(p6,
        "fn probe() -> i32 {\n"
        "  let v = [1, 2];\n"
        "  let mut t = 0;\n"
        "  if t == 0 {\n"
        "    t += v[1];\n"
        "  }\n"
        "  let mut i = 0;\n"
        "  while i < 1 {\n"
        "    t += v[0];\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // a content write never rebinds the name
    write_file(p7,
        "fn probe() -> i32 {\n"
        "  let mut buf = make([]i32, 4, 7);\n"
        "  buf[0] = 9;\n"
        "  return buf[1];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // the frees: no bounds-check message pooled in the module
    const char *frees[] = { p1, p2, p3, p4, p5, p6, p7 };
    for (usize i = 0; i < 7; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/f%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 frees[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 1);
    }
    // the free programs still run right (7 / 30 / 98 / 5 / 11 / 3 / 7)
    for (usize i = 0; i < 7; i++) {
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", frees[i]);
        t_eq_i64((i64)sh(cmd), 0);
    }
    // the keep family: index == width, a rebind by assign, a
    // nested-block shadow, a variable index, a dynamic count, a
    // param access, and a match-arm pattern binding the tracked
    // name (defect 86's law — the arm's SHORTER value would trap
    // if the outer window forged a proof)
    char q1[256], q2[256], q3[256], q4[256];
    char q5[256], q6[256], q7[256];
    snprintf(q1, sizeof q1, "%s/h.rho", dbuf);
    snprintf(q2, sizeof q2, "%s/i.rho", dbuf);
    snprintf(q3, sizeof q3, "%s/j.rho", dbuf);
    snprintf(q4, sizeof q4, "%s/k.rho", dbuf);
    snprintf(q5, sizeof q5, "%s/l.rho", dbuf);
    snprintf(q6, sizeof q6, "%s/m.rho", dbuf);
    snprintf(q7, sizeof q7, "%s/n.rho", dbuf);
    write_file(q1,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  return buf[4];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    write_file(q2,
        "fn probe() -> i32 {\n"
        "  let mut buf = make([]i32, 4, 7);\n"
        "  buf = make([]i32, 1, 7);\n"
        "  return buf[2];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    write_file(q3,
        "fn probe(n: i32) -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  let mut t = 0;\n"
        "  if n > 0 {\n"
        "    let buf = make([]i32, 1, 7);\n"
        "    t += buf[2];\n"
        "  }\n"
        "  return t + buf[0];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe(4));\n"
        "  return 0;\n"
        "}\n");
    write_file(q4,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  let i: usize = 2;\n"
        "  return buf[i];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    write_file(q5,
        "fn probe(n: i32) -> i32 {\n"
        "  let buf = make([]i32, n, 7);\n"
        "  return buf[0];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe(4));\n"
        "  return 0;\n"
        "}\n");
    write_file(q6,
        "fn g(v: []i32) -> i32 {\n"
        "  return v[0];\n"
        "}\n"
        "fn probe() -> i32 {\n"
        "  return g([11]);\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    write_file(q7,
        "fn probe(n: i32) -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  match Option.Some([9]) {\n"
        "    Option.Some(buf) => {\n"
        "      return buf[2];\n"
        "    },\n"
        "    Option.None => {\n"
        "      return 0;\n"
        "    },\n"
        "  }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe(4));\n"
        "  return 0;\n"
        "}\n");
    // edge frees: an ESCAPED string literal's window rides the
    // COOKED length (a\nbc = 4 bytes, index 3 = 'c'), and a
    // width-1 slice literal proves its only index
    char r1[256], r2[256];
    snprintf(r1, sizeof r1, "%s/o.rho", dbuf);
    snprintf(r2, sizeof r2, "%s/p.rho", dbuf);
    write_file(r1,
        "fn probe() -> i32 {\n"
        "  let s = \"a\\nbc\";\n"
        "  return s[3] as i32;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  return probe();\n"
        "}\n");
    write_file(r2,
        "fn probe() -> i32 {\n"
        "  let v = [42];\n"
        "  return v[0];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  return probe();\n"
        "}\n");
    const char *frees2[] = { r1, r2 };
    for (usize i = 0; i < 2; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/g%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 frees2[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 1);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", frees2[i]);
        t_eq_i64((i64)sh(cmd), (i64)(int[]){99, 42}[i]);
    }
    // edge keep: a width-0 make never proves an access (its [0]
    // keeps the check and genuinely traps)
    char r3[256];
    snprintf(r3, sizeof r3, "%s/q.rho", dbuf);
    write_file(r3,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 0, 7);\n"
        "  return buf[0];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    {
        char out[256];
        snprintf(out, sizeof out, "%s/kq.wasm", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1", r3, out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", r3);
        t_eq_i64((i64)sh(cmd), 101);
    }
    const char *keeps[] = { q1, q2, q3, q4, q5, q6, q7 };
    for (usize i = 0; i < 7; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/k%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 keeps[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
    }
    // the pattern-shadow keep genuinely traps at runtime (the
    // arm's value has width 1; the access at 2 must check)
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", q7);
    t_eq_i64((i64)sh(cmd), 101);
}

// W.R5 cut 6's dedicated fuzz row: random const-window programs
// built as semantic twins — `make([]i32, W, F)` (the literal
// count opens the window) vs `make([]i32, W + 0, F)` (the binop
// count defeats the matcher, every check stays). The probe
// index is sometimes OUT of bounds, so an unsound window that
// proved a C >= W access would run one twin past the trap the
// other still takes; stdout+exit must match.
static u64 wr5c6_seed = 0xc0ffee20261006ULL;
static u32 wr5c6_next(u32 bound) {
    wr5c6_seed = wr5c6_seed * 6364136223846793005ULL
                 + 1442695040888963407ULL;
    return (u32)((wr5c6_seed >> 33) % bound);
}

static void const_width_fuzz(void) {
    static char dbuf[] = "/tmp/wr5c6fuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 width = 1 + wr5c6_next(5);          // 1..5 elements
        u32 idx = wr5c6_next(width + 2);        // sometimes >= width
        u32 fill = 1 + wr5c6_next(9);
        char mid[512];
        usize mo = 0;
        u32 nmid = wr5c6_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5c6_next(4);
            if (shape == 0) {
                // a variable-index read: never provable, keeps
                // its check in both twins
                mo += (usize)snprintf(mid + mo, sizeof mid - mo,
                        "  let r = %u;\n  t += buf[r - 1];\n",
                        1 + wr5c6_next(width));
            } else if (shape == 1) {
                // a content write: never rebinds the name
                mo += (usize)snprintf(mid + mo, sizeof mid - mo,
                        "  buf[%u] = %u;\n",
                        wr5c6_next(width), 1 + wr5c6_next(9));
            } else if (shape == 2) {
                // a harmless intervening let keeps the window
                mo += (usize)snprintf(mid + mo, sizeof mid - mo,
                        "  let harm = %u;\n  t += harm;\n",
                        wr5c6_next(9));
            } else {
                // a REBIND closes the window: every access
                // after it keeps its check in both twins
                mo += (usize)snprintf(mid + mo, sizeof mid - mo,
                        "  buf = make([]i32, 1, %u);\n", fill);
            }
        }
        // the binding must be mut when any statement rebinds it
        // (a rebind) or stores through it (a content write —
        // rho stores require a mut binding)
        bool mutbuf = strstr(mid, "buf = ") != NULL
                      || strstr(mid, "buf[") != NULL;
        char prog[1024], twin[1024];
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let %sbuf = make([]i32, %u, %u);\n"
            "  let mut t = 0;\n"
            "%s"
            "  t += buf[%u];\n"
            "  printf(\"{}\\n\", t);\n"
            "  return 0;\n"
            "}\n", mutbuf ? "mut " : "", width, fill, mid, idx);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let %sbuf = make([]i32, %u + 0, %u);\n"
            "  let mut t = 0;\n"
            "%s"
            "  t += buf[%u];\n"
            "  printf(\"{}\\n\", t);\n"
            "  return 0;\n"
            "}\n", mutbuf ? "mut " : "", width, fill, mid, idx);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[600], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufa[256], bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufa, 1, sizeof bufa, fa);
            usize nb = fread(bufb, 1, sizeof bufb, fb);
            if (na != nb || memcmp(bufa, bufb, na) != 0) same = false;
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, ra, rb, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// defects 87/89: comptime-if conditions must fold at the
// operands' annotated width — a random type×value×op matrix run
// as SEMANTIC TWINS: the folded form (the comparison rides a
// comptime-if over annotated consts) vs the runtime form (the
// same values through fn params, defeating the fold). An i32-
// truncated or result-typed fold diverges from the runtime
// compare; stdout+exit must agree.
static void comptime_width_fuzz(void) {
    static char dbuf[] = "/tmp/d879fuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    static const char *tys[] = { "i8", "u8", "i16", "u16",
                                 "i32", "u32", "i64", "u64" };
    static const u32 bits_of[] = { 8, 8, 16, 16, 32, 32, 64, 64 };
    static const bool uns_of[] = { false, true, false, true,
                                   false, true, false, true };
    static const char *ops[] = { "<", "<=", ">", ">=", "==", "!=" };
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 ti = wr5c6_next(8);
        u32 bits = bits_of[ti];
        bool uns = uns_of[ti];
        u64 mask = bits == 64 ? ~0ULL : ((1ULL << bits) - 1);
        u64 ra = ((u64)wr5c6_next(0x80000000) << 31)
                 ^ (u64)wr5c6_next(0x80000000) ^ wr5c6_next(7);
        u64 rb = ((u64)wr5c6_next(0x80000000) << 31)
                 ^ (u64)wr5c6_next(0x80000000) ^ wr5c6_next(7);
        u64 va = ra & mask, vb = rb & mask;
        const char *op = ops[wr5c6_next(6)];
        // defect 94's leg: the negated literal under an UNSIGNED
        // annotation wraps (the const FOLD vs the runtime LET —
        // pre-alignment self refused what boot wrapped; both now
        // read the same lane value)
        bool neg = uns && wr5c6_next(4) == 0;
        char ainit[32];
        if (neg)
            snprintf(ainit, sizeof ainit, "-%llu", (unsigned long long)va);
        else
            snprintf(ainit, sizeof ainit, "%llu", (unsigned long long)va);
        // the arithmetic leg: A + K rides the fold's width law
        u32 k = 0;
        if (wr5c6_next(2) == 0) k = 1 + wr5c6_next(7);
        // the cast leg: both operands cast to a second random
        // type — the fold's as-case (vt = the cast target) meets
        // the runtime truncation/extension. Generational buffers,
        // never copied back: each snprintf's sources are bounded
        // by the PREVIOUS generation's declared size, so the
        // musl-GCC truncation sums close (a copy-back growth
        // pattern cannot be sized shut)
        u32 tj = wr5c6_next(8);
        char lf0[32], lr0[32], rf0[32], rr0[32];
        char lf1[48], lr1[48], rf1[48], rr1[48];
        snprintf(lf0, sizeof lf0, "A");
        snprintf(lr0, sizeof lr0, "a");
        snprintf(rf0, sizeof rf0, "B");
        snprintf(rr0, sizeof rr0, "b");
        if (k) {
            snprintf(lf0, sizeof lf0, "A + %u", k);
            snprintf(lr0, sizeof lr0, "a + %u", k);
        }
        bool casted = wr5c6_next(2) == 0;
        if (casted) {
            snprintf(lf1, sizeof lf1, "(%s as %s)", lf0, tys[tj]);
            snprintf(lr1, sizeof lr1, "(%s as %s)", lr0, tys[tj]);
            snprintf(rf1, sizeof rf1, "%s as %s", rf0, tys[tj]);
            snprintf(rr1, sizeof rr1, "%s as %s", rr0, tys[tj]);
        }
        const char *lhs_fold = casted ? lf1 : lf0;
        const char *lhs_run = casted ? lr1 : lr0;
        const char *rhs_fold = casted ? rf1 : rf0;
        const char *rhs_run = casted ? rr1 : rr0;
        char prog[512], twin[512];
        if (uns) {
            snprintf(prog, sizeof prog,
                "const A: %s = %s;\n"
                "const B: %s = %llu;\n"
                "fn main() -> i32 {\n"
                "  if %s %s %s {\n"
                "    printf(\"1\\n\");\n"
                "  } else {\n"
                "    printf(\"0\\n\");\n"
                "  }\n"
                "  return 0;\n"
                "}\n", tys[ti], ainit,
                tys[ti], (unsigned long long)vb, lhs_fold, op, rhs_fold);
            if (neg) {
                // the runtime twin binds the negated literal as a
                // LET — the wrap law must agree with the fold
                snprintf(twin, sizeof twin,
                    "const B: %s = %llu;\n"
                    "fn cmp2(a: %s, b: %s) -> i32 {\n"
                    "  if %s %s %s {\n"
                    "    return 1;\n"
                    "  }\n"
                    "  return 0;\n"
                    "}\n"
                    "fn main() -> i32 {\n"
                    "  let a: %s = %s;\n"
                    "  printf(\"{}\\n\", cmp2(a, B));\n"
                    "  return 0;\n"
                    "}\n", tys[ti], (unsigned long long)vb,
                    tys[ti], tys[ti], lhs_run, op, rhs_run,
                    tys[ti], ainit);
            } else {
            snprintf(twin, sizeof twin,
                "const A: %s = %s;\n"
                "const B: %s = %llu;\n"
                "fn cmp2(a: %s, b: %s) -> i32 {\n"
                "  if %s %s %s {\n"
                "    return 1;\n"
                "  }\n"
                "  return 0;\n"
                "}\n"
                "fn main() -> i32 {\n"
                "  printf(\"{}\\n\", cmp2(A, B));\n"
                "  return 0;\n"
                "}\n", tys[ti], ainit,
                tys[ti], (unsigned long long)vb,
                tys[ti], tys[ti], lhs_run, op, rhs_run);
            }
        } else {
            i64 sa = (i64)va, sb = (i64)vb;
            if (bits < 64) {   // sign-extend the masked reading
                // the shifts ride SIGNED lanes: u64 >> would
                // zero-extend and the printed literal would go
                // out of range (round 4's 52171 under i16)
                u64 sh = 64 - bits;
                sa = (i64)((i64)(va << sh) >> sh);
                sb = (i64)((i64)(vb << sh) >> sh);
            }
            snprintf(prog, sizeof prog,
                "const A: %s = %lld;\n"
                "const B: %s = %lld;\n"
                "fn main() -> i32 {\n"
                "  if %s %s %s {\n"
                "    printf(\"1\\n\");\n"
                "  } else {\n"
                "    printf(\"0\\n\");\n"
                "  }\n"
                "  return 0;\n"
                "}\n", tys[ti], (long long)sa,
                tys[ti], (long long)sb, lhs_fold, op, rhs_fold);
            snprintf(twin, sizeof twin,
                "const A: %s = %lld;\n"
                "const B: %s = %lld;\n"
                "fn cmp2(a: %s, b: %s) -> i32 {\n"
                "  if %s %s %s {\n"
                "    return 1;\n"
                "  }\n"
                "  return 0;\n"
                "}\n"
                "fn main() -> i32 {\n"
                "  printf(\"{}\\n\", cmp2(A, B));\n"
                "  return 0;\n"
                "}\n", tys[ti], (long long)sa,
                tys[ti], (long long)sb,
                tys[ti], tys[ti], lhs_run, op, rhs_run);
        }
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[600], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int r1 = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int r2 = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufa[256], bufb[256];
        bool same = r1 == r2;
        while (same && fa && fb) {
            usize na = fread(bufa, 1, sizeof bufa, fa);
            usize nb = fread(bufb, 1, sizeof bufb, fb);
            if (na != nb || memcmp(bufa, bufb, na) != 0) same = false;
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, r1, r2, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// W.R3 boot sync: frame-slot allocation. A let of an
// all-single-slot-scalar-fields struct literal (1..8 fields)
// whose name is declared once fn-wide and whose EVERY later
// mention is a field read or a field store never allocates —
// each field parks in its own wasm local. The detector: the
// alloc call site inside main's WAT body (the kernel fn is
// always installed; the CALL is the proof).
static u32 fs_alloc_calls_in_main(const char *dbuf) {
    char cmd[700], p[256];
    snprintf(cmd, sizeof cmd,
             "awk '/\\(export \"alloc\"/{if(match($0,/\\(func [0-9]+/))"
             "{print substr($0,RSTART+6,RLENGTH-6)}}' %s/main.wat >%s/aidx",
             dbuf, dbuf);
    (void)sh(cmd);
    snprintf(p, sizeof p, "%s/aidx", dbuf);
    FILE *f = fopen(p, "r");
    char aidx[32] = "";
    if (f) {
        if (fscanf(f, "%31s", aidx) != 1) aidx[0] = 0;
        fclose(f);
    }
    if (!aidx[0]) return 999;
    snprintf(cmd, sizeof cmd,
             "awk '/\\(func .*main/{inmain=1} "
             "inmain&&/^  \\(func/&&!/main/{inmain=0} "
             "inmain&&$0~/call %s/{n++} END{print n+0}' "
             "%s/main.wat >%s/acnt", aidx, dbuf, dbuf);
    (void)sh(cmd);
    snprintf(p, sizeof p, "%s/acnt", dbuf);
    f = fopen(p, "r");
    u32 n = 999;
    if (f) {
        if (fscanf(f, "%u", &n) != 1) n = 999;
        fclose(f);
    }
    return n;
}

static void frame_slot_check_free(void) {
    static char dbuf[] = "/tmp/wr3fscheckXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char src[256], cmd[700];
    // frees — the loop-invariant read, the branch read, AND the
    // loop-carried read-modify-write + the branch-phi pair (wasm
    // locals are mutable: no phi debt on this side)
    const char *frees[] = {
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 1, y: 2 };\n"
        "  let mut t = 0;\n"
        "  let mut i = 0;\n"
        "  while i < 3 {\n"
        "    t += p.x;\n"
        "    i += 1;\n"
        "  }\n"
        "  return t + p.y;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 7, y: 3 };\n"
        "  let c = 1;\n"
        "  if c > 0 {\n"
        "    return p.x;\n"
        "  }\n"
        "  return p.y;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let mut p = P { x: 1, y: 2 };\n"
        "  let mut i = 0;\n"
        "  while i < 3 {\n"
        "    p.x += 1;\n"
        "    i += 1;\n"
        "  }\n"
        "  return p.x;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let mut p = P { x: 1, y: 2 };\n"
        "  let c = 1;\n"
        "  if c > 0 {\n"
        "    p.x = 10;\n"
        "  } else {\n"
        "    p.x = 20;\n"
        "  }\n"
        "  return p.x;\n"
        "}\n",
    };
    for (usize i = 0; i < 4; i++) {
        snprintf(src, sizeof src, "%s/src%zu.rho", dbuf, i);
        write_file(src, frees[i]);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s/main.wasm --emit-wat "
                 ">/dev/null 2>&1 && mv %s/main.wasm.wat %s/main.wat",
                 src, dbuf, dbuf, dbuf);
        t_eq_i64((i64)sh(cmd), 0);
        t_eq_i64((i64)fs_alloc_calls_in_main(dbuf), 0);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", src);
        t_eq_i64((i64)sh(cmd), (i64)(int[]){5, 7, 4, 10}[i]);
    }
    // keeps — a call argument, a closure CAPTURE, a shadowing
    // let, a non-scalar field, a whole-value compare
    const char *keeps[] = {
        "struct P { x: i32, y: i32 }\n"
        "fn get(p: P) -> i32 { return p.x; }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 9, y: 2 };\n"
        "  let c = 1;\n"
        "  if c > 0 {\n"
        "    return get(p);\n"
        "  }\n"
        "  return 0;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 5, y: 6 };\n"
        "  let f = fn() -> i32 { return p.x; };\n"
        "  return f();\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 1, y: 2 };\n"
        "  let mut t = 0;\n"
        "  if t == 0 {\n"
        "    let p = P { x: 5, y: 6 };\n"
        "    t += p.x;\n"
        "  }\n"
        "  return t + p.y;\n"
        "}\n",
        "struct P { x: i32, s: string }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 1, s: \"ab\" };\n"
        "  return p.x + len(p.s) as i32;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, other: P) -> bool { return self.x == other.x; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 1, y: 2 };\n"
        "  let q = P { x: 1, y: 2 };\n"
        "  if p == q {\n"
        "    return p.x;\n"
        "  }\n"
        "  return 0;\n"
        "}\n",
        // a defer mention: the cleanup emission runs while the
        // block's temps are live, so the defer's read rides them
        // — a FREE row asserted after this loop
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 4, y: 2 };\n"
        "  defer printf(\"{}\\n\", p.x);\n"
        "  return p.y;\n"
        "}\n",
        // nine fields: past the 8-field cap, keeps the block
        "struct P { a: i32, b: i32, c: i32, d: i32, e: i32, f: i32,"
        " g: i32, h: i32, j: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1,"
        " h: 1, j: 1 };\n"
        "  return p.a + p.j;\n"
        "}\n",
    };
    for (usize i = 0; i < 7; i++) {
        snprintf(src, sizeof src, "%s/ksrc%zu.rho", dbuf, i);
        write_file(src, keeps[i]);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s/main.wasm --emit-wat "
                 ">/dev/null 2>&1 && mv %s/main.wasm.wat %s/main.wat",
                 src, dbuf, dbuf, dbuf);
        t_eq_i64((i64)sh(cmd), 0);
        // the defer row (5) eliminates — asserted after the loop
        if (i != 5)
            t_ok(fs_alloc_calls_in_main(dbuf) >= 1,
                 "keep %zu: alloc call vanished (%u)", i,
                 fs_alloc_calls_in_main(dbuf));
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", src);
        t_eq_i64((i64)sh(cmd), (i64)(int[]){9, 5, 7, 3, 1, 2, 2}[i]);
    }
    // the defer row (index 5) eliminates: assert it directly
    {
        snprintf(src, sizeof src, "%s/ksrc5.rho", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s/main.wasm --emit-wat "
                 ">/dev/null 2>&1 && mv %s/main.wasm.wat %s/main.wat",
                 src, dbuf, dbuf, dbuf);
        t_eq_i64((i64)sh(cmd), 0);
        t_eq_i64((i64)fs_alloc_calls_in_main(dbuf), 0);
    }
}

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
    { "dead_branch_pruning", dead_branch_pruning },
    { 0, 0 },
};

Suite check_suite(void) {
    Suite s = { "check", tests };
    return s;
}
