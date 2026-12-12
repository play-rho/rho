# rho TODO

**Aim.** Make rho a language that ships production libraries for compute-intensive browser
work — Canvas, WebGL/WebGPU, Web Audio, WebCodecs video, Web Serial/USB, and the workers
that run them — callable from TypeScript, tree-shakable end to end, and fast enough that
moving a kernel from JavaScript to rho is a win.

**How to read this file.** Sections are ordered by dependency, not by effort: each depends
only on the sections before it. Every section ends with exit criteria that can be
automated. The ordering is a proposal; the choices that belong to the project owner are
collected in section 14. The baseline numbers were measured on 2026-12-12 and must be
re-measured before they are quoted again.

This file contains no code on purpose. It says what must become possible and how we will
know it works, not how it is spelled; syntax is decided when an item is started.

## Rules for every item

1. **General capabilities only.** Nothing here exists to serve one demo. A demo may only
   use what is already general; if it needs something special, that something becomes a
   general item first.
2. **A feature is done when a test compiles and runs it.** Each section's exit criteria are
   tests, not descriptions.
3. **Pay for what you use.** Unused code must disappear at three layers: inside the wasm
   module, across library units, and in the JavaScript glue (section 3).
4. **Typed in both directions.** Every value that crosses between rho and JavaScript or
   TypeScript has a defined mapping and a generated TypeScript type (section 2).
5. **Results are checkable.** Numeric kernels are held to bit-identical results against a
   reference implementation (Rust compiled by LLVM today).
6. **The compiler package stays free of Node-only APIs.** Tools that need Node — reading
   TypeScript declarations, bundler plugins — live in the CLI or a separate package.
7. **Numbers are measurements with date and method.** No performance or size claim enters
   the documentation without a measurement behind it.

## Baseline (2026-12-12)

**What works today.** The language core: structs, enums with payloads, generics, traits,
`dyn Trait`, closures, exhaustive `match`, `Option`/`Result` with `?`, `Array`/`Map`/`Set`/
`Bytes`/`weak`, reference counting with a leak check, multi-file imports, a formatter, a
language server and a playground. See "Status" in the README for the tested list.

**What a compiled module is today.**

- Exports: `memory`, `main` (no parameters, returns a status), `_start`, and the leak-check
  helper. A host can start a module once and read text from its stdout; it cannot call into
  it with data.
- Imports: `rho.oom` in every module, plus three WASI functions when the program prints or
  reads. `rho.oom` is not standard, so plain `wasmtime run` and Node's own WASI refuse the
  module; it runs through rho's host shim or through wasmtime with
  `-W unknown-imports-trap`.
- Instruction set: WebAssembly core plus bulk memory. No SIMD, threads, tail calls or
  reference types; no name section, custom section or debug information.
- Dead code: a function nothing calls is left out, together with the runtime helpers only it
  needs. `main` is the only root, and the literals of a dropped function still land in the
  module.

**Library.** There is no standard library. The language has 34 built-in functions (array,
map, set, byte-buffer, string and weak-reference operations, four print functions and
`read_line`). There are no mathematical functions, number parsing, sorting, time, randomness
or file access. The largest rho programs are four stdin-to-stdout text filters under
`demo/`.

**Speed of generated code.** Three kernels written three times with the same algorithm, in
rho, in Rust and in JavaScript. Best of 5 on Node 24.1.0 (V8), Apple M4 Pro; Rust 1.92.0 at
`-O` for wasm32-unknown-unknown. All three agree on the result; the FIR agrees bit for bit.

| Kernel | rho | Rust → wasm | JavaScript | rho ÷ Rust | rho ÷ JavaScript |
| --- | --- | --- | --- | --- | --- |
| Mandelbrot, 1600×1000, up to 255 iterations (scalar `f64`) | 240 ms | 262 ms | 242 ms | 0.9 | 1.0 |
| 32-tap FIR over 2 million `f32` samples | 250 ms | 18 ms | 62 ms | 13.6 | 4.0 |
| Luma reduce over an RGB byte buffer, 1920×1080, 20 frames | 217 ms | 26 ms | 45 ms | 8.4 | 4.8 |

On wasmtime 40.0.0 the rho ÷ Rust ratios are 1.1, 5.8 and 7.4. The rho modules are 3.2 KB,
7.1 KB and 3.7 KB.

Scalar loops are at parity. Loops that read arrays or byte buffers element by element — the
shape of every image, audio and video kernel — are 8 to 14 times behind Rust and 4 to 5
times behind JavaScript. The cause is visible in the emitted code: every element access is a
call into a runtime function instead of an inlined load, and every intermediate value
round-trips through a local. In today's terms: one luma pass over a 1080p frame costs rho
10.8 ms, which is 65% of a 60 fps frame budget; Rust takes 1.3 ms.

**Gaps verified against the current compiler.**

- Integers wrap silently on overflow (`i32` maximum plus one gives the minimum); there is no
  checked, wrapping or saturating form.
- Division by zero surfaces as a bare JavaScript `RuntimeError` naming a wasm function index
  and byte offset. No runtime failure carries a rho source location.
- Recursion depth is whatever the engine allows (about 7,800 small frames on Node, about
  1,900 with ten locals; about 32,700 and 16,400 on wasmtime).
- No mathematical functions; `%` accepts integers only; `byte` cannot be cast to a float;
  string literals have no `\u` escape; indexing is by method only.
- No slices, fixed-size arrays, module-level mutable state, unsigned integers besides
  `byte`, iterators, derived implementations or associated items. A `string` cannot be built
  from bytes.
- Reading a character by position decodes from the start. 200,000 reads of the last
  character take 0.19 s on a 1,000-character string and 13.4 s on a 100,000-character one;
  the same number of reads of the first character take 0.08 s.
- `rho run` reads all of standard input before the program starts, and `read_line` drops the
  carriage return of a CRLF pair and shows an invalid byte as U+FFFD.
- The playground compiles one source string; language-server rename and references work
  within one document; the manifest has no dependencies; nothing is published to npm.

## Milestones

