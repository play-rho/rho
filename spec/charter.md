# The rho charter

> **Status.** This page is the project's positioning law: what rho is, what rho
> is not, and how a feature is decided. Every stage of the roadmap
> (`spec/roadmap.md`) maps to one of the pillars below or is marked out; the
> 1.0 sketch (`spec/1.0-target.md`) turns the pillars into a feature filter.
> The wording here outranks stray promises elsewhere in the tree — where a
> document disagrees with this page, this page wins and the document is a bug.

## What rho is

rho is the language TypeScript projects write wasm kernels in. The libraries
it ships are for compute-intensive browser work — Canvas, WebGL/WebGPU, Web
Audio, WebCodecs video, the workers that run them — callable from TypeScript,
tree-shakable end to end, and fast enough that moving a kernel from JavaScript
to rho is a win. TypeScript keeps the application shell, the DOM and the UI;
rho owns the computation and the bytes underneath it.

## The five pillars

1. **Deterministic memory.** Reference counting in the Perceus/ARC style,
   inserted by a dedicated IR pass and verified by the IR balance checker — a
   value is freed the moment its last owner goes away, with no collector pass
   and no pause. Heap headers carry the strong and the weak counts, freed
   blocks recycle through size-class free lists (a program's peak memory
   tracks its live set, not its cumulative allocations), and the leak counter
   (`__rho_live_objects()`) is every host's exit check and every soak's
   oracle. Cycles are answered with discipline and tooling first — the leak
   report and the cycle lint; a collector exists only as an opt-in build
   flag, never by default.
2. **A small strict type system.** Sum types with payloads (user enums,
   `Option`, `Result`), a `match` that must cover every value, no `null`, no
   exceptions (`Result[T, E]` with `?`), and nothing that converts
   implicitly — `as` converts what you ask for. The scalars are the wasm
   ones (`i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char`, `string`),
   with value structs, fixed arrays, slices and `V128` beside them, and
   generics, traits, operator overloading, `dyn Trait` and closures with
   function types over them. The type system grows by a scenario needing a
   construct, never by a construct looking for a use.
3. **A first-class typed boundary.** Every export has a generated TypeScript
   declaration (`rho build --dts`) and generated glue (`rho build --web`),
   every argument is validated before anything crosses — a rejected call
   raises a `TypeError` naming the parameter, never a corrupt call — and
   `i64` is exact as `bigint` end to end. Typed scalar arrays cross by copy
   or, under `[web.views]`, as zero-copy views with stated release laws. The
   `rho_abi` section rides every module, and a signature the mapping cannot
   express honestly is refused at compile time, not at run time.
4. **A toolchain that compiles in the browser.** The compiler is TypeScript
   with zero runtime dependencies and no Node-only APIs, so the whole
   toolchain runs anywhere JavaScript runs: the website bundles it into one
   lazily loaded `assets/compiler.js`, the playground compiles on the page
   and executes in a worker with a time limit, and the formatter, the
   language server and `rho doc` ride the same compiler as the CLI. Builds
   are byte-reproducible, and claims are checked — one probe per language
   claim through the real pipeline (`tools/claimcheck.mjs`), the release
   gates of `docs/release-gates.md` as the bar.
5. **Pay for what you use.** Unused code disappears at three layers — inside
   the wasm module, across library units, and in the generated glue. Runtime
   helpers appear only on demand (no formatter without printing, no float
   code without floats), size budgets fail the build in CI, a module that
   neither prints nor reads instantiates with an empty import object and
   runs on plain `wasmtime run`, and modules start from a few hundred bytes.

## What rho is not

- **General-purpose application development.** The application, the DOM and
  the UI stay with TypeScript. rho has no strings-to-app framework ambition;
  it is the kernel layer a TypeScript project calls into.
- **GC objects.** No garbage-collected wasm objects and no JavaScript objects
  as rho heap types — that would trade away pillar 1's determinism.
- **A UI framework.** The DOM stays with JavaScript.
- **Text shaping and layout.** The host does that. (Case mapping, UTF-8
  validation and line-break data live in std; shaping is a different trade.)
- **Audio and video codecs.** The host's WebCodecs does that; rho processes
  the pixels and samples it hands over. (The data formats in std — DEFLATE,
  PNG, WAVE — are byte-format work, not media codecs.)
- **Replacing GPU compute.** rho works alongside shaders — CPU-side
  simulation, upload paths, the bytes a renderer consumes.

## What the language defines

Every operation a rho program can spell answers a defined value, fills a
checked failure record and traps, or is one of the `*Unchecked` spellings
used outside its proof — there is no fourth box.

