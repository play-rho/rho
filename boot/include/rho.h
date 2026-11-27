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
void   arr_pop_(void *arr);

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
bool sym_is_prelude_variant(Sym s);   // W.D7b: None/Some/Ok/Err
Sym intern(const char *s);
Sym intern_n(const char *s, usize n);
const char *sym_str(Sym s);      // NUL-terminated arena copy

// ---- string -> pointer map ----------------------------------------------
//
// Deterministic: map_key/map_val iterate in insertion order; the
// hash index is an implementation detail that never reaches output.

typedef struct Map Map;

Map   *map_new(void);
const char *ptr_key(void *p);        // stable pointer key for map_*
void  *map_get(const Map *m, const char *key);       // NULL if absent
void   map_put(Map *m, const char *key, void *val);  // insert/overwrite
usize  map_len(const Map *m);
const char *map_key(const Map *m, usize i);
void  *map_val(const Map *m, usize i);

// ---- Types — the compiler's value model (decided here, B0.2) --------
//
// Law: Ty is immutable once built and compared STRUCTURALLY — ty_eq
// walks kind then payload pairwise (two builds of Pair[A,B] are
// equal; memcmp of pointers is the bug the first pass taught us to
// fear). Rendering is deterministic (ty_fmt prints the canonical
// form; Option/Result print literally, never as ?T).
//
//   scalars  TY_BOOL..TY_USIZE, TY_F32/F64 — inline values
//   TY_STRING, TY_SLICE (elem), TY_WEAK (elem) — managed values
//   TY_FN     params + ret (ret TY_UNIT for `->`-less fns)
//   TY_APP    named aggregate (struct/enum, prelude included) + type
//             args (`?T` parses straight to Option[T]; args may be
//             NULL for non-generic aggregates)
//   TY_TUPLE  positional inline aggregate — the enum payload row
//             without the tag (W.0.2.3b; ≥1 element; `(T,)` is the
//             1-tuple, `()` never parses — the unit is unnameable)
//   TY_VAR    a generic parameter during checking (named)
//   TY_UNIT   the unnameable unit — block/`->`-less return type
//   TY_ERR    poisoned subtree: absorbs further errors, reports once

typedef struct Node Node;   // ast.h — the decl an annotation resolved to
typedef struct Decl Decl;   // defined in ast.h

typedef enum {
    TY_ERR, TY_UNIT,
    TY_BOOL, TY_STRING,
    TY_I8, TY_I16, TY_I32, TY_I64,
    TY_U8, TY_U16, TY_U32, TY_U64, TY_USIZE,
    TY_F32, TY_F64,
    TY_SLICE, TY_WEAK, TY_FN, TY_APP, TY_VAR, TY_SELF,
    TY_PTR,   // W.R11: ptr[T] — a raw linear-memory address, born
              // only from intrinsics inside unsafe; never Eq/Show
    TY_TUPLE, // W.0.2.3b: (A, B) — the tag-less payload row
    TY_ARRAY, // W.0.2.3c: [T; N] — the fixed-arity lane row
    TY_SHARED, // W.0.2.3h: Shared[T] — the atomic-counting wrapper
               // (T a struct ref); never emitted on wasm32/wasi
    TY_ATOMIC, // W.0.2.3h: Atomic[T] — the atomic scalar slot
    TY_V128,   // W.0.2.3j: v128 — the SIMD register value (§19.1);
               // born only from intrinsics.v128 inside unsafe;
               // bindings/params/results only in this cut
    TY_PROJ,   // W.0.4.0 §30.3: the projection T.Item — symbolic
               // inside generic bodies (renders by its spelling,
               // ty_eq's only to itself, satisfies no operator);
               // the mint substitutes it at instantiation and it
               // never reaches concrete code (§30.4)
    TY_DYN,    // W.0.4.0 §32.1 (D1): dyn Trait / dyn Trait[Name=Ty]
               // — parses and renders; the check cut refuses it by
               // name (this slice seats the syntax + the named-
               // argument grammar, §32.4's only surface)
    TY_VARIAD, // D2-LNX cut 5: the C variadic tail marker — a fn
               // TYPE's last parameter `...` (the extern "C"
               // annotation alone; every other seat refuses it by
               // name at check — self's Ty.Variad twin)
    TY_PAREN,  // W.R19 B2: the '(' type ')' primary — parse/format
               // only; the annotation chase unwraps it in place,
               // the semantic world never sees it
} TyKind;

