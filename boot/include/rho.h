// rho.h — shared utilities and diagnostics for the boot compiler.
//
// Conventions:
//   * All compiler-lifetime memory comes from one arena; nothing is
//     freed individually (one-shot compiler).
//   * Sym is an interned string: pointer equality is string equality.
//   * Diagnostics are deterministic: fixed messages, no environment.

#ifndef RHO_H
#define RHO_H

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <setjmp.h>
#include <stdarg.h>

// ------------------------------------------------------------------ arena

typedef struct Arena Arena;
Arena *arena_new(void);
void *arena_alloc(Arena *a, size_t size, size_t align);
void *arena_zalloc(Arena *a, size_t size, size_t align);
void *arena_dup(Arena *a, const void *src, size_t n);
char *arena_strn(Arena *a, const char *s, size_t n); // NUL-terminated

// ------------------------------------------------------------------ buffer

// Realloc-based growable byte buffer for building text, finalized
// into the arena. Never used across compilation phases.
typedef struct {
  char *p;
  size_t len, cap;
} Buf;

void buf_init(Buf *b);
void buf_free(Buf *b);
void buf_reserve(Buf *b, size_t extra);
void buf_putc(Buf *b, char c);
void buf_write(Buf *b, const void *data, size_t n);
void buf_puts(Buf *b, const char *s);
void buf_printf(Buf *b, const char *fmt, ...);
char *buf_finish(Buf *b, Arena *a); // arena copy, NUL-terminated; b freed

// ------------------------------------------------------------------ vectors

// Generic growable vector: struct { T *p; size_t len, cap; }
void vec_grow(void *vecp, size_t esz);

// Push onto a bare arena array `arr` of length `n` (doubling growth;
// the superseded block is left to the arena — one-shot compiler).
#define APUSH_AR(ar_, arr, n, x)                                          \
  do {                                                                    \
    if ((n) == 0 || (((n) & ((n) - 1)) == 0)) {                           \
      size_t apush_cap_ = (n) == 0 ? 4 : (n) * 2;                         \
      void *apush_np_ = arena_alloc((ar_), apush_cap_ * sizeof(*(arr)), 8); \
      if (n) memcpy(apush_np_, (arr), (n) * sizeof(*(arr)));              \
      (arr) = apush_np_;                                                  \
    }                                                                     \
    (arr)[(n)++] = (x);                                                   \
  } while (0)

#define PUSH(v, x)                                                     \
  do {                                                                 \
    if ((v).len == (v).cap) vec_grow(&(v), sizeof(*(v).p));            \
    (v).p[(v).len++] = (x);                                            \
  } while (0)

// ------------------------------------------------------------------ symbols

typedef const char *Sym;
Sym sym_intern(Arena *a, const char *s, size_t n);
Sym sym_cstr(Arena *a, const char *s);
Sym sym_fmt(Arena *a, const char *fmt, ...);

// ------------------------------------------------------------------ map

// Sym -> void* with deterministic insertion-order iteration.
typedef struct MapEnt {
  Sym key;
  void *val;
  struct MapEnt *next; // insertion order
  struct MapEnt *hop;  // hash chain
} MapEnt;

typedef struct {
  Arena *ar;
  MapEnt **slots;
  size_t nslots, count;
  MapEnt *first, *last;
} Map;

void map_init(Map *m, Arena *a);
void *map_get(const Map *m, Sym key);            // NULL when absent
bool map_has(const Map *m, Sym key);
void map_put(Map *m, Sym key, void *val);        // overwrites existing
bool map_add(Map *m, Sym key, void *val);        // false when key exists

// void* -> void* map (pointer identity keys, insertion order kept)
typedef struct PMapEnt {
  void *key;
  void *val;
  struct PMapEnt *next, *hop;
} PMapEnt;
typedef struct {
  Arena *ar;
  PMapEnt **slots;
  size_t nslots, count;
  PMapEnt *first, *last;
} PMap;
void pmap_init(PMap *m, Arena *a);
void *pmap_get(const PMap *m, void *key);
void pmap_put(PMap *m, void *key, void *val);

// ------------------------------------------------------------------ files

typedef struct {
  const char *path; // arena-owned
  char *text;       // arena-owned, \r\n normalized to \n, may lack final \n
  size_t len;
} SrcFile;

// Reads the whole file; returns NULL when it cannot be opened.
SrcFile *read_file(Arena *a, const char *path);

bool path_exists(const char *path);
bool path_is_dir(const char *path);
const char *path_dirname(Arena *a, const char *path);   // "." for bare names
const char *path_basename(const char *path);
const char *path_join(Arena *a, const char *dir, const char *name);
const char *path_stem(Arena *a, const char *path);      // basename minus .rho
bool path_has_ext(const char *path, const char *ext);

// ------------------------------------------------------------------ diag

typedef struct {
  SrcFile *f;
  size_t off; // byte offset into f->text; off == SIZE_MAX for "no span"
} Span;

#define NOSPAN ((Span){ .f = NULL, .off = (size_t)-1 })

typedef struct {
  Arena *ar;
  SrcFile *cur;   // file currently being processed (for implicit spans)
  int errors;     // count of reported errors
  jmp_buf *abort; // longjmp target; when NULL, errors exit(1)
  // quiet probe: candidate matching captures errors instead of
  // aborting (overload resolution tries every candidate)
  int quiet;
  jmp_buf quiet_jb;
  char quiet_msg[512];
} Diag;

extern Diag *g_diag;

// Reports `file:line:col: error: <msg>` (or `error: <msg>` without a
// span) and aborts the compile (longjmp when a target is installed,
// exit(1) otherwise). First error wins — one-shot semantics.
void d_err(Span at, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
void d_err_raw(const char *msg);

// ------------------------------------------------------------------ misc

char *fmt_sprintf(Arena *a, const char *fmt, ...);

uint64_t fnv1a64(const void *data, size_t n);
uint64_t hash_bytes_u64(uint64_t h, const void *data, size_t n);

#endif // RHO_H