**Arithmetic wraps in the default build.** The raw `+`, `-` and `*` on
`i32` and `i64` are the wasm contract: two's complement at the width's
edge (`2147483647 + 1` is `-2147483648`, `-2147483648 - 1` is
`2147483647`, `MIN * -1` wraps onto itself), and `byte` arithmetic wraps
modulo 256 outside the shift and widening escapes (the byte law,
spec/reference/types.md). A debug build keeps that contract underneath and
instruments the raw operators to trap at the crossing instead — the
overflow record names the operator's site — and a release build opts into
those same checks with `[build] overflow = "trap"`, a build that carries
no other debug instrument. Division and remainder truncate
toward zero,
and a zero divisor — or the signed corner `MIN / -1` — traps in every
build. The numeric casts are defined the same way: `as` between the
numeric types truncates and saturates instead of wrapping a value past
its target's bounds (`1.5e20 as i32` is `2147483647`, NaN becomes `0`),
and integer narrowing keeps the low bits (the cast table, the statements
section).

**Checked failures trap, with a record.** Every run-time check the
language makes — bounds, memory, the stack budget, an assertion, a `Map`
or `Set` mutated mid-iteration, an `unwrap()` on `None` — fills the
six-word trap record in linear memory with its kind, operands and site,
then traps; the thirteen kinds and their operands are the ABI's table
(spec/abi.md, the trap record). The record's bytes survive the trap for
the host to read and report.

**The sandbox has one doorway to undefined behavior.** The program cannot
observe memory outside its own sandbox — the module's linear memory.
There is no integer-to-pointer step in the language, every access the
engine executes stays inside that memory, and a step past its end meets
the engine's own bounds trap. Within the sandbox, the `*Unchecked`
spellings (the element, slice-view, byte and window escapes) used where
their proof does not hold are undefined — they may read garbage, corrupt
the heap, or trap; their builtin rows say so, and the ordinary checked
spellings are the default everywhere else. Everything the sandbox does
not contain is the host's word: imports, time, randomness, the file
system, the engine's feature tiers — each answers by its own contract
(the extern groups, spec/reference/modules.md; the tier law,
docs/engine-matrix.md).

## The determinism law

Two layers, each stated where it is pinned.

**Same compiler, same inputs — the same bytes.** A build is a pure
function of its identity inputs: the source files, the manifest and the
flags the build names (the build mode, the profile, the feature list,
the keys `[build]` owns, the `--set` constant overrides and the
`--build-id` stamp). Two builds of one input set are byte-identical
— the ABI's conformance leg holds the pair (spec/abi.md, the
reproducible-build pins) — and correctness is judged by tests, never by
comparing bytes across versions: a cross-version byte difference is a
size report (`rho build --compare`), never a gate.

**One artifact, every engine — the same behavior.** The engines the
matrix measures run one compiled module to the same answers (the parity
sweep runs the corpus bit-for-bit; docs/engine-matrix.md). Floating
point follows the engine's IEEE arithmetic — each operation is one wasm
instruction, correctly rounded, and the scalar `min`/`max`/`nearest`
laws are the reference's (spec/reference/types.md) — with one
reservation the tier law owns: a feature tier that could change results
across engines is opt-in and gives up bit-identity by declaration, and
the per-environment corners the engine matrix names are the engine's
word, never rho's. The hash collections' loop order is the toolchain's
own: a `Map` or a `Set` iterates in slot order — deterministic run for
run and engine for engine within one toolchain, unspecified across
toolchain versions — and `keys()`, `values()` and a `for` loop walk the
same order (spec/reference/types.md's hash-order law). Code that needs a
specific order sorts; code that prints a collection through `Show`'s
default printer pins that order in its own test.

## The target

WebAssembly first. rho compiles to standard WebAssembly (linear memory, WASI
preview1 for the program path's I/O). The IR and the memory model stay
portable.

## Self-hosting

Compiling rho with rho is a long-term option, not the 0.2 goal. A
self-hosted compiler is a wasm program with its own start-up, size and
iteration costs, and adopting one would trade away pillar 4: the whole
toolchain runs anywhere JavaScript runs today, and a bootstrap step makes
every toolchain change a two-compiler change. The option stays open and is
re-evaluated against the browser-compiler property once the WebAssembly story
meets the release gates. Until then the compiler stays TypeScript, and no
stage of the roadmap depends on self-hosting.

## How a feature is decided

A feature enters only when a scenario needs it: the validation scenarios of
`spec/roadmap.md` §5 (restated as the filter in `spec/1.0-target.md`) are the
gate, and a scenario that needs something not general yet waits rather than
grows a special case. Every roadmap stage maps to a pillar above or is marked
out in `spec/1.0-target.md`'s stage table. The non-goals list is closed the
same way the language is: adding to either takes the same deliberateness, and
"it would be useful" is not an argument — "scenario X at its budget needs it"
is.

**The wasm feature tiers decide the same way.** The compiler lowers to the
tier baseline everywhere; a tier past it enters only through a build's
`[build].features` declaration, when a scenario needs it AND its engine
floors are met. The tier table, the per-engine probes and the engine
landscape live in `docs/engine-matrix.md`; a tier with no scenario stays
reserved, and each reserved tier carries its evaluation record — the floors,
the measured costs, the go/no-go and the trigger that re-opens it — under
`lab/results/`.
