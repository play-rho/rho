# rho roadmap

> **Status.** This chapter states the working direction, the capability order
> the work grows along, what has landed, what remains open, and which decisions
> stay with the project owner. Everything described as landed is compiled and run by the
> test suite; [docs/status.md](../docs/status.md) is the complete, tested list,
> and `docs/release-gates.md` defines what must pass before a release is called
> production-ready. No dates and no ratios live here — the committed measurement
> record (`lab/results/baseline.json`, the website's `/bench` page) owns them.

## 1. The aim

rho is a general-purpose, statically typed, WebAssembly-first language built
around deterministic behavior and performance. The first stage makes
JavaScript/TypeScript libraries excellent on the web and painless on Node:
write a library in rho, publish it to npm, and call it from JS/TS without
knowing rho exists. The same source and compiler serve wasmtime, CLI programs
and other component/WASI hosts through their own artifacts, and file, image,
data-format and protocol workloads are in scope as libraries grow. Native
backends remain an open direction — possibly inside rho, possibly as a separate
`rho-native` project; nothing here rules them out or promises them.
`spec/charter.md` states the principles; the stages below map to them. The §5
scenarios are acceptance targets, not a closed feature filter: a real workload
may add a capability without a pre-existing scenario.

## 2. Working rules

Every item of work, landed or planned, holds to these rules:

1. **General capabilities only.** Nothing exists to serve one demo. A demo may
   only use what is already general; if it needs something special, that
   something becomes a general capability first.
2. **A feature is done when a test compiles and runs it.** Claims about the
   language and the library are backed by the suites, never by prose.
3. **Pay for what you use.** Unused code disappears at three layers: inside the
   wasm module, across library units, and in the generated JavaScript glue.
4. **Typed in both directions.** Every value that crosses between rho and
   JavaScript has a defined mapping and a generated TypeScript type.
5. **Results are checkable.** Numeric kernels are held to bit-identical results
   against a reference implementation (Rust compiled by LLVM today).
6. **The compiler package stays free of Node-only APIs** (`fs`, `path`,
   `child_process`), so it bundles for the browser; tools that need Node live in
   the CLI or a separate package.
7. **Numbers are measurements with date and method.** No performance or size
   claim enters the documentation without a measurement behind it, and the
   committed record is the only place ratios are quoted.

## 3. Where rho stands

The language core is landed and tested: structs, enums with payloads, generics,
traits and operator overloading, `dyn Trait`, closures with function types,
exhaustive `match` (or-patterns, guards, struct/range patterns), `Option`/
`Result` with `?` and their method surface, `Array`/`Map`/`Set`/`Bytes`/`weak`,
reference counting inserted and verified by an IR pass with a leak check,
multi-file imports, value structs, fixed-size arrays, slices, `if let`/`while
let`, `loop` with divergence typing, top-level constants, the `Show` printing
trait, struct update, `mut self` methods, and a formatter, language server and
playground.

A compiled module is a library, not only a program: any top-level `pub fn`
exports with parameters and a result; a build with no entry point ships only what
the exports reach (`rho build --lib`); declared externs (`extern "ns" fn ...;`)
call host functions grouped by namespace; the `rho_abi` section and the standard
`name` section ride every module; and the generated glue and declarations
(`rho build --web`, `--dts`, the vite plugin) give a TypeScript project typed
access to the exports, with every argument validated before anything crosses.
Scalars, strings, `Bytes`, the typed scalar arrays (by copy or, under
`[web.views]`, as zero-copy views), structs, enums, `Option` and `Result` all
cross; `i64` is exact as `bigint` end to end; `rho.oom` is opt-in, so a module
that neither prints nor reads instantiates with an empty import object and runs
on plain `wasmtime run`. Every checked runtime failure fills a trap record that
names its rho source location, and builds are byte-reproducible.

The standard library is an ordinary package a program declares in its
`rho.toml` and installs with npm — nothing resolves it implicitly — covering
serialization (JSON, TOML, Base64, hex), text
and case mapping with exact float parsing, formatting with the `Show`
trait, mathematics with stated ulp bounds, bit streams and byte I/O, hashing and
checksums, deterministic and host randomness, time and a host clock, arrays,
sorting, search, `iter` free functions, `omap`, checked and
saturating arithmetic, `bigint`, the complex value structs, regular expressions, property-based testing,
test assertions and benchmarking, the atomics and data-parallel tiers, secure
randomness, logging, memory statistics, the library trap entry and the
system-service units
(`env`, `fs`, `stream`, `net`, `process`, `clock` under the WASI tier gate) —
44 units shipped in `@play-rho/std`, each independent,
versioned, and contributing nothing to a program that does not import it.
The units a program installs on demand live in the `@rho-libs` packages: the
ordered containers (`deque`, `pqueue`, `bitset`, `lru`), the byte-level kit
(cursors, the wire codec, the recorded-host protocol kit, DEFLATE/GZIP),
crypto, the money decimal, CSV, INI,
XML, the image and geometry kit (PNG/PPM, the 2D geometry, the 3D linear
algebra, color, fonts, the SVG subset, the design compositor, hyphenation,
the TeX typesetting kernel, the PDF writer), the audio and video kit (DSP,
WAVE, y4m), the neural-network kit, and the host web surfaces (canvas,
WebAudio, serial, MIDI, WebGL, WebCodecs, WebGPU); `docs/ecosystem.md` names each
package's units.

Performance is tracked against a committed record of four kernels (Mandelbrot,
FIR, luma reduce, FNV-1a), each written three times in rho, Rust and JavaScript
over the same algorithm and input generation. On that record every kernel is
within the 1.5x-of-Rust law on V8 — scalar loops at parity, element-access
kernels past it — judged automatically by the release gate's perf record.
Element access lowers to inlined bounds-checked loads, a pass coalesces
temporaries, small callees inline, loop analyses hoist and elide bounds checks,
and proven copy/fill loops lower to `memory.copy`/`memory.fill`.

## 4. The capability stages

The stages are ordered by dependency: each depends only on the stages before it.
Each subsection states what has landed — everything named below is compiled and
run by the test suite. This roadmap keeps only what has landed: the open work
lives in [`todo.md`](../todo.md), the working plan each stage points at instead
of carrying its own remaining list. The stage that finishes is validated by a
scenario in section 5 that uses only what that stage shipped.

### Stage 1 — Modules a host can call

Landed: exported `pub fn`s with the full boundary set; library builds with no
entry point, no `_start` and no WASI imports; the WASI command form unchanged;
typed, namespaced externs bound by `rho run --extern`, with the optional form
(`extern "ns" optional fn ...;`) a module runs without when the host does not
provide the function; the opt-in OOM hook with
the trap-record default; the instance contract after a trap, pinned per trap
class; independent instances; synchronous instantiation; build-time memory
configuration; the build identity in the module metadata beside the ABI and
compiler versions; the `name` and `rho_abi` sections; and start-up tracking
per engine in the lab record (`docs/engine-matrix.md` names the exercised
engines; `lab/results/` carries the walls). What remains open here is
[`todo.md`](../todo.md)'s.

### Stage 2 — Typed two-way interop

Landed: the value mapping (scalars, `i64` as exact `bigint`, strings with the
replace-or-reject law, `Bytes` and every typed scalar array by copy or as
zero-copy views with growth-detach and release laws, structs as plain objects,
enums as variant names or tagged objects, `Option` as `T | null`, `Result` as
the Ok value or a thrown typed error carrying the payload); tuples as the
anonymous positional struct of the type pool, and the heap-element collections
(`Array[string]`, struct arrays, map and set entries) crossing as deep,
element-by-element copies under one copy-and-validation law (`spec/abi.md`
chapter 5); boundary validation
that raises a `TypeError` naming the parameter and never lets a rejected call
cross; generated `.d.ts` and glue that refuse an ABI mismatch; a cyclic composite in
an export signature refused at compile time (E0236/E0237) instead of walking
to overflow; free-function
externs with the borrow/alloc law; the `.rho`-import vite plugin; a JS function
supplied through a scalar extern driving a rho call mid-call (JS into rho);
handles — values that must not be copied crossing as held pointers the host
releases (`Symbol.dispose`, `impl Drop` as the module side, chapter 5's handle
kind); closures crossing out through the fn kind's funcref-table invoke sets;
`#[export]` host classes — exported structs with methods and constructors under
an extern namespace (chapter 7's export naming); a thrown JavaScript exception
becoming a `Result` under `?` through the throws extern's wrap families; a rho
function as an event listener; one typed error type (`RhoError`) carrying the
rho source location in every host; the worker export (`#[export(worker)]`) —
a long-running export answering a `Promise` from a worker instance of the same
module; and declaration polish — doc comments carrying into the generated
`.d.ts` and default export parameters, the dynamic JavaScript value type
(documented as a build feature in `docs/capabilities.md`), and
TypeScript-to-rho extern generation (`rho externs from`). What remains open
here is [`todo.md`](../todo.md)'s.

### Stage 3 — Tree-shaking

Landed: exports root the dead-code walk; runtime helpers appear only on demand
(no formatter without printing, no float code without floats); library units
compile independently, an unused unit adding no code bytes; dependencies
contribute only what is used, through reachability and `rho package`; size
budgets fail the build in CI; byte-identical recompiles; the feature tiers a
build trades size for capability with (`rho.toml`'s `[build].features` list;
a gated unit such as `std/atomic` compiles to nothing when the build omits
the tier); the size report with the chain of reasons an item was kept
(`rho build --report=why:<symbol>` — a kept function's keep chain, a
tree-shaken one, or a data block through its roots; the playground's Module
panel breaks module bytes down by section); several entry points per project
sharing one runtime module (each entry staged at its own 64 KiB window over
one core instance — `spec/abi.md` chapters 6 and 9 carry the law); the
optional offline
`wasm-opt` post-processing (`rho build --wasm-opt[=1|2|3]`, `[build]
wasm-opt = true`) when a local Binaryen resolves — never required, never in
the browser compiler, a failed pass shipping nothing, and the lab record
reading run-speed parity through rho's own pipeline (`lab/notes/wasmopt.md`).
What remains open here — the remaining size, glue and reachability work — is
[`todo.md`](../todo.md)'s.

### Stage 4 — Code generation and performance

Target: element-access kernels within 1.5x of Rust on V8 (met on the committed
record; the record's absolute walls carry a load note and a quiet re-take is
owed), scalar parity kept.

Landed: inline element access; the temp-local coalescing pass; budgeted inlining
with order-stable output; loop-invariant hoisting, strength reduction, counting
and interval bounds-check elimination (slice receivers included), induction
recognition, 2x unrolling and
LCG recognition; `getUnchecked`/`setUnchecked` plus the compiler's
provably-in-bounds renames; bulk-memory copy and fill; the thirteen
single-instruction float methods, bit reinterpretation, the NaN laws and
constant-division lowering; multiply-high constant division, zero-extension
folding and byte-store mask elision; const-at-use inlining (a write-once
const temp's bytes emit at its single reader's operand position — no
`local.set`/`local.get` round-trip; the stack-free twin of the pair fold,
so the reader may sit any distance away and nothing crosses control flow);
`debug_assert` gating and the debug builds' integer-overflow traps (a
source-level `+`, `-`, `*` on i32/i64 traps with a located record; release stays
byte-identical); the compile-time budget with byte-identical output;
element-wise loop vectorization over the BASELINE simd tier — a counting loop
whose bound is a receiver's length (an `Array`, `Bytes` or byte-packed
`Array[byte]`, or a slice view's own length word) and whose body is pure
element-wise computation — same-index maps over the numeric arrays and the
byte carriers, the lane-exact float chains and rounding family, the
exact-order reductions (`total += a[i]` and its `-=`/`*=`/min/max spellings,
the lanes chained onto the accumulator in the scalar order) — rewrites into a
4-wide (or 2-wide, or 16-byte) windowed main loop plus the original scalar
body as the tail, refusing every widening that would trap earlier, change
overflow behavior, drop an element's ownership or reorder observable effects,
and `rho build --vectorize-report` prints one line per candidate loop: the
vectorized ones with width, lane family and shape, the scalar ones with the
reason (the firing law, the trap-parity argument and the committed A/B live
in `lab/notes/vec.md`; the off-tier build is untouched, byte for byte); loop
unswitching; the optimization levels with
defined semantics (`rho build --opt speed|size|none`, observable results
identical at every level). The open remainder — further code-generation and
optimization work as real workloads demand it — is
[`todo.md`](../todo.md)'s.

### Stage 5 — Language features for demanding code

Landed: the cast table total over the numeric types; `std/math` with stated ulp
bounds; the bit intrinsics (`rotl`/`rotr`/`clz`/`ctz`/`popcount`/`byteswap`) and
the unsigned word types `u16`/`u32`/`u64` and the narrow `i8`/`i16` with their
wrap, shift and conversion laws (the unsigned reading is
the `/ % >> < <= > >=` operators on `u32`/`u64`, and `x.ult(y)` is a pointed
error naming them),
`std/bits` readers/writers and `bytesio`'s endian loads/stores; `checked_*`
methods answering `Option` and `std/checked`'s wrapping/saturating families;
exact float remainder, min/max with the NaN law, floor/ceil/trunc/nearest,
abs/copysign, sqrt, classification; `\u` escapes; strings from bytes
(validating and lossy); the text library with full UTF-8 validation; located
runtime failures; assertions; stack safety with a configurable depth limit; the
enum variant tag packed into the wrapper's type word (every
`Option`/`Result`-style heap wrapper is 16 bytes, with the 16-bit type-id
budget enforced); and the control-flow conveniences (`for` with index, labeled
break/continue); and the lazy iterator view — `std/iter`'s `Lazy[T, U]`
pipelines composing map/filter/take over the eager free functions. The
data-layout trio landed whole: inline enums
(`Option`/`Result` over scalars and small enums without heap allocation),
packed structs matching a file, wire or GPU format exactly, and slices that
return over a parameter (`spec/reference/types.md` carries each law). The
abstraction batch landed too: the attribute system alongside doc comments
(`#[export]` and its worker and rename marks, `#[real_time]`, `#[requires]`,
`#[cfg(...)]` feature gates), compile-time evaluation for build-time lookup
tables (`const NAME: T = comptime f(args);`, `spec/reference/modules.md`),
associated types and constants the impls bind, const generic arguments, and
the synthesized impls a user impl overrides — `Eq` and `Cmp` on demand for
members that carry the law, the structural hashing walks that key the tables,
`Clone`, the `Show` printing, `ToJson`/`FromJson` — plus the panic hook
(`setPanicHook`, `spec/reference/builtins.md`) for logging and error context
on the way up. What remains open — further type-system and layout
conveniences as real programs need them — is [`todo.md`](../todo.md)'s.

