// selftest.c — the unit-test runner plus utility-layer tests.

#include "rho.h"
#include "selftest.h"

TestCase g_tests[512];
int g_test_count = 0;
const char *g_test_cur = NULL;
int g_test_failures = 0;

void st_fail(const char *file, int line, const char *fmt, ...) {
  g_test_failures++;
  fprintf(stderr, "FAIL %s (%s:%d): ", g_test_cur, file, line);
  va_list ap;
  va_start(ap, fmt);
  vfprintf(stderr, fmt, ap);
  va_end(ap);
  fputc('\n', stderr);
}

int selftest_main(void) {
  for (int i = 0; i < g_test_count; i++) {
    g_test_cur = g_tests[i].name;
    int before = g_test_failures;
    g_tests[i].fn();
    if (g_test_failures == before) printf("ok   %s\n", g_tests[i].name);
  }
  printf("%d/%d passed\n", g_test_count - g_test_failures, g_test_count);
  return g_test_failures ? 1 : 0;
}

// ------------------------------------------------------------------ tests

static void test_arena_basic(void) {
  Arena *a = arena_new();
  char *s = arena_strn(a, "hello", 5);
  CHECK_STR(s, "hello");
  int *p = arena_zalloc(a, sizeof(int) * 10, 4);
  for (int i = 0; i < 10; i++) CHECK_I64(p[i], 0);
  p[3] = 42;
  CHECK_I64(p[3], 42);
  // many allocations across several blocks
  size_t total = 0;
  for (int i = 0; i < 5000; i++) {
    void *q = arena_alloc(a, 100, 8);
    CHECK(((uintptr_t)q & 7) == 0);
    total += 100;
  }
  CHECK(total == 500000);
}

static void test_buf(void) {
  Arena *a = arena_new();
  Buf b;
  buf_init(&b);
  buf_puts(&b, "one ");
  buf_putc(&b, 'x');
  buf_printf(&b, " %d-%s", 42, "go");
  char *s = buf_finish(&b, a);
  CHECK_STR(s, "one x 42-go");
  CHECK(b.p == NULL);
  // large content forces growth
  buf_init(&b);
  for (int i = 0; i < 10000; i++) buf_putc(&b, 'a' + (i % 26));
  char *big = buf_finish(&b, a);
  CHECK_I64((long long)strlen(big), 10000);
  CHECK(big[0] == 'a' && big[25] == 'z' && big[26] == 'a');
}

static void test_intern(void) {
  Arena *a = arena_new();
  Sym x = sym_intern(a, "alpha", 5);
  Sym y = sym_cstr(a, "alpha");
  Sym z = sym_intern(a, "alphabet", 8);
  CHECK(x == y);
  CHECK(x != z);
  CHECK_STR(x, "alpha");
  Sym f = sym_fmt(a, "t%d_%s", 7, "x");
  CHECK_STR(f, "t7_x");
  CHECK(f == sym_fmt(a, "t%d_%s", 7, "x"));
}

static void test_map(void) {
  Arena *a = arena_new();
  Map m;
  map_init(&m, a);
  int v1 = 1, v2 = 2, v3 = 3;
  map_put(&m, sym_cstr(a, "a"), &v1);
  map_put(&m, sym_cstr(a, "b"), &v2);
  CHECK(map_get(&m, sym_cstr(a, "a")) == &v1);
  CHECK(map_get(&m, sym_cstr(a, "zzz")) == NULL);
  CHECK(map_add(&m, sym_cstr(a, "a"), &v3) == false);
  CHECK(map_get(&m, sym_cstr(a, "a")) == &v1);
  // overwrite through put
  map_put(&m, sym_cstr(a, "a"), &v3);
  CHECK(map_get(&m, sym_cstr(a, "a")) == &v3);
  // insertion order is deterministic
  map_put(&m, sym_cstr(a, "c"), &v1);
  Sym order[3] = {sym_cstr(a, "a"), sym_cstr(a, "b"), sym_cstr(a, "c")};
  int idx = 0;
  for (MapEnt *e = m.first; e; e = e->next, idx++) {
    CHECK(idx < 3);
    CHECK(e->key == order[idx]);
  }
  CHECK_I64(idx, 3);
  // growth: 1000 keys, all present, order preserved
  for (int i = 0; i < 1000; i++) {
    Sym k = sym_fmt(a, "k%d", i);
    int *vp = arena_zalloc(a, sizeof(int), 4);
    *vp = i;
    map_put(&m, k, vp);
  }
  for (int i = 0; i < 1000; i++) {
    Sym k = sym_fmt(a, "k%d", i);
    int *vp = map_get(&m, k);
    CHECK(vp != NULL && *vp == i);
  }
  size_t n = 0;
  for (MapEnt *e = m.first; e; e = e->next) n++;
  CHECK_I64((long long)n, 1003);
}

static void test_paths(void) {
  Arena *a = arena_new();
  CHECK_STR(path_dirname(a, "src/main.rho"), "src");
  CHECK_STR(path_dirname(a, "main.rho"), ".");
  CHECK_STR(path_dirname(a, "/x/y.rho"), "/x");
  CHECK_STR(path_basename("a/b/c.rho"), "c.rho");
  CHECK_STR(path_stem(a, "a/wonder.rho"), "wonder");
  CHECK_STR(path_stem(a, "noext"), "noext");
  CHECK_STR(path_join(a, "dir", "f.rho"), "dir/f.rho");
  CHECK_STR(path_join(a, ".", "f.rho"), "f.rho");
  CHECK(path_has_ext("x/f.rho", ".rho"));
  CHECK(!path_has_ext("x/frho", ".rho"));
  CHECK(path_exists("Makefile"));
  CHECK(!path_exists("no-such-file-xyz"));
  CHECK(path_is_dir("."));
  CHECK(!path_is_dir("Makefile"));
}

static void test_fnv(void) {
  // FNV-1a 64 reference vectors (empty and "a")
  CHECK_I64((long long)fnv1a64("", 0), 0xcbf29ce484222325LL);
  uint64_t h = 0xcbf29ce484222325ULL;
  h ^= 'a';
  h *= 0x100000001b3ULL;
  CHECK_I64((long long)fnv1a64("a", 1), (long long)h);
}

REGISTER_TEST(test_arena_basic)
REGISTER_TEST(test_buf)
REGISTER_TEST(test_intern)
REGISTER_TEST(test_map)
REGISTER_TEST(test_paths)
REGISTER_TEST(test_fnv)
