# rho — what remains

Status: pre-0.1.0. Nothing is published, so every item here may break syntax
and semantics until the 0.1.0 freeze (spec/versions.md). This file lists gaps
only: an item leaves it the day its acceptance is met. Of the first 51 items,
46 have landed (item 56 landed too) and 33 was folded into 55; their text is
in this file's history (`git log -p -- todo.md`). Numbers are never reused.

Working rules for every item:

- One item per commit, `pnpm build && pnpm test` green, `master` merged first.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index (item 0) turns red when a change skips the docs.
- Each item below is written as **Why** (the observation that makes it a
  problem), **Change** (the rule to implement) and **Acceptance** (the test
  that proves it). An item partly landed states what stands and what remains.

## Decisions that govern the items below

| Question | Decision | Rejected, and why |
| --- | --- | --- |
| Import syntax | aliases only: `import "std/json" as j;`; an import names a module and never carries `.rho` — refused outright, nothing is published (item 51) | selective imports (`import { parse } from …`) — method-call sugar already drops most prefixes, and cross-module name ambiguity is not worth the complexity |
| `pub` semantics | `pub` marks a module's surface everywhere; in a root file it exports to the host too — until `#[export]` gives the host boundary its own marker (item 51) | a separate `export` keyword — tree-shaking is reachability from `pub fn` roots and does not depend on the keyword; manifest-declared exports — more ceremony for the same law |
| Derive | compiler-synthesized impls, as `Show` is: structural `Eq`/`Hash`, `ToJson`/`FromJson`; `#[derive]` only ever as a way to pin a synthesized impl (the attribute grammar exists since item 34; `derive` stays reserved, item 51) | an expansion system — parser, expansion and LSP interplay for one use case |
| Reference cycles | tooling first: the leak report and the cycle lints stand; a collector only as an opt-in build flag (item 12, landed) | a mandatory collector — violates pay-for-what-you-use |
| Debugging | rho-native: shadow-stack backtraces, instrumented builds, a DAP adapter that works in every engine including the playground (item 42, landed) | DWARF and source maps first — Chrome and Node only |
| A document's language | every document is English (the README too); Chinese lives only in the site's copy layer — the chrome, the guide and cookbook cards, example titles, std taglines: one dictionary, key-parity tested at build and in the suite. The Chinese changelog and spec twins were removed on 2026-12-20 | maintaining `CHANGELOG.zh.md` and `spec/zh/` — a second copy of every document, which drifts and re-measures with each landing |
| Module model | package ⊃ module ⊃ unit: a module is a file or a directory with a `mod.rho` entry, its files share one namespace, `pub` is the module's boundary, the module doc is the entry's leading `///` run, ended by the first blank line (item 51) | one file per module — the twelve largest std units are 1,300–2,900 lines with no way to split; Rust-style `mod`/`use` — needs re-exports and path types to keep `json.parse` unchanged |
| The JS boundary | `#[export]` on items, the export closure automatic, explicit mode per module (item 51) | a manifest `[exports]` table — the name belongs to the thing it names; `pub` as the only marker — one keyword for three audiences |
| The ABI | a versioned specification, `spec/abi.md`; artifacts are plain wasm loadable without rho (item 52) | the emitted runtime as an undocumented detail; a rho-specific loading protocol |
| Packages | `@play-rho/core` and `@play-rho/std` are the toolchain's; everything else is `@rho-libs/<name>` with no prefix — a single-module package takes its module's name, a multi-module package its need's name; versions live only in `rho.toml`, sources carry no version lines (item 55) | `std-data`-style prefixes under the toolchain scope — the package name should say what it is for, and aliases already settle any clash |
| core vs std | what the compiler emits calls to is core; what needs no import is core.builtins (rho source); what needs an import is std; environment services are declared externs or WASI (item 52) | Map/Set methods in std — `std = false` would disable the language's builtins |
| Host surface | `[host] wasi = "none" \| "streams" \| "fs" \| "full"`; extern groups stay in source (item 52) | implicit WASI — a module's needs are invisible until instantiation fails |
| Export names | specification names fixed; `#[export]` names verbatim; link exports `$a…` (item 52) | one rule for all three — either the spec breaks or the user's API shrinks |
| Mode and debug | one precedence in every host; vite keys on `NODE_ENV`, then `command`; release + debug warns, `strict` errors (item 53) | manifest-only debug — the web development path never gets traps or a stack |
| std in plugins | `std: true \| false`; std is a dependency and there is no `stdRoot` (item 53) | a root to point at — contradicts the package model |

