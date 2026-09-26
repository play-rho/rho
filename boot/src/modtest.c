// modtest.c — module loader tests over /tmp fixture trees.

#define _POSIX_C_SOURCE 200809L
#include <unistd.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <stdlib.h>

#include "mods.h"
#include "selftest.h"

static jmp_buf g_jb;
static Arena *g_ar;
static int g_dirseq = 0;

// deterministic unique dir per test (mkdtemp is hidden under -std=c11)
static char *fresh_dir(char *buf, size_t n) {
  snprintf(buf, n, "/tmp/rhomod%d_%d", (int)getpid(), g_dirseq++);
  mkdir(buf, 0755);
  return buf;
}

static void write_file(const char *dir, const char *name, const char *text) {
  char path[512];
  snprintf(path, sizeof path, "%s/%s", dir, name);
  FILE *f = fopen(path, "w");
  if (!f) {
    st_fail(__FILE__, __LINE__, "cannot write fixture %s", path);
    return;
  }
  fputs(text, f);
  fclose(f);
}

static char *g_capture;

// loads a program, capturing stderr; returns NULL on refusal
static ModGraph *load_capturing(const char *entry) {
  fflush(stderr);
  int efd = dup(fileno(stderr));
  char tmpl[] = "/tmp/rhomodXXXXXX";
  int tfd = mkstemp(tmpl);
  if (tfd < 0) return NULL;
  dup2(tfd, fileno(stderr));
  Diag diag = {.ar = g_ar, .errors = 0, .abort = &g_jb};
  Diag *saved = g_diag;
  g_diag = &diag;
  ModGraph *g = NULL;
  if (setjmp(g_jb) == 0) g = load_program(g_ar, entry);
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
  return g;
}

static bool fails_with(const char *entry, const char *needle) {
  ModGraph *g = load_capturing(entry);
  bool hit = g == NULL && strstr(g_capture, needle) != NULL;
  if (!hit)
    fprintf(stdout, "\n  [mod diag mismatch] want '%s' in:\n%s\n", needle,
            g_capture);
  return hit;
}

static ModGraph *must_load(const char *entry) {
  ModGraph *g = load_capturing(entry);
  if (!g) st_fail(__FILE__, __LINE__, "load failed: %s\n%s", entry, g_capture);
  return g;
}

static void test_mod_basic_file(void) {
  g_ar = arena_new();
  char dir[64];
  fresh_dir(dir, sizeof dir);
  write_file(dir, "main.rho", "use helper;\nfn main() -> i32 { return 0; }\n");
  write_file(dir, "helper.rho", "pub const K: i32 = 7;\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/main.rho", dir);
  ModGraph *g = must_load(entry);
  CHECK_I64((long long)g->nloaded, 3); // root + prelude + helper
  Module *root = g->root;
  CHECK_I64((long long)root->nbindings, 1);
  CHECK(root->bindings[0].target->name == sym_cstr(g_ar, "helper"));
  CHECK(!root->bindings[0].is_item);
  CHECK(g->prelude->is_prelude);
}

static void test_mod_two_bases(void) {
  g_ar = arena_new();
  char base[64];
  fresh_dir(base, sizeof base);
  char sub[256], ent[256];
  snprintf(sub, sizeof sub, "%s/sub", base);
  snprintf(ent, sizeof ent, "%s/entry", base);
  mkdir(sub, 0755);
  mkdir(ent, 0755);
  // sub/main.rho uses util — resolves against sub/ (user's base),
  // shadowing entry/util.rho
  write_file(sub, "main.rho", "use util;\nfn main() {}\n");
  write_file(sub, "util.rho", "pub const WHICH: i32 = 1;\n");
  write_file(ent, "util.rho", "pub const WHICH: i32 = 2;\n");
  write_file(ent, "main.rho", "fn main() {}\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/sub/main.rho", base);
  ModGraph *g = must_load(entry);
  (void)g;
  // the util loaded is sub/util.rho (user's base wins)
  Module *util = NULL;
  for (size_t i = 0; i < g->nloaded; i++) {
    Module *m = g->loaded[i];
    if (m->name == sym_cstr(g_ar, "util")) util = m;
  }
  CHECK(util != NULL);
  CHECK(util && strstr(util->path, "/sub/util.rho") != NULL);
}

static void test_mod_package_facade(void) {
  g_ar = arena_new();
  char base[64];
  fresh_dir(base, sizeof base);
  char pkg[256];
  snprintf(pkg, sizeof pkg, "%s/geom", base);
  mkdir(pkg, 0755);
  write_file(pkg, "lib.rho", "pub fn area() -> i32 { return 3; }\n");
  write_file(pkg, "vec.rho", "pub const V: i32 = 1;\n");
  write_file(base, "main.rho", "use geom;\nfn main() {}\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/main.rho", base);
  ModGraph *g = must_load(entry);
  CHECK_I64((long long)g->nloaded, 3); // root + prelude + facade
  CHECK(g->root->bindings[0].target->is_facade);
  CHECK(g->root->bindings[0].target->name == sym_cstr(g_ar, "lib"));

  // from outside: interior files are package-private
  write_file(base, "main.rho", "use geom.vec;\nfn main() {}\n");
  CHECK(fails_with(entry, "package-private"));
}

