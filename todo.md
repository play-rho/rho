# rho — what remains

Status: pre-0.1.0. Nothing is published, so every item here may break syntax
and semantics until the 0.1.0 freeze (spec/versions.md). Numbers are never
reused.

**This file is an implementation reference, nothing else.** It is the list
of work not yet done, written so an implementer can land each item whole.
It keeps no record of what is done: an item leaves this file in the commit
that meets its acceptance, and nothing here says "landed", "stands" or
"in flight" beyond the lane names in the Order section. The law lives in
the standard documents only — `spec/` for the language, the ABI, the
style and the versions; `docs/` for the gates, the status and the
errors; `lab/results/` for the measurements — and those are the files
this project maintains. A landing writes its law into the spec and its
numbers into a record, then deletes its item; it never summarizes itself
here. Nothing outside this file may cite a todo item: no "item 52" in a
spec chapter, a lab note, a source comment or a test name — a document
that needs the law states the law, and points at the spec section that
holds it.

Revision 2026-12-22 — the production plan. The planning documents
(`spec/roadmap.md` §4's per-stage "Remaining" lists, `spec/1.0-target.md`,
`spec/versions.md`, the `lab/notes/*` verdicts, the package READMEs and the
site plan) were audited against the tree; every gap they name that is in
scope for a production-ready 0.1.0 is a numbered item here (57 onward),
ordered by the Order section at the end. The roadmap's "Remaining" lists
retire into this file (item 123) and the roadmap keeps only what has
landed. The standard every item is judged against: a language a team can
use in production.

Working rules for every item:

- One item per landed whole, `pnpm build && pnpm test` green, `master` merged
  first: an item too large for one commit names its slices in its own text,
  each slice green, reversible and merged in order, and the item leaves when
  the last slice lands.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index turns red when a change skips the docs.
- Each item is written as **Why** (the observation that makes it a problem),
  **Change** (the rule to implement) and **Acceptance** (the test that proves
  it) — the present tense describes the tree before the item, never after.
- A feature is called working only when a test compiles and runs it; a
  performance lever lands with its A/B record under `lab/results/`; a refusal
  lands with its diagnostic, its fix and its page in `docs/errors.md`.
