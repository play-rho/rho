// mods.c — module loading: two-base resolution, packages, privacy,
// pub use, use closures, cycle detection.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "mods.h"
#include "diag.h"

#include <sys/stat.h>
#include <dirent.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#else
#include <unistd.h>
#endif

// ---- paths -----------------------------------------------------------------

static char *path_join(const char *a, const char *b) {
    return arena_sprintf(g_ar, "%s/%s", a, b);
}

static bool file_exists(const char *p) {
    struct stat st;
    return stat(p, &st) == 0 && !S_ISDIR(st.st_mode);
}

static bool is_dir(const char *p) {
    struct stat st;
    return stat(p, &st) == 0 && S_ISDIR(st.st_mode);
}

// THE EXACT-CASE PROBE LAW (the loader sibling-import row's find
// 1, session 130): module resolution answers by the BYTE-EXACT
// directory entry. stat() on a case-insensitive filesystem
// succeeds for 'GInst.rho' when only 'ginst.rho' exists — a
// differently-cased sibling SHADOW-CAPTURES the probe, the wrong
// file loads whole, and mac and linux (case-sensitive) DISAGREE
// on the same tree, breaking the cross-platform determinism
// promise. Every NAME-DERIVED probe in module resolution goes
// through these; the user-typed entry path and the reserved
// std/ layout stay stat-based.
static bool name_in_dir(const char *dir, const char *base, bool want_dir) {
    DIR *d = opendir(dir);
    if (!d) return false;
    bool found = false;
    struct dirent *de;
    while ((de = readdir(d)) != NULL) {
        if (strcmp(de->d_name, base) != 0) continue;
#ifdef DT_DIR
        if (de->d_type != DT_UNKNOWN) {
            found = want_dir ? de->d_type == DT_DIR : de->d_type != DT_DIR;
            break;
        }
#endif
        // d_type unknown (some filesystems): stat the full path
        struct stat st;
        char *full = arena_sprintf(g_ar, "%s/%s", dir, base);
        if (stat(full, &st) == 0)
            found = want_dir ? S_ISDIR(st.st_mode) : !S_ISDIR(st.st_mode);
        break;
    }
    closedir(d);
    return found;
}

// the probe cache (the self loader's readable_g twin): a build
// probes the same facade paths once per use row — thousands of
// readdirs on the same handful of directories otherwise. A
// probe's answer is immutable within a build (the loader never
// writes sources mid-build).
static Map *probe_cache;

static bool exact_cached(const char *p, bool want_dir) {
    if (!probe_cache) probe_cache = map_new();
    const char *key = arena_sprintf(g_ar, "%c%s", want_dir ? 'd' : 'f', p);
    void *hit = map_get(probe_cache, key);
    if (hit) return (bool)(usize)hit;
    bool v = name_in_dir(mod_dir_of(p),
                         strrchr(p, '/') ? strrchr(p, '/') + 1 : p, want_dir);
    map_put(probe_cache, key, (void *)(usize)(v ? 1 : 0));
    return v;
}

static bool file_exists_exact(const char *p) {
    return exact_cached(p, false);
}

static bool is_dir_exact(const char *p) {
    return exact_cached(p, true);
}

const char *mods_std_dir(void) {
    static const char *cached;
    if (cached) return cached;
    char buf[4096];
#if defined(__APPLE__)
    u32 sz = sizeof buf;
    if (_NSGetExecutablePath(buf, &sz) != 0) return NULL;
#else
    ssize_t n = readlink("/proc/self/exe", buf, sizeof buf - 1);
    if (n < 0) return NULL;
    buf[n] = 0;
#endif
    char *slash = strrchr(buf, '/');
    if (!slash) return NULL;
    *slash = 0;
    // two legal layouts: the binary BESIDE std/ (the released
    // artifact) and one level under it (the dev tree's build/)
    if (is_dir(path_join(buf, "std"))) {
        cached = arena_sprintf(g_ar, "%s/std", buf);
    } else {
        cached = arena_sprintf(g_ar, "%s/../std", buf);
    }
    return cached;
}

