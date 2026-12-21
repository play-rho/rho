# rho ABI — rho-abi-1

The compiled module's contract: what a rho 0.1.x artifact is, what its bytes
mean, and what any host — `rho run`, a browser page, wasmtime, a language
runtime not written yet — must provide to load and call one. Every claim
here is read off the artifacts this toolchain ships today (the section
writer in the emitter, the ABI reader, the generated glue and the host
shims), and the conformance test at the end (`tools/abi-conformance.test.mjs`)
proves the section grammar of chapter 2 against a real compile. A claim this
document cannot make from the artifacts is not here; where a chapter's
subject is still in flight, the chapter states the current law and names the
delta in a short *in flight* note.

## 1 · Versioning and identity {#versioning}

**The two counters.** The ABI has a module-format counter and a document
edition, and they are not the same number.

- The **module format version** is the leading `u32` of the `rho_abi`
  section (`RHO_ABI_VERSION` in the compiler, `7` today). It is a separate
  counter from the package version, governed by spec/versions.md: it bumps
  when the section's layout or the meaning of anything in it changes
  incompatibly — a VALUE encoding, an export-kind semantic, a field's offset
  rule, the section grammar; an additive extension an old reader can step
  over may ride a package's minor. The layout was numbered 1..5 while the
  language was in development, renumbered to 1 as the first published ABI,
  and grew in place: v2 added the parameters' source names, v3 recorded the
  Option/Result slot offsets, v4 added the export parameters' trailing
  defaults, v5 added the module's wasm feature set, v6 added the module's
  capability set, v7 appended the exported-type table after the import
  table (the `#[export]` law's shape records, chapter 7). Each of those
  moves was additive — every existing field kept its place and meaning,
  and a v6 payload is a v7 payload without the final count byte — yet each
  still moved the counter, because the append moves the payload's end and
  the reading law (chapter 2) has an old reader refuse rather than step
  over: a v6 reader meeting a v7 section reads trailing bytes, which its
  own law calls malformation. The honest move is the renumber, never a
  skip; the counter only stays put when the extension is one an old reader
  genuinely passes over — a new name riding a count-driven list (the
  capability list, the feature set), a new entry the table's own count
  already carries.
- The **document edition** is this document, `rho-abi-1`. Its major tracks
  the compiler's major: the ABI contract is part of the compiler's published
  contract (spec/versions.md names "a change to the emitted module's
  contract — the memory model, the runtime export surface, the ABI" a
  compiler-major change), so an incompatible ABI move lands in a document
  whose major carries the compiler's, and a consumer that pins `rho-abi-1`
  is refused at load — never approximated — when the module's section names
  a format version it does not implement. Minor moves of this document are
  additive: new boundary kinds, new record fields, new chapters' detail.

**The toolchain's version is one number.** Every `@play-rho/*` package
carries the compiler's `VERSION` (spec/versions.md's one-version law). The
runtime package this ABI's core layer documents (`@play-rho/core`,
`packages/core`) exists at the toolchain's version since item 52's phase 2:
the package's law is the placement law — what the compiler emits calls to
is core, and the environment provides nothing there — and its generated
surface record (`packages/core/SURFACE.md`, rendered by
`tools/gen-core-surface.mjs` from the emitter's registry tables) enumerates
the runtime the emitter embeds, so the surface cannot drift from what the
compiler ships. The extraction is organizational: the bodies still ride
every module (chapter 3), the bytes are unchanged, and a loader does not
exist. *In flight:* the emitter's source of truth moving to rho (the
reference implementation stays the emitter's tables until item 52's phase 3
ships core.builtins in rho source; the dynamic `rho.core` shape is phases
4–5).

