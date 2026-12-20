# rho 0.1.x Language Overview

> **Status.** This overview describes the language rho 0.1.x implements: everything
> below is compiled and run by the test suite, nothing is marked "planned" that exists.
> [docs/status.md](../docs/status.md) is the complete, tested list of what works — one
> line per claimcheck probe — and `tests/syntax/` (compiled and run by
> `tools/syntax-index.test.mjs`) holds one index file per construct this overview
> documents, each checked against the wording here.

## 1. Design Principles

1. **WebAssembly first.** The compiler emits clean, standard WebAssembly modules with linear
   memory. Output goes through WASI preview1 `fd_write`; input through `fd_read`. The IR and the
   memory model stay portable (the charter, `spec/charter.md`).
2. **Deterministic memory management.** Reference counting (Perceus/ARC style), inserted
   and verified in a dedicated IR pass. Heap objects carry an 8-byte header
   (`strong_rc: u32`, `weak_rc: u32`), so `Weak[T]` needs no layout of its own.
   Freed memory is recycled, not abandoned: a block whose strong and weak counts
   both reach zero goes back to a size-class free list — power-of-two classes
   from 16 B to 2 GiB, one LIFO list per class, exact-class pops with no
   splitting — and the next allocation of the same class takes it back with its
   payload zeroed. The bump pointer therefore stops growing once the churn
   reaches steady state: a program's peak memory tracks its live set rather than
   its cumulative allocations, and reuses the same blocks in the same order on
   every run. (Large requests beyond the class table, and buffers whose size the
   runtime cannot recover, are the documented exceptions: abandoned, never
   misclassified.) Freeing a value walks its dying children iteratively: the
   runtime queues them on a drop stack grown from the heap, so dropping depth is
   bounded by linear memory, not by the embedder's call stack — a `Cons` chain
   millions of levels deep drops without a trap.
3. **Orthogonal, low-noise syntax.** Expression-oriented (`if`, `match` and blocks are
   values), immutable by default (`let` versus `let mut`), no `null`, no exceptions
   (`Result[T, E]` with `?`).
4. **Tooling is part of the language.** An error-recovering parser, exact source spans and
   mandatory type annotations on top-level functions, so editors get many diagnostics at
   once and can check a file quickly. The parser also enforces a nesting-depth limit, so a
   pathologically deep expression is reported as a normal compile error instead of
   overflowing the compiler's stack.

## 2. Type System

### Primitive types

- Integers: `i32`, `i64`. Integer literals take `_` separators and a type suffix
  (`42i64`, `200byte`), and are checked against the signed ranges — `i32` holds
  `-2147483648..2147483647`, `i64` holds
  `-9223372036854775808..9223372036854775807`, `byte` holds `0..255` — and a literal
  outside its type's range is an error naming that range. There is no wrap window:
  `2147483648` is not `-2147483648`, it is an error. Unary minus folds into the
  integer literal it prefixes before the range check, so each minimum spells
  directly: `-2147483648` and `-9223372036854775808i64` compile to the values their
  types could not otherwise reach. A suffix also attaches to a hex literal: a whole-word
  suffix (`0xFFbyte`, `0xFFf64`) ends the hex digit run, while a run that merely begins
  like one (`0xffbeef`) stays hex.
- `byte`: unsigned 8-bit. Every arithmetic result on byte operands is masked to the low
  8 bits — `200 + 100` is `44`, `0 - 1` is `255` — and `>>` shifts
  zeros in from the left. A shift is the one escape: its left side lifts to the count's
  width (a bare literal count keeps its own `i32`), so `200byte << 1` is the unmasked
  `400`. The masking is the byte law only while BOTH operands are
  byte: the widening below lifts a byte operand into an `i32`/`i64` expression, whose
  arithmetic runs at the wider width unmasked.