// dir of a path (no trailing slash; "." for bare names)
const char *mod_dir_of(const char *p) {
    const char *slash = strrchr(p, '/');
    if (!slash) return ".";
    if (slash == p) return "/";
    char *d = arena_strndup(g_ar, p, (usize)(slash - p));
    return d;
}

static const char *stem_of(const char *path) {
    const char *slash = strrchr(path, '/');
    const char *base = slash ? slash + 1 : path;
    const char *dot = strrchr(base, '.');
    if (dot && dot != base) return arena_strndup(g_ar, base, (usize)(dot - base));
    return base;
}

// The nearest enclosing package directory (contains lib.rho), or NULL.
static const char *find_pkg_dir(const char *dir) {
    const char *d = dir;
    for (;;) {
        if (file_exists_exact(path_join(d, "lib.rho"))) return d;
        const char *up = mod_dir_of(d);
        if (strcmp(up, d) == 0) return NULL;
        d = up;
    }
}

// The nearest ancestor of the ROOT module's dir carrying vendor/ (the
// rho-pkg layout, Phase P), or NULL. Cached per process: boot is
// one-shot, one root per run.
const char *mods_vendor_dir(const char *from) {
    static const char *cached_from, *cached;
    if (cached_from && strcmp(cached_from, from) == 0) return cached;
    cached_from = from;
    cached = NULL;
    const char *d = from;
    for (;;) {
        if (is_dir_exact(path_join(d, "vendor"))) {
            cached = path_join(d, "vendor");
            break;
        }
        const char *up = mod_dir_of(d);
        if (strcmp(up, d) == 0) break;
        d = up;
    }
    return cached;
}

// ---- module construction --------------------------------------------------------

static Module *module_new(ModGraph *g, const char *path, bool is_root) {
    Module *m = arena_alloc(g_ar, sizeof *m, 16);
    memset(m, 0, sizeof *m);
    m->path = arena_strdup(g_ar, path);
    m->dir = mod_dir_of(m->path);
    m->name = intern(stem_of(path));
    m->is_facade = sym_eq(m->name, intern("lib"));
    m->is_root = is_root;
    m->pkg_dir = find_pkg_dir(m->dir);   // facades: their own directory
    m->items = map_new();
    m->imports = map_new();
    m->reexports = map_new();
    map_put(g->by_path, m->path, m);
    APUSH(g->modules, m);
    return m;
}

// Load and parse a module's file; register its own items and its
// package directory. Returns false on diagnostic.
// The LSP overlay (Phase E): in-memory documents override disk reads
// so unsaved buffers check identically. The text must be normalized
// (\n-only); NULL map = pure disk.
static Map *overlay_docs;
void mods_overlay_set(const char *path, const char *norm_text) {
    if (!overlay_docs) overlay_docs = map_new();
    map_put(overlay_docs, path, (void *)norm_text);
}

bool mods_overlay_has(const char *path) {
    return overlay_docs && map_get(overlay_docs, path) != NULL;
}