### Stage 6 — The standard library

Landed: the serialization, text, formatting, mathematics, hashing, randomness,
time, collections, testing and codec units listed in section 3, each with its
drivers, documented determinism rule, gallery examples, a semantic version and
a probe apiece in the claimcheck record. The threads-tier and host-service
units landed with them: `std/atomic` (the shared region's typed words),
`std/parallel` (the data-parallel lanes over the shared region, the bounded
SPSC ring among them), `std/future` (the async face's future kind),
`std/securerandom` (the host's randomness),
`std/log` (levels and the pluggable logger), `std/memory` (the statistics),
`std/net`, `std/env`, `std/fs`, `std/stream`, `std/process` and `std/clock`
under the WASI tier gate (`docs/capabilities.md` is the generated matrix the
test pins). The `@rho-libs` packages hold the units a program installs on
demand (`docs/ecosystem.md` names each package). File/data formats and
platform libraries are added incrementally as separate library items when
started; each new unit or format is tracked in [`todo.md`](../todo.md) at that
point, never as a closed format list in advance.

### Stage 7 — Real-time, threads and SIMD

Landed: the real-time law — `#[real_time]` marks a function whose body, and
everything it calls, allocates nothing and grows nothing; the checker proves
the contract or refuses it before the program runs
(`spec/reference/realtime.md`); the threads tier — a build declaring
`[build].features = ["threads"]` gets an imported shared memory with the
shared region reserved below the heap, the atomic operations as public
core builtins callable bare in any source behind the build's `threads`
feature alone (E0300 at the refused call sites, the SIMD tier's voice;
`std/atomic`'s typed operations the documented wrapper over them), each
one wasm atomic instruction over raw i32/i64 words at raw addresses,
sequentially consistent — the proposal's whole ordering
(`spec/reference/atomics.md`) — with the memory statistics' readers
public builtins the same way (`std/memory` the wrapper), the law that
reference-counted heap values
never cross a thread, `#[cfg(threads)]` gating the unit code with the off
build byte-identical, and `std/parallel`'s data-parallel lanes over the
shared region — the deterministic split, the chunk handshake, the fold in
worker-id order, and the bounded SPSC ring — whose results are a pure
function of the input; the SIMD tier as the default surface — `std/simd`'s
fixed-width families (`f32x4`, `i32x4`, `f64x2`, `i64x2`, `i16x8`, `i8x16`):
the lanes, the compares, `bitselect`, the convert/trunc_sat/rounding
families, the extended loads, the dot product — switchable off
(`features = []`, the call sites refusing by name with E0300); the
exception-handling tier behind the panic mode (`[build] panic = "unwind"`:
the trap tag, the `try_table` landing pads, `defer`/`Drop` running on the
trap and exit paths; the default stays abort); and the engine matrix —
`docs/engine-matrix.md`'s measured grid of per-engine floors and probes,
every host gating a recorded tier with `WebAssembly.validate` and refusing
by name. What remains open — further SIMD breadth, additional wasm tiers as their
engine floors justify them, and engine-matrix coverage — is
[`todo.md`](../todo.md)'s.

### Stage 8 — A platform library per scenario

Each subsection is a general library plus typed bindings to the host API, tested
on recorded data. The host owns the device — the canvas, the audio graph, the
decoder, the port; rho owns the computation and the bytes. The landed
beginnings: the graphics and media libraries (`@rho-libs/graphics` — PNG/PPM
images and the RGBA toolkit, the 2D geometry, the 3D linear algebra, color,
fonts, the SVG subset, the design compositor, hyphenation, the TeX typesetting
kernel, the PDF writer; `@rho-libs/audio` — the DSP primitives, the host audio
graph surface, WAVE and y4m) and the host bindings of `@rho-libs/web` — canvas
2D (the `rho_canvas` extern group: the offscreen surface, ImageData in and out
as `Bytes`, the deterministic software canvas `rho run` carries by default,
`impl Drop` closing the host surface), WebAudio, the serial port, the
recorded MIDI device session (the `rho_midi` extern group, the SMF
reader/writer beside it), and the
recorded WebGL, WebCodecs and WebGPU surfaces, each an extern group the host
supplies and a replay contract the drivers pin byte for byte
(`packages/rho-libs/web` is the code; `@play-rho/realhw` runs the same
contract against real hardware); and the recorded-host protocol kit of
`@rho-libs/binary` — the pending-request table and the stream reassembler
with its resync. What remains open — further format and platform libraries
and host APIs as real workloads need them — is [`todo.md`](../todo.md)'s;
each format or host API becomes its own item when started.

### Stage 9 — Toolchain and packaging

Landed: one command producing the wasm, glue, declarations and package skeleton
(`rho build --web`/`--lib`/`--dts`); browser, worker, bundler, Node, WASI command
and bare library targets; plain ES-module consumption without a bundler; the
vite, esbuild and webpack plugins with their end-to-end suites, the Node
register hook; `rho init`/`rho new`
templates; the documentation generator feeding the site's std reference;
the playground (multi-file projects, the library units, the exports panel, the
module-size panel, the download); the language server across files (rename,
references, go-to-definition into dependencies, extern completion, auto-imports,
signature help, quick fixes, semantic highlighting, inlay hints) with its
degrade laws and the debug-adapter adapter; the build cache over the project
compile (the same cache law the run path shares); the watch mode
(`rho watch`, recompiling on every save, `--run` re-running the program);
the API stability tool (`rho api diff`, classifying every public-surface
change against `spec/versions.md`); the ABI spelling tool (`rho abi`);
the publish
shape — exports maps, the pack gate packing and auditing the public packages
(`tools/publish.test.mjs` owns the list), tarball-install and two-library
strict-tsc proofs; the standalone npm library package as the lib build's
default (`docs/hosts.md`), the shared/dynamic shape and its published core
runtime behind `rho build --lib --shared` (`@play-rho/runtime`); library
scaffolding (`rho init --lib`); and the isolated-consumer and library-publish
gates (`tools/isolated-consumer.test.mjs`, `tools/library-publish.test.mjs`,
`docs/release-gates.md`'s Runbook 4). What remains open — npm publication
itself, the real registry act (the owner's word, section 8) — is
[`todo.md`](../todo.md)'s working list.

### Stage 10 — Developer experience

Landed: the kernel suite (mandel, fir, luma, fnv in three implementations with
agreeing checksums); `pnpm bench`
recording V8 and wasmtime with method and
machine; memory-growth tracking per kernel; the linear-memory audit harness in
`lab/mem` (page-exact probes through the real pipeline); the name section for
profilers; the Chrome contract suite running the production glue in headless
Chrome plus the opt-in Safari and Firefox legs; source maps —
`rho build --sourcemap[=embedded|external]`, the `.wasm.map` side file or the
embedded data URL, the browsers' DevTools reading the `.rho` sources for
breakpoints and stack lines (`spec/abi.md`'s source-maps chapter carries the
law); the allocation log (`[build] alloc-log`, implied by the debug build)
beside the debug backtraces;
the bilingual migration guide with runnable cards on the site. What remains
open — further engine coverage, debugging and profiling guides, and library
experience budgets — is [`todo.md`](../todo.md)'s.

### Stage 11 — Documentation, stability, release

Landed: the tested works/does-not-exist list
(`docs/status.md`) and the safety contract on the site's spec page;
`docs/release-gates.md` with its runner and
lockstep test; `spec/versions.md` with the package semver rules, the ABI format
version law and deprecation rules; soak tests ending at zero live objects;
boundary fuzzing and the seeded compiler fuzz (grammar generation, mutation,
stress, multi-file projects, the formatter invariants); reproducible builds;
the compiler's zero runtime dependencies
with every dependency named in the changelog; the engine matrix as a
published, CI-tested grid of measured support (`docs/engine-matrix.md`,
`tools/enginematrix.test.mjs`); the boundary security review, done and its
findings closed (`spec/internals/security-review.md` — every probe run through the real
pipeline, every fix and every accepted risk pinned in the default suite); and
the security-report policy (`SECURITY.md`). What remains open — interop
adoption outside the repository (a release-gate record, currently zero; the
only lever is publishing, which is the owner's), the cleanup pass, and
doc/plan drift — is [`todo.md`](../todo.md)'s, and the owner's own steps stay
in section 8.

## 5. Validation scenarios

These are acceptance targets, not a closed filter: each scenario is a
TypeScript project using only what its stage shipped, through the same public
interop path as any user, and runs in CI for correctness against golden results
and its performance budget. New workloads (for example file or image conversion
libraries) add their own scenarios and budgets as they are built.

| Validates | Scenario | Budget |
| --- | --- | --- |
| Stages 1–2 | A canvas filter driven from TypeScript with zero-copy buffers | A 1080p filter inside one 60 fps frame |
| Stage 3 | The kernel suite re-run on the scenario projects | The stage 4 ratios |
| Stage 5 | A synthesizer and effect rack as an AudioWorklet, with automation and an analyser | Zero overruns in a minute of callbacks |
| Stage 5 | A tiled filter on a worker pool | Near-linear speed-up |
| Stage 6 | A WebCodecs pipeline: decode, process, encode, in a worker | Target frame rate at 1080p and 4K |
| Stage 6 | A CPU particle simulation feeding a WebGPU renderer | Stable frame rate at a stated particle count |
| Stage 6 | A protocol decoder for a real device over Web Serial | Correct decoding of a recorded session |
| Stages 7–8 | Debugging, profiling and a week-long soak of the above | The release gates |

## 6. Current priorities, not permanent limits

The following are working choices for the current toolchain, not a closed list
of what rho may become:

- Memory is deterministic reference counting by default; a garbage collector is
  not mandatory and exists only as an opt-in build flag. Garbage-collected wasm
  objects and JS objects as rho heap types are not current design choices.
- rho is a language for libraries and programs, not a UI framework; the DOM and
  UI stay with the host language. It does not embed a JavaScript runtime inside
  a wasm module.
- Native backends are an open direction — possibly in rho, possibly as a
  separate `rho-native` project — with no decision or date today.
- File and data format decoders, image/media processing, protocol codecs, text
  shaping and GPU-adjacent computation are all in scope where a real library or
  tool needs them. Formats are added incrementally as separate library items;
  a host API is used where it helps, and a pure-rho implementation where it is
  the better library. Nothing here is excluded by principle.

## 7. Open product decisions

These are the project owner's calls. The preference shown is the standing
proposal. Decisions already settled by shipped work are not listed: `i64`
crosses as `bigint` (measured: the straight-through boundary adds no conversion,
a number default pays one per call and loses exactness above 2^53); user types
print through one `Show` trait returning `string`; small structs are inline
value types; slices are move-based views over the existing move rules; an
unchecked access out of range is undefined inside the sandbox; the boundary
format is rho's own thin ABI, shipped and versioned (`rho_abi`,
`spec/abi.md`); `Option`/`Result` keep the fixed boundary law; overflow wraps
by default with the explicit forms and the debug builds' traps; threads forbid
counted values across threads and place heaps in disjoint regions
(`spec/reference/atomics.md`); closures cross out through funcref invoke sets
and instances through held-pointer handles (`spec/abi.md` chapter 5); the
cycle answer is discipline and tooling with the opt-in collector; Binaryen is
the optional offline step; SIMD is the direct mapping with `std/simd` on top;
source maps are the debug format (`spec/abi.md`'s chapter, DWARF's openness
being `todo.md`'s); and the supported-engine minimums are section 8's call,
the matrix legs having been measured.

| Question | Options | Standing proposal |
| --- | --- | --- |
| Native backends | inside rho; a separate `rho-native` line; later or not at all | Open and undecided: do not rule native out and do not promise it |
| Self-hosting | before, after, or in parallel with the stages above | A long-term option, not a current goal: re-evaluated when it is a clear win (`spec/charter.md`); no stage depends on it |

## 8. The owner's release steps

The release path itself — the runnable gates, the readiness records and the
publishing steps — lives in `docs/release-gates.md`. The owner's calls it names:
what publishes and when (public toolchain packages and third-party rho
libraries), the VS Code Marketplace publication, the supported-engine minimums,
the support window for old versions, and the decision to declare a 1.0 line
(none is planned today; see `spec/versions.md`'s open decisions).
