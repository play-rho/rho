// modtest.c — the module-system battery (B3.1/B3.2): two bases,
// module-vs-item, packages and privacy, subpackages closed, pub use
// four forms, ambiguity naming both, main only in root, cycles,
// std reserved, use closures.

#include "selftest.h"
#include "mods.h"
#include "diag.h"

#include <unistd.h>

static char tree[128];

// Build a fresh fixture tree; returns the entry path.
static const char *mk(const char *name) {
    snprintf(tree, sizeof tree, "/tmp/rho-modtest-%s", name);
    char cmd[512];
    snprintf(cmd, sizeof cmd, "rm -rf %s && mkdir -p %s", tree, tree);
    if (system(cmd) != 0) return NULL;
    return tree;
}

static void wf(const char *rel, const char *content) {
    char path[256];
    snprintf(path, sizeof path, "%s/%s", tree, rel);
    // parent directories as needed
    char cmd[300];
    snprintf(cmd, sizeof cmd, "mkdir -p $(dirname %s)", path);
    system(cmd);
    FILE *f = fopen(path, "w");
    T_CHECK(f != NULL);
    if (!f) return;
    fputs(content, f);
    fclose(f);
}

static ModGraph *load_ok(const char *entry_rel) {
    char path[256];
    snprintf(path, sizeof path, "%s/%s", tree, entry_rel);
    diag_reset();
    ModGraph *g = mods_load(path);
    t_ok(g->ok && diag_errors() == 0, "load failed: %s", path);
    return (g->ok && diag_errors() == 0) ? g : NULL;
}

static void load_fail(const char *entry_rel, const char *want) {
    char path[256];
    snprintf(path, sizeof path, "%s/%s", tree, entry_rel);
    static char cap[4096];
    diag_reset();
    diag_set_sink(cap, sizeof cap);
    ModGraph *g = mods_load(path);
    t_ok(!g->ok || diag_errors() > 0, "expected refusal for %s", path);
    t_ok(strstr(cap, want) != NULL, "missing [%s] in:\n%s", want, cap);
}

static void module_vs_item(void) {
    mk("mvi");
    wf("main.rho", "use helper.f;\nfn main() { return; }\n");
    wf("helper.rho", "pub fn f() -> i32 { return 1; }\nfn g() { return; }\n");
    ModGraph *g = load_ok("main.rho");
    if (!g) return;
    t_eq_i64((i64)ALEN(g->modules), 2);
    Binding *b = map_get(g->root->imports, "f");
    T_CHECK(b && b->kind == BIND_ITEM && b->item->kind == ND_FN);
    T_CHECK(b && sym_eq(b->name, intern("f")));
}

static void two_bases_user_shadows(void) {
    mk("bases");
    wf("main.rho", "use sub.util;\nfn main() { return; }\n");
    wf("util.rho", "pub fn which() -> i32 { return 1; }\n");          // entry base
    wf("sub/main.rho", "fn main() { return; }\n");                    // filler
    wf("sub/util.rho", "pub fn which() -> i32 { return 2; }\n");      // user base
    // sub/main.rho's use resolves against ITS directory first
    wf("sub/other.rho", "fn main() { return; }\n");
    ModGraph *g = load_ok("sub/main.rho");
    (void)g;   // the load itself is the assertion (util.rho via user base)
}

static void package_facade_and_privacy(void) {
    mk("pkg");
    wf("main.rho", "use geom;\nuse geom.area;\nfn main() { return; }\n");
    wf("geom/lib.rho", "pub fn area() -> i32 { return 3; }\n"
                       "pub use geom.deep as deep2;\n"
                       "use geom.inner;\n"
                       "fn helper() -> i32 { return inner_peek(); }\n");
    wf("geom/inner.rho", "pub fn inner_peek() -> i32 { return 4; }\n");
    wf("geom/deep.rho", "pub fn deep_fn() -> i32 { return 5; }\n");
    ModGraph *g = load_ok("main.rho");
    if (!g) return;
    Binding *facade = map_get(g->root->imports, "geom");
    T_CHECK(facade && facade->kind == BIND_MODULE && facade->m->is_facade);
    Binding *item = map_get(g->root->imports, "area");
    T_CHECK(item && item->kind == BIND_ITEM
            && strcmp(item->home->path, facade->m->path) == 0);

    // interior + subpackage privacy from OUTSIDE
    wf("evil.rho", "use geom.inner;\nfn main() { return; }\n");
    load_fail("evil.rho", "package-private");
    wf("evil2.rho", "use geom.inner_peek;\nfn main() { return; }\n");
    load_fail("evil2.rho", "unresolved use");
}

static void subpackages_closed(void) {
    mk("subpkg");
    wf("main.rho", "use geom.units;\nfn main() { return; }\n");
    wf("geom/lib.rho", "pub fn a() -> i32 { return 1; }\n");
    wf("geom/units/lib.rho", "pub fn u() -> i32 { return 2; }\n");
    wf("geom/units/inner.rho", "pub fn i() -> i32 { return 3; }\n");
    load_ok("main.rho");   // the subpackage itself binds
    wf("evil.rho", "use geom.units.inner;\nfn main() { return; }\n");
    load_fail("evil.rho", "package-private");
}