bool mod_load_file_into(Module *m) {
    const char *ov = overlay_docs ? map_get(overlay_docs, m->path) : NULL;
    if (ov) {
        diag_register_file(m->path, ov);
        m->pf = parse_file(m->path, ov);
        return m->pf->ok;
    }
    FILE *f = fopen(m->path, "rb");
    if (!f) {
        diag_err(SPAN_NONE, "cannot read module '%s'", m->path);
        return false;
    }
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    char *buf = arena_alloc(g_ar, (usize)(n < 0 ? 1 : n) + 1, 1);
    usize got = fread(buf, 1, (usize)(n < 0 ? 0 : n), f);
    fclose(f);
    buf[got] = 0;
    if (strlen(buf) != got) {
        diag_err(SPAN_NONE, "source file '%s' contains a NUL byte", m->path);
        return false;
    }
    char *norm = lex_normalize(buf);
    if (!norm) {
        diag_err(SPAN_NONE, "in '%s'", m->path);
        return false;
    }
    diag_register_file(m->path, norm);
    m->pf = parse_file(m->path, norm);
    if (!m->pf->ok) return false;

    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        Sym name = SYM_NONE;
        switch (d->kind) {
        case ND_FN: name = d->u.fn.name; break;
        case ND_STRUCT: name = d->u.struct_.name; break;
        case ND_ENUM: name = d->u.enum_.name; break;
        case ND_TRAIT: name = d->u.trait_.name; break;
        case ND_CONST: case ND_STATIC: case ND_EXTERN:
            name = d->u.konst.name; break;
        default: continue;   // use/test carry no item name
        }
        const char *key = sym_str(name);
        // `main` lives only in the root module (module-system §5);
        // a method's short name rides the same law
        if (d->kind == ND_FN && strcmp(key, "main") == 0 && !m->is_root) {
            diag_err(d->span, "'main' exists only in the root module");
            return false;
        }
        // Functions may share a name (overloads; methods live in their
        // owner's namespace) — duplicate law binds types and consts.
        if (d->kind != ND_FN) {
            if (map_get(m->items, key)) {
                diag_err(d->span, "'%s' is declared twice in module '%s'",
                         key, m->path);
                return false;
            }
        }
        // A method is not a module item: it lives in its owner's
        // namespace and answers through a receiver, never through
        // `use pkg.name;` or a facade re-export. Skipping it here
        // keeps a pub method sharing a free fn's name from
        // shadowing the free fn in the items map (first-wins made
        // the answer depend on declaration order).
        if (d->kind == ND_FN && d->u.fn.owner.id) continue;
        if (!map_get(m->items, key)) map_put(m->items, key, d);
    }
    // A facade owns its directory as a package.
    if (m->is_facade) m->pkg_dir = m->dir;
    return true;
}

// Is `path` inside package directory `pkg` (or is the facade itself)?
static bool path_in_package(const char *path, const char *pkg) {
    if (!pkg) return false;
    usize n = strlen(pkg);
    return strncmp(path, pkg, n) == 0
           && (path[n] == '/' || path[n] == '\0');
}

// §29's field-visibility predicate — the item-privacy law's own,
// published for the checker (was static; W.0.3.0a).
bool mods_path_in_package(const char *path, const char *pkg) {
    return path_in_package(path, pkg);
}

// ---- use resolution ----------------------------------------------------------------
//
// Walk the segments under a base directory. Intermediate segments
// descend into directories (each may be a package — lib.rho — or a
// plain directory). The final segment binds a module first, then a
// public item; ambiguity between the two names both.

typedef struct {
    ModGraph *g;
    Module *user;
    bool ok;
} Res;

static Module *load_module(Res *r, const char *path, Node *use_site);

// W.R19 A8: record one import binding under the collision law —
// two import bindings of one name refuse, even when their target
// and alias are identical (module-system §2: a repeated import is
// a mistake to delete, never a silent no-op; the old map_put
// silently overwrote). The refusal names both binding sources.
static void bind_import(Res *r, Module *m, Node *u, Binding *bi,
                        const char *dotted) {
    Binding *prev = map_get(m->imports, sym_str(bi->name));
    if (prev && prev->src) {
        if (strcmp(prev->src, dotted) == 0) {
            diag_err(u->span, "duplicate import: 'use %s;' binds '%s' "
                     "twice — a repeated import is a mistake to delete, "
                     "never a silent no-op (module-system §2)",
                     dotted, sym_str(bi->name));
        } else {
            diag_err(u->span, "import collision: '%s' is bound twice — "
                     "'use %s;' and 'use %s;' (module-system §2)",
                     sym_str(bi->name), prev->src, dotted);
        }
        r->ok = false;
        return;
    }
    bi->src = dotted;
    map_put(m->imports, sym_str(bi->name), bi);
}

