// util.c — arena, buffer, vectors, intern table, map, file/path helpers.

#include "rho.h"

// ------------------------------------------------------------------ arena

typedef struct ArenaBlock {
  struct ArenaBlock *next;
  size_t used, cap;
  char *mem; // points at the block's payload
} ArenaBlock;

struct Arena {
  ArenaBlock *blocks; // most recent first
  size_t total;
};

#define ARENA_BLOCK_MIN (64 * 1024)

Arena *arena_new(void) {
  Arena *a = calloc(1, sizeof(Arena));
  if (!a) {
    fprintf(stderr, "fatal: out of memory (arena header)\n");
    exit(70);
  }
  return a;
}

static ArenaBlock *arena_block_new(size_t need) {
  size_t cap = need > ARENA_BLOCK_MIN ? need : ARENA_BLOCK_MIN;
  ArenaBlock *b = calloc(1, sizeof(ArenaBlock) + cap);
  if (!b) {
    fprintf(stderr, "fatal: out of memory (%zu bytes)\n", cap);
    exit(70);
  }
  b->cap = cap;
  b->mem = (char *)(b + 1);
  return b;
}

void *arena_alloc(Arena *a, size_t size, size_t align) {
  if (align < 1) align = 1;
  if (align > 16) align = 16; // max alignment we ever promise
  ArenaBlock *b = a->blocks;
  if (!b) {
    b = arena_block_new(size + align);
    a->blocks = b;
  }
  uintptr_t base = (uintptr_t)b->mem + b->used;
  uintptr_t aligned = (base + (align - 1)) & ~(uintptr_t)(align - 1);
  size_t need = size + (aligned - base);
  if (b->used + need > b->cap) {
    b = arena_block_new(size + align);
    b->next = a->blocks;
    a->blocks = b;
    base = (uintptr_t)b->mem;
    aligned = (base + (align - 1)) & ~(uintptr_t)(align - 1);
    need = size + (aligned - base);
  }
  b->used += need;
  a->total += need;
  return (void *)aligned;
}

void *arena_zalloc(Arena *a, size_t size, size_t align) {
  void *p = arena_alloc(a, size, align);
  memset(p, 0, size);
  return p;
}

void *arena_dup(Arena *a, const void *src, size_t n) {
  void *p = arena_alloc(a, n + 1, 1);
  memcpy(p, src, n);
  ((char *)p)[n] = 0;
  return p;
}

char *arena_strn(Arena *a, const char *s, size_t n) {
  return arena_dup(a, s, n);
}

// ------------------------------------------------------------------ buffer

void buf_init(Buf *b) {
  b->p = NULL;
  b->len = b->cap = 0;
}

void buf_free(Buf *b) {
  free(b->p);
  buf_init(b);
}

void buf_reserve(Buf *b, size_t extra) {
  if (b->len + extra <= b->cap) return;
  size_t cap = b->cap ? b->cap * 2 : 64;
  while (cap < b->len + extra) cap *= 2;
  char *p = realloc(b->p, cap);
  if (!p) {
    fprintf(stderr, "fatal: out of memory (buffer %zu bytes)\n", cap);
    exit(70);
  }
  b->p = p;
  b->cap = cap;
}

void buf_putc(Buf *b, char c) {
  buf_reserve(b, 1);
  b->p[b->len++] = c;
}

void buf_write(Buf *b, const void *data, size_t n) {
  buf_reserve(b, n);
  memcpy(b->p + b->len, data, n);
  b->len += n;
}

void buf_puts(Buf *b, const char *s) { buf_write(b, s, strlen(s)); }

void buf_printf(Buf *b, const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  va_list ap2;
  va_copy(ap2, ap);
  int n = vsnprintf(NULL, 0, fmt, ap);
  va_end(ap);
  if (n < 0) {
    va_end(ap2);
    return;
  }
  buf_reserve(b, (size_t)n + 1);
  vsnprintf(b->p + b->len, (size_t)n + 1, fmt, ap2);
  b->len += (size_t)n;
  va_end(ap2);
}

char *buf_finish(Buf *b, Arena *a) {
  char *s = arena_alloc(a, b->len + 1, 1);
  if (b->len) memcpy(s, b->p, b->len);
  s[b->len] = 0;
  buf_free(b);
  return s;
}

// ------------------------------------------------------------------ vectors

void vec_grow(void *vecp, size_t esz) {
  struct { char *p; size_t len, cap; } *v = vecp;
  size_t cap = v->cap ? v->cap * 2 : 8;
  char *p = realloc(v->p, cap * esz);
  if (!p) {
    fprintf(stderr, "fatal: out of memory (vector %zu x %zu)\n", cap, esz);
    exit(70);
  }
  v->p = p;
  v->cap = cap;
}

// ------------------------------------------------------------------ intern

typedef struct InternStr {
  struct InternStr *hop;
  uint64_t hash;
  size_t len;
  char bytes[];
} InternStr;