| Stage | Goal | Sections |
| --- | --- | --- |
| 0 | Measure and lock the baseline: kernel suite, size budgets, engine matrix | 11 |
| 1 | Modules a host can call, small and fast enough to be worth calling | 1, 3, 4 |
| 2 | Typed, two-way interop, packaged for TypeScript projects | 2, 3, 8, 10 |
| 3 | Fast: numeric and data-layout features of the language | 4, 5 |
| 4 | A real standard library | 5, 6 |
| 5 | Real-time, threads and SIMD | 7 |
| 6 | A platform library per scenario | 9 |
| 7 | Reliability and developer experience | 8, 11 |
| 8 | Stability, documentation, release gates | 12 |

Each stage is validated by a scenario in section 13 that uses only what the stage shipped.

## 1. Modules a host can call (stage 1)

A compiled module becomes a library, not only a program.

- [ ] **Exported functions.** Any top-level function can be exported, with parameters and a
  result, next to today's program entry. Scalars and byte or primitive buffers come first;
  the full type mapping arrives with section 2.
- [ ] **Library build.** A build with no entry point, no `_start` and no WASI imports: only
  the exported functions, memory, and what they reach.
- [ ] **Program build stays.** The WASI command form remains for command-line tools, and one
  project can produce both forms.
- [ ] **Host functions declared in rho.** A function the host provides is declared with a
  typed signature and called like any other; the compiler emits the import. Declarations are
  grouped by namespace, and an import may be optional with a rho fallback.
- [ ] **No non-standard import by default.** Retire the unconditional `rho.oom`. Out of
  memory is reported through a mechanism every host understands: a trap that carries a
  message in the program build, an optional host hook in the library build, and nothing at
  all in a module that does not allocate. A module then runs unmodified on plain
  `wasmtime run`, on Node's WASI and in a browser with an empty import object.
- [ ] **Instance contract.** Define and test what a trap or an out-of-memory abort inside an
  exported call leaves behind: either the instance stays usable, or it is marked unusable and
  the next call fails with a clear error. Today only the out-of-memory abort is specified.
- [ ] **Several instances.** Two instances of one module, in a page or in two workers, never
  share state. Anything module-level is per instance.
- [ ] **Synchronous instantiation.** The glue can compile and instantiate an already-fetched
  module without streaming, which AudioWorklets and workers need.
- [ ] **Memory configuration.** Initial size, maximum size, growth policy and a fixed-size
  mode are set at build time and reported to the glue.
- [ ] **Module metadata.** A name section with function names for profilers, the rho version
  and a build identifier, and an ABI version the glue checks, so a mismatched glue and module
  fail loudly instead of corrupting memory.
- [ ] **Quick start on baseline tiers.** Keep functions small enough that engines compile
  them fast. Record compile, instantiate and first-call time per engine in the lab of
  section 11.

Exit criteria:

- JavaScript calls an exported function with arguments of every supported type and reads
  back every supported result type, in Node and in Chrome, Firefox and Safari.
- A module without I/O loads with an empty import object and runs on plain `wasmtime run`.
- For every kernel in the suite, the analyzer of section 3 lists exactly the functions
  reachable from the exports.

## 2. JavaScript and TypeScript interop (stage 2)

Beyond exporting a function: rich values in both directions, callbacks, asynchronous calls,
errors and generated types, so that a TypeScript project uses a rho package like a native
TypeScript module and rho uses the browser and npm like a library.

### 2.1 Value mapping

One defined table, documented, with a round-trip test per cell.

- [ ] **Scalars.** `i32`, `f32`, `f64` and `byte` map to JavaScript numbers; `bool` to
  boolean; the unit type to `undefined`. `char` maps either to its code point or to a
  one-character string, by configuration.
- [ ] **64-bit integers.** `i64` maps to `bigint` by default (exact), with opt-in alternatives:
  a number, checked or wrapping, and a pair of 32-bit halves. Bulk data maps through
  `BigInt64Array`. Measure conversion cost per engine before fixing the default.
- [ ] **Strings.** UTF-8 inside rho, UTF-16 outside, with one defined rule for unpaired
  surrogates and invalid bytes: replace or reject, never silently corrupt.
- [ ] **Buffers and primitive arrays.** Two modes, chosen per parameter: a copy, which is
  safe; and a zero-copy typed-array view over the module's memory, which is fast. Views are
  valid until a call that may grow memory; the glue tracks growth and re-creates views.
- [ ] **Records and variants.** A struct becomes a plain object, field by field, nested
  included. An enum becomes a tagged object (variant name plus payload), or a string for
  variants without payload. A tuple becomes a fixed-length array.
- [ ] **Absence and failure.** `Option` becomes `null` or `undefined`, by configuration.
  `Result` either throws a typed error carrying the converted payload or returns a result
  object, by configuration.
- [ ] **Collections.** Arrays of non-primitives, maps and sets convert to their JavaScript
  counterparts by copy. Large or frequently used collections should cross as handles (next
  item) instead.
- [ ] **Handles.** A value that must not be copied — a large buffer, stateful object,
  closure or trait object — crosses as a handle: a JavaScript object wrapping the pointer,
  with methods, an explicit release method, `Symbol.dispose` support, and a
  `FinalizationRegistry` fallback. Its generated type is a class or interface.
- [ ] **Callbacks into rho.** A JavaScript function passed where rho expects a function type
  becomes a callable rho function value. A rho closure passed out is callable from
  JavaScript, and its captured environment stays alive until the handle is released.
- [ ] **JavaScript references inside rho.** A type for opaque JavaScript values (an event
  target, an `AudioNode`, a canvas) that rho can store in its own data structures and use
  through declared members, without any garbage-collected wasm objects.
- [ ] **Validation at the boundary.** Every argument from JavaScript is checked — type,
  integer range, byte range, character validity, lengths — and fails with a `TypeError`
  naming the parameter. NaN and infinity have a stated rule per parameter.

### 2.2 Calling JavaScript from rho

- [ ] **Declared externs.** Free functions, methods, constructors, getters, setters and
  static members, with types. Rules for `this` and for overloaded names.
- [ ] **Exceptions become values.** A JavaScript exception becomes `Result` with the `?`
  operator, carrying message, name, code and stack. A trap mode is available.
- [ ] **Dynamic values.** An untyped JavaScript value type for code with no declaration:
  property access, calls, conversions, and type tests.