// Resolve one `use` statement. Produces a Binding (or a diagnostic).
//
// Walk: intermediate segments descend directories; the second-to-last
// segment may instead be a FILE module (then the final segment is an
// item import from it). The final segment binds a module first (file
// or package facade), then a public item of the package facade it
// landed in; ambiguity between the two names both.
static void resolve_use(Res *r, Module *m, Node *u) {
    UseNode *un = &u->u.use_;
    Sym *segs = un->segs;
    usize nsegs = ALEN(segs);

    // W.R19 A4: a plain use never carries a star — the star is a
    // pub use form (syntax §4.4; the old parse accepted it and the
    // binder silently ignored it)
    if (un->star) {
        const char *d0 = sym_str(segs[0]);
        for (usize i = 1; i < nsegs; i++)
            d0 = arena_sprintf(g_ar, "%s.%s", d0, sym_str(segs[i]));
        diag_err(u->span, "a plain use never carries a star — "
                 "'use %s.*;' refuses; the star is a pub use form "
                 "(syntax §4.4)", d0);
        r->ok = false;
        return;
    }

    const char *bases[4];
    usize nbases = 0;
    if (sym_eq(segs[0], intern("std"))) {
        const char *std = mods_std_dir();
        const char *vendor = mods_vendor_dir(r->g->root->dir);
        if (file_exists_exact(path_join(m->dir, "std.rho"))
            || is_dir_exact(path_join(m->dir, "std"))
            || file_exists_exact(path_join(r->g->root->dir, "std.rho"))
            || is_dir_exact(path_join(r->g->root->dir, "std"))
            || (vendor && is_dir_exact(path_join(vendor, "std")))) {
            diag_err(u->span, "nothing outside the reserved std/ may be named 'std'");
            r->ok = false;
            return;
        }
        if (!std || !is_dir(std)) {
            diag_err(u->span, "the reserved std/ directory does not exist");
            r->ok = false;
            return;
        }
        bases[nbases++] = std;
    } else {
        bases[nbases++] = m->dir;
        bases[nbases++] = r->g->root->dir;
        // rho-pkg (Phase P): vendor/ is a first-segment base after the
        // root — `rho build` consumes the vendored layout directly
        const char *vendor = mods_vendor_dir(r->g->root->dir);
        if (vendor) bases[nbases++] = vendor;
    }

    // the dotted name for diagnostics
    const char *dotted = sym_str(segs[0]);
    for (usize i = 1; i < nsegs; i++)
        dotted = arena_sprintf(g_ar, "%s.%s", dotted, sym_str(segs[i]));
    // the binding's source spelling (A8's collision message shows it)
    const char *srcsp = un->as.id
        ? arena_sprintf(g_ar, "%s as %s", dotted, sym_str(un->as))
        : dotted;

    for (usize b = 0; b < nbases; b++) {
        const char *cur = bases[b];
        Module *landed = NULL;   // set when the prefix ended on a file module

        // the reserved base already consumed segs[0]
        usize i = sym_eq(segs[0], intern("std")) ? 1 : 0;
        for (; i + 1 < nsegs; i++) {
            const char *name = sym_str(segs[i]);
            if (is_dir_exact(path_join(cur, name))) {
                cur = path_join(cur, name);
                continue;
            }
            const char *file = arena_sprintf(g_ar, "%s/%s.rho", cur, name);
            if (file_exists_exact(file) && i + 2 == nsegs) {
                landed = load_module(r, file, u);
                if (!landed) return;
                break;
            }
            if (file_exists_exact(file)) {
                diag_err(u->span, "'%s' is a file module; it cannot contain '%s'",
                         name, sym_str(segs[i + 1]));
                r->ok = false;
                return;
            }
            goto next_base;
        }

        if (landed) {
            // item import from the landed file module
            const char *seg = sym_str(segs[nsegs - 1]);
            Node *it = map_get(landed->items, seg);
            if (!it) goto next_base;
            if (!it->pub) {
                diag_err(u->span, "'%s' is not pub in '%s'", seg, landed->path);
                r->ok = false;
                return;
            }
            if (landed->pkg_dir && !path_in_package(m->path, landed->pkg_dir)) {
                diag_err(u->span, "'%s' is package-private inside '%s'",
                         landed->path, landed->pkg_dir);
                r->ok = false;
                return;
            }
            Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
            memset(bi, 0, sizeof *bi);
            bi->kind = BIND_ITEM;
            bi->name = un->as.id ? un->as : segs[nsegs - 1];
            bi->item = it;
            bi->home = landed;
            bind_import(r, m, u, bi, srcsp);
            return;
        }

        {
            const char *seg = sym_str(segs[nsegs - 1]);
            const char *mod_file = arena_sprintf(g_ar, "%s/%s.rho", cur, seg);
            const char *mod_dir = path_join(cur, seg);
            const char *mod_lib = path_join(mod_dir, "lib.rho");

            bool has_file = file_exists_exact(mod_file);
            bool has_pkg = is_dir_exact(mod_dir) && file_exists_exact(mod_lib);
            if (has_file && has_pkg) {
                diag_err(u->span, "ambiguous module '%s': both '%s' and '%s' match",
                         seg, mod_file, mod_lib);
                r->ok = false;
                return;
            }
            if (has_file || has_pkg) {
                const char *target = has_file ? mod_file : mod_lib;
                Module *tm = load_module(r, target, u);
                if (!tm) return;
                if (!tm->is_facade && tm->pkg_dir
                    && !path_in_package(m->path, tm->pkg_dir)) {
                    diag_err(u->span, "'%s' is package-private inside '%s'",
                             target, tm->pkg_dir);
                    r->ok = false;
                    return;
                }
                Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
                memset(bi, 0, sizeof *bi);
                bi->kind = BIND_MODULE;
                bi->name = un->as.id ? un->as : segs[nsegs - 1];
                bi->m = tm;
                bind_import(r, m, u, bi, srcsp);
                return;
            }
            // item of the package facade the path landed in
            const char *landed_lib = path_join(cur, "lib.rho");
            if (nsegs >= 2 && is_dir_exact(cur) && file_exists_exact(landed_lib)) {
                Module *host = load_module(r, landed_lib, u);
                if (host) {
                    Node *it = map_get(host->items, seg);
                    if (it && it->pub) {
                        // a facade is the package's whole public surface
                        Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
                        memset(bi, 0, sizeof *bi);
                        bi->kind = BIND_ITEM;
                        bi->name = un->as.id ? un->as : segs[nsegs - 1];
                        bi->item = it;
                        bi->home = host;
                        bind_import(r, m, u, bi, srcsp);
                        return;
                    }
                    Binding *rx = map_get(host->reexports, seg);
                    if (rx) {
                        Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
                        memset(bi, 0, sizeof *bi);
                        *bi = *rx;
                        bi->name = un->as.id ? un->as : segs[nsegs - 1];
                        bi->src = NULL;
                        bind_import(r, m, u, bi, srcsp);
                        return;
                    }
                }
            }
        }
    next_base:;
    }

    diag_err(u->span, "unresolved use '%s'", dotted);
    r->ok = false;
}

