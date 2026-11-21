// pkgtest.c — Phase P white-box rows: manifest law, sha256 vectors,
// install/lock round-trips, the refusal catalog, the vendor base.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "pkg.h"
#include "selftest.h"

#include <sys/stat.h>
#include <unistd.h>

// ---- helpers ----------------------------------------------------------------

static bool fexists_read(const char *p) {
    struct stat st;
    return stat(p, &st) == 0;
}

// the freshly built binary, absolute (tests chdir through system())
static const char *repo_rho(void) {
    static char *rho;
    if (!rho) {
        char buf[4096];
        if (!getcwd(buf, sizeof buf)) return "./build/rho";
        rho = arena_sprintf(g_ar, "%s/build/rho", buf);
    }
    return rho;
}

static const char *repo_rho_pkg(void) {
    static char *p;
    if (!p) p = arena_sprintf(g_ar, "%s-pkg", repo_rho());
    return p;
}

static char *troot(void) {
    char tmpl[] = "/tmp/rho-pkgtest-XXXXXX";
    char *d = mkdtemp(tmpl);
    t_ok(d != NULL, "mkdtemp failed");
    return arena_strdup(g_ar, d);
}

static void wfile(const char *path, const char *text) {
    FILE *f = fopen(path, "wb");
    t_ok(f != NULL, "cannot write %s", path);
    if (!f) return;
    fwrite(text, 1, strlen(text), f);
    fclose(f);
}

static void must_mkdir(const char *path) {
    t_ok(mkdir(path, 0755) == 0, "mkdir %s failed", path);
}

static char *rfile(const char *path) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    char *buf = arena_alloc(g_ar, (usize)n + 1, 1);
    if (n > 0) fread(buf, 1, (usize)n, f);
    buf[n] = '\0';
    fclose(f);
    return buf;
}

static bool has(const char *hay, const char *needle) {
    return hay && strstr(hay, needle) != NULL;
}

// run a shell command; returns its exit status
static int sh(const char *cmd) {
    return system(cmd);
}

// ---- rows --------------------------------------------------------------------