- [ ] **Property and index access.** Reading and writing properties and computed keys,
  constructing with `new`, deleting, and the type tests a host API needs.
- [ ] **Iteration.** JavaScript iterables consumed by `for`, and rho values exposed as
  JavaScript iterables.
- [ ] **Asynchronous calls.** A Promise-returning extern can be consumed from rho in two
  ways: a callback or continuation form that works everywhere, and direct await-style code
  on engines with JavaScript Promise Integration. The same rho source lowers to whichever
  the target supports.
- [ ] **Console and errors.** Logging to the console with structured values, and reporting
  uncaught problems from inside callbacks to the host.
- [ ] **String cost.** ASCII fast path, cached encoders, and JS-side interning of strings
  that cross repeatedly.

### 2.3 Calling rho from TypeScript

- [ ] **Generated declarations.** Every exported item gets a `.d.ts` with exact types:
  structs as interfaces, enums as discriminated unions, `Option` and `Result` per the chosen
  mapping, function types as function types, generics as generics. Doc comments carry over.
  The output compiles under `strict` and contains no `any` unless asked for.
- [ ] **Ergonomic signatures.** Optional and default parameters, a named-argument object for
  functions with many parameters, and an asynchronous variant of long-running exports that
  runs them in a worker and returns a Promise.
- [ ] **Errors from rho.** Traps become a typed error with a rho source location; an `Err`
  payload becomes a typed error carrying converted data.
- [ ] **Event handlers.** A rho function works directly as an event listener or request
  handler, with arguments and `this` converted by rule.
- [ ] **Import like a module.** A `.rho` file is imported from a `.ts` module by path, with
  types resolved for the editor and the bundler building it (section 10).

### 2.4 Tooling for interop

- [ ] **rho to TypeScript.** Declaration generation runs as part of the build.
- [ ] **TypeScript to rho.** From TypeScript declaration files — the browser's own and
  npm packages' — generate typed extern declarations, but only for the members a project
  uses. Rules for types rho cannot express: other unions and `any` become the dynamic value
  type, Promises become the asynchronous surface.
- [ ] **Version checks.** Generated glue, declarations and module carry the same ABI version
  and refuse to work together when it differs.
- [ ] **Interop tests in real engines.** The mapping table's round-trip tests run in Node,
  Chrome, Firefox and Safari, not only in Node.

Exit criteria:

- A TypeScript project under `strict` uses a rho package through generated declarations,
  passes buffers both ways in both modes, receives callbacks and typed errors, and a wrong
  call is rejected by the TypeScript compiler.
- rho calls a browser API and an npm package through generated extern declarations, with a
  thrown JavaScript exception caught as a `Result`.
- Every cell of the mapping table has a round-trip test that passes in all supported
  engines.
- Per-call overhead and per-byte cost of each mapping are measured and published.

## 3. Tree-shaking (stages 1 and 2)

Unused code disappears at three layers, and it is a tested contract at each.

- [ ] **Reachability from exports.** Exported functions are roots. Everything unreachable —
  functions, generic instantiations, runtime helpers, string-pool entries, tables — is
  dropped. Uncalled functions and the runtime helpers only they need are already left out,
  with `main` as the only root: adding two uncalled functions that use maps, arrays and
  strings leaves the module at 3 functions. Extend that to the export list.
- [ ] **Literals of dropped code.** A dropped function's string literals are still emitted:
  an uncalled function with a one-character literal adds 33 bytes, with a 34-character one
  61 bytes. Reachability must cover the string pool and other data.
- [ ] **Runtime on demand.** A tested invariant per kernel: a module that does not print
  contains no formatter; one without floats contains no float code; one without strings
  contains no string helpers.
- [ ] **Library units compile independently.** Each library module contributes code only when
  used. Lookup tables — digits, checksums, Unicode — are included only when referenced.
- [ ] **Features per unit.** Each library unit offers switches that trade size for
  capability, for example shortest round-trip float formatting against fixed precision.
- [ ] **Instantiation sharing.** Generic code is produced only for type arguments in use
  (true today) and shared between instantiations with the same layout.
- [ ] **Clean data.** String-pool deduplication, constant folding, no repeated constants;
  data and code are reported separately.
- [ ] **Glue that bundlers can shake.** The generated JavaScript is pure ES modules marked
  free of side effects, one wrapper per export, with the shared runtime in a small module.
  A bundler drops the unused wrappers, and the wasm file is fetched by the first wrapper
  actually used. Type-only and constant-only exports ship no runtime code.
- [ ] **Dependencies contribute only what is used.** An unused dependency adds nothing; a
  transitive import pulls in only what is referenced. This holds through precompiled
  dependencies (section 10).
- [ ] **Size analyzer.** A build option reports size per function, per library unit and per
  data block, and the chain of reasons an item was kept — the answer to "why is this in my
  module?".
- [ ] **Size budgets in CI.** Per-kernel budgets fail the build when a module grows beyond a
  stated margin (the three baseline kernels are 3.2 to 7.1 KB today).
- [ ] **Optional post-processing.** A release build may run Binaryen's `wasm-opt` when it is
  installed on the developer's machine. It is never required and never runs in the browser
  compiler; the compiler's own optimizer must deliver the main gains.
- [ ] **Several entry points.** One project can build several modules that share nothing
  unless they import it, or that share one runtime module.
- [ ] **Inline small modules.** Below a configurable size a module can be embedded in the
  glue as base64 to save a request.

Exit criteria:

- For every kernel, the kept set reported by the analyzer equals the set reachable from the
  exports.
- A project that uses one export gets a glue bundle with one wrapper.
- Adding an unused library unit to a project leaves the output bytes unchanged.

## 4. Code generation and performance (stages 1 and 3)

Target: element-access kernels within 1.5× of Rust on V8; scalar parity kept.

- [ ] **Inline element access.** `Array`, `Bytes`, `Map` and `Set` accessors become
  bounds-checked loads and stores in place, with no call per element. This is where the 8 to
  14× of the baseline is.
- [ ] **Local cleanup.** A pass over the emitted instructions removes the round trips
  through temporaries and reuses slots.
- [ ] **Inlining.** User functions and small runtime helpers are inlined under size and
  speed budgets, with always-inline and never-inline attributes.