**The section.** Every compiled module carries one wasm custom section
(section id 0) named `rho_abi` — the metadata block a host reads first.
Where several custom sections name themselves `rho_abi`, the first decides.
The section is self-describing: a host that reads nothing else can spell
every export's and every declared extern's boundary signature (chapter 5),
probe the wasm feature tiers the code needs (chapter 8's feature law), and
answer "what does this module need" from the capability list (chapter 8).

## 2 · The `rho_abi` section grammar {#section}

The payload is a fixed field sequence, little-endian throughout. Primitive
encodings: a **u32** is an unsigned LEB128; an **s32**/**s64** is a signed
LEB128 (sign-extended); an **f32**/**f64** is four/eight IEEE-754 bytes; a
**name** is a u32 byte length followed by that many UTF-8 bytes; a **byte**
is one byte; a **bool** is one byte, 0 or 1.

```text
section    = version compilerVersion features capabilities exports imports types
version    = u32                        ; the module format version (7)
compilerVersion = name                  ; "" when the producer recorded none
features   = u32:n name^n               ; the wasm feature tiers, canonical order
capabilities = u32:n name^n             ; tiers first, then host groups
exports    = u32:n export^n
export     = name kindByte paramCount param^n hasResultByte result?
kindByte   = 0 (fn) | 2 (memory)
param      = VALUE name hasDefaultByte default?   ; default: exports only
default    = defaultRow                 ; see below
import     = name name paramCount param^n hasResultByte result?
             ; the two names are the (module, field) pair the wasm
             ; import section carries — no defaults on an import
types      = u32:n typeValue^n         ; the #[export]-annotated types (v7)
typeValue  = structVALUE | enumVALUE   ; only the two composite kinds
```

The export list mirrors the wasm export section's order; the import list is
the module's reachable `extern` declarations in declaration order — the
compiler's own plumbing imports (the WASI shims, `rho.oom`) are never
recorded: they are the runtime's, not the source program's surface.

**The exported-type table** (v7) closes the payload: one u32 count, then
that many VALUE records — each kind 4 (struct) or 5 (enum), the same record
payload a signature's composite value spells, with the same recorded
offsets. The rows are the module's `#[export]`-annotated types in the
deterministic definition order — the structs in declaration order, then the
enums in declaration order — so a host constructs an annotated type through
`rho_abi_alloc_obj` even when no export's signature mentions it (chapter 7's
law). A type the closure law refused never reaches the table, so only the
two composite kinds can appear and a reader that meets any other kind there
refuses the section. A module that annotates no type writes the zero count
alone — one byte. The payload ends at the last type row; trailing bytes mean
the section is not the one this grammar defines, and a conforming reader
refuses it.

**A VALUE** is one kind byte plus the kind's own payload. The kind byte is
the same number chapter 7's allocator takes as its `kind` argument.

| Code | Kind | Payload after the byte |
| --- | --- | --- |
| 0 | scalar | `name`: the rho prim name (`"i32"`, `"byte"`, ...) |
| 1 | string | nothing |
| 2 | bytes | nothing |
| 3 | array-byte | nothing |
| 4 | struct | `name`, `size:u32`, `tag:u32`, `u32:n`, then per field: `name`, `offset:u32`, VALUE |
| 5 | enum | `name`, `size:u32`, `tag:u32`, `u32:n`, then per variant: `name`, `u32:p`, then per payload slot: `offset:u32`, VALUE |
| 6 | option | `size:u32`, `tag:u32`, `offset:u32`, inner VALUE |
| 7 | result | `size:u32`, `tag:u32`, `okOffset:u32`, `errOffset:u32`, ok VALUE, err VALUE |
| 8..13 | array-i32, array-i64, array-f32, array-f64, array-bool, array-char | nothing — the element type IS the kind |

The composite kinds spell their own shape so a host builds and reads the
module's heap objects without re-implementing the layout rules: the
`size` and `tag` are the arguments chapter 7's `rho_abi_alloc_obj` takes,
the field and slot offsets are absolute from the object start and recorded,
never recomputed (v3's law — the packed enum variant makes a payload slot's
offset width-dependent). Struct fields begin at +12; enum payload slots
begin at +12 with the variant riding the type-tag word's high half
(chapter 4). A nested VALUE recurses with the same grammar; a conforming
producer's shapes are finite by construction (fields embed by value, and a
recursive type is refused at the checker).

**A default record** (v4, export parameters only — an extern refuses
defaults) is a row byte: 0 scalar (the prim name, then the value in its own
width — `bool` as a byte, `i64` as s64, `f32`/`f64` as IEEE bytes, `u32` as
its s32 bit pattern read back unsigned, every other 32-bit scalar as s32),
1 string (a length-prefixed UTF-8 name). It is the folded constant the
parameter fills at call sites that omit it, and the value the generated
glue fills an omitted JS argument with.

**The reading law.** A conforming reader walks the custom sections
bounds-checked and never guesses: a module without the section, with a
truncated or otherwise malformed one, an unknown kind byte, or a format
version other than the one it implements reads as *no section* (the full
reader answers undefined; the version-only fast path answers nothing to
act on) — and a host that instantiates refuses a present-but-mismatched
version loudly, naming both numbers, instead of reading a future module's
memory wrong. The version guards the whole binary contract: trap-record
layout, heap header shape, export signatures.

## 3 · Memory and heap {#memory}

**The layer this chapter describes is core's.** Every function, layout and
region below is `@play-rho/core`'s surface: the compiler emits calls to
these names and embeds their bodies in every module it builds, and the
package's generated surface record (`packages/core/SURFACE.md`) enumerates
the registry — the fixed runtime's call graph, the demand-included helper
families, the boundary membership the exports follow, the fixed
low-memory constants — rendered from the emitter's own tables so the
record cannot drift from the artifact. Inclusion is demand-driven: a
module carries the smallest subset of the registry its own shape closes
over, never more; what a given program's module actually carries is
readable from its `name` section. Nothing in this chapter changed with the
package's extraction (item 52 phase 2) — the extraction moved no byte, and
the compiler's standing byte pins hold.