typedef struct Ty Ty;
struct Ty {
    TyKind kind;
    bool opt_q;              // W.R19 B2: the Option app came from the
                             // authored postfix sugar `T?` — the
                             // printers print the authored form back
                             // (§8); ty_eq never reads it
    union {
        Ty *elem;                                // TY_SLICE, TY_WEAK, TY_PTR
        struct { Ty **params; Ty *ret; } fn;     // TY_FN
        struct { Sym name; Ty **args; Node *decl; } app;  // TY_APP — decl: the resolved decl (annotation stamps it; ty_eq ignores it)
        struct { Ty **elems; } tuple;            // TY_TUPLE (≥1)
        struct { Ty *elem; u32 n; } array;       // TY_ARRAY (n ≥ 1, comptime literal)
        Sym var;                                 // TY_VAR
        struct { Sym base; Sym trait_; Sym seat; Node *decl; } proj;  // TY_PROJ — trait_/decl: the bound trait (name + resolved decl, stamped at the annotation walk; ty_eq ignores both, app.decl's law)
        struct { Sym trait_; struct DynPin *pins; } dyn_;  // TY_DYN — the dyn bracket's named pins (§32.1); no decl seat yet (the check cut resolves the trait)
    } u;
};

// §32.1: one named argument inside a dyn bracket — Name = Ty
typedef struct DynPin {
    Sym name;
    Ty *ty;
} DynPin;

Ty *ty_new(TyKind kind);                  // arena'd, zeroed payload
Ty *ty_slice(Ty *elem);
Ty *ty_weak(Ty *elem);
Ty *ty_ptr(Ty *elem);                     // W.R11: ptr[T]
Ty *ty_paren(Ty *elem);                   // W.R19 B2: '(' type ')'
Ty *ty_shared(Ty *elem);                  // W.0.2.3h: Shared[T]
Ty *ty_atomic(Ty *elem);                  // W.0.2.3h: Atomic[T]
Ty *ty_fn(Ty **params, Ty *ret);
Ty *ty_app(Sym name, Ty **args);          // args NULL for non-generic
Ty *ty_tuple(Ty **elems);                 // W.0.2.3b; elems ≥1
Ty *ty_array(Ty *elem, u32 n);            // W.0.2.3c; n ≥ 1 comptime
Ty *ty_var(Sym name);
Ty *ty_proj(Sym base, Sym trait_, Sym seat);   // W.0.4.0 §30.3: T.Item
Ty *ty_dyn(Sym trait_, DynPin *pins);          // W.0.4.0 §32.1: dyn Trait[...]
Ty *ty_unit(void);                        // the shared TY_UNIT
bool ty_has_tvar(const Ty *t);            // a free generic variable anywhere
Ty *ty_err(void);                         // the shared TY_ERR

bool ty_eq(Ty *a, Ty *b);                 // structural, recursive
bool ty_is_err(Ty *t);
bool ty_is_int(Ty *t);                    // integer kinds only
bool ty_is_float(Ty *t);                  // f32/f64
bool ty_is_scalar(Ty *t);                 // ints, floats, bool
const char *ty_fmt(Ty *t);                // deterministic; arena buffer

// ---- declaration-level shards shared by ast.h ---------------------
//
// (Lives here so Ty can reference them and ast.h stays the node model.)

typedef struct {
    Sym name;             // plain names; `self` receivers detected structurally
    Ty *ty;               // NULL for the bare `self` receiver forms
    bool is_mut;          // `mut` before the name (handles only, syntax §4.1)
    bool variadic;        // `T...` — last parameter only
} Param;

typedef struct { Sym name; Ty *ty; Span span; bool is_pub; } Field;
                                        // struct fields, named payloads;
                                        // span = the field name token
                                        // (0,0 = unstamped); is_pub is
                                        // the §29 package-privacy opt-out


#endif // RHO_H