- The landing commit deletes the item, writes the law into `spec/` (and the
  site's spec port), the measurement into `lab/results/`, the decision — if
  the item settled one — into `spec/charter.md` or the reference chapter it
  belongs to, and removes every "item NN" pointer the work touched. A
  decision row below leaves with the item that implements it.
- An item in flight names its lane in the Order section; the lane's merge
  deletes the item, it does not annotate it.

## Decisions that govern the items below

Working constraints, not law: each row is restated in the spec by the item
that implements it and the row is deleted with that item. The "Rejected"
column is the memory of the alternative, for the implementer only.

| Question | Decision | Rejected, and why |
| --- | --- | --- |
| Import syntax | aliases only: `import "std/json" as j;`; an import names a module and never carries `.rho` — refused outright, nothing is published (item 51) | selective imports (`import { parse } from …`) — method-call sugar already drops most prefixes, and cross-module name ambiguity is not worth the complexity |
| `pub` semantics | `pub` marks a module's surface everywhere; in a root file it exports to the host too — `#[export]` gives the host boundary its own marker (item 51) | a separate `export` keyword — tree-shaking is reachability from `pub fn` roots and does not depend on the keyword; manifest-declared exports — more ceremony for the same law |
| Reference cycles | tooling first: the leak report and the cycle lints stand; a collector only as an opt-in build flag; **a run that leaks fails by default** | a mandatory collector — violates pay-for-what-you-use; a type-graph cycle lint — linked lists, trees and parent links are legitimate type cycles, the lint would be noise |
| Debugging | rho-native first: shadow-stack backtraces, instrumented builds, a DAP adapter that works in every engine including the playground; **source maps as the browser DevTools layer** — breakpoints in `.rho` files and mapped console stacks | DWARF — Node and wasmtime only, and DevTools prefers it over source maps when both are present; source maps *instead of* the rho-native debugger — they cannot show a rho value |
| Byte identity | "two builds of one source are byte-identical" means the same inputs: source, manifest, flags — including `--set` overrides (item 86) and `--build-id`. Correctness is judged by tests, never by comparing bytes across versions; cross-version byte differences are a size report (`rho build --compare`), never a gate | a pinned-byte canary — a legitimate optimizer change would turn it red and push a blind re-record; a double-build CI gate — the determinism pin already rides the suite |
| Collection inference | `Array.new()`, `[]`, `Map.new()`, `{}` without any type information are an error naming the fix (`Array.new[C]()`, `Array.new(count, fill)`, an annotation); nothing defaults to `i32` silently | the silent `i32` default — the error surfaces at the first `push` as `expected 'i32', found 'C'` with no root cause; flow inference from later uses — a second inference engine for little gain |
| Overflow | release wraps (the wasm law, documented); debug traps; `[build] overflow = "trap"` turns the i32/i64 traps on in release for the builds that want them (landed) | checked-by-default — every kernel pays for the protocol code's safety |
| Deprecations | none before the freeze: the deprecated bare constructors and their lint are removed; the deprecation lint returns with the 0.1.0 freeze | carrying deprecations through a pre-release — nothing is published, so there is nothing to deprecate |
| Variadics | `fn f(a: i32, rest: T...)` — homogeneous, last parameter, `rest: Array[T]`; a spread `f(prefix, xs...)` at the call site; `print`/`println`/`eprint`/`eprintln` are heterogeneous builtins of any arity, each argument through its own `Show`, space-separated, newline at the end (item 73) | `...args: T[]` heterogeneous user variadics — they need the `dynamic` value type (item 132); printf-style format functions — interpolation `"${x:08.2}"` is the format string and is compile-time checked |
| Build-time constants | `const NAME: T = …;` may be overridden at build time: `rho build --set NAME=value`, `[build.define]` in `rho.toml`, `define` on every bundler plugin; the override is checked against the declared type; `--build-id` records a build identifier in `rho_abi` (item 86) | a separate `static`/`comptime` knob — a const is exactly the thing a build knows and a source cannot (git hash, build time, version) |
| IO seams | four layers: the host surface (WASI preview1 declared only in the seam units — `std/stream` and `std/fs`'s `fd_*`/`path_*` functions, `std/clock`'s blocking wait; the `streams`/`fs`/`poll` tiers), the `std/io` traits (`Reader`, `Writer`, `Closer`, `Seek` — pure rho), the sources and sinks that implement them (`std/stream`, `std/fs`, `std/env`, and `std/net`'s sockets over the `rho_net` group); a virtual, in-memory or network file system is a host shim of the same functions, never a language change | a trait declared in the compiler — the pull-closure reader `binary/io` carries today is the shape traits replace; WASI preview2 in source — a packaging target (backlog) |
| The JS boundary | `#[export]` on items, the export closure automatic, explicit mode per module (item 51); the generated glue imports its types from `@play-rho/runtime` (item 78) | a manifest `[exports]` table — the name belongs to the thing it names; per-module inline converters — every export re-implements the same wire protocol |
| The ABI | a versioned specification, `spec/abi.md`; artifacts are plain wasm loadable without rho (item 52) | the emitted runtime as an undocumented detail; a rho-specific loading protocol |
| ABI versioning | three numbers, never one: every npm package wears the toolchain's version (`@play-rho/runtime` included); `abiMajor.abiMinor` versions the `rho_abi` section and `coreMajor.coreMinor` the runtime core; the numbering restarts at 1.0 / 1.0 when the section gains its record grammar, an addition bumps a minor and never refuses at run time, a break bumps a major and refuses naming both numbers; the build-time check is the one place a minor refuses (items 125, 78; the plugins' gate stands) | one integer for the compiler, the section and the core — every addition refused every reader; a package major per ABI major — a toolchain patch would force a major release of every package |
| One reader | `readRhoAbi` is written once, in `@play-rho/runtime`; the compiler, the glue, the declarations, the LSP, the capability page and a consuming compiler import it; the conformance test's spec-only parser is the one duplicate (items 125, 78) | a walker per consumer — six already disagreed in their words |
| Binary dependencies | a package ships `*.wasm` and its section, never an intermediate form; its surface holds **concrete types only — generics do not cross a binary interface**; a package lists the instantiations it offers (`[lib.instantiate]`), each a `$name` door keyed by structural hash, and an unlisted one is refused naming the two fixes; the consumer's link prunes what it does not reach (the body of every function the program does not reach is replaced with `unreachable`, unreferenced data segments are dropped) from callee lists the section carries; source stays the default — a package whose value is generic ships source (items 125, 52) | shipping compiler IR — a second format to version, verify and keep safe, for a code-size win the pruning gives without it; instantiating generics from a binary — no format does it without shipping the IR; no pruning — a dependency's whole body ships inside every consumer, and item 104's law would stop at the package edge |
| Trap and exit | a trap stops the call, never the instance: memory stays valid, the leak is counted and readable, and the host decides whether to continue; unwinding (defers and drops on the trap and exit paths) is a build mode; `exit` ends the process on a process host and throws `RhoExit` on an embedder or in a browser (items 127, 128, 129) | unwinding only — it needs the exception-handling proposal, so an engine without it would lose cleanup with no fallback; abort only — a trap leaks every resource a local holds, in every host; a process exit inside a library — a library must never end its host's process |
| Packages | `@play-rho/core`, `@play-rho/std` and `@play-rho/runtime` are the toolchain's; everything else is `@rho-libs/<name>` with no prefix — a single-module package takes its module's name, a multi-module package its need's name; versions live only in `rho.toml`, sources carry no version lines (item 55) | `std-data`-style prefixes under the toolchain scope — the package name should say what it is for, and aliases already settle any clash |
| core vs std | what the compiler emits calls to is core; what needs no import is core.builtins (rho source); what needs an import is std; environment services are declared externs or WASI (item 52) | Map/Set methods in std — `std = false` would disable the language's builtins |
| Host surface | `[host] wasi = "none" \| "streams" \| "fs" \| "full"`; extern groups stay in source; a host that cannot serve a tier, a group or a capability refuses it **by name** — at instantiate, or at the call — and names the alternative (items 52, 127) | implicit WASI — a module's needs are invisible until instantiation fails; a silent stub — the program would run against a host that answers nothing |
| Export names | specification names fixed; `#[export]` names verbatim; link exports `$a…` (item 52) | one rule for all three — either the spec breaks or the user's API shrinks |
| Mode and debug | one precedence in every host; vite keys on `NODE_ENV`, then `command`; release + debug warns, `strict` errors | manifest-only debug — the web development path never gets traps or a stack |
| std in plugins | `std: true \| false`; std is a dependency and there is no `stdRoot` | a root to point at — contradicts the package model |
| Editions | none: before the freeze every item may break syntax and semantics; the edition mechanism is re-examined at the second breaking change after a release (backlog) | editions now — a mechanism for a problem a pre-release does not have |
| Source maps and DWARF | see Debugging | — |
| The Deno target | not a target; the engines the matrix measures are Chrome, Firefox, Safari, Node, wasmtime (and JSC/SpiderMonkey in the lab) | a sixth host to shim, test and publish before five are measured |

## Runtime and system services

## Language



### 130. Packed layout, zero-copy views, and the 16-bit float storage types

**Why.** A struct's layout is the compiler's: a vertex, a wire header or a
GPU uniform gets its bytes today by writing field after field into a
`Bytes`, and data read from a host is decoded field by field — the
per-field copy is what every upload and download path pays; and a 16-bit
float exists only as conversion functions.

**Change.** (1) `#[repr(packed)] struct Vertex { x: f32, y: f32, u: u16,
v: u16 }` — a value type with `size = 12` and `align = 1`: fields in
declaration order, no padding, little-endian (the wasm law; `std/bits`
has the byte-order tools); a field is a scalar, a fixed array or a nested
packed struct, never a heap type. (2) `Array[Vertex]` stores its elements
inline and tightly (item 63's element layout, the stride equal to the
packed size), so the backing buffer crosses to the host as a typed-array
view with no serialization — the GPU upload path. (3) `Vertex.view(bytes,
byteOffset)` — a zero-copy view reading and writing fields at
compile-time offsets, bounds-checked at creation: the protocol header,
the video frame block. (4) `sizeOf(T)`, `alignOf(T)` and `offsetOf(T,
"field")` as constants; the constant pool carries packed tables. (5)
`f16` and `bf16` as storage-only scalar types (IEEE binary16 and
bfloat16: no arithmetic; `toF32` is exact; `fromF32` rounds to nearest
with ties to even, answers an infinity of the argument's sign on
overflow and reaches zero through the subnormals on underflow; a NaN
input answers the canonical quiet NaN of the target width and carries no
payload — one law for both widths and for the vector path)
— item 96's `i16x8` load, store and shuffle act on `Array[f16]` directly,
because the standard SIMD proposal has no `f16x8`; the conversion is
software, scalar or four lanes at a time through `i16x8`/`i32x4`, and
both items share one layouts-record entry. Bit fields are not in this
item. A packed struct crosses to JavaScript field by field like any
struct; the views are rho's own. The layout laws land in
`spec/reference/types.md`.

**Acceptance.** `sizeOf(Vertex) == 12`, `alignOf(Vertex) == 1` and
`offsetOf(Vertex, "u") == 8`; an `Array[Vertex]` of 1,000 entries hands
the host one `Uint8Array` view of 12,000 bytes whose contents equal the
field-by-field encoding; a view over a recorded header round-trips
byte-exact; every one of the 65,536 `f16` bit patterns round-trips
through `toF32` and `fromF32` to itself, the NaNs excepted (they answer
the canonical quiet NaN), and the vector conversion agrees with the
scalar one bit for bit on all of them; the escape and RC records are
unchanged;
the layouts record names the packed form.

## The JavaScript boundary

### 80. Closures out, opaque JS references, and `extern "ns" class`

**Why.** A rho closure cannot be handed to JavaScript (the boundary has no
fn-value kind; an event listener is impossible); a JS object — an
`AudioNode`, an event target, a canvas — cannot be named in rho at all;
and a declared extern is a free function, so every host method is a
free function with the receiver as a parameter.

**Change.** Three pieces, in dependency order. (1) *Closures out*: an
fn-value kind in the ABI (table index + environment pointer); JavaScript
receives a callable that enters a `rho_invoke` export; a module-side
registration table keeps the environment alive until the JS side releases
the function (`release` / `FinalizationRegistry`); the re-entrancy law
for calls that go out to JS and back in is stated and pinned, and the
frame budget is saved and restored per entry depth — today every export
entry zeroes it, so a nested entry (an extern's callback calling back in)
clears the outer frame's budget. (2) *Opaque
JS references*: `extern "ns" type Name;` declares an opaque handle — a
reference-counted heap object, `[RC header][namespace][id]`, holding an
id into the host's object table — storable in any rho structure,
comparable with `==` (the same host object), usable only through its
declared members, and never `Clone`: a handle is a capability, `clone`
is refused, and a copy of the binding is an assignment (item 60's law);
the last reference's drop calls `rho_js_release(id)` so the host table
stays bounded; and a handle that would escape across an export is
promoted by the escape pass rather than boxed at every use. (3)
*`extern "ns" class`*: members declared in rho source —
`new(self, …)` a constructor, `static fn` a static, a method with `self`
a method, `get`/`set` accessors — lowered to `rho_extern_<ns>_<member>`
calls with the host binding the object behind the handle; overloads
resolve by arity (the language's law). TypeScript → rho declarations
(item 85) generate these from `.d.ts` files.

**Acceptance.** A rho closure passed to `addEventListener` fires on a
recorded event and the environment stays alive across the call; an opaque
handle stored in an `Array` survives a GC on the host side and releases
its id when dropped (leak-free, host table count pinned); the `extern
class` round-trip test drives a recorded DOM-like object through methods,
accessors, a static and a constructor; the capability page rows name the
groups; the security review (item 88) covers the new kinds.

### 81. Handles: rho objects living in JavaScript

**Why.** An exported struct crosses by value (a plain object), so a large
image, a decoder or a connection cannot be *held* by JavaScript — every
call copies it back and forth; and impl methods are not exported, so the
object's behavior is not callable from the host.

**Change.** A `#[export]` struct may be *handle-exported* (`#[export(handle)]`
or the explicit-mode default for types with methods): its instances cross
as a pointer held by a JS class instance (the `Type.new(…)` of the
dynamic shape, item 52(4), gains a live instance), the type's `pub` impl
methods are exported through the `abi.json` method table (item 52(4)) and
become methods
of the class, `dispose()` and `Symbol.dispose` release the pointer,
`FinalizationRegistry` is the fallback, the instance's live-handle table
refuses use-after-dispose by name, and the value views of the same type
still exist (`Type.fromValue(obj)`). A handle crossing back as a
parameter is checked against the instance and the type.

**Acceptance.** A JS caller constructs a `Decoder`, calls methods,
disposes it and the live-object count returns to zero; a use after
`dispose` is refused by name; a `using` block in TS (explicit resource
management) releases it; the boundary fuzz and the security review
(item 88) cover the handle kind; the
`.d.ts` shows `class Decoder { … dispose(): void; [Symbol.dispose](): void }`.

### 82. JS exceptions as `Result`, `Result` as a value

**Why.** A host function that throws ends the rho call with a bare JS
exception the rho side cannot see; on the other side a `Result`'s `Err`
always throws a `RhoError`, so an expected failure in a hot loop (a parse
miss) pays an exception and a `try/catch` that cannot tell a `TypeError`
(argument wrong) from a business error. (The `dynamic` value type this
item once carried is item 132.)

**Change.** (1) A declared extern's group may be `throws`-marked
(`extern "dom" throws fn …`): a host exception is caught at the boundary
and surfaces as the extern's `Result[T, JsError]`, with `JsError {
name, message }` and a trap mode for groups that should not catch.
(2) `[web.results] name = "value"` per export: `Err` answers
`{ ok: true, value } | { ok: false, error }` instead of throwing; the
default stays `"throw"`. The `dynamic` value type this item once carried
is item 132, split out so this item lands whole.

**Acceptance.** A throwing extern is caught into `Result` with the name
and message; a `"value"`-mode export answers both arms and its `.d.ts`
carries the union; a host `TypeError` and a business `Err` are
distinguishable on the JS side without parsing a message.

### 83. Asynchronous calls

**Why.** No host call can be asynchronous: a Promise-returning extern has
no form, so `fetch`, a decoder's `configure`, a worklet's load are out of
reach, and the roadmap's standing decision (callback first, Promise
Integration where the engine has it) has no implementation. Callbacks
alone answer the host; they do not answer the program — a sequence of
dependent host calls written in callbacks inverts every loop and every
`?`.

**Change.** The largest item of its wave, in five slices, each green and
reversible on its own:
1. *Callback-form async externs.* An `async` extern returns at once and
   delivers its `Result[T, E]` to a rho closure when the host resolves —
   through the closure-out machinery of item 80 and the re-entrancy law
   (callbacks run on the host's turn, never re-entrantly inside a rho
   frame); the host-side glue drives the Promise.
2. *`async fn` and `await`, checked.* `async fn f(x: i32) -> T` declares
   an asynchronous function whose future `await f(x)` resolves; `await`
   is legal only inside an `async fn` — elsewhere it is one error naming
   the enclosing function; a future is an ordinary value (storable,
   passable) under a stated law: a second `await` of a consumed future is
   a compile error and a future never awaited is reported by the leak
   check; `?` works across an `await` of a `Result`-answering future.
3. *The lowering.* Each `async fn` becomes a state machine: locals live
   in a heap frame, each `await` is a resume point, the frame is kept
   alive by the pending callback's closure (item 80) and released at the
   last step — an ordinary RC object, under the balance checker and the
   leak check like any other; the frame budget is saved and restored
   across the suspend.
4. *Across to JavaScript and back.* An `async fn` exported to the host
   answers a `Promise`; a host `Promise` awaited from rho enters through
   slice 1; a pending future is cancellable through `cancelled()` (item
   127), and a dropped future's cleanup follows item 129's panic mode.
5. *The rest.* Ordering (callbacks and resumptions run in the order the
   host resolves them, one per turn), timeouts as library functions over
   the clock, the playground's `fetch` against a recorded response, and
   the reference chapter.
The `js-promise-integration` tier stays where it is — this item's optional
fast path for slice 4 where the engine has it (its own evaluation record
under `lab/results/` defers it until slice 4 lands); nothing here waits
for it.

**Acceptance.** A recorded-host test resolves an async extern through the
callback form (slice 1); a program that `await`s three dependent host
calls in a loop reads as straight-line code and its output equals the
hand-written callback version's (slices 2–3), with the leak check at zero
and the balance checker green; an exported `async fn` answers a `Promise`
a browser `await`s (slice 4, the Chrome leg); a cancelled loop stops at
its next `await`; a future awaited twice is refused by name; the engine
matrix row records Promise Integration's floors (item 118); the security
review (item 88) covers the future kind and the resume boundary.

### 84. Declaration polish

**Why.** `///` documentation stops at the `.d.ts`'s door (the declarations
carry the law comments, not the author's); a long-running export blocks
the calling thread with no worker variant; a rho function cannot be an
event listener without item 80; the error a host receives is a
`RhoRuntimeError` in debug and a bare `WebAssembly.RuntimeError` in
release (the source-map glue carries the release stack); array parameters are typed
`number[] | Int32Array` but a `readonly` array is refused, and
`ArrayBuffer`/`DataView`/`Uint8ClampedArray` are refused where only the
per-type typed array is taken.

**Change.** (1) `///` docs ride the ABI's identity and reach the `.d.ts`
as JSDoc. (2) `#[export(worker)]` on a long export: the runtime package
answers a `Promise` from a worker instance of the same module, the result
crossing by value. (3) A rho function (item 80) is attachable as an
event listener with a typed `Event` from the `extern class`. (4) One
typed error per host: the runtime package's `RhoError` family carries the
rho source location in every build (release through the source map's
offset table) and is the only error a consumer catches. (5) The `.d.ts` types
array parameters as `readonly number[] | Int32Array` (and the per-type
equivalents) and the glue accepts every `ArrayBufferView` over the right
element type — `Uint8ClampedArray`, `DataView`, a view over a larger
buffer.

**Acceptance.** A documented export's `.d.ts` carries the doc; a worker
export answers a `Promise` in the Chrome leg; an event listener fires;
every error a consumer can catch is a named `RhoError` with a location;
`readonly` arrays, `Int32Array`, `Uint8ClampedArray` and `DataView`
arguments pass the boundary tests, and the security review (item 88)
rides the landing.

### 85. TypeScript → rho extern declarations

**Why.** Every host binding is written by hand today; a project that
uses ten members of a typed host API declares ten externs and spells
their types twice.

**Change.** `rho externs from <pkg> [-- members …]` reads a package's
`.d.ts` and emits `extern "ns" class …` declarations (item 80) for the
members the project uses — functions, methods, accessors, constructors —
mapping TS types to rho's boundary kinds (the landed table's kinds;
unsupported members are
skipped and named). The output is an ordinary `.rho` file the project
edits and commits.

**Acceptance.** Generating from a recorded `.d.ts` produces declarations
that compile against item 80's test host and round-trip its members;
an unsupported member is listed; the generated file is formatted; the
generated kinds ride the boundary fuzz and the security review (item 88).

### 132. `dynamic`: JavaScript values without a declaration

**Why.** Split from item 82. Code with no declaration to write against — a
JSON-shaped host object, an untyped event payload — has no rho type:
`extern "ns" class` (item 80) and item 85's generated declarations cover
the typed host, not the untyped one.

**Change.** First the cheaper answer: a JSON-shaped host value converted
at the boundary into `std/json`'s `JsonValue` — the boundary's landed
element-walking kinds
for a host `object` — is tried and recorded; it answers most of
the need with no new type. The `dynamic` value type is built only for
what remains: a JS value held opaque, with `dyn.get("x")`,
`dyn.set("x", v)`, `dyn.call("m", args)`, `dyn.index(i)`,
`dyn.as(T) -> Result[T, …]`, `dyn.has("x")`, iteration over a JS iterable
under `for`, and rho values exposed as JS iterables through the runtime
package; `Show` for `dynamic` prints the JSON form. The kind takes its
number from the record grammar's reserved range (item 125) and the
security review (item 88) covers it.

**Acceptance.** A record states what the `JsonValue` boundary did not
answer; a `dynamic` reads a nested host object, calls a method and
iterates an array in a recorded-host test; the fuzz covers the kind's
type tests; the security review names the kind.

## Performance

### 96. Instruction coverage — the SIMD families remainder

**Why.** `std/simd` wraps 24 of the fixed-width proposal's 236
instructions — no `f64x2`, no `i16x8`/`i8x16` (saturating ops,
narrow/extend, shuffles, shifts), no `i64x2`, no vector compares, no
`bitselect`, no conversions or rounding, no extended loads, no
`i32x4.dot_i16x8_s` — and the auto-vectorizer only ever picks the two
lane families the surface has. The emitter-side sub-items this item
once carried are landed (the signed narrow reductions, the
identity-pair folds, the constant splat's `v128.const`, the IR
`switch` dispatch to `br_table`, the temp-IR diet's stack ride, the
atomic rmw family and `wait64` — `lab/notes/opcode-coverage.md` names
each family's state and the A/B sits in `lab/results/opcodes.json`);
what the tree still lacks is the library breadth and the widened
vectorizer.

**Change.** The SIMD families through `std/simd`: `f64x2`, `i16x8`,
`i8x16`, `i64x2`, vector compares and `bitselect`, the
convert/trunc_sat/rounding families, the extended loads, the dot
product — each as a `std/simd` surface over the existing window
machinery, the auto-vectorizer widened to use them where the loop's
types say so. Wide arithmetic (`i64.mul_wide_s`) has no landing path
yet: the reserved tier it would ride does not exist in the tree, so
its measure-against-`i64.div_s` question stays closed until that tier
lands. Relaxed SIMD stays out (the settled question at the end of this
file). Every family lands with a lab A/B, bit-identical results where
the law says so, and the off-tier build byte-identical.

**Acceptance.** `lab/results/opcodes.json` records each new family's
delta on its kernel (the f64 kernel for `f64x2`, an audio kernel for
`i16x8`, a Bytes codec for `i8x16`, the nn dot for `dot_i16x8_s`); the
emit tests pin the single instructions; `std/simd`'s reference lists
the new families with their determinism notes; the engine matrix's
SIMD row states the floors.

### 104. Tree-shaking's Stage 3 remainder

**Why.** A dropped function's string literals are still emitted and an
unused import drags its unit's; there is no per-unit feature switch that
trades size for capability; generic instantiations with identical layouts
duplicate code; the size report has a code/data split and a per-unit view
but no chain of reasons; the generated glue is not
shaken end to end (every `.rho` entry instantiates its whole module on
import; type-only exports ship runtime code); several entry points share
no runtime module; and a small module is never inlined into the glue
below a configurable size.

**Change.** Eight sub-items, each landing whole and independently where
it can: string-pool reachability (a data-segment walk from the live
functions); `[unit.features]`-style switches (a unit's optional surface
compiled in or out by feature); shared code for same-layout
instantiations (the registry's content-keyed layout interning, landed);
string-pool dedup; the
size analyzer — per
function, per unit, per data block, with the chain of reasons an item
was kept (`rho build --report=why:<symbol>`); the bundler-shakeable
glue (one wrapper per export, the wasm fetched by the first wrapper
used, type-only and constant-only exports shipping no runtime code) and
several entry points over one runtime module (both ride item 52's dynamic
shape); and the base64-inline threshold (`--inline-max-bytes`) for the
small-module case. The reachability walk here is the one that prunes a
binary dependency at link time — item 52(5) lands that side, this item
keeps the source side it shares.

**Acceptance.** The size budgets in CI drop by the measured amounts
(recorded once per sub-item); an unused import's literals are gone
(pinned on a fixture); `--report=why:std/json.parse` prints the chain;
an app importing only a type from a `.rho` module ships no wasm fetch
(the Chrome leg); two entries share one core instance; the analyzer's
output feeds the "why is my module large" walkthrough (item 123).

## The standard library and the platform libraries

### 107. The platform libraries' remainder — the measured scenarios

**Why.** The libraries landed (the CHANGELOG's Unreleased entry names
every surface and its driver): the graphics tone and resampling and
compositing and color-space additions with the canvas bridge, the full
DSP rack with the streaming block path and the envelope, the WebCodecs
timestamps and YUV views and pipeline, the CPU side of WebGL/WebGPU
(bounding volumes, frustum culling, content generation, the half-float
bulk storage, the division of labour on the mesh unit's page). The
deferred list is on the site's std page with its reason. What remains of
the acceptance is the one-time measurement: the three scenarios' budgets.

**Change.** Measure the three scenarios once through the real hosts and
record the budgets beside the libraries: a minute of audio callbacks
with zero overruns (the offline engine and the worklet path); the
target frame rate at 1080p over the recorded WebGL/WebGPU draw; a
stable frame rate at a stated particle count on the CPU-side cull path.
The scenarios ride the browser leg (`pnpm test:browser`); the budgets
live in `lab/results/` with the load named beside every number.

**Acceptance.** The three scenario runs exist, their budgets are
recorded, and a red budget names the regression.

### 108. The protocol toolkit's first cut, Web MIDI, and the other host APIs

**Why.** The codec package answers a device protocol's byte level —
varints, tagged fields, COBS stuffing and CRC framing are in the tree —
but nothing above it ties a protocol together: request matching and
stream reassembly with resynchronisation have no unit. MIDI, Bluetooth
and HID are named hosts with no binding; and a production page eventually
asks for binary WebSocket/WebTransport frames, streaming files from the
File System Access API, the browser's compression streams, Web Crypto
where the host is faster, and structured clone for IndexedDB. Named
together they read as one item; the first release takes what every
device protocol needs, and the rest is recorded as deferred.

**Change.** *The first release ships:* the protocol toolkit as
`@rho-libs/binary/protocol` — request matching (a pending-request table
with timeouts and sequence numbers) and stream reassembly with
resynchronisation (a stream joined mid-frame finds its next boundary)
over the codec's framing; and Web MIDI as an `@rho-libs/web` module on
the recorded-transcript pattern (message encoding and decoding, SysEx,
the Standard MIDI File reader and writer). *Deferred, recorded here as
deferred:* schema-first codecs (a schema producing the rho
encoder/decoder and the TypeScript types), Web Bluetooth and WebHID (the
Bluetooth attribute layouts, the HID report descriptors), and the other
host APIs — binary WebSocket/WebTransport frames, the File System Access
API, the compression streams, Web Crypto, structured clone — each over
its own extern group with the replay discipline where a recording
exists, each returning as its own item when a program asks for it.

**Acceptance.** The toolkit's units round-trip a recorded stream, a
request matches its reply out of order and times out by name, and the
reassembly recovers from a break injected at every byte position; the
MIDI module round-trips a recorded transcript and a Standard MIDI File
byte-exact, with its lifetime-law tests and capability row; the deferred
list is on the site's library pages with its reason.

## Toolchain, site and documentation

### 116. The CLI's machine-readable surface

**Why.** `test` has no JUnit or JSON reporter, `lint` no SARIF or JSON,
`fmt` only a diff; a usage error and a compile failure exit with the
same code; and there is no global `--quiet`/`--verbose`.

**Change.** `rho test --reporter junit|json`, `rho lint --format
sarif|json`, `rho fmt --format json`; exit 2 for usage errors against 1
for compile failures (bench's gate keeps its own code); `--quiet` and
`--verbose` as global flags with the per-command logs keyed to them.

**Acceptance.** Each reporter's schema is pinned on a fixture and a CI
workflow consumes the JUnit and SARIF outputs; the exit-code law is in
the CLI suite and every manual's *Exit* row.

### 117. Packaging: incremental builds, API stability, publishing

**Why.** Builds are whole-project (a watch mode landed, no invalidation by
file or function, no cache, no scaling test on a large code base); no
tool diffs a package's public API between releases against semver; and
the publish shape is built and tested but the flow — npm, the VS Code
Marketplace — is unwritten (the word to publish is the owner's, section
"Owner decisions"). Installing dependencies is npm's job and stays
there: `rho.toml` carries no registry resolution, no git resolution and
no lockfile (`manifest.ts` says so), and a binary package is a `*.wasm`
and its section (the decisions table) — no intermediate form is shipped.

**Change.** Incremental and parallel builds over the compile cache (item
114) with invalidation by file and function and a scaling test on a
synthetic 2,000-file project; `rho api diff <from> <to>` classifying each
public-API change against `spec/versions.md`; the publishing runbooks
(`rho package`'s tarball, the npm dist-tag law of `spec/versions.md`, the
Marketplace package) in `docs/release-gates.md`.

**Acceptance.** The scaling test's compile time is recorded and the
regression gate watches it; an incremental rebuild after a one-function
edit re-emits that function and its callers only; `rho api diff`
classifies a sample of breaking, additive and patch changes correctly;
the runbooks' steps are the ones the release workflow runs.

### 118. The engine matrix's first green composite run

**Why.** The repository's GitHub Actions has never run a workflow — no
run is registered. The four legs in
`.github/workflows/engine-matrix.yml` (the Chrome, Firefox and Safari
contract jobs and the nightly JSC bench) exist, and their local
equivalents answer where a machine can — the Chrome contract suite
green, the bench measuring JSC with SpiderMonkey skipping by name, the
Firefox leg skipping by name without a browser, the Safari leg failing
loudly with its one-line cure (`safaridriver --enable`) — but no
composite run has ever answered them, and `docs/engine-matrix.md`'s
Firefox row publishes its cells from the first green run.

**Change.** The workflows ride the repository's first pushed state and
the legs answer on the composite: the three browser jobs and the nightly
bench run green (SpiderMonkey stays out — Mozilla ships no official
prebuilt `jsshell` for the runners), the bench record uploads as its
per-commit artifact, and the Firefox cells land in
`docs/engine-matrix.md` from the green run.

**Acceptance.** The workflow's runs are green on the composite —
`chrome-contract`, `firefox-contract`, `safari-contract` and the nightly
`jsc-bench` — with the bench record uploaded as the
`engine-startup-<commit>` artifact and the Firefox row's cells published
into `docs/engine-matrix.md`.

### 120. The LSP's degrade laws

**Why.** The server's correctness under failure is not stated: a hung
compiler, a crashing analysis and a document too large to analyze in
time each have one behaviour today — the request fails or waits — and
nothing promises that a failure never publishes stale diagnostics.

**Change.** Five laws with tests: a per-request timeout and an analysis
timeout; a failed analysis publishes nothing for that text (never stale
diagnostics for new text); repeated failures latch a degraded mode that
says so in the status bar and recovers on the next success; a startup
self-check of the compiler's identity against the artifact's recorded
hash, inert on mismatch; and a document above a size threshold is
skipped with a single "too large to analyze" diagnostic rather than
served half-way.

**Acceptance.** Each law has a test in the LSP suite (a mocked hanging
analysis, a throwing one, an oversized document); the extension shows
the degraded state.

### 123. The documentation sync

**Why.** The planning documents contradict the tree and each other:
roadmap Stage 7 says "Not landed" of threads and "none of the host
bindings exist yet" of five bindings, and lists source maps and DWARF as
remaining after the Debugging decision; `spec/1.0-target.md` says "a file
is a module" and excludes attributes that landed; `spec/versions.md`
says "todo.md, items 1–16"; `types.md` calls slice phase 2 out of scope
and shows it landed; `style.md`'s diagnostic table stops at E0213; the
std README and `spec/internals/abi.md` describe the pre-package and
pre-`stdRoot`-removal shapes.

**Change.** One pass, one commit per document: the roadmap's §3–§11
describe what has landed and point here for what remains (its
"Remaining" lists retire into this file); `1.0-target.md` takes the module
law of `spec/reference/modules.md` and the attribute grammar;
`versions.md` names this file's current items; the reference's stale
sentences, `style.md`'s table, the std README and `internals/abi.md`
regenerate or update; an ecosystem document
(`docs/ecosystem.md`) states each package's Goal, Depends on, Shape and
Acceptance law; `AGENTS.md` keeps the map and moves the measurement and
wall-pin detail to `docs/development.md`; the migration guide and the
"why is my module slow or large" walkthrough follow item 104's analyzer.
Of the four spec preambles, three are pinned by
`tools/preambles.test.mjs` — defined behavior, the determinism law and
the string-building rule — and the fourth, the float literal fit law's
sentence, is in place beside the law it states
(`spec/reference/types.md`, the float literals' bullet); its freshness
pin lands with this item's pass.
A freshness pin (the kind the errors page already has) ties each
document's "landed/not landed" sentences to the tree where a test can.
The pointer law of this file's header is enforced here for the documents
this item touches (item 124 sweeps the rest of the tree): an "item NN"
citation is replaced by the spec section that states the law, the
decisions table above moves into `spec/charter.md` and the reference
chapters, and the census test of item 124 keeps every document, comment
and tool free of todo citations.

**Acceptance.** `git grep` for the stale sentences is empty; the
errors-page-style freshness pin covers the roadmap's landed statements;
the ecosystem document names every package; the site's spec pages
regenerate.

### 124. The cleanup pass — no work records, no dead comments, no compatibility code

**Why.** The tree carries its own history. Work records sit in comments and
documents — lines matching the census's own patterns over the census's
scope, counted 2026-12-22: 106 citing a todo item, 29 naming a lane, 35
saying "phase N" and 3 "wave" in the planning sense, and 10 TODO/FIXME
notes that are notes to self — and paragraphs narrating what a change
did rather than what the code does. Compatibility code survives a
compatibility problem the project does not have: nothing is published,
yet the glue keeps "the legacy bare
spellings" for an unnamed module (`packages/cli/src/glue.ts:128,746,802,
830,936,1258`), the four deprecated bare constructors and W0202 answer the
retired spellings, the three `../std/<stem>.rho` key layers the module law
was to remove still hold 24 sites under `packages/` and `demo/`, and
the ABI reader tolerates older record shapes. Each of these is a path a
reader must understand, a test must keep green and a new item must work
around.

**Change.** One pass over the whole tree, in three sweeps, each its own
commit, after the in-flight lanes have merged so no file is shared:
1. *Work records.* Every citation of a todo item, a lane, a phase or a
   wave leaves `spec/`, `docs/`, `lab/notes/`, every source comment and
   every test name; the law a citation pointed at is stated where the
   citation stood. TODO/FIXME notes are triaged: a note that describes work
   becomes an item here or is deleted; a note that states a law becomes a
   plain sentence. Narration — "previously", "used to", "no longer",
   "the old shape", dated notes, who-changed-what — is deleted, not
   reworded.
2. *Dead comments.* A comment states a law, a why or a contract — never
   the obvious, never a commit. Comments that restate the code, repeat a
   neighbouring comment, or explain a change rather than the thing are
   removed; the compiler's long narrative headers are rewritten to the law
   they carry (the law stays, the story goes). The std's unit headers keep
   their module doc (`///`) and lose their history. The AGENTS.md law
   "comments are only comments" gains its second half: a comment is also
   never a record.
3. *Compatibility code.* The tree accepts exactly the current spelling and
   the current ABI version, nothing else: the deprecated bare constructors
   and their lint are gone already, the glue's unnamed-
   module legacy branch goes (a module is named or the build refuses), the
   `.rho`-in-an-import tolerance and every "accepts both spellings" path go,
   the `../std/<stem>.rho` key layers and their tests go, the ABI readers
   stop carrying a version history (item 125 gives the section its grammar;
   this sweep removes the narrative), and every
   `compat`/`legacy`/`fallback` identifier is either the law under its
   right name or deleted.
A census test holds the result: the banned vocabulary is narrow and
mechanical — `item \d+`, `lane-`, `TODO`, `FIXME` — and may not appear in
a comment or a document outside this file and the changelog (the law's
own words — `legacy`, `backward`, `deprecat` — name what the code
refuses and stay; the narration words — `previously`, `used to`, `no
longer` — are swept by reading in sweep 2, not by the census), and
`git grep` for the
retired spellings and keys is empty.

**Acceptance.** The census counts read zero for each category over
`packages/*/src`, `tools/`, `spec/`, `docs/`, `lab/notes/` and every
package's sources; `git grep '\.\./std/'` over `packages demo` is empty;
the glue has no unnamed-module branch; an import with `.rho` and a bare
constructor are refused outright with their fixes; the ABI reader refuses
every version but the current one by name; `pnpm build && pnpm test`,
claimcheck, `rho fmt --check` and `rho lint` are green; the site's spec
pages and the errors page regenerate; no comment that states a law was
lost (the pass is reviewed diff by diff, and the reviewers' law is the
header of this file).

### 126. `rho build --component` — the stable face for everything that is not JavaScript

**Why.** The ABI of item 125 is deliberately scoped to the JavaScript host
and rho↔rho linking; the rest of the world — wasmtime, Spin, wasmCloud,
plugin systems, libraries written in any other component-model language —
has a standard for exactly this: the WebAssembly component model, whose
canonical ABI (record, variant, list, option, result, string; `cabi_realloc`)
is maintained outside this project and consumed by toolchains in C, C#,
Dart, Go, JavaScript, Python, Rust and MoonBit, with WASI 0.3 (stable) on
top of it. A rho library cannot be loaded by any of them today; the
backlog's answer ("a WIT layer over `rho_abi`") names the goal and no
mechanism.

**Change.** An output target, not a second ABI: `rho build --component`
(or `[build] component = true`) builds the same core module and (1) emits a
WIT world from the `#[export]` surface — every export an interface
function, every exported type a WIT `record`/`variant`/`list`/`option`/
`result`/`tuple`, `map` and `set` as a list of pairs, defaults as
optional parameters, docs as WIT doc comments; (2) emits the canonical
lift/lower adapters **for this target only**, from the type pool and by
the same alignment, flatten and discriminant rules Layer 0's flat subset
borrows from the canonical ABI (so the two never disagree), with
`cabi_realloc` on this path and `rho_abi_*` on the JavaScript path;
(3) embeds the component in an offline step the way `--wasm-opt` runs
(`wasm-tools component embed`, located like `wasm-opt`, refused with the
install hint when absent). The 0.1.0 face is **exports and synchronous
calls**: scalars, `char`, `string`, `Bytes`, lists, flat and heap-form
records, variants, `option`, `result`, tuples; an export whose signature
carries a handle, a closure or a dynamic value is refused from the
component face with a message naming the kind, and the core module still
builds. Imports from WASI 0.2/0.3, `future`/`stream`, sockets and HTTP are
**not** in this item (the backlog's WASI 0.3 import face). The generated
WIT is versioned with the package — `rho:<pkg>@<major>.<minor>` for the
toolchain's own packages, and a manifest key (`[package] namespace =
"acme"`) for everyone else, because a WIT namespace is a producer
convention and not a registry — so a consumer's WIT semver is the
compatibility contract, uncoupled from rho's core.

**Acceptance.** The emitted WIT parses with `wit-parser` and `wasm-tools
component wit` of the built component prints the same signatures the
`.d.ts` declares; a `wasi:cli/command` component built from a rho program
with a `main` runs under wasmtime with the documented exit status, and a
custom-world library component is called from a wasmtime host and from a
Rust or Python component with strings, records and `result` round-tripping
bit-exactly; the run is leak-free (`__rho_live_objects()` stays 0 across
calls); two builds of the component are byte-identical; an export with a
handle is refused from the component face with the kind named; the
capability page and the packaging docs describe the target; the security
review (item 88) covers the adapters; the browsers' path is untouched
(the glue, the site and the playground build and pass as before).

## Backlog — after 0.1.0

- A migration tool (`rho codemod`) for the breaking changes that come
  after a release; until then a release may simply break.
- Language editions: the mechanism for the second breaking change after a
  release (source and manifest declare an edition; the compiler accepts
  the previous one for a window) — not before a release exists.
- A standalone executable (`node --experimental-sea-config`).
- Hybrid packages: a binary package ships the source of its
  generic `pub` items beside its `*.wasm` and section; the consumer
  instantiates them from source and the concrete surface links through
  `$name` doors — no type parameter crosses, the package format only
  gains, and a closed-source package keeps its instantiation lists.
- Versioned docs and embeddable playground cards; the site plan's small
  open items (search-index language tags and per-section split, an
  editor font-size setting, a `?` shortcut sheet, a share-URL length
  warning, redirect anchors).
- The WASI 0.3 import face for components (item 126 ships the export
  face): `future`/`stream`, sockets, HTTP and clocks as a component's
  imports on the async tier of item 83 — and with them the preview2
  sockets that preview1 does not carry.
- Multiple hosts, backends and architectures: `[host]` grows named targets
  (`[host.browser]`, `[host.node]`, `[host.wasmtime]`), then backends beyond
  wasm and CPU architectures (`[target] arch = …`), each selecting its
  extern set and its glue; the ABI specification stays the contract every
  backend implements.
- The optional codecs, each placed where its install reason puts it when
  a scenario asks: GIF → `@rho-libs/graphics`; AIFF and MIDI files →
  `@rho-libs/audio`; CBOR and MessagePack → `@rho-libs/binary`.
- The Deno target (not a target — the decisions table); DWARF sections
  for the Node and wasmtime debuggers; source maps *instead of* the
  rho-native debugger.
- `static mut` (module-level mutable globals — collides with the
  threads law until a sync story exists); `?T` as spelling sugar for
  `Option[T]`; white-box `test` blocks with `// out:` goldens (against
  the comments-are-only-comments law); version freezing (the pre-0.1.0
  law is the opposite).

## Owner decisions — not items

These are the project owner's calls; the engineering is done or tracked
above. Publishing the packages to npm and the VS Code extension to the
Marketplace (the shape is built and gated; the word is the owner's); the
supported-engine minimum versions (after the matrix legs of item 118
measure); the support window for old versions (`spec/versions.md`
proposes one); and the interop-adoption record the release gate keeps
(three projects outside the repository using the interop path — today
zero; the only lever is publishing).

## Settled questions — the spec holds the law, not this file

Do not reopen these without new evidence; each is stated in the spec, and
the pointer is here only until item 123 has verified every one of them is
(the ones that are not are that item's first task):

- `char` is a Unicode scalar compared and printed by code point;
  `string.len()` counts bytes, `charsCount()` counts scalars; `charAt(i)`
  decodes from the start (the non-ASCII constant-time form is item 64);
  `as` from float to int saturates and from int to float rounds;
  a tuple is a value whose elements a `let mut` binding may write;
  Map and Set iteration order is unspecified across toolchain versions and
  deterministic within one — `spec/reference/types.md`.
- The relaxed-SIMD tier is a no-go on the determinism pillar; per-engine
  function-size budgets have no lever; the arena scope is report-only —
  `lab/notes/relaxsimd.md`, `lab/notes/tierbudget.md`, `lab/notes/arena.md`,
  and the feature reference's reserved-tier rows.
- Compile speed is not a problem: a program importing image, geom, svg and
  font type-checks in 100–170 ms including Node start-up — `spec/overview.md`.

## Order — what is left

```
Landed — 81: rho objects live in JavaScript — the handle face
  (`#[export(handle)]`; the bare mark's default for a struct with `pub`
  inherent `self` methods; `#[export(value)]` keeps the by-value
  crossing; an enum or a value struct refuses the face) whose instances
  cross as live pointers a generated class holds: `Type.new`/`fromValue`
  construct, the type's `pub` methods are the class's members under the
  dotted `Type.method` exports with the receiver riding the handle VALUE
  kind (code 21, abi 1.5 — a type's own `self` is the one position a
  shape cycle may close), `dispose()`/`[Symbol.dispose]` release exactly
  once through the `rho_release` door (the FinalizationRegistry the
  fallback), a use after dispose refuses by name, a handle parameter
  checks the instance and the type, and the `.d.ts` spells the class
  whole (a TS `using` block type-checks); the face rows ride the
  exported-type table (the face byte and the method table), the
  capability list records `handles`, the law sits in spec/abi.md
  chapters 2, 5 and 7, and the fn-kind refusals moved to E0249/E0250
  (master allocated E0246–E0248 while the lane worked — a code is never
  reused).

Landed — 52: the ABI's phase 5 closes — the cross-module link whole. The
  slice item 125's link landing carried: the `$name` doors keyed by
  signature content hash, the two doors per export (`name` for the host,
  `$name` for rho), the `[lib.instantiate]` instantiation lists with the
  concrete-types-only law and its refusal codes (E0241 unlisted
  instantiation naming the two fixes, E0242 a key that is no
  instantiation spelling, E0243 a signature outside the door boundary),
  the consumer's link-time pruning (unreached bodies three-byte
  `unreachable`, unreferenced data segments dropped whole, module and
  section rewritten together), `[link] separate`, the shared memory and
  the rho run chain, and `rho abi`. The slice this lane added: the type
  registry — the core instance's `__rho_core_register_type` intern keyed
  by the structural content hash, the chain resolving every linked
  module's registry rows at instantiation so a type two separately
  compiled modules describe answers one canonical id, the core pair at
  1.1, the acceptance legs (the forty-export prune counts and the
  one-id resolution) — the law in spec/abi.md's chapters 1, 2, 4, 6, 7,
  9 and 10.

Landed — 121: the site's typed lesson blocks, interactive stdin and the
  three named time caps. The guide page's body is a typed block model
  (eight kinds — `h`, `p`, `list`, `code`, `table`, `note`, `rho`,
  `quiz`) rendered at build by one renderer, and the corpus test
  (packages/site/test/guide-corpus.test.mjs) compiles and runs every
  `rho` card through the real compiler against the model's stated
  result and stdout, leak-free, recomputes every number the prose
  quotes against the model's fact table, and holds the rendered markup
  to the model byte for byte; the three quizzes carry exactly one keyed
  answer each, keyed in the model, graded by the page's engine from the
  same table, and the rendered markup carries no trace of the right
  choice. The io lesson's stdin runs through the JSPI pair (the fd_read
  shim suspends, the worker asks the page for each line, the page
  offers a terminal line) with the pre-filled form the fallback where
  the engine carries no JSPI — the same lesson runs both ways, the
  Chrome leg pinning the door the engine chose against the markup's own
  offer. The runner's one limit became three named caps — the engine
  download (15 s, raced, its own refusal and copy), the compile (10 s,
  the page-thread compile's checked ceiling, its breach reporting the
  compile-cap line and never starting the run) and the run (5 s, the
  worker termination the old default covered, now named for what it
  covers and covering only the run) — each cap's message pinned in both
  languages, the compile hang's its own. The laws live in
  docs/site-plan.md's contracts and budgets.


Landed — 131: const generics. A type parameter may be a `const` of
  scalar type — `struct Mat[const R: i32, const C: i32]`,
  `fn mul[const R: i32, const C: i32, const K: i32](a: Mat[R, C], b:
  Mat[C, K]) -> Mat[R, K]`, `[f64; N]` with `N` a parameter — the
  arguments constant expressions folded in exact integers (the family,
  range, division-by-zero and runtime-answer refusals one family,
  E0244; an unpinned const at a generic call refuses E0207), one
  compiled body per argument tuple under the monomorphizer's budget
  (the mangled key spells the values), and nothing solves: the
  dimensions law chains parameters by position — `Mat[3, 3]` times
  `Mat[3, 1]` compiles and computes, `Mat[3, 3]` times `Mat[2, 3]`
  refuses naming `3` and `2` — and a `[f64; 4096]` sum compiles the
  loop once (two same-N call sites share the one body, a second N adds
  exactly one). The law lives in spec/reference/generics.md's "Const
  generics" section (its site twin with it); the pins in the compiler
  suite's const-generics.test.ts (17 checks: instantiation, the
  dimensions law, every refusal family, the formatter's round trip),
  the compile-scaling pins holding beside it (scaling, constprop, the
  soak).

Landed — 119: the security report policy and the Chrome re-probe.
  `SECURITY.md` beside the changelog: the private reporting channel
  (the repository's own GitHub advisory flow, public reporting
  refused), the supported-versions law (pre-0.1.0: `master` only), the
  response windows (acknowledgment in 5 business days, a verdict in 90)
  and the coordinated-disclosure law; the release checklist's
  `security-policy` gate (`tools/security-policy.test.mjs`) joins the
  runner and the doc's gate table in lockstep. The review's risk 6
  closes: `tools/security-corpus-chrome.mjs` rides `pnpm test:browser`
  and re-probes the boundary where users run it — the boundary fuzz's
  recorded adversarial corpus through the production glue in headless
  Chrome, the identical calls answered identically in both engines
  (3,440 calls: 2,088 refusals byte for byte, 1,352 valid calls bit
  exact, zero live objects either side), Node's leg auditing the
  corpus's own law first; docs/security-review.md carries the dated
  re-probe section and the findings row's closure.

Landed — 88: the boundary security review rides every new kind. The
  standing law lands with its first re-run: every landing that adds a
  boundary kind, a shim or a glue flavor carries the boundary fuzz extended
  to the kind, the validation laws pinned (nothing crosses before every
  argument is checked; the refusal names the path), the soak and leak
  oracles green over it, and docs/security-review.md's findings extended
  and closed — the shims' CSP (`'wasm-unsafe-eval'`) and Subresource
  Integrity story rides the landing that adds shims (item 125's thunks and
  item 126's adapters are unlanded, and no landing since the first review
  has fired the clause). The first re-run covers the throws-and-results
  surface — item 82's throws externs and [web.results] value mode, item
  79's collection kinds confirmed riding their existing rows, and
  #[real_time], the f64/i64 reduction families, the unwind panic mode and
  the record grammar's slice 1 reviewed as adding no boundary surface: the
  fuzz's throws battery (the catch law's two facts, the poisoned Ok arm's
  fresh-instance refusal over the audited Ok-arm pool) and value-mode
  battery (the argument law unchanged, both arms values, the leak law on
  both), the corpus leg extended to 3,569 calls — 2,128 refusals byte for
  byte in both engines — and the export Result's two hostile-module doors
  (the span law, the tag law) probed with hand-built modules under both
  modes and pinned in packages/cli/test/web-results.test.mjs. The record's
  dated section closes with no hole found and no new accepted risk, and
  items 81, 83, 84 and 85 name their review extension in their own
  acceptance now.

Landed — 117: packaging — incremental builds, API stability, publishing.
  The function-level reuse layer over the compile cache (item 114's
  cache, compiler incremental.ts, ProjectOptions.reuse): a function's
  lowering inputs fingerprint (its checked declaration, the checker's
  resolved view, every resolved callee — recursively), an edit
  re-lowers the edited function and its callers only and replays every
  other function's recorded delta, and the rebuilt module is pinned
  byte-identical to a from-scratch compile; the watch loop and the
  vite, esbuild and webpack plugins hold one cache per project across
  rebuilds, rho dts runs the declaration pass over a worker pool once a
  tree is big enough printing the serial pass's exact lines, and
  lab/incremental-scaling.mjs records the 2,000-file numbers (a leaf
  edit re-lowers 3 of 22,002 functions, bytes identical) under the fast
  suite's incremental-scaling gate. `rho api diff <from.wasm>
  <to.wasm>` classifies two builds' rho_abi tables by the versioning
  policy's classes — breaking, additive, patch — exit 0 only
  additive/patch, the classification pinned on modules the real
  compiler built, the policy's enforcement section stating the tool is
  in (spec/versions.md). The publishing runbooks in
  docs/release-gates.md — rho package's zip, the npm dist-tag law, the
  Marketplace package — each written as the steps the release workflow
  actually runs; the word to publish stays the owner's, nothing
  uploaded by the flow.

Landed — 129: unwinding traps — `[build] panic = "abort" | "unwind"`
  joins the manifest and the profiles, `abort` the default (the floor
  measurement, lab/results/exception-handling.json, found wasmtime 40
  refusing the proposal's bytes; docs/engine-matrix.md carries the
  decision and names the engines whose default is `unwind` the day every
  floor answers yes). Under `unwind` a trap — and a `std/process` exit —
  throws the module's tags and unwinds through the exception-handling
  proposal's `try_table`: every cleanup-carrying function carries a
  landing pad that replays its not-yet-run defers (flag-guarded, reverse
  registration order) and drops its frames' slots (reverse
  initialization order, replay-safe by the slot discipline) before
  rethrowing outward; the unwinding terminates at the instance entries
  (the trap landing writes the record, fires the hook, and restores the
  frame budget to the pre-entry value the entry's prologue saved) and at
  the plumbing doors' typed catch; `std/process`'s exit throws the
  module's exit tag at the call site and the boundary's exit landing
  hands the status to the host import after the pads, so `RhoExit`
  surfaces with the record clean and the instance usable. Under `abort`
  today's bytes stand (unset/abort agreement pinned). The law lives in
  spec/internals/memory.md, the pins in the compiler suite's
  unwind.test.ts plus the CLI wasmopt suite's composition leg (Binaryen
  125, --all-features -O2, the optimized trap run's audit byte-equal),
  the pads' verifier refuses with E0901 (the emit block's next code,
  gap-free), and the size cost is recorded once in
  lab/results/unwind-pads.json (116 bytes one-time, 546 over nine
  cleanup-carrying functions, 8.3%).


Landed — 99: the pass widenings. Hoist stages B+C (the header-neutral
  kinds, the per-receiver alias judge), the counting-loop unroll's init
  scan crossing the unswitch guard, vec's push-built tracking, the
  min-bound pair and the f64/i64 reduction families (the reduction law
  stays f32/i32 — the new families gain only the min-bound law), and
  escape's five promotion shapes behind the strength reducer's
  frozen-value law — the A/B in lab/results/widenings.json (corpus
  median 1.005x, reference parity byte-identical), the law in
  spec/internals/pipeline.md's "The pass widenings" section and
  spec/internals/memory.md's escape-promotion section.


Landed — 103: the real-time, atomics, queue, cancellation and
  SIMD-library rows. `#[real_time]` proves a callback and its whole call
  graph allocation-free before the program runs (E0245, the first
  allocating call named with the hops; the law in
  spec/reference/realtime.md, the pins in the compiler suite's
  realtime.test.ts); `std/atomic` carries the 8/16/32/64 width matrix,
  the module doc's THE ORDERINGS and THE WIDTH MATRIX, the law in
  spec/reference/atomics.md and the two-worker orderings proof
  (tests/threads/orderings.rho, three rounds); `std/parallel` grows the
  bounded MPMC queue (the Vyukov turnstile over the shared region, the
  two-producer two-consumer proof in tests/threads/queue-mpmc.rho) and
  cooperative cancellation in the chunk loop (the cancelled chunked
  map's clean-boundary proof in tests/threads/cancel-map.rho); and the
  SIMD library over item 96's families: the FIR, the resampler and the
  BT.601 converts' accelerated arms, bit-identical to their scalar
  twins on every input — the pins in
  std/tests/{dsp,audio,yuv}_simd_api.rho, both-builds agreement in
  tools/capabilities.test.mjs, the A/B in
  lab/results/simd-library.json (fir 4.3x, resample 1.3x, yuv 12x; the
  reversed FIR the honest no-go), the refusal and exactness law in
  std/simd's THE LIBRARY section and spec/reference/types.md's V128
  chapter. The audio-callback overrun budget — the one acceptance line
  that is a measurement, not a lever — rides item 107's scenarios.


Landed — 125 slice 1: the record grammar, the 1.0 prologue, the type
  pool and the one reader are in; the ban on new section readers and
  positional fields lifts, and every addition now rides the grammar (a
  record kind, a pool node kind, a must-understand bit) instead of an
  offset.

Landed — 96's emitter half: the signed narrow reductions are one
  i32.extend8_s/extend16_s, identity conversion pairs fold, constant
  splats emit v128.const, an enum match over contiguous payload-free
  tags dispatches through one IR switch node to br_table, the temp-IR
  diet rides adjacent producer-consumer pairs on the operand stack,
  and std/atomic carries the rmw family (sub/and/or/xor/xchg, both
  widths) plus wait64 — the A/B in lab/results/opcodes.json, the emit
  pins in the compiler suite's instruction-coverage.test.ts, the
  families' state in lab/notes/opcode-coverage.md.

Landed — 79: tuples and the heap-element collections cross the host
  boundary — the tuple as the fixed-length array, Array[string], an
  array over an exported struct, Map and Set with the deep-copy,
  element-naming and key laws, the two table doors
  (`rho_abi_table_new`/`rho_abi_table_insert`) joining chapter 7's
  frozen specification list, the section's VALUE alphabet at 0..19
  (abi 1.2), the law in spec/abi.md chapters 1, 2, 4, 5, 7 and 8.

Landed — 69: path aliases and `#[cfg(target(…))]` — the module
  binding's dotted spelling (`use stage.linalg.transform as xf;`, the
  quoted import's twin over one resolution machinery, aliases only, the
  plain form binding the last segment), the target selection
  (`cfg(target(wasm))`/`cfg(target(browser))`/`cfg(target(node))` and the
  `not` twins, the manifest's new `[host] target` row naming the build's
  target, `wasm` the default) with the fallback law (E0239,
  `target-arm-coverage` — a target-armed name keeps an arm under the
  build's target or an unconditional fallback, or the build refuses by
  name), the `target-<name>` build policies recording which arm built in
  the `rho_abi` section (the default records nothing), the law in
  spec/reference/modules.md's dotted-binding and conditional-compilation
  sections.

Landed — 66 slice follow-ups: bulk fill and copy over slice windows
  (one memory.fill / memory.copy through the view's owner word, the view
  words materialized for the splice), presize's slice-len bound, the
  slice SIMD windows (the element view's 4-element windows, the byte
  view's 16-byte ones, the byte view carrying both lane families), and
  the scope-end un-move (the root usable again after the view's scope,
  an outer binding holding the silence to the shallowest live view) —
  the hatch's per-call owner drop the work exposed is fixed too
  (borrowRecv, three value pins), the A/B in
  lab/results/slice-window-ab.json.

Landed — 55 and 51: the placement remainder, the site follows the
  packages law. The std index lists no host binding: webgl, webcodecs
  and webgpu are @rho-libs/web units beside canvas, webaudio and
  serial, their taglines moved off the std copy layer, so a std-only
  project installs no host binding's source (the packages test's
  acceptance project, the web package's manifest naming its units).
  The libraries have their own site surface: /libs/ indexes the
  packages, /libs/<pkg>/ carries each package's modules, and every
  module and sub-module renders a generated reference page through the
  same rho doc pipeline the std pages run — the signatures, doc
  sections and the full source panel generate from the package sources;
  the search index carries every libs route plus one exact-title entry
  per sub-module (vec, png, histogram land on their pages); a
  sub-module page is a read-only namespace slice (no playground door,
  no shipped composite). The playground's std layer offers the
  @rho-libs modules as a dependency (a project importing web/webgl
  compiles) and its ?std= door opens a lib route. The capability page's
  host-group rows unchanged. The law in packages/site/README.md, the
  pins in packages/site/test/site.test.mjs and tools/packages.test.mjs.

Wave 0 — the cleanup pass and the laws (after the in-flight lanes merge)
  124 no records, no dead comments, no compatibility code

Wave 2 — the boundary
  80 closures, handles, extern class · 81 handles in JavaScript ·
  84 declaration polish ·
  83 async/await · 85 TS → rho · 88 the review ·
  126 the component face (the landed tuple and
  collection kinds serve it; after 81 settles the handles)

Wave 3 — the language
  130 packed layout (after 63) · 131 const generics ·
  132 dynamic (after 80 and 85)

Wave 4 — performance
  104 tree-shaking

Wave 5 — libraries, toolchain and documentation
  107 the measured scenarios · 108 the protocol toolkit ·
  118 CI matrix · 120 LSP degrade ·
  123's document pass
```