static void sha256_vectors(void) {
    Sha256 s;
    u8 d[32];
    char hex[65];
    sha256_init(&s);
    sha256_update(&s, "abc", 3);
    sha256_final(&s, d);
    sha256_hex(d, hex);
    t_eq_str(hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

    sha256_init(&s);
    sha256_final(&s, d);
    sha256_hex(d, hex);
    t_eq_str(hex, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");

    // 1,000,000 x 'a' — the long-input boundary
    sha256_init(&s);
    char chunk[1000];
    memset(chunk, 'a', sizeof chunk);
    for (int i = 0; i < 1000; i++) sha256_update(&s, chunk, sizeof chunk);
    sha256_final(&s, d);
    sha256_hex(d, hex);
    t_eq_str(hex, "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
}

static void manifest_roundtrip(void) {
    const char *text =
        "name = \"app\"\n"
        "version = \"0.1.0\"\n"
        "\n"
        "[deps]\n"
        "aaa = { path = \"../aaa\" }\n"
        "zzz = { git = \"https://example.com/z.git\", rev = \"v3\" }\n";
    Manifest m;
    char *e = pkg_manifest_parse(text, &m);
    t_ok(e == NULL, "parse failed: %s", e ? e : "");
    if (e) return;
    t_eq_str(m.name, "app");
    t_eq_i64((i64)ALEN(m.deps), 2);
    t_eq_str(m.deps[0].name, "aaa");
    t_eq_str(m.deps[0].path, "../aaa");
    t_eq_str(m.deps[1].git_url, "https://example.com/z.git");
    t_eq_str(m.deps[1].git_rev, "v3");
    // the writer's output re-parses to the same manifest and writes
    // byte-identically (the fixpoint law)
    char *w1 = pkg_manifest_write(&m);
    Manifest m2;
    e = pkg_manifest_parse(w1, &m2);
    t_ok(e == NULL, "re-parse failed: %s", e ? e : "");
    if (e) return;
    t_eq_str(pkg_manifest_write(&m2), w1);
    t_eq_str(w1, text);
}

static void manifest_refusals(void) {
    struct { const char *text; const char *want; } cases[] = {
        { "version = \"1\"\n", "missing name" },
        { "name = \"a\"\n", "missing version" },
        { "name = \"a\"\nversion = \"1\"\nnope = \"x\"\n", "unknown key 'nope'" },
        { "name = \"a\"\nversion = \"1\"\n[other]\n", "unknown section" },
        { "name = \"a\"\nversion = \"1\"\n[deps]\nd = { }\n", "has no source" },
        { "name = \"a\"\nversion = \"1\"\n[deps]\nd = { path = \"x\", git = \"y\" }\n",
          "both path and git" },
        { "name = \"a\"\nversion = \"1\"\n[deps]\nd = { path = \"x\" }\nd = { path = \"y\" }\n",
          "duplicate dependency 'd'" },
        { "name = \"a\"\nversion = \"1\"\n[deps]\nd = { path = \"x\"\n", "unterminated table" },
        { "name = \"a\"\nversion = \"1\"\nx = 3\n", "expects one quoted string" },
    };
    for (usize i = 0; i < sizeof cases / sizeof cases[0]; i++) {
        Manifest m;
        char *e = pkg_manifest_parse(cases[i].text, &m);
        t_ok(e != NULL && has(e, cases[i].want),
             "case %zu: want '%s', got '%s'", i, cases[i].want, e ? e : "(ok)");
    }
}

static void init_add_law(void) {
    char *root = troot();
    char *toml = arena_sprintf(g_ar, "%s/rho.toml", root);
    char *libs = arena_sprintf(g_ar, "%s/libs", root);

    char *e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init: %s", e ? e : "");
    e = pkg_cmd_init(root, "again");
    t_ok(has(e, "already exists"), "init twice refuses");
    t_eq_str(rfile(toml), "name = \"app\"\nversion = \"0.1.0\"\n");
    e = pkg_cmd_init(troot(), "Bad-Name");
    t_ok(has(e, "not a package name"), "bad name refuses");

    must_mkdir(libs);
    must_mkdir(arena_sprintf(g_ar, "%s/b", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/a", libs));
    wfile(arena_sprintf(g_ar, "%s/b/lib.rho", libs), "pub fn hi() -> i32 { 1 }\n");
    wfile(arena_sprintf(g_ar, "%s/a/lib.rho", libs), "pub fn hi() -> i32 { 2 }\n");

    e = pkg_cmd_add(root, "libs/b", NULL);
    t_ok(e == NULL, "add b: %s", e ? e : "");
    e = pkg_cmd_add(root, "libs/a", NULL);
    t_ok(e == NULL, "add a: %s", e ? e : "");
    t_eq_str(rfile(toml),
             "name = \"app\"\nversion = \"0.1.0\"\n\n[deps]\na = { path = \"libs/a\" }\nb = { path = \"libs/b\" }\n");

    e = pkg_cmd_add(root, "libs/a", NULL);
    t_ok(has(e, "already recorded"), "dup add refuses");
    e = pkg_cmd_add(root, "libs/none", NULL);
    t_ok(has(e, "not a package directory"), "missing path refuses");
    must_mkdir(arena_sprintf(g_ar, "%s/nolib", libs));   // a dir without lib.rho
    e = pkg_cmd_add(root, "libs/nolib", NULL);
    t_ok(has(e, "not a package directory"), "no facade refuses");
    must_mkdir(arena_sprintf(g_ar, "%s/std", libs));
    wfile(arena_sprintf(g_ar, "%s/std/lib.rho", libs), "");
    e = pkg_cmd_add(root, "libs/std", NULL);
    t_ok(has(e, "std is reserved"), "std add refuses");
}

// root -> libs/a (a itself deps ../c); planted junk excluded by copy
static void install_and_lock(void) {
    char *root = troot();
    char *libs = arena_sprintf(g_ar, "%s/libs", root);
    must_mkdir(libs);
    must_mkdir(arena_sprintf(g_ar, "%s/c", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/c/deep", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/a", libs));
    wfile(arena_sprintf(g_ar, "%s/c/lib.rho", libs), "pub fn c() -> i32 { 3 }\n");
    wfile(arena_sprintf(g_ar, "%s/c/deep/inner.rho", libs), "");
    must_mkdir(arena_sprintf(g_ar, "%s/a/vendor", libs));   // stale inner vendor
    wfile(arena_sprintf(g_ar, "%s/a/vendor/junk", libs), "junk\n");
    wfile(arena_sprintf(g_ar, "%s/a/.git", libs), "fake\n");
    wfile(arena_sprintf(g_ar, "%s/a/rho.toml", libs),
          "name = \"a\"\nversion = \"0.2.0\"\n\n[deps]\nc = { path = \"../c\" }\n");
    wfile(arena_sprintf(g_ar, "%s/a/lib.rho", libs),
          "use c: cc;\npub fn a() -> i32 { cc() }\n");

    char *e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    e = pkg_cmd_add(root, "libs/a", NULL);
    t_ok(e == NULL, "add a");

    e = pkg_cmd_install(root);
    t_ok(e == NULL, "install: %s", e ? e : "");
    char *va = arena_sprintf(g_ar, "%s/vendor/a", root);
    char *vc = arena_sprintf(g_ar, "%s/vendor/c", root);
    t_ok(fexists_read(va), "vendor/a materialized");
    t_ok(fexists_read(vc), "vendor/c materialized (transitive, flat)");
    t_eq_str(rfile(arena_sprintf(g_ar, "%s/rho.toml", va)),
             "name = \"a\"\nversion = \"0.2.0\"\n\n[deps]\nc = { path = \"../c\" }\n");
    t_ok(fexists_read(arena_sprintf(g_ar, "%s/deep/inner.rho", vc)),
         "nested dirs copied");
    t_ok(!fexists_read(arena_sprintf(g_ar, "%s/a/vendor/junk", va)),
         "stale inner vendor/ excluded");
    t_ok(!fexists_read(arena_sprintf(g_ar, "%s/a/.git", va)), ".git excluded");

    // the lock is deterministic: same tree -> identical bytes
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock: %s", e ? e : "");
    char *l1 = rfile(arena_sprintf(g_ar, "%s/rho.lock", root));
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock 2");
    t_eq_str(rfile(arena_sprintf(g_ar, "%s/rho.lock", root)), l1);
    t_ok(has(l1, "name = \"a\"\n") && has(l1, "name = \"c\"\n"), "both locked");
    t_ok(has(l1, "via = \"a\"\n"), "transitive provenance recorded");
    t_ok(l1 && strstr(l1, "name = \"a\"") < strstr(l1, "name = \"c\""),
         "sorted by name");

    // a content change moves the digest (the lock tracks the tree)
    wfile(arena_sprintf(g_ar, "%s/lib.rho", vc), "pub fn c() -> i32 { 4 }\n");
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock 3");
    t_ok(strcmp(rfile(arena_sprintf(g_ar, "%s/rho.lock", root)), l1) != 0,
         "digest moved with content");

    // vendor rebuilds from the manifest (deterministic re-materialize)
    e = pkg_cmd_vendor(root);
    t_ok(e == NULL, "vendor: %s", e ? e : "");
    t_eq_str(rfile(arena_sprintf(g_ar, "%s/lib.rho", vc)), "pub fn c() -> i32 { 3 }\n");
}

// fexists_read moved to the helpers block above

static void refusal_catalog(void) {
    // cycle: a -> b -> a
    char *root = troot();
    char *libs = arena_sprintf(g_ar, "%s/libs", root);
    must_mkdir(libs);
    must_mkdir(arena_sprintf(g_ar, "%s/a", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/b", libs));
    wfile(arena_sprintf(g_ar, "%s/a/lib.rho", libs), "pub fn a() -> i32 { 1 }\n");
    wfile(arena_sprintf(g_ar, "%s/b/lib.rho", libs), "pub fn b() -> i32 { 2 }\n");
    wfile(arena_sprintf(g_ar, "%s/a/rho.toml", libs),
          "name = \"a\"\nversion = \"0.1.0\"\n\n[deps]\nb = { path = \"../b\" }\n");
    wfile(arena_sprintf(g_ar, "%s/b/rho.toml", libs),
          "name = \"b\"\nversion = \"0.1.0\"\n\n[deps]\na = { path = \"../a\" }\n");
    char *e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    e = pkg_cmd_add(root, "libs/a", NULL);
    t_ok(e == NULL, "add");
    e = pkg_cmd_install(root);
    t_ok(has(e, "dependency cycle"), "cycle refuses: %s", e ? e : "(ok)");

    // escape: a VENDORED package's manifest reaches outside vendor/
    // (install walks the originals — ../../y resolves and copies in;
    // lock reads the vendored frame, where ../../y escapes)
    root = troot();
    libs = arena_sprintf(g_ar, "%s/libs", root);
    must_mkdir(libs);
    must_mkdir(arena_sprintf(g_ar, "%s/x", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/y", root));
    wfile(arena_sprintf(g_ar, "%s/x/lib.rho", libs), "pub fn x() -> i32 { 1 }\n");
    wfile(arena_sprintf(g_ar, "%s/x/rho.toml", libs),
          "name = \"x\"\nversion = \"0.1.0\"\n\n[deps]\ny = { path = \"../../y\" }\n");
    wfile(arena_sprintf(g_ar, "%s/y/lib.rho", root), "pub fn y() -> i32 { 2 }\n");
    e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    e = pkg_cmd_add(root, "libs/x", NULL);
    t_ok(e == NULL, "add");
    e = pkg_cmd_install(root);
    t_ok(e == NULL, "install (originals resolve ../../y): %s", e ? e : "");
    e = pkg_cmd_lock(root);
    t_ok(has(e, "escapes the vendor tree"), "escape refuses: %s", e ? e : "(ok)");

    // duplicate name from two DIFFERENT sources (the identity law:
    // one name, one resolved directory — a diamond of the same
    // package is legal, a collision is not)
    root = troot();
    libs = arena_sprintf(g_ar, "%s/libs", root);
    must_mkdir(libs);
    must_mkdir(arena_sprintf(g_ar, "%s/p", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/q", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/other", libs));
    wfile(arena_sprintf(g_ar, "%s/p/lib.rho", libs), "pub fn p() -> i32 { 1 }\n");
    wfile(arena_sprintf(g_ar, "%s/q/lib.rho", libs), "pub fn q() -> i32 { 2 }\n");
    wfile(arena_sprintf(g_ar, "%s/other/lib.rho", libs), "pub fn p() -> i32 { 3 }\n");
    wfile(arena_sprintf(g_ar, "%s/q/rho.toml", libs),
          "name = \"q\"\nversion = \"0.1.0\"\n\n[deps]\np = { path = \"../other\" }\n");
    e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    e = pkg_cmd_add(root, "libs/p", "p");
    t_ok(e == NULL, "add p");
    e = pkg_cmd_add(root, "libs/q", NULL);
    t_ok(e == NULL, "add q");
    e = pkg_cmd_install(root);
    t_ok(has(e, "duplicate package 'p'"), "dup name refuses: %s", e ? e : "(ok)");

    // an honest diamond (same package, two dependers) is legal
    root = troot();
    libs = arena_sprintf(g_ar, "%s/libs", root);
    must_mkdir(libs);
    must_mkdir(arena_sprintf(g_ar, "%s/p", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/q", libs));
    wfile(arena_sprintf(g_ar, "%s/p/lib.rho", libs), "pub fn p() -> i32 { 1 }\n");
    wfile(arena_sprintf(g_ar, "%s/q/lib.rho", libs), "pub fn q() -> i32 { 2 }\n");
    wfile(arena_sprintf(g_ar, "%s/q/rho.toml", libs),
          "name = \"q\"\nversion = \"0.1.0\"\n\n[deps]\np = { path = \"../p\" }\n");
    e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    e = pkg_cmd_add(root, "libs/p", "p");
    t_ok(e == NULL, "add p");
    e = pkg_cmd_add(root, "libs/q", NULL);
    t_ok(e == NULL, "add q");
    e = pkg_cmd_install(root);
    t_ok(e == NULL, "install diamonds cleanly: %s", e ? e : "");
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "the honest diamond locks: %s", e ? e : "");

    // a git dep that was never fetched: lock refuses by name
    root = troot();
    e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    e = pkg_cmd_add(root, "https://example.com/nothere.git", "v1");
    t_ok(e == NULL, "add git: %s", e ? e : "");
    e = pkg_cmd_lock(root);
    t_ok(has(e, "not installed"), "unfetched git refuses: %s", e ? e : "(ok)");
}

static void build_discipline(void) {
    char *root = troot();
    char *libs = arena_sprintf(g_ar, "%s/libs", root);
    must_mkdir(libs);
    must_mkdir(arena_sprintf(g_ar, "%s/greet", libs));
    wfile(arena_sprintf(g_ar, "%s/greet/lib.rho", libs),
          "pub fn hi() -> i32 { 7 }\n");
    wfile(arena_sprintf(g_ar, "%s/main.rho", root),
          "use greet.hi;\nfn main() { printf(\"{}\\n\", hi()); }\n");
    char *e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    e = pkg_cmd_add(root, "libs/greet", NULL);
    t_ok(e == NULL, "add");

    // no lock yet: the check passes (nothing pinned)
    e = pkg_build_check(arena_sprintf(g_ar, "%s/main.rho", root));
    t_ok(e == NULL, "no-lock pass: %s", e ? e : "");

    // lock names greet but vendor/ is empty -> the named refusal
    e = pkg_cmd_lock(root);
    t_ok(has(e, "not installed"), "lock before install refuses");
    e = pkg_cmd_install(root);
    t_ok(e == NULL, "install");
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock: %s", e ? e : "");
    e = pkg_build_check(arena_sprintf(g_ar, "%s/main.rho", root));
    t_ok(e == NULL, "locked+vendored pass: %s", e ? e : "");

    // break the discipline: name a package vendor/ does not carry
    char *lock = rfile(arena_sprintf(g_ar, "%s/rho.lock", root));
    wfile(arena_sprintf(g_ar, "%s/rho.lock", root),
          arena_sprintf(g_ar, "%s[[package]]\nname = \"ghost\"\nsource = \"path:x\"\n"
                              "digest = \"sha256:%s\"\nfiles = 0\n", lock, "00"));
    e = pkg_build_check(arena_sprintf(g_ar, "%s/main.rho", root));
    t_ok(has(e, "locked but not vendored"), "ghost refuses: %s", e ? e : "");

    // entry outside any package refuses
    e = pkg_build_check("/tmp/definitely-not-a-pkg-x/main.rho");
    t_ok(has(e, "no rho.toml above"), "no package refuses: %s", e ? e : "");
}

// The end-to-end: `rho build` consumes vendor/ through the loader's
// new base; the interior privacy law holds; artifacts are
// deterministic; `rho pkg build` enforces the lock.
static void vendor_base_e2e(void) {
    char *root = troot();
    char *libs = arena_sprintf(g_ar, "%s/libs", root);
    must_mkdir(libs);
    must_mkdir(arena_sprintf(g_ar, "%s/greet", libs));
    must_mkdir(arena_sprintf(g_ar, "%s/greet/src", libs));
    wfile(arena_sprintf(g_ar, "%s/greet/lib.rho", libs),
          "pub fn hi() -> i32 { 7 }\n");
    wfile(arena_sprintf(g_ar, "%s/greet/src/inner.rho", libs),
          "pub fn secret() -> i32 { 1 }\n");
    wfile(arena_sprintf(g_ar, "%s/main.rho", root),
          "use greet.hi;\nfn main() { printf(\"{}\\n\", hi()); }\n");
    wfile(arena_sprintf(g_ar, "%s/main2.rho", root),
          "use greet.src.inner;\nfn main() { printf(\"{}\\n\", secret()); }\n");
    char *e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    e = pkg_cmd_add(root, "libs/greet", NULL);
    t_ok(e == NULL, "add");
    e = pkg_cmd_install(root);
    t_ok(e == NULL, "install");
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock");

    char *cmd = arena_sprintf(g_ar,
                              "cd '%s' && '%s' run main.rho > run.out 2> run.err",
                              root, repo_rho());
    t_eq_i64((i64)sh(cmd), 0);
    t_eq_str(rfile(arena_sprintf(g_ar, "%s/run.out", root)), "7\n");

    // determinism: two builds byte-identical
    sh(arena_sprintf(g_ar, "cd '%s' && '%s' build main.rho -o a1.wasm", root, repo_rho()));
    sh(arena_sprintf(g_ar, "cd '%s' && '%s' build main.rho -o a2.wasm", root, repo_rho()));
    t_eq_i64((i64)sh(arena_sprintf(g_ar, "cmp -s '%s/a1.wasm' '%s/a2.wasm'", root, root)), 0);

    // interior privacy: package-private even through vendor/
    int rc = sh(arena_sprintf(g_ar,
                              "cd '%s' && '%s' check main2.rho > m2.out 2>&1", root, repo_rho()));
    t_ok(rc != 0, "privacy refusal exits nonzero");
    t_ok(has(rfile(arena_sprintf(g_ar, "%s/m2.out", root)), "package-private"),
         "the privacy diagnostic names the law");

    // pkg build under the lock; the lock broken -> exit 2
    rc = sh(arena_sprintf(g_ar, "cd '%s' && '%s' pkg build main.rho -o p.wasm",
                          root, repo_rho()));
    t_eq_i64((i64)rc, 0);
    sh(arena_sprintf(g_ar, "cd '%s' && rm -rf vendor/greet", root));
    rc = sh(arena_sprintf(g_ar,
                          "cd '%s' && '%s' pkg build main.rho -o p.wasm > pb.out 2>&1",
                          root, repo_rho()));
    t_ok(rc == 2 * 256, "pkg build exits 2 when the lock is broken (got %d)", rc);
    t_ok(has(rfile(arena_sprintf(g_ar, "%s/pb.out", root)), "locked but not vendored"),
         "the discipline diagnostic");

    // the rho-pkg alias routes as `rho pkg`
    rc = sh(arena_sprintf(g_ar, "cd '%s' && '%s' install", root, repo_rho_pkg()));
    t_eq_i64((i64)rc, 0);
    t_ok(fexists_read(arena_sprintf(g_ar, "%s/vendor/greet/lib.rho", root)),
         "alias re-installed");
}

// ---- D2e cut 3: the [native] manifest rows + the .pc-locking arc -------------

// the manifest's [native] section: round-trip, the sorted law, the
// named refusals
static void native_manifest(void) {
    Manifest m;
    char *e = pkg_manifest_parse(
        "name = \"app\"\nversion = \"0.1.0\"\n"
        "\n[deps]\n"
        "\n[native]\n"
        "zlib = { dylib = \"/lib/libz.so.1\" }\n"
        "demo = { pc = \"native/demo.pc\" }\n",
        &m);
    t_ok(e == NULL, "native manifest parses: %s", e ? e : "");
    t_eq_i64((i64)ALEN(m.natives), 2);
    t_eq_str(m.natives[0].name, "demo");   // the sorted law
    t_eq_str(m.natives[0].pc, "native/demo.pc");
    t_ok(m.natives[0].dylib == NULL, "pc row carries no dylib");
    t_eq_str(m.natives[1].name, "zlib");
    t_eq_str(m.natives[1].dylib, "/lib/libz.so.1");
    char *w = pkg_manifest_write(&m);
    t_eq_str(w,
             "name = \"app\"\nversion = \"0.1.0\"\n"
             "\n[native]\n"
             "demo = { pc = \"native/demo.pc\" }\n"
             "zlib = { dylib = \"/lib/libz.so.1\" }\n");

    const char *bads[] = {
        // unknown key
        "name = \"a\"\nversion = \"1\"\n\n[native]\nx = { lib = \"y\" }\n",
        "native key",
        // both dylib and pc
        "name = \"a\"\nversion = \"1\"\n\n[native]\nx = { dylib = \"y\", pc = \"z\" }\n",
        "both dylib and pc",
        // no source
        "name = \"a\"\nversion = \"1\"\n\n[native]\nx = { }\n",
        "has no source",
        // illegal name
        "name = \"a\"\nversion = \"1\"\n\n[native]\nX-y = { dylib = \"y\" }\n",
        "not a library name",
        // std reserved
        "name = \"a\"\nversion = \"1\"\n\n[native]\nstd = { dylib = \"y\" }\n",
        "std is reserved",
        // duplicate
        "name = \"a\"\nversion = \"1\"\n\n[native]\nx = { dylib = \"y\" }\nx = { dylib = \"z\" }\n",
        "duplicate native",
        // a dep table in the native section
        "name = \"a\"\nversion = \"1\"\n\n[native]\nx = { path = \"y\" }\n",
        "unknown native key",
        // a native table in deps
        "name = \"a\"\nversion = \"1\"\n\n[deps]\nx = { dylib = \"y\" }\n",
        "unknown dep key",
    };
    for (usize i = 0; i < sizeof bads / sizeof bads[0]; i += 2) {
        e = pkg_manifest_parse(bads[i], &m);
        t_ok(has(e, bads[i + 1]), "refusal '%s': %s", bads[i + 1], e ? e : "");
    }

    // the add verb round-trips the native rows (load + rewrite)
    char *root = troot();
    e = pkg_cmd_init(root, "app");
    t_ok(e == NULL, "init");
    wfile(arena_sprintf(g_ar, "%s/rho.toml", root),
          "name = \"app\"\nversion = \"0.1.0\"\n\n[native]\nd = { pc = \"d.pc\" }\n");
    e = pkg_cmd_add(root, "libs/never-copied", "later");
    t_ok(e != NULL, "add still refuses a bad path");
    t_eq_str(rfile(arena_sprintf(g_ar, "%s/rho.toml", root)),
             "name = \"app\"\nversion = \"0.1.0\"\n\n[native]\nd = { pc = \"d.pc\" }\n");
}

// a tiny helper: the system's own sha256 of a file (cross-checks the
// lock's digest against an independent tool)
static bool sys_sha256(const char *path, char out[65]) {
    char *cmd = arena_sprintf(g_ar,
                              "(sha256sum '%s' 2>/dev/null || shasum -a 256 '%s') "
                              "| cut -d' ' -f1", path, path);
    FILE *f = popen(cmd, "r");
    if (!f) return false;
    char buf[128];
    usize n = fread(buf, 1, sizeof buf - 1, f);
    buf[n] = '\0';
    pclose(f);
    char *nl = strchr(buf, '\n');
    if (nl) *nl = '\0';
    if (strlen(buf) != 64) return false;
    memcpy(out, buf, 65);
    return true;
}

// the lockfile's [[native]] rows: the soname through the .pc, the
// content digest, determinism, the named refusals
static void native_lock_rows(void) {
    char *root = troot();
    must_mkdir(arena_sprintf(g_ar, "%s/native", root));
    wfile(arena_sprintf(g_ar, "%s/native/libdemo.so", root), "fake-demo-so-bytes");
    wfile(arena_sprintf(g_ar, "%s/native/demo.pc", root),
          "# rho native library metadata (D2e cut 1) - the consumer's link row. DO NOT EDIT.\n"
          "name=demo\nsoname=libdemo.so\nexports=rho_add rho_scale\nversion=0.4.0-dev\n");
    wfile(arena_sprintf(g_ar, "%s/native/libz.so.1", root), "fake-zlib-bytes");
    wfile(arena_sprintf(g_ar, "%s/rho.toml", root),
          "name = \"app\"\nversion = \"0.1.0\"\n"
          "\n[native]\n"
          "zlib = { dylib = \"native/libz.so.1\" }\n"
          "demo = { pc = \"native/demo.pc\" }\n");

    char *e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock: %s", e ? e : "");
    char *l1 = rfile(arena_sprintf(g_ar, "%s/rho.lock", root));
    t_ok(has(l1, "[[native]]\nname = \"demo\""), "demo locked");
    t_ok(has(l1, "source = \"pc:native/demo.pc\""), "the pc source as written");
    t_ok(has(l1, "soname = \"libdemo.so\""), "the soname through the .pc");
    t_ok(has(l1, "[[native]]\nname = \"zlib\""), "zlib locked");
    t_ok(has(l1, "source = \"dylib:native/libz.so.1\""), "the dylib source");
    t_ok(has(l1, "soname = \"libz.so.1\""), "the dylib soname is the basename");
    t_ok(strstr(l1, "name = \"demo\"") < strstr(l1, "name = \"zlib\""),
         "native rows sorted by name");
    t_ok(has(l1, "size = 18"), "the demo size row");

    // the digest cross-checks against the system's own tool
    char hex[65];
    t_ok(sys_sha256(arena_sprintf(g_ar, "%s/native/libdemo.so", root), hex),
         "the system sha256 answered");
    char *want = arena_sprintf(g_ar, "sha256:%s", hex);
    t_ok(has(l1, want), "the digest is the file's own sha256");

    // determinism: same tree -> byte-identical lock
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock 2");
    t_eq_str(rfile(arena_sprintf(g_ar, "%s/rho.lock", root)), l1);

    // the content moves -> the digest moves
    wfile(arena_sprintf(g_ar, "%s/native/libdemo.so", root), "fake-demo-so-BYTES");
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock 3");
    t_ok(strcmp(rfile(arena_sprintf(g_ar, "%s/rho.lock", root)), l1) != 0,
         "digest moved with content");

    // the named refusals
    wfile(arena_sprintf(g_ar, "%s/rho.toml", root),
          "name = \"app\"\nversion = \"0.1.0\"\n\n[native]\nx = { dylib = \"gone.so\" }\n");
    e = pkg_cmd_lock(root);
    t_ok(has(e, "gone.so") && has(e, "is missing"),
         "missing library refuses: %s", e ? e : "");
    wfile(arena_sprintf(g_ar, "%s/rho.toml", root),
          "name = \"app\"\nversion = \"0.1.0\"\n\n[native]\nx = { pc = \"native/demo.pc\" }\n");
    wfile(arena_sprintf(g_ar, "%s/native/demo.pc", root), "name=demo\nexports=x\n");
    e = pkg_cmd_lock(root);
    t_ok(has(e, "no soname= row"), "the pc without a soname refuses: %s", e ? e : "");
}

// pkg_build_native_rows: the --dylib derivation, the target law, the
// dedup, and the locked rows' hermetic check
static void native_build_rows(void) {
    char *root = troot();
    must_mkdir(arena_sprintf(g_ar, "%s/native", root));
    wfile(arena_sprintf(g_ar, "%s/native/libdemo.so", root), "fake-demo-so-bytes");
    wfile(arena_sprintf(g_ar, "%s/native/demo.pc", root),
          "name=demo\nsoname=libdemo.so\nexports=rho_add\nversion=0.4.0-dev\n");
    wfile(arena_sprintf(g_ar, "%s/native/libz.so.1", root), "fake-zlib-bytes");
    wfile(arena_sprintf(g_ar, "%s/main.rho", root), "fn main() { }\n");
    wfile(arena_sprintf(g_ar, "%s/rho.toml", root),
          "name = \"app\"\nversion = \"0.1.0\"\n"
          "\n[native]\n"
          "zlib = { dylib = \"native/libz.so.1\" }\n"
          "demo = { pc = \"native/demo.pc\" }\n");
    const char *entry = arena_sprintf(g_ar, "%s/main.rho", root);

    // the target law: rows exist but the build is not native-lane
    const char **rows = NULL;
    usize nrows = 0;
    char *e = pkg_build_native_rows(entry, false, NULL, 0, &rows, &nrows);
    t_ok(has(e, "rides --target=native-*"), "wasm refuses native rows: %s", e ? e : "");

    // the derivation: both rows resolve, in manifest order (sorted:
    // demo first), absolute and canonical (realpath — /tmp is
    // /private/tmp on darwin)
    char realroot[4096];
    t_ok(realpath(root, realroot) != NULL, "realpath root");
    e = pkg_build_native_rows(entry, true, NULL, 0, &rows, &nrows);
    t_ok(e == NULL, "resolve: %s", e ? e : "");
    t_eq_i64((i64)nrows, 2);
    t_eq_str(rows[0], arena_sprintf(g_ar, "%s/native/libdemo.so", realroot));
    t_eq_str(rows[1], arena_sprintf(g_ar, "%s/native/libz.so.1", realroot));

    // the CLI dedup: a manifest row resolving to a file the CLI named
    // rides its twin (out keeps only the other row)
    const char *cli[1] = { arena_sprintf(g_ar, "%s/native/libz.so.1", root) };
    e = pkg_build_native_rows(entry, true, cli, 1, &rows, &nrows);
    t_ok(e == NULL, "dedup: %s", e ? e : "");
    t_eq_i64((i64)nrows, 1);
    t_eq_str(rows[0], arena_sprintf(g_ar, "%s/native/libdemo.so", realroot));

    // the lock discipline: locked bytes changed -> the named refusal
    e = pkg_cmd_lock(root);
    t_ok(e == NULL, "lock: %s", e ? e : "");
    wfile(arena_sprintf(g_ar, "%s/native/libz.so.1", root), "moved-zlib-bytes");
    e = pkg_build_native_rows(entry, true, NULL, 0, &rows, &nrows);
    t_ok(has(e, "locked native 'zlib'") && has(e, "digest mismatch"),
         "the changed library refuses: %s", e ? e : "");

    // a missing locked file refuses too (the manifest row's own
    // resolution names it first — the same refusal either way)
    sh(arena_sprintf(g_ar, "rm '%s/native/libz.so.1'", root));
    e = pkg_build_native_rows(entry, true, NULL, 0, &rows, &nrows);
    t_ok(has(e, "zlib") && has(e, "is missing"),
         "the missing library refuses: %s", e ? e : "");

    // an unknown locked source refuses by name
    wfile(arena_sprintf(g_ar, "%s/rho.toml", root),
          "name = \"app\"\nversion = \"0.1.0\"\n");
    wfile(arena_sprintf(g_ar, "%s/rho.lock", root),
          "# rho lockfile v1\ndummy = 1\n\n[[native]]\nname = \"x\"\n"
          "source = \"git:nowhere\"\nsoname = \"x.so\"\n"
          "digest = \"sha256:0000\"\nsize = 1\n");
    e = pkg_build_native_rows(entry, true, NULL, 0, &rows, &nrows);
    t_ok(has(e, "unknown source 'git:nowhere'"), "the unknown source refuses: %s",
         e ? e : "");

    // [[native]] rows never demand vendor/ (the package discipline
    // keeps its own law)
    e = pkg_build_check(entry);
    t_ok(e == NULL, "native rows leave the vendor check alone: %s", e ? e : "");

    // the CLI laws: --dylib on the wasm road refuses by name; the
    // flag never rides the other verbs
    int rc = sh(arena_sprintf(g_ar,
                              "cd '%s' && '%s' build main.rho --dylib=native/libdemo.so "
                              "> dy.out 2>&1", root, repo_rho()));
    t_ok(rc == 2 * 256, "the wasm --dylib refusal exits 2 (got %d)", rc);
    t_ok(has(rfile(arena_sprintf(g_ar, "%s/dy.out", root)), "rides --target=native-*"),
         "the refusal names the law");
    rc = sh(arena_sprintf(g_ar,
                          "cd '%s' && '%s' run main.rho --dylib=x.so > dr.out 2>&1",
                          root, repo_rho()));
    t_ok(rc == 2 * 256, "--dylib is not a run flag (got %d)", rc);
    t_ok(has(rfile(arena_sprintf(g_ar, "%s/dr.out", root)), "is a build flag"),
         "the verb refusal names the law");

    // the system-dylib row's CLI laws: the mac lane alone (the
    // by-name fallback for cache-only system libraries), the
    // wasm road and the other verbs refuse by name
    rc = sh(arena_sprintf(g_ar,
                          "cd '%s' && '%s' build main.rho --system-dylib=/usr/lib/libz.1.dylib "
                          "> sd.out 2>&1", root, repo_rho()));
    t_ok(rc == 2 * 256, "the wasm --system-dylib refusal exits 2 (got %d)", rc);
    t_ok(has(rfile(arena_sprintf(g_ar, "%s/sd.out", root)), "rides the mac native lane"),
         "the mac-lane refusal names the law");
    rc = sh(arena_sprintf(g_ar,
                          "cd '%s' && '%s' run main.rho --system-dylib=x.dylib > sr.out 2>&1",
                          root, repo_rho()));
    t_ok(rc == 2 * 256, "--system-dylib is not a run flag (got %d)", rc);
    t_ok(has(rfile(arena_sprintf(g_ar, "%s/sr.out", root)), "is a build flag"),
         "the verb refusal names the law");
}

Suite pkg_suite(void) {
    static Test tests[] = {
        { "sha256_vectors", sha256_vectors },
        { "manifest_roundtrip", manifest_roundtrip },
        { "manifest_refusals", manifest_refusals },
        { "init_add_law", init_add_law },
        { "install_and_lock", install_and_lock },
        { "refusal_catalog", refusal_catalog },
        { "build_discipline", build_discipline },
        { "vendor_base_e2e", vendor_base_e2e },
        { "native_manifest", native_manifest },
        { "native_lock_rows", native_lock_rows },
        { "native_build_rows", native_build_rows },
        { NULL, NULL },
    };
    return (Suite){ .name = "pkg", .tests = tests };
}