static void resolve_pub_use(Res *r, Module *m, Node *u) {
    UseNode *un = &u->u.use_;
    Sym *segs = un->segs;
    usize nsegs = ALEN(segs);

    if (!m->is_facade) {
        diag_err(u->span, "pub use is legal only in a facade (lib.rho)");
        r->ok = false;
        return;
    }

    // the binding's source spelling (A8's collision message shows it;
    // the star form spells its path with the star — the star binds
    // every public item of the target under its own law)
    const char *pdotted = sym_str(segs[0]);
    for (usize i = 1; i < nsegs; i++)
        pdotted = arena_sprintf(g_ar, "%s.%s", pdotted, sym_str(segs[i]));
    const char *srcsp = un->star
        ? arena_sprintf(g_ar, "%s.*", pdotted)
        : (un->as.id ? arena_sprintf(g_ar, "%s as %s", pdotted, sym_str(un->as))
                     : pdotted);

    // prefix walk: directories descend; the last prefix segment may be
    // a sibling FILE module (pub use colors.red — colors.rho). The walk
    // starts in the facade's own directory and may restart from the
    // entry's directory (package self-reference: pub use geom.deep).
    Module *landed_file = NULL;
    const char *cur = NULL;
    const char *bases[2] = { m->dir, r->g->root->dir };
    for (usize b = 0; b < 2 && !cur && !landed_file; b++) {
        const char *walk = bases[b];
        usize upto = un->star ? nsegs : nsegs - 1;
        bool alive = true;
        for (usize i = 0; i < upto; i++) {
            const char *name = sym_str(segs[i]);
            const char *next = path_join(walk, name);
            const char *file = arena_sprintf(g_ar, "%s/%s.rho", walk, name);
            if (is_dir_exact(next)) {
                walk = next;
                continue;
            }
            if (file_exists_exact(file) && i + 1 == upto) {
                landed_file = load_module(r, file, u);
                if (!landed_file) return;
                break;
            }
            alive = false;
            break;
        }
        if (alive) cur = walk;
    }
    if (!cur && !landed_file) {
        diag_err(u->span, "pub use: '%s' does not name a sibling module or package",
                 sym_str(segs[0]));
        r->ok = false;
        return;
    }

    if (un->star) {
        // pub use tools.*; — every public item of the landed module
        const char *lib = path_join(cur, "lib.rho");
        Module *sub = landed_file;
        if (!sub && is_dir_exact(cur) && file_exists_exact(lib)) sub = load_module(r, lib, u);
        if (!sub) {
            diag_err(u->span, "pub use: '%s' has no facade to flatten", cur);
            r->ok = false;
            return;
        }
        for (usize i = 0; i < map_len(sub->items); i++) {
            Node *it = map_val(sub->items, i);
            if (!it->pub) continue;
            Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
            memset(bi, 0, sizeof *bi);
            bi->kind = BIND_ITEM;
            bi->name = intern(map_key(sub->items, i));
            bi->item = it;
            bi->home = sub;
            map_put(m->reexports, map_key(sub->items, i), bi);
            // spec §6: pub use BINDS the item — the facade's own
            // body uses the name too (the outward monopoly does
            // not hollow the inward binding; the sibling-import
            // row's root, session 130). The inward put rides the
            // collision law like any binding (A8)
            bind_import(r, m, u, bi, srcsp);
            if (!r->ok) return;
        }
        return;
    }
    if (landed_file) {
        // pub use colors.red; — one public item of the sibling file
        const char *seg = sym_str(segs[nsegs - 1]);
        Node *it = map_get(landed_file->items, seg);
        if (!it || !it->pub) {
            diag_err(u->span, "pub use: no public '%s' in '%s'",
                     seg, landed_file->path);
            r->ok = false;
            return;
        }
        Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
        memset(bi, 0, sizeof *bi);
        bi->kind = BIND_ITEM;
        bi->name = un->as.id ? un->as : segs[nsegs - 1];
        bi->item = it;
        bi->home = landed_file;
        map_put(m->reexports, sym_str(bi->name), bi);
        bind_import(r, m, u, bi, srcsp);
        return;
    }

    const char *seg = sym_str(segs[nsegs - 1]);
    const char *mod_file = arena_sprintf(g_ar, "%s/%s.rho", cur, seg);
    const char *mod_dir = path_join(cur, seg);
    const char *mod_lib = path_join(mod_dir, "lib.rho");

    if (file_exists_exact(mod_file)) {
        Module *tm = load_module(r, mod_file, u);
        if (!tm) return;
        Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
        memset(bi, 0, sizeof *bi);
        bi->kind = BIND_MODULE;
        bi->name = un->as.id ? un->as : segs[nsegs - 1];
        bi->m = tm;
        map_put(m->reexports, sym_str(bi->name), bi);
        bind_import(r, m, u, bi, srcsp);
        return;
    }
    if (is_dir_exact(mod_dir) && file_exists_exact(mod_lib)) {
        // re-export a subpackage: pub use sub; / pub use sub.name as n;
        // where sub is a directory package — the subPACKAGE binds.
        Module *tm = load_module(r, mod_lib, u);
        if (!tm) return;
        Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
        memset(bi, 0, sizeof *bi);
        bi->kind = BIND_MODULE;
        bi->name = un->as.id ? un->as : segs[nsegs - 1];
        bi->m = tm;
        map_put(m->reexports, sym_str(bi->name), bi);
        bind_import(r, m, u, bi, srcsp);
        return;
    }
    // pub use sub.name; — one public item of the package at cur
    const char *lib = path_join(cur, "lib.rho");
    if (file_exists_exact(lib)) {
        Module *sub = load_module(r, lib, u);
        if (sub) {
            Node *it = map_get(sub->items, seg);
            if (it && it->pub) {
                Binding *bi = arena_alloc(g_ar, sizeof *bi, 16);
                memset(bi, 0, sizeof *bi);
                bi->kind = BIND_ITEM;
                bi->name = un->as.id ? un->as : segs[nsegs - 1];
                bi->item = it;
                bi->home = sub;
                map_put(m->reexports, sym_str(bi->name), bi);
                bind_import(r, m, u, bi, srcsp);
                return;
            }
        }
    }
    diag_err(u->span, "pub use: nothing named '%s' to re-export under '%s'",
             seg, m->path);
    r->ok = false;
}

