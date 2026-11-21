// pkg.c — the rho-pkg verbs (Phase P1.1): manifest, lockfile, vendor.
//
// Laws (docs/ecosystem.md §1 + TODO P1.1/P1.2):
//   * a package is a directory behind a lib.rho facade; `std` refuses
//   * installed packages materialize FLAT under vendor/ — a vendored
//     package's `..`-relative references stay sibling-exact there
//   * the lockfile is a pure function of the vendored sources: same
//     tree -> byte-identical bytes (sorted names, content digests)
//   * every refusal is a named diagnostic; the CLI exits 2
//   * a gate run never touches the network: only `install` fetches,
//     and only git dependencies (path deps are local copies)
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "pkg.h"

#include <stdlib.h>
#include <dirent.h>
#include <errno.h>
#include <sys/stat.h>
#include <unistd.h>

// ---- small file helpers (per-unit statics, the mods.c idiom) ---------

static char *pj(const char *a, const char *b) {
    return arena_sprintf(g_ar, "%s/%s", a, b);
}

static bool fexists(const char *p) {
    struct stat st;
    return stat(p, &st) == 0;
}

static bool fdir(const char *p) {
    struct stat st;
    return stat(p, &st) == 0 && S_ISDIR(st.st_mode);
}

static char *read_whole(const char *path, usize *len_out) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    char *buf = arena_alloc(g_ar, (usize)n + 1, 1);
    if (n > 0 && fread(buf, 1, (usize)n, f) != (usize)n) {
        fclose(f);
        return NULL;
    }
    fclose(f);
    buf[n] = '\0';
    if (len_out) *len_out = (usize)n;
    return buf;
}

static char *write_file_atomic(const char *path, const char *text) {
    const char *tmp = arena_sprintf(g_ar, "%s.tmp", path);
    FILE *f = fopen(tmp, "wb");
    if (!f) return arena_sprintf(g_ar, "cannot write '%s'", path);
    usize n = strlen(text);
    if (fwrite(text, 1, n, f) != n) {
        fclose(f);
        return arena_sprintf(g_ar, "cannot write '%s'", path);
    }
    fclose(f);
    if (rename(tmp, path) != 0)
        return arena_sprintf(g_ar, "cannot replace '%s'", path);
    return NULL;
}

// Names never copied, hashed, or fetched: VCS state, the per-root
// regenerated lockfile, vendored subtrees, desktop metadata.
static const char *const SKIPPED[] = { ".git", "vendor", "rho.lock", ".DS_Store" };

static bool skipped_name(const char *n) {
    for (usize i = 0; i < sizeof SKIPPED / sizeof SKIPPED[0]; i++)
        if (strcmp(n, SKIPPED[i]) == 0) return true;
    return false;
}

static int cmp_str(const void *a, const void *b) {
    return strcmp(*(const char *const *)a, *(const char *const *)b);
}

// Sorted arena-owned names of a directory's direct children; the
// deterministic tree walks all start here.
static char **listdir_sorted(const char *dir, usize *n_out) {
    DIR *d = opendir(dir);
    if (!d) return NULL;
    char **names = NULL;
    struct dirent *e;
    while ((e = readdir(d)) != NULL) {
        if (strcmp(e->d_name, ".") == 0 || strcmp(e->d_name, "..") == 0)
            continue;
        char *nm = arena_strdup(g_ar, e->d_name);
        APUSH(names, nm);
    }
    closedir(d);
    usize n = ALEN(names);
    if (n > 1) qsort(names, n, sizeof *names, cmp_str);
    *n_out = n;
    return names;
}

static char *rm_rf(const char *path) {
    if (!fexists(path)) return NULL;
    if (!fdir(path)) {
        if (unlink(path) != 0)
            return arena_sprintf(g_ar, "cannot remove '%s'", path);
        return NULL;
    }
    usize n;
    char **names = listdir_sorted(path, &n);
    if (!names) return arena_sprintf(g_ar, "cannot read '%s'", path);
    for (usize i = 0; i < n; i++) {
        char *e = rm_rf(pj(path, names[i]));
        if (e) return e;
    }
    if (rmdir(path) != 0)
        return arena_sprintf(g_ar, "cannot remove '%s'", path);
    return NULL;
}

// Copy one package tree src -> dst (created), skipping SKIPPED names.
static char *copy_tree(const char *src, const char *dst) {
    if (mkdir(dst, 0755) != 0)
        return arena_sprintf(g_ar, "cannot create '%s'", dst);
    usize n;
    char **names = listdir_sorted(src, &n);
    if (!names) return arena_sprintf(g_ar, "cannot read '%s'", src);
    for (usize i = 0; i < n; i++) {
        if (skipped_name(names[i])) continue;
        const char *s = pj(src, names[i]);
        const char *d = pj(dst, names[i]);
        if (fdir(s)) {
            char *e = copy_tree(s, d);
            if (e) return e;
        } else {
            usize len;
            char *body = read_whole(s, &len);
            if (!body) return arena_sprintf(g_ar, "cannot read '%s'", s);
            FILE *f = fopen(d, "wb");
            if (!f) return arena_sprintf(g_ar, "cannot write '%s'", d);
            if (len > 0 && fwrite(body, 1, len, f) != len) {
                fclose(f);
                return arena_sprintf(g_ar, "cannot write '%s'", d);
            }
            fclose(f);
        }
    }
    return NULL;
}

// ---- manifest ------------------------------------------------------------

static bool legal_name(const char *s) {
    if (!(s[0] == '_' || (s[0] >= 'a' && s[0] <= 'z'))) return false;
    for (usize i = 1; s[i]; i++) {
        char c = s[i];
        if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_') continue;
        return false;
    }
    return true;
}

// Parse one `"..."` value; advances *p past the closing quote.
static bool parse_quoted(const char **p, char **out) {
    const char *s = *p;
    if (s[0] != '"') return false;
    s++;
    const char *start = s;
    while (s[0] && s[0] != '"') s++;
    if (!s[0]) return false;
    *out = arena_strndup(g_ar, start, (usize)(s - start));
    *p = s + 1;
    return true;
}

