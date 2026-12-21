# rho roadmap

> **Status.** This chapter states what rho is for, the capability order the work
> grows along, what has landed, what remains open, and which decisions stay with
> the project owner. Everything described as landed is compiled and run by the
> test suite; [docs/status.md](../docs/status.md) is the complete, tested list,
> and `docs/release-gates.md` defines what must pass before a release is called
> production-ready. No dates and no ratios live here — the committed measurement
> record (`lab/results/baseline.json`, the website's `/bench` page) owns them.

## 1. The aim

rho ships production libraries for compute-intensive browser work — Canvas,
WebGL/WebGPU, Web Audio, WebCodecs video, Web Serial/USB, and the workers that run
them — callable from TypeScript, tree-shakable end to end, and fast enough that
moving a kernel from JavaScript to rho is a win. The positioning charter
(`spec/charter.md`) states what rho is and is not: every stage below maps to one
of its pillars or is marked out (`spec/1.0-target.md`'s stage table), and a
feature enters only when a §5 scenario needs it.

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

The standard library covers serialization (JSON, CSV, INI, Base64, hex),
text and case mapping with exact float parsing, formatting with the `Show`
trait, mathematics with stated ulp bounds, bit streams and byte I/O, hashing and
checksums, deterministic randomness, time and a host clock, arrays, sorting,
search, `iter` free functions, `deque`, `pqueue`, `omap`, `bitset`, checked and
saturating arithmetic, `bigint`, regular expressions, property-based testing,
test assertions and benchmarking, DEFLATE/zlib/gzip, PNG and PPM images, WAVE
audio and y4m video, plus graphics, media and document units (`geom`, `svg`,
`color`, `image`, `font`, `tex`, `pdf`, `design`, `hyphen`, `nn`, `simd`,
`audio`, `dsp`). Each unit is independent,
versioned, and contributes nothing to a program that does not import it.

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
Each subsection states what has landed and what remains. The stage that finishes
is validated by a scenario in section 5 that uses only what that stage shipped.

### Stage 1 — Modules a host can call

Landed: exported `pub fn`s with the full boundary set; library builds with no
entry point, no `_start` and no WASI imports; the WASI command form unchanged;
typed, namespaced externs bound by `rho run --extern`; the opt-in OOM hook with
the trap-record default; the instance contract after a trap, pinned per trap
class; independent instances; synchronous instantiation; build-time memory
configuration; the `name` and `rho_abi` sections.

Remaining:

- An optional import with a rho fallback: a declared extern a module can run
  without when the host does not provide it.
- A build identifier in the module metadata, so two builds of the same source
  are distinguishable next to the ABI and compiler versions.
- Start-up tracking completed: compile, instantiate and first-call time recorded
  per engine (recorded on V8 and wasmtime today; the JavaScriptCore walls are in
  the lab notes without a start-up split; SpiderMonkey is not installed on the
  development machine).

### Stage 2 — Typed two-way interop

Landed: the value mapping (scalars, `i64` as exact `bigint`, strings with the
replace-or-reject law, `Bytes` and every typed scalar array by copy or as
zero-copy views with growth-detach and release laws, structs as plain objects,
enums as variant names or tagged objects, `Option` as `T | null`, `Result` as
the Ok value or a thrown typed error carrying the payload); boundary validation
that raises a `TypeError` naming the parameter and never lets a rejected call
cross; generated `.d.ts` and glue that refuse an ABI mismatch; a cyclic composite in
an export signature refused at compile time (E0201/E0202) instead of walking
to overflow; free-function
externs with the borrow/alloc law; the `.rho`-import vite plugin; a JS function
supplied through a scalar extern driving a rho call mid-call (JS into rho).

Remaining, in dependency order:

- **Tuples at the boundary** — a fixed-length array mapping, the one composite
  kind that does not cross yet.
- **Collections of heap elements** — `Array[string]`, maps and sets have no
  element-by-element mapping yet: their elements are heap objects the copy has
  to walk and convert, a layer the buffer kinds do not need.
- **Handles** — a value that must not be copied (a large buffer, stateful
  object, closure or trait object) crossing as a handle: a JavaScript object
  wrapping the pointer, with methods, an explicit release, `Symbol.dispose`, and
  a `FinalizationRegistry` fallback. This needs method dispatch across the
  boundary (impl methods are not exported yet), a lifetime law for a pointer a
  host holds past one call, and use-after-release detection. The glue's
  view-release machinery is the precedent.
- **Closures crossing out** — a rho closure handed to JavaScript and callable
  there, its captured environment alive until released. The boundary has no
  fn-value kind yet (fn-typed parameters are refused with the honest diagnostic);
  the design needs the kind, an invoke path through the closure's table slot, a
  module-side registration table, and a re-entrancy law for calls that go out to
  JavaScript and back in. Host-driven callbacks (JavaScript into rho through a
  scalar extern) work today and are pinned end to end.
- **Opaque JavaScript references inside rho** — a type for an event target, an
  `AudioNode`, a canvas: stored in rho's own data structures, used through
  declared members, without garbage-collected wasm objects.
- **Richer declared externs** — methods, constructors, getters, setters and
  static members, with `this` and overload rules (free functions land today).
- **JavaScript exceptions as values** — a thrown exception becoming a `Result`
  under `?`, with a trap mode available.
- **Dynamic values, property and index access, iteration** — the untyped
  JavaScript value type for code with no declaration; reading, writing,
  constructing and type-testing host objects; JavaScript iterables under rho's
  `for` and rho values exposed as JavaScript iterables.
- **Asynchronous calls** — a Promise-returning extern consumed in a callback
  form that works everywhere and, where JavaScript Promise Integration exists,
  in direct await-style code; one rho source lowering to whichever the target
  supports.
- **Console and errors from callbacks, string cost** — structured logging to the
  console, uncaught-problem reporting, the ASCII fast path and cached encoders.
- **Declaration polish** — doc comments carrying into `.d.ts`; optional and
  default parameters; an asynchronous worker variant of long-running exports; a
  rho function as an event listener; one typed error type carrying the rho
  source location in every host.
- **TypeScript to rho** — generating typed extern declarations from TypeScript
  declaration files, only for the members a project uses.
- **Real-engine interop legs** — the mapping table's round-trip tests in
  Firefox (no driver; not installed on the development machines) and Safari
  (the opt-in safaridriver leg exists; blocked only by the machine's one-time
  "Allow remote automation" setting).

### Stage 3 — Tree-shaking

Landed: exports root the dead-code walk; runtime helpers appear only on demand
(no formatter without printing, no float code without floats); library units
compile independently, an unused unit adding no code bytes; dependencies
contribute only what is used, through reachability and `rho package`; size
budgets fail the build in CI; byte-identical recompiles; the optional offline
`wasm-opt` post-processing (`rho build --wasm-opt[=1|2|3]`, `[build]
wasm-opt = true`) when a local Binaryen resolves — never required, never in
the browser compiler, a failed pass shipping nothing, and the lab record
reading run-speed parity through rho's own pipeline (`lab/notes/wasmopt.md`).

Remaining:

- String-pool reachability: a dropped function's literals are still emitted; an
  unused import drags its unit's retained literals.
- Per-unit feature switches that trade size for capability.
- Sharing generic code between instantiations with the same layout
  (monomorphization only for used type arguments is landed).
- Clean data: string-pool deduplication, constant folding, and separate code/data
  reporting.
- The size analyzer: size per function, per unit and per data block, with the
  chain of reasons an item was kept (the playground's Module panel breaks module
  bytes down by section today).
- Glue a bundler can shake end to end: one wrapper per export, the wasm fetched
  by the first wrapper used, type-only and constant-only exports shipping no
  runtime code.
- Several entry points per project sharing one runtime module, and inlining a
  small module into the glue as base64 below a configurable size.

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
whose bound is a receiver's length and whose body is pure same-index
element-wise computation over length-proven receivers rewrites into a 4-wide
windowed main loop plus the original scalar body as the tail (the firing law,
the trap-parity argument and the committed A/B live in `lab/notes/vec.md`; the
off-tier build is untouched).

Remaining:

- Loop unswitching.
- Floats: fused multiply-add only where asked for, and the four rounding modes.
- Integers: general shift masking and 64-bit arithmetic tuning.
- Tail calls on engines with the proposal, the rewrite-into-a-loop kept as the
  portable fallback.
- Typed function references for closures and `dyn` dispatch, with a portable
  fallback.
- Closures without allocation: a capture-less closure as a plain function
  reference; vtables shared between instantiations.
- Less reference counting: paired increment/decrement elision and a local-value
  analysis (borrowed receivers landed); the RC balance verifier keeps checking
  every transform.
- Baseline-tier friendliness: explicit function and local-count budgets per
  engine, and time-to-first-result tracked per engine.
- Optimization levels with defined semantics (none, size, speed) and a debug
  build with overflow and bounds checks that a release build omits.

### Stage 5 — Language features for demanding code

Landed: the cast table total over the numeric types; `std/math` with stated ulp
bounds; the bit intrinsics (`rotl`/`rotr`/`clz`/`ctz`/`popcount`/`byteswap`) and
the unsigned views on `i32`/`i64` (`udiv`/`urem`, `shr_u`, and the unsigned
ordering methods `ult`/`ule`/`ugt`/`uge` — one wasm comparison instruction each
— with the three-way `ucmp` under the `Cmp` sign convention; the whole view
family retired when the unsigned word types landed — the unsigned reading is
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
break/continue).

Remaining:

**Numbers**

- Debug builds that trap on integer overflow.
- Bit-field extract/insert intrinsics, if codec work shows the shift-and-mask
  pattern hot.
- The four rounding modes.
- Half-precision and bfloat16 conversion, fixed-point types (the standard
  arbitrary-precision integer is `std/bigint`).

**Buffers and data layout**

- Inline enums: `Option`/`Result` over scalars and small enums without heap
  allocation.
- Packed layout, so a struct matches a file, wire or GPU format exactly.
- The full buffer API: capacity, reserve, resize, truncate, split (in-place
  `set`, `extendFrom` and preallocation are landed).
- Strided views: rows, columns and planes with stride and pitch.
- Pluggable allocators: a bump arena that resets, a fixed-capacity pool, and
  their interaction with reference counting.

**Control flow and abstraction**

- Lazy iterator adaptors — map, filter, zip, enumerate, chunks, windows, fold —
  compiling to plain loops (`std/iter`'s eager free functions and `for` over
  ranges, arrays, sets, bytes and map pairs are landed).
- Overloadable indexing for user types (`Array`/`Bytes` indexing is language
  built-in).
- Conversion traits invoked by a cast.
- Derived implementations: equality, ordering, hashing (so user types work as
  map keys) and cloning (debug printing is the `Show` trait).
- Associated types and constants, and compile-time evaluation for build-time
  lookup tables.
- Trait objects over traits that use `Self` or operators, upcasting, and
  downcasting (boxed `dyn` dispatch over data traits is landed with the
  object-safety boundary enforced).
- Default method bodies and supertraits.

**Strings, errors, modules**

- Constant-time character access (position reads decode from the start today).
- A panic hook for logging, error context on the way up, and backtraces in debug
  builds.
- Named modules and re-exports, so a package presents one front.
- Per-item visibility inside a file (the root-file export law is landed).
- Aliases for qualified paths.
- Conditional compilation by target and engine feature, each with a fallback.
- Attributes alongside doc comments (doc comments feed `rho doc`, the LSP and
  the site today).

### Stage 6 — The standard library

Landed: the serialization, text, formatting, mathematics, hashing, randomness,
time, collections, testing and codec units listed in section 3, each with its
drivers, documented determinism rule, gallery examples, a semantic version and
a probe apiece in the claimcheck record.

Remaining:

- Iterator types in the core unit (structural key support for user types
  landed: tuples, structs, `value struct`s and enums key tables through the
  compiler's synthesized walks; conversions live in `std/parse`, assertions
  in `std/test`, the `Option`/`Result` method surface is in the language).
- A single-producer single-consumer ring buffer (it waits for threads).
- Secure randomness through the host (`std/random` is deterministic seeded only,
  on purpose).
- Logging and diagnostics: levels, a pluggable logger calling into the host, and
  memory statistics (the public leak counter is every host's exit check today).
- Optional codecs: GIF and AIFF (deflate/zlib/gzip, PNG and WAVE are landed) and
  MIDI files; optional CBOR, MessagePack and TOML.

### Stage 7 — Real-time, threads and SIMD

Not landed. This stage is the next major body of work after the boundary and
performance stages, and every row below is open:

- **Real-time**: static checks that a function marked real-time cannot allocate
  or grow memory; buffers, voices and state allocated at initialization;
  documented worst-case times; no blocking and no locks.
- **Threads**: a shared-memory build (with the glue's single-thread fallback);
  atomics at all widths with the orderings documented; the type rule that
  reference-counted values never cross a thread boundary; data-parallel loops
  with results identical to the single-thread run; lock-free queues with a
  waiting mechanism that works where `Atomics.waitAsync` is missing; worker and
  task pools from the glue; cooperative cancellation and time-slicing.
- **SIMD**: lanes beyond the f32x4/i32x4 workhorses; comparisons, shuffles, bit
  select, narrowing and widening, dot product and reductions (`std/simd` wraps
  the landed operations); SIMD versions of the hot platform-library routines,
  each agreeing with its scalar version exactly where the operation is exact;
  relaxed SIMD where an engine has it, with a defined fallback.
- **Platform support**: memory64 evaluated for working sets above 4 GB; the
  engine matrix completed — relaxed SIMD, Promise Integration, memory64 and
  `Atomics.waitAsync` probed per engine, build targets derived from it, and the
  measured grid published (the `/bench` page publishes the exercised engines and
  the required feature surface honestly today; the machine scan so far covers
  V8, JavaScriptCore, wasmtime, WAMR and the WABT interpreter).

### Stage 8 — A platform library per scenario

Each subsection is a general library plus typed bindings to the host API, tested
on recorded data. The host owns the device — the canvas, the audio graph, the
decoder, the port; rho owns the computation and the bytes. The std graphics and
media units (`image`, `geom`, `svg`, `color`, `font`, `audio`, `dsp`, `video`)
are the landed beginnings; none of the host bindings exist yet.

- **Canvas 2D**: pixel buffers as `ImageData` in both directions with a stated
  lifetime rule; workers and offscreen canvases; host decode and encode through
  `createImageBitmap` and the offscreen canvas; the rest of the image library
  (formats beyond gray/RGB/RGBA/palette, YUV to RGB, resampling beyond bilinear,
  blur, morphology, histograms, levels, hue/saturation, OKLab, compositing,
  dithering, anti-aliased shapes); regions and tiles processed in parallel;
  wide-gamut and HDR evaluation.
- **WebGL/WebGPU**: packed buffer layouts matching vertex formats and uniform
  blocks; upload paths through typed-array views and mapped ranges; graphics
  math (vectors, matrices, quaternions, transforms, bounding volumes, SIMD
  variants, half-floats); content generation; CPU-side simulation; culling and
  skinning; the division of labour against compute shaders documented.
- **Web Audio**: generated worklet glue so the author writes only signal code;
  the callback with inputs, outputs and parameters as views; control and state
  over the port; a module that loads in a worklet scope (no WASI imports); the
  DSP library's remainder (FIR/IIR design, STFT, band-limited oscillators,
  compressors, mixers and panning, convolution reverb); voice management;
  offline rendering; main-thread exchange; glitch detection.
- **WebCodecs video**: frames in and out of wasm memory with sizes, strides and
  rotation handled; planar and semi-planar YUV and packed RGB pixel formats;
  correct colour matrix, range and primaries; the video library; frame pools
  with strict ownership; frame-time budgets; pipelines in workers with
  backpressure; camera and screen capture; audio alongside; 64-bit microsecond
  timestamps with a stated wrap rule.
- **Web Serial, WebUSB, Web MIDI, Web Bluetooth, WebHID**: stream reassembly
  with framing and resynchronisation; schema-first codecs producing both the rho
  encoder/decoder and the TypeScript types; the protocol toolkit (varints,
  tagged fields, byte stuffing, checksums, request matching); incremental UTF-8
  decoding; USB setup and descriptor parsing; MIDI messages and file import;
  Bluetooth attribute layouts; throughput benchmarked on real devices; virtual
  devices driven by recorded byte streams in tests.
- **Other host APIs, lower priority**: binary WebSocket/WebTransport frames;
  streaming files from the File System Access API; the browser's compression
  streams; Web Crypto where the host is faster, rho where it is not; structured
  clone conversion for IndexedDB.

### Stage 9 — Toolchain and packaging

Landed: one command producing the wasm, glue, declarations and package skeleton
(`rho build --web`/`--lib`/`--dts`); browser, worker, bundler, Node, WASI command
and bare library targets; plain ES-module consumption without a bundler; the
vite plugin with its dev server and end-to-end suite; `rho init`/`rho new`
templates; the documentation generator feeding the site's std reference;
the playground (multi-file projects, the library units, the exports panel, the
module-size panel, the download); the language server across files (rename,
references, go-to-definition into dependencies, extern completion, auto-imports,
signature help, quick fixes, semantic highlighting, inlay hints); the publish
shape — exports maps, the pack gate packing and auditing the nine public
packages, tarball-install and two-library strict-tsc proofs.

Remaining:

- The Deno target.
- Publishing to npm and consuming packages from npm end to end — the shape is
  built and tested; the word to publish is the owner's (section 8).
- Versioned registry and git dependencies, a lockfile, workspaces, offline
  builds and a cache (vendored path dependencies with transitive manifests are
  landed).
- Precompiled dependencies: a package shipping checked intermediate code that
  reachability still shakes.
- Incremental and parallel builds: invalidation by file and function, a watch
  mode, a build cache, scaling tests on large code bases.
- API stability tooling that diffs a package's public API between releases and
  classifies each change against semantic versioning (the versioning policy
  itself is `spec/versions.md`).
- The linter's remainder: unchecked-conversion warnings (discarded results,
  float equality, naming lints with quick fixes, and the direct self-store cycle
  check are landed; the allocation-in-loop hint was surveyed and deliberately
  refused).
- Command-line tool support: program arguments and environment (byte-exact
  stdout, lazy stdin, `--extern`, machine-readable diagnostics and the
  per-command manuals are landed).
- The VS Code extension on the Marketplace (the extension itself is in
  `packages/vscode`).

### Stage 10 — Developer experience

Landed: the kernel suite (mandel, fir, luma, fnv in three implementations with
agreeing checksums); `pnpm bench` recording V8 and wasmtime with method and
machine; memory-growth tracking per kernel; the linear-memory audit harness in
`lab/mem` (page-exact probes through the real pipeline); the name section for
profilers; the Chrome contract suite running the production glue in headless
Chrome plus the opt-in Safari leg.

Remaining:

- More kernels in the three-way suite: FFT, image resize, a hash beyond FNV,
  JSON parsing.
- The performance lab on every engine: SpiderMonkey, JavaScriptCore start-up
  splits, results recorded per commit with regressions flagged (V8, wasmtime,
  WAMR, WABT and a first JavaScriptCore pass are in the lab record).
- Source maps: breakpoints, stepping and stack traces in rho source in the
  browser developer tools.
- DWARF sections for the wasmtime and Node debuggers, evaluated as an optional
  build output; rho structs and enums inspectable in the debugger where an
  engine supports it; a profiling guide with allocation counting.
- The interop round-trip tests in Firefox and Safari (the stage 2 legs).
- Editor work: parameter-name hints at call sites (firing only where overload
  resolution is certain, quiet on single-argument calls) — the inferred-type
  inlay hints on unannotated `let`s answer from the resolved analysis's merged
  tables today, imported types included.
- Learning material: migration guides and the "why is my module slow or large"
  walkthrough built on the analyzer and the lab (the bilingual guide with
  runnable cards is landed).

### Stage 11 — Documentation, stability, release

Landed: accurate wording everywhere (verified command-line tools, nothing called
"production" ahead of the gates); the tested works/does-not-exist list
(`docs/status.md`) and the safety contract on the site's spec page;
`docs/release-gates.md` with its runner and
lockstep test; `spec/versions.md` with the package semver rules, the ABI format
version law and deprecation rules; soak tests ending at zero live objects;
boundary fuzzing and the seeded compiler fuzz (grammar generation, mutation,
stress, multi-file projects, the formatter invariants); reproducible builds;
the compiler's zero runtime dependencies
with every dependency named in the changelog.

Remaining:

- The engine matrix as a published, CI-tested grid of measured support.
- The security review of the boundary, done and its findings closed (the
  mechanical contracts it would check — the boundary fuzz, the validation laws,
  the soak and leak oracles — are green).
- Interop adoption: three projects outside the repository using the interop
  path (a release-gate record, currently zero; the only lever is publishing,
  which is the owner's).
- Language editions: a mechanism for introducing corrections without breaking
  existing code.
- A security-report policy beside the changelog discipline and the per-release
  checklist.

## 5. Validation scenarios

Each scenario is a TypeScript project using only what its stage shipped, through
the same public interop path as any user. Each runs in CI for correctness
against golden results and for its performance budget. If a scenario needs
something that is not general yet, the scenario waits.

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

## 6. Non-goals

- Garbage-collected wasm objects, and JavaScript objects as rho heap types.
- A JavaScript runtime embedded inside a wasm module.
- A user-interface framework; the DOM stays with JavaScript.
- Audio and video codecs (the host's WebCodecs does that); rho processes pixels
  and samples.
- Text shaping and layout; the host does that.
- Replacing GPU compute shaders; rho works alongside them.

## 7. Open product decisions

These are the project owner's calls. The preference shown is the standing
proposal. Decisions already settled by shipped work are not listed: `i64`
crosses as `bigint` (measured: the straight-through boundary adds no conversion,
a number default pays one per call and loses exactness above 2^53); user types
print through one `Show` trait returning `string`; small structs are inline
value types; slices are move-based views over the existing move rules; and an
unchecked access out of range is undefined inside the sandbox.

| Question | Options | Standing proposal |
| --- | --- | --- |
| Boundary format | rho's own thin ABI with generated glue; WIT and the component model with its JavaScript tooling | The own thin ABI, shipped and versioned (`rho_abi`); designed so a WIT layer can be added later |
| `Option`/`Result` at the boundary | keep the fixed law (`T | null`; the Ok value or a thrown error); per-package configuration | The fixed law; configuration only if a real package needs the other shape |
| Overflow | silent wrap (today); checked by default; checked in debug builds only | Wrap as the default, explicit forms (landed), trap in debug builds |
| Threads and reference counting | forbid counted values across threads; per-thread heaps in shared memory; both | Both: forbid, and place heaps in disjoint regions |
| Asynchronous calls | Promise Integration first; callback first | Callback first, Promise Integration where available |
| JavaScript references in rho | core-wasm reference types; a table of integer handles | Reference types, with handles as the fallback |
| Reference cycles | ownership discipline and tooling; a collector | Discipline and tooling first; a collector only if soak tests demand it |
| Binaryen | optional offline step; never | Optional offline step |
| SIMD surface | direct mapping to instructions; higher-level vector types | Direct mapping first (landed), library wrappers on top (`std/simd`) |
| Debug format | source maps; DWARF; both | Source maps first, DWARF optional |
| Supported engines | minimum versions of Chrome, Firefox, Safari, Node, Deno, wasmtime | Decide after the engine matrix legs are measured |
| Self-hosting | before, after, or in parallel with the stages above | A long-term option, not the 0.2 goal: re-evaluated against the browser-compiler property (`spec/charter.md`) once the WebAssembly story meets the release gates; no stage depends on it |

## 8. The owner's release steps

The release path itself — the runnable gates, the readiness records and the
publishing steps — lives in `docs/release-gates.md`. The owner's calls it names:
the word to publish the nine public packages to npm (everything mechanical is
tested and green), the VS Code Marketplace publication, the supported-engine
minimums once the matrix legs are measured, and the support window for old
versions that `spec/versions.md` proposes.