**Linear memory.** A non-threads module defines one wasm linear memory and
exports it as `memory`; a threads build defines none and imports the shared
one under `rho.memory` (chapter 6). The memory's low region is the
runtime's, fixed and documented so a host can read the state it describes:

| Bytes | Contents |
| --- | --- |
| 32..45 | stdio scratch: one iovec (32..40), the count the last syscall reported (40..44), the newline byte (44..45) |
| 64..1084 | the number formatter's working area |
| 1084..1736 | the interpolation spec formatters' working area |
| 2048..2056 | raw hash-table key staging |
| 2056..2088 | direct print staging (one line's digits or UTF-8 bytes) |
| 2560..2568 | stdin queue state: unconsumed byte count (2560), end-of-input flag (2564) |
| 2688..3712 | the stdin queue's byte buffer (1024 bytes) |
| 3712..3840 | free-list head table: one LIFO head word per size class, 32 classes |
| 3840..3864 | the trap record (below) |
| 3864..3876 | drop-stack state: base address (0 = never reserved), live count, capacity |
| 3876..3888 | shadow-stack state (debug builds only): base, live count, capacity |
| 3892..3904 | alloc-log state: table base, capacity, live count, tombstone count |
| 3904..4096 | the source name: u32 byte count, then the entry source path's UTF-8 bytes (capacity 188; no path reads 0) |

Above 4096 sits the static data — the string literal pool first, then the
shape tables an instrumented build adds — and above it the bump heap, whose
base the allocator records in its global. A host reads none of this except
through the state the table names (the trap record, the shadow stack, the
leak counter); the scratch and formatter cells are only meaningful between
a call into the module and the host call it makes.

**The object header.** Every heap object is an 8-aligned block whose first
twelve bytes are the header: the strong reference count at +0 (i32), the
weak reference count at +4 (i32), the runtime type tag at +8 (u32 — for an
enum, the low half is the type id and the high half the variant index,
packed `typeId | (variant << 16)`). Payload begins at +12. A fresh
allocation enters with strong count 1 and weak count 0. Static-pool
literals are immortal: their strong word carries the sentinel 0x7fffffff,
the reference bookkeeping treats them as immortal by address range (a
pointer below the heap base is never counted or freed), and dropping one is
a no-op.

**The allocator.** `rho_alloc` is the module-internal allocator (not
exported; the boundary sees chapter 7's `rho_abi_alloc`): it rounds the
request to 8 bytes, serves it from the free-list class the size lands in or
bumps the heap for the full class size, zero-fills the payload, writes the
header, and increments the live-object counter. There are 32 size classes —
8-byte steps 16..56, 16-byte steps 64..128, 32-byte steps 160..256, then
powers of two 512 B..32 MiB; a request above 32 MiB bypasses the table (it
bumps its exact size and is never recycled — the free lists only hold what
a class indexed). A pop takes the exact class only —
no splitting — and a popped block's payload is zeroed like a fresh one.
The live-object counter is the leak law: it increments on every allocation
and decrements exactly when a block is recycled (the last of its strong and
weak counts to reach zero), and every module exports `__rho_live_objects()`
answering it, the exit-time check a conforming host runs. A block whose
strong count reached zero but whose weak count has not stays addressable
(its contents disposed) and is not recycled until the weak count drops too.

**Built-in object layouts.** Payload offsets, from the header:

| Object | Payload layout |
| --- | --- |
| string | len at +12 (u32), capacity at +16 (bit 31 set when all bytes are ASCII — masked off for the size), UTF-8 bytes inline at +20; block size `align8(20 + cap)` |
| Bytes, every array | 24-byte object: len at +12, capacity at +16, indirect data pointer at +20 (element i at `data + i` for byte-packed forms, `data + width*i` for typed arrays) |
| Map, Set | 40-byte object: len +12, capacity +16, slot-array pointer +20, used slots +24, slot byte size +28 (16, or 24 when the value is an i64/f64), modification counter +32, control-byte array pointer +36; each slot: ctrl word, 8-byte key, value word |
| closure | the function-table slot at +12, capture slots from +16 |
| struct | fields in declaration order from +12, each at its natural alignment |
| enum | variant packed in the +8 word's high half, payload slots from +12 |

**The trap record.** At 3840, six u32 words a checked runtime failure
writes just before the `unreachable` that traps: kind at +0 (0 = nothing
pending, so a nonzero kind means the record is complete), then three
operands and the message pointer/length pair:

| Kind | Meaning | index | length | offset | msgPtr/msgLen |
| --- | --- | --- | --- | --- | --- |
| 1 | index out of bounds | the offending index | the collection length | the access site | 0 |
| 2 | out of memory | the size that did not fit | 0 | 0 | 0 |
| 3 | integer division fault | the divisor's low 32 bits | the dividend's low 32 bits | the division site | 0 |
| 4 | stack budget exceeded | the budget in bytes | the bytes charged so far | the entry function's declaration | 0 |
| 5 | assertion failure | 0 | 0 | the call site | the message bytes' address and length |
| 6 | extern result allocation failure | 0 | 0 | the extern call site | 0 |
| 7 | `main` returned Err | the payload string's address when E is string, else 0 | 0 | the site that produced the Err | 0 |
| 8 | `unwrap()` on None | 0 | 0 | the call site | the fixed message "unwrap on None" |
| 9 | integer overflow (debug builds) | the right operand's low 32 bits | the left operand's low 32 bits | the operator's site | 0 |
| 10 | negative constructor count | the count as computed | 0 | the call site | 0 |
| 11 | Map/Set mutated during iteration | the recorded generation | the counter read | the loop's site | the fixed message "map changed during iteration" |

The record is write-on-trap: nothing resets it during a run, `main`'s
prologue stores kind 0 at entry (so a re-entry never sees a stale record),
and the bytes survive the trap for the host to read — the trap record, like
the shadow stack, is engine-independent state in linear memory.

**The shadow stack** (debug builds only) is the call stack a host can read
after a trap: state cells at 3876 (the entries' heap base — 0 marks a
release build, which is how a host tells the builds apart — live count,
capacity), each entry 12 bytes: the CALLER function's name pointer and
byte length, then the call site's source offset. Every IR-level call pushes
before anything that can trap; every return path pops; a trap unwinds
without popping, so the frames in flight survive for the host.

**The frame budget.** With the stack-budget check on (the default), every
function prologue charges its frame — its own slots and peak operand-stack
depth plus the fixed 448-byte engine-overhead charge — against the budget
(default 512 KiB) held in the runtime's stack global, and traps with kind 4
past it; every return path discharges the same. `main` and every exported
`pub fn` reset the counter to zero at entry, so a trapped call cannot
poison the next host entry.

## 4 · Types and layouts {#types}

**Scalars.** The boundary scalars are `i32`, `i64`, `f32`, `f64`, `byte`,
`u32`, `u64`, `u16`, `u8`/`i8`, `i16`, `bool`, `char` — each crossing the
wasm boundary in its natural width (`byte`, `bool` and `char` ride an i32;
`char` is its Unicode scalar value, never a surrogate). `i64`/`u64` ride
one wasm i64.

**Runtime type tags.** Tags 0..10 are reserved for the built-in heap
objects: 0 string, 1 the scalar array, 2 the heap-element array, 3 Bytes,
4..7 the four Map key/value heap shapes, 8..9 the two Set shapes, 10 the
byte-packed array. Every named type a module declares — structs, enums,
tuples, closure capture layouts — mints the next id from 16 in its own
compile; the supply is capped at 65536 (the tag word's low half), and
exceeding it is a compile-time crash, never silent corruption. IDs are
per-module: generics monomorphize per module — each instantiation of a
generic gets its own layout and its own id, and the section's composite
kinds carry the canonical mangled key (`Pair[i32, string]`) so a consumer
spells the type without re-deriving it. *In flight:* the shared registry a
dynamic link deduplicates ids through is phase 5; today every module owns
its id space, and cross-module calls do not exist (chapter 6).

**Tuples** are structs: anonymous, positional fields named `"0"`, `"1"`,
..., same heap layout, same reference-counting, same disposal walk; the
canonical name is the spelled type (`"(i32, string)"`). A **value struct**
is not a heap object at all — it rides one wasm local per scalar member,
laid out in field-declaration order, and never crosses the host boundary as
a composite (the checker refuses it with the rest of the non-boundary
shapes). A **closure** object carries the function-table slot at +12 and
its captures from +16; a **dyn** (trait-object) value is the closure object
of its witness, so a dyn box shares its witness's layout and id.

**The layout law** for struct fields and enum payload slots is the one
chapter 2's composite VALUE kinds record: fields in declaration order from
+12, each at its natural alignment (an 8-byte scalar or an 8-byte-wide
payload keeps it); an enum's variant rides the +8 word's high half and its
payload slots begin at +12. `Option[T]` and `Result[T, E]` are the built-in
enums they lower to: Some is variant 0, None variant 1 (`tag | (1 << 16)`
in the +8 word), Ok variant 0, Err variant 1; the section records each
payload slot's absolute offset so a host never re-derives the
width-dependent placement (an 8-byte inner keeps its natural alignment at
+16).

## 5 · Values across the host boundary {#values}

A boundary value is one of the shapes this table maps; anything else (an
array of non-boundary elements, a Map, a Set, a function type, a value
struct, a weak reference, a recursive composite) is outside the boundary set
and the checker refuses a signature that carries one. One table, every cell
round-trip-tested by the glue's suite:

| rho | JavaScript | Generated declaration |
| --- | --- | --- |
| i32, byte, u32, u16, i8, i16 | number (range-checked) | number |
| i64 | bigint, or a safe integer number on a parameter | bigint \| number (param); bigint (result) |
| u64 | bigint (0..2^64-1, the unsigned reading), or a safe integer number on a parameter | bigint \| number (param); bigint (result) |
| f32, f64 | number (NaN and ±Infinity pass) | number |
| bool | boolean | boolean |
| char | code point number, or a one-character string under `[web.chars]` | number \| string |
| unit | undefined | void |
| string | string (UTF-8 on the wire) | string |
| Bytes, Array[byte] | Uint8Array — copied out by default, a zero-copy view under `[web.views]` | Uint8Array |
| Array[i32] | number[] \| Int32Array in; copied elements out as an Int32Array the host owns — or a zero-copy Int32Array view | Int32Array |
| Array[i64] | (bigint \| number)[] \| BigInt64Array in; copied or viewed (BigInt64Array) | BigInt64Array |
| Array[f32] / Array[f64] | number[] \| Float32Array/Float64Array in; copied or viewed (the exact class) | Float32Array / Float64Array |
| Array[bool] | boolean[] both ways (no view: JS has no boolean typed array) | boolean[] |
| Array[char] | number[] \| Uint32Array (code points) in; copied or viewed | Uint32Array |
| struct S | plain object, field by field, nested included | interface S |
| enum E | payload-less variant: the variant name as a string; payload variant: a tagged object `{ tag: "name", f0, f1 }` (payload fields are positional — rho payloads carry no names) | discriminated union |
| Option[T] | Some → T, None → null | T \| null |
| Result[T, E] | Ok → T, Err → throws RhoError (runtime `name` "RhoError", payload the converted E); a parameter takes T or a RhoError handing an Err arm back | T (`@throws`); param T \| RhoError\<E\> |

The unsigned readings are the boundary's law, not a convenience: a `u32`
result reads back 4294967295 for the all-ones word, never -1, and the
validation refuses the signed spelling on the way in. An i64 parameter
accepts a safe integer number (inside the i64 range by construction) and
the glue converts with `BigInt(v)` before anything crosses.

**The composite law.** A struct, enum, Option or Result crosses as ONE i32 —
the heap-object pointer it already is. On the way in, the host allocates
the shell with the module's `rho_abi_alloc_obj(size, tag)` (the shape
record's own numbers, chapter 7), writes the fields or payload slots at the
offsets the section names (a heap-typed field is itself an object allocated
first, recursively), and hands the pointer over — the module owns the
object from the call on, its ordinary reference-counting releases the
whole tree, and a parameter object needs no host-side free. On the way out,
the host reads the shape, copies what it needs, and releases the root with
one `rho_abi_free(ptr)` — the runtime's disposal walk frees the nested
objects. A host that never frees leaks (the leak shows in
`__rho_live_objects`); a host that frees twice corrupts the heap the way a
double `drop` in rho would. The boundary's refusals keep the round trips
honest: a nested Result stays outside the set (an Err has no throw to ride
inside an object), an Option does not wrap an Option (both arms would read
as null).

**The raw-pointer protocol is implementer territory.** The `rho_abi_*`
accessors are the wire protocol between the generated glue and the module —
and the law a non-JS host or a self-hosted runtime implements. They never
appear in a `.d.ts` and never in the user guides: users get the classes and
functions the generated declarations spell (every exported type a JS class
constructible through `Type.new(...)`, fields as accessors — views under
`[web.views]` for contiguous fields — composites as the plain objects and
tagged objects of the table above), and the guide teaches only those.
*In flight:* the class-per-type surface (every exported type a JS class
constructed through `Type.new`) is item 52 phase 4's generated-file law.
Today the generated declarations spell the shapes: a `#[export]`-annotated
type joins the same declaration walk a signature's composite uses (a struct
as an interface, an enum as a discriminated union, interned through one
table so a type both annotated and signature-reached declares once), and
the `--web` glue exposes one method per export plus `liveObjects()`,
`release(view)` and `reset()` where the build carries them.

## 6 · Cross-module calls {#cross-module}

Today's artifact is **statically whole**: one module carries the program,
its runtime, and every dependency it imports — a multi-file `rho.toml`
project compiles its whole source closure into one module — and its wasm
import section names only host surfaces, never another rho module:

| Import namespace | When | Contents |
| --- | --- | --- |
| `wasi_snapshot_preview1` | a program that prints, reads or exits with a status | `fd_write` when it writes, `fd_read` when it reads input, `proc_exit` when it has a status-returning `main` (chapter 8) |
| `rho.oom` | hook-OOM builds with allocation reachable | `oom()` — the allocator's failure hook; trap-mode builds (the default) report through the kind-2 record and import nothing |
| `rho.memory` | threads builds | the one shared `WebAssembly.Memory` every instance and worker must receive |
| the extern namespaces | one entry per reachable `extern` declaration | the declared host functions (chapter 8); an uncalled extern contributes no import |

A module without I/O, without the hook and without a called extern loads
with the **empty import object** — the conformance path of chapter 10
exercises exactly this law with the three shims.

*In flight:* the dynamic shape is item 52 phases 4–5. `rho build --lib`
emits the library shape — a module whose imports name `rho.core` (a core
instance's exports) and the `<package>/<module>` keys of the modules it
uses, plus its loader, declarations and `abi.json` — and a consumer
instantiates the dependency modules first and hands their exports under
those keys. Until that lands, no rho artifact imports from another rho
instance, and this chapter's table is the whole import surface.

## 7 · Export naming {#naming}

The export surface has three classes, and the law separates them:

- **Specification names** — fixed by this document, never shortened:
  `memory` (chapter 3), `__rho_live_objects` (every module), `main` and its
  WASI-command `_start` wrapper (program builds), and the boundary
  allocators `rho_abi_alloc(len, kind)`, `rho_abi_free(ptr)`,
  `rho_abi_alloc_obj(size, tag)` — present exactly when the boundary needs
  them: a signature carrying a rich or composite value, or the exported-type
  table below (a table with any row exports `rho_abi_alloc_obj`; an
  annotated type with a rich member — a string, Bytes or buffer field or
  payload — exports the plain pair too) — and `rho_abi_reset()` (heap-reset
  builds). A scalar-only module in default mode carries none of them.
- **Entry exports** — the names the `#[export]` law puts on the boundary.
  `#[export]` on a root-module `pub fn` exports it under its rho name,
  verbatim; `#[export("jsName")]` renames it — the wasm export section, the
  section's export table and the generated declarations all carry the
  JS-facing name, while the rho-side name never changes: call sites and
  every rho reference keep the declared identifier, and the exported
  function is callable under both names from its two sides. `#[export]` on
  a root-module `pub struct` or `pub enum` exports the TYPE: its shape
  record joins the exported-type table (chapter 2), so a host constructs it
  through `rho_abi_alloc_obj` even when no export's signature mentions it,
  and the annotation roots reachability — an annotated type is kept,
  recorded and disposed by the module's ordinary laws even when the
  module's own code never names it (its Drop hook, when it declares one,
  rides along).
- **Source names** — the default mode's exports: a module that carries no
  `#[export]` keeps the entry-file rule — every root-module `pub fn` exports
  under its own name, verbatim. `main` is the program entry: a unit `main`
  returns to the engine through `_start` without a status; a
  status-returning `main` (`-> i32`) has its result relayed through
  `proc_exit` truncated to the low byte — the status a POSIX process
  exposes, and the one `rho run` exits with.

**The mode.** The mark decides the surface: a module with at least one
`#[export]` on a root item is explicit mode, and ONLY the annotated items
cross — a plain `pub fn` in such a module stays module-private. A module
without the mark keeps the default rule unchanged, so existing projects
move nothing. An imported module's `#[export]` names that module's own
surface; a program build never re-exports it.

**The closure.** Everything an export reaches crosses with it: every TYPE
an exported signature touches — a parameter, a result, a field, an enum
payload, an Option/Result inner, a generic argument, transitively — must be
`pub` (the private-in-public law: every type the ABI names and shapes is
the module's declared surface) and must carry only boundary members, the
table of chapter 5. An annotated type runs the same walk on its own
members. The refusals spell the path that reaches the trouble —
`decode → Image.pixels → Slice[byte]`, one segment per container crossing,
the offending member last: E0227 for a reached type that is not pub, E0228
for a member outside the boundary set (a closure or fn value, a trait
object, a slice view, a Map/Set, a weak reference, an array over heap
values, a nested Result, an Option inside an Option, a recursive shape),
E0214 for the inline groups (a value struct, a fixed array, an inline enum
— groups of wasm locals with no heap object to record).

**Placement.** The mark refuses wherever the boundary cannot exist (E0225):
on a non-pub item, on an item kind with no export slot (a trait, a
constant, an extern, an impl or trait method), on a generic type (no
concrete shape exists to record), and on a rename that no declaration file
could spell — a reserved word or a non-identifier. Two exports resolving to
one JavaScript name refuse (E0226): the wasm export section, the generated
declarations and the glue each carry one entry per name, so a rename
landing on a name another export already carries — its rho name or another
rename — is refused naming both sides.

The module also carries the standard `name` custom section (module and
function names, imports included) for profilers. *In flight:* the dynamic
link exports of phase 5 (`$a`, `$b`, ... rule-generated, the `$` prefix
cannot collide with any rho identifier) with release builds stripping the
name section (`--names` keeps it); today the name section is always present
and no `$`-prefixed export exists.

## 8 · The host extern protocol {#externs}

An `extern` declaration is the source's only way to name an environment
service, and the ABI's law for it is **declare-and-bind**: the declaration
spells the namespace and the signature in the source, the module's import
section carries it, and the host binds it at instantiate. The built-in
groups are the `rho_*` namespaces the vocabulary fixes, in the canonical
order the capability list records them:

`rho_clock` (clock), `rho_canvas` (canvas), `rho_webaudio` (audio),
`rho_serial` (serial ports), `rho_securerandom` (crypto), `rho_log`
(console), `rho_stream` (stream input), `rho_debug` (the instrumented
build's step hook).

A user-chosen namespace (`extern "env" fn ...`) is a raw import the section's
import table carries; it joins no capability list. Each reachable extern
appears in the import table with its boundary signature — module, field,
parameters with their source names, the optional result — so a binding
generator types the host functions from the module alone. The extern
boundary keeps to the flat set: scalars, string, Bytes, Array[byte] and the
typed scalar arrays; a composite kind never rides an extern (the checker
refuses the signature).

**The ownership law** (chapter 5's, read backwards for the import side): a
rich parameter of an extern is an object the CALLING rho code owns — the
module passes the pointer, the host borrows the bytes for the call only and
must not retain the pointer past it, and the caller's ordinary RC releases
the object. A rich result of an extern is a pointer the HOST allocated
first through the module's exported `rho_abi_alloc` (which is why a module
whose reachable externs carry rich values exports the alloc/free pair),
filled per the kind — payload inline at +20 for a string, byte-packed
through the data pointer at +20 for the buffer kinds, at the kind's slot
stride for the typed arrays — with the length field authoritative from
allocation; the module trusts the length its own strings live by and does
not UTF-8-validate a host-produced string. **Zero is the failure report:**
no heap object can live at 0, so a host that could not allocate — or, under
the generated glue, chose to return `null`/`undefined` — returns 0, the
call site's zero-check fills the trap record with kind 6 naming the call
site, and the call traps. Allocation failure on the module's own side
reports through the build's ordinary OOM mechanism (the kind-2 record, or
the imported `rho.oom` hook in hook builds) — never silently.

**The WASI subset.** The environment services every program shares ride
WASI preview1, and today's module needs exactly the streams subset:
`fd_write` (print, println — and everything that prints, the direct integer
and char printers included), `fd_read` (readLine, whose bytes the stdin
queue buffers across calls), `proc_exit` (the `_start` wrapper of a
status-returning `main`). The shims' contract is WASI preview1's own:
`fd_write(fd, iovs, iovsLen, nwritten)` and `fd_read(fd, iovs, iovsLen,
nread)` take an iovec table (8 bytes per entry: pointer, length), write the
count they moved through the result pointer, and answer 0 or the errno
(the host shims answer 8, EBADF, for a bad descriptor or a span outside
linear memory — checked before any byte moves); `proc_exit(code)` ends the
run with the status, never returning. A hand-written import object of these
three functions is the whole host a static program needs — chapter 10's
conformance leg (a) is exactly that host.

*In flight:* the manifest's `[host]` table (`wasi = "none" | "streams" |
"fs" | "full"`, item 52 C) has not landed; today the streams subset is
implicit, and the `fs` tier (preview1's path and fd functions, for the
self-hosted compiler and CLI tools), the `none` tier (which makes `print` a
compile error naming the setting) and the glue's generated-for-the-declared-
subset law are the phase's next steps. Extern groups stay declared in
source in every tier.

## 9 · Loading paths {#loading}

The static path is the documented one; a conforming host needs nothing
rho-specific to load a static artifact.

**Plain loading (the conformance path).** A static program loads from any
wasm host with the import object its import section names — for a program
that prints, reads and exits with a status, exactly the three WASI shims of
chapter 8 — and nothing else:

```text
WebAssembly.instantiateStreaming(fetch("app.wasm"),
    { wasi_snapshot_preview1: { fd_write, fd_read, proc_exit } })
```

The exports a host then sees: `memory`, `main` (the direct call — its
result is the status when `main` returns one), `_start` (the WASI-command
shape), the `pub fn` exports, `__rho_live_objects`, and the boundary
allocators when the signatures carry rich values. A host ends a `_start`
run through its own `proc_exit` shim (the shim receives the status; the
call never returns), or calls `main` directly and reads the status.
Leak-freedom is `__rho_live_objects() === 0` at exit.

**`instantiateRho`** (@play-rho/compiler's host API) is the checked loader:
it reads the section, refuses a mismatched format version naming both
numbers, probes every recorded wasm feature with `WebAssembly.validate`
over a tiny per-feature probe module and refuses naming the missing tiers
before instantiating (a section-less module keeps the coarse fallback), builds
the three WASI shims over the caller's `write`/`read` callbacks (throwing
`RhoExit` with the status from `proc_exit`), binds the externs from
`imports`/`typedImports`, and creates the threads build's shared memory
when the module imports one.

**`rho run`** is the CLI's own consumer of `instantiateRho` (stdout, stdin
and the exit status wired through; `--wasmtime` runs the same bytes under
an external wasmtime when one is on PATH).

**`rho build --web`** generates the ES-module glue beside the wasm: one
async `load(bytes?)` that instantiates the module and returns one method
per exported `pub fn`, typed and marshalled exactly per chapter 5, with
every parameter validated in JS before anything crosses (a violation raises
`TypeError` naming the function and the parameter) and the module's imports
built exactly as declared. The glue is a pure function of the module bytes,
the import list, the per-export configuration and the module's name — same
module, same name, same config, same glue. Its TypeScript names namespace
by module (a module `app` declares `AppRhoModule`, `AppRhoError`,
`AppRhoImports`, `AppLoadOptions`, `loadApp`) so two modules' glues collide
on nothing.

**The vite plugin** compiles each `.rho` entry the build imports to its own
wasm asset and resolves the import to the same generated glue, instantiated
once at import time (top-level await) — under the plugin every entry is its
own static artifact with the same contract as chapter 8's shims.

*In flight:* the dynamic path (`rho build --lib`'s `<name>.wasm` +
`<name>.js` loader + `<name>.abi.json`, loaded against a core instance from
plain JavaScript with no rho package on the page) is phase 4; the
cross-module import keys it loads against are chapter 6's in-flight note.

## 10 · Conformance {#conformance}

A conforming implementation of rho-abi-1 satisfies the rows below. Row (a)
is implemented and rides the fast suite (`tools/abi-conformance.test.mjs`);
rows (b) and (c) are the dynamic phases' laws, written here as the tests
phases 4–5 owe this document.

- **(a) The static artifact loads from a hand-written import object.**
  Compile a small program (the spec's own fixture), instantiate it with
  ONLY hand-written `wasi_snapshot_preview1` shims — `fd_write`, `fd_read`,
  `proc_exit`, no rho package in the import object — call the entry per
  chapter 9's law, and assert the output and `__rho_live_objects() === 0`.
  The same leg parses the `rho_abi` custom section per chapter 2's grammar
  — the v7 exported-type table included, read under the reader's `types`
  name — and asserts every documented field of the fixture's section
  against the compile, whole-section deep-equal against the compiler's own
  reader — the test is the grammar's proof: if the parser and the emitter
  disagree, the spec is fixed to the artifact and the drift reported. The
  fixture is a default-mode module (it carries no `#[export]`), so its
  table is the empty count and its entry-file `pub fn`s cross verbatim —
  the default rule chapter 7 states. The leg runs against both producers:
  the compiler API's compile of the fixture source and the CLI's own
  `rho build` of the same fixture as a manifest project — the artifact an
  application actually ships — with the import section asserted to name
  the WASI subset alone before the shims bind, and two `rho build` runs of
  one source held byte-identical (the build is a pure function of its
  inputs; item 52 phase 2's extraction is organizational and moves no
  byte).
- **(b) The dynamic module loads against a core instance from plain
  JavaScript** *(pending, phase 4)*: load a `--lib` artifact with
  `{ "rho.core": coreExports, wasi_snapshot_preview1 }` and no rho package
  on the page; its documented law is chapter 6's in-flight table and
  chapter 9's dynamic path.
- **(c) A core-hash mismatch is refused by name** *(pending, phases 4–5)*:
  a module whose recorded core hash differs from the core instance it is
  offered is refused with a `TypeError` naming both. The core hash itself
  arrives with the core extraction (phase 2) and the section fields that
  record it (phases 4–5); the refusal law binds from the moment the fields
  exist.

*In flight:* the `[host]` build tiers of chapter 8 (`wasi = "none"`
making `print` a compile error naming the setting) have not landed; today
the streams subset is implicit, and leg (a)'s import-section assertion is
the artifact-level form of the placement law. What stands: `@play-rho/core`
exists at the toolchain's version, the embedded runtime is its documented
surface (`packages/core/SURFACE.md`, generated from the emitter's
registry), the method surface's rho source rides every compile
(`packages/core/builtins`), and the bootstrap core — the heap layer itself
spelled in rho over the core route's raw vocabulary
(`packages/core/no_core`: the address primitives, the trap vocabulary and
the RC layer's own entry points, resolved only inside the core route) —
compiles into an artifact that instantiates from plain JavaScript with
the empty import object, nothing rho-specific on the page
(`tools/core-no-core.test.mjs`). A rho program's own view of the wasm
world is std's (`std/wasm`: the section grammar of chapter 2 as a reader,
held to the compiler's own reader by the replay leg in
`tools/std-tests-wasm.test.mjs`).