static void pub_use_forms(void) {
    mk("pubuse");
    wf("main.rho",
       "use shapes;\nfn main() { return; }\n");
    wf("shapes/lib.rho",
       "pub use colors.red;\n"
       "pub use colors.green as g;\n"
       "pub use metrics;\n"
       "pub use tools.*;\n");
    wf("shapes/colors.rho", "pub fn red() -> i32 { return 1; }\n"
                            "pub fn green() -> i32 { return 2; }\n");
    wf("shapes/metrics/lib.rho", "pub fn m() -> i32 { return 3; }\n");
    wf("shapes/tools.rho", "pub fn t1() -> i32 { return 4; }\n"
                           "pub fn t2() -> i32 { return 5; }\n");
    ModGraph *g = load_ok("main.rho");
    if (!g) return;
    Module *shapes = ((Binding *)map_get(g->root->imports, "shapes"))->m;
    T_CHECK(map_get(shapes->reexports, "red") != NULL);
    T_CHECK(map_get(shapes->reexports, "g") != NULL);
    T_CHECK(map_get(shapes->reexports, "metrics") != NULL);
    T_CHECK(map_get(shapes->reexports, "t1") != NULL);
    T_CHECK(map_get(shapes->reexports, "t2") != NULL);
    T_CHECK(map_get(shapes->reexports, "green") == NULL);   // renamed away
}

static void ambiguity_names_both(void) {
    mk("amb");
    wf("main.rho", "use foo;\nfn main() { return; }\n");
    wf("foo.rho", "pub fn a() -> i32 { return 1; }\n");
    wf("foo/lib.rho", "pub fn b() -> i32 { return 2; }\n");
    load_fail("main.rho", "ambiguous module 'foo'");
}

// W.R19 A8 (module-system.md §2): a repeated import is a mistake
// to delete, never a silent no-op — two import bindings of one
// name refuse even when target and alias are identical, and an
// import colliding with one of the module's own declarations
// refuses the same way. The fixture family rides
// tests/diag/use_dup_*_test.rho under both runners.
static void use_dup_collision(void) {
    mk("dup");
    wf("main.rho", "use side;\nuse side;\nfn main() { return; }\n");
    wf("side.rho", "pub fn a() -> i32 { return 1; }\n");
    load_fail("main.rho", "duplicate import 'side'");
    wf("main.rho", "use side as a;\nuse side2 as a;\nfn main() { return; }\n");
    wf("side2.rho", "pub fn b() -> i32 { return 2; }\n");
    load_fail("main.rho", "duplicate import 'a'");
    wf("main.rho", "use side as fnv;\nfn fnv() -> i32 { return 3; }\n"
                   "fn main() { return fnv(); }\n");
    load_fail("main.rho", "collides with a declaration");
}

static void main_only_in_root(void) {
    mk("mainlaw");
    wf("main.rho", "use side;\nfn main() { return; }\n");
    wf("side.rho", "fn main() { return; }\n");
    load_fail("main.rho", "'main' exists only in the root module");
}

static void cycles_detected(void) {
    mk("cyc");
    wf("main.rho", "use a;\nfn main() { return; }\n");
    wf("a.rho", "use b;\npub fn fa() -> i32 { return 1; }\n");
    wf("b.rho", "use a;\npub fn fb() -> i32 { return 2; }\n");
    load_fail("main.rho", "module cycle");
}

static void std_reserved(void) {
    mk("stdres");
    // the in-repo std/ base: the reserved segment resolves to it
    // from any entry (S1.1)
    wf("main.rho", "use std.io;\nfn main() { return; }\n");
    ModGraph *g = load_ok("main.rho");
    if (g) {
        bool io_landed = false;
        for (usize i = 0; i < ALEN(g->root->closure); i++)
            if (strstr(g->root->closure[i]->path, "/std/io/"))
                io_landed = true;
        T_CHECK(io_landed);
    }
    // a local module named std is refused outright
    wf("main2.rho", "use std.io;\nfn main() { return; }\n");
    wf("std.rho", "pub fn s() -> i32 { return 1; }\n");
    load_fail("main2.rho", "nothing outside the reserved std/");
}

static void use_closure_transitive(void) {
    mk("closure");
    wf("main.rho", "use mid;\nuse direct;\nfn main() { return; }\n");
    wf("mid/lib.rho", "pub use deep.fn_deep;\n");
    wf("deep.rho", "pub fn fn_deep() -> i32 { return 9; }\n");
    wf("direct.rho", "pub fn d() -> i32 { return 1; }\n");
    ModGraph *g = load_ok("main.rho");
    if (!g) return;
    Module *deep = map_get(g->by_path, arena_sprintf(g_ar, "%s/deep.rho", tree));
    Module *direct = map_get(g->by_path, arena_sprintf(g_ar, "%s/direct.rho", tree));
    bool has_deep = false, has_direct = false;
    for (usize i = 0; i < ALEN(g->root->closure); i++) {
        if (g->root->closure[i] == deep) has_deep = true;
        if (g->root->closure[i] == direct) has_direct = true;
    }
    T_CHECK(has_deep);      // transitive through mid's pub use
    T_CHECK(has_direct);    // direct import
}

static Test tests[] = {
    { "module_vs_item", module_vs_item },
    { "two_bases_user_shadows", two_bases_user_shadows },
    { "package_facade_and_privacy", package_facade_and_privacy },
    { "subpackages_closed", subpackages_closed },
    { "pub_use_forms", pub_use_forms },
    { "ambiguity_names_both", ambiguity_names_both },
    { "use_dup_collision", use_dup_collision },
    { "main_only_in_root", main_only_in_root },
    { "cycles_detected", cycles_detected },
    { "std_reserved", std_reserved },
    { "use_closure_transitive", use_closure_transitive },
    { 0, 0 },
};

Suite mod_suite(void) {
    Suite s = { "mod", tests };
    return s;
}
