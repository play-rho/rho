// util.c — arena, dynamic arrays, interning, string->pointer map.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "rho.h"

#include <stdarg.h>

Arena *g_ar;

// ---- Arena ------------------------------------------------------------

#define ARENA_ALIGN 16u
#define BLOCK_MIN   ((usize)64 * 1024)

typedef struct ArenaBlock {
    struct ArenaBlock *next;
    usize used, cap;
    // data follows, max-aligned
} ArenaBlock;

struct Arena {
    ArenaBlock *blocks;   // newest first
    void *last_ptr;       // most recent allocation (for in-place grow)
    usize total;
};

static usize align_up(usize n, usize align) {
    return (n + align - 1) / align * align;
}

Arena *arena_new(void) {
    Arena *a = calloc(1, sizeof *a);
    if (!a) {
        fprintf(stderr, "rho: out of memory building the arena\n");
        exit(70);
    }
    return a;
}

// Data area starts BLOCK_DATA_OFF past the block header so every
// allocation can be 16-aligned (malloc blocks are 16-aligned).
#define BLOCK_DATA_OFF ((sizeof(ArenaBlock) + ARENA_ALIGN - 1) / ARENA_ALIGN * ARENA_ALIGN)

static ArenaBlock *block_new(Arena *a, usize need) {
    usize cap = BLOCK_MIN;
    while (cap < need) cap *= 2;
    ArenaBlock *b = malloc(BLOCK_DATA_OFF + cap);
    if (!b) {
        fprintf(stderr, "rho: out of memory building the arena\n");
        exit(70);
    }
    b->next = a->blocks;
    a->blocks = b;
    b->used = 0;
    b->cap = cap;
    a->total += cap;
    return b;
}

void *arena_alloc(Arena *a, usize n, usize align) {
    (void)align;   // the substrate max-aligns everything
    if (n == 0) n = 1;
    align = ARENA_ALIGN;
    ArenaBlock *b = a->blocks;
    usize start;
    if (b) {
        start = align_up(b->used, align);
        if (start + n > b->cap) b = NULL;
    } else {
        b = NULL;
    }
    if (!b) {
        b = block_new(a, n);
        start = 0;
    }
    void *p = (char *)b + BLOCK_DATA_OFF + start;
    b->used = start + n;
    a->last_ptr = p;
    return p;
}

void *arena_grow(Arena *a, void *p, usize old_n, usize new_n, usize align) {
    if (new_n == 0) new_n = 1;
    if (p && p == a->last_ptr && a->blocks) {
        ArenaBlock *b = a->blocks;
        usize start = (usize)((char *)p - (char *)b - BLOCK_DATA_OFF);
        if (start + new_n <= b->cap) {
            // defect-103 guard: the in-place extension must only
            // move `used` FORWARD — a rewind would re-expose live
            // chunks to the next allocation (the fork-load writer)
            if (start + new_n < b->used) {
                fprintf(stderr,
                        "ARENA REWIND: start=%zu new_n=%zu used=%zu "
                        "old_n=%zu\n",
                        start, new_n, b->used, old_n);
                abort();
            }
            b->used = start + new_n;
            return p;
        }
    }
    void *np = arena_alloc(a, new_n, align);
    if (p && old_n) memcpy(np, p, old_n);
    return np;
}

char *arena_strndup(Arena *a, const char *s, usize n) {
    char *p = arena_alloc(a, n + 1, 1);
    memcpy(p, s, n);
    p[n] = 0;
    return p;
}

char *arena_strdup(Arena *a, const char *s) {
    return arena_strndup(a, s, strlen(s));
}

char *arena_sprintf(Arena *a, const char *fmt, ...) {
    va_list ap, ap2;
    va_start(ap, fmt);
    va_copy(ap2, ap);
    int n = vsnprintf(NULL, 0, fmt, ap);
    va_end(ap);
    if (n < 0) n = 0;
    char *p = arena_alloc(a, (usize)n + 1, 1);
    vsnprintf(p, (usize)n + 1, fmt, ap2);
    va_end(ap2);
    return p;
}

// ---- Dynamic arrays -----------------------------------------------------

void *arr_push_(void *arr, const void *elem, usize esz) {
    ArrHdr *h;
    if (arr) {
        h = (ArrHdr *)arr - 1;
    } else {
        h = arena_alloc(g_ar, sizeof(ArrHdr) + 4 * esz, ARENA_ALIGN);
        h->cap = 4;
        h->len = 0;
    }
    if (h->len == h->cap) {
        usize ncap = h->cap * 2;
        h = arena_grow(g_ar, h, sizeof(ArrHdr) + h->cap * esz,
                       sizeof(ArrHdr) + ncap * esz, ARENA_ALIGN);
        h->cap = ncap;
    }
    memcpy((char *)(h + 1) + h->len * esz, elem, esz);
    h->len++;
    return h + 1;
}

usize arr_len_(const void *arr) {
    return ((const ArrHdr *)arr)[-1].len;
}

// drop the last element (the peek-keep ent's tail pop — the
// fallthrough path releases the ent itself, so the later scope
// cleanups must not release it again)
void arr_pop_(void *arr) {
    if (!arr) return;
    ArrHdr *h = &((ArrHdr *)arr)[-1];
    if (h->len > 0) h->len--;
}

// ---- Interning ------------------------------------------------------------