static char *ltrim_dup(const char *s, usize n) {
    char *r = arena_strndup(g_ar, s, n);
    usize l = strlen(r);
    while (l > 0 && (r[l - 1] == ' ' || r[l - 1] == '\t')) r[--l] = '\0';
    return r;
}

// A line-oriented parser over exactly the writer's grammar. Every
// refusal names the line.
char *pkg_manifest_parse(const char *text, Manifest *out) {
    memset(out, 0, sizeof *out);
    int sec = 0;   // 0 root keys, 1 [deps], 2 [native] (D2e cut 3)
    const char *line_start = text;
    usize lineno = 0;
    while (line_start && line_start[0]) {
        lineno++;
        const char *nl = strchr(line_start, '\n');
        usize len = nl ? (usize)(nl - line_start) : strlen(line_start);
        char *raw = arena_strndup(g_ar, line_start, len);
        char *hash = strchr(raw, '#');
        if (hash) *hash = '\0';
        char *s = raw;
        while (*s == ' ' || *s == '\t' || *s == '\r') s++;
        if (s[0]) {
            if (strcmp(s, "[deps]") == 0) {
                sec = 1;
            } else if (strcmp(s, "[native]") == 0) {
                sec = 2;
            } else if (s[0] == '[') {
                return arena_sprintf(g_ar,
                                     "rho.toml: line %zu: unknown section '%s'", lineno, s);
            } else {
                const char *eq = strchr(s, '=');
                if (!eq)
                    return arena_sprintf(g_ar,
                                         "rho.toml: line %zu: expected key = value", lineno);
                char *key = ltrim_dup(s, (usize)(eq - s));
                const char *v = eq + 1;
                while (*v == ' ' || *v == '\t') v++;
                if (sec == 0) {
                    char *val = NULL;
                    if (!parse_quoted(&v, &val) || v[0])
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: '%s' expects one quoted string",
                                             lineno, key);
                    if (strcmp(key, "name") == 0) {
                        out->name = val;
                    } else if (strcmp(key, "version") == 0) {
                        out->version = val;
                    } else {
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: unknown key '%s'",
                                             lineno, key);
                    }
                } else if (sec == 1) {
                    if (v[0] != '{')
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: dependency '%s' must be "
                                             "{ path = \"..\" } or { git = \"..\", rev = \"..\" }",
                                             lineno, key);
                    v++;
                    PkgDep dep;
                    memset(&dep, 0, sizeof dep);
                    dep.name = key;
                    for (;;) {
                        while (*v == ' ' || *v == '\t') v++;
                        if (v[0] == '}') {
                            v++;
                            break;
                        }
                        if (!v[0])
                            return arena_sprintf(g_ar,
                                                 "rho.toml: line %zu: unterminated table",
                                                 lineno);
                        const char *kv_eq = strchr(v, '=');
                        if (!kv_eq)
                            return arena_sprintf(g_ar,
                                                 "rho.toml: line %zu: bad dependency table",
                                                 lineno);
                        char *k = ltrim_dup(v, (usize)(kv_eq - v));
                        const char *dv = kv_eq + 1;
                        while (*dv == ' ' || *dv == '\t') dv++;
                        char *val = NULL;
                        if (!parse_quoted(&dv, &val))
                            return arena_sprintf(g_ar,
                                                 "rho.toml: line %zu: '%s' expects a quoted string",
                                                 lineno, k);
                        if (strcmp(k, "path") == 0) dep.path = val;
                        else if (strcmp(k, "git") == 0) dep.git_url = val;
                        else if (strcmp(k, "rev") == 0) dep.git_rev = val;
                        else
                            return arena_sprintf(g_ar,
                                                 "rho.toml: line %zu: unknown dep key '%s'",
                                                 lineno, k);
                        while (*dv == ' ' || *dv == '\t') dv++;
                        if (*dv == ',') dv++;
                        v = dv;   // advance past the consumed pair
                    }
                    if (v[0])
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: trailing text", lineno);
                    if (!dep.path && !dep.git_url)
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: dependency '%s' has no source",
                                             lineno, key);
                    if (dep.path && dep.git_url)
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: dependency '%s' is both path and git",
                                             lineno, key);
                    if (!legal_name(key))
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: '%s' is not a package name",
                                             lineno, key);
                    APUSH(out->deps, dep);
                } else {
                    // [native] (D2e cut 3): exactly one of dylib/pc —
                    // the library file itself, or rho's generated .pc
                    // whose soname row derives it
                    if (v[0] != '{')
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: native library '%s' must be "
                                             "{ dylib = \"..\" } or { pc = \"..\" }",
                                             lineno, key);
                    v++;
                    PkgNative nat;
                    memset(&nat, 0, sizeof nat);
                    nat.name = key;
                    for (;;) {
                        while (*v == ' ' || *v == '\t') v++;
                        if (v[0] == '}') {
                            v++;
                            break;
                        }
                        if (!v[0])
                            return arena_sprintf(g_ar,
                                                 "rho.toml: line %zu: unterminated table",
                                                 lineno);
                        const char *kv_eq = strchr(v, '=');
                        if (!kv_eq)
                            return arena_sprintf(g_ar,
                                                 "rho.toml: line %zu: bad native table",
                                                 lineno);
                        char *k = ltrim_dup(v, (usize)(kv_eq - v));
                        const char *dv = kv_eq + 1;
                        while (*dv == ' ' || *dv == '\t') dv++;
                        char *val = NULL;
                        if (!parse_quoted(&dv, &val))
                            return arena_sprintf(g_ar,
                                                 "rho.toml: line %zu: '%s' expects a quoted string",
                                                 lineno, k);
                        if (strcmp(k, "dylib") == 0) nat.dylib = val;
                        else if (strcmp(k, "pc") == 0) nat.pc = val;
                        else
                            return arena_sprintf(g_ar,
                                                 "rho.toml: line %zu: unknown native key '%s'",
                                                 lineno, k);
                        while (*dv == ' ' || *dv == '\t') dv++;
                        if (*dv == ',') dv++;
                        v = dv;   // advance past the consumed pair
                    }
                    if (v[0])
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: trailing text", lineno);
                    if (!nat.dylib && !nat.pc)
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: native library '%s' has no "
                                             "source (dylib or pc)",
                                             lineno, key);
                    if (nat.dylib && nat.pc)
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: native library '%s' is both "
                                             "dylib and pc",
                                             lineno, key);
                    if (!legal_name(key))
                        return arena_sprintf(g_ar,
                                             "rho.toml: line %zu: '%s' is not a library name",
                                             lineno, key);
                    if (strcmp(key, "std") == 0)
                        return arena_sprintf(g_ar,
                                             "native library 'std' refuses: std is reserved");
                    APUSH(out->natives, nat);
                }
            }
        }
        line_start = nl ? nl + 1 : NULL;
    }
    if (!out->name)
        return arena_sprintf(g_ar, "rho.toml: missing name");
    if (!out->version)
        return arena_sprintf(g_ar, "rho.toml: missing version");
    // deps sorted by name (the writer's order, the lock's order)
    usize nd = ALEN(out->deps);
    for (usize i = 1; i < nd; i++) {
        PkgDep d = out->deps[i];
        usize j = i;
        while (j > 0 && strcmp(out->deps[j - 1].name, d.name) > 0) {
            out->deps[j] = out->deps[j - 1];
            j--;
        }
        out->deps[j] = d;
    }
    for (usize i = 1; i < nd; i++)
        if (strcmp(out->deps[i - 1].name, out->deps[i].name) == 0)
            return arena_sprintf(g_ar, "rho.toml: duplicate dependency '%s'",
                                 out->deps[i].name);
    // native rows ride the same sorted law (D2e cut 3)
    usize nn = ALEN(out->natives);
    for (usize i = 1; i < nn; i++) {
        PkgNative t = out->natives[i];
        usize j = i;
        while (j > 0 && strcmp(out->natives[j - 1].name, t.name) > 0) {
            out->natives[j] = out->natives[j - 1];
            j--;
        }
        out->natives[j] = t;
    }
    for (usize i = 1; i < nn; i++)
        if (strcmp(out->natives[i - 1].name, out->natives[i].name) == 0)
            return arena_sprintf(g_ar, "rho.toml: duplicate native library '%s'",
                                 out->natives[i].name);
    return NULL;
}