// ---- loading -----------------------------------------------------------------------

static Module *load_module(Res *r, const char *path, Node *use_site) {
    ModGraph *g = r->g;
    Module *cached = map_get(g->by_path, path);
    if (cached) {
        if (cached->load_state == 1) {
            diag_err(use_site ? use_site->span : SPAN_NONE,
                     "module cycle through '%s'", path);
            r->ok = false;
            return NULL;
        }
        return cached;
    }
    Module *m = module_new(g, path, false);
    m->load_state = 1;
    if (!mod_load_file_into(m)) {
        r->ok = false;
        m->load_state = 2;
        return NULL;
    }
    // resolve this module's own uses (BFS)
    for (usize i = 0; i < ALEN(m->pf->decls); i++) {
        Node *d = m->pf->decls[i];
        if (d->kind != ND_USE) continue;
        if (d->pub) resolve_pub_use(r, m, d);
        else resolve_use(r, m, d);
    }
    m->load_state = 2;
    return m;
}

// ---- use closures (B3.2) ---------------------------------------------------------
//
// closure(M) = {M} ∪ (every bound module and item home, transitively
// through those modules' imports and re-export sources). Extension
// methods participate exactly in this set (type-system §6).
//
// The walk is memoized per `of`: a module already in of->closure has
// had its imports walked for that closure, so it returns instead of
// recursing. Without the guard the DFS explores every distinct PATH
// through the import DAG (exponential on diamond-shaped use graphs —
// the compiler facade's wide top fan-out blew past every case cap;
// the self mirror in libs/compiler/modsys has always had the guard).

