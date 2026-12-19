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
- **Native backends.** None is planned; see the next section.

## The target

WebAssembly is the target, not the first of several. rho compiles to standard
WebAssembly (linear memory, WASI preview1 for the program path's I/O). The IR
and the memory model stay portable, but no native backend is planned — that
is a separate decision for after the WebAssembly story meets the release
gates. "Portability to a future native backend" is a property the design
keeps for free, not a promise the roadmap makes.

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