char *pkg_manifest_write(const Manifest *m) {
    char *buf = arena_sprintf(g_ar, "name = \"%s\"\nversion = \"%s\"\n",
                              m->name, m->version);
    usize nd = ALEN(m->deps);
    if (nd > 0) {
        buf = arena_sprintf(g_ar, "%s\n[deps]\n", buf);
        for (usize i = 0; i < nd; i++) {
            const PkgDep *d = &m->deps[i];
            if (d->path)
                buf = arena_sprintf(g_ar, "%s%s = { path = \"%s\" }\n", buf, d->name, d->path);
            else if (d->git_rev)
                buf = arena_sprintf(g_ar, "%s%s = { git = \"%s\", rev = \"%s\" }\n",
                                    buf, d->name, d->git_url, d->git_rev);
            else
                buf = arena_sprintf(g_ar, "%s%s = { git = \"%s\" }\n",
                                    buf, d->name, d->git_url);
        }
    }
    usize nn = ALEN(m->natives);
    if (nn > 0) {
        buf = arena_sprintf(g_ar, "%s\n[native]\n", buf);
        for (usize i = 0; i < nn; i++) {
            const PkgNative *t = &m->natives[i];
            if (t->dylib)
                buf = arena_sprintf(g_ar, "%s%s = { dylib = \"%s\" }\n",
                                    buf, t->name, t->dylib);
            else
                buf = arena_sprintf(g_ar, "%s%s = { pc = \"%s\" }\n",
                                    buf, t->name, t->pc);
        }
    }
    return buf;
}

static char *load_manifest(const char *root, Manifest *out) {
    if (!fexists(pj(root, "rho.toml")))
        return arena_sprintf(g_ar, "no rho.toml in '%s' (start with rho pkg init)", root);
    char *text = read_whole(pj(root, "rho.toml"), NULL);
    if (!text) return arena_sprintf(g_ar, "cannot read '%s/rho.toml'", root);
    return pkg_manifest_parse(text, out);
}

// ---- the graph ------------------------------------------------------------
//
// Deterministic DFS in sorted dep order, everything read from vendor/
// except the root manifest. Names are the graph identity: a second
// sighting with a different source refuses; a name on the visiting
// chain is a cycle. Deps of the root manifest may point anywhere (the
// verbs copy them in first); a manifest under vendor/ must reference
// packages that stay under vendor/ (the flat layout keeps `..`
// siblings exact — anything else escaped the tree).

typedef struct {
    const char *name;
    const char *spec;     // "path:<as written>" or "git:<url>@<rev|HEAD>"
    const char *via;      // NULL for root deps; else the first depender
    bool is_git;
} GraphPkg;

typedef struct {
    const char *root;
    GraphPkg *pkgs;       // grown in first-visit order, sorted at the end
} Graph;

typedef struct Chain_ {
    const char *name;
    const struct Chain_ *up;
} Chain;

static const char *dep_spec(const PkgDep *d) {
    if (d->path) return arena_sprintf(g_ar, "path:%s", d->path);
    return arena_sprintf(g_ar, "git:%s@%s", d->git_url,
                         d->git_rev ? d->git_rev : "HEAD");
}

static char *graph_visit(Graph *g, const char *owner_dir, Manifest *mf,
                         const char *via, Chain *up);