- [ ] **Loops.** Loop-invariant loads and bounds checks hoisted, induction variables
  recognized, strength reduction, loop unswitching, and bounds checks eliminated by range
  analysis.
- [ ] **Unchecked access.** Explicit unchecked indexing and views for hot loops. Out-of-range
  access still cannot corrupt memory outside the wasm sandbox; whether it traps or is
  undefined is decided in section 14.
- [ ] **Bulk memory.** Buffer copy, clear and resize use the bulk-memory instructions.
- [ ] **Floats.** No needless widening and narrowing, a bit-cast between float and integer,
  a documented NaN rule, and fused multiply-add only where asked for.
- [ ] **Integers.** Shift masking, the right sign or zero extension, multiplication by
  constants, and good 64-bit arithmetic.
- [ ] **Tail calls.** On engines with the tail-call proposal, use it instead of the current
  rewrite into a loop, which bails on some shapes and above a size limit; keep the rewrite as
  the portable fallback.
- [ ] **Indirect calls.** Evaluate typed function references for closures and `dyn` dispatch
  in place of table-index calls, with a portable fallback.
- [ ] **Closures without allocation.** A closure that captures nothing is a plain function
  reference; vtables are shared between instantiations.
- [ ] **Less reference counting.** Borrowing accessors that read an element without
  incrementing its count, elision of paired increment and decrement, and an analysis for
  values that provably stay local. The RC balance verifier keeps checking every transform.
- [ ] **Baseline-tier friendliness.** Many kernels run short and never reach the optimizing
  tier. Keep functions and local counts small, and track time to first result on each engine.
- [ ] **Optimization levels.** None, size and speed, each with defined semantics; a debug
  build with overflow and bounds checks that a release build omits.
- [ ] **Compile-time budget.** The compiler stays fast enough for the in-browser playground
  and produces identical output for identical input.

Exit criteria:

- On V8 the FIR and luma kernels are within 1.5× of Rust and Mandelbrot within 5%; results
  stay bit-identical to the reference.
- No kernel's module grows beyond its size budget after optimization.
- The compiler's own test time stays within the repository's budget.

## 5. Language features for demanding code (stages 3 and 4)

### Numbers

- [ ] **Unsigned and narrow integers.** `u16`, `u32`, `u64`, and signed 8- and 16-bit types,
  with correct wrap, shift and conversion rules.
- [ ] **Explicit overflow forms.** Checked operations that return `Option`, and wrapping and
  saturating operations, next to today's silent wrap. Debug builds trap on overflow.
- [ ] **Bit utilities.** Rotate, bit count, leading and trailing zeros, byte swap, bit-field
  extract and insert, and unaligned 16-, 32- and 64-bit loads and stores in either byte
  order — the basis of all protocol and codec work.
- [ ] **Float operations.** Float remainder, min and max with a stated NaN rule, floor,
  ceiling, truncation, the four rounding modes, absolute value, copy sign, square root, NaN
  and infinity classification, and bit reinterpretation.
- [ ] **Mathematical functions.** Trigonometric, exponential, logarithmic, power and
  hyperbolic functions, with a stated precision: exact where the engine provides them,
  otherwise a rho implementation, and a cross-engine rule for the last bit.
- [ ] **Cast table completed.** `byte` to float, and every missing numeric pair.
- [ ] **Optional numeric types.** Half-precision and bfloat conversion for 10-bit video and
  machine-learning data; fixed-point types; a standard big integer (the JSON demo already
  carries a small one).

### Buffers and data layout

- [ ] **Slices.** Borrowed views over arrays and byte buffers: sub-ranges at no cost, cheap
  passing, and bounds checks hoisted per slice. Safety through the existing move rules, not
  through a borrow checker (decision in section 14).
- [ ] **Fixed-size arrays.** Inline, unboxed, with a compile-time length: the basis for
  vectors, matrices and ring buffers.
- [ ] **Value types.** Small structs of scalars — a pixel, a point, a complex number —
  stored inline and copied, without heap allocation or reference counting.
- [ ] **Inline enums.** `Option` and `Result` over scalars, and small enums, without heap
  allocation.
- [ ] **Packed layout.** Control over field layout so a struct matches a file, wire or GPU
  format exactly.
- [ ] **Full buffer API.** Capacity, reserve, resize, truncate, clear, extend from a slice,
  copy from, split; in-place `set` and preallocation for `Bytes`.
- [ ] **Strided views.** Rows, columns and planes with a stride and pitch, which is how image
  and video buffers arrive.
- [ ] **Pluggable allocators.** An allocator interface with a bump arena that resets (per-frame
  scratch), a fixed-capacity pool, and rules for how each interacts with reference counting.

### Control flow and abstraction

- [ ] **Iterators.** Lazy adaptors — map, filter, zip, enumerate, chunks, windows, fold —
  over ranges, arrays, slices, maps, sets and bytes, compiling to plain loops.
- [ ] **Loop conveniences.** The index in a `for` loop, and labeled break and continue for
  nested loops.
- [ ] **Indexing operator.** Overloadable indexing for user types, and plain indexing syntax
  for arrays.
- [ ] **Conversion traits.** User-defined conversions invoked by a cast.
- [ ] **Derived implementations.** Compiler-generated equality, ordering, hashing (so user
  types work as map keys), debug printing and cloning.
- [ ] **Associated items and constants.** Associated types and constants, and compile-time
  evaluation to build lookup tables at build time instead of at start-up.
- [ ] **Trait objects completed.** Objects over traits that use the self type or operators,
  upcasting, and downcasting.
- [ ] **Default and super traits.** Default method bodies and supertraits.
- [ ] **Stack safety.** A depth check so runaway recursion fails with a rho error naming the
  source location, and a configurable stack size where the engine allows it.

### Strings and text

- [ ] **Unicode escapes.** A `\u` escape in string and character literals.
- [ ] **Strings from bytes.** Conversions both ways: validated and lossy, with the rule
  stated.
- [ ] **Constant-time character access.** Position-based access without walking from the
  start, or an indexing structure for non-ASCII strings.
- [ ] **A text library.** Search, split, join, trim, replace, compare, case mapping with
  optional tables, and byte indexing with validation.

### Errors and panics

