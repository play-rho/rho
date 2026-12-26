# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

rho carries one version line and nothing is published yet: everything below is
the content of 0.1.0, the first release, and the section stays dated
Unreleased until it ships. This entry records what a reader gets, not how each
change arrived — the per-landing history lives in the commit log.

## [0.1.0] - Unreleased

The first language release. rho was restarted from scratch — the two earlier
lines of the project are kept on the branches `backup/first-pass` and
`backup/second-pass` — and this entry describes the language and its tools as
they stand after that restart: a statically typed language compiled to standard
WebAssembly, a standard library written in rho, npm-first packaging, and a full
editor and debugging surface around them. One version covers every package;
the toolchain packages are prepared for npm, with a pack-level release gate
proving the installed flow end to end.

### Highlights

- **The language core** — statically typed and compiled to WebAssembly, with deterministic reference counting checked at compile time and a leak checker that fails any run ending with live objects.
  - Data: structs, enums, traits and impls, generics with trait bounds, closures, tuples, fixed arrays, slices.
  - Control: exhaustive `match` (or-patterns, guards, struct, range and tuple patterns), `if let` and `while let`.
  - Errors: `Option`/`Result` with `?`, `defer` for cleanup on every exit path, and `impl Drop`.
- **Compile-time evaluation** — `const T = comptime f(args);` runs a pure function at compile time and folds the result into the module, bit-identical to the runtime answer, and a type parameter can be a constant: `Mat[const R, const C]`, `[T; N]`.
- **One artifact, every host** — the same module runs as a WASI command (Node.js or wasmtime), in the browser (`rho build --web` writes the JavaScript glue beside it), as a Component Model component (`rho build --component`, with the WIT world generated from the exports), and as an npm package; one sample project compiles once and is proven on every host.
- **The package model** — a `rho.toml` manifest names the package, its entry, its dependencies (path or npm), its features and its build profiles; `rho init` / `rho new` scaffold an app or a library; `rho package` writes a byte-identical archive of the module and exactly the sources that produced it.
- **Write a library, publish to npm, call it from TypeScript** — `rho build --lib` emits a self-contained npm package (`<name>.wasm`, the ES-module glue, `.d.ts`, `package.json`) that a TypeScript consumer imports by bare specifier and runs from Node or any bundler; in the other direction, `rho externs from <pkg>` reads a package's TypeScript declarations and writes the `extern` declarations to call it from rho.
- **A standard library written in rho** — `@play-rho/std` (arrays, bytesio, checked, clock, env, fmt, fs, io, iter, json, math, parse, props, random, regex, sort, test, text, time, toml, …) plus thirteen opt-in `@rho-libs/*` packages (collections, binary, crypto, decimal, csv, ini, xml, graphics, audio, web, kernels, ndarray, nn), declared in `rho.toml` and installed with npm like any other dependency.
- **The editor surface** — a language server with the editor-grade surface (completions with auto-import, hover, go to definition and type definition, project-wide rename and references, signature help, inlay hints, extract-function refactorings, quick fixes, did-you-mean suggestions), a VS Code extension, and a Debug Adapter Protocol debugger with breakpoints, stepping and live locals.
- **Threads and SIMD** — two opt-in WebAssembly tiers: `threads` (shared memory, atomics, futex waits, a worker pool) and `simd` (`V128` arithmetic with the hot standard-library routines accelerated bit-identically).
- **Honest failure modes** — leaks fail the run by default with an allocation-site report, out of memory names the allocation that crossed the limit, every runtime failure carries a rho `file:line:col`, debug builds trap on integer overflow and keep a shadow call stack for backtraces, and source maps open the module in the browser's DevTools.
- **Performance with receipts** — an optimizing backend (inlining, devirtualization, escape promotion, bounds-check elision, loop-invariant hoisting, tail-call elimination), incremental and parallel builds over a compile cache, and `rho bench` with per-commit regression gates; the FIR benchmark kernel runs within 1.28x of hand-written Rust.

### Language