static char *graph_dep(Graph *g, const PkgDep *d, const char *owner_dir,
                       const char *via, Chain *up) {
    if (strcmp(d->name, "std") == 0)
        return arena_sprintf(g_ar, "package 'std' refuses: std is reserved");

    usize np = ALEN(g->pkgs);
    for (usize i = 0; i < np; i++)
        if (strcmp(g->pkgs[i].name, d->name) == 0)
            return NULL;   // diamond: install already proved one name,
                           // one source (the identity law lives there)
    for (const Chain *c = up; c; c = c->up)
        if (strcmp(c->name, d->name) == 0) {
            char *path = arena_strdup(g_ar, d->name);
            for (const Chain *c2 = up; c2; c2 = c2->up)
                path = arena_sprintf(g_ar, "%s -> %s", path, c2->name);
            return arena_sprintf(g_ar, "dependency cycle: %s -> %s", path, d->name);
        }

    const char *dir;      // where the manifest is read (the vendored copy)
    const char *vend = pj(g->root, "vendor");
    if (d->path && strcmp(owner_dir, g->root) == 0) {
        // a root dep's path tells install where to copy FROM; the
        // resolved graph reads the vendored copy — lock is post-install
        dir = pj(vend, d->name);
        if (!fdir(dir))
            return arena_sprintf(g_ar,
                                 "package '%s' is not installed — run rho pkg install",
                                 d->name);
    } else if (d->path) {
        const char *raw = pj(owner_dir, d->path);
        // canonicalize first: a ".." walk can share the vendor STRING
        // PREFIX while leaving the tree ("<v>/x/../../y")
        char real[4096];
        const char *canon = realpath(raw, real) ? arena_strdup(g_ar, real) : raw;
        usize vl = strlen(vend);
        if (strncmp(canon, vend, vl) != 0
            || (canon[vl] != '/' && canon[vl] != '\0'))
            return arena_sprintf(g_ar,
                                 "package '%s': path '%s' escapes the vendor tree",
                                 d->name, d->path);
        dir = canon;
        if (!fdir(dir) || !fexists(pj(dir, "lib.rho")))
            return arena_sprintf(g_ar,
                                 "package '%s': '%s' is not a package directory "
                                 "(no lib.rho facade)", d->name, d->path);
    } else {
        dir = pj(vend, d->name);   // git deps live vendored
        if (!fdir(dir))
            return arena_sprintf(g_ar,
                                 "git package '%s' is not installed — run rho pkg install",
                                 d->name);
    }

    GraphPkg gp = { .name = d->name, .spec = dep_spec(d), .via = via,
                    .is_git = d->path == NULL };
    APUSH(g->pkgs, gp);

    Chain me = { .name = d->name, .up = up };
    Manifest sub;
    if (fexists(pj(dir, "rho.toml"))) {
        char *e = load_manifest(dir, &sub);
        if (e) return e;
        e = graph_visit(g, dir, &sub, d->name, &me);
        if (e) return e;
    }
    return NULL;
}

static char *graph_visit(Graph *g, const char *owner_dir, Manifest *mf,
                         const char *via, Chain *up) {
    usize nd = ALEN(mf->deps);
    for (usize i = 0; i < nd; i++) {
        char *e = graph_dep(g, &mf->deps[i], owner_dir, via, up);
        if (e) return e;
    }
    return NULL;
}

static int cmp_pkg(const void *a, const void *b) {
    return strcmp(((const GraphPkg *)a)->name, ((const GraphPkg *)b)->name);
}

static char *graph_resolve(const char *root, Graph *g) {
    memset(g, 0, sizeof *g);
    // canonicalize the root once: every vendored-frame join and the
    // vendor prefix comparison below must share one spelling
    char real[4096];
    g->root = realpath(root, real) ? arena_strdup(g_ar, real) : root;
    Manifest mf;
    char *e = load_manifest(g->root, &mf);
    if (e) return e;
    e = graph_visit(g, g->root, &mf, NULL, NULL);
    if (e) return e;
    usize n = ALEN(g->pkgs);
    if (n > 1) qsort(g->pkgs, n, sizeof *g->pkgs, cmp_pkg);
    return NULL;
}

// ---- digest ----------------------------------------------------------------

static void digest_file(Sha256 *s, const char *path, const char *rel) {
    sha256_update(s, rel, strlen(rel));
    sha256_update(s, "\0", 1);
    usize len;
    char *body = read_whole(path, &len);
    u8 sz[8];
    u64 bits = len;
    for (usize i = 0; i < 8; i++) sz[i] = (u8)(bits >> (8 * i));
    sha256_update(s, sz, 8);
    if (len > 0) sha256_update(s, body, len);
}

static usize digest_dir(Sha256 *s, const char *dir, const char *rel) {
    usize n, files = 0;
    char **names = listdir_sorted(dir, &n);
    for (usize i = 0; i < n; i++) {
        if (skipped_name(names[i])) continue;
        const char *r = rel[0] ? arena_sprintf(g_ar, "%s/%s", rel, names[i])
                               : names[i];
        const char *p = pj(dir, names[i]);
        if (fdir(p)) {
            files += digest_dir(s, p, r);
        } else {
            digest_file(s, p, r);
            files++;
        }
    }
    return files;
}

// digest = sha256 over (relpath, 0, size-le64, content) of every file
// in sorted relpath order; files counts them.
static char *digest_pkg(const char *dir, char hex_out[65], usize *files_out) {
    Sha256 s;
    sha256_init(&s);
    usize files = digest_dir(&s, dir, "");
    u8 d[32];
    sha256_final(&s, d);
    sha256_hex(d, hex_out);
    *files_out = files;
    return NULL;
}

// ---- native rows (D2e cut 3: the .pc-locking arc) --------------------------
//
// A [native] row names a native library exactly once: dylib = the
// file itself (system libraries), pc = rho's generated <stem>.pc
// beside a rho-built artifact (the soname row derives the file).
// The files are referenced in place — never vendored, never fetched
// — and the lockfile pins their identity (soname + sha256 over the
// content bytes, the `shasum -a 256` shape) so a build under the
// lock reconstructs the exact bytes: the hermetic-reconstruction law.

