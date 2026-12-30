# rho ABI — rho-abi-1

The compiled module's contract: what a rho 0.1.x artifact is, what its bytes
mean, and what any host — `rho run`, a browser page, wasmtime, a language
runtime not written yet — must provide to load and call one. Every claim
here is read off the artifacts this toolchain ships today (the section
writer in the emitter, the ABI reader, the generated glue and the host
shims), and the conformance test at the end (`tools/abi-conformance.test.mjs`)
proves the section grammar of chapter 2 against a real compile. A claim this
document cannot make from the artifacts is not here; where a chapter's
subject reaches past today's artifacts, the chapter states the current law
and names the delta beside it.

**The four layers.** The contract organizes into four, and every chapter
serves exactly one of them:

- **Layer 0 — the core calling convention.** The rules a value crossing the
  boundary obeys: the scalars' wasm widths, the three ownership classes
  (owned blob, owned heap reference, borrow), the boundary's reading laws,
  the flat wire's thunks and their deterministic trap, the trap record and
  its read side, and the frozen specification export names. Chapters 3, 4,
  5, 7 and 8 carry it.
- **Layer 1 — the section as the module's complete self-description.** The
  8-byte prologue and the record grammar a host parses to know everything
  the module offers — its identity, features, capabilities, concrete types,
  export and import signatures, exported types, and, for a library, its
  link doors and its core requirements. Chapter 2 carries it.
- **The versioning law.** How the contract grows without breaking a reader:
  the two number pairs the prologue carries, what an addition rides, what a
  break is, and the core pair the dynamic link negotiates. Chapter 1
  carries it.
- **Layers 2 and 3 — the core, and the four link cases.** The core is the
  runtime substrate the code generator emits against — the allocator, the
  RC header, the container layouts, the trap record, the shadow stack, the
  type-id registry — frozen within a `coreMajor`. The four link cases are
  the ways two artifacts meet: rho against rho from source, rho against a
  precompiled `*.wasm` through its section's link doors, rho against a
  foreign module over shared memory, and modules of different compiler
  versions against one core. Chapters 6, 9 and 10 carry them.

## 1 · Versioning and identity {#versioning}

**Three pairs, each with its own counter.** The ABI versions with two
number pairs — the module format's `abiMajor.abiMinor` and the core's
`coreMajor.coreMinor` — and the document has its own edition. None of
them is the package version.