// FNV-1a (the spec §15 basis) — deterministic everywhere.
#define HASH_OFFSET ((u64)0xcbf29ce484222325ULL)
#define HASH_PRIME  ((u64)0x100000001b3ULL)

static u64 hash_bytes(const char *s, usize n) {
    u64 h = HASH_OFFSET;
    for (usize i = 0; i < n; i++) {
        h ^= (u8)s[i];
        h *= HASH_PRIME;
    }
    return h;
}

static Sym   *sym_slots;     // open-addressing ids; 0 = empty
static usize sym_slots_cap;
static const char **sym_tab; // id -> string, creation order
static usize sym_count;

static void sym_rehash(usize ncap) {
    Sym *ns = arena_alloc(g_ar, ncap * sizeof(Sym), ARENA_ALIGN);
    memset(ns, 0, ncap * sizeof(Sym));
    for (usize i = 0; i < sym_slots_cap; i++) {
        if (!sym_slots[i].id) continue;
        const char *s = sym_tab[sym_slots[i].id - 1];
        usize j = (usize)hash_bytes(s, strlen(s)) & (ncap - 1);
        while (ns[j].id) j = (j + 1) & (ncap - 1);
        ns[j] = sym_slots[i];
    }
    sym_slots = ns;
    sym_slots_cap = ncap;
}

static Sym intern_new(const char *s, usize n) {
    if (!sym_slots_cap) sym_rehash(64);
    usize i = (usize)hash_bytes(s, n) & (sym_slots_cap - 1);
    while (sym_slots[i].id) {
        const char *t = sym_tab[sym_slots[i].id - 1];
        if (strlen(t) == n && memcmp(t, s, n) == 0) return sym_slots[i];
        i = (i + 1) & (sym_slots_cap - 1);
    }
    Sym sym = { .id = (u32)(sym_count + 1) };
    sym_count++;
    {
        const char *cp = arena_strndup(g_ar, s, n);
        APUSH(sym_tab, cp);
    }
    sym_slots[i] = sym;
    if (sym_count * 10 >= sym_slots_cap * 7) sym_rehash(sym_slots_cap * 2);
    return sym;
}

Sym intern(const char *s) { return intern_new(s, strlen(s)); }
Sym intern_n(const char *s, usize n) { return intern_new(s, n); }
bool sym_eq(Sym a, Sym b) { return a.id == b.id; }

// W.D7b: the prelude's variant names — a binding sharing one of
// these reads as a constructor to pattern readers (the lint is
// advisory, never a refusal)
bool sym_is_prelude_variant(Sym s) {
    const char *n = sym_str(s);
    return strcmp(n, "None") == 0 || strcmp(n, "Some") == 0
           || strcmp(n, "Ok") == 0 || strcmp(n, "Err") == 0;
}
const char *sym_str(Sym s) { return s.id ? sym_tab[s.id - 1] : ""; }

// ---- string -> pointer map -------------------------------------------------

typedef struct {
    char *key;
    void *val;
} MapEnt;

struct Map {
    u32 *slots;      // entry index + 1; 0 = empty
    usize slot_cap;
    MapEnt *ents;    // insertion order
};

Map *map_new(void) {
    Map *m = arena_alloc(g_ar, sizeof *m, ARENA_ALIGN);
    memset(m, 0, sizeof *m);
    return m;
}

static void map_rehash(Map *m, usize ncap) {
    u32 *ns = arena_alloc(g_ar, ncap * sizeof(u32), ARENA_ALIGN);
    memset(ns, 0, ncap * sizeof(u32));
    for (usize e = 0; e < ALEN(m->ents); e++) {
        usize i = (usize)hash_bytes(m->ents[e].key, strlen(m->ents[e].key))
                  & (ncap - 1);
        while (ns[i]) i = (i + 1) & (ncap - 1);
        ns[i] = (u32)(e + 1);
    }
    m->slots = ns;
    m->slot_cap = ncap;
}

void *map_get(const Map *m, const char *key) {
    if (!m->slot_cap) return NULL;
    usize i = (usize)hash_bytes(key, strlen(key)) & (m->slot_cap - 1);
    while (m->slots[i]) {
        MapEnt *e = &m->ents[m->slots[i] - 1];
        if (strcmp(e->key, key) == 0) return e->val;
        i = (i + 1) & (m->slot_cap - 1);
    }
    return NULL;
}

void map_put(Map *m, const char *key, void *val) {
    if (!m->slot_cap) map_rehash(m, 64);
    usize i = (usize)hash_bytes(key, strlen(key)) & (m->slot_cap - 1);
    while (m->slots[i]) {
        MapEnt *e = &m->ents[m->slots[i] - 1];
        if (strcmp(e->key, key) == 0) {
            e->val = val;
            return;
        }
        i = (i + 1) & (m->slot_cap - 1);
    }
    MapEnt ne = { .key = arena_strdup(g_ar, key), .val = val };
    APUSH(m->ents, ne);
    m->slots[i] = (u32)ALEN(m->ents);
    if (ALEN(m->ents) * 10 >= m->slot_cap * 7) map_rehash(m, m->slot_cap * 2);
}

usize map_len(const Map *m) { return ALEN(m->ents); }
const char *map_key(const Map *m, usize i) { return m->ents[i].key; }
void *map_val(const Map *m, usize i) { return m->ents[i].val; }