// sha256 over the file's content bytes alone.
static char *digest_native_file(const char *path, char hex_out[65],
                                usize *size_out) {
    usize len;
    char *body = read_whole(path, &len);
    if (!body) return arena_sprintf(g_ar, "cannot read '%s'", path);
    Sha256 s;
    sha256_init(&s);
    if (len > 0) sha256_update(&s, body, len);
    u8 d[32];
    sha256_final(&s, d);
    sha256_hex(d, hex_out);
    if (size_out) *size_out = len;
    return NULL;
}

static const char *path_basename(const char *p) {
    const char *slash = strrchr(p, '/');
    return slash ? slash + 1 : p;
}

// rho's generated .pc (dylib_pc): name= / soname= rows. The soname
// row is the seat — it names the library file sitting beside the .pc.
static char *pc_read(const char *path, char **soname_out) {
    char *text = read_whole(path, NULL);
    if (!text) return arena_sprintf(g_ar, "cannot read '%s'", path);
    char *soname = NULL;
    const char *line_start = text;
    while (line_start && line_start[0]) {
        const char *nl = strchr(line_start, '\n');
        usize len = nl ? (usize)(nl - line_start) : strlen(line_start);
        char *raw = arena_strndup(g_ar, line_start, len);
        while (*raw == ' ' || *raw == '\t' || *raw == '\r') raw++;
        if (strncmp(raw, "soname=", 7) == 0 && raw[7]) {
            char *e = raw + strlen(raw);
            while (e > raw + 7 && (e[-1] == ' ' || e[-1] == '\t' || e[-1] == '\r'))
                e--;
            soname = arena_strndup(g_ar, raw + 7, (usize)(e - (raw + 7)));
            break;   // the first soname row wins (the writer emits one)
        }
        line_start = nl ? nl + 1 : NULL;
    }
    if (!soname)
        return arena_sprintf(g_ar, "'%s' carries no soname= row "
                                    "(not rho's generated metadata)", path);
    *soname_out = soname;
    return NULL;
}

static char *path_join_root(const char *root, const char *p) {
    if (p[0] == '/') return arena_strdup(g_ar, p);
    return pj(root, p);
}

// Resolve one native row to (library path, soname). The soname is the
// library's basename — through a pc row it comes from the .pc itself.
// Errors carry the detail; the caller names the library.
static char *native_resolve(const char *root, const char *dylib,
                            const char *pc, char **lib_out, char **soname_out) {
    char *lib;
    if (dylib) {
        lib = path_join_root(root, dylib);
    } else {
        char *pcp = path_join_root(root, pc);
        char *soname = NULL;
        char *e = pc_read(pcp, &soname);
        if (e) return e;
        const char *slash = strrchr(pcp, '/');
        char *dir = slash ? arena_strndup(g_ar, pcp, (usize)(slash - pcp))
                          : arena_strdup(g_ar, ".");
        lib = pj(dir, soname);
    }
    if (!fexists(lib))
        return arena_sprintf(g_ar, "'%s' is missing", lib);
    *lib_out = lib;
    *soname_out = arena_strdup(g_ar, path_basename(lib));
    return NULL;
}

// ---- install -----------------------------------------------------------------

static char *git_fetch(const PkgDep *d, const char *dst) {
    char *e = rm_rf(dst);
    if (e) return e;
    const char *clone = arena_sprintf(g_ar, "git clone --quiet '%s' '%s' 2>/dev/null",
                                      d->git_url, dst);
    if (system(clone) != 0)
        return arena_sprintf(g_ar, "git package '%s': fetch failed (needs the network)",
                             d->name);
    if (d->git_rev) {
        const char *co = arena_sprintf(g_ar, "git -C '%s' checkout --quiet '%s' 2>/dev/null",
                                       dst, d->git_rev);
        if (system(co) != 0)
            return arena_sprintf(g_ar, "git package '%s': no rev '%s'",
                                 d->name, d->git_rev);
    }
    return NULL;
}

// Materialize the closure into vendor/ (fetching only git deps; the
// one network window). Deterministic: deps in sorted order, one
// materialization per name. The walk reads manifests from the
// ORIGINAL trees (owner_dir is where the manifest lives on disk)
// while copying flat into vendor/ — a vendored package's
// `..`-relative references then stay sibling-exact under vendor/.
// `done` carries name -> resolved source dir: a second sighting of a
// name under a DIFFERENT source refuses (the honest identity law —
// relative spec text alone cannot decide).
typedef struct { const char *name, *src; } DoneDep;

static char *install_visit(const char *root, const char *owner_dir,
                           Manifest *mf, Chain *up, DoneDep **done) {
    usize nd = ALEN(mf->deps);
    const char *vendor = pj(root, "vendor");
    for (usize i = 0; i < nd; i++) {
        PkgDep *d = &mf->deps[i];
        if (strcmp(d->name, "std") == 0)
            return arena_sprintf(g_ar, "package 'std' refuses: std is reserved");
        for (const Chain *c = up; c; c = c->up)
            if (strcmp(c->name, d->name) == 0) {
                char *path = arena_strdup(g_ar, d->name);
                for (const Chain *c2 = up; c2; c2 = c2->up)
                    path = arena_sprintf(g_ar, "%s -> %s", path, c2->name);
                return arena_sprintf(g_ar, "dependency cycle: %s -> %s",
                                     path, d->name);
            }
        // resolve the dep's ORIGINAL source directory, canonicalized:
        // the identity law compares real directories, not spec spellings
        const char *src;
        if (d->path) {
            const char *raw = pj(owner_dir, d->path);
            if (!fdir(raw) || !fexists(pj(raw, "lib.rho")))
                return arena_sprintf(g_ar,
                                     "package '%s': '%s' is not a package directory "
                                     "(no lib.rho facade)", d->name, d->path);
            char real[4096];
            src = realpath(raw, real) ? arena_strdup(g_ar, real) : raw;
        } else {
            src = pj(vendor, d->name);   // git deps are fetched once, vendored
        }
        // the identity law: one name, one source
        usize ndone = ALEN(*done);
        bool seen = false;
        for (usize k = 0; k < ndone; k++) {
            if (strcmp((*done)[k].name, d->name) != 0) continue;
            if (strcmp((*done)[k].src, src) != 0)
                return arena_sprintf(g_ar,
                                     "duplicate package '%s' (from '%s' and '%s')",
                                     d->name, (*done)[k].src, src);
            seen = true;
            break;
        }
        const char *dst = pj(vendor, d->name);
        if (!seen) {
            DoneDep dd = { .name = d->name, .src = src };
            APUSH(*done, dd);
            if (!fdir(dst)) {
                char *e = d->path ? copy_tree(src, dst) : git_fetch(d, dst);
                if (e) return e;
            }
        }
        // recurse through the ORIGINAL manifest (its ..-refs are the
        // source tree's, not the vendored copy's)
        Chain me = { .name = d->name, .up = up };
        if (fexists(pj(src, "rho.toml"))) {
            Manifest sub;
            char *e = load_manifest(src, &sub);
            if (e) return e;
            e = install_visit(root, src, &sub, &me, done);
            if (e) return e;
        }
    }
    return NULL;
}