#define INTERN_SLOTS (32 * 1024) // fixed, power of two; no rehash jitter

static InternStr *g_intern_slots[INTERN_SLOTS];
static Arena *g_intern_arena;

uint64_t fnv1a64(const void *data, size_t n) {
  return hash_bytes_u64(0xcbf29ce484222325ULL, data, n);
}

uint64_t hash_bytes_u64(uint64_t h, const void *data, size_t n) {
  const uint8_t *p = data;
  for (size_t i = 0; i < n; i++) {
    h ^= p[i];
    h *= 0x100000001b3ULL;
  }
  return h;
}

static Sym intern_bytes(const char *s, size_t n) {
  uint64_t h = fnv1a64(s, n);
  InternStr **slot = &g_intern_slots[h & (INTERN_SLOTS - 1)];
  for (InternStr *it = *slot; it; it = it->hop) {
    if (it->hash == h && it->len == n && memcmp(it->bytes, s, n) == 0)
      return it->bytes;
  }
  if (!g_intern_arena) g_intern_arena = arena_new();
  InternStr *is = arena_alloc(g_intern_arena, sizeof(InternStr) + n + 1, 8);
  is->hop = *slot;
  is->hash = h;
  is->len = n;
  memcpy(is->bytes, s, n);
  is->bytes[n] = 0;
  *slot = is;
  return is->bytes;
}

Sym sym_intern(Arena *a, const char *s, size_t n) {
  (void)a; // the intern table owns its own arena
  return intern_bytes(s, n);
}

Sym sym_cstr(Arena *a, const char *s) { return sym_intern(a, s, strlen(s)); }

Sym sym_fmt(Arena *a, const char *fmt, ...) {
  Buf b;
  buf_init(&b);
  va_list ap;
  va_start(ap, fmt);
  char tmp[1];
  int n = vsnprintf(tmp, 0, fmt, ap);
  va_end(ap);
  if (n < 0) return sym_cstr(a, "");
  buf_reserve(&b, (size_t)n + 1);
  va_start(ap, fmt);
  vsnprintf(b.p, (size_t)n + 1, fmt, ap);
  va_end(ap);
  b.len = (size_t)n;
  Sym s = sym_intern(a, b.p, b.len);
  buf_free(&b);
  return s;
}

char *fmt_sprintf(Arena *a, const char *fmt, ...) {
  Buf b;
  buf_init(&b);
  va_list ap;
  va_start(ap, fmt);
  char tmp[1];
  int n = vsnprintf(tmp, 0, fmt, ap);
  va_end(ap);
  if (n < 0) return arena_strn(a, "", 0);
  buf_reserve(&b, (size_t)n + 1);
  va_start(ap, fmt);
  vsnprintf(b.p, (size_t)n + 1, fmt, ap);
  va_end(ap);
  b.len = (size_t)n;
  return buf_finish(&b, a);
}

// ------------------------------------------------------------------ map

static size_t map_slot(Sym key, size_t nslots) {
  return (size_t)(fnv1a64(key, strlen(key)) & (nslots - 1));
}

void map_init(Map *m, Arena *a) {
  m->ar = a;
  m->nslots = 16;
  m->slots = arena_zalloc(a, m->nslots * sizeof(MapEnt *), 8);
  m->count = 0;
  m->first = m->last = NULL;
}

static void map_grow(Map *m) {
  size_t nn = m->nslots * 2;
  MapEnt **ns = arena_zalloc(m->ar, nn * sizeof(MapEnt *), 8);
  for (MapEnt *e = m->first; e; e = e->next) {
    size_t s = map_slot(e->key, nn);
    e->hop = ns[s];
    ns[s] = e;
  }
  m->slots = ns;
  m->nslots = nn;
}

void *map_get(const Map *m, Sym key) {
  size_t s = map_slot(key, m->nslots);
  for (MapEnt *e = m->slots[s]; e; e = e->hop) {
    if (e->key == key) return e->val;
  }
  return NULL;
}

bool map_has(const Map *m, Sym key) { return map_get(m, key) != NULL; }

static MapEnt *map_ent(Map *m, Sym key) {
  size_t s = map_slot(key, m->nslots);
  for (MapEnt *e = m->slots[s]; e; e = e->hop) {
    if (e->key == key) return e;
  }
  if (m->count >= m->nslots) {
    map_grow(m);
    s = map_slot(key, m->nslots);
  }
  MapEnt *e = arena_zalloc(m->ar, sizeof(MapEnt), 8);
  e->key = key;
  e->hop = m->slots[s];
  m->slots[s] = e;
  if (m->last) m->last->next = e;
  else m->first = e;
  m->last = e;
  m->count++;
  return e;
}

void map_put(Map *m, Sym key, void *val) { map_ent(m, key)->val = val; }

