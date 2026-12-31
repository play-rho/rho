# core.builtins — the method surface in rho (contributor reference)

The builtin method surface of `Array`, `Map`, `Set`, `Bytes`, `Slice`,
`string`, `Weak`, `Option`, `Result` and the scalar types (`push`, `pop`,
`get`, `set`, `map`, `trim`, `split`, …) is today hand-written wasm: the
emitter's runtime tables (`packages/compiler/src/wasm/emit/runtimedefs.ts`
and friends) carry the bodies, the lowerer (`src/lower/builtins-*.ts`)
synthesizes the calls and the inline expansions, and the type checker
(`src/checker/methods.ts`) resolves the surface. The placement law says
what this layer IS: what the compiler emits calls to is core; what is
reachable without an import is core.builtins; what needs an import is std.
The move of the method surface into rho source is underway —
`packages/core/builtins/`, embedded in the compiler, loaded into every
compile — and this document records the census behind the slice, the
design the rest of the move follows, and the vocabulary the move rides:
the raw bootstrap primitives, resolved only inside the core
route, and the `no_core` module that proves core's own law expressible in
rho.

## The layer's shape

- `packages/core/builtins/mod.rho` — the rho source of the method families
  a rho program CAN spell, as their reference implementations. The file is
  the source of truth; `tools/gen-core-builtins.mjs` folds it into
  `packages/compiler/src/core-builtins-src.ts` (a committed generated
  string, so the browser-safe compiler carries it without a filesystem),
  and `tools/core-builtins.test.mjs` refuses a stale copy, compiles the
  module standalone, runs its suite leak-free and holds both .rho files to
  the formatter.
- The loader appends the module to EVERY compile (`loadModules`, after the
  root and its imports). The append position is load-bearing: every
  existing file keeps its composite offset, so every byte pin in the repo
  holds byte for byte. The module's identity path
  (`core/builtins/mod.rho`) is synthetic — no host resolver can answer it —
  so the eager load cannot deduplicate against a project's own file.
- Nothing dispatches into the module yet. Every function is generic and
  none is pub (E0300 agrees: an export has no call site to specialize at),
  so no instance monomorphizes, the reachability walk tree-shakes the
  module whole, and a build's emitted bytes are unchanged. The std suite
  (`std/tests/*.rho`) stays the behavioral test set of the method surface
  itself; `tests/core-builtins/core-builtins.test.rho` pins the rho
  reference implementations.
- Consumers that turn the loaded-module set into DISK paths skip it: the
  archive (`rho package` ships the project's sources, not the toolchain's),
  the watch set (a phantom entry would watch a path that never changes),
  the build report's unit list and the web debug's module table (both tell
  the artifact's size and debug story, and while nothing dispatches into
  the module it contributes no bytes). The compiler exports
  `CORE_BUILTINS_ENTRY` for exactly this comparison; the module stays in
  the loaded set itself — diagnostics, coverage and the composite all see
  it, and none of them can tell it is there while the reachability walk
  tree-shakes it whole.

## The census

Every method spelling below resolves in `checker/methods.ts` / `surfaces.ts`.
The compilation shapes today: **inline** — the lowerer emits an IR shape the
emitter expands at the call site (no runtime body); **body** — a hand-written
wasm function in the emitter's runtime tables the call sites target;
**loop** — the lowerer synthesizes the whole algorithm as IR over the other
methods. The classification asks one question: can a rho program spell this
method's body over the language's own vocabulary (generics, `match`, `for`,
the ordinary method calls) — yes, without reading an object header, touching
raw memory, or spelling a wasm instruction rho has no operator for?

### Array[T] (heap)