static char *install_raw(const char *root, bool from_scratch) {
    Manifest mf;
    char *e = load_manifest(root, &mf);
    if (e) return e;
    if (from_scratch) {
        e = rm_rf(pj(root, "vendor"));
        if (e) return e;
    }
    if (!fdir(pj(root, "vendor")) && mkdir(pj(root, "vendor"), 0755) != 0
        && errno != EEXIST)
        return arena_sprintf(g_ar, "cannot create '%s/vendor'", root);
    DoneDep *done = NULL;
    return install_visit(root, root, &mf, NULL, &done);
}

char *pkg_cmd_install(const char *root) { return install_raw(root, false); }

char *pkg_cmd_vendor(const char *root) { return install_raw(root, true); }

// ---- lock --------------------------------------------------------------------

char *pkg_cmd_lock(const char *root) {
    Graph g;
    char *e = graph_resolve(root, &g);
    if (e) return e;
    Manifest mf;
    e = load_manifest(root, &mf);
    if (e) return e;
    char *buf = arena_strdup(g_ar,
                             "# rho lockfile v1 — generated by `rho pkg lock`; "
                             "do not edit\nversion = 1\n");
    usize n = ALEN(g.pkgs);
    for (usize i = 0; i < n; i++) {
        const GraphPkg *p = &g.pkgs[i];
        const char *dir = pj(pj(root, "vendor"), p->name);
        char hex[65];
        usize files;
        char *de = digest_pkg(dir, hex, &files);
        if (de) return de;
        buf = arena_sprintf(g_ar, "%s\n[[package]]\nname = \"%s\"\n", buf, p->name);
        if (p->via)
            buf = arena_sprintf(g_ar, "%svia = \"%s\"\n", buf, p->via);
        buf = arena_sprintf(g_ar, "%ssource = \"%s\"\ndigest = \"sha256:%s\"\nfiles = %zu\n",
                            buf, p->spec, hex, files);
    }
    // the native rows (D2e cut 3): the library's soname + the sha256
    // over its content bytes — the hermetic-reconstruction pin
    usize nn = ALEN(mf.natives);
    for (usize i = 0; i < nn; i++) {
        const PkgNative *t = &mf.natives[i];
        char *lib = NULL, *soname = NULL;
        char *re = native_resolve(root, t->dylib, t->pc, &lib, &soname);
        if (re)
            return arena_sprintf(g_ar, "native library '%s': %s", t->name, re);
        char hex[65];
        usize size = 0;
        char *de = digest_native_file(lib, hex, &size);
        if (de) return de;
        const char *src = t->dylib
            ? arena_sprintf(g_ar, "dylib:%s", t->dylib)
            : arena_sprintf(g_ar, "pc:%s", t->pc);
        buf = arena_sprintf(g_ar,
                            "%s\n[[native]]\nname = \"%s\"\nsource = \"%s\"\n"
                            "soname = \"%s\"\ndigest = \"sha256:%s\"\nsize = %zu\n",
                            buf, t->name, src, soname, hex, size);
    }
    return write_file_atomic(pj(root, "rho.lock"), buf);
}

// ---- init / add ----------------------------------------------------------------

char *pkg_cmd_init(const char *root, const char *name) {
    if (fexists(pj(root, "rho.toml")))
        return arena_sprintf(g_ar, "rho.toml already exists in '%s'", root);
    if (!legal_name(name))
        return arena_sprintf(g_ar, "'%s' is not a package name "
                                   "(lowercase identifier)", name);
    Manifest m = { .name = name, .version = "0.1.0", .deps = NULL };
    return write_file_atomic(pj(root, "rho.toml"), pkg_manifest_write(&m));
}

static bool is_git_src(const char *s) {
    return strncmp(s, "https://", 8) == 0 || strncmp(s, "git@", 4) == 0
           || (strlen(s) > 4 && strcmp(s + strlen(s) - 4, ".git") == 0);
}