bool map_add(Map *m, Sym key, void *val) {
  MapEnt *e = map_ent(m, key);
  if (e->val != NULL) return false;
  e->val = val;
  return true;
}

// ------------------------------------------------------------------ files

SrcFile *read_file(Arena *a, const char *path) {
  FILE *f = fopen(path, "rb");
  if (!f) return NULL;
  if (fseek(f, 0, SEEK_END) != 0) {
    fclose(f);
    return NULL;
  }
  long sz = ftell(f);
  if (sz < 0) {
    fclose(f);
    return NULL;
  }
  rewind(f);
  char *raw = malloc((size_t)sz + 1);
  if (!raw) {
    fclose(f);
    return NULL;
  }
  size_t got = fread(raw, 1, (size_t)sz, f);
  fclose(f);
  if (got != (size_t)sz) {
    free(raw);
    return NULL;
  }
  // Normalize \r\n -> \n in place.
  size_t w = 0;
  for (size_t i = 0; i < got; i++) {
    if (raw[i] == '\r' && i + 1 < got && raw[i + 1] == '\n') continue;
    raw[w++] = raw[i];
  }
  SrcFile *sf = arena_zalloc(a, sizeof(SrcFile), 8);
  sf->path = sym_cstr(a, path);
  sf->text = arena_dup(a, raw, w);
  sf->len = w;
  free(raw);
  return sf;
}

bool path_exists(const char *path) {
  FILE *f = fopen(path, "rb");
  if (f) {
    fclose(f);
    return true;
  }
  return false;
}

bool path_is_dir(const char *path) {
  // minimal statless check: path + "/." opens iff path is a directory
  size_t n = strlen(path);
  char *probe = malloc(n + 3);
  if (!probe) return false;
  memcpy(probe, path, n);
  probe[n] = '/';
  probe[n + 1] = '.';
  probe[n + 2] = 0;
  FILE *f = fopen(probe, "rb");
  free(probe);
  if (f) {
    fclose(f);
    return true;
  }
  return false;
}

const char *path_dirname(Arena *a, const char *path) {
  const char *slash = strrchr(path, '/');
  if (!slash) return ".";
  if (slash == path) return "/";
  return arena_strn(a, path, (size_t)(slash - path));
}

const char *path_basename(const char *path) {
  const char *slash = strrchr(path, '/');
  return slash ? slash + 1 : path;
}

const char *path_join(Arena *a, const char *dir, const char *name) {
  if (strcmp(dir, ".") == 0) return sym_cstr(a, name);
  return sym_fmt(a, "%s/%s", dir, name);
}

const char *path_stem(Arena *a, const char *path) {
  const char *base = path_basename(path);
  const char *dot = strrchr(base, '.');
  if (dot && dot != base) return arena_strn(a, base, (size_t)(dot - base));
  return sym_cstr(a, base);
}

bool path_has_ext(const char *path, const char *ext) {
  size_t n = strlen(path), m = strlen(ext);
  return n > m && strcmp(path + n - m, ext) == 0;
}

// ------------------------------------------------------------------ pmap

static size_t pmap_slot(void *key, size_t nslots) {
  uintptr_t x = (uintptr_t)key;
  x ^= x >> 33;
  x *= 0xff51afd7ed558ccdULL;
  x ^= x >> 33;
  return (size_t)(x & (nslots - 1));
}

void pmap_init(PMap *m, Arena *a) {
  m->ar = a;
  m->nslots = 16;
  m->slots = arena_zalloc(a, m->nslots * sizeof(PMapEnt *), 8);
  m->count = 0;
  m->first = m->last = NULL;
}

static void pmap_grow(PMap *m) {
  size_t nn = m->nslots * 2;
  PMapEnt **ns = arena_zalloc(m->ar, nn * sizeof(PMapEnt *), 8);
  for (PMapEnt *e = m->first; e; e = e->next) {
    size_t s = pmap_slot(e->key, nn);
    e->hop = ns[s];
    ns[s] = e;
  }
  m->slots = ns;
  m->nslots = nn;
}

void *pmap_get(const PMap *m, void *key) {
  size_t s = pmap_slot(key, m->nslots);
  for (PMapEnt *e = m->slots[s]; e; e = e->hop)
    if (e->key == key) return e->val;
  return NULL;
}

void pmap_put(PMap *m, void *key, void *val) {
  size_t s = pmap_slot(key, m->nslots);
  for (PMapEnt *e = m->slots[s]; e; e = e->hop) {
    if (e->key == key) {
      e->val = val;
      return;
    }
  }
  if (m->count >= m->nslots) {
    pmap_grow(m);
    s = pmap_slot(key, m->nslots);
  }
  PMapEnt *e = arena_zalloc(m->ar, sizeof(PMapEnt), 8);
  e->key = key;
  e->val = val;
  e->hop = m->slots[s];
  m->slots[s] = e;
  if (m->last) m->last->next = e;
  else m->first = e;
  m->last = e;
  m->count++;
}
