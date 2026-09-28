// rho.h — shared substrate of the boot compiler.
//
// Law (TODO B0.1/B0.2): boot is arena-allocated and one-shot — the
// arena is the only allocator, nothing is freed individually, the
// process exits when the compile is done. Every iteration order
// that can reach output (diagnostics, symbol tables, emission)
// goes through creation order or sorted order, never hash order —
// the determinism law (spec §8) starts here, in the substrate.

#ifndef RHO_H
#define RHO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef uint8_t  u8;  typedef int8_t  i8;
typedef uint16_t u16; typedef int16_t i16;
typedef uint32_t u32; typedef int32_t i32;
typedef uint64_t u64; typedef int64_t i64;
typedef size_t   usize;

// ---- Source spans ---------------------------------------------------
//
// Spans are byte offsets into the normalized (\n-only) source text
// (syntax §1: \r\n is normalized on load). `file` is an arena path,
// never freed. The all-null span marks "no location" — synthesized
// nodes, usage errors. Columns render 1-based byte columns.

typedef struct {
    const char *file;
    u32 off, len;
} Span;

#define SPAN_NONE ((Span){ .file = NULL, .off = 0, .len = 0 })

// ---- Arena ----------------------------------------------------------

typedef struct Arena Arena;

Arena *arena_new(void);
void  *arena_alloc(Arena *a, usize n, usize align);
// Extend an allocation: in place when p is the arena's most recent
// allocation and the block has room, else a fresh copy.
void  *arena_grow(Arena *a, void *p, usize old_n, usize new_n, usize align);
char  *arena_strndup(Arena *a, const char *s, usize n);
char  *arena_strdup(Arena *a, const char *s);
char  *arena_sprintf(Arena *a, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));

// The compiler's single arena (one-shot law). main and the selftest
// harness install it before anything else runs.
extern Arena *g_ar;

// ---- Dynamic arrays ---------------------------------------------------
//
// An array is a typed pointer, NULL when empty; the header lives
// just before the data. Growth doubles, reusing arena_grow, so a
// freshly created array grows in place until another allocation
// interleaves. Stale copies after a move are simply unreachable.

typedef struct { usize cap, len; } ArrHdr;

void  *arr_push_(void *arr, const void *elem, usize elem_size);
usize  arr_len_(const void *arr);

#define APUSH(ar, elem) \
    ((ar) = (__typeof__(ar))arr_push_((ar), &(elem), sizeof *(ar)))
// `elem` must be an lvalue; for scalars write APUSH(v, (i32){5}).
#define ALEN(ar) ((ar) ? arr_len_(ar) : (usize)0)

// ---- Interning ---------------------------------------------------------
//
// Sym equality is id equality; ids are assigned in first-intern
// order, deterministic per input. Iterate ids (creation order),
// never the hash table. id 0 is reserved (SYM_NONE).

typedef struct { u32 id; } Sym;

#define SYM_NONE ((Sym){ .id = 0 })

bool sym_eq(Sym a, Sym b);
Sym intern(const char *s);
Sym intern_n(const char *s, usize n);
const char *sym_str(Sym s);      // NUL-terminated arena copy

// ---- string -> pointer map ----------------------------------------------
//
// Deterministic: map_key/map_val iterate in insertion order; the
// hash index is an implementation detail that never reaches output.

typedef struct Map Map;

Map   *map_new(void);
void  *map_get(const Map *m, const char *key);       // NULL if absent
void   map_put(Map *m, const char *key, void *val);  // insert/overwrite
usize  map_len(const Map *m);
const char *map_key(const Map *m, usize i);
void  *map_val(const Map *m, usize i);

#endif // RHO_H