static void test_mod_sibling_files(void) {
  g_ar = arena_new();
  char base[64];
  fresh_dir(base, sizeof base);
  // inside the package: the facade may use its siblings
  char pkg[256];
  snprintf(pkg, sizeof pkg, "%s/web", base);
  mkdir(pkg, 0755);
  write_file(pkg, "lib.rho", "use web.strs;\npub fn hi() -> i32 { return 1; }\n");
  write_file(pkg, "strs.rho", "pub fn up() -> i32 { return 2; }\n");
  write_file(base, "main.rho", "use web;\nfn main() {}\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/main.rho", base);
  ModGraph *g = must_load(entry);
  CHECK_I64((long long)g->nloaded, 4); // root+prelude+facade+strs
}

static void test_mod_ambiguity(void) {
  g_ar = arena_new();
  char base[64];
  fresh_dir(base, sizeof base);
  char pkg[256];
  snprintf(pkg, sizeof pkg, "%s/foo", base);
  mkdir(pkg, 0755);
  write_file(pkg, "lib.rho", "pub fn x() {}\n");
  write_file(base, "foo.rho", "pub fn y() {}\n");
  write_file(base, "main.rho", "use foo;\nfn main() {}\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/main.rho", base);
  CHECK(fails_with(entry, "ambiguous"));
}

static void test_mod_subpackage_closed(void) {
  g_ar = arena_new();
  char base[64];
  fresh_dir(base, sizeof base);
  char pkg[256], sub[256];
  snprintf(pkg, sizeof pkg, "%s/geom", base);
  snprintf(sub, sizeof sub, "%s/units", pkg);
  mkdir(pkg, 0755);
  mkdir(sub, 0755);
  write_file(pkg, "lib.rho", "pub use units;\n");
  write_file(sub, "lib.rho", "pub const MM: i32 = 1;\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/main.rho", base);
  write_file(base, "main.rho", "use geom.units;\nfn main() {}\n");
  ModGraph *g = must_load(entry);
  CHECK(g->root->bindings[0].target->name == sym_cstr(g_ar, "lib"));
  // deeper descent from outside refuses
  write_file(sub, "inner.rho", "pub const X: i32 = 1;\n");
  write_file(base, "main.rho", "use geom.units.inner;\nfn main() {}\n");
  CHECK(fails_with(entry, "closed from the outside"));
}

static void test_mod_item_binding(void) {
  g_ar = arena_new();
  char base[64];
  fresh_dir(base, sizeof base);
  write_file(base, "helper.rho", "pub const K: i32 = 5;\n");
  write_file(base, "main.rho", "use helper.K;\nfn main() {}\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/main.rho", base);
  ModGraph *g = must_load(entry);
  CHECK(g->root->bindings[0].is_item);
  CHECK(g->root->bindings[0].item == sym_cstr(g_ar, "K"));
  CHECK(g->root->bindings[0].target->name == sym_cstr(g_ar, "helper"));
}

static void test_mod_unknown(void) {
  g_ar = arena_new();
  char base[64];
  fresh_dir(base, sizeof base);
  write_file(base, "main.rho", "use missing;\nfn main() {}\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/main.rho", base);
  CHECK(fails_with(entry, "unknown module 'missing'"));
  write_file(base, "main.rho", "use std;\nfn main() {}\n");
  CHECK(fails_with(entry, "does not name a module inside std/"));
}

static void test_mod_nested_dirs(void) {
  g_ar = arena_new();
  char base[64];
  fresh_dir(base, sizeof base);
  char a[256], ab[256];
  snprintf(a, sizeof a, "%s/a", base);
  snprintf(ab, sizeof ab, "%s/a/b", base);
  mkdir(a, 0755);
  mkdir(ab, 0755);
  write_file(ab, "deep.rho", "pub const D: i32 = 9;\n");
  write_file(base, "main.rho", "use a.b.deep;\nfn main() {}\n");
  char entry[512];
  snprintf(entry, sizeof entry, "%s/main.rho", base);
  ModGraph *g = must_load(entry);
  Module *deep = g->root->bindings[0].target;
  CHECK(deep->name == sym_cstr(g_ar, "deep"));
  // a directory without lib.rho as final segment refuses
  write_file(base, "main.rho", "use a.b;\nfn main() {}\n");
  CHECK(fails_with(entry, "without a lib.rho facade"));
}

REGISTER_TEST(test_mod_basic_file)
REGISTER_TEST(test_mod_two_bases)
REGISTER_TEST(test_mod_package_facade)
REGISTER_TEST(test_mod_sibling_files)
REGISTER_TEST(test_mod_ambiguity)
REGISTER_TEST(test_mod_subpackage_closed)
REGISTER_TEST(test_mod_item_binding)
REGISTER_TEST(test_mod_unknown)
REGISTER_TEST(test_mod_nested_dirs)