| Method | Shape today | Class |
| --- | --- | --- |
| `push` | inline fast path + `rho_array_push*` body | intrinsic — the growth law writes the len/cap headers and calls `rho_raw_alloc` |
| `pop` | `rho_array_pop*` body | intrinsic — header writes, free-list push |
| `get` / `getUnchecked` | inline | intrinsic — header read (+20), bounds record |
| `set` / `setUnchecked` | inline | intrinsic — header read/write, RC drop of the overwritten element |
| `len` | inline (one +12 load, shared with every collection) | intrinsic — header read |
| `insert` | loop over push/get/set | rho — implemented: `arrayInsert` |
| `removeAt` | loop over get/set/pop | rho — implemented: `arrayRemoveAt` |
| `contains` / `indexOf` | loop, structural `==` walk | rho — implemented: `arrayContains` / `arrayIndexOf` |
| `first` / `last` | loop-shaped, builds the `Option` | rho — implemented: `arrayFirst` / `arrayLast` |
| `clear` / `truncate` | pop-until-empty loops | rho — implemented: `arrayClear` / `arrayTruncate` |
| `toArray` (fixed array) | alloc + member-wise pushes | rho — expressible (fixed-array members read with the language's own indexing); the dispatch is not wired yet |
| the SIMD windows (`loadF32x4`, …) | inline v128 expansion | intrinsic — one wasm instruction family |

### Bytes / Slice[T]

| Method | Class |
| --- | --- |
| `Bytes.push` / `get` / `getUnchecked` / `set` / `setUnchecked` / `len` | intrinsic — the byte buffer's layout, unchecked loads/stores, bounds records |
| `Slice.len` / `getUnchecked` / `setUnchecked` | intrinsic — the region view's header |

### Map[K,V] / Set[T]

| Method | Class |
| --- | --- |
| `set` / `get` / `getOr` / `has` / `remove` | intrinsic — the hash-table probe (control bytes, `rho_hash`, raw key loads). `getOr`'s unwrapOr half is rho-expressible; the probe is not |
| `keys` / `values` | intrinsic — the snapshot walkers over the live slots |
| `len` | intrinsic — header read |
| `Set.add` / `has` / `remove` | intrinsic — the same table |

### string

| Method | Class |
| --- | --- |
| `len`, `byteLen`, `chars`, `charAt`, `charsCount`, `byteAt`, `sliceBytes`, `charIndexAt`, `intoBytes` | intrinsic — every one reads the (ptr, len) header or walks raw UTF-8 bytes |
| statics `string.fromBytes` / `fromBytesLossy` | intrinsic — the same byte walk |

The string surface carries NO pure-computational method: nothing here moves
until the intrinsics land. (`trim`, `split`, `contains` and friends are not
builtin methods — they are std's `text` unit, rho source already.)

### Weak[T], Option[T], Result[T,E]

| Method | Class |
| --- | --- |
| `Weak.upgrade` | intrinsic — the header's strong-count read |
| `isSome` / `isNone` / `isOk` / `isErr` | rho — implemented |
| `unwrapOr` (both enums) | rho — implemented |
| `okOr` (Option) | rho — implemented |
| `map` / `mapErr` / `andThen` (both enums) | rho — implemented |
| `Option.unwrap` | intrinsic — the kind-8 trap record (fixed pool message "unwrap on None", the call site's offset); rho's `assert` produces the kind-5 record, so the language cannot spell this trap today |

### The scalars

| Method | Class |
| --- | --- |
| `checked_add` / `_sub` / `_mul` / `_div` / `_rem` | rho — the reference home is `std/checked.rho` (the deliberate method seam: the builtin methods stay the lowered surface; the std unit carries the widths and forms the builtin vocabulary does not cover). Not duplicated in core.builtins |
| `sqrt` … `copysign`, `isNaN` … `isNormal`, `toBits` | intrinsic — one wasm instruction each; rho has no operator spelling |
| `rotl` / `rotr` / `clz` / `ctz` / `popcount` / `byteswap` | intrinsic — the same |
| the v128 families | intrinsic — the same |

### The count

Of the builtin METHOD surface's ~95 spellings (the constructors, the
extern-group callers, iteration and the compiler-provided `show` impls are
separate surfaces): **25 are rho-expressible** — 20 implemented in
`packages/core/builtins/mod.rho`, 5 in `std/checked.rho` — and **~70 require
the raw intrinsics**: roughly 40 read headers or raw memory (every
container primitive, all of Bytes/Slice/Map/Set/string/Weak), ~25 spell one
wasm instruction (the float and integer bit intrinsics, the v128 families),
and the rest synthesize a trap record (`Option.unwrap`) or a v128 window.

## What the raw vocabulary gives rho (the no_core bootstrap)

The compiler's reserved intrinsic module `core/raw`
(`packages/core/raw/mod.rho`, embedded beside core.builtins and resolved
only through the reserved `import "core/raw"` spelling — no manifest
entry, no route, no file) carries the raw vocabulary as named wrappers,
each group the minimum that makes the remaining ~71 methods expressible,
and each testable alone:

1. **Address wrappers** — `raw.load32`/`raw.load64`/`raw.load8` and the
   `raw.store` twins take a raw i32 address each; `raw.memSize` and
   `raw.memGrow` are `memory.size`/`memory.grow`. Each expands to its one
   wasm instruction at the wrapper's site (the atomic inlines' law, plain
   opcodes); the object header law reads and writes these at the
   documented offsets (len at +12, cap at +16, data at +20 on the
   containers).
2. **Allocator-entry wrappers** — `raw.alloc`, `raw.rawAlloc`,
   `raw.dup`, `raw.drop`: the RC layer's own entry points, callable where
   the RC pass will not insert them (the bootstrap allocator's law).
3. **The trap vocabulary** — `raw.trap(kind, index, length, offset)`
   stages the record's first four words with the caller's operands and
   traps (zero message words; the message kinds stay the emitted bodies',
   which name the CALL SITE — the honest part the flip's contract must
   keep when a moved method stages its own checks).

The fourth group — **instruction intrinsics** (`sqrt`, `rotl`, the v128
families, `clz`) — needs no new spelling: the scalar methods already are
the one-wasm-instruction surface, documented in `checker/surfaces.ts`.

The proof the vocabulary suffices is `packages/core/no_core/mod.rho`, the
bootstrap core: the block law, the 32-class ladder and its inverse, the
free lists, the bump over `memory.grow`, the release law over the strong
and weak counts, and the leak counter — spelled in rho, compiling into an
artifact that instantiates from plain JavaScript with the empty import
object (`tools/core-no-core.test.mjs`). What the slice deliberately leaves
the emitted walk: the disposal walk (container children before the block)
and the layout registry every declared type's recycle needs — knowledge a
fixed rho source cannot have; that moves with the walk's own move.

## The dispatch flip (how a method moves)

One method at a time, with the std suite green on both sides:

1. The lowerer's synthesized dispatch for the method emits a call into the
   matching monomorphized instance of the core.builtins function (the
   compiler synthesizes the call past the source-level pub law — the same
   authority that today emits `call rho_array_push`).
2. The inline-expansion shapes (get/set/len, the push fast path) flip only
   when their performance pins say the call is affordable, or stay inline
   by documented exception — the census's Shape column records which shape
   each method keeps.
3. Every affected byte pin re-pins with the cause named: "the method now
   compiles from core.builtins". No pin moves silently; the pin's comment
   names the method and the flip.
4. The std suite and the examples stay the behavioral judge; the suite in
   `tests/core-builtins/` graduates from reference-implementation pin to
   the compiled implementation's own test as its functions become the
   dispatched bodies.

## The laws this layer keeps

- **Self-sufficiency** — the module uses only the language's own
  vocabulary: no snake_case primitive, no import, no manifest entry. A
  project whose dependency table is empty compiles and runs arrays, maps
  and sets exactly because of this (the CLI's
  `packages/cli/test/std-declared.test.mjs` pins the acceptance leg).
- **Byte invisibility** — while nothing dispatches into the module, it
  changes no emitted byte: the append-last composite position, the
  all-generic surface and the tree-shake keep the pins untouched, and
  the drift pin keeps the embedded copy honest.
- **Two homes** — the builtin methods stay the user surface; the rho
  source states what they compute. `std/checked.rho`'s seam is the
  precedent; this document is the census that says which home each method
  keeps.