- **Types and values** — `i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char`, `string` and `unit`; value structs, fixed arrays `[T; N]`, slices, tuples (positional access, destructuring, element-wise equality), inline enums, packed structs with zero-copy views, and `weak[T]` for breaking reference cycles.
- **Pattern matching** — exhaustive `match` over enums, primitives, structs and tuples with or-patterns, arm guards, struct patterns with a `..` rest and range patterns; `if let` and `while let`; nested patterns are checked jointly across arms.
- **Functions and generics** — generic functions and types with `+`-separated trait bounds and static dispatch; explicit type arguments at call sites (`id[i32](5)`); const generics; default parameter values; a trailing rest parameter with spread calls; function overloads; closures whose parameter types infer where a newcomer writes them.
- **Traits and operators** — associated types and consts; `dyn Trait` trait objects with upcasts, downcasts and `Self`-typed methods; operator overloading through thirteen predefined traits (`Add`, `Sub`, `Eq`, `Cmp`, …); indexing overloads and cast-invoked conversions; the `Show` trait so `println` and string interpolation print user types; compound assignment lowers to the operator impl.
- **Methods** — `mut self` mutating methods, borrowed receivers, method values, method-call sugar resolving over imported std, and `ext` blocks that attach methods to types defined elsewhere.
- **Closures and captures** — captures are by value; a captured `let mut` variable becomes a shared heap cell the closure and the enclosing function both observe; non-capturing closures can be compiled as static immortal values (`[build] static-closures`).
- **Strings and bytes** — triple-quoted raw strings, `\uXXXX` / `\u{...}` unicode escapes, `b"\xFF\x00"` bytes literals, interpolation with format specs (`"${x:.3}"`), constant-time character access, string-to-bytes and bytes-to-string conversion, and `for c in s` decoding in place.
- **Error handling** — `main` may return `Result[T, E]` (an `Err` renders the payload's value); enum variant constructors work as functions and `?` converts through a `From` impl; `defer` runs cleanup on every exit path including traps; a panic hook and `error.Context` name what a failing call was doing; `Clone`, `Eq` and `Cmp` can be synthesized.
- **Modules and imports** — an import names a module, never a file: extension-less imports, `import "std/..."` as ordinary imports, import aliases with per-file namespaces, `pub` meaning one thing on every kind of item, and `rho fmt` sorting import runs.
- **Mutability and assignment** — one rule: every write through a binding requires a mutable binding; field writes through indexed places (`items[0].n = 5`); struct update syntax (`P { x: 7, ..base }`); field punning; deferred initialization; `loop { break EXPR; }` as an expression.
- **Asynchronous calls** — `async fn` + `await` spells a chain of host calls as straight-line code (each function compiles to a state machine); `async` externs return at once and deliver their `Result` on the host's turn; `#[export(worker)]` answers an export call on a worker instance as a `Promise`.
- **Externs** — host functions declared with `extern "ns"`, optional externs with a rho fallback body, and the `throws` mark that catches a host exception at the boundary into `Result[T, JsError]`.
- **Numeric semantics** — lossless integer widening, literal `_` separators with range-checked type suffixes, checked-arithmetic and float-classification methods, saturating float-to-int casts, byte arithmetic masked to eight bits; overflow traps on debug builds and opt-in on release builds.
- **Compile-time evaluation** — `comptime` evaluates a pure function under stated budgets (steps and depth) and folds the result into a constant; the answer is bit-identical to the runtime's, and a runtime trap (division by zero, failed assert) is a compile-time error instead.

### Std and libraries

- **The catalog** — `@play-rho/std` ships the default pure units and the system services; the thirteen `@rho-libs/*` packages install only when a program needs them, each naming exactly the catalog's dependencies; no builtin injection — an undeclared `std/...` import refuses with the `npm install` spelling.
- **Data formats** — `std/json` (a byte-cursor parser, a canonical writer, rho values carried both ways), `std/toml`, `@rho-libs/csv`, `@rho-libs/ini`, `@rho-libs/xml` (a lenient tokenizer), `std/base64`, `std/hex`.
- **Regular expressions** — `std/regex`, a linear-time engine (no backtracking, no catastrophic cases) with character classes.
- **Cryptography** — `@rho-libs/crypto`: SHA-256 and SHA-512 with their HMACs and a constant-time comparison; `std/securerandom` for the host's secure byte source.
- **Text and unicode** — `std/text` (line breaking, case mapping beyond ASCII, search, UTF-8/UTF-16 surfaces), `std/unicode`.
- **Iteration and collections** — `std/iter` lazy combinators that allocate nothing per step; `@rho-libs/collections` for the ordered map, deque, priority queue, bitset and bounded LRU cache; structural `Map`/`Set` keys through user-defined equality.
- **Binary and compression** — `@rho-libs/binary`: byte readers and writers over `Bytes`, wire-format codecs, DEFLATE decoding and encoding; `std/bytesio` for endian-aware access.
- **Graphics** — `@rho-libs/graphics`: PNG and PPM images with a compositing surface, vector geometry with anti-aliased fills, SVG paths and stroking, color spaces, TrueType fonts, a TeX math layout unit, mesh, and `pdf` — rho writes PDFs.
- **Audio and video** — `@rho-libs/audio`: audio processing, DSP filters and convolution, WAV files, and `video` writing y4m frames.
- **The web bindings** — `@rho-libs/web`: canvas 2D drawing, WebGL, WebGPU, WebAudio, serial ports, WebCodecs and Web MIDI, each shipped with a recorded-transcript host so suites run without the device attached.
- **The system seams** — `std/fs`, `std/process` (exit, cancellation, interrupt registration), `std/env`, `std/clock` and `std/time`, `std/log`, `std/random` (seeded core, `Rng` objects, distributions), `std/memory` heap statistics, `std/stream` over fd 0/1/2, `std/net` sockets, and `std/future` for awaited sleeps and timeouts.
- **Math and bits** — `std/math` with the exact-op family (software `fma`, correctly-rounded division and square root under five rounding modes), `std/bits` integer bit intrinsics, `std/hash` (SipHash-2-4, CRC-64), `std/bigint` arbitrary-precision integers, `@rho-libs/decimal` and `@rho-libs/nn`.
- **Testing** — `std/test` suites with `skip(label, reason)`, the `mut self` method form and a generic `eq[T]`; `std/props` property-based testing over seeded generators; `std/bench` kernels measured by `rho bench`.
- **Documentation** — doc comments on every unit with module docs, named sections and cross-links that must resolve (a link-integrity check fails the build), and `rho doc` rendering the reference.

### Toolchain and CLI

- **The commands** — `rho build`, `check`, `run` (on Node.js, or on wasmtime with `--wasmtime`), `fmt`, `test`, `bench`, `doc`, `lint`, `pack`, `sync`, `init`/`new`, `watch`, and `externs from`; sources and projects run without naming a `.wasm`, and every command's manual is in `rho help`.
- **The dev loop** — `rho watch` re-runs on each edit; `rho test` discovers `*.test.rho`, runs files in parallel on worker threads with a per-file timeout, reports skips as named lines, and fails on a leaked object.
- **The formatter** — canonical formatting at a 100-column print width that never drops a comment (a file it cannot place a comment in is left untouched with a warning), `--check` mode, and a prettier plugin that outputs `rho fmt`'s bytes exactly.
- **The linter** — `rho lint` with a documented warning family, did-you-mean suggestions across every name surface, one report per root cause instead of cascade walls, and a sound `--fix` that leaves canonical text.
- **Diagnostics** — a registry of codes in documented families, every message exercised by a test, generated `docs/errors.md`, a 100-diagnostic limit per stage with a summary note, and source locations carried end to end.
- **Build targets** — `--lib` (npm package), `--web` (browser glue), `--component` (Component Model), `--dts` (TypeScript declarations from the module's ABI section), `--sourcemap` (embedded or external, the wasm debugging dialect the browsers' debuggers consume), and `--report` (module size by section, with `why:<symbol>` naming what kept a symbol).
- **Build levers** — optimization levels (`--opt none|size|speed`), named `[profiles.*]` with one precedence chain, `[features]` conditional compilation (`#[cfg(name)]`), fixed-memory builds, overflow traps, and `comptime` budgets.
- **Incremental builds** — the compile cache re-lowers only the functions whose inputs moved (verified byte-identical to a from-scratch compile; the 2,000-file record re-lowers 3 of 22,002 functions on a leaf edit), and the declaration pass runs on a worker pool.
- **Small modules** — tree-shaking removes unreachable code and prunes the string pool with it, a runtime helper is emitted only when the program can reach it (hello world is ~2.2 KB), and the optional `wasm-opt` pass runs offline when `wasm-opt` is available.
- **The module's self-description** — the compiler computes a module's capability set (host groups, `simd`, wasm tiers) into the `rho_abi` section, so a pure module instantiates from an empty import object and a host can gate on what a module needs; `rho api diff` classifies an ABI change as additive, patch or breaking.
- **The ABI as a specification** — `spec/abi.md` defines the wire format and the `rho_abi` section's records; the manifest's `[host]` table states the WASI tiers a program requires, refused on engines that do not carry them.
- **A runtime that fails honestly** — out of memory is a clean error carrying its source (`out of memory`, exit 1), the recursion limit charges stack bytes instead of counting calls (the trap names the function and the budget), and a trapped debug run prints its rho call stack.

### Editor and debugging

- **The language server** — diagnostics, completions, hover, go to definition/declaration/type definition, document symbols, semantic tokens, folding ranges and import document links over stdio, with no runtime dependencies.
- **Completions that know types** — dot-completions resolve the receiver's actual members, std units auto-import with the `import` line as an additional edit, tuple fields complete positionally, and signature help names the active parameter.
- **Refactoring and repair** — project-wide rename and references, occurrence highlighting classified read/write, call and type hierarchies, extract-function refactorings that keep the writes, quick fixes (including the missing-import fix), and did-you-mean rename suggestions.
- **Editor feedback** — parameter-name inlay hints that never guess, workspace configuration (`rho.inlay.*`, `rho.lint.*`, `rho.format.*`) applied live, and a per-keystroke re-check that reuses the unchanged import closure instead of recompiling it.
- **The testing panel** — `rho test --list` feeds the editor's test explorer: Run streams each file's verdict, Debug launches the file through the debugger.
- **The debugger** — a Debug Adapter Protocol adapter (`rho-dap`) over the instrumented `debug = "full"` build: breakpoints (including conditional ones), stepping statement by statement, the locals visible at each stop (editable in the variables panel), and a shadow call stack that gives a trapped run a rho backtrace; the launched file debugs as its project, with every dependency's source in the session's source table.
- **The VS Code extension** — syntax highlighting, the language-server client, `rho: Check Project` / `rho: Format Project` tasks with problem matchers, and a smoke validation inside a real editor host.
- **The playground** — an IDE shell in the browser: a CodeMirror 6 editor with indentation and the language service behind it (completions, hover, outline, diagnostics), a stdin pane, a std picker, a media view for graphical output, shareable programs, and execution in a worker with a time limit so an endless loop cannot freeze the page; every runnable code card on the site opens in it.

### Performance

- **Memory** — freed blocks recycle through size-class free lists (churn peaks at the live set, not the cumulative allocations), linear memory grows in large steps, small objects carry a tighter footprint, enum wrappers are 16 bytes, `Array[byte]` is byte-packed, non-escaping struct constructors never allocate (escape promotion), and string appends and interpolation skip their intermediate allocations.
- **The optimizer** — user-function inlining under budgets, devirtualization across call boundaries and for reopened closure calls, constant folding and propagation, loop-invariant hoisting (including the loop's own length reads), interval-based bounds-check elision, division strength reduction, constant-trip unrolling, bulk copy/fill recognition, element access emitted in place, and reference-count elisions on indexed reads and string-heavy loops.
- **Tail calls** — self- and mutual tail-recursion eliminate to loops (a million-deep recursion through a match arm runs in constant stack), with the emitter's `return_call` as a tier where the engine carries it.
- **SIMD acceleration** — the `simd` tier plus bit-identical accelerated twins for the FIR convolution, the resampler, the YUV color converts and the neural-network elementwise family (every accelerated arm agrees with its scalar twin bit for bit, checked on every input).
- **Threads** — the `threads` tier's shared memory, typed atomics and futex waits; `std/parallel` ships the bounded single- and multi-producer rings, cooperative cancellation and time-slicing, and an allocation proof for real-time sections (`#[real_time]`).
- **Compile speed** — the incremental cache, an emitter that writes into a doubling buffer with about half the transient memory, and the quadratic walks found and fixed (the deep-nesting check is a binary search; the visibility walk lost its quadratic term).
- **Measurement** — `rho bench` measures `*.bench.rho` kernels (five timed rounds after a warm-up, min/median/spread reported), the lab holds a locked baseline and per-engine budgets, and every wall-clock assertion in the suite re-validates its clock and skips honestly under load.

### Packaging and interop

- **The npm catalog** — `@play-rho/compiler`, `runtime`, `resolver`, `cli`, `std`, `lsp`, `playground`, the vite/esbuild/webpack plugins, the Node `register` hook and the prettier plugin, plus the thirteen `@rho-libs/*` libraries, all at one version; `rho.toml` is the authored authority and `rho sync` / `rho pack` generate its npm projection.
- **npm dependencies in rho.toml** — `words = { npm = "^4.0.0" }` resolves through the nearest `node_modules`; a rho npm package ships `.rho` files at its package root; the compiler never fetches — a missing install is an error naming the command.
- **The library story** — the standalone `--lib` package installs and typechecks offline (proven from a packed tarball into a bare consumer), the shared-core variant declares `@play-rho/runtime` as a dependency, and the publishing runbook in `docs/release-gates.md` walks pack, install and publish verification.
- **TypeScript declarations** — `rho build --dts` generates `.d.ts` from the module's ABI section; `i64` crosses as `bigint` (decided by measurement), and the glue accepts safe integers for it.
- **Rich exports** — strings, byte buffers, tuples, value structs, fixed arrays and `char` cross the export boundary, with zero-copy view modes for buffers; `#[export(handle)]` turns a struct into a live JavaScript class (`dispose()` / `[Symbol.dispose]`, a `FinalizationRegistry` fallback, `using` type-checks); a JavaScript comparator can drive a rho sort.
- **`dynamic`** — a JavaScript value crosses as an opaque handle the module drives through property reads, calls and `for` iteration, with the fallible `d as? T` cast to a boundary leaf and `Show` printing its JSON form.
- **Host calls from rho** — `typedImports` declares externs against natural JavaScript objects; `externs from` generates declarations from a package's TypeScript; the `throws` mark wraps host exceptions into `Result[T, JsError]`; and the manifest's `[web.results]` table moves a named export's `Err` off the throw channel to a value union.
- **The Component Model** — `rho build --component` embeds a WIT world generated from the `#[export]` surface (records, variants, options, results, tuples, lists; doc comments carried into WIT) and runs on wasmtime through the canonical lift/lower adapters.
- **The bundlers** — `@play-rho/vite-plugin` compiles `.rho` imports with hot reload and resolves installed packages, the esbuild and webpack plugins join the same story, and the Node `register` hook runs `.rho` files directly.
- **The boundary's security posture** — every boundary kind rides the security corpus (3,600+ generated calls, identical refusals in Node and headless Chrome), and `SECURITY.md` states the private reporting channel.

### Docs and site

- **The documentation hub** — `docs/hosts.md` (the host matrix: which artifact runs on which host, with the exact commands), `docs/libraries.md` (writing and publishing a library), `docs/engine-matrix.md` (the feature tiers and engine floors), `docs/ecosystem.md`, `docs/capabilities.md`, `docs/release-gates.md`, and the generated `docs/status.md` and `docs/errors.md`, with the performance walkthrough and the glossary living on the site (`/docs/perf/`, `/docs/glossary/`).
- **The guide and the spec** — a guide that teaches the shipped surface (slices, lazy views, error conventions, build profiles), a reference spec with per-chapter status, and a style guide whose rules the checker speaks (the bare built-in constructors, the error convention, the one mutability rule).
- **The README is the landing page** — what and why, two compiled snippets, install and get started; the long material moved to its homes in the spec and the docs.
- **The standard library's reference** — one home per function, per-unit pages generated from doc comments, a search index led by name and signature, and a check that keeps the documentation complete as units move.
- **The website** — the landing page, playground, bench page (rho vs JavaScript, live in the browser), guide, interop, std reference and changelog pages, with a bilingual chrome (English and Chinese) whose copy layers all translate; the release body itself stays English, rendered from this file at build time.
- **The showcase** — some one hundred `examples/*.rho` programs and thirteen `examples/projects/*` (an async weather app, a binary record store, a CSV/JSON converter, a regex tokenizer demo, a math typesetter, …), each compiled, run, leak-checked and formatter-clean by the test suite; the site's gallery and the playground's dropdown read the same files.
- **The proof machinery** — every fenced `rho` block in the README compiles and runs; the claimcheck probes compile and run each documented claim with a leak check; a seeded fuzz harness generates and mutates programs against the compiler and the formatter; the engine-parity sweep runs the whole corpus on both wasm engines.

### Known limitations

See the README's Status section (`README.md#status`). In short: guards, range
patterns and float literals never satisfy exhaustiveness.