## 20. Performance program — the levers not yet in the repo

**Stands.** No-snapshot iteration, inline arrays of value structs, the
tail-recursion loop rewrite, `rho build --report` and `rho run --report`,
the Measurement row's three kernels (FFT, image resize, JSON) with their
committed record `lab/results/compute-baseline.json`, and the Layout row's
string hash and `Map[string]` probing: the slot hash mixes eight bytes a
step (xxhash64-style rounds, two overlapping u32 tail rounds, avalanche
folded to i32) and the probe walks a per-slot control-byte array beside the
slots (empty/tombstone/occupied-`hash>>>25`) with the start-slot fast paths
kept — A/B-recorded in `lab/results/strhash.json` (rho 0.97x on the
composite strmap unit, fill 0.96x, 40-char keys 0.91x, warm gets 1.00x; the
group-scan Swiss variant measured 1.2-1.3x slower at these loads and was
replaced by the byte walk, see `lab/notes/strhash-map.md`), and the
Allocation row's non-capturing-closure lever: the borrowed-env calling
convention (zero RC operations per fn-value call, `borrowRecv` on every
indirect site — `lab/results/nocap-after.json`) and the static immortal
closure pool behind `[build].static-closures` (a non-capturing creation
folds to one address below the heap start; the churn kernel's 2M
creations+calls run x0.284 with the allocation counters 2,000,000 -> 0 —
`lab/results/static-closures-ab.json`; the off build is byte-identical).
The Codegen row's typed-function-references representation stays open,
staged on a named gate: the fresh probe
(`lab/results/funcref-probe.json`) has node 26 running every shape
natively while plain wasmtime 40 refuses `call_ref` and the GC-struct
shape, the ABI's plain-wasmtime contract pins the default build, and the
typed-table flavor measured ARG-negative on V8 — land it when plain
wasmtime accepts the GC-struct closure shape (the ceiling is recorded:
0.40 ns/dispatch).

**Change.** By lever, largest first:

| Lever | Items |
| --- | --- |
| Parallelism | threads over SharedArrayBuffer with atomics; data-parallel loops with a deterministic reduction order; RC values never cross a thread; worker pools from the glue |
| Allocation and RC | paired increment/decrement elision and a local-value (borrow) analysis; escape analysis that stack-allocates non-escaping structs, tuples and enums; non-capturing closures as plain function references — the borrowed-env convention and the `[build].static-closures` immortal pool have landed (the creation folds to one address, the churn kernel x0.284; the off build byte-identical) |
| Codegen | an auto-vectorizer for alias-free element-wise loops over `Array[f32]`/`Array[i32]`/`Bytes`; the relaxed-SIMD tier; `return_call` where the engine has tail calls (the emitter emits none today); typed function references instead of integer table indices (probed both engines; staged until plain wasmtime accepts the shape — `lab/notes/funcref.md`); an optional offline `wasm-opt`; per-engine function-size budgets for tier-up; loop unswitching |
| Layout | packed layout for file and wire formats; strided views (rows, planes, pitch); arena scopes that reset per frame — the string hash and `Map[string]` control-byte probing have landed (the hash is eight bytes a step; the byte walk replaced FNV's word walk), and the arena lever itself is probed report-only (`lab/results/arena-probe.json`, `lab/notes/arena.md`): the hoisted-reuse alternative already banks ~68% of the struct frame's bump-ceiling prize (reuse x0.426 vs sim x0.150 on V8), the no-reuse shapes (per-frame strings x0.133, map keys) carry the residual but need arena-backed string values — the row's largest surface, staged on a workload census showing hot programs dominated by unhoistable per-frame strings/maps; the probe also surfaced the indexed-element read's get-internal bump + per-read drop (256k+256k per 64k-particle frame set, unfixed by hoisting) as the cheaper adjacent RC-elision lever |
| Strings | an ASCII flag in the string header so `charAt`/`chars` skip decoding on ASCII strings |
| Measurement | JavaScriptCore start-up split, SpiderMonkey; per-commit regression flags — the start-up split has landed (`tools/engine-startup.mjs`: boot/module/instance/first/steady per engine over the same compiled kernels; the macOS jsc, bun's JSC and Node's V8 measured on the reference machine, SpiderMonkey skip-if-absent; `lab/results/engine-startup.json`, the note in `lab/notes/engines.md`) and the per-commit regression-flag gate has landed (`tools/regression-flags.mjs`: calibration + both churn guards + a 1.5x factor over the committed bars, checksum law, manual/pre-release — the fast suite stays wall-clock-free) |

Not to do: engine-specific tricks in the language, a GC, exceptions,
auto-vectorizing loops whose aliasing is unknown, and relaxed SIMD as a
default — each trades a pillar for speed.

**Acceptance.** Every sub-item lands with a kernel or micro-benchmark in
`lab/` showing the delta on the committed record, results bit-identical
where the law says so.

## 35. Host bindings — what remains

**Stands.** Canvas 2D (`std/canvas`), Web Audio (`std/webaudio`), Web
Serial (`std/serial` — the recorded-transcript pattern the remaining
bindings follow: JSON replay fixtures, the round-trip and lifetime-law
tests, the capability page's host-group row), WebCodecs
(`web/webcodecs` — frames in and out with sizes, strides and pixel
formats stated at construction, copyTo's plane law naming needed vs
given, frame pools with strict ownership (released twice, the wrong pool,
the close naming the count, the drop hook's wholesale close), and the
encoder surface over recorded chunk transcripts under its key-frame
flags), WebGL (`web/webgl` — the GL pipeline over the same
recorded-transcript pattern: JSON command-stream fixtures, the
round-trip and lifetime-law tests, the capability page's host-group
row) and WebGPU (`web/webgpu` — the command-buffer shape over the same
recorded-replay discipline: the recorded adapter's facts, buffers and
textures with stated sizes and usages, the copy pair under the stated
layout law, compute passes over a recorded WGSL pipeline's outputs, the
submit/queue semantics with strict ownership, the mapped-range reads —
every refusal a positioned error naming the condition, the replay
mismatch moving nothing), each with its built-in host group and its
pinned deterministic engine or pure host state.

**Change.** In dependency order, each a module of `@rho-libs/web` (item
55) named after its API, plus the JS side it needs: the remaining USB half
of the serial binding (a real-hardware embedder behind the same
`rho_serial` group); the real-decoder half of the WebCodecs binding (a
real-hardware embedder behind the same `rho_webcodecs` group); the
real-GPU half of the webgl binding (a real `WebGLRenderingContext`
embedder behind the same `rho_webgl` group — the replay engine's answers
are the byte contract a real context must meet); the real-GPU half of the
webgpu binding (a real `GPUAdapter`/`GPUDevice` embedder behind the same
`rho_webgpu` group — the recorded session's answers are the contract its
outputs must meet; the write-mapped half of the mapping rides there
too).
Each ships a TypeScript project that runs in CI against recorded data.

**Acceptance.** Each binding has a round-trip test and a lifetime-law
test; the capability page lists each under its host group.

## 51. Packages, modules and units — and `#[export]`

**Why.** Today "module" means one `.rho` file: `import "std/json"` resolves
to exactly `std/json.rho`, the module's name is the file's stem and `pub`
is the file's boundary, so nothing can be split — `linalg.rho` is 2,859
lines, `json.rho` 2,499, `image.rho` 2,420, `text.rho` 2,008, and eleven
more are over 1,300. The host boundary is implicit too: a build exports every
`pub fn` of its root file, so one keyword serves three audiences (importers,
the wasm export set, the generated `.d.ts`) and nothing can be hidden from
one of them. A second import spelling also survives in the repository's own
trees — `import "../../../std/json.rho"`, 137 sites (demo 28, tests 74,
showcase 25, lab 2, packages 5, tools 3) — which resolves only because of the repository's
directory layout and has forced three compatibility layers (the site's
`std-units.ts`, the playground's `project.ts`, the electron demo's `app.ts`)
to carry `../std/<stem>.rho` keys.

**Change.**
1. *Three nouns.* A **unit** is a `.rho` file or a directory of `.rho`
   files. A **module** is a file `x.rho` or a directory `x/` holding an entry
   `mod.rho` beside its sibling units: the unit of compilation and the
   name an import resolves to; `pub` is its boundary. A **package** is an npm-distributed
   directory holding a `rho.toml`, a `package.json` and one or more
   modules; its `[dependencies]` are shared by all its modules and its
   modules declare none. Naming: the toolchain's packages keep `@play-rho/*`
   (`@play-rho/core`, `@play-rho/std`); everything else lives under
   `@rho-libs/*`; the import path is the dependency name written in
   `rho.toml` (`[dependencies] image = "@rho-libs/image"` →
   `import "image";`), never the npm name.
2. *Resolution, no extension.* An import names a module, never a file:
   `import "json";`, `import "geom/vec";`, `import "std/json";`. The
   `.rho` spelling is refused outright — nothing is published, so there
   is no compatibility window — with a pointed fix of E0010's kind: "an
   import names a module, not a file: write 'json'". The candidates for
   `x` are, in order, the file module `x.rho` and the directory module
   `x/`; today's extension-less exact-path candidate disappears. The
   candidate order is the importing file's directory, then the enclosing
   package's root, then the dependencies — std's own 36 units import their
   siblings as `import "text.rho";` today, a third spelling that becomes
   `import "text";` and resolves from any module directory through the
   package root. A directory is a module only when it holds the entry file
   `mod.rho`
   (point 3); without one it is a plain folder of file modules
   (`src/geom/vec.rho` stays `import "geom/vec"`), so a nested path never
   swallows its files into one namespace by accident. Both candidates
   answering (`json.rho` beside `json/`) is E0212, the existing ambiguity
   voice. Importing a file inside a module (`import "json/parser"`) is
   refused with E0211: "the files of 'json' are not modules; import
   'json'". The module's name is the last path segment; the files of a
   directory module share one namespace, so a split is cut and paste — no
   import edits, call sites unchanged — and a duplicate name across files
   is E0200 naming both files. Diagnostics keep per-file positions
   (`json/parser.rho:12:3`). A codemod strips `.rho` from every import
   literal in the tree; the overview's Modules section, the LSP's
   auto-import and completion suggestions, the playground's re-spelling
   fix and W0211's suggested fix all spell the extension-less form.
3. *The entry file and the module doc.* A file module's entry is the
   file itself; a directory module's entry is `mod.rho`, which may hold
   code as well as the doc. The module doc is the leading `///` run of the
   entry, and the first blank line ends it: a `///` run after a blank line
   documents the item that follows. A file that opens with a documented
   item (no blank line) has no module doc and keeps that item's doc —
   every existing file reads as before. Paragraph breaks inside the module
   doc are empty `///` lines, never a real blank line. The formatter never
   moves a leading `///` run across a blank line; the LSP shows the module
   doc on a hover over the module's name in an import and only the item's
   doc on the first item; `rho doc` renders the module doc as the module
   page's head and W0209 reads the fenced `rho` example in it. The 57 std
   headers already have this shape (`// version:` line, `///` run, blank
   line), so nothing in them moves but the version line (item 55).
4. *The module tree in the docs.* `rho doc` renders package → module →
   sub-module: a module page is its module doc, its items grouped by file,
   and its sub-modules with a one-line summary each; a directory without a
   `mod.rho` appears as the path segment of the file modules it holds; the
   search index covers module names; the capability page (item 34) is per
   module.
5. *Attributes.* `#[export]` joins the attribute grammar item 34 landed
   (`#[cfg(…)]`, `#[requires(…)]`, `#![requires(…)]` on items and modules);
   `derive` stays reserved for item 32's pinning use. `#[export]` on
   a `pub fn` exports it under its rho name, `#[export("name")]` renames
   it, `#[export]` on a `pub` struct or enum exports the type so JavaScript
   can construct it. A module with at least one `#[export]` is in explicit
   mode: only annotated items cross. A module with none keeps today's rule
   (the entry file's `pub fn`s), so existing projects change nothing.
   `#[export]` on a non-pub item is an error; two exports resolving to one
   JS name are an error naming both.
6. *The export closure.* Every type an exported signature reaches —
   parameters, result, fields, enum payloads, generic arguments,
   transitively — is exported automatically; `#[export]` on a type is only
   for a type no exported function mentions. Errors: a reached type that is
   not `pub` (the existing private-in-public law); a reached type with a
   member that cannot cross the host boundary — closures, trait objects,
   `Slice`, extern handles — naming the path (`decode → Image.pixels →
   Slice[byte]`). The law lives in the type checker once; the LSP shows the
   same diagnostics while typing with the fixes "add `#[export]` to 'T'"
   and "make 'T' pub". `.d.ts` and `abi.json` generate only after these pass.
7. *The legacy spelling dies.* The 137 relative std imports migrate to
   `import "std/<unit>"` by a kept codemod of item 1's kind; the
   `../std/<stem>.rho` keys leave `packages/site/src/assets/std-units.ts`,
   `packages/playground/src/project.ts` and `demo/electron/renderer/app.ts`
   together with the tests that pin them; `packages/cli/scripts/copy-std.mjs`
   copies recursively; the site's per-unit lazy payload, the playground's
   `std` map, the LSP's `dependencyUnits` and the claimcheck unit list
   enumerate directories as well as files; the playground tests that read
   `packages/cli/std/*.rho` (a gitignored build copy) read the package.
8. *Phases.* (a) the nouns, the resolver, the namespace merge, the two
   refusals and the migration; (b) `#[export]`, the closure, the LSP fixes,
   the `.d.ts`; (c) the four largest std units split (`linalg`, `json`,
   `image`, `text`, each file under about 800 lines) and, with item 55,
   the package layout.

**Acceptance.** `tests/syntax/` gains a directory-unit fixture split over
three files that compiles, runs and leak-checks; the ambiguity, the
files-are-not-modules and the `.rho`-in-an-import refusals pin with their
fixes; a directory without `mod.rho` stays a folder of file modules;
a file opening with a documented item keeps that doc on the item; the
formatter leaves the blank line after a module doc alone; W0209 reads the
entry's module doc; a sub-module has its own page in `rho doc`; a module in
explicit mode exports only
its annotated items, read back through `rho build --dts`; the four
export-closure errors pin in the compiler suite and appear as LSP
diagnostics with their quick fixes; `git grep '\.\./std/'` over `demo tests
showcase lab packages/*/src` is empty; `copy-std` copies a directory unit;
the site payload, the playground, the LSP and claimcheck all list the
split units.

## 52. The ABI as a specification: core, builtins and std; plain wasm artifacts

**Why.** The runtime every module needs — allocator, reference counting,
object headers, the containers' layouts, string encoding, template
formatting, trap records, the shadow stack — is emitted as hand-written
wasm text from `emit.ts` into every module (about 31 bodies, 14 KB),
duplicated per module and documented nowhere as an interface; the builtin
method surface is emitted the same way, so `Array.push` is neither readable
rho nor a stable ABI. The host surface (three WASI functions, the extern
groups) is implicit in `rho.toml` and invisible in the artifact. Under the
vite plugin every `.rho` entry becomes its own wasm with its own copy of
all this; nothing loads a module against a shared runtime, nothing calls a
rho module from plain JavaScript without rho's glue, and the self-hosted
compiler (charter: a long-term option) has no stated bootstrap set.

**Change.**
A. *`spec/abi.md`, versioned `rho-abi-1`* — major is incompatible and
   tracks the compiler's major, minor is additive, and `@play-rho/core`'s
   version is the toolchain's. Chapters: (1) identity — the `rho_abi`
   custom section as JSON (`abi`, the `core` hash, module, version, link
   mode, features, externs, the WASI subset, the export map); (2) memory
   and heap — `memory` exported by core; the object header (strong and weak
   counts, type tag, size); `rho_alloc`, `rho_free`, `rho_retain`,
   `rho_release`; the trap record, the shadow stack and the frame budget
   regions; (3) types — nominal IDs `module.Type[args]`, the layouts of
   scalars, structs, enums, closures and trait objects; generics
   monomorphized per module with IDs deduplicated through core's registry;
   (4) values across the host boundary — today's glue rules pinned:
   scalars, i64 ↔ `bigint`, string ↔ `(ptr, len)` UTF-8, `Bytes` and
   `Array[byte]` ↔ `Uint8Array` copies or `[web.views]` views, `char` ↔
   code point, struct ↔ object by fields; (5) cross-module calls — the
   import object's keys `rho.core` (core's exports), `<package>/<module>`
   (another rho instance's exports), the extern namespaces,
   `wasi_snapshot_preview1`; instantiation in dependency order; (6) the
   export naming law (E below); (7) the host extern protocol; (8) the two
   loading paths (D below). `abi.json` is the per-module instance of
   chapters 1, 3 and 5.
B. *Who provides what* — four layers, each testable alone:

   | Layer | Provides | Today | Becomes |
   | --- | --- | --- | --- |
   | Host surface | WASI shims, extern groups, instantiation, marshalling | TypeScript glue | any host: wasmtime's native WASI, browser shims, later rho's own runtime |
   | core | allocator, RC, headers, container layouts and the primitives the compiler emits calls to, string encoding, template formatting, trap and shadow stack | hand-written wasm text in `emit.ts` | the reference implementation, kept; plus a rho implementation under `no_core` for bootstrap |
   | core.builtins | the method surface of Array, Map, Set, Bytes, string, Option, Result (`push`, `map`, `set`, `get`, `trim`, `split`, …) | emitted wasm and synthesized calls | rho source shipped in `@play-rho/core`, compiled into the module (static) or shared (dynamic) |
   | std | everything one must import | rho | rho; only its system services (`clock`, `log`, `securerandom`, `bench`, `io/host`) and `@rho-libs/web` declare externs |

   Placement law: what the environment provides (I/O, time, randomness,
   graphics, audio) never enters core or std code — extern groups or WASI,
   always declared; what the compiler emits calls to is core and compiles
   under `wasi = "none"` (a test proves it); what is reachable without an
   import is core.builtins; what needs an import is std. `Array`, `Map`
   and `Set` layouts and the iteration walk are core (ABI); their methods
   are core.builtins. `std = false` removes std alone.
C. *The host surface, declared.* `rho.toml` gains `[host]` with
   `wasi = "none" | "streams" | "fs" | "full"`: `none` imports nothing and
   `print` is a compile error naming the setting; `streams` (the default)
   is `fd_write`, `fd_read`, `proc_exit` — what print, println and readLine
   need, shimmable in a browser; `fs` adds preview1's path and fd
   functions (the self-hosted compiler, CLI tools; the glue refuses it in
   a browser by name); `full` is reserved. The glue is generated for
   exactly the declared subset, `rho_abi` records it, extern groups stay
   declared in source. preview2 components are a packaging target
   (`rho build --component`) in the backlog, never a source-level concern.
D. *Artifacts.* `rho build` for an application links **statically by
   default**: the module, core, core.builtins and every dependency in one
   wasm whose imports are only the declared WASI subset and extern groups —
   never `rho.core`. `rho build --lib` for a library emits the **dynamic**
   shape: `<name>.wasm` (its own units; imports `rho.core` and the modules
   it uses), `<name>.js` (a one-function loader of about 2 KB),
   `<name>.d.ts` and `<name>.abi.json`. `[link] separate = ["image"]`
   keeps a dependency as its own wasm inside an application build (lazy
   loading, pay per download); everything else merges. A static artifact
   loads from plain JavaScript with `WebAssembly.instantiateStreaming(fetch(
   "app.wasm"), { wasi_snapshot_preview1 })` and nothing rho-specific; a
   dynamic one loads the same way with `{ "rho.core": core.exports,
   "std/text": text.exports, wasi_snapshot_preview1 }`. The spec documents
   both, the static path first.
E. *The export naming law.* Three classes. **Specification names** —
   core's exports, WASI, the extern namespaces — are fixed by the spec and
   never shortened. **Entry exports** are the names written with
   `#[export]` (item 51), verbatim. **Link exports** (module to module,
   dynamic only) are rule-generated and reproducible: items sorted by
   qualified name, `'$a'`, `'$b'`, … `'$z'`, `'$aa'`… — the `$` prefix
   cannot collide with any rho identifier and each module owns its export
   space. The consumer's compiler reads the dependency's `abi.json` to emit
   its imports; the `.d.ts` and the glue restore the original names.
   Release builds strip the name section (`--names` keeps it for
   profilers).
F. *Values in JavaScript.* The `rho_*` accessors are the wire protocol
   between the generated glue and the module (and for non-JS hosts and the
   self-hosted runtime): never in a `.d.ts`, never in the guide, documented
   only under "implementing a host". Users get classes: every exported
   type is a JS class in the generated file — `Image.new({ width, height,
   pixels })`, field accessors (views under `[web.views]` for contiguous
   fields), enums as `{ tag, …payload }` objects converted on call, value
   structs as plain objects, builtin views with rho-named methods (`len()`,
   `get(i)`, `push()`); the `.d.ts` carries only the classes and the
   functions.
G. *The self-hosting set.* A compiler written in rho needs core
   (bootstrapped through the `no_core` rho allocator), core.builtins, the
   pure std modules `fmt text parse unicode json hash sort bits bytesio`
   and a wasm encoder (`std/wasm`, new) — all pure, built with
   `wasi = "fs"` for file I/O under wasmtime or Node; in a browser it
   type-checks against the playground's in-memory project or an in-memory
   `fs` shim.
H. *Phases.* (1) the spec, the `rho_abi` extensions, `[host]`, a
   conformance test over today's artifacts; (2) core extracted into
   `@play-rho/core`, static output byte-identical; (3) core.builtins in
   rho, `std = false` proven; (4) `--lib` dynamic artifacts, `abi.json`,
   the loader, plain-JS loading; (5) cross-module imports — shared memory
   and table, type IDs, `$` link exports — and `[link] separate`;
   (6) the `no_core` bootstrap module and `std/wasm`.

**Acceptance.** `spec/abi.md` exists with its eight chapters and a
conformance test that (a) loads a static artifact with a hand-written
import object of WASI functions only, (b) loads a dynamic module against a
core instance from plain JavaScript with no rho package on the page, and
(c) refuses a module whose `core` hash differs with a `TypeError` naming
both. core compiles under `wasi = "none"`, and the test proves it. The
runtime bodies leave `emit.ts` for core; the Array/Map/Set/Bytes/string
methods are rho source in core.builtins with the std suite as their
tests; `pnpm test` is green with a project whose `std = false` and whose
code uses arrays, maps and sets. `[host] wasi = "none"` makes `print` a
compile error naming the setting; `"fs"` records the subset in `rho_abi`
and the glue refuses it in a browser by name. The release artifact of a
dynamic library has no name section and, besides its `#[export]` names,
only `$`-prefixed link exports; two builds of one source are
byte-identical. A library's `.d.ts` contains no `rho_*` identifier and
constructs every exported type through `Type.new`.

## 55. The std's packages — what is installed, and why

**Why.** 57 units sit flat in `std/`, 1.73 MB of source, with one install
reason for all of them: a program that needs `csv` ships the sources of
`tex`, `nn` and `webaudio` in the same package; nothing tells a reader what
is basic, what is pure, what needs a host; and std's own files import each
other in a third spelling (`import "text.rho";`, 36 units) that exists
nowhere else. Each unit also carries a `// version:` line that no tool
reads while the package holds the only real version.

**Landed (the packages wave).** The cut and the migration: `@play-rho/std`
ships at the package root — 29 units, the default set with `simd` and the
system services (the `rho_stream` adapter stayed among them as `std/io`;
`binary/io` carries the pure `Bytes` Reader and Writer) — and nine
`@rho-libs` packages hold every other unit in exactly one package
(`web` carries `canvas`, `webaudio` and the moved `serial`; `webgl` and
`webcodecs` are still std units). The manifests and npm metadata name the
catalog's dependencies and nothing else (graphics: std and binary; the
rest: std — pinned by `tools/packages.test.mjs` with the acceptance
projects), the scoped npm spelling (`"@rho-libs/graphics" = { npm =
"^0.1.0" }`) routes imports under the unscoped name, every `// version:`
line is gone (spec/versions.md and spec/style.md carry the law), the
helper census's real duplicates consolidated (`bitLen`/`divmodBig` in
`bigint` for fmt, json and parse; `pow2` and `isFin` in `math`; `hex`'s
digit table under `parse`; `nn`'s `tanh` already routing through
`math.tanh`; ini's byte-range skimmers took their own names), every
harness enumerates packages (the CLI's fmt/lint walk the whole library,
the LSP's dependency units and rename law, claimcheck's unit list,
`copy-std`), and the site splits its `std-sources` chunk per package and
module. **Remains.** The sub-module and file splits (`linalg/{vec,mat,
quat,transform}`, `image/{png,resample,yuv,histogram}`, the big-unit file
splits — another wave; the acceptance's `graphics/linalg/vec` clause turns
on them) and the `webgl`/`webcodecs` placement the catalog's web row
anticipated.

**Change.**
1. *One package = one install reason* — a dependency footprint, a release
   cadence and a host requirement. Two packages are the toolchain's:
   `@play-rho/core` (the runtime and the builtins, item 52; its version is
   the toolchain's) and `@play-rho/std` (default, implicit, pure — plus its
   one host-facing area, the system services every supported host supplies:
   `clock`, `log`, `securerandom`, `bench` and `io/host`). Everything else
   lives under `@rho-libs/*`, released with the toolchain at the same
   version but installed on its own; community packages join the scope with
   their own versions.
2. *Naming law.* A single-module package takes its module's name
   (`@rho-libs/crypto`, `decimal`, `csv`, `ini`, `xml`, `nn`); a
   multi-module package takes its need's name (`collections`, `binary`,
   `graphics`, `audio`, `web`). No `std-` prefixes: the dependency key in
   `rho.toml` is the import prefix, the module's own name is already the
   last path segment, and an alias at the import settles any clash. A
   module's version is its package's `[package] version`; sources carry no
   version lines — the codemod deletes the 57 `// version:` lines, nothing
   reads them, and no lint is added.
3. *The catalog* (lines are today's):

   | Package | Modules | Lines | Depends on |
   | --- | --- | --- | --- |
   | `@play-rho/std` | text, case, unicode, fmt, parse, math, bits, bytesio, hex, base64, hash, sort, iter, arrays, json, bigint, checked, random, time, regex, test, props, simd, clock, log, securerandom, bench, io/host | 21.2k | core |
   | `@rho-libs/collections` | omap, deque, pqueue, bitset, lru | 2.5k | std |
   | `@rho-libs/binary` | io (the pure `Bytes` Reader and Writer), codec, inflate | 4.0k | std |
   | `@rho-libs/crypto` | crypto | 0.7k | std |
   | `@rho-libs/decimal` | decimal | 1.2k | std |
   | `@rho-libs/csv` | csv | 0.7k | std |
   | `@rho-libs/ini` | ini | 1.0k | std |
   | `@rho-libs/xml` | xml | 0.7k | std |
   | `@rho-libs/graphics` | image, geom, linalg (sub-modules vec, mat, quat, transform), color, font, svg, design, hyphen, tex, pdf | 15.0k | std, binary (inflate) |
   | `@rho-libs/audio` | audio, dsp, wav, video | 2.2k | std |
   | `@rho-libs/web` | canvas, webaudio, then item 35's webgl, webcodecs, serial | 0.7k+ | std |
   | `@rho-libs/nn` | nn | 1.6k | std |

   The graph is a DAG: everything depends on std, graphics also on binary.
   `simd` stays in std — the language's acceleration primitive, which every
   accelerated package needs; without the feature its calls are E0213 and
   the capability page (item 34) says so. `io` splits: the pure reader and
   writer go to `binary`, the `rho_stream` adapter stays among std's system
   services, so `codec` no longer drags a host dependency. Split-out
   triggers rather than packages, for later: `crypto` when its security
   review cadence diverges; `tex` and `pdf` into a documents package when
   they grow.
4. *Inside the big modules.* `linalg` and `image` become sub-module
   directories (`linalg/{vec,mat,quat,transform}`,
   `image/{png,resample,yuv,histogram}`); `json`, `text`, `geom`,
   `inflate`, `regex`, `nn`, `iter`, `svg` split into files. The real
   duplicates among the 72 measured same-name groups consolidate: the
   bignum helpers `pow2`/`bigDivmod`/`bigBitLen` → `bigint` (fmt, json and
   parse import them); `digitVal` → `hex`; `isFin` and `tanh` → `math`;
   `trimStart`/`trimEnd` → `text` (ini imports them).
5. *The site* splits its 1.7 MB `std-sources` chunk per package and module;
   the playground's std layer, the LSP's `dependencyUnits`, claimcheck's
   unit list and `copy-std` enumerate packages.
6. *Phases.* (a) The two toolchain packages and the package-root candidate
   of item 51. (b) The nine `@rho-libs` packages cut out of `std/` with
   their manifests and the import migration. (c) The sub-module and file
   splits and the helper consolidation. (d) The site chunks.

**Acceptance.** Every unit is in exactly one package of the catalog;
`pnpm test` is green with a project that depends on nothing but std and
uses arrays, maps, `clock` and `log`; a project depending on
`@rho-libs/graphics` installs std and binary and nothing else; no source
under any package carries a `// version:` line; `import "text";` resolves
from every module directory of the std package; `graphics/linalg/vec`
imports as its own module; the site loads `std-sources` per package.

## Backlog — after 0.1.0

- A migration tool (`rho codemod`) for the breaking changes that come
  after a release; until then a release may simply break.
- A standalone executable (`node --experimental-sea-config`).
- Versioned docs and embeddable playground cards.
- A WIT / component-model layer over `rho_abi`; WASI preview2 as a packaging
  target (`rho build --component`, item 52 C).
- Multiple hosts, backends and architectures: `[host]` grows named targets
  (`[host.browser]`, `[host.node]`, `[host.wasmtime]`), then backends beyond
  wasm and CPU architectures (`[target] arch = …`), each selecting its
  extern set and its glue; the ABI specification stays the contract every
  backend implements.

## Examined and kept — do not reopen without new evidence

- `char` is a Unicode scalar compared and printed by code point.
- `string.len()` counts bytes (Rust's law); `charsCount()` counts scalars.
- `charAt(i)` decodes from the start; an indexed form is a roadmap item, not
  a defect.
- `as` from float to int saturates and from int to float rounds — the wasm
  law, documented.
- Tuples are immutable.
- Map and Set iteration order is unspecified across toolchain versions and
  deterministic within one; `for`, `keys()` and `values()` agree; `std/omap`
  is the ordered map.
- Compile speed is not a problem: a program importing image, geom, svg and
  font type-checks in 100–170 ms including Node start-up.

## Order — what is left

```
In flight
  51 packages/modules/units + #[export] (mods51a)

Then
  55 the packages (after 51) ──► 52 ABI (phases 1–3 after 51, 4–6 after 55)
  35 webgl, webcodecs, serial      20 the rest of the levers
```