- Floats: `f32`, `f64`. Each float value carries the method surface the wasm
  instructions spell — one WebAssembly instruction per call: `sqrt()` (correctly
  rounded; a negative input gives NaN), `abs()`, `floor()`, `ceil()`, `trunc()`,
  `nearest()` (rounds ties to even — not `Math.round`), and the two-argument `min(y)`,
  `max(y)` and `copysign(y)`. `min` and `max` follow the wasm law: if either side is
  NaN the result is NaN (the left side's payload wins), and zeros order by sign
  (`0.0.min(-0.0)` is `-0.0`, `0.0.max(-0.0)` is `0.0`). Bit reinterps move values
  between the float and integer worlds without touching a bit: `x.toBits()` returns
  `i64` (from `f64`) or `i32` (from `f32`), and `f64.fromBits(b)` / `f32.fromBits(b)`
  build a float from those bits — `i64`'s minimum and every NaN payload round-trip
  exactly.
- Other primitives: `bool`, `char` (a Unicode scalar), `string` (immutable UTF-8), `unit`,
  and `V128` (below).

One conversion happens without a spell: the lossless widening. A `byte` value widens
to `i32` or `i64`, an `i32` value to `i64`, an `f32` value to `f64`, wherever it
flows into the wider slot — either operand of `+ - * / %` or of a comparison
(`< <= > >= == !=`), a shift's left side, an argument, a `let` or assignment value, a
return, a field initializer. The inserted widening cannot change the value, only its
width; narrowing goes the other way and stays explicit with `as` (see the cast table
in section 3). The boundaries: integers and floats never mix implicitly, and neither
do `char` and int; `&`, `|`, `^` stay exact (one type on both sides — the mismatch
error says to cast); a generic `T` never widens (an argument IS the inference, so it
fixes `T` exactly); collections demand exact element types (`byte` does not push into
`Array[i32]`); a compound assignment widens only its value into the place (`b += i`
with `b: byte` stays a byte add, masked); and an overload resolved only through
widening loses to any exact-match member — two members both reachable only by
widening are an ambiguity, not a pick. Where an explicit `as T` repeats what the
widening already does at that spot, `rho lint` reports W0212 with a fix that deletes
the cast. An unsuffixed integer literal keeps its context law: it takes its type
from its suffix or from the type around it (`let x: i64 = 7` is an i64 seven), and
where no type surrounds it, it stays `i32`.

### SIMD vectors: `V128`

`V128` is the language's one vector primitive: sixteen raw bytes in a wasm
`v128` local — four `f32` lanes or four `i32` lanes, named per operation
(`a.f32x4Add(b)` versus `a.i32x4Add(b)`) because a `V128` carries no lane
type, exactly like the wasm instructions underneath. The operations live on the
values as methods (documented with the builtin tables and in `std/simd`, which wraps
the kernel workhorses as importable functions): `f32x4Splat`/`i32x4Splat` broadcast
one scalar into all four lanes (no vector literals, no patterns — a
splat is the only scalar-to-vector constructor); per-lane arithmetic follows the
scalar IEEE/wrapping laws lane for lane (`f32x4Min`/`f32x4Max` keep the scalar
`min`/`max` NaN-and-signed-zero law per lane; the `i32x4` bit ops are the lane-blind
128-bit `v128.and`/`or`/`xor`); `f32x4ExtractLane(v, 1)`-shaped reads and their
`ReplaceLane` twins move single lanes across the scalar/vector line, their lane
index a compile-time integer literal in `0..3` — the wasm instruction
carries it as an immediate — so a runtime lane is a compile error, not a loop.

Window loads and stores move whole vectors between memory and locals:
`Array[f32].loadF32x4(i)` / `Array[i32].loadI32x4(i)` index ELEMENTS (one 4-element
window per access), the `Bytes` twins index BYTES (one 16-byte window), and each
store is the same law in reverse. Checked windows trap exactly like element access
when the whole window does not fit (`i + 4 <= len`, `b + 16 <= lenBytes` — same trap
kind, the failing index and the length in the record), and the ordinary range
analysis elides the check where a loop proves the whole window in range (sliding
`while p < n - 4` shapes; a stride-4 block loop keeps its checks by the analysis's
wrap-safety law, which is what the `*Unchecked` escape-hatch spellings — the
element-access hatch's own law — are for).

`V128` is a pure value type, like `f64`: never on the heap, never holding or
riding a reference, invisible to the reference counter. The checker refuses
every placement that would put one in memory or behind a pointer, loudly and by
name — `Array[V128]` and array literals, `Map`/`Set` keys and values, struct fields,
enum payloads (so no `match` pattern can ever bind one), tuple elements, closure
captures (boxed or by value), `Weak[V128]` — and the host boundary refuses it in
both directions: no `extern` parameter or result, no `pub fn` export signature, no
print and no string interpolation (`f32x4ExtractLane` is how a lane reaches text).
What remains — locals, rho function parameters and returns, and the operand stack
between them — is exactly the wasm machine model, which is why every operation here
lowers to ONE wasm SIMD instruction (the `0xFD` opcode space) over v128 locals with
no runtime call anywhere. A host that cannot run the fixed-width SIMD
proposal fails before instantiate: `simdSupported()` (the compiler's host
helper) validates a tiny probe module containing a v128 operation, and
`instantiateRho` refuses a module the engine cannot validate with a named
`RhoSimdUnsupported` error instead of the engine's bare compile failure.

Determinism: per-lane IEEE operations are exact — each lane computes what its scalar
twin computes. Reassociation is the one law that does NOT carry over: a sum
reassociated across lanes or over a loop (`(a+b)+(c+d)` versus `((a+b)+c)+d`)
rounds differently from the scalar left-to-right order, so a reassociated SIMD
reduction is not bit-identical to its scalar twin; code that needs the exact scalar
order keeps the scalar loop, and everything else is deterministic run for run.

### Composite types

- `struct Name { field: T }`, with mutable and nested fields, including generic
  `struct Name[T]`. A `value struct` (below) is the same declaration with one
  leading modifier: the struct stores inline instead of on the heap. A struct
  literal may end with the struct update `..base`:
  `P { x: 7, ..base }` — the base expression must have the SAME struct type
  (nominal identity, not a conversion), the listed inits evaluate first in written
  order and override, and every unlisted field copies field-wise from the base,
  which is read, never consumed (a heap field copies the way `base.field` reads
  do). `P { ..base }` with no listed fields is the plain field-wise copy. The
  base may be any expression, a call included: an API hands its knob defaults
  over as a function result for the literal to override, so one immutable
  literal (`Spec { prec: 3, ..spec() }`) names exactly the knobs it departs from.
  Inside a struct literal (and a struct update's listed fields), a field may be
  written PUNNED: a bare identifier `field` means `field: field`, the field name
  bound to the in-scope value of the same name — `Vec3 { x, y, z }` spells what
  `Vec3 { x: x, y: y, z: z }` spells, and the two forms mix freely in one
  literal. The scope law: a pun needs the name to resolve as a binding in scope
  (a local, a parameter, a first-class function) — the pun IS the longhand copy,
  so the field's ordinary type check applies to that binding, and a bare
  identifier that is neither a field of the struct nor a binding in scope is one
  pointed diagnostic (`'z' is not a field of struct 'P' and there is no binding
  'z' to pun`), never a cascade. Struct patterns keep their own shorthand (a
  bare field binds a NEW local), so the two bare-identifier forms never meet.
  Canonical form: punned and longhand are both accepted input and the formatter
  preserves the written form — a punned field prints punned, and longhand
  `x: x` does NOT normalize to `x` (matching rustfmt; the pun is sugar whose
  lowering is byte-for-byte the longhand's, so neither spelling outranks the
  other on the page).
- `enum Name { Variant(T, U), Empty }`: a variant carries zero, one or several payloads.
  Enums can be generic (`enum Tree[T]`) and recursive. An enum lives on one of two
  layouts: an enum whose every payload is a non-heap type and whose widest variant
  fits beside a tag word is stored INLINE (a group of plain locals — see "Inline
  enums: the two-layout law" below), and an enum carrying any heap payload stays
  on the boxed layout (an RC-managed pointer).
- Tuples `(T1, T2, ...)`: anonymous fixed-size products with at least two elements.
  The type is written `(i32, string)` in every type position — parameters, returns,
  `let` annotations, struct fields, enum payloads, generic arguments (`Array[(i32, i32)]`).
  Elements are positional (`t.0`, `t.1`, `t.1.0` chains included); the index
  must be an integer literal, and an out-of-bounds or non-numeric index is a compile
  error. Tuples are immutable — no field assignment, even on a `let mut` tuple; a new
  tuple replaces the old one whole. There are no single-element tuples: `(x)` is just
  `x`, and `(x,)` is a syntax error. Underneath, a tuple is an anonymous struct: same
  heap layout, same reference counting, same drop dispatch.
- Traits: `trait Name { fn method(self) -> T; }` and `impl Name for Type { ... }`. Method
  calls are resolved at compile time (and a call the receiver's surface cannot answer
  resolves over the imported units' free functions — the sugar law in §Imports);
  impls are written for concrete types or over the bare
  parameters of a generic type (`impl Draw for Wrap[T]`), and an impl carries exactly
  the trait's requirements — a method the trait does not declare is refused at the
  impl (E0222) and belongs in an inherent one. Every call site devirtualizes:
  each instantiation calls its concrete impl directly. For erased dispatch a concrete
  value can be boxed behind a `dyn Trait` trait object — see "Dynamic dispatch" below.
  The predefined operator traits (below) ride the same machinery: `impl Add for Vec2
  { ... }` needs no trait declaration of the language user. A trait's name is not a type:
  it is written after `impl`, in a bound or after `dyn`. Where a type is expected
  (`fn area(s: Shape)`), the checker reports it and names both spellings, `dyn Shape`
  and `[T: Shape]`.
- Trait bounds: a generic function declares what it needs from its type parameters with
  `fn draw[T: Shape](x: T)` (several traits with `T: Draw + Hashable`), and a generic
  struct or enum bounds its own parameters the same way (`struct Box[T: Draw]`). At each
  instantiation the concrete type argument must have an `impl` of every bounded trait —
  re-checked at every call site, so recursion and generic-calling-generic re-check the
  bound per instantiation. Inside the body, a method call on a parameter declared with a
  bare type parameter must be provided by one of that parameter's bounds, and it dispatches
  statically to the impl of the concrete type the parameter was instantiated with. A
  bound may name an imported trait qualified, like every imported type: `T: json.ToJson`.
- Synthesized impls: the compiler writes impls the way it writes the Show printer — no
  derive, no attribute syntax (item 32's answer). The json tree contracts live beside
  the `Json` type in std/json as ordinary traits: `trait ToJson { fn toJson(self) -> Json; }`,
  and `trait FromJson` whose one method is a conversion like `From`'s — the impl header
  names the type and `fn fromJson(v: Json) -> Result[T, JErr]` takes no `self`. A
  `.toJson()` call, a `T: json.ToJson` / `T: json.FromJson` bound, or
  `json.parseAs[T](text)` materializes the compiler-provided impl for the concrete type
  the first time the program needs it, one function per type, never-needed costing
  nothing; a user `impl` (either trait, written over any declared type) always wins,
  and a generic type's impl is synthesized per instantiation. The shape is a law, not
  a choice: a struct's field names are the keys written in key order, `Option` is
  nullable, a payload-less enum variant is the string of its name, a payload variant is
  a `{"tag": Name, "values": [...]}` object, tuples and arrays are arrays, and
  serialize∘decode∘serialize is a fixed point; a member with no tree form (a `Map`/`Set`
  — a table's member order is its history, not a document law — a `Weak`, a function
  value, a fixed array) leaves the type without impls and refuses at the call site.
- Inherent impls: `impl Name { ... }`, including generic `impl Name[T] { ... }`.
- Weak references: `Weak[T]`, created with `Weak.new(v)` and turned into an `Option[T]`
  with `w.upgrade()`.
- Function types `(A, B) -> R` and `() -> R`, and closures (section 3). A bare function
  name used as a value is a reference to that function.

### Built-in generic and collection types

- `Option[T]` (`Some(T)` or `None`) and `Result[T, E]` (`Ok(T)` or `Err(E)`), with
  `?` to return the failure to the caller. On a `Result` operand `?` unwraps any
  payload — primitives and aggregates (`string`, `Array`, structs, `Map`) alike —
  exactly once per path: the success binding owns the payload, the error return
  drops the rest. On an `Option[T]` operand in a function returning `Option[R]`
  the same operator rides same-kind: `Some(v)` unwraps to `v`, `None` returns
  `None` — the Result lowering's early-return shape with no `From` involvement,
  and `R` independent of `T` (a missing search answers the caller's own None).
  When the operand's error type differs from the enclosing function's, `?` converts
  through the project's `From` impls: `impl From[E] for F { fn from(e: E) -> F { ... } }`
  — the source type on the trait name, one `from` method taking `e: E` (no `self`)
  and returning `F`, one conversion per pair — lifts the operand's error into the
  function's before the early return, once per crossing, at the boundary the impl
  was written for. The impl's method registers, checks and lowers like any other
  function — its body may use `?` itself, and closures inside it capture as
  usual; the lowering inserts exactly one `from` call on the error path, so a
  heap payload moves through the bridge with the ordinary reference-counting
  discipline. Without a `From[E] for F` impl in scope the `?` diagnostic names
  both types and the header that would bridge them (`no From[E] for F`). The
  Option↔Result conversions (`?` on `Option[T]` in a `Result`-returning function
  and the reverse) are not part of this law: the refusal names both kinds — the
  operand's and the function's return — and states that `?` does not convert
  between them. Both carry a
  builtin method surface beside the `match`/`?` vocabulary, resolved like the
  collection methods:
  - `isSome`/`isNone` (Option) and `isOk`/`isErr` (Result) answer `bool` from the
    variant tag; the receiver keeps its value.
  - `unwrap()` (Option) answers the Some payload or ends the run: on `None` it
    fills the kind-8 trap record — the fixed pool message "unwrap on None" and
    the call site as the reported position, no value interpolation — the
    assertion family's trapping law, not `unwrapOr`'s defaulting one, because a
    heap payload has nothing honest to default to. Method form only, and Result
    has no `unwrap` (`unwrapOr`/`mapErr`/`isErr` are its vocabulary).
  - `unwrapOr(fallback)` answers the payload on the carrying variant and the
    fallback on the other. The fallback is checked against the payload's type, and
    the receiver keeps its value — `m.get(k)` bound once can be asked twice.
  - `map(f)` applies a one-parameter function to the payload and rebuilds the enum
    around the answer (`Option[R]`, `Result[R, E]`); `mapErr(f)` (Result only)
    re-renders the error payload and keeps the ok value; `andThen(f)` chains a
    function whose return is itself the same builtin enum, propagating the absent
    arm's payload unchanged (`Err(e)` stays `Err(e)`). The function is a closure or
    a first-class fn; `unwrapOrDefault` has no place here — rho has no `Default`
    law a heap payload could default to. Every method lowers through the ordinary
    call/alloc machinery (`?`'s own shape): heap payloads ride the reference
    counter, and a temporary receiver dies the way it would after `?`.
- `Array[T]`: a growable sequence (`push`, `pop`, `get`, `set`, `len`;
  `getUnchecked`/`setUnchecked` are the same two accesses with the bounds check
  removed — out of range they are undefined within the sandbox). The additions:
  `insert(at, v)` slides a value into the index (elements shift up, `at == len`
  appends, an index outside 0..len traps with the element-access bounds record);
  `removeAt(at)` removes and returns the element at `at` (the tail slides down; an
  index outside 0..len-1 traps with the same record — an empty array included,
  pop's own empty law generalized to the index spelled); `contains(v)` and
  `indexOf(v)` walk the array under the builtin element equality (`indexOf`
  answers -1 when absent); `first()`/`last()` answer the end elements as
  `Option[T]` (None for an empty array); `clear()` drops every element and keeps
  the capacity; `truncate(n)` keeps the first n, with n clamped into 0..len (the
  std clamp law — it never traps and never grows). Two arrays compare equal with
  `==` under the element law the operators section spells.
- `Map[K, V]`: a hash table (FNV-1a over open addressing). `get` returns `Option[V]`;
  `getOr(key, fallback)` answers the value when `key` is present and `fallback` when it
  is not — the hand-rolled `m.get(k).unwrapOr(fb)` shape in one call, with the fallback
  an ordinary argument: always evaluated, on a hit included (rho has no lazy arguments).
  `set`, `has`, `remove` and `len` are the other operations, and `remove` returns whether
  the key was present. `keys()` returns an `Array[K]` and `values()` an `Array[V]`, each a
  snapshot of the live entries; `for (k, v) in map` iterates the live table (section 3) —
  the fail-fast rule: a `set`, an `add` of a new element or a removal of a present key
  on the same table while a loop iterates it is a
  kind-11 trap ("map changed during iteration") naming the loop. Keys are restricted to `string`, `i32`, `i64`, `byte`,
  `char`, `bool` and `Bytes`. A `Bytes` key hashes and compares by content, like a string
  kind-9 trap ("map changed during iteration") naming the loop. Keys are KEY types:
  `string`, `i32`, `i64`, `byte`, `char`, `bool` and `Bytes` — plus any tuple, struct
  (`value struct` included) or enum whose every member is a key type, `Option` and
  `Result` included. A composite key hashes and compares through a member walk the
  compiler synthesizes for the type (strings and `Bytes` by content), and an insert
  stores a deep copy, so mutating the caller's object afterwards leaves the entry
  reachable only under its old content; iteration yields the stored copies. A type
  with a user `impl Eq` is not a key — its equality and the table's field-walk hash
  could disagree, and E0207 says so with the reason — and neither are floats (a
  float's bit pattern is not its value), `dyn`, closures, `Array`/`Map`/`Set`,
  `weak`, `Slice`, `V128` or a shape that reaches itself through its members. A
  `value struct` key rides the table boxed member-wise (the `keys()` snapshot cannot
  hold a group, so such a table iterates through `for` rather than `keys()`). A
  `Bytes` key hashes and compares by content, like a string
  key; `Bytes` are mutable, so pushing to a key already in a table leaves the entry
  reachable only under its old content.
- `Set[T]`: the same hash table under the same key restriction, with `add`, `has`,
  `remove` and `len`. A `for` loop iterates its live elements under the same
  fail-fast rule as a map loop.
- `Bytes`: a growable byte buffer (`push`, `get`, `set`, `len`; `getUnchecked`/
  `setUnchecked`, the same law as `Array`'s). A `for` loop yields its
  bytes; `set` (and the `b[i] = v` sugar) overwrites one byte in place, storing the
  value's low eight bits — the same store `push` writes with. Two buffers compare
  equal with `==` exactly when their lengths match and every byte pair matches —
  bytewise, the hash tables' own key comparator.

### Collection literals and constructor sugar

- An array literal `[a, b, ...]` builds an `Array[T]`. The element type comes from the
  context when one is written — a `let` annotation, a parameter, a return position — and
  otherwise from the first element; every remaining element must have that same type
  (there is no heterogeneous fallback, and a mismatching element is reported against
  its own position). An empty `[]` with no expectation rides the same default
  `Array.new()` has (`Array[i32]`), so the two spellings stay interchangeable.
- A map literal `{k: v, ...}` builds a `Map[K, V]` — the key type follows the same
  rule (context first, first key otherwise, key types only — the same law `Map`'s annotation has), the value type
  likewise. Entries insert in written order through the same operation `m.set(k, v)`
  performs, so a repeated key leaves the last write in the map. The empty `{}` is the
  empty map: under an expectation it takes that `Map[K, V]`, without one it rides
  `Map.new()`'s default (`Map[i32, i32]`).
- A set literal `{a, b, ...}` builds a `Set[T]` — element type by the array rule —
  inserting through the same operation `s.add(v)` performs, so duplicates dedup the way
  repeated adds would. A one-element set keeps a trailing comma, `{ x, }`: without it
  the braces read as a block with a tail. The empty set has no literal — write
  `Set.new()`.
- Literals are expression forms everywhere an expression is allowed (arguments,
  returns, right-hand sides, `if` conditions — a leading `[` cannot start any other
  expression, so it is never ambiguous). A `{` that leads a STATEMENT keeps its block
  meaning: statements, labels and a tail — a map or set literal rides through a `let`,
  an argument or a return. A match arm body's braces stay a block for the same reason
  (an empty arm `None => {}` is the long-standing "do nothing").
- Lowering is exactly the builtin sequence: `[a, b]` is `Array.new()` plus one `push`
  per element in written order, `{k: v}` is `Map.new()` plus one `set` per entry,
  `{a, b}` is `Set.new()` plus one `add` per element — same runtime calls, same
  reference-counting discipline, same traps, so the two spellings are interchangeable
  (the compiled insert logic is byte-identical; see the `lit/*` probes).
- Constructor sugar: `Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()` and
  `Weak.new(v)` are static-call spellings on the builtin type names. The bare
  snake_case spellings they replace (`array_new()`, `map_new()`, `set_new()`,
  `bytes_new()`, `weak_new()`) are runtime primitives: they resolve only inside the
  standard library's own files (spec/internals/primitives.md), so the sugar IS the
  user surface. The element/key/value types
  come from the context's expected type (`let m: Map[string, i32] = Map.new();`), with
  the same `i32` defaults the bare builtins fall back to — or the site pins them with
  an explicit type-argument list (`Map.new[string, i32]()`, `Array.new[T](n)`;
  `Bytes` takes no type arguments), which is the zero-sample spelling when no
  expected type exists. The sugar applies only when the
  receiver names no local variable: a binding shadowing a type name keeps its meaning.
- `Bytes.new(n)` preallocates: a fresh buffer with length 0 whose data area is sized
  for `n` bytes, so the next `n` appends never reallocate (the growth still doubles
  the capacity, which now starts at `n`). Counts below the plain form's 8-byte
  starter — including zero and negatives, the checker pins `i32` not sign — clamp to
  that same starter, so the growth and free-list behavior stay exactly the plain
  form's. The capacity itself is not observable from rho code; it shows in peak
  memory (see the `bytes/new-cap-page-claim` probe).
- The collection constructors carry the same one-argument form, one law for the
  family. `Array.new(n)` is a fresh, EMPTY array — rho has no default value for a
  generic `T` to fill it with — whose buffer is sized for `n` appends before the next
  growth: the `Bytes.new(n)` law at the plain form's 4-slot starter. `Map.new(n)` and
  `Set.new(n)` pass a capacity HINT, not a length: the table pre-sizes to the
  next power of two at or above `n` slots (never below the plain form's 8-slot
  starter), so building a known-size table skips the doubling chain while the
  growth law, the entry placement and the behavior with fewer or more elements
  stay the plain form's own — wherever the plain form's chain
  reaches the same table, the walk order is the plain form's. A
  larger-than-the-chain hint can place entries in different slots:
  hash-table order remains deliberately unspecified, and value identity always
  holds. Counts below the
  starter — including zero and negatives — clamp to it exactly as `Bytes.new(n)`
  clamps. Capacity is never observable from rho code; it shows in peak memory and
  time (see the `array/new-cap-page-claim` and `map/new-cap-hint-identity` probes).
- The fill constructors give the family its two-argument forms, one sharing
  law. `Array.new(count, fill)` is a length-`count` array whose every slot
  holds `fill` — the value evaluates ONCE (in written order, after the
  count), so `fill`'s type must be value-semantic or immutable: scalars,
  `byte`, `char`, `bool`, `string`, tuples and enums (`Array.new(n,
  Option.None)` is fine — the slots share the one enum object, and neither
  a string, an enum nor a tuple exposes a way to mutate it in place). A
  mutable reference type — struct, `Array`, `Map`, `Set`, `Bytes`, `dyn` —
  refuses with the fix named: `'Point' is a mutable reference type: every
  slot would alias one object; build the elements with Array.new(n, fn(i) =>
  …)`. That tabulate form is the second overload: `Array.new(count, fn(i) =>
  …)` calls the function once per index `0..count` — a light closure (which
  infers `i: i32` and the element type from the context's expected array), a
  typed closure, or a first-class fn value — so each slot is a fresh value
  and no slot aliases another. `Bytes.new(count, fill)` is the same law at a
  byte: a length-`count` buffer painted with `fill` in one bulk fill. A
  count here is a LENGTH, not the one-argument forms' capacity hint:
  `count < 0` traps with the kind-10 record (the count as computed, the call
  site as the reported position), `count == 0` is empty, and the lowering
  allocates exactly the buffer the count names — the fill form is one
  allocation, no per-element growth (the `array/new-fill-law`,
  `array/new-tabulate-distinct`, `bytes/new-fill-law` and
  `array/new-negative-count-record` probes hold all of it). Signature help
  names the first parameter `capacity` in the one-argument forms and `count`
  in the two-argument forms.

### Indexing sugar

Element access has an indexing spelling: `a[i]` reads and `a[i] = v` writes, compound
forms included (`a[i] += 1` reads, computes and writes back). Each spelling lowers to
the exact builtin the equivalent `.get(i)` / `.set(i, v)` call carries, bounds-checked
the same way, with the whole `a[i]` expression — not the call — as the reported trap
site. The explicit opt-out from that check is the `getUnchecked(i)` /
`setUnchecked(i, v)` pair on `Array[T]` and `Bytes`: the same shapes with no check
emitted, so an out-of-range access there is undefined within the sandbox — it may
read garbage, corrupt the heap, or trap.
Reads work on `Array[T]` (yielding the element) and on `Bytes` (yielding a `byte` —
the same value `.get(i)` and `.getUnchecked(i)` answer); writes on both — a `Bytes` write stores the value's low eight bits, so a
compound form wraps at the byte edge exactly as `push` does. Like `set`, an index write
needs no `mut` on the binding holding the collection: the array or buffer object itself
is what mutates. Maps, sets and strings take no index: the diagnostics name their
accessors instead (`m.get(k)` / `m.set(k, v)`, `s.has(v)`, and for strings `for..in` or
`s.charAt(i)`), and indexing any other type is rejected outright.

*Landed 2026-12-18 (the indexed place): a field write through an index path
compiles. `items[0].n = 5` over a `let mut items: Array[Item]` is a real
assignment: the index expression over a mutable, place-addressable base — a
`let mut` Array-of-struct binding, a field chain over one (`grid.rows[i]`
with the root `let mut`), or another index (`outer[0][0].v`) — yields a
PLACE, and the write mutates the shared element object itself: load the
array place as a borrowed read, bounds-check the index (the ordinary get
site's kind-1 record, the indexing expression as the reported trap site),
read the slot's pointer, and store through it. No copy-out/copy-in: an alias
taken before the write reads it, and every step on the chain performs zero
RC operations (the mut-self borrowed-receiver law extended over index steps;
the whole heap field overwrite `items[0].inner = Inner { ... }` releases the
element's old field reference exactly once). The compound forms (`items[0].n
+= 1`) and a value-struct field of the element (`items[0].cells[1] = 22`,
the fixed-array member write at the element's own inline words) ride the same
place. The write's mutability law is the field law's: the chain must reach a
`let mut` binding, and the voice names it (`cannot assign to field of
immutable variable 'items'; change its declaration to 'let mut items'`).
Genuinely value-shaped chains stay refused with the cause named (E0200, the
assignment family): a call result (`make()[0].n = 5`), a literal, and every
element read that comes back by value — a slice view's element, a scalar or
string element, a Map lookup. Mut-*method* calls through an index step stay
refused (E0218's receiver law is unchanged — the borrowed-receiver surface
does not yet traverse collections).*

Iterating a hash table visits its entries in slot order, i.e. hash-table order: that
order is unspecified and may change between releases — `keys()`/`values()` and a
`for` loop walk the same order. A `set` on a key the table
already holds updates that entry in place — the entry keeps its slot, so its position
in this order survives value-only updates — and releases the replaced value exactly
once; a key or value taken out beforehand (a `get`'s `Some`, a snapshot-array
element) holds its own reference
and is untouched.

Loops the range analysis proves — counting loops, `for` loops over ranges and
collections, and zip conjunctions (`i < a.len() && i < b.len()`) — run with bounds
checks elided and addresses strength-reduced; fill loops whose integer recurrence
the compiler recognizes (`s = s*a + c` over wrapping `i32` constants) run with the
serial chain broken into groups advanced by the ring constants — every result
bit-identical to the reference, and a shape the analysis cannot prove keeps its
checks.

### Value types: `value struct`

*Landed 2026-12-17 (the first ship of the data-layout trio; the compiler
suite's value-struct pins and the claimcheck probe
`valuestruct/copy-and-scope-law` hold the laws below). The second ship —
fixed-size arrays — and the third — slices — reuse this design's
group-local representation and parameter-ABI expansion: both landed as
anonymous value structs with a marker (fixed arrays `[T; N]` with N
element members, slices `Slice[T]` with the three view words).*

A `value struct Name { ... }` is a user struct stored inline — no heap
allocation, no RC header, no drop-stack entry — the recorded decision "Inline:
it is what makes pixel and vector work competitive" carried into a type rule.
The grammar is one leading modifier on the struct declaration — `value`
before `struct` (a contextual keyword: `value` stays an ordinary identifier
in every other position), fields and methods spelled exactly as in a plain struct — so
there is no new declaration form to learn. The eligibility law: every field's
type must itself be non-heap — `i32`, `i64`, `f32`, `f64`, `bool`, `byte`,
`char`, another value struct — checked at the declaration and again at every
generic instantiation (a `value struct Wrap[T]` instantiated at a heap `T` is
refused at that instantiation, naming the field). A value struct cannot
contain itself, directly or through other value structs — an inline group
needs a finite layout — and a field-less value struct is allowed (it is the
zero-width group, with the plain struct's no-fields warning). `V128` keeps
its present refusal inside struct fields until field layout admits 16-byte
fields; that extension is registered, not assumed.

Lowering is exactly the one thing the design named: the struct literal emits
no allocation — the fields land in consecutive wasm locals (one per scalar
member), and every copy (assignment, argument, method receiver) is those
scalars' plain copies. The member order — field-declaration order,
depth-first, nested value structs flattened where the field sits — is one
order the whole pipeline shares: the group's wasm locals, the byte offsets
when a group is embedded inside a heap object, and the parameter ABI. The RC
pass has nothing to balance (the group is non-heap, so every slot follows the
scalar path), the disposal walk never sees one, and the leak check counts
nothing new: a value struct cannot leak because it is never born on the heap.
Deterministic destruction is trivially scope-end — there is nothing to
destroy.

Allowed placements: locals (including deferred initialization and `let mut`
re-assignment), `let mut` member writes (`p.x = v`, and the compound `p.x += 1`,
plus whole-field writes `p.a = q` — the same surface heap structs have),
inline fields of containing objects (a heap struct's value-struct field
embeds the members at the field's offset; `o.a.x = v` stores through the
object pointer at the member's absolute offset), tuple elements (a tuple is
a heap struct, so a value-struct element is inline words inside it), rho
function parameters (the ABI is the flattened members — each field becomes
one wasm parameter in the member order above; instantiations are
monomorphic, so the expansion stays local to the signature), method
receivers (`self` copies field-wise), and — landed 2026-12-20, the
multi-value return ABI — function, method and closure returns. A return is
the flattened member list mirrored: the callee's `return` pushes one wasm
value per member in the member order above (member 0 lands at the operand
stack's bottom) and the caller's call collects the answers into the
destination group's consecutive locals, popping top-down, with ZERO RC
operations on both sides — the group is unboxed locals, so a returned value
struct costs no allocation, no count, no drop (pinned by the compiler
suite's IR scan and the `vsret/return-zero-rc-law` probe). The same ABI
carries fixed arrays, opens the operator traits for value structs (`impl
Add for Vec2` makes `a + b` read as math — a trait method returning `Self`
is an ordinary group return), and rides `call_indirect` for closures and
method values unchanged. A heap struct returning through the same ABI is
untouched: its result list stays one `i32`, its `return` one
`local.get` — the wasm type section pins both shapes. Refused, each with a
pointed E0214 diagnostic naming the carrier and the workaround: closure
captures (the env object is a heap box) and the method-value twin of the
same law, `dyn Trait` boxing (a dyn box stores one reference),
`Array` elements and `Map`/`Set` values (slots are reference-sized words — a
`value struct` still keys a table: the key law boxes the group member-wise),
enum payloads (payload slots live inside a heap object's tagged layout —
`Option[P]` and `Result[_, P]` included), `Weak[T]` (a weak reference needs
a heap object to point at), and the `pub fn` export / `extern` boundary
(the host ABI carries single values and heap pointers; a `pub fn` export
returning a value struct keeps its pointed host-ABI refusal). E0214 is the
family's allocated code. Slices keep their own return refusal (E0216 — a
returned view would outlive the owner its frame protected; the phase-2 law
makes a view returnable only over a parameter). Out of scope for 0.1.x,
each named follow-up rather than a commitment: slice returns (phase 2) and
`V128` fields (awaiting field layout's 16-byte admission). The third named
follow-up — inline enums — LANDED 2026-12-20 as the section below.

### Fixed-size arrays: `[T; N]`

*Landed 2026-12-18 (the second ship of the data-layout trio; the compiler
suite's fixed-arrays pins and the claimcheck probe
`fixarr/inline-copy-and-index-law` hold the laws below. Slices, the third
ship, complete the trio.)*

`[T; N]` is an inline, unboxed sequence of exactly `N` elements — the value
struct's law over `N` same-typed members, so no new representation was built:
the type system interns every `[T; N]` as an anonymous value struct with
positional fields `0..N-1` (two occurrences of the same spelling share one
interned def, and `typesEqual` stays nominal), and the ONE shared member
order — the group's wasm locals, the byte offsets when the array is a field
of a containing object, and the parameter ABI — carries all of it. Grammar:
`[T; N]` is legal in every type position (annotations, parameters, fields,
generic arguments) — the `[` that leads an expression stays the array
literal, so the two never collide — with `N` a plain positive integer
literal; the parser enforces the literal shape, the checker refuses `N = 0`
and refuses a heap-typed `T` (the eligibility law's twin: `i32`, `i64`,
`f32`, `f64`, `bool`, `byte`, `char`, a value struct, or another fixed
array, checked at every resolution site including each generic
instantiation). Layout: `N` consecutive locals as a binding; nested arrays
flatten depth-first (`[[i32; 2]; 3]` is six i32 members, element 0's two
first); as a field, the members embed at the packed offsets the shared
alignment rule computes. Value law: pure copy semantics, whole and
element-wise — the move law does not apply, because it exists for shared
aggregates and a fixed array shares nothing. Two same-typed fixed arrays
compare equal with `==` member-wise (the builtin structural law the
operators section spells — since the elements are always scalars or
groups, the expansion is straight-line compares, no loop).

The checker's central rule: indexing is `a[i]` with `i` a compile-time
integer literal in `0..N`, on reads and writes alike. An index outside that
range is a TYPE error — family E0215, the message naming the length and the
valid range — never a runtime trap, because there is no bounds check behind
the store and so nothing to recover from; a non-literal index is a type
error in the same family, naming the honest alternatives (`for v in arr`
for element iteration, `arr.toArray()` for a computed position on a heap
array). A fixed-array literal is the array literal spelling under a
`[T; N]` expectation: the element count must equal `N` exactly (the count
is part of the type), and the element types unify the way array literals'
do; without the expectation the same spelling stays the heap `Array[T]`
literal. The repeat spelling `[v; N]` (`[0.0; 16]` is a `[f64; 16]`) builds
the same inline group from ONE value expression evaluated once — `N` copies
of `v`, under the sharing rule the `Array.new(count, fill)` constructor
carries: a value-semantic `v` is the everyday case, a mutable reference
type refuses with the same aliasing diagnostic naming the constructor as
the fix, and a heap-typed `v` (a string, an enum) refuses with the
non-heap element law, since a fixed array has no heap object to share. The
count is a plain positive integer literal — exactly the `[T; N]` type
syntax's law, zero refused — and under a `[T; N]` expectation the counts
must agree; without one, `v`'s own type decides the element type, and an
expectation naming a heap `Array[T]` fails the later unify honestly.
`arr.toArray()` is the one copying escape hatch to a heap
`Array[T]` — one allocation, then one `push` per element in order (the
heap array literal's own shape, so RC-insert's borrowed-call rewrite
recognizes it unchanged); the source keeps its elements. Whole-array
assignment is `N` element copies (independent copies, like value structs);
compound assignment follows the element's own scalar rule, and a
whole-group element (`[[i32; 2]; 2]`'s row) has no arithmetic of its own —
refused with the pointed message, because no impl can be written on the
`[T; N]` spelling.

Iteration is `for v in arr` (and `for i, v in arr`): the loop lowers as an
UNROLLED element sequence — the iterable evaluates once into a group temp,
then `N` straight-line body copies follow, copy `i` binding the loop
variable to element `i` and the index to the constant `i`. A `break` sets
the loop's escape flag so every later copy's guard skips (the guard list
carries the outer labels' flags too, so a labeled jump out of the unrolled
loop abandons the remaining copies the same way); a `continue` only exits
the current copy's region — the next copy IS the next element; a body with
no jumps emits `N` unguarded copies. Destructuring the loop variable is
refused (a fixed array yields elements, not tuple fields). Allowed
placements mirror the value-struct list: locals (deferred init included),
`let mut` element and member writes through the index (`a[i] = v`,
`pts[0].x = v` — the place laws walk value-struct and fixed-array chains to
the binding's own members or the containing object's inline words),
inline fields of containing objects (a heap struct's fixed-array field
embeds its members; exactly one object allocates), parameters (the ABI
is the flattened element members, depth-first in element order), and —
since the multi-value return ABI landed (2026-12-20) — function, method and
closure returns: one flattened wasm result per element, the value-struct
return law with `N` same-typed members, zero RC ops on the move. Refused,
each with a pointed E0214 diagnostic naming the carrier and the workaround:
closure captures, `dyn Trait` boxing (the printed
`[T; N]` spelling reaches no impl header, so a composite carrying one is
the refusable route), `Array` elements and `Map`/`Set` values (the message
names `toArray()` — as a key the group is fine, riding the same member-wise
boxing a `value struct` key does), enum payloads, `Weak[T]`, and the `pub fn` export /
the refusable route), `Array`/`Map`/`Set` elements and keys (the message
names `toArray()`), enum payloads, `Weak[T]`, and the `pub fn` export /
`extern` boundary. Lowering adds no new IR shapes and no new runtime
functions: the value-struct group shapes (`groupInit` for the literal,
`groupGet`/`groupSet` for element and member traffic, the emitter's slot
expansion) and the existing array-allocation path carry all of it. Zero
heap allocations are pinned by an IR scan (the probe's workload compiles to
no `allocStruct`/`allocEnum`/`rho_alloc` at all). Out of scope for 0.1.x:
the refused placements above stay refused for the whole 0.1.x line, as do
heap-typed elements (the disposal walk's per-element loop is the named
prerequisite) and `[T; 0]`.

### Slices

*Landed 2026-12-18 (the data-layout trio's third ship; the compiler suite's
slice pins and the claimcheck probe `slices/view-no-alloc-outlives` hold the
laws below, example `75-slices` runs the surface end to end). The
field-path views, the root's observing reads and the builtin slice `==`
landed 2026-12-19 — the slice-usability round; the compiler suite's
field-path pins and the `slice/*` claimcheck probes hold those laws.*

A slice is a borrowing view over an `Array[T]` or `Bytes` region:
`xs[start..end]` yields a `Slice[T]` (a slice of `Bytes` is `Slice[byte]`) at
no per-element cost and no allocation. The representation is three `i32`
words — (owner, start, len) — built exactly like the trio's other two
shapes: an anonymous VALUE struct with the marker (`slice: { elem }`,
`Slice[T]` interned by its printed spelling), so every group mechanism is
the value struct's own — one local per word, the parameter ABI flattening to
three `i32`s, plain member copies for assignment and argument passing, and
the emitter's slot expansion. A slice is never a heap object: `isHeap` is
false, the RC pass sees nothing, and the leak counter counts nothing new.

The surface is the minimum the representation supports: creation, `len()`
(the view's own word — a group read, no call), element access `s[i]` /
`s[i] = v`, re-slicing `s[a..b]`, `for v in s` (and `for i, v in s`), and
the `getUnchecked`/`setUnchecked` spellings with their present meaning
(they skip the slice's own check and nothing else). Equality is builtin:
`==` / `!=` on `Slice[T]` compares the two WINDOWS structurally — a length
gate (unequal lengths answer false without touching an element), then the
element walk through each view's own bounds check — under the same
element law the `Array[T]`/`Bytes` comparisons spell (an element without
`==` refuses with that family's voice; a user impl on the slice type
itself stays refused, the view's surface is the compiler's own). Slices
expose no further fields, take no user impls, and have no literal:
`Slice[i32] { ... }`, `Slice.new()` and `impl Slice[i32]` are refused
(E0216) — the view's spellings are the compiler's own.

The source law: `xs` must name a BINDING of `Array[T]`, `Bytes` or
`Slice[T]` — or a FIELD PATH rooted at one (`img.data[a..b]`,
`self.rows[i..j]`, any depth of heap-struct hops; the field-path law
below). A view holds no reference of its own, so the owner must be a
named binding — or a named binding's field chain — whose scope the view
lives inside. A call result (`make().data[a..b]`), an index result or a
literal has no such owner and is refused (E0216), the message naming the
owning-snapshot workaround (`let xs = f();` takes an owning reference and
the view moves THAT binding); a binding captured by an enclosing closure
or boxed (`let mut` shared with a closure) is refused the same way, for
the same reason. The bounds evaluate first, in written order
(`xs[xs.len() - 2..xs.len()]` reads `xs` before the move), then the
source's words are taken.

Safety is move-based, per the recorded decision "Move-based, using the
existing move rules" — not a borrow checker. Slicing an `Array`/`Bytes`
binding moves it: `let s = xs[a..b];` silences `xs` against every
mutating or moving use — `xs.push`, `xs.set`, element writes,
reassignment and a second root view through `xs` are compile errors (the
moved-binding machinery reused, with the message naming the slice law and
the re-slice spelling as the way back) — while the binding keeps holding
its owned reference: rc-insert still sees an ordinary owned slot and
drops it exactly once at scope end, so the reference count cannot reach
zero while `s` lives and the balance checker needs zero changes. The
observing reads stay legal: `xs.len()`, `xs[i]`, `xs.get(i)` read the
header or one element through the binding's own slot — they extend
nothing, move nothing, and neither the leak check nor the balance checker
changes (a read inside a closure body still refuses: the closure object
may outlive the view's scope). Re-slicing a slice moves nothing — the
view is three scalar words, freely copied. The move law's iteration half
is the loop rule: a fresh view of a binding declared outside the loop
body is refused (the next iteration would take a second root view of a
moved binding), and the kernel idiom is the named workaround — one root
slice before the loop, slice-of-slice per row, which the outlives law
makes legal for an outer slice.

The field-path law: `root.f1...fn[a..b]` roots the view at the OWNER
OBJECT. The view's owner word is a borrowed read of the field's reference
(the same borrowed chain a mut call's receiver walks — no dup, no
retain), so the region's lifetime is the field slot's, and the path
FREEZES while a view over it is live: the root binding cannot be
reassigned, the viewed chain cannot be rewritten (`img.data = other`), an
element cannot be written through it, a mutating call cannot run through
it (`img.data.push(x)` — growth could reallocate the viewed buffer), and
its owning reference cannot leave the field (`let xs = img.data;`,
`f(img.data)`) — each could release or replace the region under the
view. Reads observe in place (`img.data.len()`, `img.data[i]`, sibling
slots stay writable), exactly like the binding view's reads. The freeze
is SCOPED: it ends when the view's scope ends, so a loop body can take a
fresh per-iteration view of an outer root
(`for row in 0..img.h { let v = img.data[row * img.w..row * img.w + img.w]; }`)
with no loop rule of its own — the binding loop rule exists because the
binding's silence is permanent; the field-path freeze is not. One field
path yields one root view (a second live view over the SAME path refuses;
re-slice the view instead); sibling fields can hold views at the same
time. The outlives law rides the shared machinery, with the field-path view's
owner scope being its CREATING scope (the freeze's honest life — never
shallower than the root's, which name visibility guarantees), so binding
the view further out — `let t: Slice[i32];` outside a block, `t =
img.data[a..b];` inside it — refuses: the freeze would end at the block's
pop while `t` kept the view, and rewriting `img.data` afterwards would
release the region under it. Re-slices and copies inherit the creating
scope through `sliceOwnerScope`, so the law holds through the chain.

The outlives law is one scope comparison: the source's owner scope must
contain the slice's. Every view records the ROOT owner's scope index (a
re-slice or copy inherits it through `sliceOwnerScope`), so the law holds
through the whole view chain, not one hop. A `let` never refuses (its
binding lives in the statement's own scope, and the source's owner scope
contains it by name visibility); call arguments never refuse (the callee's
frame dies inside the statement); parameters never refuse (the caller's
owner outlives the call by construction). The refusal fires at the one
binding shape that can break it — a view assigned into a binding whose
scope is SHALLOWER than the owner's: `let t: Slice[i32];` outside a block
and `t = xs[a..b];` inside it would dangle after `xs`'s drop (E0216,
the message naming the law). Per-iteration re-slices of an outer slice
binding are legal — the root scope contains the loop body by construction.

The bounds law adopts the SIMD window's: creation traps with the kind-1
record (index = start, length = the source's length, the site's offset —
the same record the element check and the window check fill) unless
`0 <= start <= end <= len`, all four compares signed so every boundary is
exact. It does NOT clamp: a view with silently moved bounds would view a
different region than spelled (the clamping `slice` in `std/sort` keeps
its law — it copies). An empty range (`start == end`) is legal and yields
the empty slice (`len()` answers 0). Element access `s[i]` / `s[i] = v`
performs the slice's own check (`0 <= i < s.len`, same kind-1 record) and
then reads or writes through the existing `*_unchecked` runtime helpers
over `(owner, start + i)` — no new runtime functions and no new IR shapes:
the check is the `if`-plus-trap shape the assert builtins already lower
to, and the calls carry `borrowRecv` with the view's owner word as the
receiver (a non-heap scalar temp — the helper's borrowed twin skips the
receiver drop, so the view's words and the owner's reference count are
untouched; a heap element's read dups into the fresh owning reference the
read yields, exactly like `a[i]`). A byte view rides the bytes helpers,
whose header shape (len at +12, data pointer at +20, byte-indexed payload)
both carriers share — `Slice[byte]` views an `Array[byte]` or a `Bytes`
buffer identically. Writes need no `mut` (as with `a[i] = v`), and a
slice views LIVE memory: growth is transparent (accesses re-read the data
pointer each time — the view's own window is fixed at creation), and
mutation through another alias made before the slice is visible — the
documented mutable-collection aliasing law.

Refusals, family E0216 (the trio's third code): a slice return whose view
roots at anything but one of the returning function's PARAMETERS — the
phase-2 parameter law (module functions, inherent methods and overloads
return a view over a parameter, the caller's argument owning the region;
closures, fn values, trait requirements and impls keep the outright
refusal, and a temporary owner argument refuses at the call site, whose
region would die inside the call); as a closure capture or method-value
receiver (the env object may outlive the owner's scope); a `dyn Trait`
box; an `Array`/`Map`/`Set` element (a key is refused by the key law instead,
E0207, naming the view's own reason); an enum payload
(Option/Result included); a `Weak[T]` inner; a struct or tuple field (a
box; an `Array`/`Map`/`Set` element or key; an enum payload
(Option/Result included); a `Weak[T]` inner; a struct or tuple field (a
field lives as long as its containing object, which no one scope
protects); `Slice[T]` itself as a slice element (an `Array[Slice[T]]` is
already refused, so the type has no creator); the `pub fn` export /
`extern` boundary; literal construction; and the source-law, loop-rule and
outlives refusals above. The value-struct call sites speak for slices:
`refuseValueStructPlacement` dispatches a slice to the E0216 family, so
every carrier the two families share refuses once, in the view's own
voice. `Slice[T]` is spellable in annotation positions (parameters,
locals, deferred bindings) and inside generic bodies (`fn first[T](s:
Slice[T]) -> T` instantiates per use like any composite). Lowering adds
one optional IR field — `loadLocal borrow` for the owner word — and no
new shapes or runtime functions.

What changed after the first slice, and what waits: the range analysis
now keys on slice receivers too — a view's len word is a value-struct
member no alias can reach, so the counting-loop proof accepts it as a
bound and DELETES the inline check group for bare-counter, pre-step sites
(`for v in s` included), and the interval analysis runs on the same
terms: a condition-spelled `while i < s.len()` treats the len word as a
condition snapshot whose re-derivation the body walk protects (a view's
words can only change by a rebind, and every other instruction — calls
included, since a callee receives copies — is length-neutral for it), so
sites whose index interval stays inside `[0, len)` lose their check
groups under the same deletion fixpoint, and a loop whose every tracked
receiver is a view keeps the view's own body law (a heap law beside a
slice bound stays strict: a foreign call could reach the array). Still
waiting: the pre-sizing pass never meets a slice (it fills fresh arrays
by push), and the bulk fill/copy recognitions still refuse slice-store
loops (their flat-body law and receiver chase are keyed on collections,
not views, and a rewrite would need to materialize the view words the
loop splice removes; fill/copy over a slice window is named follow-up).
Outside a proven loop every slice access keeps its check, and the
explicit `*Unchecked` hatch is unchanged. SIMD windows over slices and
scope-end un-move are out of scope for 0.1.x too: named follow-ups, not
commitments.

### Inline enums: the two-layout law

*Landed 2026-12-20 (the data-layout trio's named follow-up; the compiler
suite's `inline-enums.test.ts` pins, the claimcheck `enum/` probes and
`docs/status.md`'s `## enum` section hold the laws below).*

An enum whose every payload is a non-heap type and whose widest variant's
flattened payload fits a tag word plus TWO payload words is represented
INLINE: the value is a group of plain wasm locals — member 0 is the variant
index (the plain tag word; a boxed enum's tag packs a type id, but a group
never lives on the heap, so it carries none), the payload words follow at
the alignment rule — copied by value, never allocated, never counted by the
RC pass, never seen by the disposal walk. The eligibility law is checked at
the declaration and re-stamped at every generic instantiation after all
units' types are known: every payload must answer `isHeap` false — scalars,
value structs and tuples, fixed arrays, other INLINE enums — `V128`
excepted (it stays out of every embedding), and the widest variant's flat
word count must be two or fewer. A payload-less enum qualifies trivially.
ONE heap payload anywhere — a `string`, a `Bytes`, a heap struct, a boxed
enum — keeps the whole enum on the boxed layout, byte-for-byte the bytes the
pre-inline compiler emitted (pinned: a fully boxed program's module is
byte-identical across the landing).

The member layout is one order the whole pipeline shares, exactly the value
struct's law: the group's wasm locals, the byte offsets when the enum
embeds inside a heap object, and the parameter/return ABI. Payload slots
are variant-independent — slot s begins after the widest per-slot span of
slots 0..s-1 — and each slot's declared WORD is the widest member any
variant puts at that position (an `Ok(i64)` beside an `Err(pair)` declares
its first payload word `i64`), so an i64 payload stays bit-exact next to a
narrower variant whose word reinterprets at the copy sites (float pairs
bit-reinterpret; integer pairs wrap and zero-extend, both bit-preserving
for the word itself).

Placements: locals (deferred initialization and `let mut` re-assignment
included), parameters and returns (the multi-value ABI carries an inline
enum as its tag plus payload words — a `find` answering `Option[i32]`
allocates nothing over 100 000 calls, the acceptance pin), and heap-struct
fields (the enum's members embed at the field's offset; a field read or
write carries exactly the RC traffic a scalar field has — none).
`match`, `if let`/`while let`, the `?` operator, the method surface
(`isSome`/`isNone`/`isOk`/`isErr`/`unwrap`/`unwrapOr`/`map`/`mapErr`/
`andThen` — Result keeps its no-`unwrap` law on both layouts) and the
`Show` printer follow BOTH layouts with identical answers; the std map and
string lookups gained flat inline flavors (`rho_map_get_o` and friends)
so a `Map[K, Option[V]]` read allocates nothing when `V` is a value type.

Refused, each naming the carrier and the boxing alternative in a pointed
E0223 diagnostic (the inline family's code): `Array`/`Map`/`Set` elements
and keys (collection slots are reference-sized words — the message spells
the `Array[BoxedOpt]`-over-`struct BoxedOpt { v: ... }` alternative), and
closure captures (the env object stores reference-sized slots — pass the
value as a parameter, or capture a holding struct). The `pub fn` export and
`extern` boundaries refuse an inline enum too (the host ABI carries single
values and heap pointers — the wasm multi-value results stop at the
internal call edge): hold the value in a plain struct to cross, or spell
the enum with a heap payload so it stays boxed. A boxed enum's payload
slots admit non-heap groups member-wise (the value-struct-payload law), so
`Option[P]` over a value-struct `P` embeds without a refusal. Out of scope
for 0.1.x, named follow-ups rather than commitments: inline collection
elements (the refusal's lifting), inline closure captures, and a multi-
value export ABI.

### Mutating methods: `mut self`

*Designed 2026-12-17; LANDED — everything in this section compiles and runs.
This section is the design the shipped implementation follows.*

A mut method is a method whose receiver binding is mutable, spelled
`fn bump(mut self)` — `mut` before the binding it relaxes, the one reading
of `mut` the grammar already has (`let mut`, §3). A method's receiver IS a
binding: every parameter, `self` included, is declared immutable by
`checkFnBody` (`checker.ts`), so before this shipped, `self.n = self.n + 1;`
failed with `cannot assign to field of immutable variable 'self'`, and
`mut self` declares that one binding mutable. The alternatives argue
themselves off. `self: mut` or a `mut Counter` type would invent
type-level mutability, which rho does not have: mutability is a binding
property (`checkAssignStmt` reads the binding's `mutable` flag, never a
type). `self: T` already means an ordinary parameter — only a bare `self`
gets the parser's `isSelf` flag (`parseParamList`, `parser.ts`), so
`fn grow(self: Counter)` is refused with `must take 'self' as its
first parameter`. `mut fn bump(self)` would mark the function rather than
the receiver — a concept rho has no other use for, and two trait-requirement
spellings where they need one. The call site adds no spelling:
`c.bump()` either way — mutability belongs to the method's declaration,
not the call. The formatter and the doc/LSP
signature printers carry the modifier in their declaration spellings
(`format.ts`, `doc.ts`'s `fnSignature`, the LSP's `formatFnSignature` — the
resolved hover prints `mut self: <Type>`).

The receiver law. Every ordinary (immutable) method receiver is an owned copy: the call
evaluates the receiver into a fresh argument temp (`lowerCall`'s method
branch, `lower.ts`), the RC pass turns that read into a retain, and the
callee owns the argument and drops it at frame end (`processFn` and
`collectFrameEndDrops`, `rc.ts`). A mut method keeps the ABI and changes
the contract: the callee receives a BORROWED view — no retain at the site,
no drop in the callee, the caller's binding keeping its ownership before
and after the call. This is the same borrowed-receiver law the runtime's
`_b` variants already implement for builtins (`BORROW_RECEIVER` and the
`borrowRecv` IR flag) — picked there by rc-insert's scan-proved elision
(`findBorrowTarget`), here unconditional, decided by the method's
declaration the way `extern` calls already decide `borrowArgs` at lowering
time. The borrow is recorded nowhere: the header's counts are untouched —
the callee's view is protected by the caller's live reference, which
cannot end while the callee runs (the same by-construction outlives
argument the slices design makes).

The place law: the receiver of a mut call must be a mutable place — a
`let mut` binding or a field chain over one (`c.bump()`, `p.inner.grow()`
with the root `let mut`); a field step borrows in place, the field slot
living at its layout-computed offset in the caller's allocation. Every
other shape is refused (below): call results and literals (`make().grow()`
— the temp's only reference dies at statement end, so the mutation would
be silently lost), immutable roots, and paths through index or
method-call steps (`arr.get(0).grow()` — an element read hands back a
fresh owned reference; borrowing it is the named follow-up). Aliasing and
the move law: a mut call moves nothing — the receiver binding stays fully
usable, as immutable calls leave it — and mutations through the
receiver are visible through every alias, the documented aliasing law user
structs already follow (a plain `let` takes a second owning reference; a
write through the `let mut` alias is visible through the immutable one).

The body law. Inside a mut method, `self` is a mutable, non-moveable
binding: field reads and writes work, a mut call on `self` or on a field
of `self` reborrows, and every other mention of `self` is a READ — the
borrowed slot is never consumed, so passing `self` to an immutable method
or returning `self` dups, handing the other party its own owning reference
(`return self` returns a fresh owner — the receiver object gains one more
alias). The two consuming spellings are refused: capturing `self` in
a closure (struct captures move — §3), and taking a method value of a mut
method (`let f = c.bump;` — a method value is a closure over a COPY of the
receiver, so the mutation would be lost; the `mval$` thunk loads that copy
from env+16).

RC discipline. What the balance checker must see: the receiver enters the
callee as a borrowed slot and leaves as it entered — zero drops in the
callee, zero retains at the site; the object's one drop stays at the
caller's scope end. The change is one rule in
`rc.ts`: `processFn` initializes borrowed parameters to their own slot
state instead of `"owned"`, `collectFrameEndDrops` skips them, and the
verifier treats a borrowed slot alive at exit as balanced (both its
diagnoses key on owned slots). A consuming use of a borrowed slot would
trip the `E0900`
internal tripwire; the body law's refusals are what keep it unreachable,
and the tripwire remains the compiler-bug backstop. Nothing else
moves: reads ride the existing load/dup pair, field writes ride
`storeField`/`dropField`, and the leak check (`__rho_live_objects`) counts
nothing new — a mut call performs two fewer RC operations than the
immutable form (no retain, no drop), the same accounting the `_b` variants
already bank.

Lowering. `let mut c = Counter { n: 0 }; c.bump();` compiles to the
literal's `allocStruct` (unchanged), `c` in one i32 local holding the
struct pointer, and `call $Counter__bump(c)` — the pointer as the first
wasm argument, no `rho_dup`, and nothing returned: the callee cannot
consume or drop the receiver, so the caller's allocation stays live
before, during and after the call.
Inside, `self.n = self.n + 1` is the ordinary field path — `i32.load` at
the field's `layoutStructFields` offset, `i32.add`, `i32.store` — the same
pair any `let mut` field write lowers to; the frame emits no `rho_drop`
for the parameter. The checker records the mut-ness on the resolved call
(the `methodCalls` map), and the lowerer marks the call `borrowRecv: true`
with the receiver argument read as a borrowed load. No new IR shapes
beyond extending that flag to user calls, no new runtime functions, no
signature change: `self` stays params[0], one i32 handle.

Refusals, family E0218 (allocated to the one-mutability-law family — the
next code after the constants landed: E0214 is the value-struct
refusal set, E0215 the fixed-array indexing family, E0216 the slice
laws family and E0217 the top-level-constant family; and since
fixed arrays landed, a fixed array of
value structs as a receiver is likewise outside, the same wording: the
borrowed-receiver convention rides the pointer ABI and an inline group
of scalars has no pointer):
a mut call whose receiver is not a mutable
place (the message names the law and the `let mut` fix); under the one
mutability law (the next section) the same refusal covers every write
through a binding — the builtin mutators and index writes take this voice
with the method named; a receiver path
through a non-field step (the message names the aliasing workaround,
`let mut it = arr.get(0); it.bump();` — the write lands in the object the
array still references); `mut self` in a trait impl (trait requirements
cannot spell receiver mutability in the first slice, and the dyn path's
by-value payload forwarding has no borrowed slot); `mut self` on an
operator-trait method (the operator laws pin by-value `self`); a mut
method on an enum (no payload-write surface — no payload store exists in
the IR — until payload mutation is its own design); a mut method on a
value struct (the
borrowed-pointer convention has no representation for an inline group of
scalars; field-wise in/out expansion is the named follow-up); a method
value of a mut method; a closure capture of `self` in a mut body; and a
mut call on a bare type parameter (a bound cannot require it — the
static-dispatch law needs the bound to provide the method). Each
diagnostic names its carrier and the workaround, in the §5 message style,
one per site with no cascades — a refused declaration is not registered,
so a call site cannot reach the signature the checker refused.

Out of scope for 0.1.x, named follow-ups: trait
requirements and `dyn Trait` dispatch with mut receivers; mut methods
reachable through trait bounds (generic static dispatch); mut methods on
value structs; borrowed element reads (index-step receiver paths); a
general borrow surface over user types (mut self is the ONE borrowed slot
this design adds — no `&`-style immutable borrows are designed); and the
method-value form of mut methods. §3's method-value sentence "`self` is an
immutable binding, so a method never mutates its receiver" carries its
exception since this landed.

The open questions the design left, answered as
shipped: the IR spelling of the borrowed parameter is a flag on `IrLocal`
(`borrowedRecv`, on the receiver parameter only) and the slot state the
verifier sees is `"borrowed"`; rc-insert's borrow-elision scan did NOT learn
the immutable calls a mut body makes on its own receiver (`self.report()`
still retains and drops — correct, and the `findBorrowTarget`-style rewrite
for user calls is the named follow-up); the doc and LSP signature spellings
carry the modifier (`rho doc` lists `mut self`, the LSP's resolved branch
prints `mut self: <Type>`, the written-declaration mirror prints `mut self`);
and the formatter's wrap behavior reuses `paramText`, so a wrapped parameter
list prints `mut self,` as the first line, modifier included.

### The one mutability law

*Landed 2026-12-20; breaking — the migration flipped every declaration the
mutators reach, and the `mut self` receiver law above is one case of this
one law.*

Mutability is a property of the BINDING, and every write through a binding
requires a mutable root. The write surface: a field write (`p.x = v`),
a builtin mutator call (`push`, `pop`, `set`, `setUnchecked`, `insert`,
`removeAt`, `clear`, `truncate` on an `Array`; `push`, `set`,
`setUnchecked` on `Bytes`; `set`, `remove` on a `Map`; `add`, `remove` on
a `Set`; `setUnchecked` on a `Slice`; the SIMD window stores
`storeF32x4`/`storeI32x4` and their `*Unchecked` twins), an index write
(`a[i] = v` and its compound forms, over an `Array`, `Bytes`, a fixed
array or a slice), and a `mut self` call (`c.bump()`). Each refuses with
E0218 when the receiver's root binding is a `let`, in the mut-self voice
with the method named: `receiver of a mut call must be a mutable place:
'xs' is immutable, and 'push' writes through the caller's object — change
its declaration to 'let mut xs'`. A write through a fresh temporary the
value would die in (`Array.new().push(v)`) refuses the same way with the
bind-first fix. Field writes through a `let` root were already the
assignment law's refusal; the builtin mutators and index writes joined
them so "immutable by default" is true for collections the way it has
always been true for structs. Before this landed, `let xs = Array.new();
xs.push(1)` compiled — the one place the law did not reach.

Readers stay free on `let`: `get`, `getUnchecked`, `len`, `has`, `keys()`,
`values()`, `getOr`, `contains`, `indexOf`, `first`/`last`, `chars()`, the
snapshot and slice reads — iteration included, because `for (k, v) in m`
snapshots the table at loop entry, so iterating a `let` map is a read, not
a write.

A parameter is a binding like any other, and so is a `for` element
binding: a body that writes through one declares it mutable — `fn fill(mut
xs: Array[T])` on a declaration, `fn(mut m: Map[K, V]) -> unit` as a
closure parameter, `for mut r in rows` in a loop header (the optional
index binding of the `for i, v in items` form stays an immutable counter
either way). The caller owes nothing: a `let` binding may be handed to a
`mut` parameter, because arrays are references — the callee's write is
visible to the caller, which is exactly what the parameter's own `mut`
spells. A receiver through an index step (`grid[i].push(v)`) takes its
root binding's mutability — a builtin mutator takes the receiver by value
and writes through the shared object, so the write is real wherever the
object lives (the borrowed `mut self` receiver cannot ride an index step;
that refusal above is unchanged). Each refusal names its binding and its
fix — `let mut x` for a declaration, `mut xs: T` on the header, `for mut
x` in the loop header — and `rho lint --fix` (planned, item 43) rewrites
the declaration line.

## 3. Statements, expressions and patterns

- Declarations: `let`, `let mut`, and assignment with `=`, `+=`, `-=`, `*=`, `/=`, `%=`,
  `&=`, `|=`, `^=`, `<<=` and `>>=`. In statement position the postfix grammar stops at
  a block-like statement: after an `if`, a `match`, a block or a closure statement, a
  leading `(` or `[` begins a fresh statement — never a call or index glued onto the
  statement's value (a call or index that means the block's value is spelled through a
  binding); in expression position nothing changes (`let v = (if c { a } else { b })[0];`
  still indexes the if's value).
- Deferred initialization: `let x: T;` declares a binding without a value — the type
  annotation is required (there is nothing to infer from), and only a simple named
  binding defers (a destructuring pattern is rejected with the one-binding rule named).
  The first plain assignment `x = v;` initializes it: exactly one on a non-`mut`
  binding (a second is the ordinary immutable-assignment error), any number on a
  `let mut` one. Every read before that assignment is a compile error on ALL paths —
  the standard conservative definite-assignment rules: an assignment in one `if` branch
  leaves the binding unassigned at the join unless BOTH branches assign it (a branch
  that always returns, breaks or continues contributes nothing to the join), an
  assignment inside a `while`, `loop` or `for` body is never
  definite at the loop's exit, and a compound assignment (`x += 1`) is a read, not an
  initialization. Capturing the binding in a closure before its assignment is the same
  use error. A null slot therefore never flows into a reference-counted path; the
  scope-exit release handles the never-assigned case soundly (an unassigned slot holds
  null, and dropping null is a no-op).
- Redeclaring a name in the same scope shadows the earlier binding from that point on,
  and the new binding's initializer is still evaluated in the old scope: `let x = 1;
  let x = x + 1;` binds `2`, and a closure written in the initializer captures the
  shadowed binding.
- Control flow: `if`, `else if`, `else`; `if let` and `while let` over patterns
  (below); `while`, `loop` (below), `break`, `continue`; `return`; and `for` — with
  optional loop labels naming a `while`, a `while let`, a `loop` or a `for` so
  `break` and `continue` can target an outer loop (below):
  - `for x in a..b` iterates the exclusive range, `for x in a..=b` the inclusive one.
    Range bounds here are integer-typed (`i32`, `i64`, `byte`) — the `char`
    ranges of §match exist only in patterns. Both bounds are evaluated exactly once
    before the loop runs, and an inclusive range
    is exact at the top of `i64` — `for i in 9_223_372_036_854_775_805i64..=9_223_372_036_854_775_807i64`
    runs three times instead of wrapping forever.
  - `for x in array` iterates an `Array[T]`.
  - `for x in set` iterates a `Set[T]` live: the loop walks the table's own slots —
    no snapshot array — and binds each live element once. The table may not be
    mutated while a loop iterates it: every `add` of a new element and every removal
    of a present one bumps the table's modification counter, and the loop's
    per-iteration check traps with the kind-11 record ("map changed during
    iteration", the fail-fast rule Java's iterators follow) naming the loop, not
    guessing at a half-updated table. A no-op `add` (the element is already held),
    a removal of an absent element and every read change nothing and never trip
    the walk; the visit order is the hash table's slot order and therefore
    unspecified.
  - `for c in string` iterates the string's Unicode scalar values, decoded IN PLACE:
    one cursor rides the byte offsets and each iteration decodes one scalar under the
    same law `chars()` applies — a byte that cannot join a well-formed UTF-8 sequence
    yields one U+FFFD and consumes exactly one byte. Nothing is materialized: a
    string loop allocates nothing, however long the string.
  - `for b in bytes` iterates `Bytes`, yielding a `byte` per element. The element count
    is read once at loop entry, like for arrays; the loop variable is a fresh `byte`.
  - `for (k, v) in map` iterates a `Map[K, V]` live: the loop walks the table's own
    slots and binds `k` and `v` straight from the entry — no snapshot array, no fresh
    pair objects, so the flat form allocates nothing. The modification rule above
    applies: any `set` (an overwrite included), an `add` of a new element or a
    removal of a present key on the same table trips the loop's check and traps
    (kind 11); `keys()`/`values()` remain snapshots, so a loop over them can mutate
    the map like any array loop. The visit order is the hash table's slot order and
    therefore unspecified — the same order `keys()` and `values()` have.
    Without destructuring, `for kv in map` binds the whole pair — a heap tuple, so
    each iteration allocates exactly the one pair the binding owns — and `kv.0` /
    `kv.1` read the key and value. The pattern may nest and use `_`:
    `for (k, (a, _)) in m` (the nested form binds the pair per iteration too).
  - `for i, v in items` binds the element's position alongside the element: `i` is a
    fresh immutable `i32`, counting iterations from 0 — the yielded-element ordinal for
    a `Map` or a `Set` (slot indexes skip dead slots; positions do not), character
    positions for a `string`, byte positions
    for `Bytes` (a `continue` moves to the next position with the index). The index form
    works over collection iterables only; on a range it is
    an error, because the range's counter already is the loop variable. The index and
    the element may be `_`, and the index composes with pair destructuring:
    `for i, (k, v) in m`, or `for _, (k, v) in m` when only the pair is wanted.
  - `for a, b in xs, ys` is the zip form: two sequences iterated position-wise, to
    the shorter side. The comma after the first sequence is what separates it from
    the index form above — with two sequences the header's two names are the two
    element bindings, one per sequence (no index is bound). Both collection
    expressions evaluate once, in order, at loop entry, and each side keeps its own
    single-sequence law: an `Array` or `Bytes` side reads its entry length, a `Map`
    or `Set` side walks the live table with the fail-fast modification rule above
    (a dead slot skips that side alone, so the pair the body sees is always both
    sides' next yielded element), a string side decodes in place. Ranges and fixed
    arrays do not zip — a range's counter is its own loop variable and a fixed
    array's `for` unrolls element-wise — and a third sequence is refused: walk it
    in a nested loop or through std/iter. The one `mut`
    (`for mut a, b in xs, ys`) relaxes both element bindings.
  - The loop variable is a fresh immutable binding per iteration. The
    header may relax it: `for mut x in xs` (and `for mut (k, v) in m`)
    declares the element bindings mutable, so the body may write through
    them under the one mutability law (§2) — `for mut r in rows {
    r.set(0, v); }`. The optional index binding (`for i, v in items`)
    stays an immutable counter either way.
- Loop labels: a plain identifier and a colon before `while`, `loop` or `for`
  (`outer: while ...`, `outer: loop { ... }`, `outer: for x in ...`) names the loop,
  and `break outer;` / `continue outer;` then target it instead of the innermost one —
  `continue` restarts the labeled loop, `break` leaves it, both from any depth of loops
  nested inside. Labels have no sigil (no lifetime quotes); an identifier before `:`
  not followed by `while`, `loop` or `for` is a syntax error naming the rule; a label must
  resolve to a loop currently enclosing the `break`/`continue` (the diagnostic shows
  the `label: while ...` spelling); and a label must be unique among the loops
  enclosing it — two sibling loops may share a name, a same-named loop nested inside
  another is rejected. Labels never reach across a closure boundary: a closure body
  starts with an empty label stack. A lone identifier between `break` and the
  semicolon is a label when an enclosing loop carries it (`break outer;`), and
  otherwise the value the break hands out (`break found;`) — a labeled break never
  carries a value.
- Destructuring: `let (a, b) = t;` binds the elements of a tuple value positionally.
  Patterns nest (`let (a, (b, c)) = t;`), every element is a name or `_`, all bindings
  are immutable (`let mut (a, b) = ...` is rejected), the arity must match the tuple's
  exactly, and the initializer is evaluated once before any name is bound. An optional
  annotation types the whole tuple (`let (a, b): (i64, f64) = (1, 2);`) and its element
  types guide literal inference.
- Expressions: calls, field access, method calls, `if` and block expressions, and `match`.

### `loop`

`loop { BODY }` is the loop with no condition, and — unlike `while` — an expression
like `if` and `match`: it reads in initializer, argument and tail positions, and
statement position is the ordinary expression statement (the value is discarded). It
runs `BODY` from one pass to the next, and the only ways out are `break`, `return`, a
trap — or nothing, which is the point. It takes a label exactly like `while` and
`for` (`outer: loop { ... }`), and `break`/`continue` resolve through the same label
machinery. A labeled break never carries a value: `break outer;` exits contributing
unit, so a value hands out of the innermost `loop` only.

The **break value** is the loop expression's own law: every `break EXPR;` targeting
the loop hands `EXPR` out, every bare `break;` contributes unit, and all exits must
agree — the loop's value is the join of its break exits, unified against the first
contribution (two different exit types are one error naming the law).
`let found = loop { ... break x; ... };` is the shape. A break with a value inside a
`while` or a `for` is refused — only a `loop` hands a value out.

When no break targets the loop, its value is never observed: the expression answers
the expected type (unit where there is none), the same never-observed law the other
diverging forms use. This is also what makes **divergence typing** exact: the
checker PROVES a loop diverges when no `break` targets it — every `break` in the
body belongs to an inner loop — and treats it like a `return` for everything
downstream: the statements after it in the same block are unreachable, and a
function or closure whose body ends in such a loop owes no tail return, exactly as
if it ended in a `return`. No `never` type is materialized; the enclosing block
types as its expected type through the same rule the other diverging forms use.
Closures are excluded from the scan, because a closure's `break` targets the
closure's own loops, never an enclosing one.

The lowering is the ordinary `while` shape with a constant-true condition — the
break value rides a loop-result local (the break site stores, the loop's join reads
after the `while`), so no new IR, runtime function or RC shape exists — and the
formatter prints `loop`, its label and its break values back.

### Operators and precedence

Loosest binds lowest; each row binds tighter than the one above it:

| Level | Operators |
| --- | --- |
| 1 | `\|\|` |
| 2 | `&&` |
| 3 | `==`, `!=` |
| 4 | `<`, `<=`, `>`, `>=` |
| 5 | `\|` |
| 6 | `^` |
| 7 | `&` |
| 8 | `<<`, `>>` |
| 9 | `+`, `-` |
| 10 | `*`, `/`, `%` |

Prefix `!` and unary `-` sit above all of them. The postfix cast `expr as Type` binds
tighter than every operator, including unary minus: `-1e21 as i32` is
`-(1e21 as i32)`, not `(-1e21) as i32`. `&&` and `||` short-circuit. Integer division and
remainder truncate toward zero (`-7 / 2` is `-3`, `-7 % 2` is `-1`); a division or modulo
by zero traps at run time.

- `==` and `!=` compare two values of the same comparable type: the numeric types
  (one width after the widening — a `byte` count meets an `i32` index as `i32`),
  `byte`, `char`, `bool` and `string`; a user struct or enum with an
  `impl Eq` (below); tuples whose every element type supports it — element-wise,
  recursing through nested tuples, with string elements compared by content; and
  the builtin structural collections under the same element law — `Array[T]`,
  `[T; N]`, `Bytes` and `Slice[T]` (below). `unit`, function values and the remaining aggregates
  (`Option`, maps, sets, and structs/enums without an `Eq` impl) cannot be compared.
  Array equality is element-wise after a length gate (unequal lengths answer false
  without touching an element), recursing through nested arrays and tuples;
  `[T; N]` compares member-wise (no loop: the length is part of the type); `Bytes`
  compares bytewise; a `Slice[T]` compares the two windows under the slices
  section's own law (a length gate, then the element walk through each view's own
  bounds check). An element type that itself does not support `==` — a struct
  or enum, even one with an `impl Eq` — refuses at compile time with the tuple
  wording's own message: element comparisons inside a synthesized comparison are
  not wired for user impls, the tuple law's boundary, mirrored for the collections.
- `<` and friends need two numeric values of one width (the widening above makes
  `byte < i32` and `i32 < i64` well-formed), two `char`s, two `Bytes`
  buffers, or two values of a user struct/enum with an `impl Cmp` (below) — the user-type
  operator compares the impl method's i32 result against zero. On `Bytes` the comparison
  is the builtin lexicographic byte order: the first differing byte decides by its
  unsigned value, and a prefix tie orders the shorter buffer first — the standard
  byte-string order, the content law `==` spells bytewise. `Array[T]`, `[T; N]`,
  `Slice[T]` and tuples cannot be ordered; spell out the element comparison you
  need.
- `+` concatenates two strings as well as adding numbers; `"a" + 1` is an error that
  points at interpolation instead.
- `&`, `|`, `^`, `<<`, `>>` work on `i32`, `i64` and `byte`. `>>` is arithmetic on
  `i32`/`i64` (sign-extending) and logical on `byte` (zero-filling). The bitwise three
  (`&`, `|`, `^`) take one type on both sides — the widening does not apply to them,
  and the mismatch error says to cast. A shift widens its LEFT operand when the count
  is wider than it (`byte << i32` is an `i32` shift, `i32 << i64` an `i64` shift);
  the count itself never widens, so it may be any integer type regardless of the left
  operand, and an integer literal count keeps its own `i32` even next to an `i64`
  left operand.

### Operator overloading

Thirteen operator traits are predefined by the compiler — `Add`, `Sub`, `Mul`, `Div`,
`Rem` (binary arithmetic), `Neg` (unary minus), `BitAnd`, `BitOr`, `BitXor`, `Shl`,
`Shr` (bitwise and shifts), `Eq` (`==`/`!=`) and `Cmp` (`<`, `<=`, `>`, `>=`) — so an
impl needs no trait declaration:

```rho
impl Add for Vec2 {
  fn add(self, other: Vec2) -> Vec2 { ... }
}
```

- The laws, one per trait: `+` → `add`, `-` → `sub`, `*` → `mul`, `/` → `div`, `%` →
  `rem`, unary `-` → `neg` (one parameter), `&` → `bitand`, `|` → `bitor`, `^` →
  `bxor`, `<<` → `shl`, `>>` → `shr`, and both `==` and `!=` → `eq` (returning `bool`;
  `!=` is the negation of the same method). Each binary method takes the left operand as
  `self` and the right operand as its second parameter, and returns the type (`Self` in
  the trait's declaration, `bool` for `Eq`).
- `Cmp` provides all four ordering operators from one method, `cmp(self, other: T) ->
  i32`, Rust-shaped: the method returns a negative value when `self` orders before
  `other`, zero when they tie, and a positive value when it orders after. A `-1/0/1`
  discipline is recommended but not enforced — the operators compare only the sign, so
  `self.tenths - other.tenths` is a valid `cmp`. `a < b` is `a.cmp(b) < 0`, and the
  other three operators compare against `0` the same way — the
  expression's type is `bool`, and only these four operators route through `Cmp`
  (`==`/`!=` stay on `Eq`). Tuples are equality-only: ordering on a tuple stays
  rejected, and ordering a named struct is what an `impl Cmp` is for.
- The traits cannot be re-declared (`trait Add` is a duplicate-definition error), an
  impl must supply the trait's method with the trait's shape (the ordinary trait
  completeness checks), and an inherent method of the same name does not satisfy the
  operator — the trait is the contract.
- Dispatch is compile-time and monomorphized, exactly like a trait-method call: the
  operator expression lowers to a direct call of the impl's mangled method. It applies
  to user structs and enums, including generic trait impls (`impl Add for Box[T]`)
  materialized per instantiation, and operators inside a generic body are re-checked
  per instantiation, so a `T: Add` bound admits `a + b` on the parameter (and `T: Cmp`
  admits `a < b`). Primitive types keep their built-in operators: an operator-trait
  impl targeting a primitive is rejected, so nothing can shadow the built-ins.
- Compound assignment rides the same traits: when the place's type has the matching
  impl, `x += y`, `x -= y`, `x *= y`, `x /= y`, `x %= y`, `x &= y`, `x |= y`, `x ^= y`,
  `x <<= y` and `x >>= y` lower to the binary operator's impl call with the result
  assigned back — the same law as `x = x + y` (the old value drops, the new binds) and
  the same mutability law as plain assignment (`x` must be `let mut`, a struct field's
  root must be, and the impl method takes `self` by value). This holds for a plain
  local, a struct field (`h.acc += v`) and a captured `let mut` (the write goes through
  the shared cell). Primitives and strings keep their builtin fast paths: numeric
  compound assignment stays a machine op, and string `+=` keeps its in-place fold —
  a trait impl can never shadow them. A user type without the impl gets a pointed
  diagnostic (`type 'V' has no impl of 'Add'; 'x += y' needs one`), as does an
  ordering operator on a type without `impl Cmp`.

### Casts: `expr as Type`

Allowed pairs, with what they do:

| From \ To | `i32` | `i64` | `f32` | `f64` | `byte` | `char` | `string` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `i32` | identity | sign-extend | convert | convert | low 8 bits | rejected | rejected |
| `i64` | low 32 bits | identity | convert | convert | low 8 bits | rejected | rejected |
| `f32` | truncate, saturate | truncate, saturate | identity | promote | truncate, clamp 0..255 | rejected | rejected |
| `f64` | truncate, saturate | truncate, saturate | demote | identity | truncate, clamp 0..255 | rejected | rejected |
| `byte` | zero-extend | zero-extend | rejected | rejected | identity | Latin-1 code point | rejected |
| `char` | scalar value | rejected | rejected | rejected | low 8 bits | identity | UTF-8 of the scalar |

The one heap-answer cast is `char -> string`: `'x' as string` is a fresh
one-character string holding the scalar's UTF-8 encoding — the same bytes the
`print`/interpolation char formatter produces (`"xé😀"` from three casts), built
by the very helper that formatter calls. It is the string-ification the
interpolation `"${c}"` spelled, without the wrapper; every other string cast
stays rejected.

"Truncate, saturate" means the float is cut toward zero and clamped at the target's
bounds instead of wrapping: `3.9 as i32` is `3`, `1.5e20 as i32` is `2147483647`, and
NaN becomes `0`. Float-to-byte saturates first and then clamps, so `300.9 as byte` is
`255`, never a wrapped `44`. Every other pair — including anything that is not a numeric
type, `byte` or `char` on either side, and function types — is rejected by the checker.

### `match`

- Patterns: wildcard `_`, bindings, literals (integer, float, char, string, bool), enum
  variants (payloads may nest any pattern), struct patterns `Point { x, y: py }` (fields
  bind by name, in any order; a pattern may carry one `..` rest, in any position, which
  absorbs the unlisted fields without binding them — `Point { x, .. }` and the bare
  `Point { .. }` are both allowed, while `.. name` is rejected because a rest cannot
  bind; a pattern without `..` must list every field exactly once), tuple patterns
  `(a, b)` (at least two elements, matched element-wise; any pattern nests, so
  `(0, (x, _))` is fine and a one-element parenthesized pattern is just that pattern),
  range patterns
  `a..b` and `a..=b` (only over `i32`, `i64`, `byte` and `char`), at-bindings
  `pat @ sub` and slice patterns `[a, b, ..rest]` (both detailed below), and
  or-patterns
  `p1 | p2` (alternatives tried left to right; every alternative must bind the same
  name set with the same types, and the body runs once against the alternative that
  matched). An arm may carry a guard, `pat if cond => body`: `cond` is a bool
  expression over the arm's bindings, evaluated only after the pattern matches; when
  it is false the arm falls through to the next one.
- At-bindings: `pat @ sub` binds the whole matched value to `pat` while `sub` tests
  it — `Opt.Some(v @ 1..=9)` binds `v` only when the payload sits inside `1..=9`
  (outside it the arm falls through exactly as if the range were the whole pattern),
  and `w @ [a, ..rest]` binds the whole collection beside the pieces its slice
  sub-pattern names. The sub-pattern is any pattern — a literal (`s @ "hi"`), a
  range, a nested variant (`inner @ Inner.V(v @ 1..=5)`), a slice pattern — and the
  sub-pattern's own bindings join the arm beside the at-binding's name; at the top
  level `whole @ Opt.Some(v)` binds the scrutinee itself beside the variant test.
  Coverage is the sub-pattern's alone — a binding never constrains — so an at-binding
  counts toward exhaustiveness exactly when its sub-pattern does, and an irrefutable
  one (`x @ (a, b)`) is rejected in `if let`/`while let` with the same "bind with
  'let' instead" rule. Or-patterns share the at-binding's name across alternatives
  like any binding: `Opt.Some(x @ 1) | Opt.Some(x @ 3)` binds `x` once and runs the
  body once against the alternative that matched.
- Slice patterns: `[a, b]`, `[a, b, ..rest]` and the bare `[..]` match `Array[T]`,
  `Slice[T]` and fixed arrays, each element position a pattern of the element type
  (at-bindings included, so `[x @ 1, y]` checks the head while binding both). The
  `..rest` absorbs the remaining elements and binds them as a `Slice[T]` view —
  re-based over the scrutinee's own window for a `Slice[T]` scrutinee — and the bare
  `..` absorbs without binding. Over the dynamic shapes the length is a run-time
  question: exactly the prefix's length without a rest, at least it with one — an
  arm whose length question fails falls through to the next arm, so a wrong-length
  slice pattern never traps, and `[]`, `[a]`, `[a, b]` answer one length each.
  Coverage stays conservative: no slice pattern proves coverage over
  `Array[T]`/`Slice[T]`, so a set of exact-length arms still needs a catch-all. Over
  a fixed array the length is static: an exact-length pattern reads member-wise with
  no run-time check and covers like a struct pattern's field column — exhaustive on
  its own, and irrefutable, so `if let`/`while let` reject it — a wrong element
  count is a compile error, and a bound rest is refused (`..` over a fixed array can
  only absorb, never view).
- The scrutinee evaluates exactly once, before any arm runs: the arms test the value
  it produced and never re-run the expression (a side-effecting scrutinee call is the
  count the `evalorder/match-scrutinee-once` probe pins).
- Diverging arm bodies: an arm whose body is a bare `return` needs no braces —
  `0 => return -1,` is the arm the explicit `_ => { return -1; }` block arm spells.
  An arm that provably diverges (`return`, `break` or `continue` — in the shorthand
  or the block spelling, or inside an `if`/`match` whose every branch does)
  contributes no value type to the match: the arm's value is never observed, so an
  early-exit arm rides beside value-carrying arms without forcing them (the same
  never-observed law an always-returning `if` branch follows in an `if`/`else`).
  Exhaustiveness, coverage and the unreachable-arm rules are unchanged.
- Bare `None` yields to its siblings: an arm value written bare `None` — and the same
  shape in an `if` branch beside one that names `Some` — takes the payload type the
  sibling arms or branches fix, so `Some(v) => Some(v), None => None` is one
  `Option[R]` match, not a fight with a default. The `Option[i32]` default applies
  only where nothing constrains the payload: a standalone `let` with no annotation,
  or arms that are all bare. An argument expectation constrains it the way any
  literal re-infers under its parameter.
- Exhaustiveness: the arms must cover every value, or the checker reports an error.
  Wildcards and bindings cover everything; a struct pattern covers its type when every
  field it names covers — a `..` rest imposes no constraint on the unlisted fields, so
  it never prevents coverage; an or-pattern covers when its alternatives cover jointly (over
  an enum, the union of the variants its alternatives fully cover); variant arms are
  counted conservatively per top-level variant — nested literals and ranges only
  partially cover a variant, so after `Node.Pair(Some(a), Some(b))` a plain
  `Node.Pair(_, _)` (or a catch-all) is still required. Guards, range patterns and
  float literals never count toward exhaustiveness: a guarded arm may fall through, a
  range covers a slice of values, and a float match always needs a catch-all (NaN
  matches no literal pattern). When guards are the only thing keeping a match
  incomplete, the diagnostic says "guarded arms do not count toward exhaustiveness".
  An arm no value can reach warns "unreachable match arm"; guarded arms are never
  reported unreachable and never make later arms unreachable.
- On `i32`, `i64`, `byte`, `char`, `string`, `bool` and the float types: arms compare
  literals (float literals only against float scrutinees), and a catch-all `_` is
  required except for `bool`, where matching both `true` and `false` is enough.

### `if let` and `while let`

- `if let PATTERN = EXPR { ... } else { ... }` is the two-arm `match` spelled flat:
  a match runs the then-branch with the pattern's bindings in scope, a non-match
  takes the else. The pattern grammar, the binding rules and the lowering are the
  match's own — every pattern shape (variants, tuples, structs, literals, ranges,
  or-patterns) works, and the construct is an expression over the branch values
  with the same branch-type law a plain `if` has. The `else` may be a block, an
  `else if`, or another `else if let`, so the familiar flat chain spells over
  heterogeneous tests.
- The pattern must be **refutable**: a pattern the coverage analysis proves
  matches every value of the scrutinee's type — a wildcard or binding, a struct
  pattern with all fields total, `true | false`, an or-pattern whose alternatives
  jointly cover an enum — is rejected with the honest spelling named (`bind with
  'let' instead`; the same single-arm coverage machinery the match
  exhaustiveness rule runs decides). Without an `else` the construct is unit,
  under the same branch-value laws a plain `if` without `else` has.
- The pattern's bindings live in the then-branch only; the else never sees them.
  The matched expression runs before any binding exists, so a binding it names
  cannot shadow into the pattern.
- `while let PATTERN = EXPR { ... }` re-evaluates the expression at the top of
  every pass: a match runs the body with fresh bindings, a non-match ends the
  loop — the non-match is the loop's normal exit, no `break` required. The same
  refutability law holds (an irrefutable pattern could never end the loop, and
  `while true` is the honest spelling), labels apply exactly as on a plain
  `while` (`outer: while let ...`, `break outer;` / `continue outer;` from any
  depth), and the definite-assignment rules are the loop's own (assignments
  inside the body are never definite at the exit).
- Both forms lower through the ordinary match machinery — no new runtime shape —
  and the formatter prints them back (`rho fmt`), so `rho fmt` output re-parses
  to the same tree.

### Closures and function values

- A closure is `fn(x: i32) -> i32 { ... }` — an anonymous function expression, with the
  return type always written, `-> unit` included.
- The light form `fn(a, b) => expr` spells bare parameter names and a single
  expression body, and takes every type from the expected fn type at the site: an
  argument in a fn-typed parameter's position, an annotated `let`, a return
  position. The parameter types and the return type are the expectation's — the
  body checks against the expected return, arity must match exactly, and the
  form lowers to exactly the closure the fully annotated spelling names (same
  captures, same call convention, so the two spellings are interchangeable).
  The expectation reaches the form wherever the checker can name the fn type:
  at a generic call site the declared fn parameter's scheme is the expectation
  with the call's bindings substituted (`iter.map([1, 2, 3], fn(x) => x * 2)`
  reads `(T) -> U` as `(i32) -> ?` — the array pins T, and the closure's body
  is what binds U), and the builtin enum methods hand the parameter type
  straight over (`parseI32(s).mapErr(fn(e) => "bad")` infers `e: ParseErr`,
  with the closure's return completing the answer's `Result[i32, string]`).
  Where no fn type is known — or a fn parameter's type mentions a type
  parameter no argument of the call binds — the compiler refuses with a pointed
  wall — "annotate the parameter's fn type (no inference for untyped closures
  yet)" — and never guesses: there is no unannotated-position inference in
  this slice. Written parameter annotations are refused too (the expected fn
  type is the one spelling the form takes), and the formatter prints the light
  form canonically. Hover in the language server spells the inference result
  on the closure's `fn` keyword — the only place the parameter types are
  written down at all.
- Function types `(A, B) -> R` and `() -> R` appear wherever a type appears: parameter
  and return annotations, struct fields, enum payloads, `Array`/`Map`/`Set` element
  types.
- Variants are functions: a single-payload enum variant spelled where the fn type
  `(P) -> Enum` is expected IS the constructor — `E2.A` fills a `(i32) -> E2`
  parameter exactly as `E2.A(v)` would build the value, compiling to the same
  zero-capture closure shape a bare fn name compiles to (a hoisted body that
  allocates the variant around its one argument; the built-in generics ride the
  same law, so `Result.Err` names `(E) -> Result[T, E]` under an expectation that
  pins the type arguments). Zero-payload variants keep their ordinary value
  spelling; a multi-payload variant in value position refuses with the pointed
  call-it-like-a-function diagnostic, as does any expectation that does not match
  the payload exactly (arity, payload type, or return enum).
- Captures are by value, taken when the closure is built: value types are copied,
  `string`/`Array`/`Map`/`Set`/closures take a second owning reference to the same
  value (both bindings stay usable; for the mutable collections the two names alias
  one table, so a `push`/`set` through either is visible to both), and
  `struct`/`enum` values are moved — using the original afterwards is a compile error.
- Writes to a captured variable are rejected: captures are immutable copies. A `let`
  cannot be written through a capture, and inside the closure an assignment to a
  captured name is an error.
- Mutable captures: a `let mut` variable captured by any closure is boxed into a heap
  cell at its declaration. The enclosing function and every capturing closure read and
  write the variable through that cell, so they all observe each other's writes, and
  assignment through the capture is allowed. The cell lives as long as any party holds
  a reference to it; a declaration inside a loop body allocates a fresh cell per
  iteration, so each iteration's closures see only their own cell.
- A method value (`h.op` without calling it) is a function value `(args) -> R` over a
  by-value copy of the receiver, taken at the moment the method value is created: a
  method value is a closure over a copy of the receiver (`self` is an immutable
  binding, so a method never mutates its receiver — the one exception is a mut
  method, whose method-value form is refused outright: a closure over a copy would
  lose the mutation, see §2). Heap receivers (`string`,
  `struct`, `enum`, ...) move into the method value — using the original binding
  afterwards is the usual moved-value compile error; value receivers are copied and
  stay usable. Built-in collection methods (`push`, `get`, ...) are not first-class
  and must be called.
- Closures escape freely; reference counting keeps the captures — and the mutable
  cells — alive as long as any closure does, and everything is released when the last
  reference drops.

### Generics

- `struct Pair[T]`, `enum Tree[T]` (recursion included) and `fn id[T](x: T) -> T` are
  written by the programmer; `impl Pair[T] { ... }` defines generic inherent methods.
- Type arguments are inferred — from call arguments or annotations — and may be
  pinned explicitly at a call site: a named callee (`f`, `mod.f`, an enum's variant
  constructor, or the builtin constructor sugar) may carry a `[T, U]` list before the
  call's `(` — `id[i32](5)`, `deque.new[i32](0)`, `Map.new[string, i32]()`,
  `Result.Err[i32, string](e)`, `Tree.Leaf[i32]()`. The list maps positionally onto
  the callee's type parameters and may be a prefix of them: every written argument is
  fixed (an argument that infers something else is refused, naming the pin), the tail
  keeps inferring from the call arguments, and the caller's expectation still never
  binds anything. This is what unlocks zero-sample constructors — a `fn new[T]() ->
  Deque[T]` needs the list to say `T`, because no argument carries it
  (`deque.new[i32]()`, `Map.new[K, V]()`). A list that does not spell types (or is
  not followed by `(`) stays an index/slice postfix; the checker refuses the list on
  every callee it cannot mean (E0220: a non-generic function, an overload set, a
  method, a concrete enum's variant, a plain value — with the spelling that works).
  Struct literals spell them out (`Pair[i32] { ... }`) as before.
- A type parameter that no parameter type mentions is legal since the list exists
  (no argument could infer it, so every call site must pass it explicitly); any use
  that leaves one uninferred is refused at the call site, naming the valve.
- Each instantiation is a separate monomorphic copy, type-checked when first needed —
  a method body that only works for numbers is not checked until it is called with
  numbers. A generic function that is never called is not checked at all.
- Monomorphic self-recursion compiles (the same `T` is the same instance); calling it
  without a base case traps at run time once the charged stack passes the build's
  budget — rho's own check, not the engine's (the budget below).
  Recursion that keeps
  instantiating new types is stopped by the checker at depth 64 with an error naming
  the type.

### Function overloads

- Several `fn` declarations sharing a name inside one module form an overload set
  (an impl method never joins — its name stays unique per type). A call resolves
  at compile time: the candidates with the call's argument count first, then each
  candidate ranks by how its parameters take the arguments — 0 for an exact
  parameter type (a literal's re-inference counts as exact), 1 when a slot takes
  the argument only through the lossless widening — and the best rank wins: an
  exact member beats a widening one (`f(x)` with `x: i32` and members `f(i32)` /
  `f(i64)` calls `f(i32)` with no cast), while two members both reachable only by
  widening share the best rank and the call is an ambiguity error, not a silent
  pick. Nothing dispatches at run time: each member
  lowers to its own internal function and every call site emits a direct call of
  the member it resolved to.
- The first declared member keeps the plain name (`f`); every later member takes
  a `$`-mangled internal name derived mechanically from its parameter types —
  `f$i64`, `f$(i64, string)`, `f$Array[i32]` — the spellings types print with,
  `$`-separated. `$` cannot occur in a rho identifier, so a mangled name never
  collides with a declared function, and two members with different parameter
  lists always mangle differently. The wasm `name` section carries these
  human-readable names; a member the inliner folds into its caller leaves no
  name behind, exactly like any small function.
- Literal arguments re-infer per candidate. When ONE candidate has the call's
  arity, its parameter types drive the arguments like a lone function's
  (`[1, 2]` under an `Array[i64]` parameter pushes i64 elements). When SEVERAL
  candidates share the arity, the arguments check context-free, each literal
  taking its own defaults, and a candidate is accepted when every argument either
  equals its parameter type in type or is a type-less literal form that
  re-infers under the parameter: an unsuffixed integer literal
  (`i32`/`i64`/`byte` within the target's range, `f32`/`f64` freely — a negated
  integer literal (`-1`) never re-infers to `byte`: it keeps its signed type, so a
  lone `byte` member refuses it, while the explicit `let b: byte = -1` wrap law is
  unchanged), an
  unsuffixed float, a collection or tuple literal whose elements re-infer
  likewise, and a bare `None` (any `Option[_]`). A light `=>` closure argument
  is one such form: it accepts a member whose fn parameter takes its arity, and
  reads its parameter types (and return type) from that winning member — so
  another argument can be what picks (`run(fn(x) => x * 2, 21i64)` calls the
  i64 member with `x` an i64). A closure that fits two members is ambiguous
  like any literal that fits two candidates; one whose arity fits no member's
  fn parameter refuses the call, naming the parameter list. Exactly one accepted
  candidate
  wins; none, or more than one, is an error. Two ambiguity consequences: an
  unsuffixed literal that fits two numeric candidates is ambiguous (`f(1)` over
  `f(i32)` and `f(i64)` — write `1i32`, or annotate a binding first), and so is
  an empty `[]` between an `Array[i32]` and an `Array[i64]` member. A literal
  that mixes its defaults with explicit types (`[1, 2i64]`) reports the
  mismatch at the element, exactly as the same literal would as a generic
  call's argument. A constructor call (`Some(1)`) or a struct literal carries
  its own types, so it matches exactly — no re-inference across candidates.
- The boundaries, each with its own diagnostic:
  - a set never mixes with a generic fn — a generic monomorphizes per call
    site, so its name is unique;
  - an `extern` cannot join a set from either side — it imports one fixed host
    function, so same-named functions have nothing to dispatch between;
  - impl methods are not overloadable — a call dispatches on the receiver's
    type, so a method name is unique per type;
  - two declarations with the same arity and parameter types are a redefinition,
    not an overload — the return type cannot distinguish members, because
    resolution looks only at the arguments;
  - a `pub fn` never joins a set: an export is one un-mangled name in the
    module ABI — the `rho_abi` section, the generated `.d.ts` and `rho doc`
    each carry one signature per export — so a second spelling would need name
    mangling across every consumer of the module. A deliberate 0.1.x
    boundary: pub names stay unique, overloading is for private helpers.
    The rejection is a compile error on both members' orders, and `rho doc`
    (which renders the pub surface from the AST without running the checker)
    refuses the same files under the same message;
  - a bare set name used as a value (`let g = f;`) is rejected — there is no
    single function to wrap, and rho has no call-site pick syntax; call the
    name with arguments instead;
  - a set member (either side of the join) cannot carry a trailing default
    parameter — resolution reads only the written arguments, so a default
    inside a set would never fill (see the section below); one function whose
    trailing parameters carry defaults serves the arities an overload pair
    would spell.
- An internal set is invisible to the module's ABI: exports come only from
  `pub fns`, which cannot join a set, so `rho build --dts`, `rho doc` and the
  `rho_abi` section of an overload-using program are byte-identical to the
  same program with the members named apart.

### Default parameter values

- A trailing parameter of a `fn` declaration may carry a default, `= expr`:
  `fn pad(s: string, width: i32 = 8)`. A call may omit the argument, and the
  CALL SITE fills the slot by evaluating the default expression there — no
  hidden thunk, no wrapper function: the expression is compiled into every
  omitting call site, exactly like a written argument, so a defaulted string
  literal allocates a fresh object per omitting call and the ordinary
  copy/move law (and the reference-counting discipline) holds unchanged.
  Once one parameter carries a default, every parameter after it must too:
  defaults are trailing, and the parser refuses a required parameter that
  follows one. The receiver never takes one (`self` is written by every
  call).
- The constant law (E0200): the default expression must name one compile-time
  value — a literal (an int, float, bool, char or string literal, or a leading
  `-` on a numeric literal), a `const` item (bare or module-qualified), or an
  enum constructor (a unit variant, or a payload variant whose every payload
  argument is itself constant). Anything with a side effect or a runtime-only
  name — a call, a binding reference, an array literal — is refused: the
  default is inlined into every omitting call site, so it must have one fixed
  value to inline. The default also type-checks against its parameter's type
  at the declaration (literals adapt exactly like a written argument, so
  `width: i32 = 8` and `name: string = "rho"` both check where they are
  written).
- Generic functions take defaults, and the type check runs per call site
  against the INSTANTIATED parameter type: `fn id[T](x: T, pad: i32 = 0)`
  accepts `id(41)` and `id[string]("z", 1)`, and a call whose instantiation
  contradicts the default (`id[string]("z")` — the `0` does not type as
  `string`) refuses at that call site. A default that mentions one of the
  function's type parameters is refused outright: it is one fixed constant
  shared by every instantiation. A defaulted parameter participates in
  inference like any other argument when its default is written concrete and
  the call omits it.
- Defaults never take part in overload resolution: resolution reads only the
  written arguments (see the boundaries above), so an overload member —
  either side of a join — cannot carry one. The same surface law keeps them
  off trait requirements, trait impl methods (a call through the trait or a
  `dyn` receiver reads the requirement, which carries none) and `extern`
  declarations (the wasm import takes every parameter). Closures cannot even
  spell them (the closure parameter grammar has no `=`). Inherent methods
  take them normally; the receiver is never defaulted. Function TYPES carry
  no defaults — a call through a fn-typed value (`(i32) -> i32`) always
  passes every argument.
- On an exported `pub fn` the declaration is honest in both directions: the
  folded default VALUE rides the `rho_abi` section (ABI v4), the generated
  `.d.ts` spells the parameter optional (`width?: number`) in the raw and the
  glue flavor alike, and the glue's wrapper fills an omitted JS argument with
  the same constant the rho source's call sites inline. An export's default
  must fold to a scalar or a string — an enum-constructor default stays legal
  on non-exported functions but has no boundary spelling (E0201). A direct
  wasm host passes every slot; the raw `.d.ts` header names that law. Editor
  surfaces name the defaulted parameter and show its value: signature help
  reads `fn pad(s: string, width: i32 = 8) -> string`, and hover mirrors the
  written declaration.

### Dynamic dispatch: `dyn Trait`

- `dyn Trait` is a first-class type whose values are trait objects: a heap box carrying a
  per-(concrete type, trait) vtable pointer plus the concrete value as a strong
  reference. A `dyn Shape` value is pointer-sized like a string or an array, participates
  in reference counting like every other heap object, and dropping the box releases the
  value inside it.
- A concrete value becomes a trait object with an explicit upcast, `expr as dyn Trait`,
  whenever `expr`'s type implements the trait and is heap-allocated (a struct, an enum or
  a `string`). The same upcast happens implicitly wherever a value flows into a
  `dyn Trait` position — an annotated binding, an assignment, an argument, a `return`,
  a struct field, an enum payload, a collection element — so a `Circle` can be pushed
  into an `Array[dyn Shape]` without a cast. Boxing follows the ordinary heap rules:
  assignment takes a new reference and both bindings stay usable.
- One array holds mixed impls, and `for s in shapes { s.area(); }` dispatches per
  element. Method calls on a trait object go through the vtable: the entry is chosen by
  the trait's method declaration order, and the call lands on the concrete impl of the
  value inside the box. The receiver law matches static calls exactly — the call consumes
  a reference to the box, the method sees the boxed value as `self`, further parameters
  pass unchanged — and trait methods may take additional parameters.
- A `dyn Trait` value satisfies its own trait's bound: `fn render[T: Shape](s: T)` accepts
  a `dyn Shape` argument, and the `render[dyn Shape]` instantiation keeps dispatching
  through the vtable inside its body. `Option[dyn Shape]`, `weak[dyn Shape]`, struct
  fields and collection elements hold trait objects like any other heap value.
- Not supported in 0.1:
  - **Downcasting** — a trait object cannot be matched on or cast back to a concrete
    type; there is no runtime type test.
  - **Sub-trait upcasts** — `dyn Sub` cannot widen to `dyn Super`; a box is tied to one
    trait.
  - **Non-heap payloads** — the source type must be heap-allocated; a scalar cannot be
    boxed even when a trait declares a method for it.
  - **Dyn method values** — `d.area` without a call is rejected; a method value needs a
    concrete receiver.
- A trait whose method signatures stay concrete is dyn-safe by construction: trait
  declarations cannot introduce type parameters, so a flat vtable — one slot per trait
  method, in declaration order — covers the whole trait. A signature may name `Self`
  (`fn join(self, other: Self) -> Self`), which only the implementing type can resolve:
  such a trait — every predefined operator trait among them — has no trait object form in
  0.1 (`dyn Join` is rejected) and is reached through a bound (`[T: Join]`) or an impl.

### Strings

- Immutable UTF-8. `+` concatenates strings; `==`/`!=` compare them; `.len()` (and
  `str_len`) counts bytes, not scalar values. `+=` appends a string to a
  `let mut`/field string in place (the amortized buffer append), and a bare
  `char` appends directly — `s += c` writes the scalar's UTF-8 bytes through the
  same helper the interpolation's char piece uses; `+` stays string-only, and
  `s + c` is rejected with the two spellings that work named (`s += c`, or
  interpolate `"${c}"`).
- `chars()` returns the string's characters as a snapshot `Array[char]`; `charAt(i)`
  takes a character index — the positions `chars()` yields, not a byte offset — and
  returns `Option[char]`, `None` when out of range; `charsCount()` counts characters
  where `len()` counts bytes (free forms: `str_chars`, `str_char_at`, `str_chars_count`).
  All three decode UTF-8 with one law: a byte that cannot join a well-formed sequence
  yields one U+FFFD and consumes exactly one byte, mirroring the encoding law that turns
  an invalid code point into U+FFFD.
- String templates: interpolation `"${expr}"` embeds a value — every primitive but `unit` and
  `V128`, plus every type carrying `Show` — in the string. Braces inside the body
  are depth-counted, so block, `if`, `match` and struct-literal bodies interpolate
  whole (`${ {5} }`, `${ P { x: 9 }.x }`), and a qualified path (`${hex.digitVal(10)}`)
  and a struct literal's field colons never read as a format spec. Integer, `byte`
  and `char` pieces are formatted directly into the result buffer — the bytes are
  exactly what the `print` formatters produce — while float and `bool` pieces go
  through their string formatters as before.
- Format specs: `"${expr:spec}"` — the string template's knob half — carries a compact grammar after the expression —
  the same one colon that ends the body of every pre-0.1 program, read as a spec only
  when it starts a valid one:

  | spec | applies to | meaning (std/fmt.Spec's law) |
  |------|------------|-------------------------------|
  | `.N` | `f64`, `f32` | exact fixed form, `N` fraction digits (at most 27), ties away from zero on the binary value — `3.14159:.2` is `3.14`, `0.125:.2` is `0.13`, `2.675:.2` is `2.67`, `9.999:.2` is `10.00` (the decimal reading of the same digit is `std/fmt.roundHalfAway`, which rounds half away from zero on the shortest decimal and answers `2.68` there) |
  | `.N` | `string` | keep the first `N` characters, never splitting a code point (`"héllo":.2` is `hé`) |
  | `N` / `${w}` | any | minimum width in characters — a literal digit run is bounded at 1024, a dynamic `${expr}` (any `i32` expression, evaluated at run time) is not; numbers right-align (pad left), strings/`bool`/`char` left-align (pad right) |
  | `<` `>` `^` | any | force left, right, center alignment — center splits the pad `need/2` left and the rest right |
  | `0`  | numbers | zero-fill to the width after the sign (`42:08` is `00000042`, `-42:08` is `-0000042`; behind a prefix, `255:0#8x` is `0x0000ff`) |
  | `+`  | numbers | prefix `+` exactly when the body prints no `-` (`-0.001:+.2` is `+0.00` — the snap dropped the minus) |
  | `,`  | numbers | grouping commas every three digits, after the sign and any radix prefix (`1234567:,d` is `1,234,567`, `-1234567:,` is `-1,234,567`, `200byte:,b` is `11,001,000`) |
  | `#`  | integers with a radix type | spell the radix prefix — `0x`/`0X`/`0o`/`0b` (`255:#x` is `0xff`, `255:#X` is `0XFF`) |
  | `x` `X` `o` `b` `d` | integers, `byte` | radix: lower/upper hex, octal, binary, explicit decimal — signed like the digit law (`-255:x` is `-ff`) |
  | `e` `E` | `f64`, `f32` | scientific form — with a precision, exactly that many digits after the point; without one, the shortest round-trip digits: `d[.ddd]e[-]exp`, no `+` and no zero padding — `12345.678:.2e` is `1.23e4`, `1e21:e` is `1e21`, `:E` upper-cases the letter (`9.95:.1e` is `9.9e0`, the binary truth) |

  Knobs read left to right — the alignment letter, `+`, `0`, `,`, `#`, width, `.prec`,
  type — in Rust's order; a misplaced flag, an unknown letter (`:z`), an empty spec (`:`
  with nothing after it) or a `.` with no digits are compile-time errors (E0100) that
  name the problem, and a spec that does not apply to the expression's type is too
  (E0200: a radix on `f64`, a `+` or `.` on `bool`/`char`, `,` on a `bool`, `#` without
  a radix type, a dynamic width or precision whose expression is not `i32`). The literal
  numeric knobs are bounded — a width digit run past 1024
  or a precision run past 27 (std/fmt's fixed-form domain) is refused at its digits with
  the same E0100 voice, naming the bound. Nothing is ever silently clamped or narrowed:
  the spec text is known verbatim at compile time, so a knob that would pad a megabyte
  or quietly lose its digits is a spec that does not say what it spells, and interpolation
  itself stays infallible at runtime. The float path is std/fmt.fixed's twin including the
  snap: a negative whose magnitude rounds to zero prints without the minus (`-0.001:.2` is
  `0.00`), and `+` then puts one back (`+0.00`). A spec cannot print a value whose type
  has neither a builtin form nor a `Show` impl — the checker refuses it and names the trait.

- String literals understand `\n`, `\t`, `\r`, `\\`, `\"`, `\'`, `\0`, `\$` and `\xNN` with
  two hex digits; character literals understand the same escapes. `\u` spells a Unicode
  scalar value in two shapes — `\uXXXX` with four hex digits, or `\u{...}` with one to six
  (a surrogate half is rejected). `\xNN` is ASCII only (00–7F, Rust's rule): a byte
  spelling never silently means a code point, so `"\xFF"` is a compile error (E0005)
  whose fix names both spellings — write `"\u00FF"` for the `ÿ` scalar, or the bytes
  literal `b"\xFF"` below for the raw byte. Character literals keep `\xNN` as the scalar
  with that code point (a single `char` has no bytes/text ambiguity to conflate).
  The formatter prints a literal holding a C0 control as an escape spelling — `\t`, `\r`,
  `\n` and `\0` keep their short forms, every other C0 control takes `\u{...}` — so a
  formatted file stays text, never a raw control byte.
- **Bytes literals** `b"\xFF\x00"` spell raw content, never text: `b` must sit directly
  against the quote (`b"x"` — a spaced `b "x"` is the identifier `b` beside a string), and
  the literal builds a fresh `Bytes` whose buffer is exactly the content bytes. The escape
  set is the byte-flavored subset — `\xNN` with any byte value 00–FF (the spell that
  justifies the literal), `\\`, `\"`, `\n`, `\t`, `\r` and `\0` — while `\u` and `${...}`
  interpolation have no meaning here: bytes are not text, so a bytes literal carries no
  interpolations and no Unicode escapes, and an unknown escape is refused (E0005). The
  literal IS a `Bytes`: `b"\xFF".get(0)` is `255`, `len()`, indexing, `==`, iteration and
  `Bytes` keys all answer it like any other `Bytes` value — and every mention is a fresh
  object, since a `Bytes` is mutable and reference-counted, unlike an immortal string
  literal. `b""` is the empty `Bytes`.
- A leading UTF-8 BOM is skipped, so a BOM'd file compiles (a BOM elsewhere is the
  usual unexpected-character error, and `rho fmt` rewrites a BOM'd file without one).
  Lexer and parser messages echo control characters as `\u{XXXX}` escapes rather than
  raw bytes.

### Printing

- `print`, `println`, `eprint` and `eprintln` take one value — every primitive but
  `unit` and `V128`, plus every type carrying `Show` — and write it over WASI
  `fd_write`: stdout for the first two, stderr for the last two,
  `println`/`eprintln` appending a newline. Integers, `byte` and `char` values write
  through dedicated helpers that stage the digits in a small scratch area and issue
  one `fd_write` per call, newline included — no intermediate heap string; floats,
  booleans and strings go through their string form.
- Floats print their shortest round-trip decimal in a Rust-Debug-like layout: the
  digits are Dragon4's — the shortest that read back — and the layout is fixed while
  the decimal exponent of the leading digit sits in -4..15, scientific `d[.ddd]e[-]exp`
  (no `+`, no zero padding) outside it: `1e-4` prints as `0.0001`, `1e-5` as `1e-5`,
  `1e15` as `1000000000000000.0`, `1e16` as `1e16`, `1e21` as `1e21`. An integral value
  in the fixed layout carries a trailing `.0` (`2.0`, `-0.0`, `3.5` keeps its fraction),
  so a float's text never reads as an integer's, and signed zero keeps its sign. `f32`
  values keep `f32` precision. Booleans print `true`/`false`, chars print as themselves,
  bytes print as decimal 0..255.
- Everything else prints — and interpolates — through the **Show trait**, the
  language's one printing contract: `trait Show { fn show(self) -> string; }`,
  provided by the compiler like the operator traits, so an `impl Show for P` needs
  no trait declaration of its own, and a user impl always replaces the default. The
  defaults render in source shape: a struct as `P { x: 1, y: 2 }` (declaration field
  order), a tuple as `(3, "wasm")`, an enum variant as `Fork(Tip, 20, Tip)`
  (payloadless variants bare), `Some(3)`/`None` and `Ok(1)`/`Err(e)`, arrays as
  `[1, 2, 3]`, and `Bytes` as `0x`-prefixed lowercase hex (`0x` for the empty
  buffer).
- Two rendering laws keep a printed composite unambiguous. A string printed
  **directly** (`println(s)`, `"${s}"`) prints raw — the law above, unchanged —
  while a string **nested** inside a struct, tuple or container prints quoted with
  the lexer's escapes (`["a", "b"]`, control bytes as `\xNN`), so the two spellings
  cannot collide; and a `Map`/`Set` prints in its **loop order** — the hash-table
  slot order `keys()` iterates — stated rather than sorted.
- A default printer is the compiler's work on demand: it is synthesized the first
  time the program needs it (a print or interpolation site, a `T: Show` bound, a
  `dyn Show` cast, a `.show()` call), one function per printed type, and a type
  never needed costs nothing — a module that prints no user-typed value grows by
  nothing. A type whose members cannot render at all (`weak`, `V128`, `unit`, a
  function value, a foreign trait object) has no default: the site is refused with
  a diagnostic naming `Show` (`fn show(self) -> string`). A runtime cycle prints
  until the stack-budget trap — the leak check remains the cycle detector. `dyn Show`
  falls out of the object-safety rule (the signature names `Self` only in the
  receiver), and the trait joins `rho doc --builtins` and the editor surfaces.
- The `rho run` command wires `fd_write` up on both the Node.js and the `--wasmtime`
  paths, and the playground shows printed output above the return value.

## 4. Programs

A program is a root file that exports a `main` function; its return value — an `i32`, an
`i64` or `unit`, or a `Result[T, E]` over one of those — is the result of the program;
`main` takes no parameters. A file without a `main` at all is accepted as a library by
`rho check` and `rho build`, and a module that defines `main` is a diagnostic: the root
owns the entry point. `rho check <file>` keys the rules on the file's own project:
outside a project the file IS the program and the root law applies; inside one, the
entry and a `*.test.rho` check as the programs they are — the same root rules, the
manifest's `[dependencies]` routing their imports — while any other file checks as a
module, exactly the way an import of it compiles: `pub` stays the module's
public-surface notation, the export rules do not apply, and `main` there is still
E0210.

A `Result` main makes a fallible program's whole body one `?` chain. The two arms
answer the runtime contract:

- `Ok(v)` is the value main returns: exactly what a `v`-typed main would have done —
  a quiet run echoes `v` on stdout and an integer `v` is the exit status truncated to
  the low byte, `unit` exits 0.
- `Err(e)` fails the run. The module itself prints one line to standard error —
  `error: <e> at <file>:<line>:<col>` — where `<e>` renders exactly the way `print`
  renders the same value: the raw text when `E` is a printable scalar (numbers, `bool`,
  `char`, `string`), and when `E` is an enum the Show source shape the printing section
  defines — a payloadless variant bare (`NotFound`), a payload variant parenthesized
  (`NotFound(3)`, `NotFound("gone")` with the quoted-nested string law, `Bad(3, "x")`) —
  through the error type's own `Show` impl when the program writes one, else through the
  compiler-provided default the epilogue materializes for exactly this need; an enum no
  printer can serve (a member `Show` refuses) falls back to the matched variant's name.
  The position is the site in main that exits: the `return` that
  produced the Err, the `?` that propagated it, or main's tail. The run then ends the
  way a checked runtime failure does, so the exit status is nonzero under every engine
  (`rho run` exits 1, wasmtime's trap likewise). The trap
  record carries kind 7 with the site offset and — for a `string` payload — the
  payload's address, which is what `rho test` quotes in its failure report.
- The ok type `T` stays inside the statuses main already admits (`i32`, `i64`,
  `unit`), and `E` must be a type the diagnostic can render: a printable scalar or an
  enum. Anything else is a compile error naming the law.

A program reads one line of standard input at a time with `readLine()` (WASI `fd_read`;
the newline is stripped, and the empty string comes back at end of input). One consequence
to design around: a blank line and end of input are indistinguishable — both come back as
the empty string, and calls at end of input keep returning it. A reader that must tell them
apart (a parser feeding on a stream, for instance) bounds itself by the input's declared
line count or a documented cap.

### Imports and multi-file programs

`import "vector.rho";` at the top level of a file pulls in another file. The path is
resolved relative to the importing file's directory, and the file's stem — which must be
a usable identifier — becomes the module's name. An import without the `.rho` extension
names the `.rho` file: `import "vector";` and `import "vector.rho";` are the same
module, spelled two ways. `import "std/json" as j;` names the module in this file: the
alias is an ordinary identifier (a keyword cannot spell one, it must not collide with a
top-level item of the importing file, and the built-in `Option`/`Result` stay
reserved), and it replaces the stem entirely — so a file whose stem is no usable
identifier becomes importable under a name that is.

Module names live **per file**: another file may bind the same path — or a different
file with the same stem — under any name it likes, and two dependencies can both ship a
`vec.rho` (a file wanting both spells two aliases). Two imports of ONE file that land on
the same name are one compile error naming both lines and the `as` fix; the same
resolved file imported twice is one module bound under every name its imports spell.

The law:

- Every imported item is used **qualified**: `vector.Item` for types, enums, traits and
  structs, `vector.fn_name(...)` for functions, `vector.Color.Red` for enum variants.
  Inside its own file an item keeps its plain name; two files can both define `helper`
  without colliding. An alias qualifies the same way (`j.parse`, `j.Color.Red`) and
  the formatter prints it back unchanged.
- **Method-call sugar resolves over the imported units**: a call `recv.name(args)` the
  receiver's own surface cannot answer — built-in methods, impl and trait methods, the
  enum vocabulary — resolves to an imported unit's free function `name` whose first
  parameter takes the receiver: `import "std/text";` makes `s.contains(needle)` call
  `text.contains(s, needle)`. std is an ordinary dependency, so every imported unit
  participates; a root-file fn never does (its bare name is not reachable qualified).
  Resolution rides the ordinary call machinery — a plain function checks like the
  qualified call, an overload set picks its member per call site, and a generic
  infers from the receiver like any argument (`xs.map(fn(x) => x * 2)` over std/iter)
  — and the receiver's own surface always wins over the sugar. When several units'
  functions take the receiver, the call is an ambiguity naming both signatures
  (E0205, the `calls & overloads` family; the qualified spelling is the
  disambiguator). The ambiguity is a property of the import set, not of the call
  site: with `std/text` and `std/arrays` both imported, `"ab".repeat(3)` is one,
  and the diagnostic answers with both spellings (`text.repeat`,
  `arrays.repeat[T]`) and the fix — the qualified call `text.repeat("ab", 3)`,
  or a trimmed import set.
  When the name exists on some imported unit but nothing takes the
  receiver — the receiver's type refuses it, or the receiver is a shape the sugar
  does not handle (a slice view's creation, `?`, a block; a binding, a literal, a
  field or index chain over one, a call result, and collection literals it does) —
  the no-method error (E0206) keeps its wording and names the qualified call:
  `'util.substring' is a free function of an imported unit; call it qualified with
  the receiver first: 'util.substring(s, ...)'`. A name no imported unit offers
  keeps the plain no-method error.
- **Nothing is re-exported**, not transitively: if `vector.rho` imports `math.rho`, the
  root does not get `math.`. Each file imports what it uses, and a qualified reference
  to a module the file does not import is a diagnostic — the pointed kind when the
  name matches a unit the host enumerated (the toolchain's std, a project
  dependency): `unknown name 'text' — std/text exists but is not imported; add
  'import "std/text";'` is the whole message, the fix as the primary text. A
  name nothing offers keeps the plain unknown wording, so a typo earns no false
  hint.
- **Cycles are compile errors** naming the chain (`circular import: a -> b -> a`). The
  same file imported twice through different spellings is one module.
- The language server holds the aliases the same way: go-to-definition on an alias —
  the `as` name or any `j.` qualified head — opens the target file, renaming an alias
  is a file-local rename (the `as` token and every use in that one file), and the
  auto-import quick fixes always generate the plain form; `rho doc` titles a module
  with its stem, whatever its importers call it.
- Imported modules are checked as part of the program, and their diagnostics are
  reported under their own file name. Generic functions monomorphize per use site,
  across module boundaries.
- Only the **root file owns `main`**; a library module without one stays valid.
- `rho build`, `rho check` and `rho run` resolve imports from disk, relative to the
  input file; the language server resolves them through the same project law (a strict
  manifest scanner, drift-pinned against the CLI loader), and its go-to-definition
  follows qualified references into the imported files and dependency roots. Rename and
  references (`textDocument/prepareRename`, `textDocument/rename`,
  `textDocument/references`) cross the project: a reverse-import index finds the files
  that import the open one, so renaming an exported item updates its importers through
  one workspace edit, references list the reverse sites, and workspace symbol search
  covers indexed files no editor has open. Whole-document formatting
  (`textDocument/formatting`) stays within the open document. The playground compiles
  multi-file projects too — the example dropdown opens them as multi-tab projects, and
  a source that declares an import compiles as a project.

### Path dependencies

Inside a project — a directory with a `rho.toml` manifest, found by walking up the way
cargo does — a `[dependencies]` table maps a dependency NAME to a directory inside the
project:

```toml
[dependencies]
geom = "vendor/geom"
```

The value is a bare relative path, resolved against the manifest's directory; a `path:`
or `file:` prefix is rejected by name rather than silently read as a directory name
(the npm spelling lives in the next section). Every path dependency must stay strictly
inside its declaring project — no absolute paths, no
`..`, not the project directory itself — which points every dependency edge strictly
down the directory tree and makes the dependency graph acyclic by construction.

The law:

- An import names the dependency explicitly as its **first path segment**:
  `import "geom/vec.rho";` resolves `vec.rho` under the dependency's root, and the
  file's stem (`vec`) is the module name as always. A bare `import "vec.rho";` never
  reaches into a dependency.
- The candidates are, in law order: the importing file's directory first, then the
  named dependency's root; at each location the exact path first, then the path with
  `.rho` appended for an import that does not already end in it — so
  `import "geom/vec";` and `import "geom/vec.rho";` name the same file. An import
  **more than one** candidate could answer is a compile error naming them all — an
  import must resolve to exactly one file.
- Each project's table routes only **its own files**: a file's owner is the deepest
  scope whose directory prefixes its path, so a dependency that carries its own
  `rho.toml` (transitive path dependencies) resolves its own imports against its own
  table. A dependency without a manifest is a plain source directory.
- Module names are **per file**: a dependency's `vec.rho` is reached as `vec.` wherever
  its stem is the bound name, two dependencies can both ship a `vec.rho` (imported side
  by side under two aliases), and one file binding the same name to two different
  modules is the collision error of the previous section.
- Import cycles across project bounds stay compile errors (`circular import: …` names
  the chain).
- `rho check` (with no file argument), `rho build`, `rho run`, `rho test` and
  `rho package` honor the table. `rho package` ships the used dependency sources at
  their project-relative paths, each reached dependency's `rho.toml` beside them, so
  the archive unpacks into a project that rebuilds; unused dependency files are left
  out — reachability decides.
- This section is the **path spelling only**: there is no registry resolution, no git
  resolution and no lockfile — and the npm spelling is the next section's subject.

### npm dependencies

A dependency declared with the inline-table spelling is an npm package the project
installed:

```toml
[dependencies]
words = { npm = "^4.0.0" }
```

Installing is npm's job — `npm install words` lays the package's `.rho` sources under
`node_modules`, and the compiler never fetches. A project whose declared npm
dependency is not installed fails with a manifest error naming that command, and the
range string is the author's note: npm's package.json pins the truth, so the compiler
accepts any non-empty range and resolves none of their grammar.

The convention a rho npm package follows is the simplest one that mirrors how
JavaScript imports resolve: **the package ships `.rho` files under its package
root**. `import "words/case";` resolves `node_modules/words/case.rho`, and
subdirectories give qualified sub-imports — `import "pkg/sub/mod";` finds
`node_modules/pkg/sub/mod.rho`. No manifest key declares anything: the files are the
declaration. (A compiled rho package — the `rho build --lib` artifact set, its
package.json carrying a `rho` field that names the module — is the other kind of npm
rho package: it serves JavaScript consumers through its glue, not rho sources through
the compiler.)

The resolution law is the walk Node itself uses: the nearest
`node_modules/<name>` walking up from the declaring project's directory answers, so a
project shadows anything a parent workspace installed, and a nested install shadows a
flat one. An npm dependency may carry its own `rho.toml`; its table — path and npm
entries alike — routes its own files' imports, transitively. Where a path dependency
must stay strictly inside its declaring project, an npm dependency legitimately
escapes it — npm decides where node_modules sits, inside the project or in a parent —
but npm's tree still points strictly down, so the dependency graph stays acyclic, and
`rho package` ships the used npm sources at their `node_modules/...` project-relative
paths like any other dependency: the archive unpacks into a project that rebuilds.

The toolchain's standard library is a builtin dependency of the same shape. Every host
(the CLI, the language server, the browser hosts) registers the std directory it ships
under the dependency name `std`, so `import "std/json";` — or the `.rho` spelling —
resolves there with no manifest entry at all; the compiler has no std-specific code,
only the host's registration. The registration follows one resolution order, top to
bottom: an explicit `[dependencies] std = ...` entry wins (a vendored directory the
project declared); then the npm-installed `@play-rho/std` — the nearest
`node_modules/@play-rho/std/std` walking up from the project, the units directory the
package ships — so `npm install @play-rho/std@<version>` pins the project's std even
when the toolchain bundles another; and last the bundled std itself, the default. The
std units' own imports stay relative (`std/json.rho` imports its siblings by bare
name) — the units are siblings of one toolchain version, while a relative import in
your own files always means your project.

Runtime failures have fixed shapes. A division or modulo by zero traps at run time,
`unwrap()` on `Option.None` traps with the kind-8 record (the fixed "unwrap on
None" message in the static pool, the call site as the reported position), a `for`
over a `Map`/`Set` whose table changed underneath it traps with the kind-11 record
(the fixed "map changed during iteration" message, the loop as the reported
position, both generation words in the record), and
unbounded recursion traps with the kind-4 record once a function's frame would
take the charged stack past the build's budget: `stack budget exceeded (used N of
B bytes) at file:line:col`, naming the recursive function's declaration. The
budget is bytes, not calls — each frame is charged its slots plus its peak
operand-stack depth at emit time (plus a fixed overhead standing in for the
engine's own per-frame cost), so a frame-heavy recursion dies on rho's record
instead of the engine's raw stack overflow. The default budget is 524288 (512
KiB, the smallest native wasm stack across V8, JavaScriptCore and wasmtime minus
a margin); `stack-budget = 0` in `rho.toml` — or `stackBudget: false` on the
compiler API — removes the check entirely, leaving the engine's overflow as the
only backstop. Allocating past the linear
memory limit does not import anything non-standard: the growth refusal compiles to a
trap that carries the kind-2 failure record, so the module stays a plain WASI command
(`rho run` prints `out of memory` on stderr and exits with status 1;
`@play-rho/compiler` throws `RhoOOM` from `instantiateRho`). A build with
`oom = "hook"` opts into the other shape: the module imports a `rho.oom` host
function and calls it when `memory.grow` refuses, for hosts that want to own the
abort — that import is the one non-standard import rho has, and it is off by
default (§7).

The abort is the whole out-of-memory contract. Every runtime allocation happens
before the state changes it enables: an array's length and buffer pointer move only
after the growth allocation succeeded, a concatenated string is built before its
operands are released. When the abort fires — the trap in a default build, the host
hook in a `oom = "hook"` build — no half-mutated collection exists. The abort ends
the wasm call at that point, and the emitted code traps immediately after the call —
so even a host shim that returns instead of throwing cannot resume the module. An
aborted instance keeps no recoverable state: a caught `RhoOOM` means
the program is gone, not paused, and re-calling its exports just fails again; the
only response is to instantiate the module fresh (with a larger memory limit if one
is warranted). Out of memory is not catchable from rho code, and no in-run recovery
is offered.

### Tests

A file named `*.test.rho` is a test program — an ordinary one: it may import, print and
read its own sources. Its verdict is its run's exit status: it must compile, run without
trapping, and `main()` must return 0; anything else fails the test. A test states its
expectations in code, as checks — the conventional shape is a `std/test` `Suite`, whose
`s.exitCode()` is `main`'s return — never in comment headers, which stay prose. The
optional leading `// title:` comment only names the test.

`rho test` runs those files. With no paths it discovers them under the current directory
(skipping `node_modules`, `build`, `dist` and hidden directories), and each path argument
is one file to run as given or a directory to search the same way. A test reached through
its project — no paths while the working directory sits inside one, or a directory
argument — compiles with that project (the manifest's `[build]` options and
`[dependencies]` graph); a test file named directly stays single-file. Both engines are the
ones `rho run` uses, a compile error or a trap is a failed test rather than a crashed
runner, and the exit status is 0 only when every test passed. A failed test's result line
is followed by the output the run itself printed — the suite's failure report — so a
broken check names itself. The files run in parallel — each on its own worker thread
through a pool as wide as the machine's cores — while the verdict lines keep the
discovery order (sorted paths): a file's verdict prints the moment every earlier file's
verdict has printed, so the output reads exactly like a serial run's. `--timeout S` bounds
each file's whole run, compile included: a file still going when the limit lapses fails
naming it, with whatever it printed under the line — the default is 60 seconds, and
`--timeout 0` disables the limit. `--coverage` compiles every file as the coverage build —
one `i32` counter per statement, bumped by the statement's slot at the top of its range,
the statement map riding the `rho_debug` section's `cov` payload — and each file's summary
prints under its result line: per source file, the statements its run covered over the
file's total, with the covered line ranges. The counters are read out of the run's own
exported memory after `main` — a failed or trapped run reports the coverage its partial
run reached — and the lines resolve through the same offset law the compile diagnostics
use, so a report's numbers are checkable against the source by eye. The suite's merged
total prints after the summary; `--lcov <file>` writes the same numbers as an LCOV
tracefile (`SF` per source, `DA` per line, `LF`/`LH` sums, `end_of_record`; `-` means
stdout). Both need the in-process engine's counter table, so they refuse beside
`--wasmtime`.

### Debug builds

`debug = true` in `rho.toml`'s `[build]` table (or the same compiler option in the
API) turns a build into a debug build. A debug build keeps `debug_assert` checks —
with debug off, the default, a `debug_assert` call compiles to nothing and its
condition is not evaluated, which is why a `debug_assert` condition must be
side-effect-free — and instruments every source-level `+`, `-` and `*` on `i32` and
`i64` with an overflow check. The arithmetic still computes the wrapped two's
complement (the raw operators are the wasm contract), but before the wrapped value
can carry on, the run traps with a located record — `integer overflow at
<file>:<line>:<col>`, the same shape a division fault reports. The record's operand
words carry the right and left operands' low 32 bits and the operator's site, so a
host reads which values wrapped where; `rho run` prints the line above.

The checks are exact at every boundary: `-2147483648 + -1`, `2147483647 - (-1)`,
`2147483647 * 2`, `-2147483648 * -1` and their i64 twins all trap; in-range
arithmetic — `2147483647 + (-1)` included — never does. Release builds carry no
checks at all: the operators wrap silently and the emitted module is byte-identical
to the unchecked shape — the debug module is the only one that grows. Three edges
stay unchecked in every build: arithmetic the language itself introduces (loop
steps, addressing) is not a source operator; `byte` arithmetic keeps wrapping
modulo 256 (the byte mask law); floats overflow to infinities per the wasm float
law. The explicit forms — the `checked_*` methods and `std/checked`, wrapping and
saturating included — are exact in both builds and stay the home of deliberate
overflow handling: a suite that pins wrapped values is a release artifact, because
in a debug build its own wrap-computing checks trap at their operators.

A debug build also keeps a shadow call stack, so a trap prints more than one
line. Every call pushes one entry onto a linear-memory stack — the calling
function's name and the call site's offset — and every return path pops it;
a trap unwinds without running any return path, so the frames that were in
flight are still there when the host reads the memory after the trap. `rho
run` prints them under the trap's own line as `at <fn> (<file>:<line>:<col>)
← <caller> (<file>:<line>:<col>) ← ...`, innermost first; the innermost line
of the whole stack is the trap line itself, which already names the faulting
site. A runaway recursion keeps every frame the stack budget admits, so the
render is depth-capped: the innermost 20 frames, then `... N more`. The
shadow stack is linear memory, so the run is engine-independent by
construction — under every engine the program behaves the same and the bytes
survive the trap; the located rendering is the host's, and an external
`wasmtime run` — which exposes no memory after a trap — shows its own crash
report, the same boundary the trap record itself has. `main` and every `pub
fn` export reset the entry count the way they reset the stack bytes, so
re-entry after a trap starts clean; a chain through an exported function
restarts the trace at that boundary, exactly like the budget restarts its
count. The stack budget charges the shadow words (12 bytes per frame) with
the frame, so a depth the budget admits has exactly the memory its shadow
stack needs. Release builds push nothing — no entries, no reservation, no
helper — and stay byte-identical to the unchecked shape.

### Coverage builds

`coverage = true` in `[build]` (or the same compiler option in the API; `rho test
--coverage` turns it on per run) builds the per-statement counters in: a counter
region in linear memory — one `i32` word per statement boundary, placed just below
the bump heap — and, at the top of every statement's range, one balanced increment
keyed by the statement's slot. The lowering stamps the boundaries (the same
stamped-call shape the step hook uses, so every pass treats it like any other void
extern call), and the emitter expands each stamp into the plain load-add-store —
no import, no host callback, no shadow blocks: the per-statement cost is the
increment itself, and a build without the flag (or without statement boundaries at
all) stays byte-identical to the plain shape. The statement map rides the
`rho_debug` section's `cov` payload — the region's base plus every slot's source
span — so a host that holds only the module bytes can map the counters back to
lines per file; the counts are execution counts, not booleans, and every statement
that runs is counted, including the ones a labeled jump's escape guard lowers (the
path the step hook skips). Loop unrolling may copy a stamped site and inlining may
carry one into a caller: both copies are the same source statement, so both bump
the same word and the count stays exact.

### The drop hook: `impl Drop`

A struct can hook its own release: `impl Drop for S { fn drop(mut self) { ... } }` —
the body runs when a value of `S` dies, the moment its strong count reaches zero,
before the memory returns to the free list. The receiver is the mut-self borrowed
view (the hook is the one `mut self` method a trait impl may spell), so the body
reads its own fields while they still hold their values — it can print them, call
their methods, record them elsewhere. The disposal walk disposes the fields after
the hook returns and only then pushes the block back to its size-class free list,
so nothing the hook allocates can ever be handed the dying memory. The hook rides
the iterative walk, not recursion: a chain of dying `Drop` structs — however deep —
stays at constant Wasm call depth. At a scope's end the hooks fire in reverse
declaration order; an early return (`?` crossing the frame, or a plain `return`)
and a `break` release everything the exiting frames hold on the way out. The
release point is the value's LAST USE, not a fixed line: a value whose final
mention is a consuming call dies there (the release-point move keeps build
loops' reference traffic at nil), so a hook can fire mid-statement — always
exactly once, always at the death the ownership model spells.

The law refuses the carriers without a death to hook. No `Drop` on a `value struct`
— an inline group of scalars is never on the heap, so its strong count never
reaches zero and no hook can run; none on an enum (variants rebuild, they do not
mutate in place); none on a primitive or a slice; none on a generic type's
parameter form — the hook is recorded per concrete struct, so each instantiation
names its own `impl Drop for S[i32]`. `trait Drop` cannot be re-declared (the name
is the compiler's, like `From`), and a second `impl Drop for S` collides at the
method registry — one hook per struct. The impl carries exactly one method spelled
`fn drop(mut self)` with no return value: the plain-`self` spelling is refused
because an owned receiver would release the object the walk still owns.
`dyn Drop` has no trait-object form — the vtable forwards the payload by value,
so there is no borrowed slot for a mutating dispatch; the hook needs no dispatch
anyway, since it runs when the boxed payload's count reaches zero.

An explicit `t.drop()` call is an ordinary mut method call: it runs the body over
a borrowed view and releases nothing, and the hook still fires when the object's
count reaches zero. Cycles never drop: a count that never reaches zero never runs
its hook, and the leak report (below) marks a stranded row's type `[Drop]` when
that type carries a hook. A Drop-free program's release build is byte-identical
to the pre-hook shape — every law above costs nothing where no `impl Drop` exists.

### The leak report and the cycle lint

Reference counting frees an object exactly when its strong count reaches zero, so
objects that reference one another in a cycle never die — the exit-time leak check
(`__rho_live_objects`) says how many objects are stranded but nothing about which.
The tooling half of the answer is two-fold.

The **leak report** names the stranded objects. Under a build with the allocation
log on — `alloc-log = true` in `[build]`, or `debug = true`, which implies it —
every heap allocation records `(type tag, allocation-site offset)` in a side table
keyed by the block's address, and the disposal walk removes the entry when the
block dies, so the table holds exactly the objects the leak counter counts. The
table costs nothing when off: a build without it is byte-identical to the plain
shape. `rho run --leak-report` (which also turns the log on for the runs it
compiles itself) walks the table after `main` returns and prints one line per
leaked type — `2 × Node (allocated at main.rho:6, main.rho:7)` — the sites
resolved against the composite source the same way a trap record's location is.
A run that ends clean prints nothing; allocations inside shared runtime helpers
record no site and report as `runtime helpers`; a prebuilt module without the log
reports the live count and names the build flags. Types resolve by name for the
modules the run compiled; `--wasmtime` cannot read the table, so the pair refuses.

The **cycle lint** (W0207) catches the shape at the declaration. The checker
builds the struct field-type graph — an edge from struct `S` to struct `T` when
`S` declares a field whose type is the heap struct `T` — and a strongly connected
component of size > 1 whose every edge is a strong field is a possible leak: the
diagnostic names the back edge and the `Weak[T]` spelling that breaks it. The
exempt shapes stay quiet: a `Weak[T]` back edge (the fix itself), enum payload
references (the payload spine is the data shape — the standard `List` enum
self-references), a struct whose field is its own type (a size-1 component can
still build acyclic chains, and the write-site lint W0206 catches the actual
self-store), collections (an `Array[T]` field's element type is not a field
edge), tuples, fixed arrays, and generic instantiations. A lint, never an error:
the shape permits leaks, it does not force them.

The **cycle collector** is the opt-in safety net for the shapes RC cannot reach.
`cycle-collector = true` in `[build]` links every heap object into a registry (an
eight-byte trailer per object, riding the allocator's size-class slack) and
exports `rho_gc_collect() -> i32`, which runs Bacon–Rajan trial deletion over the
whole heap in five passes — stale-entry unlink and buffered-count snapshot,
internal-reference subtraction, root restoration for everything externally
referenced, a garbage flood that counts each island's nodes, edges and connected
components, and a once-only disposal pass. It answers the number of cycles freed
(one independent ring per connected garbage island), it is full-heap and
O(live + dead-since-last-collect), and it is idle-time work: legal whenever the
program is not mid-call. A value the host holds across the call — a view, an
unfreed rich result — carries a strong count no heap object owns, reads as an
external reference, and survives. A `Drop` hook that runs during the disposal
may allocate (its objects sit the pass out) but must not resurrect garbage, the
standard finalizer law. RC still frees everything acyclic deterministically; the
collector never runs by itself. The default (`false`) emits no trailer, no
registry and no export — byte-identical to the plain shape.

The **whole-heap reset** is the per-request tool for request-shaped workloads.
`heap-reset = true` in `[build]` exports `rho_abi_reset() -> i32`, which drops
every object in the registry — each `Drop` hook running exactly once, in
registry order — then rewinds the allocator wholesale: the bump pointer back to
the heap start, every free-list head emptied, the live counter and the registry
zeroed, so a server handles each request in a fresh module state without
re-instantiating. It answers the number of objects dropped. LEGAL ONLY WHILE THE
HOST HOLDS NO VIEW: a reset drops objects the program cannot see anymore,
including one the host holds a view over — the generated web glue refuses
`reset()` while any view it handed out is live; a raw host upholds the law
itself. The default (`false`) exports nothing — byte-identical to the plain
shape. Either flag's build composes with `alloc-log` (the collector's disposal
and the reset both retire the leak-report entries, so the table keeps counting
exactly what `__rho_live_objects` counts).

### Documentation

A declaration's description is a contiguous run of `///` comment lines whose last line
sits directly above the declaration (a blank line, a plain `//` comment, or any code
ends the run; a run not ending on the line immediately above attaches to nothing).
`rho doc [<file>] [--builtins] [--out <file>]` renders a file's or a project's public
API — the `pub` surface with those descriptions, structs, enums, traits, constants and
impls included, private items excluded — as deterministic markdown; `--builtins` documents
the builtin types' methods from the same table the language server completes from.
The website's standard-library reference is generated from exactly this command's
machinery over `std/`.

The run's text carries three conventions every consumer renders the same way:

Sections. A line beginning `# ` opens a named section; everything to the next
header belongs to it, and un-sectioned leading text is the item's summary.
Sections are free-form (`# Example`, `# Notes`, anything a document needs), with
one closed family: a fn's doc may spell its contract under `# Params`,
`# Returns`, `# Errors` and `# Panics`, one `- name: text` line per entry (the
name may be omitted where there is nothing to name — a `# Returns` sentence;
a wrapped line continues the entry above it). The four render as definition
lists on the reference pages and read as bullets everywhere else; a body that
does not parse as a list falls back to prose.

Examples. A fenced block in the summary or any section — three backticks
naming `rho`, or a bare fence (rho implied) — documents usage, so it must
work: the tested-examples law compiles every fenced rho block of every
shipped std unit and showcased example, runs it, and holds each run
leak-free. What a block must print is stated in the surrounding prose and
pinned character-exactly in code — tests/std-docs/*.test.rho rebuild each
std example's stdout as a std/test check — never in a machine-parsed
comment line inside the fence. A block in `std/<unit>.rho` compiles as a driver that
imports the unit; item-level examples work the same way as module-level ones.

Cross-references. A backtick code span whose text names the standard library —
`std/<unit>`, `<unit>.<item>` (`sort.lowerBound`, `fmt.fixed`), or a bare
name that grounds in the enclosing unit's own pub surface — resolves to a link
on the generated pages. An enum-constructor mention like `Json.Int` is not a
reference shape and stays a plain code span. Link integrity is enforced
repo-wide: a reference that names no real unit or item is a test failure, never
a rendered dead link.

### Top-level constants

`const NAME: T = EXPR;` names one compile-time value at module scope. The annotation
is part of the grammar — a constant has no inference, and the type is the contract
every use site sees — and the initializer must be a scalar literal: an integer, float,
bool, char or string literal, or a number with a leading `-` (anything computed is
E0217; the same compile-time-value notion the fixed-array index law evaluates). The
initializer must also honor the annotation: `const X: i32 = 1.5;` is a type error.

A constant is **inlined at every use site**, exactly like the literal it names: the
compiled module carries no export, no data-section entry (a string constant rides the
same static string pool a written string literal uses), and nothing for
`rho build --dts` to declare. Each use produces what the written literal would have —
a string constant is a fresh string at every read, the same as writing the literal
there.

`pub const` marks the module's public surface the inert way `pub` on types does: a
constant is never an export, because it has no runtime existence to export. Imports
see a module's constants under the ordinary law — `lib.SCALE` resolves when `lib` is
imported, an unqualified cross-module reference stays undefined (nothing is
re-exported), and the module's own code uses the bare name. Names follow the value
namespace: a constant collides with a function of the same name (every use must
resolve to one value), and a constant cannot be called — `SCALE()` reports
"'SCALE' is a constant, not a function". A constant is never captured by a closure
(its value inlines into the body), and a local `let` shadows a same-named constant
exactly as it shadows a function.

## 5. Compiler Pipeline

```text
Source (.rho)  — one file, or a project: the root plus every imported file
  -> Lexer (tokens + spans, comments kept for the formatter)
  -> Parser (AST with error recovery)
  -> Project driver (resolve imports, route dependency imports, detect cycles, flatten modules into one AST)
  -> Type Checker & Exhaustiveness Checker
  -> Lowering to Mid-level IR
  -> Tail-Recursion Pass (self and mutual tail calls -> loops)
  -> User-Function Inlining (small callees splice into their callers)
  -> Constant Folding/Propagation Pass (+ block-local GVN)
  -> Bounds-Check Elision, then the loop passes (bulk fill/copy, fill
     pre-sizing, LCG-group and 2x unrolling, access hoisting, address
     strength reduction, temp coalescing)
  -> RC Insertion Pass (dup/drop) + IR Balance Verifier
  -> Wasm Binary Emitter (.wasm)
```

The emitted module carries only the runtime it uses. The emitter starts from
what the lowered IR directly references (allocations, drops, the collection and
text helpers a call site needs), pulls in helper dependencies transitively, and
re-scans every included body at emit time so a drift can only fail the compile,
never emit a dangling call. The same reachability walk covers user functions:
a function nothing reachable calls — and closures whose creating code is
unreachable — never reach the function or code sections, and the indirect-call
table keeps only the slots reachable code can still name. A hello-world is
~2.5 KB and a numeric kernel can be a few hundred bytes no matter how many
unused helpers the source defines; every module exports `__rho_live_objects`, and a
default build imports nothing at all in the `rho` namespace (the opt-in `rho.oom`
hook is the sole exception, §7).

### Constant folding and propagation

*Landed 2026-12-18 (from the capability survey: the measured
`x += k()` where `k() = 360.0 * pi() / 180.0` tax). The compiler suite's
`constprop.test.ts` holds the pins below; `lab/constprop-bench.mjs` measures
the survey shape precisely.*

A dedicated IR pass sits directly after user-function inlining and before
bounds-check elision — after inlining because inlining is what turns a
named-constant function (`fn pi() -> f64 { 3.14159... }`) and a literal
argument into local dataflow the pass can see; before elision because a
folded index presents the range analysis a plain `const` producer its chase
already understands, so folding can only strengthen the proofs downstream.
It walks each function with explicit per-region tables and does four things:
binds non-heap scalar locals to compile-time values (`const`, and the copies
inlining leaves for literal arguments and literal returns); folds a pure
operation whose every operand is known into the operation's exact result;
computes a pure scalar operation twice computed with identical operand
values in one region only once (GVN-lite, block-local); and removes the
producer instructions its own rewrites orphaned (a bounded, seeded sweep —
never a general dead-code pass). Dataflow through control flow is explicit:
`if` arms run on clones of the entry table and merge at the join, where a
local keeps a value only when both arms still carry the same one — a
binding either arm killed joins as killed, never as the pre-branch value
(the `if-join merge laws` pins in `constprop.test.ts`; a stale pre-branch
binding folding a later read was a real miscompile the claimcheck's
std/checked digit probes caught).

The safety laws, each pinned: every folded value is bit-for-bit what the
emitted wasm instruction answers — integers wrap, shift counts mask, byte
results carry the masking law, floats fold only when every operand and the
result are finite (a NaN or `+-Infinity` answer keeps the instruction; a
NaN operand never folds through; `-1.0 * 0.0` folds to bit-exact `-0.0`);
comparisons fold against any known operands because their result is a
defined 0/1; casts mirror the emitter's convert table exactly
(`trunc_sat` float-to-int, saturating float-to-`byte`, unsigned
`byte`-to-float, bit-preserving `reinterpret`). Trap-shaped divisions are
never folded: `/` or `%` by a constant zero, and `MIN / -1`, keep the
binop, so the emitter's check still runs and the kind-3 trap record names
the same operands; `MIN % -1` is not a trap (wasm defines it to 0) and
folds. Only non-heap scalars are rewritten, so the RC discipline is
untouched by construction and the balance verifier re-checks every module
after the pass. A computation whose result feeds a `storeLocal` is never
rewritten to a copy — the loop passes downstream match the counter's step
spell one producer deep, and the spell survives verbatim. What the pass
deliberately does not do: no branch elimination (an arm's calls may have
effects it cannot see), no interprocedural purity analysis (an un-inlined
call stays a call), no SIMD folding, no general dead-code elimination.

### The formatter (`rho fmt`)

`rho fmt` reprints source deterministically: two-space indentation, single spaces
around operators and inside braces, trailing commas on every multi-line
container, and the declaration spellings the checker already accepts. It is
idempotent — formatting formatted output is the identity — and it never changes
a program's meaning, which the compiler's own suite pins by re-parsing the
formatted text into the same AST and by compiling and running it.

Lines break at the print width of 100 columns, at three kinds of break point,
each one indent unit deeper with the trailing commas above: the argument lists
of calls and of `fn` declarations (the closer returns to the header's own
indentation), collection and struct literals (one element or field per line), and
the top-level operators of a binary chain, which stay at the end of their line —
the same shape pressing Enter after `&&`, `->` or `=` asks of the editors. The
`?` of a try operator rides its call's closer, and `while`/`if`/`match` headers
measure the line their condition shares with the block's opening brace. A line
whose overflow no break point can shorten — a long string literal or a long
import path — keeps its one-line form.

A comment the formatter cannot place without moving it — inside an expression,
a declaration header, a `match` arm's `=>` — makes the whole file come back
untouched, reported through `formatResult`'s `unplacedComments`. Comments the
printer can place (above statements and items, on their own line within a
container, trailing a line) survive verbatim, in order. `rho fmt --check`
verifies formatted form without writing; the language server and the playground's
Format button share the same machinery.

### Trait object representation

A `dyn Trait` value reuses the closure object shape. The box is a heap object with the
8-byte RC header, a type tag that routes `rho_drop` at the single payload slot, a
funcref-table slot at +12 — the first slot of the (concrete type, trait) vtable — and
the boxed value as a strong reference from +16. The vtable occupies consecutive
funcref-table slots, one per trait method in declaration order; slot base + i names a
hoisted thunk `dyn$Trait$Type$method` that loads the box's payload and tail-forwards to
the concrete impl method `Type__method`, so a dispatch is one slot load, an add, and a
signature-checked `call_indirect`. Boxes of the same (concrete type, trait) pair share
one vtable; the emitter's dead-code walk keeps exactly the slots reachable code can
still name, like the closure bodies it already compacts. Because the box's type tag is
the payload layout's id, dropping a box runs the ordinary capture-disposal law: the
payload reference is released through its own type's tag, recursively, by the iterative
drop walk.

### Tail-recursion elimination (self and mutual)

Because 0.1.x targets standard WebAssembly without the tail-call proposal, a
tail call can only become a loop. After lowering, a dedicated pass rewrites
every function whose recursive calls are ALL tail calls: the body is wrapped in
one `while` loop and each self call is replaced by binding its arguments to the
parameter locals followed by a jump back to the function entry. A run of N tail
iterations therefore uses one stack frame instead of N; the depth proof is a
tail-recursive count to 1,000,000 that completes where plain recursion overflows
the stack. The same rewrite covers mutual tail recursion: a strongly-connected
component of the module's direct-call graph where every member's calls to its
fellow members (itself included) are tail calls eliminates into one hidden
`$tco$…` trampoline — its parameters are the members' parameters concatenated
plus a selector naming which member's body to run, the loop dispatches on the
selector, and each cross-member tail call becomes the re-binding of the
callee's parameter slots, a selector store, and the same back-edge. Each
original function keeps its name, signature and export identity and becomes a
thin entry wrapper that seeds the trampoline's slots at one ordinary call; a
ping/pong run of 1,000,000 alternating tail calls completes in constant stack
where the plain form traps at the depth limit. All members of an eliminated
component share one return shape — a well-typed tail call forces the callee's
return onto the caller's, and connectivity spreads it across the component.

A call to the function itself qualifies as a tail call exactly when its result
flows to the function's return value unchanged: `return f(...)`, the function's
trailing expression, or the same position inside an `if`/`else` arm or a match's
unguarded catch-all arm (`_ => f(...)`). A block-shaped match arm in tail
position (`0 => { f(n - 1) }, ...`) also qualifies: the lowering suffix each
non-final arm emits is recognized as a transparent skip under a provable
flag-write discipline, and anything that does not match that exact shape keeps
plain recursion. In every other match arm — literal, variant, struct or guarded
— only the `return f(...)` form qualifies; an arm expression there stays a
plain call. In a unit-returning function a trailing self call in statement
position qualifies as well. Calls that do not qualify: a call under
`+`/`*`/any further computation, a call inside a `while` body (that
position loops, it does not return), and calls through function values.

The qualification law is all-or-nothing per component: a component with any
non-tail edge between its members — a call under further computation, a call
inside a loop body, a re-binding the argument shapes cannot admit — keeps the
depth bound everywhere. That is the honest wall of the 0.1.x lowering: the
fallback stays correct, and a run that needs unbounded depth through such a
component traps at the configured stack budget rather than misexecuting, while
self-recursion inside its members still eliminates through the singleton path.

The pass bails — leaving plain, correct recursion in place — when a
parameter's value is captured by any closure created inside the function
(disqualifying the whole component), when a call's argument shape cannot be
re-bound safely, or when the transformed body would exceed 25,000 instructions
(a machine-generated multi-thousand-arm match would otherwise collapse into one
loop body past what engines instantiate as a single code object; the
trampoline's bound sums its members' bodies). The rewrite keeps the RC
discipline: re-binding
a heap-typed parameter drops the reference it replaced, loop iterations release
their own temporaries at the back-edge, and `verifyRcBalance` checks the
transformed bodies — trampolines included — like any lowered loop.

### Diagnostics

Every diagnostic carries a stable code, a source span, a severity (`error` or
`warning`) and a plain-English message. Codes are grouped by phase into blocks, and
inside a block each family of errors holds exactly one code — the compiler's own
table (`@play-rho/compiler/diagnostics`) is the single source of truth for the set,
and a census test fails the build the moment the compiled diagnostic surface, this
table and the two spec pages disagree.

The table is the code registry: each row carries the code, a stable short name
(kebab-case), the phase, the family, a summary of what the family covers, the rule
behind the code (its cause), the repair (its fix), a representative message, and a
minimal reproducer — a rho snippet the census compiles and holds to raising exactly
its code. The generated errors page (`docs/errors.md`, rendered from the registry
by `tools/gen-errors-page.mjs`) carries one anchor per code with the same text and
the reproducer's compiled output; the census fails the build when the page drifts
from the registry. Every code is reachable from every surface: `rho --explain E0200`
prints the row in the terminal, `rho check` names the page's anchor under each code
it reports (`docs/errors.md#E0200`), and the language server attaches the same
anchor to every published diagnostic as the code's "more information" link.

The allocation policy:

- Codes are grouped by phase into blocks: `E0001`–`E0010` lexing, `E0100` parsing,
  `E02xx` type checking and the project driver, `E03xx` capabilities and features
  (a use under a build without the capability — reserved, nothing allocated yet),
  `E04xx` reserved for future families, `E0900` emission, `W02xx` checker warnings
  and style lints.
- Inside a block each family holds one code, allocated contiguously: the next new
  family takes the next unallocated number in its block, and numbers are never
  reused or skipped, so a block stays gap-free: the checker block is fully
  allocated through `E0222` (E0217 the top-level-constant family, E0218 the
  one-mutability-law family (writes through a binding: `mut self`, the
  builtin mutators, index writes), E0219 the From conversion impls family, E0220 the
  explicit-type-arguments family, E0221 the drop hook's impl law, E0222 the
  trait impl membership family, E0223 the inline-enum placements family (the
  carriers that would box an enum on the inline layout)), and the next
  checker family takes the next number after the highest allocated one (the
  designed-not-shipped sections reserve their refusal codes in their own
  text — design text, not allocations).
- Rule for extension: a new rule takes a new family code (the next free number of
  its phase's block); a code is never reused; a message joins an existing code
  only when the fix is identical; and the registry entry lands in the commit
  that adds the raise site — the census fails the build on a raise site without
  a row, on a row missing any field, and on a reproducer that no longer raises
  its code.
- `E0200` is the checker's fallback voice: the general type/binding errors, and
  anything a raise site does not place in a family. Every other checker family owns
  its code outright, and every raise site carries exactly one family code (or the
  fallback).
- `E0008` is phase-wide, not a family: it is the truncation note any phase appends
  when it stops reporting. `W0200` is the warnings' fallback voice, `W0201` names
  the naming-style lint and `W0202` the deprecation lint for the legacy bare
  constructor builtins, and a message is pinned by at least one test. Lints keep
  landing in `W02xx` under the same rules — the next lint family takes the next
  free warning number. `rho lint` runs the `W02xx` set as a first-class command — `rho lint [paths] [--fix] [--list]` — applying every mechanical fix in place under the formatter's never-lose-a-comment law.

| code | phase | family | covers |
|---|---|---|---|
| `E0001` | lexer | comment scanning | unterminated block comment |
| `E0002` | lexer | radix literals | malformed hex/binary literal: missing digits or an invalid digit run |
| `E0003` | lexer | float literals | an exponent with no digits |
| `E0004` | lexer | literal suffixes | unknown numeric literal suffix |
| `E0005` | lexer | string escapes | malformed escape sequence in a string literal |
| `E0006` | lexer | string literals | unterminated string literal |
| `E0007` | lexer | character literals | bad escape, empty, multi-character or unterminated char literal |
| `E0008` | all phases | report limit | truncation note appended when a phase stops reporting (see below) |
| `E0009` | lexer | unknown characters | a character that starts no token |
| `E0010` | lexer | path separators | a double-colon path separator spelled in source — `.` is the one separator, and the pointed error names the dot fix |
| `E0100` | parser | syntax | every syntax error — `expected X, found Y`, misplaced tokens, nesting overflow |
| `E0200` | type checker | types & bindings (fallback) | general type errors: mismatches, undefined names, casts, operators, comparisons, assignments, returns, loop labels, literal ranges, duplicate definitions — and the fallback for anything unmatched |
| `E0201` | type checker | export boundary | a `pub fn` export violates the export contract |
| `E0202` | type checker | extern boundary | an `extern` declaration violates the host ABI boundary |
| `E0203` | type checker | deferred init | use of a deferred binding before its initializing assignment |
| `E0204` | type checker | match & patterns | match scrutinee/guard/arm errors, non-exhaustive matches, unreachable or malformed patterns, destructuring |
| `E0205` | type checker | calls & overloads | call errors: not-callable values, undefined functions, argument counts and types, overload resolution, builtin and enum-constructor calls |
| `E0206` | type checker | traits, impls & methods | trait declarations and bounds, impl conformance, `dyn` trait objects, method resolution, operator-overload impls |
| `E0207` | type checker | generics & inference | type parameters and type arguments, inference failures, runaway/limit-bounded generic instantiation |
| `E0208` | type checker | closures & captures | closure rules: capture/move violations into closures and method values, closure return and parameter errors |
| `E0209` | type checker | modules & paths | checker-level module rules: unsupported imports, malformed `A.B.C` paths |
| `E0210` | project driver | import paths & module names | empty, absolute, a stem that is no usable identifier, reserved or duplicate module names, imports in non-root files, a `main` in an imported file |
| `E0211` | project driver | unresolved imports | an import cannot be resolved to a file: the candidate law answered nothing |
| `E0212` | project driver | ambiguous imports | an import resolves to more than one candidate file (several locations or spellings answered) |
| `E0213` | type checker | build feature gates | a use of a capability the build's `[build].features` list does not provide: the SIMD builtin surface under a list omitting `simd` (the bare `simd = false` key is a deprecated alias) refuses every SIMD call at its site, and a stated `#[requires(...)]` contract refuses at its use — a call, a first-class fn or method value, a constant read — a type item's at its declaration, a module's `#![requires(...)]` at the attribute; the message names the feature and the flag. A `cfg`'d-out name is NOT here: it is the ordinary undefined-name error (E0205/E0206) naming the variant |
| `E0214` | type checker | value-type placements | a `value struct` — or a fixed array, the same inline-group family — used where an inline group of wasm locals cannot travel — a closure capture, a `dyn Trait` box, an `Array`/`Map`/`Set` element or key, an enum payload (Option/Result included), `Weak[T]`, the `pub fn` export or `extern` boundary (function, method and closure returns are legal since the multi-value return ABI — the group flattens to one wasm result per member) — or a declaration breaking the eligibility law (a heap-typed field or element, self-containment, a generic instantiation at a heap argument, `[T; 0]`) — or the fill constructors' sharing law (`Array.new(count, fill)`'s fill and the `[v; N]` repeat literal's value refuse a mutable reference type: every slot would alias one object; the diagnostic names the tabulate spelling as the fix); each diagnostic names its carrier and the workaround |
| `E0215` | type checker | fixed-array indexing | a fixed array indexed by anything but a compile-time integer literal in `0..N`: an out-of-range literal (the check is a compile-time law — there is no runtime bounds check behind the store and so no trap to recover from) or a non-literal index (a fixed array has no runtime indexing; the message names `for v in arr` and `arr.toArray()` as the carriers for iteration and computed positions) — on reads and element writes alike |
| `E0216` | type checker | slice laws | a slice view used where its borrowing three-i32 representation cannot travel — a return whose view does not root at the returning function's parameters (the phase-2 parameter law: module functions, inherent methods and overloads return views over a parameter, and a temporary owner argument refuses at the call site; closures, fn values, trait requirements and impls keep the outright refusal), a closure capture or method value, a `dyn Trait` box, an `Array`/`Map`/`Set` element or key, an enum payload (Option/Result included), a `Weak[T]` inner, a struct or tuple field, `Slice[T]` as a slice element (no creator), the `pub fn` export or `extern` boundary, a literal — or a view whose owner cannot protect it: sliced from anything but an `Array[T]`/`Bytes` binding (directly or over a field path rooted at one) or another slice (the message names the owning-snapshot workaround), created inside a loop over a binding declared outside it (the next iteration would take a second root view of a moved binding), a second live view over the same field path (one field path yields one root view), or assigned into a binding whose scope is shallower than the owner's (the outlives law — a binding view would dangle after the owner's drop, a field-path view outlives its creating scope) |
| `E0217` | type checker | top-level constants | a `const` declaration breaks the constant law: a non-literal initializer (a constant is inlined at every use site, so only a scalar literal — a number, bool, char or string, or a leading `-` on a number — is a compile-time value the inlining can copy), an initializer that does not honor the declared annotation, a name shared with a function of the same name, a duplicate constant, or a reserved `rho_` name |
| `E0218` | type checker | mutating methods (`mut self`) | the mut-self refusal family: `mut self` on a trait requirement or in a trait impl, on an operator-trait method, on an enum, or on a value struct (the borrowed-receiver convention rides the pointer ABI); a mut call whose receiver is not a mutable place — a call result, a literal, an immutable root, or a path through a call or index step; a method value of a mut method; a closure capture of `self` in a mut body; an assignment to `self` inside a mut body; a mut call on a bare type parameter; each diagnostic names its carrier and the workaround |
| `E0219` | type checker | From conversion impls | an `impl From[E] for F` — the `?` operator's cross-error-type conversion surface — breaking its header law: the trait name must carry exactly one source type argument (`From[E]`), the target after `for` must be a concrete user struct or enum, the block must carry exactly one method `fn from(e: E) -> F` with no `self`, the pair is defined once, the generic-parameter form of a target is refused (each instantiation names its own concrete pair), and a user `trait From` declaration is refused — the name is the compiler's |
| `E0220` | type checker | explicit type arguments | a call site's explicit type-argument list (`f[T](x)`, `mod.f[T](x)`, `Map.new[K, V]()`, `Result.Err[T, E](e)`) misfits its callee: the list is longer than the callee's type parameters, or the callee takes none — a non-generic function, an overload set, a bare builtin constructor or builtin function, a method (the receiver's type fixes its parameters), a concrete enum's variant, a type name used as a callee, or a plain variable whose brackets meant an index (the refusal returns the parenthesized index-then-call spelling) |
| `E0221` | type checker | the drop hook (`impl Drop`) | an `impl Drop for S` — the destructor hook the runtime's disposal walk calls when a value's strong count reaches zero, before the memory returns to the free list — breaking its header law: the target must be a concrete heap struct (a value struct is an inline group of scalars with no heap identity, an enum rebuilds its variants rather than mutating them, a primitive or a slice has no hook surface, and a generic type's parameter form has no concrete def to record the hook on), and the block carries exactly one method spelled `fn drop(mut self)` with no other parameters and no return value (the plain-`self` spelling would hand the hook an owned reference and release the object the walk still owns); the generic-parameter impl form is refused (each instantiation names its own impl), and `dyn Drop` has no trait-object form (E0206 — the vtable forwards the payload by value) |
| `E0222` | type checker | trait impl membership | a trait impl declares a method the trait does not require — the trait is the whole contract, an impl carries exactly the trait's requirements and nothing else (the operator traits' one method, From's `from`, Show's `show`, the json tree's `toJson`/`fromJson`), so the extra method is refused at the impl (concrete and generic alike), is not registered on the type, and a call site spelling it reads the ordinary no-method diagnostic (E0206) |
| `E0223` | type checker | inline enums | an enum on the inline layout (every payload a non-heap type, the widest variant a tag word plus two payload words) is placed where the group cannot live: a dynamic collection element (Array, Map or Set slots are reference-sized words; the inline array layout has not landed yet), a closure capture (the environment stores reference-sized slots), a `dyn Trait` box (the box stores one reference), or an export/extern boundary (the host ABI carries single values and heap pointers); the boxing alternative — a plain struct holding the value — is named in every message |
| `E0900` | emit | RC balance tripwire | internal: the RC balance verifier disagreed with the inserted counts — a compiler bug, never caused by user input |
| `W0200` | type checker | warnings (fallback) | warnings: field-less structs, discarded `if` values, unreachable match arms |
| `W0201` | type checker | naming style | a declaration breaks the style guide's naming laws: an underscore inside a function, method, parameter or local name; a type, trait or enum member that is not PascalCase with acronyms capitalized once |
| `W0202` | type checker | deprecation | a deprecated builtin alias: the legacy bare constructor spellings `array_new`/`map_new`/`set_new`/`bytes_new`, which the `Type.new()` sugar (`Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()`) replaces — the aliases resolve only inside the standard library's own files (elsewhere the name refuses, E0205, with the sugar named), so the lint's voice is the std tree's |
| `W0203` | language server | camelCase law | a value or function name that starts uppercase — the camelCase law of the style guide, served by the language server's lint voice over the open buffer |
| `W0204` | language server | discarded statement values | an expression statement's non-unit value is computed and dropped — the lint voice continues the checker's `if`-without-else warning over the other statement shapes |
| `W0205` | language server | float equality | exact `==`/`!=` between two computed float operands, where rounding makes equality almost never hold |
| `W0206` | language server | reference cycles | a store that ties a reference-counted object to itself — the one self-reference the write site can check; reference counting cannot free a cycle |
| `W0207` | type checker | struct reference cycles | the struct field-type graph has a strongly connected component of size > 1 whose every edge is a strong field — instances linked through mutual strong fields can form a cycle reference counting cannot free; the diagnostic names the back edge to make `Weak[B]` |
| `W0208` | documentation | missing doc paragraphs | a `pub` item — fn, struct, enum, trait or const — with no `///` paragraph directly above it; the lints ride `rho lint` and the language server, never a plain compile, and the fix inserts a skeleton |
| `W0209` | documentation | module example coverage | a std unit whose header `///` run carries no fenced `rho` example — the tested-examples law compiles and runs the block; the std suite gates on it |
| `W0210` | style lint | manual index loops | a `let mut i = 0; while i < xs.len() { ... xs[i] ...; i += 1 }` loop pacing itself by hand, where `for i in 0..xs.len()` is the language's own spelling; `rho lint --fix` rewrites the provably safe shapes |
| `W0211` | project driver | module shadowing | a local binding named like an imported module — the fixed resolution order answers the binding first, so the file's later `mod.` chains read the binding; the diagnostic names the import-alias fix |
| `W0212` | type checker | redundant widening casts | a scalar cast the implicit widening absorbs — the value already widens to (or already carries) the cast's target where it flows (a slot, a binary operand, a comparison); the lint rides `rho lint` and the language server, and the fix deletes the `as T` text |

A phase stops reporting after 100 diagnostics and appends one `E0008` note ("too many
diagnostics; stopped reporting after 100"), so pathological input produces a bounded
report and a bounded run. Messages follow one style: sentence case, identifiers and
types in single quotes, `expected X, found Y` for syntax, and a repair hint wherever
the fix is not obvious from the span. Message wording never changes a code's family,
and renumbering keeps messages byte-identical — the pins assert both.

The CLI's `--diagnostics json` (on `rho build` and `rho check`) prints the report as a
JSON array (file, line, col, severity, code, message); a diagnostic the compiler proved
derivative of an earlier error also carries `"downstream": true` — additive, the list
never filtered — and a failed `rho check` closes with a per-file tally on stderr whose
header splits the count when followers exist (`2 errors in 2 files (1 root, 1
downstream)`). The pretty `rho check` report also closes with one note per distinct
code — `note: E0200 type-error — docs/errors.md#E0200 (rho --explain E0200)` — the
anchor of the generated errors page, and `rho --explain <CODE>` prints the registry
row itself (summary, cause, fix, example, reproducer and the same link).

## 6. Roadmap

- **0.1: close the gaps.** Output, strings, generic types, closures, `for` loops,
  multi-file programs, tuples, the predefined operator traits, `for` directly over a
  `Map`, and `dyn Trait` trait objects have landed, each with its tests; the CLI grew
  manifest-based projects (`rho init`, `rho package`) with path dependencies — the
  toolchain's std included as the builtin dependency every host registers, so
  `import "std/json";` works in the CLI, the language server and browser bundles
  alike — the language grew indexing sugar, loop labels and `for` with an index, and
  the packages are prepared for npm (pack-level release gate; publishing
  awaits the owner's word).
- **Self-hosting is a long-term option, not the 0.2 goal.** The "compile rho with rho" plan
  is retired: a self-hosted compiler is a wasm program with its own start-up, size and
  iteration costs, traded against the property the toolchain is built on — the whole
  toolchain runs anywhere JavaScript runs. The option is re-evaluated against the
  browser-compiler property once the WebAssembly story meets the release gates
  (`spec/charter.md`).

## 7. Modules and WASI

A compiled rho module is one standard WebAssembly module with linear memory. It
interacts with the world through exactly two channels: the WASI preview1 calls
its own shape requires, and the `pub fn` exports (with their typed boundary) a
host calls. Nothing else crosses: no rho-specific import is required to load or
run a default-built module, and a host that understands wasm plus the handful of
WASI calls the import section names understands the whole module.

### From project to module

Inside a project — the manifest, the root file, the imported files and the path
dependencies (§4) — the compiler flattens every reachable file into one module.
The toolchain's std rides the same law: `import "std/json";` routes into the
std directory the host ships (§4's builtin dependency), and its units flatten
in like any other import — nothing std-specific survives into the module.
`pub` marks an item as its module's surface — visible to importers, listed by
`rho doc` — in every file, on a function, a struct, an enum, a trait or a
constant alike. In the root file of a program or library build, `pub fn`
additionally exports to the host:

- A root `main` becomes two exports: `main` itself, and `_start`, a
  WASI-command wrapper that calls `main` and relays a status-returning `main`'s
  result through `proc_exit`, truncated to the low byte — the exit status a
  POSIX process would carry. A `main -> unit` returns without calling
  `proc_exit`, which an engine reads as success.
- Every **root-file** `pub fn` becomes an export under its own name, its
  signature restricted to the boundary value set:
  - the scalars, plus `string`, `Bytes` and `Array[byte]`, which cross as
    pointer and length through the module's exported
    `rho_abi_alloc`/`rho_abi_free`;
  - the typed scalar arrays `Array[i32]`, `Array[i64]`, `Array[f32]`,
    `Array[f64]`, `Array[bool]` and `Array[char]`, which cross by copy under
    the same contract — the same 24-byte array object the module's own arrays
    use, len/cap in elements, the data buffer at the kind's slot width (4-byte
    word slots for i32/f32/bool/char, 8-byte slots for i64/f64), each element
    kind its own boundary kind code. Under the generated glue's `[web.views]`
    opt-in — the byte kinds' own view configuration, per export and per value
    — a typed-array result crosses as a zero-copy view instead: the exact
    typed class over the payload region (`Int32Array`, `BigInt64Array`,
    `Float32Array`, `Float64Array`, `Uint32Array` for the code points; the
    data buffers are 8-byte aligned, so every slot width views legal), valid
    until a call that may grow memory and host-owned until the glue's
    `release(view)`. `Array[bool]` cannot cross as a view — JS has no boolean
    typed array, and a plain `boolean[]` cannot alias module memory — so it
    stays copy-only and the configuration refuses it by name;
  - rho_abi v1's composite kinds `struct`, `enum`, `Option[T]` and
    `Result[T, E]`, which cross as the heap objects they already are, shaped
    by the section's own records through `rho_abi_alloc_obj`/`rho_abi_free`
    (the typed arrays cross nested inside them, a struct field included). A
    recursive composite — a struct or enum whose fields cycle back to it,
    directly or through other composites — stays outside too: a boundary
    record spells its shape inline (every field and payload slot with its
    absolute offset), so a cycle has no finite record to write, and the
    boundary walk refuses the type with the standard E0201/E0202 instead of
    recursing. A heap-element array (`Array[string]`), a `Map` or `Set`, a
    fn type, a nested `Result` and an `Option[Option[T]]` stay outside, and
    anything richer is rejected at the build, naming the parameter.

  A `pub fn` in an imported file or a dependency stays internal: import it and
  reach it through the root's own exported API. The export role rides the root
  file alone — the file a host compiled for is the file whose API a host
  sees — while `pub` itself keeps its one surface meaning everywhere.
- Every module exports `memory` and the leak counter `__rho_live_objects`
  (`() -> i32`): a host's exit-time leak check is one call.
- Custom sections: a standard `name` section (module and function names, for
  engines' crash reports) and rho's `rho_abi` section — format version 3
  (`RHO_ABI_VERSION`; v2 added the parameter source names, v3 recorded
  the Option/Result slot offsets — the packed enum variant makes a payload
  slot's offset width-dependent) —
  carrying the compiler version, every export's boundary signature (the
  composite kinds carry their shape records: name, size, type tag, fields
  and variants with absolute offsets, Option/Result their
  `offset`/`okOffset`/`errOffset` — recorded by the producer, read by a
  consumer, never recomputed; each value carries its source name),
  and the import surface (one entry per
  reachable `extern`). The section is what the generated declarations and
  glue are derived from, and what lets a host reject
  a mismatched module (`RhoAbiMismatch`) instead of misreading its memory.
  The versioning law for this section lives in `spec/versions.md`.

A library build — no `main` anywhere — exports its `pub fns` and those helpers
and nothing else: no `_start`, and no `proc_exit` (a library is not a program;
nothing runs by itself). What it imports is decided by the same reachability
walk as a program's, with the pub surface as the roots: a pure
library instantiates from the empty import object, and a pub fn that prints,
reads or calls a host extern brings exactly the import it needs (pinned in the
probe's parity leg: a printing pub fn carries `fd_write`, a clock-reading one
carries `rho_clock.*`); the table below states the walk.

Because every import — std included — resolves at compile time, a std-using
program is not a special case downstream: its import section names only the
WASI calls its own shape needs, and the same bytes run in every engine below
with the same output and exit status. `tools/wasi-interop.mjs` builds such a
program with the real CLI and pins it under `rho run --wasmtime`, plain
`wasmtime run`, node:wasi and the browser shim; the CLI suite pins the same
flow through `rho run`/`rho test --wasmtime` on std-importing sources.

### What a module imports

One reachability walk decides every row of the import table. The roots are
`main` for a program build and the root file's `pub fns` for a library build;
each import appears exactly when a reachable function needs it, and nothing
else ever enters the section. All of it is `wasi_snapshot_preview1` unless the
source declares otherwise:

| import | when |
|---|---|
| `proc_exit` | a program's `main` returns a status (`-> i32` or `-> i64`); the `_start` wrapper relays it. Never in a library build |
| `fd_write` | a reachable function prints (`print`/`println`/`eprint`/`eprintln`) — program or library alike |
| `fd_read` | a reachable function reads (`readLine()`) |
| `rho.oom` | **only** built `oom = "hook"` with allocation reachable — a non-standard, opt-in import |
| `rho_clock.*` | **only** a reachable clock extern — std/clock's pair (`monotonicMs`/`wallEpochMs`, spelled `clock.`-qualified when declared in an imported unit); hosts provide the pair or refuse the module naming it, the loud refusal every extern gives |
| `(module, field)` per reachable `extern` | the source declared `extern "env" fn ...;` **and** a call reaches it — a dead extern contributes nothing; never WASI |

The same walk answers the edge cases, and the probe's parity leg pins each
shape by name: a program that imports std/clock but never calls it carries no
clock import at all; stdin and the clock together ride one module whose section
holds `fd_read`, `fd_write`, `proc_exit` and the clock pair; a `--lib` build
with a reachable clock extern keeps the clock import while `proc_exit` stays
gated off with the rest of the program surface.

The default out-of-memory report needs no import: the module fills its trap
record and traps, the way any other runtime failure reports. `oom = "hook"` is
the opt-in that trades that trap for a catchable host throw — and because it is
not a WASI call, a hook-built module runs only in-process: `rho run --wasmtime`
refuses it before any engine is spawned, and plain `wasmtime run` cannot load
it — its loader reports `unknown import: rho.oom has not been defined` (pinned
in the probe). The hook-built module imports `rho.oom` and nothing else in the
`rho` namespace; a default-built module imports nothing there, so no host ever
needs a `rho` import object unless it asked for the hook.

An `extern` declaration is not WASI: it rides the import section under the
(module, field) pair the source wrote (`extern "env" fn scale(...)` imports
`env.scale`), and the host supplies the function. A module with externs is
therefore not a plain WASI command — `wasmtime run module.wasm` refuses it
(`unknown import`) — and the same module still runs everywhere with no special
machinery: any host that merges `{env: {scale: ...}}` into its import object
(node:wasi, a browser shim, a custom embedder) gets the callback round trip.

### The build report (`rho build --report`)

`rho build --report` answers "why is my module this large, and what does it
carry" with one measurement pass over the emitted module — never a model of
it. A summary line carries the module's total bytes, the code section's
total with its body count, and the data section's total; then the string
pool's distinct literals and their bytes, the imports in section order, the
reachable externs beside the dropped ones, and the names the tree-shaking
removed. The body list follows the code section's own order — the
demand-included runtime helpers first (`rt` lines), then the kept user
functions in IR declaration order (`fn` lines), then the `_start` wrapper —
and every `fn` line carries the chain of reasons the tree-shaking kept it:
the root step is `main (program entry)` or `<name> (export)`, and each
further step names the discovering edge — `helper (called by main)`,
`body (closure in helper)`, `impl (vtable in caller)` — the reachability
walk's first-discovery path, root first, ending at the function's own
direct reason. A multi-file build closes with a per-unit split resolved
from the declarations' composite-source offsets: each source file's own
kept bodies and bytes (the root file's paths as given, the imports'
lexically joined); runtime helpers are the runtime's own code and are not
attributed to units.

`--report=<file>` writes the same text to the file (`-` and the bare
`--report` both mean stdout); the text is machine-stable — every fact sits
on a line with a fixed prefix (`fn `, `rt `, `unit `), and the
per-function weights are the code section's own entry sizes (the body's
LEB size prefix plus the encoded body), so the entries plus the one count
prefix sum to the section's payload and the header line's total to its
encoded size — a property the compiler pins against a plain decode of the
module. `rho build --report=<file> --compare <prev>` reads a previous
report and prints the per-function byte deltas over it: changed functions
first (`cmp <name> <old> -> <new> (<±delta>)`), then the added and removed
names, with the totals on the header line; only movement is listed. The
report is measurement only — a reported build emits bytes identical to an
unreported one — and `--lib` refuses the pair: the artifact set is the
shape.

### The run report (`rho run --report`)

`rho run --report` answers "why is my loop slow, and where do allocations
happen" over a real run. The run recompiles the program with the run
instrumentation on: a counter region in linear memory — three i32 words
per kept user function (allocations, dups, drops), reserved between the
static data and the bump heap — and one balanced increment after every
site the function's own code allocates through (an object construction —
struct, enum, closure, trait object, concat result — or a call to an
allocating runtime helper: a constructor, a push growth, a hash-table
insert) or moves a reference through (`rho_dup`/`rho_drop` and their weak
twins, the inlined element-access sites included). Attribution follows the
code: an allocation or RC op counts in the row of the function whose
emitted code executes the site — a callee's internal traffic stays in the
callee's row and a caller's `call` never double-counts it — and
allocations inside the runtime's own helpers (a receiver drop inside
`rho_str_len`, the disposal walk) stay unattributed: they are the
runtime's work, and the counters measure user code.

After a main call that returns, the host reads the counter table through
the exported memory and prints the run report to stderr — never to the
program's stdout, which stays byte-exact: the exit-time live-object count
(the same `__rho_live_objects` the leak checks read), then one
`counters <fn> <allocs> <dups> <drops>` line per function whose counters
moved, in table order; functions whose whole row stayed zero fold into one
`quiet N` line, and a run that moved nothing at all prints `counters
none`. A run that traps ends before any report. `--report` shapes
compilation, so it refuses beside a compiled module and beside
`--wasmtime` — the counter table is the in-process engine's to read — and
it is a debugging build: it pairs with the debug checks, it does not
replace them, and a release build never sets it.

### The host clock

rho's one blessed extern namespace is the clock. `std/time` stays pure
arithmetic — every function a conversion of explicit values — and `std/clock`
is the unit its header promised: two externs under `rho_clock`,
`monotonicMs` and `wallEpochMs`, both `-> f64` milliseconds (monotonic from a
process-wide origin of no meaning; wall from the Unix epoch), wrapped as
typed values — an `Instant` for spans, `epochMs`/`epochSeconds` for stamps,
the RFC 3339 stamp of now through std/time's formatter — and `std/bench`
times batches of a closure over that reading. Which hosts provide the pair:

- `rho run` — by default, no flag: the built-in group binds the two
  functions to `performance.now()` and `Date.now()`. `--extern
  rho_clock=<module.mjs>` replaces it wholesale; `rho run --wasmtime`
  refuses a clock-reading module up front with the refused pairs named.
- A browser host through the compiler's run paths — the site's run worker
  and export calls bind the same pair for exactly the modules that declare
  it (`rhoClockImports` / `rhoClockGroupFor` in `@play-rho/compiler`; the
  mapping law is the CLI's: exact field first, then the plain name after an
  extern's `file.` qualifier).
- Anything else — plain `wasmtime run`, plain node:wasi, `rho test`'s
  in-process engine, a glue host that did not opt in — fails a
  clock-reading module at instantiation with the missing-import error
  naming `rho_clock.*`: the same loud, named refusal every extern gives.
  Nothing reads a silently zero clock.

The purity holds as for any extern: only a source whose REACHABLE externs
name `rho_clock` carries the import — a program that never reads the clock
instantiates with no clock group on any host. The whole matrix rides one
multi-unit program in the probe's parity leg (std/clock + std/bench + a
std-only unit + a user unit): its import section names the clock pair plus the
two WASI calls its shape needs, and the same bytes answer the identical stdout
under `rho run`'s built-in group, `--extern rho_clock=<table>`, plain node:wasi
with the group merged by hand, and the site's run worker — while the engines
that cannot link host functions (`wasmtime run`, `rho run --wasmtime`) refuse
it naming the pairs, and the exact table values flow identically through the
CLI's mapping and a hand-merged group.

### The browser recipe

A browser host does not polyfill WASI. The one-call form needs none of it:
`run(source, { stdin })` in `@play-rho/compiler` compiles, binds the shims,
calls `main()` and reports `{ exit, stdout, stderr }` — no module bytes
handled anywhere. A host that wants the module itself goes one level down and
supplies the used surface — the shim
in `@play-rho/compiler` (`instantiateRho` / `wasiImports`), about a hundred
lines: `fd_write` decodes the iovec bytes and hands text to a callback,
`fd_read` serves bytes from a read source (an end-of-input source is
`() => null`), `proc_exit` throws `RhoExit` carrying the status, and externs
come through an `imports` option keyed as the section names them — or through
`typedImports`, which marshals both directions so a callback sees natural JS
values (a decoded string, a copied buffer, a JS boolean) and never a
linear-memory address; the raw object stays for a host that wants the
pointers. The whole
preview1 namespace is never constructed; a module that neither reads nor prints
loads with a two-call shim and nothing more.

The site's pages run this shim inside a worker with a time limit — `runner.ts`
for program runs, the interop page's worker for one export call per message —
so visitor code cannot freeze the page, and the playground's export calls ride
the same worker. `rho build --web` generates a typed ES-module glue (`load()`
plus one validated method per export) built on the same shim, with the WASI
shims embedded exactly when the module's import section names them. The browser
consumes glue, shim, or raw `WebAssembly.instantiate` — all three are the same
contract.

A vite app takes the packaged form of the same story: `@play-rho/vite-plugin`
compiles
each `.rho` import with the builtin std dependency registered (so
`import "std/json";` resolves into the std directory `@play-rho/cli` ships),
its `stdRoot` option points that builtin at a vendored std or turns it off
(`null`), and the dev server compiles through the same code path as the
build — pinned in the plugin's suite, default and both options, dev included.

### The native recipe

The same artifact runs natively three ways (`tools/wasi-interop.mjs` proves
all three end to end, through the real CLI — a std-importing program included,
each engine pinned to the same stdout line and exit status):

- **Plain wasmtime** — `wasmtime run module.wasm`, no linker flags: a
  default-built module imports only standard WASI, so this is the contract, not
  a special case. The process exit status is `main()`'s return; stdout and
  stderr are the program's own. A runtime failure shows wasmtime's crash report
  (names from the `name` section, no rho source position — the trap record
  lives in memory wasmtime does not expose afterwards); the located `error:`
  lines are the in-process engine's. `rho run --wasmtime` runs the identical
  path whenever wasmtime is on `PATH`.
- **Plain node:wasi** — `new WASI({ version: "preview1" })`, instantiate with
  `getImportObject()`, call `_start`. No rho code anywhere in the consumer.
  With `returnOnExit: true`, `start()` returns the exit status instead of
  ending the Node process.
- **A minimal-shim host** — the browser shim's pattern, cut down to the calls
  the import section names (about fifty lines for `fd_write` + `proc_exit`):
  instantiate and call individual `pub fn` exports directly. Scalars cross as
  wasm values (`i64` as BigInt, `bool` as 0/1); a `string`/`Bytes`/
  `Array[byte]` parameter is allocated with `rho_abi_alloc(len, kind)`, its
  payload written inline at ptr+20 (strings) or behind the header's data
  pointer (buffers); a typed scalar-array parameter allocates the same way
  and fills element i at data + width*i (4 or 8 bytes per slot, by kind); a
  rich result comes back as the object's pointer, its
  length in the header at +12, copied out and released with `rho_abi_free` (a
  typed-array result gathered at the same stride). A
  clean call leaves `__rho_live_objects() === 0`; a trapped call strands its
  objects, so a host wanting a clean slate instantiates fresh — §4's abort law
  is the same law here.

### Library-author guidance

1. **Design the pub API in the root file.** Only root `pub fns` become exports;
   keep every signature inside the boundary table (the checker names the
   offending parameter otherwise). A dependency's `pub fn` is source-level API
   only — expose it through a root wrapper if a host must call it.
2. **`rho build --dts`** (or `dts = true` in `[build]`) writes the TypeScript
   declarations beside the module: one `export declare function` per pub fn —
   `number`/`bigint`/`boolean`/`void`, exactly as the boundary maps, with the
   section's own parameter names (`setPin(pin: i32, high: bool)` declares
   `setPin(pin: number, high: boolean)`; only a parameter the section does
   not name falls back to `argN`). Every non-scalar value — `string`,
   `Bytes`, `Array[byte]`, a typed scalar array, a composite — is one
   `number`: the heap object's pointer. The pointer law holds on both sides
   of the file, because these declarations are what a direct
   `WebAssembly.Instance` host codes against and what the wasm export takes
   is a pointer (a JS string passed bare would silently coerce to pointer 0,
   which is exactly what the `number` row refuses to type-check). The JS
   rows — `string`, `Uint8Array`, the plain-array-or-typed-array union on a
   parameter and the exact typed-array class on a result, the composite
   interfaces — belong to the `--web` glue's declarations, where a generated
   wrapper implements the protocol. Alongside them a module-named imports
   interface (`AppRhoImports` for module `app`) types the externs a host
   must supply. Every generated type name carries the module's name as a
   prefix, so two modules' declaration files import into one TypeScript
   source without colliding — and the module's name is a derivation law: the
   manifest's `module-name` when set, else the output artifact's basename
   without its extension (`-o out.wasm` names the types `OutRhoImports`).
   The declarations are a pure function of the module bytes (no `any`, compiles
   under `strict`); a module with neither exports nor externs writes none.
3. **Ship with `rho package`.** The archive carries the compiled module, the
   manifest, the declarations (when `dts = true`) and exactly the sources that
   produced the module — used dependency sources at their project-relative
   paths, each reached dependency's manifest beside them — so it unpacks into a
   project that rebuilds, byte-identically.
4. **TypeScript consumers get typed glue.** `rho build --web` writes an
   ES-module `load()` whose methods validate every argument before anything
   crosses — called bare it reads its sibling module itself, so the consumer
   names no `.wasm` path; the vite plugin covers the import-a-`.rho`-file
   flow. An `i64` parameter takes a `bigint` or a safe integer `number`
   (|v| ≤ 2<sup>53</sup> − 1 — the glue converts with `BigInt(v)`; anything
   else raises the `TypeError` naming the parameter), and an `i64` result
   answers `bigint`, exact past 2<sup>53</sup> where `number` would round —
   `Number(bigint)` stays the caller's choice. A consumer that prefers no
   generated code reads the same contract from the `.d.ts` and calls the
   exports raw.