- [ ] **Runtime failures with locations.** Out-of-bounds access, division by zero, stack
  overflow and failed casts report a rho file, line and column in every engine.
- [ ] **Assertions.** Assertions with a message, equality assertions, debug-only assertions,
  and an unreachable marker with a message.
- [ ] **Panics.** A panic with message and location, a hook for logging, and a stated rule
  for what a panic leaves behind.
- [ ] **Error context.** Adding context to an error on the way up, and a backtrace in debug
  builds.

### Modules and packages

- [ ] **Named modules and re-exports.** Today nothing is re-exported; a package needs to
  present one front.
- [ ] **Visibility.** Public and private items, with the private ones unreachable from
  outside and therefore shakable.
- [ ] **Aliases.** Short names for qualified paths.
- [ ] **Conditional compilation.** Build-time selection by target and by engine feature —
  SIMD, threads, tail calls, Promise Integration — each with a fallback.
- [ ] **Attributes and doc comments.** Used by export marking, binding generation and
  documentation.

Exit criteria:

- Every item above has a test that compiles and runs, and each numeric operation has a
  bit-exactness test against a reference.
- A pixel kernel written with value types, slices and iterators compiles to code with no
  heap allocation and matches the Rust reference bit for bit.
- The debug build reports every injected failure with a rho source location.

## 6. Standard library (stage 4)

A set of independent, versioned, documented units, each included only when used. The four
`demo/` tools become its first serialization units.

- [ ] **Core.** `Option` and `Result` combinators, iterator types, conversions, hashable key
  support for user types.
- [ ] **Collections.** Array sorting (stable and by key), binary search, dedup, retain,
  concatenation; map entry updates in place; a double-ended queue; a priority queue; an
  ordered map; a bit set.
- [ ] **Byte buffers and bit streams.** Little- and big-endian readers and writers, a cursor,
  a single-producer single-consumer ring buffer, a bit-level reader and writer for codecs.
- [ ] **Text.** The text library of section 5, UTF-8 validation, UTF-16 and Latin-1
  conversion, number parsing with exact float conversion.
- [ ] **Formatting.** One formatting facility: width, precision, alignment, radix and sign;
  shortest round-trip (exists), fixed and exponent float forms; debug formatting for every
  type including user types.
- [ ] **Mathematics.** The operations of section 5 as library functions where the engine does
  not provide them.
- [ ] **Hashing and checksums.** FNV, xxHash, SipHash, CRC-32 and CRC-64, Adler-32.
- [ ] **Randomness.** Seeded generators, distributions, and secure randomness through the
  host.
- [ ] **Time.** Durations, a monotonic clock through the host, timestamps, and optional
  RFC 3339 formatting and parsing.
- [ ] **Logging and diagnostics.** Log levels, a pluggable logger that calls into the host,
  memory statistics, and a public leak-check API for tests.
- [ ] **Serialization formats.** JSON, CSV and INI promoted from `demo/`; Base64 and
  hexadecimal; optional CBOR, MessagePack and TOML.
- [ ] **Testing support.** Assertions with messages and locations, approximate equality for
  floats, property-based testing with seeded generators, and a benchmark harness with
  statistics.
