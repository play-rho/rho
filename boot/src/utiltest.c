// utiltest.c — substrate unit tests (arena, arrays, interning, map).
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "selftest.h"

static void arena_basics(void) {
    void *a = arena_alloc(g_ar, 1, 1);
    void *b = arena_alloc(g_ar, 100, 1);
    T_CHECK(a && b && a != b);
    T_CHECK(((uintptr_t)a % 16) == 0 && ((uintptr_t)b % 16) == 0);
    memset(a, 0xaa, 1);
    memset(b, 0xbb, 100);
    T_CHECK(*(u8 *)a == 0xaa && ((u8 *)b)[99] == 0xbb);
}

static void arena_grow_in_place(void) {
    char *p = arena_alloc(g_ar, 8, 1);
    strcpy(p, "1234567");
    // p is the most recent allocation with room to spare: grows in place
    char *q = arena_grow(g_ar, p, 8, 4096, 1);
    T_CHECK(q == p);
    T_CHECK(strcmp(q, "1234567") == 0);
    // interleave another allocation, then grow p again: copies
    char *other = arena_alloc(g_ar, 8, 1);
    strcpy(other, "other");
    char *r = arena_grow(g_ar, p, 4096, 8192, 1);
    T_CHECK(r != p);
    T_CHECK(strcmp(r, "1234567") == 0);
    T_CHECK(strcmp(other, "other") == 0);
}

static void arena_strings(void) {
    char *s = arena_strndup(g_ar, "hello", 3);
    T_CHECK(strcmp(s, "hel") == 0);
    char *d = arena_strdup(g_ar, "full");
    T_CHECK(strcmp(d, "full") == 0);
    char *f = arena_sprintf(g_ar, "%s-%d-%u", "x", -7, 42u);
    T_CHECK(strcmp(f, "x--7-42") == 0);
}

static void arr_basics(void) {
    u32 *v = NULL;
    u32 sum = 0;
    for (u32 i = 0; i < 100; i++) {
        u32 e = i * 3 + 1;
        APUSH(v, e);
    }
    t_eq_i64((i64)ALEN(v), 100);
    for (u32 i = 0; i < 100; i++) {
        sum += v[i];
        T_CHECK(v[i] == i * 3 + 1);
    }
    t_eq_i64((i64)sum, (i64)(3 * 99 * 100 / 2 + 100));
    u32 *empty = NULL;
    t_eq_i64((i64)ALEN(empty), 0);
}

typedef struct { i32 a; const char *s; } PairForTest;

static void arr_of_structs(void) {
    PairForTest *v = NULL;
    for (i32 i = 0; i < 10; i++) {
        PairForTest e = { .a = i, .s = arena_sprintf(g_ar, "p%d", i) };
        APUSH(v, e);
    }
    t_eq_i64((i64)ALEN(v), 10);
    bool ok = true;
    for (i32 i = 0; i < 10; i++) ok = ok && v[i].a == i;
    T_CHECK(ok);
    T_CHECK(strcmp(v[7].s, "p7") == 0);
}

static void intern_basics(void) {
    Sym a = intern("foo");
    Sym b = intern_n("foo", 3);
    Sym c = intern("fo");
    T_CHECK(a.id != 0 && sym_eq(a, b));
    T_CHECK(!sym_eq(a, c));
    T_CHECK(strcmp(sym_str(a), "foo") == 0);
    T_CHECK(strcmp(sym_str(SYM_NONE), "") == 0);
    // NUL-safety: embedded bytes intern by length
    Sym n1 = intern_n("a\0b", 3);
    Sym n2 = intern_n("a\0c", 3);
    T_CHECK(!sym_eq(n1, n2));
}

static void intern_creation_order(void) {
    Sym a = intern("order-probe-1");
    Sym b = intern("order-probe-2");
    Sym c = intern("order-probe-1");
    T_CHECK(a.id < b.id);
    T_CHECK(c.id == a.id);
}

static void map_basics(void) {
    Map *m = map_new();
    t_eq_i64((i64)map_len(m), 0);
    T_CHECK(map_get(m, "k") == NULL);
    int v1 = 1, v2 = 2;
    map_put(m, "k", &v1);
    T_CHECK(map_get(m, "k") == &v1);
    map_put(m, "k", &v2);   // overwrite, no duplicate entry
    T_CHECK(map_get(m, "k") == &v2);
    t_eq_i64((i64)map_len(m), 1);
    int v3 = 3;
    map_put(m, "j", &v3);
    t_eq_i64((i64)map_len(m), 2);
    T_CHECK(map_get(m, "nope") == NULL);
}

static void map_iteration_order(void) {
    Map *m = map_new();
    int vs[4] = { 10, 20, 30, 40 };
    map_put(m, "alpha", &vs[0]);
    map_put(m, "beta", &vs[1]);
    map_put(m, "gamma", &vs[2]);
    map_put(m, "alpha", &vs[3]);   // overwrite keeps position
    t_eq_i64((i64)map_len(m), 3);
    T_CHECK(strcmp(map_key(m, 0), "alpha") == 0);
    T_CHECK(strcmp(map_key(m, 1), "beta") == 0);
    T_CHECK(strcmp(map_key(m, 2), "gamma") == 0);
    T_CHECK(map_val(m, 0) == &vs[3]);
}

static void map_many(void) {
    Map *m = map_new();
    static i64 vals[300];
    for (i64 i = 0; i < 300; i++) {
        vals[i] = i * 7;
        map_put(m, arena_sprintf(g_ar, "key-%lld", (long long)i), &vals[i]);
    }
    t_eq_i64((i64)map_len(m), 300);
    bool ok = true;
    for (i64 i = 0; i < 300; i++) {
        i64 *got = map_get(m, arena_sprintf(g_ar, "key-%lld", (long long)i));
        ok = ok && got && *got == i * 7;
    }
    T_CHECK(ok);
    T_CHECK(map_get(m, "key-300") == NULL);
    T_CHECK(strcmp(map_key(m, 299), "key-299") == 0);
}

static Test tests[] = {
    { "arena_basics", arena_basics },
    { "arena_grow_in_place", arena_grow_in_place },
    { "arena_strings", arena_strings },
    { "arr_basics", arr_basics },
    { "arr_of_structs", arr_of_structs },
    { "intern_basics", intern_basics },
    { "intern_creation_order", intern_creation_order },
    { "map_basics", map_basics },
    { "map_iteration_order", map_iteration_order },
    { "map_many", map_many },
    { 0, 0 },
};

Suite util_suite(void) {
    Suite s = { "util", tests };
    return s;
}
