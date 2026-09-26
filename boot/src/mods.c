// mods.c — module graph loading: two-base resolution, the reserved
// std segment, packages behind lib.rho facades, package privacy.
//
// The loader owns *where things are*; the checker owns *what is
// visible*: item bindings are recorded here and validated once the
// symbol tables exist (B4).

#include "mods.h"
#include "parse.h"

#ifdef RHO_STD_PATH
#define DEFAULT_STD_PATH RHO_STD_PATH
#else
#define DEFAULT_STD_PATH NULL
#endif

#if defined(__APPLE__)
#include <mach-o/dyld.h>
#else
#include <unistd.h>
#endif

const char *std_root(Arena *ar) {
  if (DEFAULT_STD_PATH) return DEFAULT_STD_PATH;
  char exe[4096];
  bool ok = false;
#if defined(__APPLE__)
  uint32_t size = sizeof exe;
  ok = _NSGetExecutablePath(exe, &size) == 0;
#else
  ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
  ok = n > 0;
  if (ok) exe[n] = 0;
#endif
  if (ok) {
    const char *dir = path_dirname(ar, exe);
    const char *std = path_join(ar, dir, "../std");
    if (path_is_dir(std)) return std;
    return path_join(ar, dir, "std");
  }
  return "std";
}

// ------------------------------------------------------------- probing

typedef enum {
  SEG_NONE = 0,
  SEG_FILE,    // <seg>.rho
  SEG_DIR,     // <seg>/ without lib.rho
  SEG_PACKAGE, // <seg>/ with lib.rho
} SegKind;

typedef struct {
  SegKind kind;
  const char *file; // SEG_FILE: the .rho; SEG_PACKAGE: lib.rho
  const char *dir;  // SEG_DIR / SEG_PACKAGE: directory
} SegHit;

static SegHit probe_seg(Arena *ar, const char *base, Sym seg) {
  SegHit h = {0};
  const char *as_dir = sym_fmt(ar, "%s/%s", base, seg);
  if (path_is_dir(as_dir)) {
    const char *lib = sym_fmt(ar, "%s/lib.rho", as_dir);
    if (path_exists(lib)) {
      h.kind = SEG_PACKAGE;
      h.dir = as_dir;
      h.file = lib;
    } else {
      h.kind = SEG_DIR;
      h.dir = as_dir;
    }
    return h;
  }
  const char *as_file = sym_fmt(ar, "%s/%s.rho", base, seg);
  if (path_exists(as_file)) {
    h.kind = SEG_FILE;
    h.file = as_file;
  }
  return h;
}

// ------------------------------------------------------------- graph

static Module *load_module_file(ModGraph *g, const char *path, bool is_facade,
                                Package *pkg) {
  SrcFile *f = read_file(g->ar, path);
  if (!f) d_err(NOSPAN, "cannot open module '%s'", path);
  Lexed *lx = lex_file(g->ar, f);
  Module *m = parse_module(g->ar, lx);
  m->is_facade = is_facade;
  m->pkg = pkg;
  m->dir = path_dirname(g->ar, path);
  return m;
}

static Module *queue_module(ModGraph *g, const char *path, bool is_facade,
                            Package *pkg) {
  Module *m = map_get(&g->by_path, sym_cstr(g->ar, path));
  if (m) return m;
  m = load_module_file(g, path, is_facade, pkg);
  map_put(&g->by_path, sym_cstr(g->ar, path), m);
  APUSH_AR(g->ar, g->loaded, g->nloaded, m);
  return m;
}

static void add_binding(ModGraph *g, Module *from, Decl *d, Module *target,
                        Sym item, bool is_item) {
  UseBinding b = {.decl = d, .target = target, .item = item,
                  .is_item = is_item, .span = d->span};
  APUSH_AR(g->ar, from->bindings, from->nbindings, b);
}