static void closure_walk(Module *m, Module *of, bool *changed) {
    for (usize i = 0; i < ALEN(of->closure); i++)
        if (of->closure[i] == m) return;
    APUSH(of->closure, m);
    *changed = true;
    for (usize i = 0; i < map_len(m->imports); i++) {
        Binding *b = map_val(m->imports, i);
        Module *target = b->kind == BIND_MODULE ? b->m : b->home;
        if (target) closure_walk(target, of, changed);
    }
    for (usize i = 0; i < map_len(m->reexports); i++) {
        Binding *b = map_val(m->reexports, i);
        Module *target = b->kind == BIND_MODULE ? b->m : b->home;
        if (target) closure_walk(target, of, changed);
    }
}

static void compute_closures(ModGraph *g) {
    for (usize i = 0; i < ALEN(g->modules); i++) {
        Module *m = g->modules[i];
        bool changed = true;
        while (changed) {
            changed = false;
            closure_walk(m, m, &changed);
        }
    }
}

// ---- entry -----------------------------------------------------------------------------

ModGraph *mods_load(const char *entry_path) {
    ModGraph *g = arena_alloc(g_ar, sizeof *g, 16);
    memset(g, 0, sizeof *g);
    g->by_path = map_new();
    g->ok = true;

    if (!file_exists(entry_path) && !mods_overlay_has(entry_path)) {
        diag_usage("cannot read '%s'", entry_path);
        g->ok = false;
        return g;
    }

    Res r = { .g = g, .user = NULL, .ok = true };
    Module *root = module_new(g, entry_path, true);
    root->load_state = 1;
    g->root = root;
    if (!mod_load_file_into(root)) {
        g->ok = false;
        return g;
    }
    for (usize i = 0; i < ALEN(root->pf->decls); i++) {
        Node *d = root->pf->decls[i];
        if (d->kind != ND_USE) continue;
        if (d->pub) resolve_pub_use(&r, root, d);
        else resolve_use(&r, root, d);
    }
    root->load_state = 2;

    // any queued modules from BFS? load_module loaded uses eagerly, so
    // everything reachable is in g->modules already.
    compute_closures(g);
    g->ok = g->ok && r.ok;
    return g;
}