char *pkg_cmd_add(const char *root, const char *src, const char *extra) {
    Manifest m;
    char *e = load_manifest(root, &m);
    if (e) return e;

    PkgDep d;
    memset(&d, 0, sizeof d);
    if (is_git_src(src)) {
        d.git_url = src;
        d.git_rev = extra;          // optional rev
        if (extra && is_git_src(extra))
            return arena_sprintf(g_ar, "two URLs given ('%s', '%s')", src, extra);
        // name = the repo basename without .git
        const char *slash = strrchr(src, '/');
        const char *base = slash ? slash + 1 : src;
        usize bl = strlen(base);
        if (bl > 4 && strcmp(base + bl - 4, ".git") == 0) bl -= 4;
        if (bl == 0)
            return arena_sprintf(g_ar, "cannot derive a package name from '%s'", src);
        d.name = arena_strndup(g_ar, base, bl);
    } else {
        const char *dir = src[0] == '/' ? src : pj(root, src);
        if (!fdir(dir) || !fexists(pj(dir, "lib.rho")))
            return arena_sprintf(g_ar,
                                 "package path '%s' is not a package directory "
                                 "(no lib.rho facade)", src);
        d.path = src;
        if (extra) {
            d.name = extra;
        } else {
            const char *slash = strrchr(src, '/');
            const char *base = slash ? slash + 1 : src;
            if (!legal_name(base))
                return arena_sprintf(g_ar,
                                     "package name '%s' is not legal — pass one: "
                                     "rho pkg add <path> <name>", base);
            d.name = base;
        }
    }
    if (!legal_name(d.name))
        return arena_sprintf(g_ar, "'%s' is not a package name (lowercase identifier)",
                             d.name);
    if (strcmp(d.name, "std") == 0)
        return arena_sprintf(g_ar, "package 'std' refuses: std is reserved");
    if (strcmp(d.name, m.name) == 0)
        return arena_sprintf(g_ar, "package '%s' cannot depend on itself", d.name);
    usize nd = ALEN(m.deps);
    for (usize i = 0; i < nd; i++)
        if (strcmp(m.deps[i].name, d.name) == 0)
            return arena_sprintf(g_ar, "dependency '%s' is already recorded", d.name);
    APUSH(m.deps, d);
    // keep the sorted law
    for (usize i = nd /* last */; i > 0; i--) {
        if (strcmp(m.deps[i - 1].name, m.deps[i].name) > 0) {
            PkgDep t = m.deps[i - 1];
            m.deps[i - 1] = m.deps[i];
            m.deps[i] = t;
        } else {
            break;
        }
    }
    return write_file_atomic(pj(root, "rho.toml"), pkg_manifest_write(&m));
}

// ---- the build discipline check -----------------------------------------------

// the nearest ancestor carrying rho.toml (NULL when there is none)
static char *find_pkg_root(const char *entry_path) {
    const char *slash = strrchr(entry_path, '/');
    char *dir = slash ? arena_strndup(g_ar, entry_path, (usize)(slash - entry_path))
                      : arena_strdup(g_ar, ".");
    bool absolute = entry_path[0] == '/';
    char *walk = dir;
    for (;;) {
        if (fexists(pj(walk, "rho.toml"))) return walk;
        const char *s = strrchr(walk, '/');
        if (!s || s == walk) {
            // the filesystem root ("/") or the cwd (".") — the last probe
            const char *last = absolute ? "/" : ".";
            if (strcmp(walk, last) == 0) return NULL;
            walk = (char *)last;
            continue;
        }
        walk = arena_strndup(g_ar, walk, (usize)(s - walk));
    }
}

char *pkg_build_check(const char *entry_path) {
    char *root = find_pkg_root(entry_path);
    if (!root)
        return arena_sprintf(g_ar, "no rho.toml above '%s' — pkg build needs a package",
                             entry_path);
    if (!fexists(pj(root, "rho.lock"))) return NULL;   // nothing pinned yet
    // every locked package must be vendored; the [[native]] rows ride
    // pkg_build_native_rows (their files live beside the tree, not
    // under vendor/) — the block header tells the two apart
    char *text = read_whole(pj(root, "rho.lock"), NULL);
    if (!text) return arena_sprintf(g_ar, "cannot read '%s/rho.lock'", root);
    char *save = NULL;
    bool in_native = false;
    for (char *line = strtok_r(text, "\n", &save); line;
         line = strtok_r(NULL, "\n", &save)) {
        if (strcmp(line, "[[native]]") == 0) {
            in_native = true;
            continue;
        }
        if (strcmp(line, "[[package]]") == 0) {
            in_native = false;
            continue;
        }
        if (in_native || strncmp(line, "name = \"", 8) != 0) continue;
        char *end = strchr(line + 8, '"');
        if (!end) continue;
        char *nm = arena_strndup(g_ar, line + 8, (usize)(end - (line + 8)));
        if (!fdir(pj(pj(root, "vendor"), nm)))
            return arena_sprintf(g_ar,
                                 "package '%s' is locked but not vendored — "
                                 "run rho pkg install", nm);
    }
    return NULL;
}

// one locked [[native]] row's hermetic check: re-resolve from the
// recorded source (dylib:<as written> / pc:<as written>) and hash the
// file — a moved or changed library refuses by name.
static char *native_lock_verify(const char *root, const char *nm,
                                const char *src, const char *dig) {
    char *dylib = NULL, *pc = NULL;
    if (strncmp(src, "dylib:", 6) == 0) {
        dylib = arena_strdup(g_ar, src + 6);
    } else if (strncmp(src, "pc:", 3) == 0) {
        pc = arena_strdup(g_ar, src + 3);
    } else {
        return arena_sprintf(g_ar,
                             "locked native '%s': unknown source '%s'", nm, src);
    }
    char *lib = NULL, *soname = NULL;
    char *e = native_resolve(root, dylib, pc, &lib, &soname);
    if (e)
        return arena_sprintf(g_ar, "locked native '%s': %s", nm, e);
    char hex[65];
    char *de = digest_native_file(lib, hex, NULL);
    if (de) return de;
    const char *want = strncmp(dig, "sha256:", 7) == 0 ? dig + 7 : dig;
    if (strcmp(hex, want) != 0)
        return arena_sprintf(g_ar,
                             "locked native '%s': '%s' changed since the lock "
                             "(digest mismatch — relock after verifying the library)",
                             nm, lib);
    return NULL;
}

