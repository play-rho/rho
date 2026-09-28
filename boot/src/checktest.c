// checktest.c — the checker battery. B4.1: the symbol layer —
// prelude identity, tables, resolution ladder, method candidates.

#include "selftest.h"
#include "check.h"
#include "check_i.h"
#include "mods.h"
#include "diag.h"

#include <unistd.h>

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
    char cmd[256];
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
    char cmd[256];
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
    char cmd[256];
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

static Test tests[] = {
    { "prelude_identity", prelude_identity },
    { "duplicate_type_refused", duplicate_type_refused },
    { "method_candidates_native", method_candidates_native },
    { "method_candidates_extension_scoped", method_candidates_extension_scoped },
    { "resolution_ladder", resolution_ladder },
    { "overloads_share_name", overloads_share_name },
    { 0, 0 },
};

Suite check_suite(void) {
    Suite s = { "check", tests };
    return s;
}