// Resolves one use declaration from module `from`.
static void resolve_use(ModGraph *g, Module *from, Decl *d) {
  Arena *ar = g->ar;
  UsePath *up = &d->u.use_.path;

  const char *bases[2] = {from->dir, g->entry_dir};
  size_t nbases = from->dir == g->entry_dir ? 1 : 2;

  bool is_std = up->nsegs > 0 && up->segs[0] == sym_cstr(ar, "std");
  const char *base = NULL;
  size_t start = 0;

  if (is_std) {
    base = std_root(ar);
    start = 1;
    if (up->nsegs == 1)
      d_err(d->span, "'use std;' does not name a module inside std/");
  } else {
    size_t found = nbases;
    for (size_t b = 0; b < nbases; b++) {
      if (probe_seg(ar, bases[b], up->segs[0]).kind != SEG_NONE) {
        found = b;
        break;
      }
    }
    if (found == nbases)
      d_err(d->span, "unknown module '%s' (searched %s%s%s)", up->segs[0],
            bases[0], nbases == 2 ? " and " : "",
            nbases == 2 ? bases[1] : "");
    base = bases[found];
  }

  Package *cur_pkg = from->pkg; // the package the walk sits in
  bool in_foreign = cur_pkg != NULL &&
                    strcmp(cur_pkg->dir, from->dir) != 0; // unused; kept simple
  (void)in_foreign;
  Module *landing = NULL; // module the previous segment landed on
  const char *cur_dir = base;

  for (size_t i = start; i < up->nsegs; i++) {
    bool last = (i + 1 == up->nsegs);
    SegHit h = probe_seg(ar, cur_dir, up->segs[i]);

    if (h.kind == SEG_NONE) {
      // module-first: the final segment may bind a public item of the
      // landing module — recorded here, validated by the checker
      if (last && landing != NULL && !up->star) {
        add_binding(g, from, d, landing, up->segs[i], true);
        return;
      }
      d_err(d->span, "unknown module '%s' under '%s'", up->segs[i], cur_dir);
    }

    // exactly one real body: a directory and a same-scope .rho file
    if (h.kind == SEG_PACKAGE || h.kind == SEG_DIR) {
      const char *sib = sym_fmt(ar, "%s/%s.rho", cur_dir, up->segs[i]);
      if (path_exists(sib)) {
        d_err(d->span, "ambiguous module '%s': both '%s' and '%s' exist",
              up->segs[i], h.kind == SEG_PACKAGE ? h.file : h.dir, sib);
      }
    }

    if (h.kind == SEG_FILE) {
      // files inside a package directory are package-private
      bool foreign_dir = (cur_pkg != NULL && cur_pkg != from->pkg);
      if (foreign_dir && (cur_pkg == NULL || strcmp(cur_dir, cur_pkg->dir) == 0)) {
        // file sits directly in a package we entered from outside
        if (cur_pkg != from->pkg)
          d_err(d->span, "'%s' is package-private (inside '%s')",
                up->segs[i], cur_pkg->dir);
      }
      Module *m = queue_module(g, h.file, false, cur_pkg);
      if (last) {
        add_binding(g, from, d, m, NULL, false);
        return;
      }
      landing = m;
      cur_dir = m->dir;
      continue;
    }

    if (h.kind == SEG_PACKAGE) {
      Sym dir_key = sym_cstr(ar, h.dir);
      Package *pkg = map_get(&g->by_pkg_dir, dir_key);
      if (!pkg) {
        pkg = arena_zalloc(ar, sizeof(Package), 8);
        pkg->dir = h.dir;
        map_put(&g->by_pkg_dir, dir_key, pkg);
      }
      Module *facade = queue_module(g, h.file, true, pkg);
      pkg->facade = facade;
      // subpackages are closed from the outside: after crossing into
      // a foreign package, the next segment may only be that package
      // itself being the final one — no deeper descent
      if (cur_pkg != NULL && cur_pkg != from->pkg && !last)
        d_err(d->span,
              "'%s' is closed from the outside (name packages through their facades, one level at a time)",
              up->segs[i]);
      if (last) {
        add_binding(g, from, d, facade, NULL, false);
        return;
      }
      landing = facade;
      cur_dir = h.dir;
      cur_pkg = pkg;
      continue;
    }

    // plain directory: descend the loose namespace
    if (last)
      d_err(d->span, "'%s' is a directory without a lib.rho facade",
            up->segs[i]);
    cur_dir = h.dir;
  }
}

ModGraph *load_program(Arena *ar, const char *entry_path) {
  ModGraph *g = arena_zalloc(ar, sizeof(ModGraph), 8);
  g->ar = ar;
  map_init(&g->by_path, ar);
  map_init(&g->by_pkg_dir, ar);
  if (!path_exists(entry_path))
    d_err(NOSPAN, "cannot open entry file '%s'", entry_path);
  g->entry_dir = path_dirname(ar, entry_path);
  g->root = load_module_file(g, entry_path, false, NULL);
  map_put(&g->by_path, sym_cstr(ar, entry_path), g->root);
  APUSH_AR(g->ar, g->loaded, g->nloaded, g->root);
  g->prelude = load_prelude(ar);
  APUSH_AR(g->ar, g->loaded, g->nloaded, g->prelude);

  // BFS: each loaded module's uses resolve in declaration order
  for (size_t i = 0; i < g->nloaded; i++) {
    Module *m = g->loaded[i];
    for (size_t j = 0; j < m->ndecls; j++) {
      if (m->decls[j]->k == D_USE)
        resolve_use(g, m, m->decls[j]);
    }
  }
  return g;
}
