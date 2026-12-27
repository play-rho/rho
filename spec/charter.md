# The rho charter

> **Status.** This page states what rho is trying to be, the principles it is
> built on, and the behavioral laws the implementation promises. The technical
> sections below — "What the language defines" and "The determinism law" — are
> normative and pinned by tests. The product direction is a working
> hypothesis, not a closed boundary: it belongs to the project and can change
> as the language grows. `spec/roadmap.md` records what has landed and points
> open work at `todo.md`; no document is allowed to turn today's focus into a
> permanent limitation on the language.

## What rho is

rho is a general-purpose, statically typed programming language with
WebAssembly as its first target. It cares most about **deterministic behavior
and performance**: reference-counted memory with no collector pause, defined
arithmetic and failure behavior, explicit types and explicit conversions, and
code that stays fast and small enough to be used as a library.

rho does not belong to one host or one application domain. The current stage
puts JavaScript and TypeScript libraries first — with the browser as the
primary experience, a first-class generated JS/TS boundary, and Node working
with the same package — because that is where the toolchain can deliver the
best experience soonest. wasmtime, command-line programs, servers, plugins,
embedded scripts, and other host languages are natural users of the same
compiler and produce artifacts without a JavaScript layer. File and data
formats, image and media processing, protocol codecs, tooling, and other
compute-intensive libraries are all in scope; format coverage grows library
by library. Host APIs are chosen per workload rather than excluded by a
fixed list.

The implementation may later gain native backends, either as part of rho or
in a separate project descended from it (for example a `rho-native`
toolchain). That decision is deliberately left open: nothing in this charter
rules native support out, and nothing here promises a date or a shape for it.

## The pillars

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
   function types over them. The type system grows where real programs need
   it, not for a single demo and not for completeness for its own sake.
3. **A first-class typed boundary.** Every export has a generated TypeScript
   declaration (`rho build --dts`) and generated glue (`rho build --web`),
   every argument is validated before anything crosses — a rejected call
   raises a `TypeError` naming the parameter, never a corrupt call — and
   `i64` is exact as `bigint` end to end. Typed scalar arrays cross by copy
   or, under `[web.views]`, as zero-copy views with stated release laws. The
   `rho_abi` section rides every module, and a signature the mapping cannot
   express honestly is refused at compile time, not at run time. The JS/TS
   boundary is the most developed host layer today; the ABI stays portable
   so other hosts are not second-class citizens.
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

## Current focus (a priority, not a limitation)

The first milestone is a JavaScript/TypeScript library experience that is
excellent on the web and painless on Node: write a library in rho, publish it
to npm, and let JS/TS users call it without knowing rho exists. wasmtime and
other component/WASI hosts are supported through their own artifacts from the
same source. CLI programs, more file formats, and additional host APIs grow
from real use. The one-way doors are avoided: no host gets to define the
language, no codec or target is ruled out by principle, and native backends
remain an open option.

Current technical choices may be stated as such (for example, no
garbage-collected wasm objects by default; the compiler is written in
TypeScript today), but a current choice is not a prohibition. Changing a
choice takes a design note and tests, not a rewrite of first principles.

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
then traps; the seventeen kinds and their operands are the ABI's table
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
portable, so future targets — including possible native backends, whether
inside rho or as a separate `rho-native` line — remain an open direction
rather than a forbidden one.

## Self-hosting

Compiling rho with rho is a long-term option, not a current goal. The
compiler stays TypeScript for now, which keeps the whole toolchain running
wherever JavaScript runs, including the browser playground. Self-hosting is
revisited when the language and its host story make it a clear win; no
roadmap stage depends on it, and it is not a principle either way.

## How work is decided

Work is driven by real programs and explicit priorities, not by a closed list
of scenarios or non-goals. The validation scenarios in `spec/roadmap.md` are
useful acceptance targets — they prove a capability compiles, runs, and meets
a budget — but a useful capability can be added when a real library or tool
needs it; it does not need permission from a scenario written before that use
case existed. Conversely, a feature is called working only when a test
compiles and runs it through the real pipeline.

The wasm feature tiers follow the same rule. The compiler lowers to the
baseline everywhere; a tier past it enters through a build's
`[build].features` declaration, when a workload needs it and its engine floors
are met. The tier table, the per-engine probes and the engine landscape live
in `docs/engine-matrix.md`; a tier with no current need stays reserved, and
each reserved tier carries its evaluation record — the floors, the measured
costs, the go/no-go and the trigger that re-opens it — under `lab/results/`.