- [ ] **Optional codecs.** Deflate and inflate in the zlib format (needed for PNG and for
  interoperating with the browser's compression streams), PNG and GIF decoding, WAVE and
  AIFF files, MIDI files.
- [ ] **Per-unit quality bar.** Each unit ships with its tests, a documented determinism rule
  (iteration order, floating-point results), examples that are compiled by the test suite,
  and a semantic version.

Exit criteria:

- Each unit is listed by the size analyzer as a separate item and contributes zero bytes to
  projects that do not use it.
- The four `demo/` tools run unchanged on top of the library units.
- The documentation site covers every public item of every unit.

## 7. Real-time, threads and SIMD (stage 5)

### Real-time

- [ ] **No allocation in the audio callback.** Functions marked real-time are checked
  statically: a warning when one may allocate or grow memory. Memory is grown once at
  start-up.
- [ ] **Preallocated everything.** Buffers, voices and state are allocated at initialization
  and reused; frame pools for video (section 9).
- [ ] **Bounded execution.** A documented worst-case time for each real-time library
  routine, and a benchmark that checks it.
- [ ] **No blocking, no locks.** Communication with the main thread through lock-free
  structures only.

### Threads

- [ ] **Shared memory.** A build with a shared linear memory, which needs cross-origin
  isolation in the page; the glue detects it and falls back to a single-thread build.
- [ ] **Atomics.** All widths, read-modify-write operations and fences, with the memory
  orderings explained in the documentation.
- [ ] **Type rule for sharing.** Reference-counted values never cross a thread boundary. Only
  plain data in shared memory, atomics, and types explicitly marked shareable.
- [ ] **Parallel loops.** A data-parallel loop over rows, tiles or frames, with work
  stealing, and results identical to the single-thread run.
- [ ] **Lock-free queues.** Single- and multi-producer queues for audio and frame pipelines,
  with a waiting mechanism that works where `Atomics.waitAsync` is missing.
- [ ] **Thread pools and task pools.** Worker creation, module cloning and task dispatch from
  the glue.
- [ ] **Cancellation and time-slicing.** Cooperative cancellation points, yielding for long
  tasks so the page stays responsive, and termination of a runaway kernel by ending its
  worker.

### SIMD

- [ ] **Vector types.** 128-bit vectors with lanes of each numeric type: splat, extract,
  replace, loads and stores including unaligned.
- [ ] **Vector operations.** Arithmetic, comparison and selection, shuffles, bit select,
  narrowing and widening, dot product, min and max, and reductions where available.
- [ ] **Vector wrappers in libraries.** SIMD versions of the hot routines of section 9, each
  tested for exact agreement with its scalar version where the operation is exact.
- [ ] **Relaxed SIMD.** Optional, where the engine has it, with a defined fallback.

### Platform support

- [ ] **64-bit memory.** Evaluate memory64 for working sets above 4 GB and record which
  engines have it.
- [ ] **Engine matrix.** Record, per engine and minimum version, support for bulk memory,
  reference types, SIMD, relaxed SIMD, threads, tail calls, Promise Integration, memory64 and
  `Atomics.waitAsync`. Build targets derive from it and it is published.

Exit criteria:

- An AudioWorklet built from rho runs a minute of simulated callbacks with zero allocations
  and zero memory growth.
- A tiled image kernel runs on four workers with near-linear speed-up and a result identical
  to the single-thread run.
- Each SIMD routine matches its scalar version exactly where the operation is exact, and
  within a stated tolerance otherwise.

## 8. Reliability in long-running pages (stages 2 and 7)

- [ ] **Error locations everywhere.** A failure inside an exported call reaches JavaScript
  as an error with a rho file, line and column, in every supported engine, with rho and
  JavaScript frames interleaved in the stack.
- [ ] **Reference cycles.** Reference counting cannot free a cycle. Provide: a leak detector
  that lists live objects by type and allocation site in debug builds; tests that end every
  interactive scenario with zero live objects; and guidance on ownership. Evaluate an
  opt-in cycle collector run by the host when the page is idle.
- [ ] **Cycles across the boundary.** A rho closure stored in a JavaScript object that the
  closure also references can never be freed by either side. Define the ownership rule,
  make explicit release the default, and test the fallback.
- [ ] **Use after release.** A handle used after release fails with a clear error in debug
  builds instead of reading freed memory.
- [ ] **State after a failure.** Whether an instance is reusable after a trap or a panic is
  specified and tested (see section 1).
- [ ] **Engine without a feature.** The glue checks the engine at start-up and reports a
  missing feature clearly.
- [ ] **Observability.** A log bridge to the console, timing marks in the browser's
  performance timeline, allocation counters, and memory statistics.
- [ ] **Soak tests.** Minutes of simulated audio callbacks, thousands of frames, and a
  long-lived interactive page, each ending with zero live objects and no memory growth.
- [ ] **Boundary fuzzing.** Malformed input to every exported function produces a
  `TypeError`, never a trap or corruption. Fuzz the glue and the runtime as the compiler is
  fuzzed today.
- [ ] **Safety claims stated precisely.** What is guaranteed (bounds checks, the wasm
  sandbox, the RC verifier) and what is not (cycles, use after release), written down and
  tested.
- [ ] **Reproducible builds.** Identical input gives byte-identical output, checked in CI.
- [ ] **Small trusted base.** The compiler keeps its zero runtime dependencies; each new
  dependency in any package is justified in the changelog.

Exit criteria:

- Every runtime failure observed from JavaScript carries a rho source location in all
  supported engines.
- Every soak test ends with zero live objects and no memory growth.
- The boundary fuzzer finds no trap and no corruption over its full seed range.

## 9. A platform library per scenario (stage 6)

Each subsection is a general library plus typed bindings to the host API, with its own tests
on recorded data. The host owns the device — the canvas, the audio graph, the decoder, the
port. rho owns the computation and the bytes.

### Canvas 2D

- [ ] **Pixel buffers.** Views over wasm memory as `ImageData` in both directions, with a
  stated lifetime rule for zero-copy hand-off, and the RGBA byte order and alpha rule
  documented.
- [ ] **Workers and offscreen canvases.** Processing in a worker and handing the result back
  as an image bitmap.
- [ ] **Host decode and encode.** Getting pixels in through `createImageBitmap` and out
  through the offscreen canvas, so rho never decodes JPEG or PNG unless it wants to.
- [ ] **Image library.** Pixel formats (RGB, RGBA, BGR, gray, 8- and 16-bit); YUV to RGB with
  range and matrix; premultiply and unpremultiply; resampling (nearest, bilinear, bicubic,
  Lanczos); box and Gaussian blur; convolution; edge detection; morphology; threshold;
  histograms; brightness, contrast, gamma and levels; hue and saturation; sRGB, linear and
  OKLab conversions; Porter-Duff compositing; ordered dithering; lines, rectangles and
  filled polygons with anti-aliasing.
- [ ] **Regions and tiles.** Processing a rectangle of a larger buffer, and tiles in
  parallel.
- [ ] **Wide-gamut and high-dynamic-range canvases.** Evaluate 16-bit float pixel buffers.

### WebGL, WebGL2 and WebGPU

- [ ] **GPU buffer layouts.** Packed structs that match vertex formats, uniform blocks and
  storage buffers exactly.
- [ ] **Upload paths.** Typed-array views over wasm memory passed to buffer and texture
  uploads, and output written into mapped ranges.
- [ ] **Graphics math.** 2-, 3- and 4-component vectors, 3×3 and 4×4 matrices, quaternions,
  affine and projective transforms, bounding volumes, SIMD variants, and half-float
  conversion.
- [ ] **Content generation.** Meshes, terrain, textures, normal maps and lookup tables,
  generated on the CPU.
- [ ] **CPU-side simulation.** Particles, crowds, cloth and sorting for transparency, feeding
  the GPU each frame.
- [ ] **Culling and skinning.** Frustum and occlusion culling, and skinning where the GPU
  path is unavailable.
- [ ] **Division of labour documented.** When to compute in rho and when in a GPU compute
  shader.

### Web Audio

- [ ] **Worklet glue, generated.** The processor class, its registration and the node on the
  main thread are generated, so the author writes only signal code.
- [ ] **The callback.** Inputs, outputs and parameter arrays handed to rho as views; sample
  rate, current time and frame count available.
- [ ] **Control and state.** Typed messages over the port, parameter changes without
  allocation, state save and restore.
- [ ] **A module that loads in a worklet.** No WASI imports and no non-standard import,
  because the worklet scope provides neither.
- [ ] **Audio DSP library.** Biquad filters; FIR and IIR design; FFT and inverse; STFT with
  overlap-add; oscillators with band limiting and wavetables; envelopes; LFOs; delay lines,
  echo and reverberation; compressors and limiters; waveshaping; mixers and panning;
  resamplers; noise generators; meters; optional convolution reverberation.
- [ ] **Voice management.** Note events to voices with pooled allocation.
- [ ] **Offline rendering and analysis.** The same code in an offline context, with analysis
  results delivered as typed data.
- [ ] **Main-thread exchange.** Ring buffers for parameter streams and meters, with and
  without shared memory.
- [ ] **Glitch detection.** A benchmark that measures callback overrun and reports it.

### Video with WebCodecs

- [ ] **Frames in and out.** Planes copied from a `VideoFrame` into wasm memory and a new
  `VideoFrame` built from wasm memory, with coded and visible sizes, strides and rotation
  handled.
- [ ] **Pixel formats.** Planar and semi-planar YUV, packed RGB, with and without alpha;
  optional 10-bit formats.
- [ ] **Colour.** Matrix, range and primaries converted correctly; high-dynamic-range
  metadata passed through untouched.
- [ ] **Video library.** Colour conversion, scaling per plane, compositing and overlays,
  deinterlacing (optional), format packing.
- [ ] **Frame pools.** Buffers per format allocated once and reused, with strict ownership of
  frame objects so they are closed exactly once.
- [ ] **Real-time budgets.** Frame-time benchmarks per resolution and frame rate, with
  targets set from the baseline measurements.
- [ ] **Pipelines in workers.** Decode, process and encode chained in a worker, with
  backpressure from the encoder queue.
- [ ] **Camera and screen capture.** Streams from a track processor in, processed frames out.
- [ ] **Audio alongside.** `AudioData` planes converted and processed with the audio library.
- [ ] **Timestamps.** 64-bit microsecond arithmetic with a stated wrap rule.

### Web Serial, WebUSB, Web MIDI, Web Bluetooth, WebHID

- [ ] **Stream reassembly.** Reads split anywhere, including inside a frame or a character:
  a byte ring buffer with framing, resynchronisation and timeouts.
- [ ] **Schema-first codecs.** Describe a frame layout once; get the encoder and decoder in
  rho and the matching TypeScript types.
- [ ] **Protocol toolkit.** Variable-length integers, tagged fields, byte stuffing, checksums,
  request and response matching, packet reassembly.
- [ ] **Text.** Incremental UTF-8 decoding in rho, with the carriage-return and end-of-input
  rules that `read_line` lacks today.
- [ ] **USB.** Setup and transfer packets, descriptor parsing.
- [ ] **MIDI.** Channel messages, system exclusive, and file import.
- [ ] **Bluetooth.** Attribute layouts and notification parsing.
- [ ] **Throughput.** Multi-megabyte-per-second paths benchmarked on real devices where
  available.
- [ ] **Virtual devices in tests.** Recorded byte streams drive the decoders in CI.

### Other host APIs (lower priority)

- [ ] **Network.** Binary frames for WebSocket and Web Transport, and request and response
  bodies.
- [ ] **Files.** Streaming large files from the File System Access API: hashing, format
  detection, indexing.
- [ ] **Compression streams.** Interoperating with the browser's own compression.
- [ ] **Cryptography.** The host's Web Crypto for standard algorithms; rho for what the host
  lacks, with the throughput comparison published.
- [ ] **Persistence.** Converting rho state to and from structured-cloneable values for
  IndexedDB.

Exit criteria:

- Each scenario has a library-level test suite on recorded data with golden results.
- Each host-API binding is generated from the browser's own type declarations and compiles
  in the playground's type checker.
- Every benchmark in this section is tracked in the lab of section 11.

## 10. Toolchain and packaging (stages 2 and 7)

- [ ] **Web build output.** One command produces the wasm module, the ES-module glue, the
  `.d.ts` files and a `package.json` with an exports map, a `sideEffects` flag of false and a
  types entry.
- [ ] **Targets.** Browser, web worker, bundler, Node, Deno, the bare library module and the
  WASI command; several can ship in one package.
- [ ] **Bundler integration.** Plugins for Vite, Rollup, webpack and esbuild that compile
  `.rho` imports, give the editor their types, and handle development and release builds.
- [ ] **Works without a bundler.** Plain ES-module imports in the browser.
- [ ] **npm.** Publishing rho packages and consuming them from npm projects, end to end.
- [ ] **Project templates.** One command per scenario: a TypeScript project that calls rho
  and runs.
- [ ] **Dependencies.** Versioned dependencies in the manifest, resolution from a registry or
  from git, a lockfile, workspaces, offline builds and a cache.
- [ ] **Precompiled dependencies.** A package can ship checked intermediate code with type
  signatures, so dependents do not recompile it; reachability analysis still shakes it.
- [ ] **Incremental and parallel builds.** Invalidation by file and by function, a watch
  mode, a build cache, and scaling tests up to very large code bases.
- [ ] **API stability tooling.** A check that compares a package's public API between
  releases and classifies each change against semantic versioning.
- [ ] **Documentation generator.** API reference from doc comments, with examples that the
  test suite compiles.
- [ ] **Linter.** Warnings for discarded results, allocation in real-time functions,
  patterns that form reference cycles, float equality, and unchecked conversions.
- [ ] **Command-line tools.** Byte-level standard input and output, streaming input instead
  of reading it all first, arguments and environment, and machine-readable diagnostics.
- [ ] **Playground.** Several files, the library units, a JavaScript panel that calls exported
  functions, a view of the module's size breakdown, and a download of the module.
- [ ] **Language server across files.** Rename and references across the project, go to
  definition into dependencies and the library, and completion for extern declarations.
- [ ] **VS Code extension** published to the Marketplace.

Exit criteria:

- A new project reaches a working TypeScript page that calls rho through one documented
  sequence of commands, without reading the compiler's source.
- A package is published to npm and consumed by a separate bundler project.
- Build time for the largest test project stays within a stated budget.

## 11. Developer experience (stages 0 and 7)

- [ ] **Kernel suite in the repository.** The three baseline kernels and more — FFT, image
  resize, a hash, JSON parsing — written in rho, Rust and JavaScript, with results checked
  against each other.
- [ ] **Performance lab.** The suite runs on V8, JavaScriptCore and SpiderMonkey, and on
  wasmtime; results are recorded per commit and regressions are flagged.
- [ ] **Start-up tracking.** Download, compile, instantiate and first-call time per engine
  and per kernel.
- [ ] **Memory tracking.** Peak memory and number of growths per kernel.
- [ ] **Name section.** Function names visible to profilers (section 1).
- [ ] **Source maps.** Breakpoints, stepping and stack traces in rho source in the browser
  developer tools.
- [ ] **Debug information for native tooling.** Evaluate DWARF sections for wasmtime and Node
  debuggers, as an optional build output.
- [ ] **Inspecting values.** Viewing rho structs and enums in the debugger where the engine
  supports it.
- [ ] **Profiling guide.** How to read a profile of a rho module, with allocation counting
  from the runtime.
- [ ] **Tests in real engines.** The same glue used in production runs the test suite of a
  package in Chrome, Firefox and Safari, with golden files for images, audio and frames and
  tolerance-based assertions.
- [ ] **Editor features.** Inlay hints, semantic highlighting, quick fixes for common
  diagnostics, and generated bindings shown before they are written.
- [ ] **Learning material.** A guide covering the language, interop and each scenario; tested
  recipes; migration guides; and a "why is my module slow or large" walkthrough built on the
  analyzer and the lab.

Exit criteria:

- Breakpoints in rho source work in Chrome's developer tools.
- The kernel suite runs on three browser engines with results recorded per commit.
- A new contributor runs the suite and the browser tests with one command.

## 12. Documentation, stability and release gates (stage 8)

- [ ] **Accurate wording.** The README and `demo/README.md` call the demo tools "production
  programs" and "the production proof". Replace that wording with what they are — verified
  command-line tools — until the gates below are met.
- [ ] **Status section.** Keep the tested "works" and "does not exist yet" lists, and add the
  engine matrix, the performance tables and the size tables produced by CI.
- [ ] **Semantic versioning.** For the language, the library and the ABI between module and
  glue: what counts as breaking, how deprecation works, and how long old versions are fixed.
- [ ] **Language editions.** A mechanism for introducing corrections to the language without
  breaking existing code.
- [ ] **Roadmap reconciliation.** State how this list relates to the existing roadmap (0.1
  language gaps, 0.2 compiling rho with rho).
- [ ] **Definition of production-ready.** Written, measurable gates, proposed here:
  - [ ] The interop path of section 2 is used by at least three projects outside this
    repository.
  - [ ] The kernel suite is within 1.5× of Rust on V8 and within a stated bound on the other
    engines.
  - [ ] Every soak test ends clean, and every failure carries a source location.
  - [ ] The documentation covers every public item, with tested examples.
  - [ ] The engine matrix is published and tested in CI.
  - [ ] The security review of the boundary (section 8) is done and its findings closed.
  - [ ] The versioning policy is published and enforced by the stability tooling.
- [ ] **Release process.** Changelog discipline (exists), a checklist per release, and a
  policy for security reports.

Exit criteria:

- The README's claims match tables that CI generates.
- The gates above are either met or listed as not met, with their current numbers.

## 13. Validation scenarios

Each scenario is a TypeScript project that uses only what its stage shipped, through the same
public interop path as any user. Each runs in CI for correctness against golden results and
for its performance budget. If a scenario needs something that is not general yet, the
scenario waits.

| Validates | Scenario | Budget |
| --- | --- | --- |
| Stages 1–2 | A canvas filter driven from TypeScript with zero-copy buffers | A 1080p filter inside one 60 fps frame |
| Stage 3 | The kernel suite re-run on the scenario projects | Ratios of section 4 |
| Stage 5 | A synthesizer and effect rack as an AudioWorklet, with automation and an analyser | Zero overruns in a minute of callbacks |
| Stage 5 | A tiled filter on a worker pool | Near-linear speed-up |
| Stage 6 | A WebCodecs pipeline: decode, process, encode, in a worker | Target frame rate at 1080p and 4K |
| Stage 6 | A CPU particle simulation feeding a WebGPU renderer | Stable frame rate at a stated particle count |
| Stage 6 | A protocol decoder for a real device over Web Serial | Correct decoding of a recorded session |
| Stages 7–8 | Debugging, profiling and a week-long soak of the above | Gates of section 12 |

## 14. Decisions to make

Each is the project owner's call. The preference shown is a proposal.

| Question | Options | Proposed preference |
| --- | --- | --- |
| Boundary format | rho's own thin ABI with generated glue; or WIT and the component model with its JavaScript tooling | Own thin ABI first: full control over zero-copy views and handles, no added runtime. Design it so a WIT layer can be added later |
| 64-bit integers in JavaScript | `bigint`; number; pair of halves | `bigint` by default, after measuring conversion cost per engine |
| `Option` and `Result` at the boundary | `null` or `undefined`; throw or return | `undefined` and throw, both configurable per package |
| Overflow | Silent wrap (today); checked by default; checked in debug builds only | Keep wrap as the default, add explicit forms, trap in debug builds |
| Value types | Inline small structs; or keep every struct on the heap | Inline: it is what makes pixel and vector work competitive |
| Slices in a reference-counted language | Move-based borrowing; runtime checks; no slices | Move-based, using the existing move rules |
| Threads and reference counting | Forbid counted values across threads; per-thread heaps in shared memory; both | Both: forbid, and place heaps in disjoint regions |
| Asynchronous calls | Promise Integration first; callback first | Callback first, Promise Integration where available |
| JavaScript references in rho | Core-wasm reference types; or a table of integer handles | Reference types, with handles as the fallback |
| Reference cycles | Ownership discipline and tooling; or a collector | Discipline and tooling first; collector only if soak tests demand it |
| Binaryen | Optional offline step; never | Optional offline step |
| SIMD surface | Direct mapping to instructions; or higher-level vector types | Direct mapping first, library wrappers on top |
| Unchecked access | Trap; undefined behavior inside the sandbox | Trap in debug builds, undefined inside the sandbox in release |
| Debug format | Source maps; DWARF; both | Source maps first, DWARF optional |
| Supported engines | Minimum versions of Chrome, Firefox, Safari, Node, Deno, wasmtime | Decide after the matrix of section 7 is measured |
| Self-hosting | Before, after, or in parallel with this list | After the boundary and interop stages, which do not depend on it |

## 15. Non-goals

- Garbage-collected wasm objects, and JavaScript objects as rho heap types.
- A JavaScript runtime embedded inside a wasm module.
- A user-interface framework; the DOM stays with JavaScript.
- Audio and video codecs (the host's WebCodecs does that); rho processes pixels and samples.
- Text shaping and layout; the host does that.
- Replacing GPU compute shaders; rho works alongside them.
- Native backends before the WebAssembly story meets the gates of section 12.