// D2e cut 3 — the [native] rows at build time: the --dylib derivation
// plus the locked [[native]] rows' hermetic check. `cli` carries the
// --dylib rows the command line already named (they win the dedup —
// a manifest row resolving to the same file rides its CLI twin).
char *pkg_build_native_rows(const char *entry_path, bool native_target,
                            const char *const *cli, usize ncli,
                            const char ***out, usize *nout) {
    *out = NULL;
    *nout = 0;
    char *root = find_pkg_root(entry_path);
    if (!root)
        return arena_sprintf(g_ar, "no rho.toml above '%s' — pkg build needs a package",
                             entry_path);
    Manifest mf;
    char *e = load_manifest(root, &mf);
    if (e) return e;
    usize nn = ALEN(mf.natives);
    if (nn > 0 && !native_target)
        return arena_sprintf(g_ar,
                             "native library '%s' rides --target=native-* "
                             "(the manifest's [native] rows)",
                             mf.natives[0].name);
    const char **rows = NULL;
    for (usize i = 0; i < nn; i++) {
        const PkgNative *t = &mf.natives[i];
        char *lib = NULL, *soname = NULL;
        char *re = native_resolve(root, t->dylib, t->pc, &lib, &soname);
        if (re)
            return arena_sprintf(g_ar, "native library '%s': %s", t->name, re);
        // canonicalize for the dedup (the CLI row may spell the same
        // file differently); the resolved spelling is what lands
        char real[4096];
        const char *canon = realpath(lib, real) ? arena_strdup(g_ar, real) : lib;
        bool seen = false;
        for (usize k = 0; k < ncli; k++) {
            char creal[4096];
            const char *ccanon = realpath(cli[k], creal) ? arena_strdup(g_ar, creal) : cli[k];
            if (strcmp(ccanon, canon) == 0) {
                seen = true;
                break;
            }
        }
        if (!seen) APUSH(rows, canon);
    }
    // the lock discipline: every locked [[native]] row must resolve
    // to a file whose content hashes to the pinned digest
    if (fexists(pj(root, "rho.lock"))) {
        char *text = read_whole(pj(root, "rho.lock"), NULL);
        if (!text) return arena_sprintf(g_ar, "cannot read '%s/rho.lock'", root);
        char *save = NULL;
        bool in_native = false;
        char *nm = NULL, *src = NULL, *dig = NULL;
        for (char *line = strtok_r(text, "\n", &save); line;
             line = strtok_r(NULL, "\n", &save)) {
            if (strcmp(line, "[[native]]") == 0 || strcmp(line, "[[package]]") == 0) {
                if (in_native && nm && src && dig) {
                    char *e2 = native_lock_verify(root, nm, src, dig);
                    if (e2) return e2;
                }
                in_native = strcmp(line, "[[native]]") == 0;
                nm = src = dig = NULL;
                continue;
            }
            if (!in_native) continue;
            if (strncmp(line, "name = \"", 8) == 0) {
                char *end = strchr(line + 8, '"');
                if (end) nm = arena_strndup(g_ar, line + 8, (usize)(end - (line + 8)));
            } else if (strncmp(line, "source = \"", 10) == 0) {
                char *end = strchr(line + 10, '"');
                if (end) src = arena_strndup(g_ar, line + 10, (usize)(end - (line + 10)));
            } else if (strncmp(line, "digest = \"", 10) == 0) {
                char *end = strchr(line + 10, '"');
                if (end) dig = arena_strndup(g_ar, line + 10, (usize)(end - (line + 10)));
            }
        }
        if (in_native && nm && src && dig) {
            char *e2 = native_lock_verify(root, nm, src, dig);
            if (e2) return e2;
        }
    }
    *out = rows;
    *nout = ALEN(rows);
    return NULL;
}

// ---- the CLI ------------------------------------------------------------------

#include "diag.h"

static void pkg_usage(void) {
    diag_say("usage:");
    diag_say("  rho pkg init [name]          create rho.toml here");
    diag_say("  rho pkg add <path|url> [name|rev]");
    diag_say("  rho pkg install              materialize vendor/ (the only network window)");
    diag_say("  rho pkg lock                 resolve + write the deterministic rho.lock");
    diag_say("  rho pkg vendor               rebuild vendor/ from the manifest");
    diag_say("  rho pkg build <file.rho> [flags]   build under the lock discipline");
}

static int pkg_fail(char *err) {
    diag_usage("rho pkg: %s", err);
    pkg_usage();
    return 2;
}

int pkg_cli(const char *sub, int argc, char **argv) {
    const char *root = ".";
    if (strcmp(sub, "init") == 0) {
        if (argc > 1) return pkg_fail("init takes at most one name");
        const char *name = NULL;
        if (argc == 1) {
            name = argv[0];
        } else {
            char buf[4096];
            if (!getcwd(buf, sizeof buf)) return pkg_fail("cannot read the cwd");
            const char *slash = strrchr(buf, '/');
            name = arena_strdup(g_ar, slash && slash[1] ? slash + 1 : buf);
        }
        char *e = pkg_cmd_init(root, name);
        if (e) return pkg_fail(e);
        diag_say("created rho.toml (package '%s')", name);
        return 0;
    }
    if (strcmp(sub, "add") == 0) {
        if (argc < 1 || argc > 2) return pkg_fail("add takes a path or git URL");
        char *e = pkg_cmd_add(root, argv[0], argc == 2 ? argv[1] : NULL);
        if (e) return pkg_fail(e);
        return 0;
    }
    if (strcmp(sub, "install") == 0) {
        if (argc != 0) return pkg_fail("install takes no arguments");
        char *e = pkg_cmd_install(root);
        if (e) return pkg_fail(e);
        return 0;
    }
    if (strcmp(sub, "lock") == 0) {
        if (argc != 0) return pkg_fail("lock takes no arguments");
        char *e = pkg_cmd_lock(root);
        if (e) return pkg_fail(e);
        return 0;
    }
    if (strcmp(sub, "vendor") == 0) {
        if (argc != 0) return pkg_fail("vendor takes no arguments");
        char *e = pkg_cmd_vendor(root);
        if (e) return pkg_fail(e);
        return 0;
    }
    return pkg_fail(arena_sprintf(g_ar, "unknown sub-verb '%s'", sub));
}