- **The module format pair** rides the section's 8-byte prologue: two
  little-endian u16s, major first, with no LEB anywhere in them — a host
  that only wants the identity compares two u16s and parses nothing. The
  numbering restarted at **1.0** when the section gained its record
  grammar (this grammar); the pre-grammar counter's 1..8 are history and
  the tree carries no constant for them. The first addition rides
  **1.1**: the panic-hook record (kind 11 below), one annotated byte a
  1.0 reader skips whole, and the variadic-exports record (kind 12
  below), the variadic exports' name list a 1.0 reader skips whole —
  both optional annotations carrying clear must-understand bits, written
  only when their content stands. The second addition rides **1.2**: the
  VALUE-kind alphabet's growth — the tuple and the table-backed
  collection kinds (edge codes 15..19, chapter 2's edge table), written
  inline by every build whose boundary signatures reach them. An
  alphabet addition is not a skippable annotation: an edge is unframed
  (its extent is the kind's own payload law), so a pre-1.2 reader
  meeting edge code 15..19 refuses naming the code — that refusal is
  the gate the minor rise announces, and the reason a host reads the
  prologue's `abiMinor` before it parses a single edge. The third addition
  rides **1.3**: the link and core records (kinds 9 and 10 below) — the
  self-description every `rho build --lib` module carries of the doors
  another rho module may call and the core surface it needs. Both carry
  the must-understand bit and are written only on a library build, so a
  program module's section is byte-identical to the shape that never knew
  them, and a 1.2 host that never loads a library meets nothing new. The
  sixth addition rides **1.6**: the VALUE-kind alphabet's third growth —
  the `array-packed` kind (edge code 22, chapter 2's edge table), the
  packed-element array an `Array[S]` over a `#[repr(packed)]` struct
  crosses OUT through (the GPU-upload path), written inline by
  every build whose export signatures reach it. The same refusal law the
  1.2 growth announced holds: a pre-1.6 reader meeting edge code 22
  refuses naming the code, the gate the minor rise announces.
- **The core pair** versions the core layer (chapter 3): the allocator,
  the RC header, the container layouts, the trap record, the shadow
  stack, the type-id registry. It starts at **1.0** beside the ABI's
  restart and rides the prologue's trailing u16s; the first addition rides
  **1.1** — the type registry's intern and the provider reserve's registry
  region (chapter 6). A core change is
  additive within a major (`coreMinor` rises) and breaking across it
  (`coreMajor` rises, and `abiMajor` rises with it — a new core contract
  is a new module format).
- **The document edition** is this document, `rho-abi-1`. Its major
  tracks the compiler's major: the ABI contract is part of the compiler's
  published contract (spec/versions.md names "a change to the emitted
  module's contract — the memory model, the runtime export surface, the
  ABI" a compiler-major change).

**The versioning law.** `abiMinor` rises once per allocated number and
never refuses at run time: an addition to the section — a new record
kind, a new pool node kind — bumps the minor, and an older reader skips
what it does not know (the reading law, chapter 2). `abiMajor` rises only
when the prologue, the record header, the meaning of a known kind or a
core calling-convention rule changes — and a reader of a different major
refuses at load, naming both numbers and the fix ("recompile the
module"). `coreMajor`/`coreMinor` rise only for the core, with
`coreMajor↑ ⇒ abiMajor↑`; a dynamic module's loader additionally refuses
an offered core whose major differs or whose minor is below the module's
recorded requirement, naming both sides (chapters 6 and 9). After a
release: a reader of major N+1 also reads N for one compiler-major
window, then refuses with "rebuild with rho ≥ x.y"; no migration shim is
ever written. *In flight:* the post-release reading rules are law text
awaiting the first release — no code implements them, because no release
exists to be forward- or backward-read across.

**The numbering is frozen here.** The restart at 1.0 and the ride laws
above are the contract's permanent shape: an addition — a new record kind,
a new pool node kind, a new VALUE kind — bumps `abiMinor` and never
refuses a reader at run time. The one place a minor refuses is the
build-time gate: a package whose shipped `rho` marker names an ABI pair
this build's runtime does not serve — a foreign major, or a minor newer
than the runtime's own — is refused naming both pairs, and the cure is
rebuilding the package with the current toolchain (the bundler plugins'
gate, `checkAbiWithinRuntime`). An older or equal minor loads: the gate is
deliberately stricter than the reader's law — a reader never refuses a
minor, and a build controls both sides, so the refusal's point is catching
a stale package at build time, never at instantiation in the page. The
additions so far: 1.1 the panic-hook and
variadic-exports records, 1.2 the VALUE-kind alphabet's growth, 1.3 the
link and core records, 1.4 the `fn` VALUE kind (chapter 5's closures-out
crossing, the `rho_invoke` / `rho_js_release` specification exports
beside it — the spec's frozen export list grows by two names), 1.5 the
`handle` VALUE kind (chapter 5's handle face — the exported types' face
bytes and the `rho_release` specification export beside the fn kind's
two), 1.6 the alphabet's next growth, the `array-packed` kind (edge 22 —
the packed-element array an `Array[S]` over a `#[repr(packed)]` struct
crosses OUT through, chapter 5's collection law), 1.7 the docs and
worker-exports records (the exports' attached `///` runs and the
`#[export(worker)]` marks — declaration polish) beside the
`extern-handle` VALUE kind (code 23 — chapter 5's alphabet row, the
`extern "ns" type/class` declarations' opaque host-object references,
the `rho.js_release` import the drop walk fires), 1.8 the async face's
records (the async-exports and async-imports ordinals, kinds 15 and 16
below — the exported async fn's Promise face and the async extern's
resolve, spec/reference/async.md's async laws), and 1.9 the `dynamic`
VALUE kind (code 24 — chapter 5's alphabet row, the builtin `dynamic`
type: a JavaScript value held opaque, the `rho_extern_js.dynamic.*`
bridge doors the synthesized surface rides).

**The toolchain's version is one number.** Every `@play-rho/*` package
carries the compiler's `VERSION` (spec/versions.md's one-version law).
The runtime package this ABI's core layer documents (`@play-rho/core`,
`packages/core`) exists at the toolchain's version: the package's law is
the placement law — what the compiler emits calls to is core, and the
environment provides nothing there — and its generated surface record
(`packages/core/SURFACE.md`, rendered by `tools/gen-core-surface.mjs` from
the emitter's registry tables) enumerates the runtime the emitter embeds,
so the surface cannot drift from what the compiler ships. The extraction
is organizational: the bodies still ride every module built in the static
shape (chapter 3), and the bytes are unchanged.

**The identity a module records.** The section's identity record carries
the compiler version string and the build id — the identity that ties
the artifact to its build inputs, empty when the build recorded none. Every compiled module also names its core pair in the
prologue, and `abi.json` repeats all of it so a consumer reads the
identity without parsing wasm. The **dynamic shape** (chapters 6 and 9)
turns the core pair into the load check: the core instance a dynamic
module loads against exports `__rho_core_version() -> i64` — the pair
packed major in the high half, minor in the low — and the generated
loader refuses an offered core whose major differs, or whose minor is
below the module's recorded requirement, with a `TypeError` naming both
sides. A newer minor is the additive case: the same major serves the
module. *In flight:* the emitter's source of truth moving to rho (the
reference implementation stays the emitter's tables until core.builtins
ships in rho source; the `no_core` bootstrap module — the heap layer
itself spelled in rho — already instantiates from plain JavaScript,
chapter 10).

**The section.** Every compiled module carries one wasm custom section
(section id 0) named `rho_abi` — the metadata block a host reads first.
Where several custom sections name themselves `rho_abi`, the first
decides. The section is self-describing: a host that reads nothing else
can spell every export's and every declared extern's boundary signature
(chapter 5), probe the wasm feature tiers the code needs (chapter 8's
feature law), and answer "what does this module need" from the capability
list (chapter 8).

## 2 · The `rho_abi` section grammar {#section}

The section is an 8-byte fixed prologue followed by a sequence of
length-prefixed records. The prologue has no LEB anywhere in it:
`[u16 abiMajor][u16 abiMinor][u16 coreMajor][u16 coreMinor]`,
little-endian — a host that only wants the identity compares two u16s
and parses nothing. The payload-internal integers are canonical LEB128
(an overlong encoding — one a shorter encoding spells — is refused);
the frames' lengths (a record's, a pool node's body's) are fixed-width
little-endian u32s; a **name** is a u32 LEB byte length followed by that
many UTF-8 bytes; an **f32**/**f64** is four/eight IEEE-754 bytes; a
**bool byte** is one byte, 0 or 1. The records ride in a fixed order,
so two builds of one source produce byte-identical sections.

```text
section    = prologue record*
prologue   = u16 abiMajor u16 abiMinor u16 coreMajor u16 coreMinor
record     = kindByte u32:byteLength payload          ; the length is
           ; fixed-width LE, covering the payload only; byteLength must
           ; fit the section, and every payload must be consumed exactly
kindByte   = (1..16 | reserved) | 0x80 must-understand bit
```

The assigned record kinds, in the fixed order:

| # | Record | Required | Payload |
| --- | --- | --- | --- |
| 1 | identity | yes | `compilerVersion:name`, `buildId:name` (empty when the build recorded none) |
| 2 | features | yes | `u32:n name^n` — the wasm feature tiers, canonical order |
| 3 | capabilities | yes | `u32:n name^n` — tiers first, then host groups, then the build-policy names |
| 4 | types | yes | the type pool (below) |
| 5 | exported-types | yes | `u32:n node-id^n` — the `#[export]`-annotated types' pool ids |
| 6 | exports | yes | `u32:n export^n` |
| 7 | imports | yes | `u32:n import^n` |
| 8 | layouts | reserved | the record number is assigned in this grammar; no artifact today writes it |
| 9 | link | library builds | `u32 importFuncCount`; `u32 doorCount` × (`name` door, `u32 funcIndex`, `u64 signatureHash`); `u32 funcCount` × (`u32 calleeCount` × `u32` callee, `u32 segCount` × `u32` segment); `u32 keptSegmentCount` × `u32` segment; `u32 registryCount` × (`u32 runtimeTag`, `u64 structuralHash`) — chapter 6's link law |
| 10 | core | library builds | `u32 nameCount` × `name` — the `rho.core` registry names the module imports, the negotiation list a host provisions a core instance against (chapter 9) |
| 11 | panic-hook | no | one byte: 1 when the module's reachable code registers a panic hook (chapter 3's fire law), absent from every build that registers none |
| 12 | variadic-exports | no | `u32:n name^n` — the exports whose last parameter is a variadic rest (`rest: T...`), in the export table's order; written with a clear must-understand bit and only when `n > 0`, so a module that exports no variadic function is byte-identical to a build that knows none |
| 13 | docs | no | `u32:n (name run)^n` — the exports whose declarations carry an attached `///` doc run, keyed by export name in the export table's order, the run one `\n`-joined string; written with a clear must-understand bit and only when `n > 0`, so an undocumented module is byte-identical to a build that knows none; the consumer's declaration generator renders the run as the row's JSDoc |
| 14 | worker-exports | no | `u32:n name^n` — the exports marked `#[export(worker)]` (the long-export law: the generated glue answers the call with a `Promise`, the call running on a worker instance of the same module, the result crossing by value), in the export table's order; written with a clear must-understand bit and only when `n > 0` |
| 15 | async-exports | no | `u32:n (name ordinal)^n` — one row per exported async fn: the export's JS-facing name (the exports record's own row, whose result edge the Promise's type reads) and the u32 ordinal keying the module's `rho_async_done$<ordinal>` import and its `rho_async_watch$<ordinal>` plumbing export (chapter 5's Promise face, spec/reference/async.md); written with a clear must-understand bit and only when `n > 0`, so a module that exports no async fn is byte-identical to a build that knows none |
| 16 | async-imports | no | `u32:n (name name ordinal)^n` — one row per declared async extern: the (module, field) pair the import table spells and the u32 ordinal naming the module's `rho_async_resolve$<ordinal>` export, the resolve a host driver calls to deliver the extern's Result on its own turn; written with a clear must-understand bit and only when `n > 0`, so a module with no async extern is byte-identical to a build that knows none |

Kind 0 is not a record and refuses. The required kinds 1..7 must appear
exactly once, in the fixed order — a duplicate, an out-of-order record or
a missing one refuses, naming the record number. Kinds 9 and 10 join a
library build's section, each exactly once, in the fixed order; a program
module carries neither, and its section is byte-identical to the shape
that never knew the grammar. Every record the emitter
of this grammar writes carries the must-understand bit — the exceptions
are the six optional annotations, the panic-hook record (kind 11), the
variadic-exports record (kind 12), the docs record (kind 13), the
worker-exports record (kind 14), the async-exports record (kind 15) and
the async-imports record (kind 16), each an annotation a 1.0 reader
may step over, so all ride CLEAR bits and are written only when their
content stands (a hook-less build's section ends at the imports record,
the byte-identity default, and so does a module that exports no variadic
function); a reader meeting
a record kind it does not know skips the record through its byte length
when the bit is clear (the forward-compatibility law: an addition rides a
minor and an older reader passes over it) and refuses naming the record
number when the bit is set. A record whose payload the reader does not
consume exactly refuses. The payload ends at the last record; trailing
bytes refuse.

**The build identity** (the identity record's second name) is the string
the build's `--build-id` spelled. Three producers write it: a literal the
host recorded (`rho build --build-id=<string>`, a git hash, a release
tag), the content digest (SHA-256 over the compile's composite source plus
each `define` entry in sorted-key order — `--build-id=content`), and the
module-hash digest (SHA-256 over every byte the module carries before this
section — `--build-id=hash`; the digest cannot describe the section that
records it, so it is defined over the plain module's other sections, which
also makes "the id changes the section and nothing else" hold by
construction). A build that names none records the empty name — the
byte-identity default, and the reason `--build-id`'s grammar spells
`none` first. The glue reports the field on its module object
(`buildId`), `abi.json` repeats it under `abi.buildId`, and `rho run
--build-info` prints it (`none` for the empty string).

**The export and import rows** keep the boundary table's shape:
`export = name kindByte paramCount param^n hasResultByte result?`, the
kind byte 0 fn / 1 table / 2 memory / 3 global (a table row spells the
fn row's shape with zero params and no result — it carries no signature;
today's only table export is the optional externs' `rho_optional`
dispatch table, chapter 8's protocol); `param = EDGE name
hasDefaultByte default?` on the export side, `param = EDGE name` on the
import side (an extern refuses defaults); `import = name name paramCount
param^n hasResultByte result? optional? throws?` with `optional = 0 | 1 slot` —
the optional cells: `1` spells an `optional` extern (`extern "ns"
optional fn ...;`) and its slot in the module's exported `rho_optional`
table, `0` the hard import every row carried before — and `throws = 0 | 1`
after them: `1` spells a `throws`-marked group (`extern "ns" throws fn
...;`), the boundary-catch law whose row's result edge is always the
wrapped `Result[T, JsError]` composite (chapter 8), `0` the default
propagate law every row carried before — the two names are
the (module, field) pair the wasm import section carries. An OPTIONAL
extern's row is here with its optional cells set, but it contributes no
wasm import — chapter 8 carries its protocol. The compiler's own plumbing
imports (the WASI shims, `rho.oom`) are never recorded: they are the
runtime's, not the source program's surface.

**The type pool** (record 4) is the module's *concrete* types — no type
parameter crosses a binary interface:

```text
pool      = u32:nodeCount node^
node      = u64 structuralHash u32:bodyLength kindByte body
kindByte  = 4 struct | 5 enum | 6 option | 7 result
```

The 8-byte hash sits before the length, and the length before the kind
byte, so a reader that does not know a node kind skips the node through
its frame and keeps walking — an unknown node kind never refuses the
module; every export whose signature reaches it is simply uncallable,
naming the kind (chapter 5's law). One node per instantiated type: the
producer interns each monomorphization once, keyed by its **structural
content hash** — FNV-1a over the bytes of the node's canonical encoding
(the shape with every edge spelled out), never by a compiler's mangled
name, so two separately compiled modules that name the same struct
compute the same hash and the registry (chapter 6) matches them.

An **EDGE** is one inline leaf or one pool reference:

| Code | Spelling | Payload after the byte |
| --- | --- | --- |
| 0 | scalar | `name`: the rho prim name (`"i32"`, `"byte"`, ...) |
| 1 | string | nothing |
| 2 | bytes | nothing |
| 3 | array-byte | nothing |
| 8..13 | array-i32, array-i64, array-f32, array-f64, array-bool, array-char | nothing — the element type IS the kind |
| 14 | type-ref | `u32 node id` — the referenced pool node's shape |
| 15 | tuple | `name`, `size:u32`, `tag:u32`, `count:u32`, then `count` × (`offset:u32` EDGE) — the anonymous positional struct, its layout spelled like a struct's (chapter 4), elements named `"0"`, `"1"`, ... |
| 16 | array-string | nothing — `Array[string]`, the heap-element array over string objects |
| 17 | array-ref | EDGE — the element type: a `type-ref` into the pool for a named struct, or an inline `tuple` (the storage the producer keeps for such an array, and the crossing's conversion law, are chapter 5's storage law) |
| 18 | map | EDGE EDGE — the key type, then the value type (the key law, chapter 5) |
| 19 | set | EDGE — the element type (the map key law) |
| 20 | fn | `area:u32`, `count:u32`, then `count` × (`offset:u32` EDGE), then a result flag byte (`1` = result present: EDGE, `resultOffset:u32`; `0` = unit) — the closures-out crossing (chapter 5's fn kind): the invoke area's absolute address, the packed argument slots and the optional answer slot. The slots carry the invoke set's leaf kinds only (no composites, no collections, no nested edges to resolve), so the payload parses inline in signature position and the kind never joins the pool |
| 21 | handle | `u32 node id` — the referenced struct's pool node (the handle face's positions, chapter 5's handle kind: a handle-exported struct's method receivers). The payload spells the type-ref's own shape, and the edge is alone in referencing ANY id — a handle position may close a shape cycle (the DAG law below), because the receiver never builds the shape from the edge; the range check is the pool's end alone |
| 22 | array-packed | `u32 size` — the element's packed byte size, the stride: `Array[S]` over a `#[repr(packed)]` struct S (the 1.6 addition; the crossing direction is OUT only — chapter 5's collection law names it) |
| 23 | extern-handle | `u32 tag`, `u32 nsRank`, `ns`: name, `name`: name — the `extern "ns" type/class` declarations' opaque host-object references (1.7; chapter 5's extern-handle kind: the wire is the module-side object's pointer, the id at +16, one `rho.js_release` per object death) |
| 24 | dynamic | `u32 tag`, `u32 nsRank`, `ns`: name — the builtin `dynamic` type (1.8; chapter 5's dynamic kind): a JavaScript value held opaque, no declaration behind the position, the doors the synthesized `rho_extern_js.dynamic.*` imports carry (`get`/`has`/`index`/`set`/`call`/`json`, the walk trio `iter`/`next`/`doneOf`, and the leaf conversion `as` — one import per value/leaf shape, the throws cell set on an `as` row whose result is the auto `Result[T, JsError]` composite — the host's dynamic bridge serves them), the same object wire and the same `rho.js_release` drop the extern-handle kind rides. Signature position only: the wire trio reads composites by shape records, and the dynamic's identity is the table row, not a shape a descriptor can spell |

The composite kinds (4 struct / 5 enum / 6 option / 7 result) are the
POOL NODES' kinds; their bodies spell `name`, `size:u32`, `tag:u32`,
then the fields or variants with their recorded absolute offsets, every
composite child riding an EDGE. A signature's composite value is a
type-ref into the pool — the shape is recorded once, referenced by id.
The element-walking kinds (15..19) never join the pool: each payload is
self-delimiting (a tuple's element count, an array-ref's one edge, a
map's two, a set's one), so the kinds parse inline in edge position —
and 1.4's `fn` kind (20) rides the same self-delimiting law in SIGNATURE
position (a leaf-slots payload the reader walks without re-deriving
anything — the offsets are recorded)
a tuple interned once would deduplicate an anonymous shape the source
spells fresh at every site, and the walking kinds' inner `type-ref`s
still obey the pool's smaller-id law through the pool node whose body
they ride in. The VALUE-kind alphabet is frozen at this ABI major:
0..24 assigned (1.2 added 15..19, 1.4 added 20, 1.5 added 21, 1.6 added
22 — the `array-packed` kind, the packed-element array — 1.7 added
23, the `extern-handle` kind, the `extern "ns" type/class`
declarations' opaque host-object references, and 1.8 added 24, the
`dynamic` kind, the builtin `dynamic` type's held-opaque JavaScript
value), 25..127 reserved,
128..255 refused; a reader meeting a reserved or refused code in edge
position refuses naming the number, because an unframed edge cannot be
skipped.

**The DAG law.** Node id = index in the pool. A by-value edge — a struct
field, an enum payload slot, an option's inner, a result's ok or err, a
tuple's element, an array-ref's element, a map's key or value, a set's
element — references only SMALLER ids, so a by-value cycle is detected in
O(1) and refuses, naming both node ids. A cycle in a shape goes through a
HANDLE edge (code 21) — which may reference any id; today's
producer never writes a back-reference (the checker still refuses
recursive shapes at the boundary outright — the handle positions it spells
are the handle face's method receivers, a type's own `self`, and no shape
record reaches one), and a link door carries the boundary set's composites
as the heap records they already are — the one row that cannot name the
type it carried (the `array-packed` kind's stride-only record) has no
spelling, and the surface narrows that door out rather than guessing.

**The exported-type table** (record 5) carries the `#[export]`-annotated
types' pool ids in the deterministic definition order — the structs in
declaration order, then the enums — so a host constructs an annotated
type through `rho_abi_alloc_obj` even when no export's signature
mentions it (chapter 7's law). A module that annotates no type writes
the zero count. A row naming an unknown node refuses. 1.5 added the FACE
BYTE each row carries after its id: `0` the value face (the plain
by-value crossing), `1` the handle face (chapter 5's handle kind) with
its METHOD TABLE — `u32 methodCount`, then `methodCount` names, each
naming the wasm export whose signature row spells the method whole (the
`Type.method` spellings, in declaration order); a reader pairs each name
with its export row, and a name with no row refuses. A face byte other
than 0 or 1 refuses, naming the value.

**The link record** (kind 9, library builds only) is the module's offer
to another rho module. One **door** per host export: the same function
index the export table carries, under the `$name` spelling no rho
identifier can spell (chapter 7), keyed by the signature's **content
hash** — FNV-1a over the boundary signature's structural spelling with
the module-local runtime tag excluded, so two separately compiled
modules that spell one boundary signature compute one hash. Behind the
doors ride the lists the consumer's link prunes from: every function's
callee set and the data segments it reads, then the module-level kept
segments, and last the type-registry rows — every pool node's runtime
tag beside its tag-free structural hash, the pair two separately
compiled modules compute identically for one shape (chapter 6's
registry law spells what the chain does with them). A program module writes no
link record: its section ends at the optional records.

**The core record** (kind 10, library builds only) names the `rho.core`
registry exports the module imports — the negotiation list a host
provisions a core instance against, and the exact field set the
generated loader validates before anything instantiates (chapter 9): a
core lacking a named field is not a core instance for this module, and
the refusal names the field.

The capability list's third group carries the **build-policy names**
the build states about itself (never needs, never source-stateable — no
`cfg` or `requires` spelling): `allow-leaks` records the manifest's
`[build] allow-leaks = true`, the exit-check opt-out — a conforming host
reads the name and skips the exit-time live-objects check it would
otherwise fail the module with (chapter 9's leak-freedom law);
`overflow-trap` records the release build's overflow opt-in;
`optional-externs` states the source-declared optional extern group
(chapter 8); and `canonical-flat` states the module's boundary wire
(chapter 5) — the one a host must act on before calling: a host that
does not implement the flat wire refuses a module naming it, never
calls its composite crossings with the heap convention.

**A default record** (export parameters only) is a row byte: 0 scalar
(the prim name, then the value in its own width — `bool` as a byte,
`i64` as s64, `f32`/`f64` as IEEE bytes, `u32` as its s32 bit pattern
read back unsigned, every other 32-bit scalar as s32), 1 string (a
length-prefixed UTF-8 name). It is the folded constant the parameter
fills at call sites that omit it, and the value the generated glue fills
an omitted JS argument with.

**The reading law.** `readRhoAbi` — written once, in the compiler's
abi.ts (the one-reader law) — walks the custom sections
bounds-checked and never guesses. A module without the section reads as
*no section* (undefined). A module whose prologue names an abiMajor the
reader does not implement refuses loudly, naming both pairs and the fix
("recompile the module"); a higher abiMinor loads — its unknown
clear-bit records skip and its known records parse. Every other
malformation — a truncated record, a payload not consumed exactly, a
duplicate or missing required record, a must-understand unknown, a
reserved or refused VALUE code in edge position, a by-value cycle, an
overlong LEB — refuses with its reason named. The conformance test's
parser (`tools/abi-conformance.test.mjs`), written from this chapter
alone, is the one duplicate the law allows; a grep test holds the tree
to one walker.

**One reader.** Every consumer that walks a section — the host loader,
the feature probes, the declarations, the glue, the vite plugin, the
CLI gate, `abi.json`, a consuming compiler — imports `readRhoAbi` and
reports its refusals through it; the generated glue's load-time guard
reads the prologue's two leading u16s and nothing else. The reader's
decoded surface materializes pool references back into shape trees, so
a consumer reads the same shapes the inline grammar always spelled.

## 3 · Memory and heap {#memory}

**The layer this chapter describes is core's.** Every function, layout and
region below is `@play-rho/core`'s surface: the compiler emits calls to
these names and embeds their bodies in every statically-shaped module it
builds, and the
package's generated surface record (`packages/core/SURFACE.md`) enumerates
the registry — the fixed runtime's call graph, the demand-included helper
families, the boundary membership the exports follow, the fixed
low-memory constants — rendered from the emitter's own tables so the
record cannot drift from the artifact. Inclusion is demand-driven: a
module carries the smallest subset of the registry its own shape closes
over, never more; what a given program's module actually carries is
readable from its `name` section. The package's extraction moved no byte,
and the compiler's standing byte pins hold. A **dynamic** module
(chapters 6 and 9) embeds none of the importable helpers: it imports them
from the core instance it loads against, and the low region below its own
static data is the core instance's.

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
| 2088..2092 | memory-statistics base cell: the u32 address of the bump-reserved statistics region (0 = never reserved) — module-internal state the specification exports read, never a host-readable layout |
| 2096..2104 | panic-hook state (hook builds only): the registered closure's pointer (0 = none) and the fire path's re-entry flag — module-internal state, written by `__rho_panic_hook_set` and the export entries' prologues |
| 2112..2128 | alloc-log state: table base, capacity, live count, tombstone count |
| 2560..2568 | stdin queue state: unconsumed byte count (2560), end-of-input flag (2564) |
| 2688..3712 | the stdin queue's byte buffer (1024 bytes) |
| 3712..3840 | free-list head table: one LIFO head word per size class, 32 classes |
| 3840..3864 | the trap record (below) |
| 3864..3876 | drop-stack state: base address (0 = never reserved), live count, capacity |
| 3876..3888 | shadow-stack state (debug builds only): base, live count, capacity |
| 3888..3892 | the trap law's entry-live count: the live-object count the most recent crossing of an export entry recorded (chapter 9's leak window reads it) |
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
answering it, the exit-time check a conforming host runs — beside its
trap-law twin `__rho_trap_leaked()`, which answers the trapped call's
surviving allocations after a trap (chapter 6's export classes;
spec/internals/memory.md carries the trap law). A block whose
strong count reached zero but whose weak count has not stays addressable
(its contents disposed) and is not recycled until the weak count drops too.

Beside the live-object counter the allocator keeps the memory statistics in a
bump-reserved region the base cell above points at (reserved on the first
allocation, kept for the module's life; a heap-reset build clears the cell and
the statistics restart with the heap): `allocations` and `deallocations` count
every `rho_alloc` completion and every object recycle — exactly the events the
live counter increments and decrements on, so `allocations - deallocations`
answers `__rho_live_objects()` at every pause and the chapter 9 leak law reads
the same through both — `live bytes` sums the live blocks' class sizes and
`high water` holds its peak, and a per-class histogram carries the live count
per size class. Collection buffers, static immortals and the oversize ladder
escapes (requests of 32 MiB and up, which are never recycled) stay outside the
bytes and the histogram; oversize allocations still ride the two event
counters. Every module exports the statistics read-side beside the leak
counter: `__rho_stats_allocs()`, `__rho_stats_frees()`,
`__rho_stats_live_bytes()`, `__rho_stats_high_water()` (i64 answers, 0 before
the first allocation), `__rho_stats_pages()` (the linear memory's current page
count) and `__rho_stats_hist(class)` (the live count in one size class, 0 for
an index outside the 32-class ladder). They are specification names under the
same law as `__rho_live_objects`; `std/memory` is the program-facing surface
over them.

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
| 2 | out of memory | the size that did not fit | 0 | the allocating expression's site (0 where a shared runtime helper allocated) | 0 |
| 3 | integer division fault | the divisor's low 32 bits | the dividend's low 32 bits | the division site | 0 |
| 4 | stack budget exceeded | the budget in bytes | the bytes charged so far | the entry function's declaration | 0 |
| 5 | assertion failure | 0 | 0 | the call site | the message bytes' address and length |
| 6 | extern result allocation failure | 0 | 0 | the extern call site | 0 |
| 7 | `main` returned Err | the payload string's address when E is string, else 0 | 0 | the site that produced the Err | 0 |
| 8 | `unwrap()` on None | 0 | 0 | the call site | the fixed message "unwrap on None" |
| 9 | integer overflow (debug builds, and a release build through the `overflow = "trap"` opt-in) | the right operand's low 32 bits | the left operand's low 32 bits | the operator's site | 0 |
| 10 | negative constructor count | the count as computed | 0 | the call site | 0 |
| 11 | Map/Set mutated during iteration | the recorded generation | the counter read | the loop's site | the fixed message "map changed during iteration" |
| 12 | unbound optional extern | 0 | 0 | the call site | the message naming the extern: "unbound optional extern 'ns.name'" |
| 13 | invalid boundary span | the span's start address | the refused byte length | the boundary declaration the crossing rode | 0 |
| 14 | library invariant failed (the std trap entry's `TrapKind.InvariantFailed`) | the use's first operand | the use's second operand | the use's third operand (0 where the kind carries a pair) | the trap site's source offset (msgLen stays 0) |
| 15 | library unsupported shape (`TrapKind.UnsupportedShape`) | the first offending axis | lenA: one shape's length along it | lenB: the other's | the trap site's source offset (msgLen stays 0) |
| 16 | library buffer changed under a callback (`TrapKind.BufferChanged`) | the expected length | the found length | 0 | the trap site's source offset (msgLen stays 0) |
| 17 | library dense index out of range (`TrapKind.DenseIndexOob`) | the offending index | the axis's length | the axis in its low half, the rank in its high half (both lossless below 65,536) | the trap site's source offset (msgLen stays 0) |

The four LIBRARY kinds (14-17) are the closed set the std trap entry
(`std/trap`'s `raise`) takes — the sanctioned door a library raises a trap
through, for a caller's program bug of the class an index form already is
(a shape broadcasting cannot resolve, an arity the rank refuses, a buffer
that changed under a callback, a dense index past its axis). The entry
carries no message — a message is not part of the record: the host's
rendered operands and the panic hook speak — and since the kinds spend all
three operand words on their own, their trap site moves to the
message-pointer word (the message-length word stays 0); every host that
renders a record resolves that word to file:line:col the same way it
resolves the offset word of every other kind. The entry's call lowers as
the record fill itself (the call never becomes a call), so a kind outside
the closed set is a type error at the argument and the entry has no
first-class value form (E0253): a dispatch could not name a site. Input a
caller can validate never takes this door — that is a typed error
(`docs/errors.md`, the entry's kinds section).

The record is write-on-trap within a call: nothing resets it while a call
runs, and the bytes survive the trap for the host to read — the trap
record, like the shadow stack, is engine-independent state in linear
memory. **Every export entry clears the record at its door**: `main` and
every `pub fn` export store kind 0 in their prologues (the instance-entry
set — the trap law's entry-live recording rides the same set), so a clean
call after a trap starts with nothing pending and a host that reads the
pair after the trap, before the recovery entry, sees exactly what the trap
wrote. The boundary plumbing (`rho_abi_alloc`, `rho_abi_alloc_obj`,
`rho_abi_free`, `rho_abi_reset`) is not in the entry set and leaves the
record alone. A run shape that calls each entry exactly once per instance
and never re-enters after a trap has no recovery entry to protect, and
the clear turns into pure erase-hazard there: every instance of the
threads tier instantiates against the SAME shared memory, so the record's
cells are global, and a sibling instance's entry-start clear landing in
the window between a trapped instance's fill and its own host's read
erases the record before the host reads it. `rho run --workers` compiles
the reset out for its run (`trapRecordReset: false` at the compiler's
emit options), which leaves the fills as the record's only writers within
the run — a trapped worker's own read then completes, or answers nothing
for a genuinely unchecked trap, never a torn answer — while every other
host's compile keeps the reset and the recovery law unchanged.

**The entry context saves and restores per depth.** The instance-entry
prologue's zeroing of the frame-budget counter (`g_stack`, chapter 3's
stack-budget check) is safe only at the TOP level: a module whose boundary
carries an `fn` value can be re-entered while an outer frame is still live
(the host's callable enters `rho_invoke` mid-extern-call), and a nested
entry that cleared the counter would discard the outer frames' charge —
every later discharge would then drive the counter negative and the
budget would stop protecting. The law, in every module whose surface
carries an `fn` value: an instance entry that finds live outer frames
saves the running entry context — the budget counter and, in the same
pairs layout, the trap-entry-live baseline of chapter 3's leak law — on
the **boundary region's save stack** (a fixed 64-entry block below the
heap start, beside the invoke area and the registration table), zeroes the
counter for its own frame, and restores the saved pair on EVERY return
path. A 65th nested entry has no slot to save into and traps with the
kind-4 record naming the depth against the bound — the re-entrancy bound
is part of the entry law, never a silent wrap. The trap path completes the
law: the trap helper zeroes the counter and the save depth before the
engine unwinds (nothing will ever restore them), and deliberately leaves
the trap-entry-live word alone — it holds the trapped call's own baseline,
which `__rho_trap_leaked()` reads after the trap. A module whose surface
carries no `fn` value can never be re-entered (`rho_invoke` is not
exported) and keeps the plain unconditional reset — byte-identical to the
shape the reset alone spells. The re-entrancy rule the whole section serves:
**calls that go out to JavaScript and back in run on the host's turn** —
the outer rho frame is parked inside its extern call while the inner
entry runs a fresh frame of its own, and rho never interleaves the two.

**The record's read side.** Every module exports
`rho_trap(ptr, cap) -> len` beside the leak counter and its twin — the one
supported read of the record, so a host never reaches into the low region
by raw address to learn what failed. With nothing pending (the kind word
0) it answers 0 and writes nothing. Otherwise it answers 24, the record's
fixed byte length, and — when `cap` holds them — copies the six words to
`ptr..ptr+24` in the record's own order (kind, index, length, offset,
msgPtr, msgLen). A `cap` below 24 still answers 24 and writes nothing, so
a sizing probe retries with a bigger buffer; the export never traps (the
copy runs only when the buffer holds the whole record) and never clears
(only an export entry's prologue clears). `trapState()` — the compiler
host API's reader and the generated glue's method — reads the same pair.

**The panic hook.** A module whose reachable code registered a hook
(`setPanicHook`, the section's panic-hook record naming the shape) runs
rho code inside the trap path itself: after the record is written and
before the `unreachable`, the trap body checks the hook slot (2096) and
the re-entry flag (2100) — with a hook armed and no re-entry in flight it
sets the flag, calls the fire path with the record's contents (the
message the kind carries; kind 7's index word rides as the `Err` payload
string it is), clears the flag and only then traps. The fire path builds
the `TrapInfo` the hook reads — kind, message, the entry source path,
the failing site's offset, and a debug build's shadow-stack frames,
innermost first — and dispatches the registered closure, which may log,
flush, or end the run with its own code through `std/process.exit`. A
trap INSIDE the fire re-enters the trap body with the flag still set,
skips the fire and traps at once: exactly one hook call per trap, the
record left holding the trap that started it all. Every export entry's
prologue clears the flag beside the kind word, so a host that continues a
trapped instance (the trap law) sees the hook armed again on its next
entry. A module that registers no hook emits the plain record-then-trap
body, byte for byte the shape this chapter has always specified, and
records no panic-hook section row.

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

**Runtime type tags.** Tags 0..11 are reserved for the built-in heap
objects: 0 string, 1 the scalar array, 2 the heap-element array, 3 Bytes,
4..7 the four Map key/value heap shapes, 8..9 the two Set shapes, 10 the
byte-packed array, 11 the half-packed array (`Array[f16]`/`Array[bf16]` —
two bytes per element, so the disposal walk recycles the buffer at
cap * 2). Every named type a module declares — structs, enums,
tuples, closure capture layouts — mints the next id from 16 in its own
compile; the supply is capped at 65536 (the tag word's low half), and
exceeding it is a compile-time crash, never silent corruption. IDs are
per-module — a module's own code and its objects' headers carry its own
tags, always — and the CROSS-MODULE identity is the registry's (chapter
6): at instantiation, every linked module's link-record registry rows —
each pool node's runtime tag beside its tag-free structural content hash —
resolve through the core instance's intern, and a type two separately
compiled modules describe answers ONE canonical id, keyed by the
structural content hash of the type (the type pool's node spelling, never
a compiler's mangled name). Generics monomorphize per module — each
instantiation of a generic gets its own layout and its own id, and the
section's composite kinds carry the canonical mangled key
(`Pair[i32, string]`) so a consumer spells the type without re-deriving
it. The link's doors cross the export boundary's own set (chapter 6's
case (b)): the flat kinds' heap shapes are the built-in tags above — a
flat crossing needs no id agreement — and a composite crossing rides the
shared core heap as the heap object it already is, the canonical ids the
identity the crossing and the handle surface read. A dependency whose
capability list names the `canonical-flat` policy crosses its composite
GROUP doors as the flat member expansion — a wire the consumer's plain
call does not speak — and its synthesized surface keeps every heap shape
out.

**Tuples** are structs: anonymous, positional fields named `"0"`, `"1"`,
..., same heap layout, same reference-counting, same disposal walk; the
canonical name is the spelled type (`"(i32, string)"`). On the boundary a
tuple rides its own VALUE kind (edge 15, chapter 2) — the layout spelled
like a struct's (this chapter's layout law), the JavaScript side the
fixed-length array `[T0, T1, ...]`, element j at position j (chapter 5's
table). A **value struct** is not a heap object at all — it rides one wasm
local per scalar member, laid out in field-declaration order; its
declaration still mints the heap-form record (the fields' absolute offsets
and the size this chapter's layout law spells), and that record is what
the boundary section writes when one crosses (chapter 5's flat wire —
the record's field offsets name the same member layout the inline element
and capture placements embed, rebased to the object form's +12). An
**inline enum** is the same story on the enum record: the member words (the
tag plus the payload words) are the representation, the record spells the
boxed-form layout the law lays out for every enum def. A **closure**
object carries the function-table slot at +12 and its captures from +16
(an inline group capture packs its member words into that span under the
same alignment rule); a **dyn** (trait-object) value is the closure object
of its witness, so a dyn box shares its witness's layout and id.

**The layout law** for struct fields and enum payload slots is the one
chapter 2's composite VALUE kinds record: fields in declaration order from
+12, each at its natural alignment (an 8-byte scalar or an 8-byte-wide
payload keeps it); an enum's variant rides the +8 word's high half and its
payload slots begin at +12. **The packed law** is the layout law's
declaration-selected twin: a struct marked `#[repr(packed)]`
lays its fields out in declaration order from byte 0 with NO alignment and
NO rounding — `sizeOf` is the packed byte total, `alignOf` is 1 — and its
record spells those byte offsets whole. A packed struct VALUE crossing the
flat wire re-lays the record to the object form (the packed offsets
rebased past the 12-byte header, the size grown and 8-rounded) while the
wire itself stays the flat member expansion; the `array-packed` kind's
payload names the packed stride so a host reads the raw region as the
field-by-field encoding without re-deriving anything. The 16-bit float
storage types (`f16`, `bf16`) are two-byte scalars in every placement:
a packed struct's field rides two bytes at its packed offset, an
`Array[f16]` slot two bytes at `data + 2*i` (the half-packed array's own
tag above); neither crosses the boundary as a scalar — a packed struct
crosses field by field like any struct, and the arrays cross as the
`array-packed` byte region. `Option[T]` and `Result[T, E]` are the built-in
enums they lower to: Some is variant 0, None variant 1 (`tag | (1 << 16)`
in the +8 word), Ok variant 0, Err variant 1; the section records each
payload slot's absolute offset so a host never re-derives the
width-dependent placement (an 8-byte inner keeps its natural alignment at
+16).

## 5 · Values across the host boundary {#values}

A boundary value is one of the shapes this table maps; anything else (an
array of non-boundary elements, a Map or Set keyed or elemented outside
the key law below, a trait object — `dyn Trait` crosses
no host boundary in 0.1, so an exported `dyn` parameter refuses with the
supported types named and its `.d.ts` is never produced — a weak
reference, a recursive composite) is outside the boundary set and the
checker refuses a signature that carries one. A **function type** is a
boundary value at an EXTERN's parameter position only (the fn kind, the
law below — an export position refuses naming the cure); a **handle**
is a boundary value where the handle face spells it (the handle kind,
the law below); an **extern handle** — the `extern "ns" type/class`
declaration's opaque host-object reference — is a boundary value at any
signature position of an extern door (the extern-handle kind, the law
below); a **value struct** and an
**inline enum** are boundary values under the flat wire only (the flat
boundary below — the default pointer wire refuses the signature, its
wording naming the flat cure; a group whose members reach another group
stays outside on both wires). One table, every cell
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
| Array[S] over a `#[repr(packed)]` struct | Uint8Array — the raw element region, `len * size` bytes at the packed stride, equal to the field-by-field encoding; OUT only (an export result or an extern parameter), never a parameter | Uint8Array |
| (T0, T1, ...) — a tuple | fixed-length array `[t0, t1, ...]`, position j is element j; a wrong arity refuses naming the tuple | `[T0, T1, ...]` |
| Array[string] | string[] in; copied out element by element (no view: the elements are heap objects) | string[] |
| Array[S] over an exported struct or tuple | the element's own array (S[] / tuple arrays), converted element by element, a wrong element named at its index | S[] |
| Map[K, V] | Map in (built through the module's table doors), Map out (read in the table's own slot order) | Map\<K, V\> |
| Set[T] | Set in and out, under the map's law with elements where keys live | Set\<T\> |
| struct S | plain object, field by field, nested included | interface S |
| enum E | payload-less variant: the variant name as a string; payload variant: a tagged object `{ tag: "name", f0, f1 }` (payload fields are positional — rho payloads carry no names) | discriminated union |
| Option[T] | Some → T, None → null | T \| null |
| Result[T, E] | Ok → T, Err → throws RhoError (runtime `name` "RhoError", payload the converted E); a parameter takes T or a RhoError handing an Err arm back — or, under the export's `[web.results]` `"value"` row, both arms answer as the union `{ ok: true, value: T } \| { ok: false, error: RhoError<E> }` | T (`@throws`); param T \| RhoError\<E\>; the value mode's union `{ ok: true; value: T } \| { ok: false; error: RhoError\<E\> }` |

The unsigned readings are the boundary's law, not a convenience: a `u32`
result reads back 4294967295 for the all-ones word, never -1, and the
validation refuses the signed spelling on the way in. An i64 parameter
accepts a safe integer number (inside the i64 range by construction) and
the glue converts with `BigInt(v)` before anything crosses.

**The value struct as a parameter, published.** The flat wire's
value-struct expansion is the shared memory's host door: a threads build
whose entry module spells `pub fn spanView(span: shared.NdSpan) -> i32`
under `[abi] canonical = "flat"` exports the door at arity 4 — the span's
own fields, one scalar word each — and answers a live span's base
address in the shared linear memory (a stale span answers 0). The host
cuts its typed array over the memory at the answered address; the
access rules (write only while no worker runs on the span, read only
after the publish-then-flag hand-off) are the `shared` unit's law,
stated in `docs/hosts.md`'s door section. The door is why the value
struct's flat expansion exists as a parameter form at an export — the
words are the boundary's, no heap object crosses, and the glue's
plain-object argument spells the same four fields.

**The Result mode law.** An export's `Result` answers the throw law by
default — the Err tag throws the `RhoError`, its `payload` the converted
Err value. The manifest's `[web.results]` table moves a named export's
Err to the value channel: `[web.results] name = "value"` (the only mode;
the default stays `"throw"`) makes that export answer the value union
`{ ok: true, value: T } | { ok: false, error: RhoError<E> }` — both arms
release the result object first, the Err arm riding the SAME `RhoError`
carrier the throw law uses (`error.payload` is the converted Err value),
so the arm's shape does not depend on the mode. An expected failure (a
parse miss in a hot loop) reads as a value, and the boundary's own
`TypeError` (a caller mistake, thrown before the module runs) stays on
the throw channel — the two distinguishable by `instanceof` without
parsing a message. The declarations spell the union in the export's
signature and drop the `@throws`. The configuration is strict: a key
naming no exported function, naming an export whose result is not a
`Result`, or spelling any mode but `"value"` refuses the build by name.

**The fn kind — closures crossing OUT.** A boundary value whose rho type
is an `fn` type crosses as TWO i32 slots at the signature position: the
**boundary thunk's** funcref-table slot, then the closure object pointer
(the environment). The thunk is the module's own hoisted trampoline, one
per distinct fn signature, of the ONE uniform wasm signature
`(env: i32, argsPtr: i32) -> i32` — the body reads every parameter at the
fn record's recorded offset from `argsPtr`, dispatches through the
environment object's own table slot (+12, the borrowed-env convention
every fn-value call uses), writes the answer at the recorded result
offset, and returns 0. Because the signature is uniform, one dispatch
door serves every fn signature the module carries:

- **`rho_invoke(slot, env) -> i32`** — the host's callable enters here
  with the pair the import handed over; the body is one `call_indirect`
  through `slot` with the environment and the **invoke area** (the
  boundary region's fixed 512-byte block) as the two arguments. Presence
  law: exported exactly when a signature carries an `fn` value, beside
  `rho_js_release`.
- **`rho_js_release(env) -> i32`** — the release: it drops ONE
  registration of `env` from the module-side table (swap-remove; the
  object's ordinary disposal walk frees it when the count reaches zero)
  and answers the table's remaining live entries — the count that pins
  the crossing's lifetime. An `env` with no row answers the count
  unchanged: the release is idempotent.

The **registration table** is the lifetime law's keeper: a crossing that
hands a closure to the host runs the keep-alive first — one strong
reference into the module-side table per crossing (`__rho_closure_register`
on the module side, invisible to the reference-counting passes as a
borrowed read) — so the environment stays alive however long the host
holds the callable, and dies exactly one `rho_js_release` later. A host
that never releases leaks its registrations: the leak shows in
`__rho_live_objects`, and the count `rho_js_release` answers is the pin.
The **invoke area** is the packed argument/answer buffer both sides read
by the fn record's own offsets: the parameters in declaration order at
their recorded offsets (every scalar its own wasm width, every rich kind
its 4-byte pointer slot, natural alignment), the result slot after them.
The rich parameter objects the callable stores (a string, `Bytes`) are
ones the HOST allocated through `rho_abi_alloc` — the trampoline takes
ownership of the whole tree from the dispatch on, and the callee's frame
releases it like any parameter; the rich RESULT is the reverse (the
module allocated it, the callable reads and frees it with one
`rho_abi_free`). A callable is released exactly once per retained
crossing; the JS-facing shapes carry a `release()` and ride a
`FinalizationRegistry` as the fallback. The fn kind's OWN slots carry the
**invoke set** only — the boundary scalars, `string`, `Bytes` and
`Array[byte]`, packed within the area's 512 bytes; anything richer
refuses at the declaration naming the set (E0249), and an `fn` value at
an export position refuses naming the cure (E0248 — the door serves the
extern side only). An `optional` extern never carries an `fn` parameter
(the funcref-table dispatch and the registration pair are different
laws). Both specification names are **frozen now** (chapter 7), and the
capability list records `fn-values` when any signature carries the kind.

**The handle kind — instances crossing as held pointers.** A
handle-face struct's instances cross as ONE i32 — the heap object's
pointer — that a generated JavaScript class holds for as long as the
host keeps it: the VALUE kind is `handle` (code 21), a signature node
wrapping the struct's own shape record, spelled at the face's method
receivers and wherever an export's signature names the type (the
exported-type table's face byte and method table mark the row, chapter
7's face law spells the mode). The crossing's laws are three.
**One release**: the instance lives until its explicit
`rho_release(ptr)` — the handle surface's name for the same one-strong
drop `rho_abi_free` serves (the count falls, the ordinary disposal walk
frees the tree at zero) — and the class guards the second release
itself: `dispose()`, `[Symbol.dispose]` and the `FinalizationRegistry`
fallback are the three roads to that one call. **Use after dispose
refuses by name**: the class keeps the disposed flag beside the
pointer, and every member — a method, a field accessor, a second
dispose — checks it first and throws a `TypeError` naming the member
and the law; the module never sees the call. **The type check**: a
handle crossing back as a parameter is checked against the instance
the host holds AND the shape the signature spells — a live instance of
another face's class refuses naming the expected type, never a raw
pointer cast. The value view survives the face: `Type.fromValue(obj)`
builds a live instance from the plain shape the value face would have
crossed — one class, both spellings. An undisposed instance the host
drops is the registry's business, and a leak it misses shows in
`__rho_live_objects`; the capability list records `handles` when any
type carries the face.

**The extern-handle kind — the host's own objects crossing IN.** An
`extern "ns" type/class` declaration's value is a reference to ONE host
object: the module holds it as a `[RC header][namespace][id]` record
(the host's object-table id at +16, the section's namespace rank at
+12) whose last reference's drop fires the `rho.js_release(id)` import —
one release per object death, so the host table stays bounded and a
host GC sees the object exactly as long as rho does. The VALUE kind is
`extern-handle` (code 22), a signature node carrying the namespace, the
declared name, the object's runtime tag and the namespace's rank,
self-delimiting like the fn kind — a host materializes the record with
`rho_abi_alloc_obj(20, tag)` and writes the two words. The record is
distinct from the handle face's code 21: that kind's payload is a
pool-node edge into the module's own type pool (a shape this record has
no need to name — the object lives on the host side). The kind crosses
at any extern signature position, nested included; the capability list
records `extern-handles` when any declaration carries one.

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

**The collection law.** The element-walking kinds cross under one copy
rule and one validation rule. The copy rule: every crossing is a DEEP
COPY element by element — a result's elements are read out of linear
memory into fresh JavaScript values (the string array's strings, the
struct array's plain objects, the table's entries), a parameter's
elements are allocated into the module's memory one object at a time —
and no view ever exists over a collection (the typed scalar arrays'
`[web.views]` mode is theirs alone; a collection's elements are heap
objects, and a view over the slot array would alias objects the
module's RC may free). The validation rule: the whole tree is checked
before the first allocation (reading law 1), and a wrong element is
NAMED at its position — an array's `[j]`, a tuple's `.j`, a table
entry's `#N` with the key spelled `#N.key` before its value — so a
wrong tree costs one `TypeError`, never a half-built table.

**The view law.** The typed scalar arrays and the byte kinds have a
zero-copy face under the manifest's per-export `[web.views]`
configuration, and the face carries a lifetime law of its own — the
copy law above stays the default and every rule here is the opt-in's.

*The premise.* WebAssembly linear memory never moves: a region's
address is stable for as long as its object lives, and no collector
relocates it. A view is therefore always constructible while its
region is alive, and a copy is never forced by memory motion — the
only forced copies are shape-forced (`Array[bool]`, which has no
JavaScript typed array to alias with, and the element-heap kinds the
collection law keeps) or the parameter's own one copy in, which the
in-direction rule below spells. Nothing in the view's lifetime reads
a clock, a garbage collector's decision or any other nondeterminism:
every event that ends a view is an explicit host- or module-side
call, named in the law, and a program that makes the same calls sees
the same views die at the same points.

*The out face.* A view-mode result answers a typed array over the
answer's payload region in linear memory — no copy out and no release
at the call's end. The object stays HOST-OWNED (the registry the glue
keeps is the steward of its one strong count) until `release(view)`,
the one `rho_abi_free` the ordinary disposal walk serves; a second
release refuses by name, and never calling it leaks the object into
`__rho_live_objects`. The view reads validly until one of the named
death events, and past any of them the region is simply no longer the
host's:

- **a growth** — the `ArrayBuffer` the view rode detaches
  (`byteLength` reads 0; a detached view is refused by name at every
  boundary that would use it, never read as empty and never read
  wrong), and a view handed out after the call sits over the memory
  current at that call's end;
- **the release** — the region returns to the allocator and the next
  same-class allocation takes it back, so a read past `release(view)`
  names the new occupant's bytes (the recycling is observable by
  design — it is the law's evidence, and the refusal at the second
  release is its enforcement);
- **a heap reset** — the reset frees the very memory every view
  wraps, so the call refuses by name while any view is live;
- **the instance's disposal** — the memory goes with the instance a
  view wraps; a host holds the instance while any of its views lives.

*The in face.* Host bytes and module bytes are two linear memories: a
host `TypedArray` never aliases module memory, so a parameter pays
one copy in — the allocation and the copy, the wasm model's floor for
host-owned bytes — and the module owns the fresh object from the call
on (the parameter law: the callee's frame releases it). The view
configuration's explicit parameter keys — the `argN` entries a
manifest spells in a table, never the blanket `true` form, whose
parameters keep the copy law — open the window path beside that
default: when a configured parameter receives one of THE MODULE'S OWN
live views of the matching kind, the call passes the window itself —
no allocation and no copy, the argument binding to the offset/length
window the view already wraps. The window's lifetime is the call: the
ownership TRANSFERS to the module at the boundary (the parameter law
takes the object's one strong count; the glue drops its registry
entry before the call, so a later `release(view)` on the transferred
wrapper refuses by name), the host writes the round's bytes into the
window before the call and reads nothing through that wrapper
afterwards. An in-place kernel that hands the region back as a
view-mode result returns the window — the steady-state loop writes
the round's bytes into the view, calls, and receives the window as
the answer, with no copy in either direction and no allocation after
the first; a kernel that consumes its input (releasing the parameter
without keeping the region alive) makes the window a one-call window,
and the host recreates it per call at the copy path's cost — never
unsound, only not free. The transfer is exact about what may pass:

- the argument must be a live view THIS module handed out (the
  registry answers it; a foreign instance's view, a copy, or a plain
  host typed array takes the one-copy-in default);
- the view's kind must equal the parameter's kind — a `Bytes` view at
  an `Array[byte]` parameter, or a packed-array view at any parameter
  (a packed region crosses out only, so no parameter kind ever
  matches one), takes the copy default;
- the same live view at two configured positions of one call
  transfers at the first and copies at the second (deterministic,
  left to right; the copy reads the still-live region, and the
  transfer takes effect before the call);
- a stale view — one a growth detached — is refused by the ordinary
  detached probe before anything crosses.

*A view passed as an extern door's parameter keeps the borrow law*:
the calling rho code owns the object, the host reads the bytes for
the call only, and the pointer dies with the call — the same
three-word window a `Slice[T]` spells, which never itself crosses the
export boundary (a slice is a borrowing view that never lives on the
heap; the ABI carries single values and heap pointers, and the cure
is exporting the array or flattening the bounds into scalar
parameters). A worker-marked export carries no view mode at all: a
view wraps the instance's memory, and the region crosses no
postMessage.

**The storage law** (the `array-ref` edges' module side): an
`Array[S]` over a struct with unboxed inline storage — the lever that
packs elements into the array's own buffer, one strided member group
per element — keeps that storage for every machine-internal caller,
and converts at the crossing, so the wire hands exactly the word-slot
twin the row spells at EVERY edge the shape reaches: the exported
answer's top-level array, the same array behind an `Option`/`Result`
payload or a struct field (each carrier rebuilt fresh around the
converted edges — an async export converts at its one done hand-off,
the machine's own completions staying unboxed), a link door's answer
and parameters (the same bodies the `$name` doors name — a consumer's
call crosses the rows exactly like a host's), an export's parameter
(the host-built twin unboxes into the module's own storage at entry),
an extern's parameter (the call site boxes the twin it hands the
host's walk), and an extern's answer (the host-built twin unboxes
into the module's own storage before the body reads it). A table
whose VALUES reach such an array is the one edge the crossing cannot
serve — the module would have to rebuild the table entry by entry and
the entry protocol has no spelling there — so the signature refuses
at compile time (E0236 on an export, E0237 on an extern, the cure
named), the same move the `array-packed` kind's OUT-only law makes:
a shape the boundary admits always crosses exactly as the rows spell,
in both directions, and a broken shape never compiles to silent
corruption.

**The key law.** A Map's keys and a Set's elements ride the module's
hash-table insert, so they must be kinds the table can hash and
compare by content: the integer scalars, `bool`, `char`, `string`,
`Bytes`. A composite key has no equality the insert door can carry —
rho hashes by content, JavaScript identity is reference equality — so
a Map or Set keyed (or elemented) by a struct, tuple, enum, Option,
Result, another table, a float (the float keys' equality is not the
table's), or an array refuses (E0241's clause, the fix spelled: key
the entries by a scalar or a string, or export the pairs as a plain
struct). Map VALUES and Set-shaped anything else face no key law: any
boundary value recurses, a `Map[string, Point]` as legal as a
`Map[i64, i32]`.

**The table doors.** A table PARAMETER is built through the module's
own hash-table machinery — never re-made in the host. The build
allocates each key or value object through `rho_abi_alloc` (the
ownership law: the fresh objects enter the table at strong RC 1), then
calls `rho_abi_table_new(tag, wide)` once for the shell — the tag
picking the table's key/value heap shapes (chapter 3's tags 4..7 maps,
8..9 sets), the wide bit the wide-value slot stride — and one
`rho_abi_table_insert(obj, kLo, kHi, vLo, vHi, kStr)` per entry, the
insertion in the host Map's order; the table's own hash, probe, growth
and modification counter are the module's, and rho's later iteration
of that table answers the table's slot order (hash order, deliberately
unspecified — NOT the insertion order the JS side spelled). A result
table walks the live slots in that same slot order. Both doors are
specification exports (chapter 7's frozen list), present exactly when
a signature carries a Map or a Set; the door's guards trap with the
kind-13 record (a tag outside 4..9, a wide bit past 1, a wide set) —
the generated glue never meets them, it validates the same shapes on
its side and refuses as a `TypeError`.

**The flat boundary.** The composite law above is the default wire. The
manifest's `[abi] canonical = "flat"` moves a class of crossings to the
**flat wire**: a flat-eligible composite crosses as its flat expansion,
one wasm value per slot — a struct one value per field in declaration
order, a boxed enum the tag word plus one value per payload slot of the
widest variant's layout — and the build records the `canonical-flat`
policy name (chapter 2) so a host knows the wire before it calls. A
shape is eligible when its every slot is a boundary scalar (the table's
integer, float, bool and char rows, each riding its own wasm width —
i64 and u64 as one i64 word, bool and char as i32 words), the expansion
stays within sixteen slots (a struct of one to sixteen fields; an
enum's tag plus its widest layout's slots), and an enum's payloads are
**positionally uniform** — slot j carries the same scalar type in every
variant that has one, so a single layout serves every variant. An INLINE
GROUP — a value struct, or an inline enum — is its own flat expansion:
the value struct's member words are the wire slots (every member is a
boundary scalar by the eligibility rule, the nested group members
flattened), the inline enum's the tag plus the payload words
(variant-independent slot starts by construction, so the uniformity law
holds for free), and the export's wasm signature speaks them directly —
the door assembles a group parameter member-wise into the group locals
the body reads, validates the variant tag against the declared set
(the kind-13 record), range-checks the narrow scalars, and returns a
group result as the body's own member words, building no object for
either. An `Option` or a `Result` whose every payload is a scalar is
such an inline enum, so it crosses flat as the tag plus the payload
word (the pointer-wire shapes — the boundary-legal ones carrying a heap
or composite payload — keep this chapter's composite law). Every other
shape keeps the pointer wire unchanged: an `#[export]`-annotated heap
type (its instances are class handles, chapter 7 — a never-heap type's
annotation rides the flat wire like any group), a composite with a rich
or nested field, and anything past the slot budget — with one
boundary-set law the budget carries: a group past sixteen member words
(or with a non-scalar member) has no pointer form to fall back to, so
the checker refuses the signature outright instead of keeping it.

**The flat door.** The flattened export keeps its name and its section
rows: the export table still describes the SHAPES (the same heap-form
records the composite law spells, the generated declarations and the
JS API unchanged), and the policy row is what says the WIRE is their
flat expansion — a host that does not implement it refuses a module
naming `canonical-flat`, never calls its composite crossings with the
heap convention. What changes is the code at the door: the build sets a
thunk in front of the body, and the thunk is the module's first kind-13
emitter. It validates the flat slots IN WASM before the first byte
moves — the tag word against the declared variant count (a refusal
writes kind 13 with the offending tag, the variant count as the refused
bound, and the boundary declaration's site), each narrow scalar against
its range (the refused bound the range's top or floor), a char against
the surrogate holes, and every rich parameter span-checked
header-then-payload exactly as reading law 3 spells (the span's start
and the refused length the record's index and bound) — then constructs
the heap object the body reads and unpacks the object the body returns
into the flat slots. The door is the raw host's guard: a generated-glue
host never sees these traps, because the glue validates the same shapes
on its side (the reading laws above) and a wrong call refuses as a
`TypeError` without crossing; a raw host that skips the checks meets
the trap record instead of a silently corrupted read.

**The extern side reads the same table.** A composite, typed-scalar-array
or collection PARAMETER of an extern (chapter 8) crosses as the same heap
object the
export side produces — the section's import row spells the kind, the host
decodes through the same layout: a struct a plain object field by field,
an enum the variant name or the tagged object, an Option the inner value
or null, a typed scalar array its exact class over the data region, a
tuple the fixed-length array, a collection its JavaScript Map/Set/array
read from the live table or array. The
decode is a borrow (chapter 8's ownership law): the objects recycle once
the call returns, so the host reads during the call; whether a wrapper
hands the array's live view or a fresh copy is the wrapper's mode above
the wire — the wire hands the object pointer, length authoritative at
+12, data at +20, the same cells the table's row shapes spell.

**The three ownership classes.** Every value that crosses the boundary —
in either direction, through any of this ABI's doors — rides exactly one
of them, stated once here:

- **Owned blob** — a rich buffer value (a string, `Bytes`, a scalar array)
  whose bytes live in one linear-memory object the receiver owns outright:
  a rich parameter is allocated through `rho_abi_alloc` and becomes the
  module's from the call on; a rich result is allocated by the module and
  becomes the host's, released with exactly one `rho_abi_free`. The
  header's length field is authoritative from allocation.
- **Owned heap reference** — a composite value (struct, enum, Option,
  Result) whose pointer the receiver owns under the ordinary
  reference-counting law: the composite law above is this class's
  boundary spelling. The collection kinds ride the same class — a tuple
  is the heap object its layout spells, an element-walking array or a
  table the heap object its kind spells — with the collection law's
  copy rule above saying what ownership transfers element by element. A
  handle (an exported instance held by a JS class,
  the handle face of `#[export]`) is the same class held longer — the
  instance lives until its explicit release (`rho_release`, the handle
  surface's name for the same one-release law) instead of until one call
  returns.
- **Borrow** — a pointer lent for the duration of one call, ownership
  staying with the lender: a rich parameter of an extern (the calling rho
  code owns the object; the host reads the bytes for the call only,
  chapter 8) and, once the cross-module link exists, a parameter passed
  between rho modules. Borrow exists nowhere else on this boundary — a
  borrowed pointer must not be retained past the call, and no release
  API accepts one.

**The boundary's reading laws.** The reads a boundary crossing performs —
the JS path's check/build/read trio and, from the flat boundary on, their
wasm-side checks — live by four rules, stated once:

1. *Nothing crosses before every argument is checked.* A parameter tree is
   validated completely — shape, fields, elements, bounds — before its
   first byte is allocated; a wrong call never reaches the module (the
   generated glue refuses with a `TypeError` naming the export, the
   parameter and the path).
2. *Tag checks.* A composite read validates the variant tag it follows: an
   enum's tag must name a declared variant, an Option's or Result's high
   half must be exactly its two declared tags — any other word refuses
   naming the tag, never silently reads as one of the arms.
3. *Span checks.* Every pointer a read follows and every length it trusts
   must lie inside linear memory, checked before the first byte moves: a
   length that would run past the memory's end refuses naming the numbers
   — the JS path throws the refusal (`checkSpan`, @play-rho/runtime),
   the flat boundary traps with the kind-13 record above — never a
   silent truncated read, never the engine's bare out-of-bounds fault.
4. *The view is refreshed once per allocation.* `rho_abi_alloc` and
   `rho_abi_alloc_obj` may grow linear memory (every grow detaches the old
   buffer), so a writer re-reads the memory views exactly at each
   allocation and every write between two allocations reuses the pair it
   holds; a reader refreshes once on entry, never per slot.

**The raw-pointer protocol is implementer territory.** The `rho_abi_*`
accessors are the wire protocol between the generated glue and the module —
and the law a non-JS host or a self-hosted runtime implements. They never
appear in a `.d.ts` and never in the guide: users get the classes and
functions the generated declarations spell (every exported type a JS class
constructed through `Type.new(...)`, fields as accessors — views under
`[web.views]` for contiguous fields — composites as the plain objects and
tagged objects of the table above), and the guide teaches only those. The
**dynamic library's generated file** is the class law's home: every
`#[export]`-annotated type the module carries joins the returned module as
a class — a struct an instance class with field accessors and a `free()`
(the release for a value the host constructed and never handed to the
module), an enum a validated builder namespace (`Fill.new(value)`,
`Fill.Solid(s)`, `Fill.None()`), and an instance passes to any export whose
signature names the type by pointer. The static shapes keep today's law:
the generated declarations spell the shapes (a struct as an interface, an
enum as a discriminated union, interned through one
table so a type both annotated and signature-reached declares once), and
the `--web` glue exposes one method per export plus `liveObjects()`,
`release(view)` and `reset()` where the build carries them.

## 6 · Cross-module calls {#cross-module}

**The four link cases.** Two rho artifacts meet one of four ways, and
each has its own law:

- **(a) rho against rho from source.** A `rho.toml` project — or a source
  dependency — compiles its whole closure into one module: the same
  compiler, the same core, no boundary at all. This is the default and
  stays the default; source is what a package whose value is generics or
  cross-module inlining ships.
- **(b) rho against a precompiled `*.wasm` with no source.** The
  dependency ships its compiled module and its section (plus `abi.json`,
  the section as JSON for tools — the section is the truth). The consuming
  build reads the section with the one reader, synthesizes the
  dependency's surface from what it shipped (never a hand-spelled copy),
  type-checks the call sites against it, and links dynamically through
  the doors. The surface is concrete: a generic `pub` item of a binary
  package is callable only in an instantiation the package lists under
  `[lib.instantiate]` in its `rho.toml` — each listed one compiles into
  the module under its own `$name` door — and a call whose instantiation
  is unlisted refuses naming the two fixes (E0204: depend on the
  package's sources, or ask its owner to list the instantiation). A listed
  key that is not an instantiation spelling of the package refuses
  (E0242), and one whose signature leaves the instantiation keys' own gate
  — the flat set, the kinds a shared-heap call hands over raw (the
  scalars, string, Bytes, the scalar arrays) — refuses (E0243). The doors
  of the package's plain exports carry the export boundary's own set on
  both positions — the surface spells the composites whole, the named
  shapes as the `pub` declarations the signatures need — and an fn value
  has no door spelling anywhere (E0248). Chapter 9 carries the link
  path's loading mechanics.
- **(c) rho against a foreign module with no section.** A C-shaped
  signature under `extern "ns" fn ...` (chapter 8): the foreign module
  imports rho's `memory` and calls the exported functions through their
  flat signatures — shared memory is the whole contract. Composites
  across a foreign boundary are the component model's business,
  never this ABI's.
- **(d) modules from different compiler versions.** `abiMinor` never
  matters at a link. Two modules link when their `coreMajor`s are equal
  and each side's required `coreMinor` is met by the running core — the
  core record names the requirement, the loader refuses a differing
  major or an unmet minor naming both numbers and the fix — and during
  the toolchain's 0.x a core change rebuilds every dynamic library with
  the toolchain: the rebuild is the fix. A host may run several core
  generations side by side in separate memories, with the same reader.

Today's application artifact is **statically whole**: one module carries
the program, its runtime, and every dependency it imports — case (a) —
and its wasm import section names only host surfaces, never another rho
module. A **library** built with `rho build --lib` compiles to the
**dynamic shape**: its import section names the shared core's key plus
the host surfaces, and — when it is linked as a binary dependency — the
doors of the functions another module reached:

| Import namespace | When | Contents |
| --- | --- | --- |
| `wasi_snapshot_preview1` | a module that prints, reads or exits with a status | `fd_write` when it writes, `fd_read` when it reads input, `proc_exit` when it has a status-returning `main` (chapter 8) |
| `rho.core` | a dynamic library (`rho build --lib`) | a core instance's exports: the runtime helpers the module's inclusion set reached (the registry names, chapter 3), the four runtime globals (`g_heap_ptr`, `g_live_objects`, `g_trap_offset`, `g_stack`) in their fixed index order, and the shared linear `memory` — one heap, one bump pointer, the only way imported core bodies and the module's own pointers name the same bytes |
| `rho.oom` | hook-OOM builds with allocation reachable | `oom()` — the allocator's failure hook; trap-mode builds (the default) report through the kind-2 record and import nothing |
| `rho.memory` | threads builds | the one shared `WebAssembly.Memory` every instance and worker must receive — the importing host creates it from the import's own limits (chapter 4's walk) or binds one it already holds (the worker pool's); the generated web glue does the same, and exposes the instance's memory as `memory` so a pool's workers and the main instance share one linear memory |
| the extern namespaces | one entry per reachable REQUIRED `extern` declaration | the declared host functions (chapter 8); an uncalled extern contributes no import, and an optional extern contributes none even when called — its dispatch lives in the module's exported `rho_optional` table (chapter 8) |
| `rho.link.<dep>` | an application build that linked binary dependency `<dep>` (case (b)) | one import per `$name` door the program reached — the callee side of the door, bound to the pruned dependency's export at instantiate; the link manifest names the pairs (chapter 9) |

A static module without I/O, without the hook and without a called extern
loads with the **empty import object** — the conformance path of chapter 10
exercises exactly this law with the three shims.

**The dynamic module's memory law.** A dynamic module's own static data
(the string-literal pool) relocates to the dynamic region above the low
region, so the core instance's own static data at the plain 4096 never
collides with it in the shared linear memory. The loader grows the core's
memory over the module's relocated data, then aims the shared bump heap
above both pools by writing the module's heap-start fact (its static
data's end, 16-aligned — recorded in its `abi.json`'s `memory` block) into
the core instance's `g_heap_ptr` global before the first call. Both pools
sit below the heap and both read immortal to the range check (a pointer
below the heap base is never counted or freed, chapter 3), so the two
immortal regions coexist under one bump pointer.

**The per-module window.** Every linked module relocates its pool into
its OWN window of the dynamic region — one 64 KiB page boundary apart
from every other linked module's — because two pools that overlap corrupt
each other's literals. A module the consuming build compiles (a
`[link] separate` entry, the application itself) takes the next free page
above the windows already claimed: the build walks the linked modules in
order and never hands one window to two modules. A shipped artifact's
window is fixed — its baked pool addresses ride its bytes — and travels
as the `memory` block's `staticDataBase` and `heapStart` facts; a build
whose shipped windows overlap refuses naming both modules. The heap aim
RAISES only: a module loading against a core that an earlier module
already serves keeps the bump pointer above everything allocated so far,
so the pointer never travels back over live allocations. Several entry
modules therefore instantiate against ONE core instance — the chain
loader instantiates the core once and every entry against it, each entry
keeping its own literals in its own window.

**The consumer's link.** An application build that binds a binary
dependency compiles against the dependency's synthesized surface, then
prunes the dependency's module to the doors the program reached: every
function body no reached door's call graph names becomes three bytes
`unreachable` (no index remap, no instruction decoded), every data
segment the pruned functions were the last readers of drops whole, and
module and section rewrite together — the link record's callee and
segment lists are the only input the walk reads. Before the prune, the
build verifies each reached door against the dependency's own record: a
door the record does not carry, or a signature hash that disagrees,
refuses naming both sides — the shipped artifact is not the surface the
program was checked against — and a dependency whose bytes carry no
readable section or link record refuses naming the rebuild
(`rho build --lib`). Chapter 9 carries what the build writes and what
`rho run` chains.

**The type registry.** A linked chain resolves its cross-module type
identity at instantiation, through the core instance. The provider build
exports `__rho_core_register_type(hash: i64) -> i32` beside its identity
export — the intern over the STRUCTURAL CONTENT HASH of a shape (chapter
2's link record carries every pool node's hash beside its module-local
tag), never a mangled name and never a tag. The chain's loader walks the
linked modules' registry rows against it in load order: the first
presentation of a hash mints the next canonical id — ids start at 16, the
same base a compile's own ids mint from — and every later presentation of
the same hash answers the same id, so a type two separately compiled
modules describe resolves to ONE canonical id no matter which module
claimed it first or what tags their own code carries. A module's own
objects keep its local tags in the shared heap; the canonical ids are the
identity the registry answers and a composite crossing reads. The state
is the provider reserve's fixed region — the provider's own static data
ends by the count cell at 40956 and the entries sit at 40960, 2048
shapes of twelve bytes (hash low word, hash high word, id) below the
dynamic window — zero-initialized, allocator-free, and never touched by a
heap that starts at the window; a chain that names more shapes than the
registry holds meets the intern's 0 answer and the loader refuses naming
the count. A door's flat crossings (case (b)'s flat kinds) need none of
this — their kinds are the built-in tags' shapes, and the hash agreement
a door's signature already carries is the whole identity a raw crossing
needs — so a chain of flat crossings runs correctly against a core that
predates the registry; a core lacking the export refuses a chain that
registers naming the rebuild.

## 7 · Export naming {#naming}

The export surface has three classes, and the law separates them:

- **Specification names** — fixed by this document, never shortened. The
  list is **frozen**: `memory` (imported as
  `rho.memory` under threads), `rho_abi_alloc(len, kind)`,
  `rho_abi_alloc_obj(size, tag)`, `rho_abi_free(ptr)`, `rho_trap(ptr,
  cap) -> len` (the trap record's read side, chapter 3 — every module) and
  `__rho_live_objects` (every module), with the trap-law twin
  `__rho_trap_leaked` and the memory statistics' six getters (chapter 3's
  allocator — every module) beside them, and the table doors
  `rho_abi_table_new(tag, wide)` / `rho_abi_table_insert(obj, kLo, kHi,
  vLo, vHi, kStr)` (chapter 5's table doors — the Map/Set parameter
  build path, the module's own hash-table machinery; the doors' guards
  trap with the kind-13 record), and the closures-out pair
  `rho_invoke(slot, env)` / `rho_js_release(env)` (chapter 5's fn kind —
  the one dispatch every host-held callable enters, and the release that
  drops one registration and answers the table's remaining entries;
  present exactly when a signature carries an `fn` value), and the
  handle surface's release door `rho_release(ptr)` (chapter 5's handle
  kind — the same one-release drop `rho_abi_free` serves, the generated
  class's `dispose()` / `[Symbol.dispose]()` / finalizer's spelling;
  present exactly when a handle face is present). Presence
  follows the boundary's
  needs where this list says so: the boundary allocators
  are present exactly when the boundary needs
  them: a signature carrying a rich or composite value, or the exported-type
  table below (a table with any row exports `rho_abi_alloc_obj`; an
  annotated type with a rich member — a string, Bytes or buffer field or
  payload — exports the plain pair too; a dynamic module re-exports the
  core instance's pair under these names) — and the table doors are
  present exactly when a signature carries a Map or a Set (an import row
  carrying one needs no doors: the decode reads the shape records only,
  the doors are the parameter BUILD path, an export-side need) — `rho_abi_reset()` (heap-reset
  builds; the whole-heap reset requires an **outstanding count of zero**:
  while a trap record is pending AND the trapped call's surviving
  allocations are nonzero — the difference `__rho_trap_leaked()` answers —
  the reset answers 0, drops nothing, and leaves the record and the
  survivors as the trap left them; the way out is reading the pair, then
  making a clean export call, whose entry clears the record, then
  resetting), `rho_optional` — the optional externs' dispatch table (chapter
  8's protocol), present exactly when the module keeps an optional extern:
  one nullable funcref slot per kept declaration, NULL the unbound law —
  `main` and its WASI-command `_start` wrapper (program
  builds), and the core surface's own names a dynamic library's import
  key carries: the registry helpers (chapter 3), the four runtime
  globals, `memory`, the core instance's identity export
  `__rho_core_version() -> i64` (chapter 1's pair, packed major-high,
  minor-low), and the type registry's intern
  `__rho_core_register_type(hash: i64) -> i32` (chapter 6 — the canonical
  id a linked chain's shared types resolve to, 0 the failure report). The frozen six never gain a sibling by growing a parameter
  or changing an answer's meaning — that is an `abiMajor` (chapter 1's
  versioning law); a new specification export joins the list additively,
  a `abiMinor` rise. A scalar-only static module in default mode carries
  the always-on ones (`memory`, `__rho_live_objects`, `__rho_trap_leaked`,
  `rho_trap`, the getters) and none of the conditional ones.
- **Link doors** — a library build's second spelling of every entry
  export: the same function index under the `$name` spelling (`$shout`
  beside `shout`) — a name no rho identifier can spell, so a rho caller
  and a host caller cannot collide. The door's signature is the export
  boundary's own: the crossing carries the kinds the host face carries,
  the composites as the heap records they already are (chapter 6's case
  (b)). The section's link record keys each door by its signature's
  content hash (chapter 2), and the consumer's link binds the program's
  imports to the pruned module's doors (chapter 6's case (b)). A build
  naming the `canonical-flat` policy crosses its composite GROUP doors
  as the flat member expansion — a wire the consumer's plain call does
  not speak — and its synthesized surface keeps the heap shapes out.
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
  rides along). The struct's face decides HOW its instances cross: the
  value face (the default, spelled `#[export(value)]`) keeps the
  by-value construction the shape record spells; the handle face —
  spelled `#[export(handle)]`, and the bare mark's own default when the
  struct declares `pub` inherent methods taking `self` — makes the
  type's instances the held pointers of chapter 5's handle kind. The
  face's rows: the exported-type table's record gains the face byte and
  the method table, the type's `pub` inherent methods export under the
  dotted names `Type.method` (the receiver is parameter 0 and crosses
  as the handle kind — a type's own `self` is the one position the DAG
  law's carve-out lets close a shape cycle), `rho_release` joins the
  specification names, and the capability list records `handles`. Only
  the type's own inherent methods cross — a trait impl's stay internal —
  and a method's parameters keep the fn kind's laws: an `fn` parameter
  refuses at the position law (E0248; the callable is the extern side's
  kind, the invoke set E0249's alone).
- **The worker mark** — `#[export(worker)]` on an exported `pub fn`
  (or the second argument of a rename, `#[export("jsName", worker)]`) —
  is the long-export law: the generated glue answers the export's call
  with a `Promise`, the call running on a worker instance of the same
  module (its own linear memory, its own heap, its own trap records),
  the result crossing by value through the worker runner's postMessage
  protocol (the runtime package's; the compiled module posts once and
  every call reuses the one worker the glue spawns lazily at the first
  worker-marked call). The mark rides the section as the worker-exports
  record (chapter 2's kind 14) and the declarations spell the row
  `Promise<T>`. The mark is a module-level law: a worker instance binds
  no host function — its import table carries the WASI shims (whose
  writes discard) and the built-in groups' defaults, and a JavaScript
  function cannot cross postMessage — so an export marked worker beside
  a REQUIRED extern refuses at the checker (E0250); an `optional` extern
  stays legal, its worker-side slot null (the documented absent-binding
  law: an optional call in the worker traps naming the extern). A direct
  print in the worker-marked body warns (W0205) — the worker's stdout is
  discarded, the main thread owns the program's output channel — and a
  `[web.views]` entry naming a worker-marked export refuses the build
  (a view wraps the main instance's memory; the worker instance's
  regions cross no postMessage). A build with the threads feature
  refuses the spawn at run time by name: a worker instance shares no
  memory pool with the page.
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
the offending member last: E0240 for a reached type that is not pub, E0241
for a member outside the boundary set (a closure or fn value, a trait
object, a slice view, a weak reference, an array over enum values, a table
keyed or elemented outside the key law, a nested Result, an Option inside
an Option, a recursive shape),
E0219 for the inline groups (a value struct, a fixed array, an inline enum
— groups of wasm locals with no heap object to record).

**Placement.** The mark refuses wherever the boundary cannot exist (E0238):
on a non-pub item, on an item kind with no export slot (a trait, a
constant, an extern, an impl or trait method), on a generic type (no
concrete shape exists to record), on a face the kind cannot carry (the
handle face on an enum or a value struct — no pointer exists to hold),
and on a rename that no declaration file
could spell — a reserved word or a non-identifier. Two exports resolving to
one JavaScript name refuse (E0239): the wasm export section, the generated
declarations and the glue each carry one entry per name, so a rename
landing on a name another export already carries — its rho name or another
rename — is refused naming both sides. The handle face runs the same law
over the generated class's own namespace: `dispose` is the release
member's reserved name, and a method whose name a field already carries
refuses under the same code.

The module also carries the standard `name` custom section (module and
function names, imports included) for profilers — with the dynamic
library's release law: a `rho build --lib` artifact strips it (a shipped
`<name>.wasm` carries no function names), and `--names` keeps it for
profilers; every other build keeps the section always.
A release library's export surface is the specification names, the entry
exports, and the doors — the doors riding the link record beside the core
record's registry names, and the section carrying nothing else.

## 8 · The host extern protocol {#externs}

An `extern` declaration is the source's only way to name an environment
service, and the ABI's law for it is **declare-and-bind**: the declaration
spells the namespace and the signature in the source, the module's import
section carries it, and the host binds it at instantiate. The built-in
groups are the `rho_*` namespaces the vocabulary fixes, in the canonical
order the capability list records them:

`rho_clock` (clock), `rho_canvas` (canvas), `rho_webaudio` (audio),
`rho_serial` (serial ports), `rho_securerandom` (crypto), `rho_log`
(console), `rho_stream` (stream input), `rho_env` (the program's
arguments and environment), `rho_process` (the process surface — the
exit handoff, the cancellation poll and the interrupt registration),
`rho_net` (sockets — the group std/net wraps; a socket is a live
connection no host invents, so there is no default binding: a host that
serves the group binds it, a host that binds none refuses the module
naming it) and `rho_debug` (the instrumented
build's step hook).

A user-chosen namespace (`extern "env" fn ...`) is a raw import the section's
import table carries; it joins no capability list. Each reachable extern
appears in the section's import table with its boundary signature — module,
field, parameters with their source names, the optional result, and the
v10 optional cell — so a binding generator types the host functions from
the module alone.

**The boundary set.** An extern's RESULT keeps to the flat set: the
scalars, string, Bytes, Array[byte] and unit — the kinds a host can
produce through `rho_abi_alloc` alone. The one composite answer is the
`throws` mark's (`extern "ns" throws fn ...;`): the checker wraps the
declared return into `Result[T, JsError]` — T itself stays inside the
flat set, `JsError { name, message }` is the compiler-provided struct
carrying the caught exception's constructor name and message text — and
the section's import row records the wrapped composite beside the throws
cell (chapter 2). The boundary's wrapper (a generated glue, or a raw host
implementing the same law) catches the host function's exception and
BUILDS the Err arm the composite law's way — the `rho_abi_alloc_obj`
shell, the JsError fields, the variant tag — and answers the pointer; a
group without the mark keeps the default law, the exception propagating
out of the export call uncaptured. The mark refuses beside `optional`
(the optional dispatch runs inside the module, no boundary to catch at)
and beside a source-declared Result return (the wrap is the mark's own
doing — a double wrap refuses, E0245). An `fn` value refuses here with
the position law, E0248 — the kind rides a PARAMETER only. An extern's
PARAMETERS carry the
export side's set (chapter 5's table): the flat kinds, the typed scalar
arrays, and the composite kinds — structs, enums, Option, the tuples
under their own kind, and the element-walking collections (Array[string],
an array over an exported struct, a Map, a Set — a table parameter
decodes BORROWED, its entries read from the live table during the call,
no doors involved: the doors build a table, an import row only reads
one) — and, since abi 1.4, the `fn` kind: a parameter whose rho type is
an `fn` type crosses as the registration pair chapter 5 spells (the
boundary thunk's table slot, then the closure object pointer), the host
receives a callable that enters `rho_invoke`, and the module-side
registration table keeps the environment alive until the host calls
`rho_js_release`. The fn kind's own slots keep to the invoke set (the
checkered refusal names it, E0249). And, since abi 1.6, the
`extern-handle` kind: a parameter whose rho type is an `extern "ns"
type/class` declaration's value crosses as the opaque module-side
record chapter 5 spells (the `[RC header][namespace][id]` pointer), the
host binding answers the declared member through the `rho_extern_<ns>`
doors, and the record's last drop fires the `rho.js_release` import.
The
checker refuses the rest with the path named: a parameter's shape whose
boundary closure reaches a private type or a boundary-crossing shape
refuses like an export's (the privacy voice and the boundary voice), and
a Result parameter refuses outright — an Err arm has no receiving mapping
on the extern side, since a parameter cannot hand an Err back.

**The ownership law** (chapter 5's, read backwards for the import side): a
rich parameter of an extern is an object the CALLING rho code owns — the
module passes the pointer, the host borrows the bytes for the call only and
must not retain the pointer past it, and the caller's ordinary RC releases
the object. The law now covers the composite decode and the typed-array
read: the host's decoded objects and its views over the array's data
region are the borrow's faces — reads happen during the call (a wrapper
may hand a fresh copy instead; the wire itself always hands the pointer,
and the pointer dies with the call). A rich result of an extern is a pointer the HOST allocated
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

**Optional externs.** `extern "ns" optional fn ...;` declares a service the
host may omit, and the protocol is **declare-and-dispatch**: the
declaration rides the section's import table like any extern, with the
optional cell set (`1` and the slot number) — but it contributes NO wasm
import. Instead the module declares one funcref table over the kept
optional externs' signatures and exports it as `rho_optional` (the export
table's kind-1 row), one nullable slot per kept optional extern, NULL the
unbound law. The slot numbering is the reachability walk's: only the
optional externs the program can reach keep their slots (and their pool
literals), numbered in declaration order among the kept. A host that holds
a binding writes it into the table after instantiation — a plain JS
function is not itself a funcref (the engines refuse it at `Table.set`),
so a JS loader bridges the callable through a minimal wasm wrapper
importing it and exporting the forwarding function (`@play-rho/runtime`'s
`wasmBridgeFunction`; the compiler's `hostFunctionBridge` is the same law
for its own convenience layer); a host that binds none leaves every slot
NULL and the module still instantiates. A call to a bound slot dispatches
through the table (`call_indirect`); a call to an unbound slot traps
before the dispatch — the null guard fills the kind-12 record naming the
extern and traps. The program probes instead of calling blind: the
`externBound(ns, name)` builtin answers whether the pair is bound, through
a runtime helper that compares the arguments against the interned
declaration literals and reads the slot. Two reach laws keep the shape
honest: an `externBound` probe keeps its whole optional group's slots
alive (the helper reads every kept slot), and a module that calls an
optional extern carries the trap helper and the string helpers the guard
and the probe use. The build reports the `optional-externs` capability
when any kept extern is optional — a host reading the capability list
knows the module tolerates the group's absence before it instantiates.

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

**The host tiers.** The manifest's `[host]` table names the surface the
build's host offers: `wasi = "none" | "streams" | "fs" | "full"` (an
absent table or key is `full` — byte-identical to the shape before the
key existed). `none` offers no WASI; `streams` the fd 0/1/2 tier; `fs`
that plus the file functions; `full` everything the seam declares —
today the fs set and the blocking wait, the spelling naming the whole
surface so a future tier needs no new word. The compiler
enforces the named surface at every need (E0302):
`print`/`println`/`eprint`/`eprintln` and `readLine` refuse at their
call sites under `none` (their emitted `fd_write`/`fd_read`), a
status-returning `main` refuses at the entry point under `none` (its
`_start` wrapper imports `proc_exit`; a unit main's wrapper imports
nothing and compiles, and a library build — no wrapper at all — keeps
its main), and a `wasi_snapshot_preview1` extern declaration refuses at
the declaration when its tier is withheld — the file functions under
`streams`, the blocking wait under `fs` (the wait rides `full` alone),
any preview1 function under `none`. A module built under `none`
instantiates from the empty import object.
The section's capability list records the tiers the import section
carries, fixed imports included (print's `fd_write` records
`wasi-streams` in a module that declares no extern at all; a status
main's `proc_exit` does the same), so a host binding no fs shim refuses
the module by name at instantiate — `RhoFsUnavailable`, naming the fs
functions and the cure (bind a shim over `wasi_snapshot_preview1`:
node:fs on Node, the Origin-Private File System or an in-memory map on
a page) — on `rho run`'s own load path and on the shared loader's
(`@play-rho/runtime`'s `instantiateModule`) alike, and never as a bare
missing-import trap. The blocking wait refuses the same way —
`RhoPollUnavailable`, naming the wait, the `wasi-poll` tier and the
alternative: a blocking host binds a real wait through its import
object (the CLI's own does), and a browser page, which cannot block its
thread at all, answers the refusal and names the language's `await`
(the async seam) as the door that fits it. The glue's wasi shims are
generated for exactly the declared subset (the streams trio, each
emitted only when the module imports it), and extern groups stay
declared in source in every tier.

## 9 · Loading paths {#loading}

The static path is the primary one; a conforming host needs nothing
rho-specific to load a static artifact. The dynamic path is the library
shape's, and its only rho-specific need is the core instance.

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
shape), the `pub fn` exports, `__rho_live_objects`, its trap-law twin
`__rho_trap_leaked`, the trap record's read side `rho_trap(ptr, cap)`
(chapter 3), and the boundary allocators when the signatures carry
rich values. A host ends a `_start`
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
on nothing. A call without the bytes reads the sibling module the build
wrote beside the glue (Node fs or fetch) — unless the module fit the
`--inline-max-bytes` threshold (`[web] inline-max-bytes` spells the same;
`0`, never, the default): the glue then carries the module as one base64
constant and `load()` instantiates that, one self-contained file with no
sibling fetch, the small-module case the loaders' own embedding has always
served. The threshold names only what the glue reads — the `.wasm` artifact
lands beside the glue either way, byte-identical under both shapes.

**The vite plugin** compiles each `.rho` entry the build imports to its
own wasm asset and resolves the import to the same generated glue,
instantiated once at import time (top-level await) — under the plugin every
entry is its own static artifact with the same contract as chapter 8's
shims. A threads build's glue binds `rho.memory` itself (the limits baked
from the import's own numbers at generation; a memory the host hands in
`options.imports` wins) and exposes it as the module's `memory`, and the
plugin's `workers` option spawns the runtime package's worker pool beside
that memory — `rhoPlugin({ workers: N })` mirrors `rho run --workers N`'s
law: N in 1..64, the module threads-built with the designated
`workerMain(workerId: i32)` entry (each refusal naming its cure), the pool
spawned before any export runs, `main()` awaiting the pool's `ready`
before its first call (a worker's bootstrap — the Blob URL's script
fetch — is the main thread's own task; a main that spins on
worker-produced flags never yields it, so running main before the
workers are up livelocks the run), then joining the pool after a
successful run (status 0) and terminating it on a failed or thrown one.
The pool is a client-environment shape: an SSR build loads the module
without one. An **installed `--lib` package** rides the same glue: the plugin
recognizes the package by its `rho` marker (`{ abi, module, core }`),
reads the shipped wasm and `abi.json`, and generates the dynamic flavor
below, so the bare-specifier import keeps the package's own `.d.ts`.

**The dynamic path (`rho build --lib`).** A library build writes the
four-file artifact set — `<name>.wasm` (the dynamic module: its own units
only; the runtime arrives through `rho.core`), `<name>.js` (the loader),
`<name>.d.ts`, `<name>.abi.json` (the per-module instance of chapters 1, 3
and 5: identity, the memory law, every export's signature and the exported
types' shape records — data a consumer reads with `JSON.parse`, never a
loader), plus the `package.json` skeleton whose `rho` marker names the ABI
version, the module and the required core pair. The loader is one async
function: it takes the core instance's exports object (`options.core` —
a **core provider build's** exports; the compiler's provider mode shapes a
default release build to export the whole importable surface, the four
globals, the memory and the identity export, and to start its own heap
above the 64 KiB dynamic window), refuses a non-instance and a version
mismatch by name before anything instantiates, validates the exact
`rho.core` field set the module imports, grows the shared memory over the
module's relocated static data, aims the bump heap above it
(chapter 6's memory law), instantiates, and returns one method per export
plus the exported types' class surface (chapter 5's class law). One load
answers one instance; several loads compose against ONE core instance
when their windows are disjoint (chapter 6's per-module window): each
load grows the shared memory over its own window and raises the bump
heap past it — never lowers it — so a page hosting several entry modules
instantiates one core and loads every module against it, the shared heap
serving all of them without a later load rewinding over an earlier one's
live allocations. The same law runs
without the loader: a plain host reads the numbers from `abi.json`, grows
and patches by hand, and instantiates with `{ "rho.core": coreExports,
wasi_snapshot_preview1 }` — chapter 10's leg (b) is exactly that host,
no rho package on the page.

**The shared library (`rho build --lib --shared`, and `--both`).** The
shared build writes the same dynamic module — the shape above is the ABI's
and does not move — and a loader whose `core` option is OPTIONAL: a load
that omits it creates the default core first, through the `@play-rho/runtime`
package the loader imports (`createCore()` instantiates the core provider
wasm that package ships, binding the caller's `write`/`read` so a print a
core helper formats lands on the caller's sink, and compiling those bytes
once per JavaScript realm), and then runs the same law an explicit core
takes — identity, version pair, the module's exact `rho.core` field set,
the grow, the heap aim. An `options.core` a host hands is still honored in
full: the host-managed core is the way several independently built
libraries share one heap (the composition law above), while libraries
loaded without one default to a core instance per library, every instance
served by the same compiled core bytes. The package skeleton declares the
`@play-rho/runtime` dependency (the loader's import resolves in a fresh
consumer's install), names `shared: true` beside the required core pair in
its `rho` marker, and the version pair the loader refuses on is the pair
that marker names — a foreign core with a different major, or a minor
below the module's requirement, is refused naming both sides exactly as
the explicit path refuses it. `--lib --both` writes the auto-core loader
at the package's main entry AND the explicit-core loader beside it (the
`./core` subpath), over one wasm and one `abi.json`: the zero-configuration
reading is the default one, the host-managed core the spelled-out
alternative. The runtime package is the integration surface for hosts that
own the runtime: `createCore(options?)`/`loadCore()` build a core with
injectable `bytes`/`write`/`read`/`imports`/`memory`,
`coreVersionOf()` reads the identity pair back, and the core provider wasm
ships as the package's `core.wasm` asset — a host can provision its own
core and hand it to every loader's `options.core` without any generated
file knowing.

**The link path (case (b)'s mechanics).** An application build that
binds a binary dependency — a dependency root carrying `<name>.wasm`
beside its `<name>.abi.json` and no rho sources — compiles against a
surface synthesized from the dependency's own section, then writes three
artifacts beside the application's module: the **pruned dependency**
(chapter 6's link law — unreached bodies `unreachable`, unreferenced
segments dropped, module and section rewritten together), the **link
manifest** (`<app>.link.json`: each dependency's module, its
`rho.link.<dep>` import key, the doors reached, the memory facts the
chain aims — each pool's base and the heap start the shared bump pointer
starts above — and the prune's counts), and the application's own module,
whose import section names the reached doors. **`rho run`** reads the
manifest and chains the load: one core instance (a core-provider build),
then every pruned dependency against it, the chain's type identities
resolved through the core instance's registry before the application
instantiates (chapter 6 — a refusal there names the chain, never a run),
then the application — the
linked program's output is bit-identical to the all-source build's.
**`[link] separate = ["name"]`** builds a SOURCE dependency as its own
dynamic module (the dependency's own manifest's `[lib.instantiate]`
applying) and links it through the same path. **`rho abi <file.wasm>`**
reads any rho module's self-description — the declarations (`.d.ts`), the
`abi.json` and the capability list, the doors printed for a linkable one
— the one tool face of chapter 2's records.

## Source maps (optional) {#source-maps}

A build may carry a **source map** — the DevTools layer over the same
compile, independent of the `debug` instruments (a release build can carry
one; a debug build can carry both layers, and the debug instruments change
no mapping). `rho build --sourcemap[=embedded|external]` emits
`<name>.wasm.map` and the `sourceMappingURL` custom section;
`rhoPlugin`/`rhoEsbuildPlugin`/`rhoWebpackPlugin` do the same for a bundler
build. Code generation is UNCHANGED: the build without the flag is
byte-identical to the plain shape, the build with one differs by the
appended custom section alone. The map cannot show a rho value — the
rho-native debugger stays primary; this layer exists so a browser's DevTools
sees the `.rho` files.

**The section.** A custom section (id 0) named `sourceMappingURL` — the name
a plain LEB-prefixed UTF-8 string, no NUL — whose payload is the map's URL:
the side file's name (`out.wasm.map` beside `out.wasm`) for the external
spelling, or a `data:application/json;base64,…` URL for the embedded one.
The section rides LAST; custom sections are legal anywhere, and appending
keeps every byte the map's offsets name exactly where they were. The
engines' debuggers read the module's custom sections and resolve the URL
against the wasm script's own.

**The map.** Source Map v3 in the wasm debugging dialect:

- ONE map per module; every mapping sits on generated **line 0** — the
  module is one "line" to the debugger — so the `mappings` string carries no
  `;` at all.
- A mapping's generated **column is the instruction's module byte offset** —
  the same number the engines report: `Error.stack`'s
  `wasm-function[N]:0x…` frames are module-relative, and the debugger's
  `Location` for a wasm script spells `{ lineNumber: 0, columnNumber:
  moduleOffset }` (both read off a real engine, and pinned by the
  source-map suite's engine leg). A breakpoint set on a mapped `.rho` line
  resolves through the map to the instruction offsets that line mapped.
- The original side names the site's file, line and column — the mapping
  site's own source position, resolved from the compile's composite
  coordinates against the file table. `sourcesContent` embeds every source's
  text by default, so the Sources panel shows the `.rho` file without a
  fetch.
- The mapped sites: every instruction that carries a source span (the
  checked operations' trap calls, the user call and allocation sites, the
  division and overflow operators), every statement boundary, and each
  function's entry (the declaration's line — a closure body carries only its
  statements' sites). A runtime helper's body carries no mappings, so a
  frame inside one stays as the engine spelled it.

**The release rendering.** The same table rides the generated glue: a
release build's runtime error rethrows as the runtime's `RhoError`, whose
message is the trap record's kind words and whose `stack` has every wasm
frame that maps through the table rewritten to its `.rho` line:column
(`at boom (src/main.rho:3:12)`). The mapping chosen for a frame is the last
one at or before the frame's offset — a frame's offset is the instruction
that faulted or the return address just past a call, and both belong to the
code the nearest preceding mapping describes. A build without the flag
throws the raw engine error, exactly as before. The site's playground rides
the same law: a release run's error panel marks the trapping line and, when
the compile carried a map, the translated frames under it.

**Determinism.** The map is a pure function of the compile's inputs: two
builds of one source and flags produce byte-identical maps, and the
`--sourcemap` spelling rides the build cache's key. The optional offline
`wasm-opt` pass does not compose — it rewrites the code section and every
offset the map names, so a build asking for both is refused naming the two
fixes.

**The sources spelling.** The `[build] sourcemap-sources` key decides what
the map's `sources` carry. `"embed"` (the default) keeps the shape above:
each source's display path and its full text in `sourcesContent`. `"paths"`
is the publishable spelling for a package that ships its maps: the
`sources` entries name the paths relative to the package root
(`src/main.rho`, never an absolute or machine-shaped path — an installed
dependency's source climbs into relative form), the map omits the
`sourcesContent` field entirely, and the mappings stay byte-identical to
the embed build's — the map locates the code against the files the package
already ships. A build without a sourcemap spelling at all is unchanged: no
map is just the map off. The map is the module's own layer, and nothing
composes it with another tool's: a TypeScript host compiled beside the
module maps its own artifact, and no tool chains a rho map into a TS map or
the reverse.

**The pack's privacy gate.** A published map carries no source text by
default: `rho pack` reads every staged `.wasm.map` and refuses one
embedding `sourcesContent` unless the manifest spells the key — `"paths"`,
which additionally refuses an absolute source path (the stale embedded map
left in the tree), or an explicit `"embed"`, the acknowledgment that the
source text rides the published artifact. Every refusal names the file and
the cure.

## 10 · Conformance {#conformance}

A conforming implementation of rho-abi-1 satisfies the rows below. All
four are implemented: (a)-(c) ride the fast suite
(`tools/abi-conformance.test.mjs`; the dynamic rows' black-box legs also
ride `tools/libpack.test.mjs` and the CLI suite's
`packages/cli/test/lib-build.test.mjs`), and (d)'s legs ride the suites
named in its row.

- **(a) The static artifact loads from a hand-written import object.**
  Compile a small program (the spec's own fixture), instantiate it with
  ONLY hand-written `wasi_snapshot_preview1` shims — `fd_write`, `fd_read`,
  `proc_exit`, no rho package in the import object — call the entry per
  chapter 9's law, and assert the output and `__rho_live_objects() === 0`.
  The same leg parses the `rho_abi` custom section per chapter 2's grammar
  — the type pool and the exported-type list included — and asserts every
  documented field of the fixture's section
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
  inputs; the core package's extraction is organizational and moves no
  byte).
- **(b) The dynamic module loads against a core instance from plain
  JavaScript.** Build a `--lib` artifact set, read its `abi.json` with
  `JSON.parse` for the identity and the memory law, provision a core
  instance (a core provider build instantiated against the three WASI
  shims), grow the shared memory over the module's relocated static data,
  aim the bump heap above it, instantiate with `{ "rho.core": coreExports }`
  and nothing else (the import section names `rho.core` alone for a
  non-printing library), and assert real computation across the boundary:
  a scalar call, a composite constructed through `rho_abi_alloc_obj` at the
  offsets the abi.json type record names, the ownership law (a consumed
  parameter releases; a kept one lives until exactly one `rho_abi_free`),
  and `__rho_live_objects() === 0`. No rho package is on the page — the
  import object is hand-written, the section reads through
  `WebAssembly.Module.imports`. The same block pins the release-artifact
  law: the shipped wasm carries no name section, its export surface is the
  specification names plus the entry exports plus the doors (each door
  keyed in the link record by its signature's content hash), and two
  `rho build --lib` runs of one source are byte-identical across separate
  trees.

- **(d) The link legs.** A consumer that binds a binary dependency links
  a module whose unreached bodies are `unreachable` and whose
  unreferenced data segments are gone, with outputs bit-identical to the
  all-source build's; an instantiation absent from the package's
  `[lib.instantiate]` list refuses naming the two fixes; a door the
  dependency's record does not carry, or whose hash disagrees, refuses
  naming both sides; a consumer reaching two of a forty-export
  dependency's doors links a module whose other thirty-eight export
  bodies are three bytes `unreachable` and whose unreferenced data
  segment (the const pool's, its only readers pruned) is gone whole;
  the chain's shared types resolve through the registry — a core
  provider instantiated in place interns both modules' registry rows and
  a type two separately compiled modules describe (at DIFFERENT
  module-local tags) answers ONE canonical id, a different shape a
  different one; `rho abi` on the library reproduces the declarations
  its source build emits and prints the doors. These ride the CLI suite's
  `packages/cli/test/link.test.mjs`, the compiler's own
  `packages/compiler/test/link.test.ts`, and the packaged-artifact legs
  of `tools/libpack.test.mjs`.
- **(c) A core-version mismatch is refused by name.** The artifact set's
  own loader is offered a core whose `__rho_core_version()` reports a
  major other than the module's recorded one — refused with a `TypeError`
  naming both majors — and a core whose minor is below the module's
  requirement — refused with a `TypeError` naming both minors. An object
  that answers no identity export is refused as not-a-core-instance; a
  newer minor (the additive case) loads and runs. The refusals fire before
  anything instantiates, so a refused load leaves the offered core
  untouched.

What stands: `@play-rho/core`
exists at the toolchain's version, the embedded runtime is its documented
surface (`packages/core/SURFACE.md`, generated from the emitter's
registry), the method surface's rho source rides every compile
(`packages/core/builtins`), and the bootstrap core — the heap layer itself
spelled in rho over the compiler's `core/raw` intrinsic module
(`packages/core/no_core`: the address wrappers, the trap vocabulary and
the RC layer's own entry points, resolved through the reserved
`import "core/raw"` spelling) —
compiles into an artifact that instantiates from plain JavaScript with
the empty import object, nothing rho-specific on the page
(`tools/core-no-core.test.mjs`). A rho program's own view of the wasm
world is std's (`std/wasm`: the section grammar of chapter 2 as a reader,
held to the compiler's own reader by the replay leg in
`tools/std-tests-wasm.test.mjs`).
