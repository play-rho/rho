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

> Audit note (2026-12-17): this section is the 2026-12-12 snapshot, kept as written.
> The merged tree has moved past it — host-callable exports and externs (section 1),
> the typed interop boundary (section 2), a 34-unit standard library (section 6),
> `V128` SIMD (section 7), located runtime failures (section 5) and the packaging
> toolchain (section 10) have landed since. The per-item statuses below carry the
> current truth; re-measure before quoting any number here.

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
`readLine`). There are no mathematical functions, number parsing, sorting, time, randomness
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
- `rho run` reads all of standard input before the program starts, and `readLine` drops the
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

- [x] **Exported functions.** Any top-level function can be exported, with parameters and a
  result, next to today's program entry. Scalars and byte or primitive buffers come first;
  the full type mapping arrives with section 2.
  *(done — root `pub fn` compiles to a wasm export under its own name; scalars plus `char`, `string`, `Bytes`, `Array[byte]` and the composite kinds cross, and exports root the dead-code walk — pinned in `tools/reliability.test.mjs` and `tools/browser-contract.test.mjs`, driven end to end by `demo/js-caller` and `examples/library`.)*
- [x] **Library build.** A build with no entry point, no `_start` and no WASI imports: only
  the exported functions, memory, and what they reach.
  *(done — a no-main library imports nothing and instantiates from the empty import object; `rho build --lib` ships the artifact set — pinned in `tools/reliability.test.mjs` and `.probe/wasi-interop.mjs`.)*
- [x] **Program build stays.** The WASI command form remains for command-line tools, and one
  project can produce both forms.
  *(done — the WASI command form with the `_start` wrapper is unchanged, and one project ships both forms (`rho build` and `rho build --lib`).)*
- [ ] **Host functions declared in rho.** A function the host provides is declared with a
  typed signature and called like any other; the compiler emits the import. Declarations are
  grouped by namespace, and an import may be optional with a rho fallback.
  *(partial — `extern "ns" fn ...;` lands typed imports grouped by namespace with the full boundary set, `rho run --extern ns=shim.mjs` binds them and the LSP surfaces them; an optional import with a rho fallback remains.)*
- [x] **No non-standard import by default.** Retire the unconditional `rho.oom`. Out of
  memory is reported through a mechanism every host understands: a trap that carries a
  message in the program build, an optional host hook in the library build, and nothing at
  all in a module that does not allocate. A module then runs unmodified on plain
  `wasmtime run`, on Node's WASI and in a browser with an empty import object.
  *(done — `rho.oom` is opt-in (`oom = "hook"`); the default reports through the kind-2 trap record, a module that neither prints nor reads instantiates with an empty import object, and plain `wasmtime run` runs it — pinned in `tools/reliability.test.mjs` and `.probe/wasi-interop.mjs`.)*
- [x] **Instance contract.** Define and test what a trap or an out-of-memory abort inside an
  exported call leaves behind: either the instance stays usable, or it is marked unusable and
  the next call fails with a clear error. Today only the out-of-memory abort is specified.
  *(done — all four trap classes pinned per class in `tools/reliability.test.mjs`; reusable, never pristine — written into the README's module-surface section.)*
- [x] **Several instances.** Two instances of one module, in a page or in two workers, never
  share state. Anything module-level is per instance.
  *(done — two instances with independent heaps, counters and trap records pinned in Node (`tools/reliability.test.mjs`) and Chrome (`tools/browser-contract.test.mjs`).)*
- [x] **Synchronous instantiation.** The glue can compile and instantiate an already-fetched
  module without streaming, which AudioWorklets and workers need.
  *(done — `new Module` + `new Instance` on the empty import object pinned in `tools/reliability.test.mjs` — the AudioWorklet path.)*
- [x] **Memory configuration.** Initial size, maximum size, growth policy and a fixed-size
  mode are set at build time and reported to the glue.
  *(done — `[build]` `initial-pages`/`max-pages`/`fixed-memory` with flag overrides, validated up front; the glue reports what the module declares.)*
- [ ] **Module metadata.** A name section with function names for profilers, the rho version
  and a build identifier, and an ABI version the glue checks, so a mismatched glue and module
  fail loudly instead of corrupting memory.
  *(partial — the standard `name` section and the `rho_abi` section (ABI version the glue checks via `RhoAbiMismatch`, compiler version, export signatures, import surface) are in; a distinct build identifier is not carried.)*
- [ ] **Quick start on baseline tiers.** Keep functions small enough that engines compile
  them fast. Record compile, instantiate and first-call time per engine in the lab of
  section 11.
  *(partial — compile/instantiate/first-call recorded per kernel in `lab/results/baseline.json` (V8; wasmtime as process spawns); a first JSC lane pass — bun 1.3.13 and the system WebKit jsc, all four kernels checksum-exact, provisional walls on a contended machine — is recorded in `lab/notes/engines-2026-12-17.md` with no startup split yet; SpiderMonkey is not installed on the dev machine.)*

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

- [x] **Scalars.** `i32`, `f32`, `f64` and `byte` map to JavaScript numbers; `bool` to
  boolean; the unit type to `undefined`. `char` maps either to its code point or to a
  one-character string, by configuration.
  *(done — every boundary scalar round-trips in Node and Chrome (`tools/reliability.test.mjs`, `tools/browser-contract.test.mjs`); `char` maps to its code point with `[web.chars]` selecting the one-character string form.)*
- [x] **64-bit integers.** `i64` maps to `bigint` by default (exact), with opt-in alternatives:
  a number, checked or wrapping, and a pair of 32-bit halves. Bulk data maps through
  `BigInt64Array`. Measure conversion cost per engine before fixing the default.
  *(measured and fixed 2026-12-17 — the glue passes `bigint` straight through, so bigint-by-default adds zero conversion at the boundary, while a number default would pay one per call (`BigInt(x)` ~20 ns/call on JSC, `Number(y)` 4–9 ns on V8; contended-machine PROVISIONAL ratios in `lab/notes/i64ts-findings.md`) and imports a rounding bug class above 2^53: the opt-in alternatives are DECLINED by the measured decision, not pending — the recipe (`BigInt(x)` in; guarded `Number(y)` out) replaces them, documented on the interop page in EN and zh, and the strict-tsc law — bigint end-to-end, a `number` argument a tsc error, `Array[i64]` as `bigint[] | BigInt64Array` in and `BigInt64Array` out, the extern direction bigint both ways — is pinned in `packages/cli/test/lib-build.test.mjs`. Bulk data already maps through `BigInt64Array`.)*
- [x] **Strings.** UTF-8 inside rho, UTF-16 outside, with one defined rule for unpaired
  surrogates and invalid bytes: replace or reject, never silently corrupt.
  *(done — UTF-8 in, UTF-16 out; invalid bytes decode to U+FFFD per the stated non-fatal law and malformed boundary input is rejected by the validator (`tools/boundary-fuzz.test.mjs` over the full seed range).)*
- [ ] **Buffers and primitive arrays.** Two modes, chosen per parameter: a copy, which is
  safe; and a zero-copy typed-array view over the module's memory, which is fast. Views are
  valid until a call that may grow memory; the glue tracks growth and re-creates views.
  *(partial — `Bytes` and `Array[byte]` cross by copy or as zero-copy views (`[web.views]`, growth-detach and release laws pinned), and the typed scalar arrays `Array[i32]`/`Array[i64]`/`Array[f32]`/`Array[f64]`/`Array[char]` now share that same opt-in: copy is still the default, and a view-mode result is the exact typed class over the payload region (`Int32Array`/`BigInt64Array`/`Float32Array`/`Float64Array`/`Uint32Array`; the allocator's data buffers are 8-byte aligned, so every slot width views legal), riding the byte views' own laws — one `VIEWS` registry, the same growth-detach and `release(view)` semantics, the `.d.ts` spelling the exact class and the module's release union (rho_abi kinds 8..13 minus bool; copy still default; plain-array-or-typed-array in; nested in composites; the export-side only — externs keep the flat set). `Array[bool]` is EXCLUDED from the view mode, honestly: JS has no boolean typed array, and a plain `boolean[]` cannot alias module memory — the one thing a view is — so a bool value keeps its copy row (a fresh `boolean[]` both ways) and the `[web.views]` configuration refuses it by name; a `Uint32Array` of 0/1 words would be a second, dishonest mapping of the same value.)*
- [ ] **Records and variants.** A struct becomes a plain object, field by field, nested
  included. An enum becomes a tagged object (variant name plus payload), or a string for
  variants without payload. A tuple becomes a fixed-length array.
  *(partial — structs cross as plain objects field by field and enums as variant-name strings or tagged objects (rho_abi v1 shape records; a round-trip test per cell; `demo/js-caller` under `tsc --strict`); tuples do not cross yet.)*
- [ ] **Absence and failure.** `Option` becomes `null` or `undefined`, by configuration.
  `Result` either throws a typed error carrying the converted payload or returns a result
  object, by configuration.
  *(partial — `Option[T]` crosses as `T | null` and `Result[T, E]` as the Ok value or a thrown `RhoError` carrying the converted payload; both laws are fixed today, not per-package configuration.)*
- [ ] **Collections.** Arrays of non-primitives, maps and sets convert to their JavaScript
  counterparts by copy. Large or frequently used collections should cross as handles (next
  item) instead.
  *(partial — the typed scalar arrays (`Array` of i32, i64, f32, f64, bool, char) cross by copy by default, one boundary kind per element type (rho_abi 8..13), plain-array-or-typed-array in, a fresh typed array out, nested in composites included — with the copy-vs-view opt-in of §2.1's buffers row now covering every kind but bool (which cannot view: no JS boolean typed array); `Array[string]` and the other heap-element collections, maps and sets have no element-by-element mapping yet — their elements are heap objects the copy would have to walk and convert, a layer the buffer kinds do not need.)*
- [ ] **Handles.** A value that must not be copied — a large buffer, stateful object,
  closure or trait object — crosses as a handle: a JavaScript object wrapping the pointer,
  with methods, an explicit release method, `Symbol.dispose` support, and a
  `FinalizationRegistry` fallback. Its generated type is a class or interface.
  *(design row, audited 2026-12-17 — NOT mechanical today: the pieces a handle needs do not exist yet on the crossing surface. What exists: struct values are heap objects (one pointer, the same i32 the boundary already carries), and the section's shape records name every field, so a host COULD hold the pointer. What is missing: (1) method dispatch — a handle is only useful with methods (`grid.sum()`), and no method crosses the boundary yet (§2.2 keeps externs and exports to free functions; impl methods are not exported), so the host would hold a bare pointer with free functions taking it back; (2) a lifetime law — today every struct crossing is copied out and released in the same call, so no host-held pointer ever outlives a call and the RC pass never sees a host-held reference; a handle needs an explicit `release(handle)` export (the glue's view-release machinery is the precedent — `VIEWS` keyed by the wrapped object, one `rho_abi_free`), plus the "handle invalid after release / after any call that freed it" detection. Sketch when picked up: export a `pub fn` per method taking the handle as its first parameter (free functions today), the glue wrapping them into a class whose methods close over the handle; `release` rides the existing view-release law; `FinalizationRegistry` is the fallback once the explicit law holds. The class surface is generated from the same shape records the composites already carry.)*
- [ ] **Callbacks into rho.** A JavaScript function passed where rho expects a function type
  becomes a callable rho function value. A rho closure passed out is callable from
  JavaScript, and its captured environment stays alive until the handle is released.
  *(design row, audited 2026-12-17 — one direction crosses TODAY, the other is the real row. Works now, pinned end to end in the web-arrays suite: a JS comparator supplied through a scalar `extern` drives a rho insertion sort, called N times mid-call — JS INTO rho via the import table, scalars only, no re-entry (the JS callback does not call back into the module). The uncrossed direction — a rho closure OUT, callable from JS — is architectural for two reasons. (1) No fn-value boundary kind: fn types exist in the language (`(A, B) -> R` params, closure objects with a funcref table slot at +12 and captures from +16) and the grammar already parses fn-typed extern params as a parse error, so nothing lies about them — but `boundaryAbiValue` refuses them, and an honest kind would carry the full signature in the section. (2) Calling back needs a trampoline: a closure object is called through `call_indirect` on its table slot, so a generic exported `rho_abi_invoke(handle, args...) -> ret` per signature is mechanically writable (the slot is IN the object), but the host-held handle needs a module-side registration table (hidden runtime state the emitter would own — the drop stack is the precedent), an RC law for "alive until released" (the export side's ownership law read backwards), and a re-entrancy law: when rho calls OUT to a JS extern and that extern calls back IN, the trap-record and depth globals are single cells the nested call would clobber (main's prologue resets depth; a mid-call re-entry today corrupts nothing only because nothing re-enters). Sketch when picked up: kind 14 `fn` carrying the signature; exports/parameters spell handles (a `number`); two builtins, `callbackRegister(fnValue) -> i32` (moves the closure into a hidden table at strong RC 1, returns the index) and an exported `rho_abi_invoke`/`callbackRelease` pair; the glue's `.d.ts` spells the closure as a JS function wrapper closing over the handle; the end-to-end claim is the mission's `sortWithComparator` — rho passes a comparator, JS sorts a JS array with it. Each sub-piece (kind, table, invoke, re-entrancy) should land behind its own round-trip test; the re-entrancy law is the gate — if a nested call cannot be made safe without widening the trap record, the invoke path stays "host-driven only" (no callbacks during an extern) and says so.)*
- [ ] **JavaScript references inside rho.** A type for opaque JavaScript values (an event
  target, an `AudioNode`, a canvas) that rho can store in its own data structures and use
  through declared members, without any garbage-collected wasm objects.
- [x] **Validation at the boundary.** Every argument from JavaScript is checked — type,
  integer range, byte range, character validity, lengths — and fails with a `TypeError`
  naming the parameter. NaN and infinity have a stated rule per parameter.
  *(done — the glue validates every argument (type, range, length, scalar-value law, detached buffers) and raises a `TypeError` naming the parameter and field path; `tools/boundary-fuzz.test.mjs` hammers the full seed range and a rejected call never crosses.)*

### 2.2 Calling JavaScript from rho

- [ ] **Declared externs.** Free functions, methods, constructors, getters, setters and
  static members, with types. Rules for `this` and for overloaded names.
  *(partial — free functions with the full boundary set land (namespaces, the borrow/alloc law, `rho run --extern`, LSP support); methods, getters/setters, statics, `this` and overload rules remain.)*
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
  *(partial — `.d.ts` generated from the `rho_abi` section (`rho build --dts`/`--web`/`--lib` and the vite plugin): structs as interfaces, enums as discriminated unions, strict-clean, no `any`, module-prefixed names; `///` doc comments do not carry into declarations yet.)*
- [ ] **Ergonomic signatures.** Optional and default parameters, a named-argument object for
  functions with many parameters, and an asynchronous variant of long-running exports that
  runs them in a worker and returns a Promise.
- [ ] **Errors from rho.** Traps become a typed error with a rho source location; an `Err`
  payload becomes a typed error carrying converted data.
  *(partial — an Err payload crosses as a thrown `RhoError` carrying the converted data, and traps escape with the record filled for the host to locate (Chrome pinned in `tools/browser-contract.test.mjs`); one typed error type carrying the rho location in every host remains.)*
- [ ] **Event handlers.** A rho function works directly as an event listener or request
  handler, with arguments and `this` converted by rule.
- [ ] **Import like a module.** A `.rho` file is imported from a `.ts` module by path, with
  types resolved for the editor and the bundler building it (section 10).
  *(partial — `@play-rho/vite-plugin` compiles a `.rho` import and writes its `.d.ts`, so a `.ts` module imports it typed; outside vite the flow is `rho build --lib` plus the generated glue.)*

### 2.4 Tooling for interop

- [x] **rho to TypeScript.** Declaration generation runs as part of the build.
  *(done — `generateDeclarations`/`generateGlueDeclarations` run as part of `rho build --dts`/`--web`/`--lib` and the vite plugin's build.)*
- [ ] **TypeScript to rho.** From TypeScript declaration files — the browser's own and
  npm packages' — generate typed extern declarations, but only for the members a project
  uses. Rules for types rho cannot express: other unions and `any` become the dynamic value
  type, Promises become the asynchronous surface.
- [x] **Version checks.** Generated glue, declarations and module carry the same ABI version
  and refuse to work together when it differs.
  *(done — `rho_abi` v1 under the bump-only-after-publication law; `RhoAbiMismatch` names both versions; generated names are module-prefixed so two glues cannot collide.)*
- [ ] **Interop tests in real engines.** The mapping table's round-trip tests run in Node,
  Chrome, Firefox and Safari, not only in Node.
  *(partial — 60 boundary calls, trap-record equality and two-instance isolation pinned in headless Chrome (`tools/browser-contract.test.mjs`); the harness is DevTools-protocol-only, so Firefox has no driver and is not installed on the dev machine; Safari's opt-in safaridriver leg (`RHO_SAFARI=1`) exists and fails on this machine only for the unflipped "Allow remote automation" system setting — blocker captured verbatim in `lab/notes/engines-2026-12-17.md`.)*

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

- [x] **Reachability from exports.** Exported functions are roots. Everything unreachable —
  functions, generic instantiations, runtime helpers, string-pool entries, tables — is
  dropped. Uncalled functions and the runtime helpers only they need are already left out,
  with `main` as the only root: adding two uncalled functions that use maps, arrays and
  strings leaves the module at 3 functions. Extend that to the export list.
  *(done — exported `pub fn`s root the dead-code walk next to `main`; `rho build --lib` roots on the exports alone — pinned by the reachability and library-build tests.)*
- [ ] **Literals of dropped code.** A dropped function's string literals are still emitted:
  an uncalled function with a one-character literal adds 33 bytes, with a 34-character one
  61 bytes. Reachability must cover the string pool and other data.
  *(partial — an unused import still drags the unit's retained string literals (~0.3 KB, pinned in the std DCE bounds); string-pool reachability remains open.)*
- [x] **Runtime on demand.** A tested invariant per kernel: a module that does not print
  contains no formatter; one without floats contains no float code; one without strings
  contains no string helpers.
  *(done — `packages/compiler/test/emit-demand.test.ts` pins no-formatter and no-float-helper modules; per-unit dead-code size bounds are pinned in the std suite.)*
- [x] **Library units compile independently.** Each library module contributes code only when
  used. Lookup tables — digits, checksums, Unicode — are included only when referenced.
  *(done — 34 std units; an unused unit contributes zero code bytes (retained literals excepted, see above), pinned per unit in `tools/std.test.mjs`; a unit's tables pull in only on a call.)*
- [ ] **Features per unit.** Each library unit offers switches that trade size for
  capability, for example shortest round-trip float formatting against fixed precision.
- [ ] **Instantiation sharing.** Generic code is produced only for type arguments in use
  (true today) and shared between instantiations with the same layout.
  *(partial — generics monomorphize only for type arguments in use (pinned); sharing between same-layout instantiations remains.)*
- [ ] **Clean data.** String-pool deduplication, constant folding, no repeated constants;
  data and code are reported separately.
- [ ] **Glue that bundlers can shake.** The generated JavaScript is pure ES modules marked
  free of side effects, one wrapper per export, with the shared runtime in a small module.
  A bundler drops the unused wrappers, and the wasm file is fetched by the first wrapper
  actually used. Type-only and constant-only exports ship no runtime code.
- [x] **Dependencies contribute only what is used.** An unused dependency adds nothing; a
  transitive import pulls in only what is referenced. This holds through precompiled
  dependencies (section 10).
  *(done — path dependencies tree-shake through reachability and `rho package` ships only the reached sources — pinned in `packages/cli/test/deps.test.mjs`.)*
- [ ] **Size analyzer.** A build option reports size per function, per library unit and per
  data block, and the chain of reasons an item was kept — the answer to "why is this in my
  module?".
  *(partial — the playground's Module panel breaks module bytes down by section; per-function/per-unit reporting and the keep-reason chain remain.)*
- [x] **Size budgets in CI.** Per-kernel budgets fail the build when a module grows beyond a
  stated margin (the three baseline kernels are 3.2 to 7.1 KB today).
  *(done — `tools/lab.test.mjs` fails when a kernel module passes baseline x 1.25, and the site pins its chunk ceilings.)*
- [ ] **Optional post-processing.** A release build may run Binaryen's `wasm-opt` when it is
  installed on the developer's machine. It is never required and never runs in the browser
  compiler; the compiler's own optimizer must deliver the main gains.
- [ ] **Several entry points.** One project can build several modules that share nothing
  unless they import it, or that share one runtime module.
  *(partial — separate modules build and share nothing unless imported (the multi-module interop proofs); a shared-runtime flavor remains.)*
- [ ] **Inline small modules.** Below a configurable size a module can be embedded in the
  glue as base64 to save a request.

Exit criteria:

- For every kernel, the kept set reported by the analyzer equals the set reachable from the
  exports.
- A project that uses one export gets a glue bundle with one wrapper.
- Adding an unused library unit to a project leaves the output bytes unchanged.

## 4. Code generation and performance (stages 1 and 3)

Target: element-access kernels within 1.5× of Rust on V8; scalar parity kept.

- [x] **Inline element access.** `Array`, `Bytes`, `Map` and `Set` accessors become
  bounds-checked loads and stores in place, with no call per element. This is where the 8 to
  14× of the baseline is.
  *(done — element access expands in place under a per-site plan (`emit-demand`); fir/luma/mandel shrink and hot loops drop the per-element call.)*
- [x] **Local cleanup.** A pass over the emitted instructions removes the round trips
  through temporaries and reuses slots.
  *(done — the temp-local coalescing pass folds set/get pairs; its fix measured the fir wall down 45-46% (quiet re-take owed).)*
- [x] **Inlining.** User functions and small runtime helpers are inlined under size and
  speed budgets, with always-inline and never-inline attributes.
  *(done — `inline.ts` inlines small non-recursive callees under instruction budgets, order-stable and byte-identical on recompile.)*
- [ ] **Loops.** Loop-invariant loads and bounds checks hoisted, induction variables
  recognized, strength reduction, loop unswitching, and bounds checks eliminated by range
  analysis.
  *(partial — invariant hoisting (length reads included), strength reduction, counting + interval bounds-check elimination, induction recognition, 2x unroll and LCG recognition land; loop unswitching remains.)*
- [x] **Unchecked access.** Explicit unchecked indexing and views for hot loops. Out-of-range
  access still cannot corrupt memory outside the wasm sandbox; whether it traps or is
  undefined is decided in section 14.
  *(done — `getUnchecked`/`setUnchecked` on `Array[T]`/`Bytes` plus the compiler's provably-in-bounds renames; the section 14 preference is implemented and documented in the README.)*
- [x] **Bulk memory.** Buffer copy, clear and resize use the bulk-memory instructions.
  *(done — `bulkcopy.ts`/`bulkfill.ts` lower proven copy/fill loops to `memory.copy`/`memory.fill` (byte-exact, overlap-safe); frame-scale A/B -92%/-95% (quiet re-take owed).)*
- [ ] **Floats.** No needless widening and narrowing, a bit-cast between float and integer,
  a documented NaN rule, and fused multiply-add only where asked for.
  *(partial — the thirteen single-instruction methods, `toBits` both ways, the NaN laws and constant-division lowering are in; FMA and explicit rounding modes remain.)*
- [ ] **Integers.** Shift masking, the right sign or zero extension, multiplication by
  constants, and good 64-bit arithmetic.
  *(partial — constant division/remainder via multiply-high, the zero-extension fold and the byte-store mask elision are in; general shift masking and 64-bit arithmetic tuning remain.)*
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
  *(partial — borrowed receivers for collection/string len and equality, owned-operand adoption into borrowed twins, and zero-mention pass-through landed; paired inc/dec elision and the local-value analysis remain.)*
- [ ] **Baseline-tier friendliness.** Many kernels run short and never reach the optimizing
  tier. Keep functions and local counts small, and track time to first result on each engine.
  *(partial — startup is recorded per kernel in the lab; explicit function/local-count budgets per engine are not tracked.)*
- [ ] **Optimization levels.** None, size and speed, each with defined semantics; a debug
  build with overflow and bounds checks that a release build omits.
  *(partial — `EmitOptions.debug` gates `debug_assert`; the none/size/speed level surface remains.)*
- [x] **Compile-time budget.** The compiler stays fast enough for the in-browser playground
  and produces identical output for identical input.
  *(done — byte-identical recompiles are pinned (reproducible-builds tests), scaling probes guard the hot passes, and the suite stays within the repository's short-loop budget.)*

Exit criteria:

- On V8 the FIR and luma kernels are within 1.5× of Rust and Mandelbrot within 5%; results
  stay bit-identical to the reference.
- No kernel's module grows beyond its size budget after optimization.
- The compiler's own test time stays within the repository's budget.

## 5. Language features for demanding code (stages 3 and 4)

### Numbers

- [ ] **Unsigned and narrow integers.** `u16`, `u32`, `u64`, and signed 8- and 16-bit types,
  with correct wrap, shift and conversion rules.
  *(partial — the unsigned BIT views are methods on `i32`/`i64` today: `udiv`/`urem` (both operands read as bit patterns, trap only on a zero divisor, same trap record as `/`), `shr_u` (zeros in, counts masked by the width), and `std/bits::cmpU32`/`cmpU64`/`u32Decimal`/`u64Decimal` as the blessed unsigned-order spellings. Design sketch for the real types: they are a type-table row plus literal suffixes (`1u32`) plus the `as` matrix — the wasm ops they need (`div_u`, `rem_u`, `shr_u`, the unsigned compares) already exist behind today's methods, so the work is surface, not codegen; signed narrows additionally need the sign-extension opcodes (i32.extend8_s 0xC0, i32.extend16_s 0xC1, i64.extend8_s 0xC2, i64.extend16_s 0xC3, i64.extend32_s 0xC4) behind `as`. Register the comparison OPERATORS (`<u` spellings or a `cmpU` method) with them.)*
- [ ] **Explicit overflow forms.** Checked operations that return `Option`, and wrapping and
  saturating operations, next to today's silent wrap. Debug builds trap on overflow.
  *(partial — `checked_add`/`sub`/`mul`/`div`/`rem` on `i32`/`i64` answer `Option` at the exact corners and `std/checked` publishes the wrapping/saturating families; debug builds trapping on overflow remain.)*
- [ ] **Bit utilities.** Rotate, bit count, leading and trailing zeros, byte swap, bit-field
  extract and insert, and unaligned 16-, 32- and 64-bit loads and stores in either byte
  order — the basis of all protocol and codec work.
  *(partial — `std/bits` readers/writers and bytesio's endian loads/stores cover the stream half; the intrinsic half landed 2026-12-17: `rotl`/`rotr`, `clz`/`ctz`/`popcount` and `byteswap` on `i32`/`i64` receivers, each one wasm instruction except byteswap (no such opcode exists; a fixed rotate-and-mask pair is expanded at lowering). Remaining: bit-field extract/insert (`extract(lsb, width)`/`insert(lsb, width, v)` — a shift+mask pair today, worth an intrinsic only if codecs show the pattern hot).)*
- [ ] **Float operations.** Float remainder, min and max with a stated NaN rule, floor,
  ceiling, truncation, the four rounding modes, absolute value, copy sign, square root, NaN
  and infinity classification, and bit reinterpretation.
  *(partial — remainder (`std/math`'s exact fmod), min/max with the NaN law, floor/ceil/trunc/nearest, abs/copysign, sqrt, classification and bit reinterprets are in; the four rounding modes remain.)*
- [x] **Mathematical functions.** Trigonometric, exponential, logarithmic, power and
  hyperbolic functions, with a stated precision: exact where the engine provides them,
  otherwise a rho implementation, and a cross-engine rule for the last bit.
  *(done — `std/math`: exp/ln/log/pow/trig, the hyperbolic family and an exact-significand fmod, validated against the host libm with stated ulp bounds.)*
- [x] **Cast table completed.** `byte` to float, and every missing numeric pair.
  *(done — `byte as f32`/`f64` ride the unsigned conversions; the numeric cast matrix is total over i32/i64/f32/f64/byte, pinned bit-exact.)*
- [ ] **Optional numeric types.** Half-precision and bfloat conversion for 10-bit video and
  machine-learning data; fixed-point types; a standard big integer (the JSON demo already
  carries a small one).
  *(partial — `std/bigint` is the standard arbitrary-precision integer; half-float/bfloat16 conversion and fixed-point types remain.)*

### Buffers and data layout

Ship order for the designed trio below (2026-12-17): value types first (least
new machinery — structs exist end to end; the group-local representation and
the parameter-ABI expansion it builds are what the other two reuse), fixed-size
arrays second (reuse the inline field layout, add the syntax and the
compile-time index law), slices third (the new checker state and the access
story). All three sketches now live in spec/overview.md §2 as LANDED sections.
The value-types row LANDED 2026-12-17 (probe `valuestruct/copy-and-scope-law`,
example 65-value-structs, compiler pins `test/value-structs.test.ts`); the
fixed-size-arrays row LANDED 2026-12-18 (probe `fixarr/inline-copy-and-index-law`,
example 74-fixed-arrays, compiler pins `test/fixed-arrays.test.ts`); the
slices row LANDED 2026-12-18 (probe `slices/view-no-alloc-outlives`, example
75-slices, compiler pins `test/slices.test.ts`). Out
of scope for 0.1.x, left to named follow-ups or their own rows:
returns of value structs and slices, V128-typed fields, `[T; 0]` and
heap-typed fixed-array elements, inline enums, packed layout, bounds elision
over slice receivers, bulk fill/copy over slice windows, SIMD windows over
slices, and scope-end un-move.

- [x] **Slices.** Borrowed views over arrays and byte buffers: sub-ranges at no cost, cheap
  passing, and bounds checks hoisted per slice. Safety through the existing move rules, not
  through a borrow checker (decision in section 14).
  *(LANDED 2026-12-18 — `xs[start..end]` over `Array[T]`/`Bytes` yields `Slice[T]`, built exactly like
  the trio's other two shapes: the type system interns every `Slice[T]` as an anonymous value struct
  with the three view words (owner, start, len), so the group machinery carries the representation —
  one local per word, the parameter ABI flattened to three i32s, plain member copies. Placement
  refusals are family E0216 (the trio's third code): returns, closure captures/method values, dyn
  boxes, collection elements, enum payloads, weak inners, struct/tuple fields, slice-of-slice (no
  creator), the export/extern boundary, and literal construction; parameters are the one allowed
  crossing, the caller's owner outlives the call by construction; the value-struct refusal sites
  dispatch a slice to its own family so every shared carrier refuses once, in the view's voice.
  The source law: only a named binding of `Array[T]`/`Bytes`/`Slice[T]` can be sliced (call results,
  field paths, captured and boxed bindings refuse with the owning-snapshot workaround). Slicing a
  binding moves it (the moved machinery reused with a slice-aware message; the binding keeps its
  owned reference until scope end — rc-insert sees an ordinary owned slot dropped once, so
  `verifyRcBalance` and the leak check change nothing), re-slicing a slice moves nothing; the move
  law's loop half refuses a fresh view of an outer binding inside a loop (the kernel idiom — one
  root slice, slice-of-slice per row — is the workaround, and the outlives law makes it legal).
  The outlives law records the ROOT owner's scope per view and fires where a view is assigned into
  a shallower scope (`let t: Slice[i32];` outside, `t = xs[a..b];` inside would dangle — E0216);
  lets, arguments and parameters never refuse. Bounds law traps with the kind-1 record (index =
  start, length = the source's length, the site's offset) unless `0 <= start <= end <= len`, all
  signed, no clamp; an empty range is legal and yields the empty slice. Element access `s[i]` /
  `s[i] = v` runs the view's own check (the assert lowering's `if` + `__rho_trap` shape) then the
  existing `*_unchecked` helpers over `(owner, start + i)` with a borrowed receiver (`borrowRecv`,
  the owner word is a non-heap scalar temp); byte views ride the bytes helpers, whose header shape
  both carriers share. Writes need no `mut`; views read live memory (growth transparent to the
  owner, the window fixed at creation). `for v in s` / `for i, v in s` ride the ordinary index-loop
  lowering; `getUnchecked`/`setUnchecked` skip the view's own check and nothing else; `Slice[T]` is
  spellable in annotations and generic bodies (structural inference binds T). One IR addition: the
  owner word's `loadLocal borrow` — no new shapes, no new runtime functions. Pinned by
  `packages/compiler/test/slices.test.ts` (32 pins: runs, refusals, trap records, formatter,
  formatter-comment law), probe `slices/view-no-alloc-outlives`, example 75-slices. Named
  follow-ups, honest: first slice keeps per-access checks everywhere but the explicit hatch —
  bounds elision over slice receivers, bulk fill/copy over slice windows, SIMD windows over slices,
  and scope-end un-move.)*
- [x] **Fixed-size arrays.** Inline, unboxed, with a compile-time length: the basis for
  vectors, matrices and ring buffers.
  *(LANDED 2026-12-18 — `[T; N]` is the value-struct law over same-typed members: the type system
  interns every `[T; N]` as an anonymous value struct with positional fields `0..N-1` (nominal
  identity by the printed spelling), so the ONE shared member order — the group's wasm locals, a
  containing object's byte offsets, the parameter ABI — and the value lane's
  groupInit/groupGet/groupSet shapes carry all of it; no new IR shapes, no new runtime functions.
  The type is legal in every type position (the `[` that leads an expression stays the array
  literal; nested types parse through a bracket-depth scan for the `;`), `N` a plain positive
  integer literal (`[T; 0]` refused), element law non-heap only, checked at every resolution site
  including each generic instantiation. The literal is today's array-literal spelling under a
  `[T; N]` expectation, the element count part of the type (without the expectation the spelling
  stays the heap Array literal). The checker's central rule: `a[i]` takes a compile-time integer
  literal in `0..N`, reads and writes alike — out of range or computed is family E0215 (a type
  error naming the length and the valid range, never a runtime trap), the alternatives named being
  `for v in arr` (the UNROLLED element sequence: the iterable evaluates once, then N straight-line
  body copies with the element and the constant index bound per copy; `break`/`continue` ride
  escape flags, labeled jumps out abandon the remaining copies honestly) and `arr.toArray()`, the
  one copying escape hatch to a heap `Array[T]` (one allocation, one push per element in the heap
  literal's rc-recognized shape; the source keeps its elements). Whole-array assignment copies
  element-wise (independent copies), parameters take the flattened element ABI, fields embed
  inline inside heap objects (exactly one object allocates), element/member writes walk
  value-struct and fixed-array chains to the binding's own members or the object's inline words
  (`a[i] = v`, `pts[0].x = v`, `h.cells[1][0] = v`). Refused with the value lane's pointed E0214
  diagnostics, each naming carrier and workaround: returns, closure captures, `dyn` boxing,
  collection elements (the message names `toArray()`), enum payloads, `weak[T]`, the export/extern
  boundary, heap-typed elements, `[T; 0]`, and whole-group compound arithmetic (no impl can be
  written on the `[T; N]` spelling). Zero heap allocations pinned by an IR scan; `rho doc
  --builtins` documents the `[T; N]` surface; LSP hover prints the written spelling, the method
  completion offers exactly `toArray`, the builtins completion offers the type. Pinned by
  `packages/compiler/test/fixed-arrays.test.ts` (50 tests: the zero-allocation performance law,
  copy independence, nesting, i64/f64 ABI, value-struct elements, deferred init, the unrolled for
  with break/continue/labels, toArray, every E0215 and E0214 carrier, formatter idempotence), the
  claimcheck probe `fixarr/inline-copy-and-index-law` (leak counter 0 through copies, argument
  passes, nested writes and an IR scan proving zero allocations), and
  examples/74-fixed-arrays.rho. Spec §2 carries the LANDED laws (zh twin mirrored), the
  Diagnostics table gained E0215 in both twins, and the zh site page's diagnostics table caught
  up on the E0213/E0214 rows it was missing. Out of scope, named follow-ups: returns,
  heap-typed elements (the disposal walk's per-element loop), `[T; 0]`.)
- [x] **Value types.** Small structs of scalars — a pixel, a point, a complex number —
  stored inline and copied, without heap allocation or reference counting.
  *(LANDED 2026-12-17 — `value struct Name { ... }`, the leading contextual modifier (`value` stays
  an ordinary identifier everywhere else) on the struct declaration; eligibility = every field's
  type non-heap (scalars, other value structs), checked at the declaration AND at every generic
  instantiation (`value struct Wrap[T]` at a heap T is refused at that instantiation, naming the
  field), plus the finite-layout law (self-containment direct or mutual is refused before layout)
  and the zero-width empty group; V128 keeps its present field refusal (E0207) until field layout
  admits 16-byte fields. Lowering is the one thing the design named: the literal skips its
  `allocStruct` — fields land in consecutive wasm locals (groupInit/groupGet/groupSet IR shapes,
  all non-heap traffic), every copy (assignment, argument, method receiver, let init) is their
  plain copy — so the RC pass has nothing to balance, the disposal walk never sees one, the leak
  check counts nothing new, and deterministic destruction is trivially scope-end. The member
  order (field-declaration order, depth-first) is one shared order: the group's wasm locals, the
  byte offsets of a group embedded in a heap object, and the parameter ABI
  (`flattenWasmParams` — each field one wasm parameter, instantiations monomorphic). Allowed:
  locals, deferred init, `let mut` member writes (plain, compound, whole-field), inline fields of
  containing objects (writes go through the object pointer at the member's absolute offset),
  tuple elements, parameters, method receivers; refused with pointed E0214 diagnostics naming
  the carrier and the workaround: returns (fn/method/closure/fn-type — single-result wasm ABI),
  closure captures and method values, `dyn` boxing, `Array`/`Map`/`Set` elements and keys,
  enum payloads (Option/Result included), `weak`, the export/extern boundary — and heap-typed,
  self-referential, or heap-instantiated fields (eligibility). Pinned by
  `packages/compiler/test/value-structs.test.ts` (34 tests: the zero-allocation performance law,
  copy independence, nesting, i64 alignment, tuple elements, generic instantiation, formatter
  idempotence, every E0214 carrier), the claimcheck probe `valuestruct/copy-and-scope-law`
  (leak counter 0 through copies, argument passes, scope ends, and an IR scan proving zero
  allocations), and examples/65-value-structs.rho. Out of scope, named follow-ups: returns
  (multi-result wasm ABI), V128 fields (16-byte field layout), inline enums (their own row
  below).)*
- [ ] **Inline enums.** `Option` and `Result` over scalars, and small enums, without heap
  allocation.
- [ ] **Packed layout.** Control over field layout so a struct matches a file, wire or GPU
  format exactly.
- [ ] **Full buffer API.** Capacity, reserve, resize, truncate, clear, extend from a slice,
  copy from, split; in-place `set` and preallocation for `Bytes`.
  *(partial — `set` (with the `b[i] = v` sugar), `extendFrom`, `Bytes.new(n)` preallocation and `std/sort`'s concat/slice/copy for arrays are in; capacity/reserve/resize/truncate/split remain.)*
- [ ] **Strided views.** Rows, columns and planes with a stride and pitch, which is how image
  and video buffers arrive.
- [ ] **Pluggable allocators.** An allocator interface with a bump arena that resets (per-frame
  scratch), a fixed-capacity pool, and rules for how each interacts with reference counting.

### Control flow and abstraction

- [ ] **Iterators.** Lazy adaptors — map, filter, zip, enumerate, chunks, windows, fold —
  over ranges, arrays, slices, maps, sets and bytes, compiling to plain loops.
  *(partial — `for` walks ranges, arrays, sets, bytes and map pairs with an optional index; lazy adaptors (map/filter/zip/fold) remain.)*
- [x] **Loop conveniences.** The index in a `for` loop, and labeled break and continue for
  nested loops.
  *(done — `for i, v in items` binds the index; labels with `break outer;`/`continue outer;` landed.)*
- [ ] **Indexing operator.** Overloadable indexing for user types, and plain indexing syntax
  for arrays.
  *(partial — `a[i]`/`a[i] = v` (compound forms included) over `Array` and `Bytes`; overloadable indexing for user types remains.)*
- [ ] **Conversion traits.** User-defined conversions invoked by a cast.
- [ ] **Derived implementations.** Compiler-generated equality, ordering, hashing (so user
  types work as map keys), debug printing and cloning.
- [ ] **Associated items and constants.** Associated types and constants, and compile-time
  evaluation to build lookup tables at build time instead of at start-up.
- [ ] **Trait objects completed.** Objects over traits that use the self type or operators,
  upcasting, and downcasting.
  *(partial — boxed `dyn` dispatch works over data traits and the object-safety boundary is enforced with a pointed diagnostic; Self/operator traits, upcasting and downcasting stay out by rule.)*
- [ ] **Default and super traits.** Default method bodies and supertraits.
- [x] **Stack safety.** A depth check so runaway recursion fails with a rho error naming the
  source location, and a configurable stack size where the engine allows it.
  *(done — the kind-4 call-depth trap names the site and the limit (default 5000, `depth-limit` configurable, `0` turns it off).)*

### Strings and text

- [x] **Unicode escapes.** A `\u` escape in string and character literals.
  *(done — `\uXXXX` and `\u{...}` with the compile-time scalar-value law.)*
- [x] **Strings from bytes.** Conversions both ways: validated and lossy, with the rule
  stated.
  *(done — `from_bytes` (validating), `from_bytes_lossy` (the WHATWG maximal-subsequence law, pinned) and `intoBytes`.)*
- [ ] **Constant-time character access.** Position-based access without walking from the
  start, or an indexing structure for non-ASCII strings.
- [x] **A text library.** Search, split, join, trim, replace, compare, case mapping with
  optional tables, and byte indexing with validation.
  *(done — `std/text` + `std/case` + `std/parse` cover search/split/join/trim/replace/compare, case mapping with opt-in tables, full RFC 3629 validation and the incremental feed.)*

### Errors and panics

- [x] **Runtime failures with locations.** Out-of-bounds access, division by zero, stack
  overflow and failed casts report a rho file, line and column in every engine.
  *(done — bounds, division faults, depth overflow, OOM and assertions fill the trap record and print `file:line:col`; the wasmtime difference is documented.)*
- [x] **Assertions.** Assertions with a message, equality assertions, debug-only assertions,
  and an unreachable marker with a message.
  *(done — `assert`/`debug_assert`/`unreachable` with literal messages, debug-only gating via `EmitOptions.debug`.)*
- [ ] **Panics.** A panic with message and location, a hook for logging, and a stated rule
  for what a panic leaves behind.
  *(partial — the located record and the instance-reuse law are pinned; a panic hook for logging remains.)*
- [ ] **Error context.** Adding context to an error on the way up, and a backtrace in debug
  builds.

### Modules and packages

- [ ] **Named modules and re-exports.** Today nothing is re-exported; a package needs to
  present one front.
- [ ] **Visibility.** Public and private items, with the private ones unreachable from
  outside and therefore shakable.
  *(partial — the root-file `pub` export law holds (a dependency's `pub fn` stays internal, pinned) and non-root code is unreachable from outside; per-item private inside a file remains.)*
- [ ] **Aliases.** Short names for qualified paths.
- [ ] **Conditional compilation.** Build-time selection by target and by engine feature —
  SIMD, threads, tail calls, Promise Integration — each with a fallback.
- [ ] **Attributes and doc comments.** Used by export marking, binding generation and
  documentation.
  *(partial — `///` doc comments feed `rho doc`, the LSP and the site reference; attributes remain.)*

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
  *(partial — conversions live in `std/parse` and assertion plumbing in `std/test`; Option/Result combinators, iterator types and hashable user keys remain.)*
- [x] **Collections.** Array sorting (stable and by key), binary search, dedup, retain,
  concatenation; map entry updates in place; a double-ended queue; a priority queue; an
  ordered map; a bit set.
  *(done — stable sort/sortBy, binary search, dedup, retain, concat, slice, copy; the map set-updates-in-place law; `deque`, `pqueue`, `omap` (ordered map), `bitset`.)*
- [ ] **Byte buffers and bit streams.** Little- and big-endian readers and writers, a cursor,
  a single-producer single-consumer ring buffer, a bit-level reader and writer for codecs.
  *(partial — `bytesio` (endian, the explicit-cursor pattern), `bits` (MSB/LSB) and `deque` are in; the cross-context SPSC ring waits for threads.)*
- [x] **Text.** The text library of section 5, UTF-8 validation, UTF-16 and Latin-1
  conversion, number parsing with exact float conversion.
  *(done — see section 5's text item — `std/text`, `std/case` and `std/parse`'s bit-exact float parsing.)*
- [x] **Formatting.** One formatting facility: width, precision, alignment, radix and sign;
  shortest round-trip (exists), fixed and exponent float forms; debug formatting for every
  type including user types.
  *(done 2026-12-18 by the showtrait lane — `std/fmt` covers width/precision/alignment/sign/radix with bit-exact fixed and exponent float forms (plus the language's shortest round-trip), and the Show trait landed the last piece, debug printing for user types, exactly as this row registered it. Before the landing: `println(p)` for a struct, an enum, a tuple, `Array`, `Map`, `Set`, `Bytes`, `Option` or `Result` is refused at two sites, interpolation (`checker.ts:5312`) and the print builtins (`checker.ts:7947`), both through `isFormattable` (`types.ts:444`: every primitive but `unit` and `V128`), so examples index into arrays to print them and every debugging session prints field by field. What exists: the scalars' printers are the lowerer's `rho_fmt_*` helpers (`lower.ts:444-460`); the operator traits are the precedent for a user-impl'd contract the compiler dispatches through — synthetic `trait` declarations (`makeOperatorTraitDecl`, `checker.ts:722`) resolved statically per site (`resolveOperatorImpl`, `checker.ts:5478`) — and `impl Probe for Array[i32]` on a builtin type is already accepted. Sketch when picked up: ONE trait, `trait Show { fn show(self) -> string; }`, as one more synthetic declaration beside the operator traits; `isFormattable(type) || hasShow(type)` is the new gate at both sites, and the lowerer emits the monomorphized `show` call and hands the string to the path `println` already takes for a string — zero new runtime for the scalars, which keep their `rho_fmt_*` helpers, so a module that prints nothing grows by nothing. The compiler PROVIDES the impls so nothing is mandatory on day one: the scalars (existing helpers); the containers conditional on their elements the way tuple `==` is element-wise only when every element supports it (`Array[T]` when `T: Show`, `Map[K, V]`, `Set[T]`, `Option[T]`, `Result[T, E]`, tuples; `Bytes` as its hex); and every user struct/enum/tuple in source shape (`P { x: 1, y: 2 }`, `Fork(Tip, 20, Tip)`, `(3, "wasm")`, `[1, 2, 3]`, `{"rho": 4}`) — which is §5's Derived-implementations "debug printing" item folded in: a user `impl Show for P` replaces the default. Two laws to add to the spec's Printing paragraph (`spec/overview.md` §Printing, today "one primitive value (the same set interpolation takes)"): a string printed DIRECTLY (`"${s}"`, `println(s)`) prints raw — today's law unchanged — while a string nested inside a container or struct prints quoted with the lexer's escapes, so `["a", "b"]` is unambiguous; and a `Map`/`Set` prints in its loop order (the snapshot order `keys()` has), stated, not sorted. The default printer for a type is emitted only when that type is printed (reachability), so the size law holds; a cycle prints until the call-depth trap (limit 5000, located) — RC cycles leak anyway and the leak check is the detector. `dyn Show` falls out of the object-safety rule (no `Self` in the signature beyond the receiver); `weak` and `V128` stay refused. The diagnostic when a type has no `Show` names the trait: "cannot write a value of type 'P' with 'println'; implement 'Show' (fn show(self) -> string) to print it". Downstream: `std/test`'s equality assertions can print both operands on failure. Size: S for the gate, the trait and user impls; M for the container and default-struct printers (one synthetic fn per printed type, the monomorphization pass's established shape); LSP completion (`p.` → `show`) and `rho doc --builtins` come with the trait declaration. One trait or two (Rust's `Debug` + `Display`) is §14's Printing row — resolved: one trait, `Show`, per this sketch's own argument (see §14's row).)*
- [x] **Mathematics.** The operations of section 5 as library functions where the engine does
  not provide them.
  *(done — `std/math` (the section 5 item).)*
- [x] **Hashing and checksums.** FNV, xxHash, SipHash, CRC-32 and CRC-64, Adler-32.
  *(done — `std/hash`: FNV-1a 32/64, CRC-32/64, Adler-32, XXH64, SipHash-2-4 on published vectors.)*
- [ ] **Randomness.** Seeded generators, distributions, and secure randomness through the
  host.
  *(partial — `std/random`: xoshiro256**, Lemire bounds, gauss/exponential/Bernoulli/shuffle distributions; secure randomness through the host remains.)*
- [x] **Time.** Durations, a monotonic clock through the host, timestamps, and optional
  RFC 3339 formatting and parsing.
  *(done — `std/time` (Duration, civil conversion, strict RFC 3339 both ways) and `std/clock` (monotonic/wall through `rho_clock`).)*
- [ ] **Logging and diagnostics.** Log levels, a pluggable logger that calls into the host,
  memory statistics, and a public leak-check API for tests.
  *(partial — the public leak counter is every host's exit check; log levels, a pluggable logger and memory statistics remain.)*
- [x] **Serialization formats.** JSON, CSV and INI promoted from `demo/`; Base64 and
  hexadecimal; optional CBOR, MessagePack and TOML.
  *(done — `std/json`, `std/csv`, `std/ini` promoted from `demo/`, plus `base64` and `hex`.)*
- [x] **Testing support.** Assertions with messages and locations, approximate equality for
  floats, property-based testing with seeded generators, and a benchmark harness with
  statistics.
  *(done — `std/test` (pinned failure messages, ulp approximation, exit code), `std/props` (seeded generators with shrinking), `std/bench` (min/median/ns-per-op).)*
- [ ] **Optional codecs.** Deflate and inflate in the zlib format (needed for PNG and for
  interoperating with the browser's compression streams), PNG and GIF decoding, WAVE and
  AIFF files, MIDI files.
  *(partial — DEFLATE/zlib/gzip both ways, PNG decode + real-compression encode, and WAVE are in; GIF, AIFF and MIDI remain (all optional).)*
- [x] **Per-unit quality bar.** Each unit ships with its tests, a documented determinism rule
  (iteration order, floating-point results), examples that are compiled by the test suite,
  and a semantic version.
  *(done — per-unit drivers with JS-recomputed expectations, `// version:` lines enforced, `///` doc completeness pinned by `tools/std-doc.test.mjs`, gallery examples driving the units.)*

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
  *(partial — `V128` with splat/extract/replace and window load/store over `Array[f32]`/`Array[i32]`/`Bytes` (+`Unchecked`); lanes beyond f32x4/i32x4 remain.)*
- [ ] **Vector operations.** Arithmetic, comparison and selection, shuffles, bit select,
  narrowing and widening, dot product, min and max, and reductions where available.
  *(partial — arithmetic, min/max, abs/neg/sqrt and the lane-blind and/or/xor are in; comparisons, shuffles, bit select, narrowing/widening, dot product and reductions remain.)*
- [ ] **Vector wrappers in libraries.** SIMD versions of the hot routines of section 9, each
  tested for exact agreement with its scalar version where the operation is exact.
  *(partial — `std/simd` wraps all 28 ops and a provisional FIR A/B ran 3.2-3.4x (quiet re-take owed); per-routine library coverage is not there yet.)*
- [ ] **Relaxed SIMD.** Optional, where the engine has it, with a defined fallback.

### Platform support

- [ ] **64-bit memory.** Evaluate memory64 for working sets above 4 GB and record which
  engines have it.
- [ ] **Engine matrix.** Record, per engine and minimum version, support for bulk memory,
  reference types, SIMD, relaxed SIMD, threads, tail calls, Promise Integration, memory64 and
  `Atomics.waitAsync`. Build targets derive from it and it is published.
  *(partial — hosts feature-detect v128 (`RhoSimdUnsupported`); the machine scan has begun: simd/bulk-memory/reference-types/threads/multi-memory/tail-calls probed per engine with validate-probes and native loads, checksum-exact module runs on V8 (node, Chrome, Edge), JSC (bun, system jsc), wasmtime, WAMR and the WABT interpreter — multi-memory splits the JS families (V8 yes, JSC no) and this WAMR build takes none of simd/threads/multi-memory/tail-calls — all recorded with verbatim evidence in `lab/notes/engines-2026-12-17.md`; relaxed SIMD, Promise Integration, memory64 and `Atomics.waitAsync` are unprobed, the matrix is not derived into build targets and not published; the /bench page now publishes the honest core — the engines the committed record exercised (Node/V8, wasmtime, versions as recorded) with the wasm feature surface rho's output requires and the Firefox/Safari/JSC legs stated as unmeasured.)*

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
  *(partial — Node and Chrome fill and locate every record class (`tools/reliability.test.mjs`, `tools/browser-contract.test.mjs`, the CLI suite); the Firefox leg remains with section 2 (no driver, engine not installed) and Safari's is blocked on this machine's unflipped "Allow remote automation" setting (`lab/notes/engines-2026-12-17.md`).)*
- [ ] **Reference cycles.** Reference counting cannot free a cycle. Provide: a leak detector
  that lists live objects by type and allocation site in debug builds; tests that end every
  interactive scenario with zero live objects; and guidance on ownership. Evaluate an
  opt-in cycle collector run by the host when the page is idle.
  *(partial — the live-object counter is the leak detector and every soak and test ends at zero; allocation-site listing and the idle-collector evaluation remain.)*
- [ ] **Cycles across the boundary.** A rho closure stored in a JavaScript object that the
  closure also references can never be freed by either side. Define the ownership rule,
  make explicit release the default, and test the fallback.
- [ ] **Use after release.** A handle used after release fails with a clear error in debug
  builds instead of reading freed memory.
  *(partial — the view law pins release semantics (a copy or double release is a `TypeError` naming `view`); general handles do not exist yet.)*
- [x] **State after a failure.** Whether an instance is reusable after a trap or a panic is
  specified and tested (see section 1).
  *(done — pinned per trap class in `tools/reliability.test.mjs`; the contract is stated in the README (section 1's item).)*
- [ ] **Engine without a feature.** The glue checks the engine at start-up and reports a
  missing feature clearly.
  *(partial — `RhoSimdUnsupported` and `RhoAbiMismatch` name themselves at the start-up edges; a general start-up feature report remains.)*
- [ ] **Observability.** A log bridge to the console, timing marks in the browser's
  performance timeline, allocation counters, and memory statistics.
- [x] **Soak tests.** Minutes of simulated audio callbacks, thousands of frames, and a
  long-lived interactive page, each ending with zero live objects and no memory growth.
  *(done — `tools/reliability.test.mjs` ends 30,000 exported calls with churn at zero live objects (`RHO_SOAK_LONG=1` scales to 2M calls); the 200k heap-churn and browser legs pin it too.)*
- [x] **Boundary fuzzing.** Malformed input to every exported function produces a
  `TypeError`, never a trap or corruption. Fuzz the glue and the runtime as the compiler is
  fuzzed today.
  *(done — `tools/boundary-fuzz.test.mjs` drives ~16,000 garbage calls over the full seed range — exactly a `TypeError`, never a trap, zero live objects; the compiler is fuzzed by `.probe/fuzz.mjs`.)*
- [x] **Safety claims stated precisely.** What is guaranteed (bounds checks, the wasm
  sandbox, the RC verifier) and what is not (cycles, use after release), written down and
  tested.
  *(done — the README's "Safety, stated precisely" section separates the tested guarantees from the honest edges, each with its pinning test.)*
- [x] **Reproducible builds.** Identical input gives byte-identical output, checked in CI.
  *(done — byte-identical builds pinned in `tools/reliability.test.mjs` and the compiler's byte-identity tests.)*
- [x] **Small trusted base.** The compiler keeps its zero runtime dependencies; each new
  dependency in any package is justified in the changelog.
  *(done — `@play-rho/compiler` ships zero runtime dependencies (its package.json), and every dependency the other packages carry is named in the changelog.)*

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
  *(partial — `std/image` lands PNG decode/encode (the encoder emits real DEFLATE) and PPM both ways, with toGray/resizeBilinear/crop/flip/convolve3x3; formats beyond gray/RGB/RGBA/palette, YUV to RGB, resampling beyond bilinear and the rest of the list remain — and no host binding exists yet.)*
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
  *(partial — `std/audio` + `std/dsp` land clips, mix/gain/fades/ADSR, meters, linear resample, tone generators, echo, soft clip, FFT/Hann/convolution and RBJ biquads; FIR/IIR design, STFT, band-limited oscillators, compressors, mixers/panning and convolution reverb remain.)*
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
  rules that `readLine` lacks today.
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

- [x] **Web build output.** One command produces the wasm module, the ES-module glue, the
  `.d.ts` files and a `package.json` with an exports map, a `sideEffects` flag of false and a
  types entry.
  *(done — `rho build --web` (glue + declarations) and `rho build --lib` (wasm + glue + `.d.ts` + a `package.json` skeleton with the exports map, `sideEffects: false`, types and files).)*
- [ ] **Targets.** Browser, web worker, bundler, Node, Deno, the bare library module and the
  WASI command; several can ship in one package.
  *(partial — browser, worker, bundler, Node, the WASI command and the bare library module ship; Deno does not.)*
- [ ] **Bundler integration.** Plugins for Vite, Rollup, webpack and esbuild that compile
  `.rho` imports, give the editor their types, and handle development and release builds.
  *(partial — `@play-rho/vite-plugin` (build + dev server + a headless-Chrome E2E suite); Rollup, webpack and esbuild plugins remain.)*
- [x] **Works without a bundler.** Plain ES-module imports in the browser.
  *(done — the generated glue is a plain ES module over fetch/fs, consumed by the site and documented in spec section 7.)*
- [ ] **npm.** Publishing rho packages and consuming them from npm projects, end to end.
  *(partial — the publish shape is real — `rho build --lib`, declared exports maps, `tools/publish.test.mjs` packing and auditing five public packages, tarball-install and two-library tsc proofs — but nothing is on the registry yet (awaits the owner's word).)*
- [x] **Project templates.** One command per scenario: a TypeScript project that calls rho
  and runs.
  *(done — `rho init`/`rho new` scaffold, the `[build]` table included commented-out.)*
- [ ] **Dependencies.** Versioned dependencies in the manifest, resolution from a registry or
  from git, a lockfile, workspaces, offline builds and a cache.
  *(partial — vendored path dependencies with transitive manifests and reachability-shaped packaging; registry/git resolution, a lockfile, workspaces and an offline cache remain.)*
- [ ] **Precompiled dependencies.** A package can ship checked intermediate code with type
  signatures, so dependents do not recompile it; reachability analysis still shakes it.
- [ ] **Incremental and parallel builds.** Invalidation by file and by function, a watch
  mode, a build cache, and scaling tests up to very large code bases.
- [ ] **API stability tooling.** A check that compares a package's public API between
  releases and classifies each change against semantic versioning.
- [x] **Documentation generator.** API reference from doc comments, with examples that the
  test suite compiles.
  *(done — `rho doc` (+`--builtins`) generates the markdown the site's std reference renders; completeness pinned by `tools/std-doc.test.mjs`.)*
- [ ] **Linter.** Warnings for discarded results, allocation in real-time functions,
  patterns that form reference cycles, float equality, and unchecked conversions.
  *(partial — the naming lints W0201/W0203 with quick fixes are in, and the language
  server's W0204 discarded-result and W0205 float-equality warnings are in (per
  spec/style.md's laws: calls and literal anchors stay quiet); W0206 answers the
  cycle row's checkable direct form — an object stored into a slot of itself, the
  two-step mutual cycle left to the leak check — and the allocation-in-loop hint was
  surveyed and refused: across examples/std/demo's 557 in-loop `push` sites every
  survivor is either a bounded digit-loop idiom or a genuine unknown-size
  accumulator whose push is the intended spelling, while the compiler's presize
  pass already pre-sizes the known-count fills; unchecked-conversion warnings
  remain.)*
- [ ] **Command-line tools.** Byte-level standard input and output, streaming input instead
  of reading it all first, arguments and environment, and machine-readable diagnostics.
  *(partial — byte-exact stdout, lazy stdin, `--extern`, `--diagnostics json`; program arguments and environment remain.)*
- [x] **Playground.** Several files, the library units, a JavaScript panel that calls exported
  functions, a view of the module's size breakdown, and a download of the module.
  *(done — multi-file projects, std always importable, the exports panel calling `pub fn`s, the Module size panel, the `.wasm` download.)*
- [x] **Language server across files.** Rename and references across the project, go to
  definition into dependencies and the library, and completion for extern declarations.
  *(done — rename and references cross the project through the reverse-import index, go-to-definition crosses dependencies, externs complete and hover, auto-imports land.)*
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
  *(partial — mandel/fir/luma/fnv in three implementations with agreeing checksums (`lab/kernels/`); the FFT, resize and JSON kernels remain.)*
- [ ] **Performance lab.** The suite runs on V8, JavaScriptCore and SpiderMonkey, and on
  wasmtime; results are recorded per commit and regressions are flagged.
  *(partial — `pnpm bench` records V8 + wasmtime per dated run with method and machine (`lab/results/baseline.json`); a first JSC lane pass (bun 1.3.13 and the system WebKit jsc — all four kernels checksum-exact, walls provisional on a contended box) plus WAMR and WABT interpreter legs and the v128 feature probe per engine are recorded in `lab/notes/engines-2026-12-17.md`; SpiderMonkey is not installed, and the per-commit regression flags remain.)*
- [ ] **Start-up tracking.** Download, compile, instantiate and first-call time per engine
  and per kernel.
  *(partial — compile/instantiate/first-call recorded per kernel on V8; wasmtime is process-level; JSC has kernel walls only, no startup split yet (`lab/notes/engines-2026-12-17.md`); SM absent — not installed.)*
- [x] **Memory tracking.** Peak memory and number of growths per kernel.
  *(done — `memory_growth_pages` per kernel recorded in `lab/results/baseline.json`; memory-pages probes pin the allocator laws.)*
- [x] **Name section.** Function names visible to profilers (section 1).
  *(done — the standard name section rides every module; `_start` is named too.)*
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
  *(partial — the Chrome contract suite runs the production glue in headless Chrome (`tools/browser-contract.test.mjs`); Safari has the opt-in `RHO_SAFARI=1` safaridriver leg, blocked here by the machine's unflipped "Allow remote automation" setting; Firefox is not installed and has no driver — stated in the file.)*
- [ ] **Editor features.** Inlay hints, semantic highlighting, quick fixes for common
  diagnostics, and generated bindings shown before they are written.
  *(partial — signature help, auto-import completions, quick fixes, occurrence marks,
  cross-file rename, full-document semantic highlighting (extension legend, scope
  mapping, playground-shared analysis) and the inferred-type inlay hints on
  unannotated `let`s are in; parameter-name hints at call sites and hints that read
  the project tables (imported types) remain — the registered next rows: parameter
  hints fire only where overload resolution is certain and stay quiet on
  single-argument calls, reading `CheckResult.functions`/`methodCalls` per call site;
  project-table hints join when the hint query reads the merged check, the way
  go-to-definition already does.)*
- [ ] **Learning material.** A guide covering the language, interop and each scenario; tested
  recipes; migration guides; and a "why is my module slow or large" walkthrough built on the
  analyzer and the lab.
  *(partial — the site guide's seventeen bilingual sections with runnable cards; migration guides and the why-is-my-module-slow walkthrough remain.)*

Exit criteria:

- Breakpoints in rho source work in Chrome's developer tools.
- The kernel suite runs on three browser engines with results recorded per commit.
- A new contributor runs the suite and the browser tests with one command.

## 12. Documentation, stability and release gates (stage 8)

- [x] **Accurate wording.** The README and `demo/README.md` call the demo tools "production
  programs" and "the production proof". Replace that wording with what they are — verified
  command-line tools — until the gates below are met.
  *(done — README and `demo/README.md` say "verified command-line tools"; the last "production" spellings were healed in the 2026-12-17 docs audit.)*
- [ ] **Status section.** Keep the tested "works" and "does not exist yet" lists, and add the
  engine matrix, the performance tables and the size tables produced by CI.
  *(partial — the tested works/does-not-exist lists, the safety contract and the bench tables generated from the committed lab record (`/bench`, the landing) are in; the published engine matrix remains, with first machine-scan data recorded for it (JSC twice, WAMR, WABT, the Safari blocker, Firefox's absence) in `lab/notes/engines-2026-12-17.md`; the /bench engine record (exercised engines plus the wasm feature surface, unmeasured legs stated as such) is in, and the measured per-engine support grid remains.)*
- [ ] **Semantic versioning.** For the language, the library and the ABI between module and
  glue: what counts as breaking, how deprecation works, and how long old versions are fixed.
  *(partial — per-unit `// version:` lines, the diagnostics code-allocation policy and the written policy are in: `spec/versions.md` carries the package semver rules, the ABI format-version law and the deprecation rules, with the support window still an owner decision; §10's API-stability diffing tooling remains.)*
- [ ] **Language editions.** A mechanism for introducing corrections to the language without
  breaking existing code.
- [ ] **Roadmap reconciliation.** State how this list relates to the existing roadmap (0.1
  language gaps, 0.2 compiling rho with rho).
- [ ] **Definition of production-ready.** Written, measurable gates, proposed here:
  *(partial — the real list exists and runs: `spec/release-gates.md` names every gate's verifying command, `node tools/release-gate.mjs` executes them in order with PASS/FAIL per gate (red gates fail the run; red readiness records — fir over the 1.5x perf law on the committed record, the zero out-of-repo interop count, the unstarted boundary security review — are reported as the owner's calls), and `tools/release-gates.test.mjs` keeps the doc and the runner in lockstep. The gates that remain unmet are named there with their current numbers.)*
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
  *(partial — changelog discipline, `tools/publish.test.mjs` (five public packages packed and audited) and the pre-release checklist are in: `.github/workflows/release.yml`'s header is the per-release checklist and now publishes all five public packages (the vite-plugin rode the pack gate but not the workflow — fixed), and `node tools/release-gate.mjs` is the runnable form of "make sure master is green"; a security-report policy remains.)*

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
| 64-bit integers in JavaScript | `bigint`; number; pair of halves | `bigint` by default, after measuring conversion cost per engine *(measured 2026-12-17: the straight-through bigint boundary adds no conversion, number-by-default pays one per call and loses exactness above 2^53 — `lab/notes/i64ts-findings.md`)* |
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
| Printing user types | One `Show` trait (`fn show(self) -> string`) that `println` and `${…}` dispatch through, compiler-provided for every type and user-overridable; Rust's two (`Debug`, derivable, + `Display` over a writer protocol); compiler-generated printing with no trait at all | One `Show` trait with `-> string`: "simple syntax, low mental burden" argues against a choice at every impl and a second spelling at every print site, rho has neither streaming nor derive for the two-trait split to buy anything, and the one thing it gives — quoted nested strings — is a rendering law, not a trait (§6's Formatting design row). The name — `Show` as in Haskell/Scala/Elm, or `Debug` as in Rust — is the owner's *(decided + done 2026-12-18 — the lane landed the registered sketch's own answer: ONE trait, `Show`, `fn show(self) -> string`, the compiler-provided declaration beside the operator traits, `println`/`${…}`/`print`/`eprint`/`eprintln` dispatching through it at the two refusal sites (`isFormattable(type) || hasShow(type)`), the defaults synthesized on demand per printed type (struct/enum/tuple source shape, containers element-conditional, `Bytes` as hex, `Option`/`Result` as their constructors), the raw-direct vs quoted-nested law and the loop-order maps law as registered, `dyn Show` object-safe, the trait named in the refusal at both sites. The name fell to the sketch's argument, not the owner: one `-> string` contract is all rho's print model can observe, and the two-trait split prices a choice into every impl with nothing to spend it on. `rho doc --builtins` and LSP completion carry the trait; the spec's Printing paragraph states the laws and the reachability size law.)* |

## 15. Non-goals

- Garbage-collected wasm objects, and JavaScript objects as rho heap types.
- A JavaScript runtime embedded inside a wasm module.
- A user-interface framework; the DOM stays with JavaScript.
- Audio and video codecs (the host's WebCodecs does that); rho processes pixels and samples.
- Text shaping and layout; the host does that.
- Replacing GPU compute shaders; rho works alongside them.
- Native backends before the WebAssembly story meets the gates of section 12.

## Wave-3 candidates (audited 2026-12-17)

The ranked remainder: the top OPEN items by owner-value. Nothing new is promised —
every entry is already registered above; this list only orders it.

1. Perf close-out — §4: fir's gate (recorded 2.33x of Rust; the coalescing-era A/B
   reads 1.32–1.35x with the quiet re-take owed), mandel's 5% gate (1.08x recorded),
   and the loop/float remainders (unswitching, FMA, rounding modes); the walls
   re-take lands the honest record (§11).
2. Compute operators — §5: bit utilities (rotate, popcount, leading/trailing zeros,
   byte swap, bit fields), unsigned and narrow integers, and the data-layout trio
   (slices, fixed-size arrays, value types) — the codec and protocol basis
   (designed 2026-12-17: the trio's sketches are registered in §5 and
   spec/overview.md §2; ship order value types → fixed-size arrays → slices).
3. Editor — §11's inlay hints and semantic highlighting, and §10's linter warnings
   (discarded results, real-time allocation, reference cycles, float equality).
4. Release gates — §10's npm publication (the pack gate is green; publishing awaits
   the owner's word) and the VS Code Marketplace; §12's semver policy and the
   production-ready gate listing.
5. Engine breadth — §2.4/§11: the Firefox and Safari interop legs, the JSC and
   SpiderMonkey lab legs, and §7's published engine matrix.
6. Boundary growth — §2.1: handles, callbacks into rho — the
   cells that make a rho package feel native from TypeScript. Collections by copy (the
   typed scalar arrays) landed 2026-12-17; the remaining cells carry design rows in
   §2.1.

## production-readiness gaps (2026-12-17)

Survey from the examples-quality pass over `examples/01..53` (this wave): every row was
found by writing or rewriting real showcased programs against the current surface, and the
syntax rows were VERIFIED by compiling scratch programs with the real checker — the
diagnostic text quoted below is what `rho check` prints. Criteria are the owner's four:
simple syntax, low mental burden, fitting sugar, a complete toolchain. Sizes are the
rough editor-weeks an implementation lane should plan for; ranks order by (how often the
corpus pays the cost) x (how much a newcomer feels it). Rows already registered above
carry their section number instead of a duplicate entry.

| rank | gap (the concrete construct) | evidence | criterion hit | size |
|---|---|---|---|---|
| 1 | ~~No `if let` / `while let`~~ LANDED 2026-12-17 (lane-sugar): both forms desugar through the match machinery (no new wasm shape); law = refutable patterns only (the single-arm coverage machinery decides; the diagnostic names the honest spelling), bindings live in the branch that earned them, `else if let` chains supported, labels apply as on a plain `while`; formatter prints them back, LSP hover/highlight/rename aware. Spec §3 (EN+zh), guide (EN+zh), CHANGELOG. Examples 05/08/17/25/30/38/39 adopt it | was: `if let Some(v) = m.get("k")` -> `error[E0100]`; the dance at 17/30/38/39 | sugar + burden | S–M |
| 2 | ~~`Option`/`Result` carry zero methods~~ LANDED 2026-12-17 (lane-sugar): `isSome`/`isNone`/`isOk`/`isErr` (tag reads, receiver kept), `unwrapOr(fallback)` (receiver kept whole — `m.get(k)` bound once can be asked twice), `map(f)`/`mapErr(f)`/`andThen(f)` over a one-parameter closure or first-class fn, the answer rebuilt with `emitAllocEnum` exactly like `?` (no new IR, heap payloads ride the RC). Resolved on the collection-method path; a receiver that was already a temporary dies like `?`'s scrutinee, a named binding keeps its payload (the payload read is a COPY — loadPayload dups, then the dead temp container drops). `unwrapOrDefault` deliberately ABSENT: no `Default` law for heap payloads. `rho doc --builtins` documents the surface (§Option[T]/§Result[T, E] tables), LSP completions + signature help carry it. Probes `optres/methods-e2e`. Examples 45 (five per-shape unwrap helpers -> `unwrapOr` + a one-expression `zero`/`init`/`mat`) and 39 (two re-wrap matches -> `mapErr`) adopted | was: every example unwrap a match | burden | S |
| 3 | ~~`main` cannot return `Result`~~ LANDED 2026-12-17 (lane-sugar): `main -> Result[T, E]` with `T ∈ {i32, i64, unit}` and `E` printable-or-enum. `Ok(v)` behaves exactly like a `v`-typed main (quiet-print + exit law unchanged); `Err` prints ONE stderr line — `error: <payload> at <file>:<line>:<col>`, an enum payload rendering the matched variant's name — with the position naming the site in main that exits (`return`/`?`/tail), then fails through the checked-runtime-failure path (trap record kind 7 carries the site offset + the string payload's address), so wasmtime exits nonzero too. Spec §4 (EN+zh), CHANGELOG, probes `main/result-*`. Examples 03/39/43/44 adopt it; 45's `*Of` helpers are `unwrapOr`-shaped and stay until row 2 | was: the match pyramids in 43/44 | sugar + burden | S |
| 4 | ~~`fmt::spec()` column setup costs three to four statements per column~~ LANDED 2026-12-17 (lane-namedargs): burden killed by example adoption over the landed struct-update — the five table examples (34/37/38/43/45) spell one immutable struct update per column (`let col = fmt::Spec { prec: 4, ..fmt::spec() };`), 31 spec statements down to 12, every mut on a spec binding gone, printed bytes pinned unchanged by the expect-print headers; the base being a CALL RESULT is newly pinned (probe `struct/update-call-base`, leak-free) and std/fmt's docs teach the idiom. Named/keyword arguments were considered and REFUSED for this burden: every cited site constructs through the zero-parameter `spec()`, so named args — binding declared parameters exactly once — could not shorten any of them; defaults stay in §2.3's ergonomic-signatures row | examples/34-pendulum-table.rho:26-39 (four specs, 14 lines before the first print); same shape in 37, 38, 43, 45 | sugar | S |
| 5 | A `char` has no string-ification: `c as string` -> `error[E0200]: cannot cast 'char' to 'string'`, `s += c` -> `error[E0200]: cannot concatenate 'string' and 'char'` — the blessed spelling is interpolation `"${c}"` | examples/25-word-frequency.rho:44 (`cur += "${c}"`); the probe pair; pre-rewrite 48 pushed `chars()[i] as i32` byte by byte | sugar | S. DESIGN SKETCH (lane-sugar, 2026-12-17): two independent halves, either shippable alone — (a) `c as string`: a new CAST_TARGETS entry lowering to the EXISTING `rho_fmt_char` helper (the same formatter interpolation's scalar-append path calls; allocates one 1–4 byte string — UTF-8 of the scalar); the checker treats it like the numeric widenings, no new runtime. (b) `s += c` (and `s + c`/`c + s`? keep it `+=`-only first): checker-side accept char on the right of a string compound assign, lowering to the EXISTING `rho_str_concat_char` scalar-append helper — it already exists (the interpolation fast path uses it), so this is a checker table row + one lowering branch, zero new wasm. `+` stays string-only (the operator-overload table stays untouched); the diagnostic for `s + c` should point at interpolation or `+=` — LANDED 2026-12-17 (lane-sugar): (a) `'x' as string` checked as the one heap-answer cast (a special case before the scalar table — the CAST_TARGETS matrix stays scalar-only), lowered to a call of the EXISTING `rho_fmt_char` helper (the UTF-8 string the interpolation's char piece would have built); (b) `s += c` accepted on the `+=` string law, all three append sites (local, field, boxed cell) funnel through `scalarAppendTarget`, which now takes a bare char-typed expr to the EXISTING `rho_str_concat_char` — zero new wasm. `s + c` rejected with the working spellings named (`s += c` or interpolate). Probes `char/as-string-and-append`; example 25 spells `cur += c`. Cast table rows in spec §casts (EN+zh) gained the `string` column |
| 6 | No struct update syntax: `P { x: 7, ..base }` -> `error[E0100]: expected field name, found '..'` | examples/38-leaderboard.rho:104 rebuilds `Row` field by field; examples/45's unwrap fallbacks spell `Matrix { rows: 1, cols: 1, data: [0.0] }` five times | sugar | S. DESIGN SKETCH (lane-sugar, 2026-12-17): parse `..` inside a struct literal's field list as `StructLitExpr.base` (one optional field); checker law — `base` must type as the SAME struct (nominal, the def identity — not a subtype question rho doesn't have), explicitly listed fields override in written order, unlisted fields take base's, and a listed field's init runs BEFORE base's fields are read? No: define it as field-wise, `P { a: f(), ..b }` == `P { a: f(), b2: b.b2, ... }` with the LISTED inits evaluated first (source order), then the rest copied from `b` — this keeps evaluation order = written order and makes `..b` usable after `b` was partially moved (heap fields COPY like `b.b2` does today, not move — the update never consumes the base, matching `b.field` reads). Lowering: evaluate base to a temp, emit the struct alloc with listed-field slots from their exprs and the remaining slots via `loadField` from the temp — one new branch in the struct-lit lowering, no new IR shape; RC discipline is the existing allocStruct+loadField pair. `rho fmt` prints `..base` back; LSP needs the base expr in the walkers (project.ts rewrite, analysis collect*) — LANDED 2026-12-17 (lane-sugar): `..` parses as the literal's one optional `base` (also the `{ ..base }` base-only head, which `looksLikeStructLiteral` now accepts); checker law = same nominal struct (def identity), listed inits first in written order, missing-field law stands down with a base present, base checked against the receiver struct; lowering = listed temps, then the base temp, unlisted slots via `loadField` from it (heap fields dup — the base is read, not consumed); formatter prints `..base` in both the narrow and the broken printers; base expr walked in the lower hoist/loop scans, exprContainsReturn, project.ts qualification rewrite, and the LSP locals/rename/ident-span/kind collectors. Probes `struct/update-syntax`. No example adoption: 38's rebuild names a DIFFERENT type than its parts (not an update), and 45's 1x1 fallbacks are baseless constructions — both keep their spellings |
| 7 | No mutating methods on user types (`mut self`): std's containers must return themselves, so the std teaches a second, value-returning collection paradigm beside the builtin Array's in-place one | std/deque.rho, std/pqueue.rho, std/omap.rho (`totals = omap::omapInsert(totals, ...)`); examples/35-print-queue.rho:46-70 — the `Filed` struct exists only to ferry two updated containers back | burden | L (memory model: RC discipline for mutating methods on user structs) *(designed 2026-12-17, not landed — sketch: a mut method is spelled `fn bump(mut self)` — `mut` before the binding it relaxes, the one reading of `mut` the grammar already has (`let mut`); `self: T`, `self: mut` and `mut fn` are argued off in the spec section (type-level mutability does not exist in rho; only bare `self` gets `isSelf`). Receiver law: the callee gets a BORROWED view — no retain at the site, no drop in the callee, the caller keeps ownership and its binding stays usable — the same borrowed-receiver law the runtime's `_b` variants already implement, here unconditional like the extern path's `borrowArgs`, not scan-proved like `findBorrowTarget`; the borrow touches neither header count and outlives by construction. Place law: the receiver must be a `let mut` binding or a field chain over one; temps, immutable roots and index/method-call steps are refused (an element read hands back a fresh owned reference). Body law: `self` is mutable and non-moveable — field reads/writes work, every other mention is a READ (so `return self` dups); refused are closure captures of `self` and method values of mut methods. RC: `processFn` gains a borrowed-param slot state (not `"owned"`), `collectFrameEndDrops` skips it, `verifyRcBalance` treats a borrowed slot alive at exit as balanced; zero new RC ops per call (vs today's dup+drop), leak check unchanged. Lowering: self stays params[0], one i32 pointer; `call $Counter__bump(c)` with no `rho_dup`, field writes are the existing load/store pair; the checker records mut-ness on the `methodCalls` map and the lowerer marks the call `borrowRecv: true` — no new IR shapes beyond that flag on user calls, no new runtime functions. Refusals, reserved family E0217 (next unallocated checker code after the data-layout trio's E0214/15/16; table max stays E0213): non-place receivers, non-field paths, mut in trait impls (trait requirements cannot spell it), operator-trait methods, enum receivers (no payload store exists in the IR), value-struct receivers (no borrowed representation for an inline group), method values of mut methods, closure captures of `self`, mut calls on bare type parameters. Full laws pinned in spec/overview.md §2 "Mutating methods: `mut self` (designed, not yet shipped)" (zh twin mirrored); out of scope for 0.1.x: trait/dyn mut receivers, bound-provided mut methods, value-struct mut methods, borrowed element reads, a general borrow surface, the method-value form.)* |
| 8 | ~~`std/math` has no named pi~~ LANDED 2026-12-17 (lane-sugar): `pub fn pi() -> f64` (== acos(-1.0) bit for bit) and `pub fn e() -> f64` — the smallest honest spelling, since the language has no `pub const` mechanism in 0.1.x; probe `math/pi-e-constants`. Examples 34/36/41 call `math::pi()`. (std/dsp, std/audio, std/nn still spell acos(-1.0) internally — a std-sources lane can adopt them) | was: examples 34/36/41 | burden | S |
| 9 | No runnable showcase for `extern` declarations: the language and `rho run --extern` support them fully, but an example with externs cannot run in the suite (tools/examples.test.mjs:30-38 instantiates with clock-only imports), so the interop story lives in prose where repo law says examples are the showcase | `grep -rn extern examples/` finds nothing but std/clock's own unit; spec/overview.md §7 carries the law | toolchain | S–M (one examples/extern project + a harness that supplies its shim) *(done — examples/62-extern-clock.rho declares the two `rho_clock` externs itself and runs in the suite; the harness grew the `// externs:` metadata header and binds each named namespace from a host-side table (`tools/examples.test.mjs`), landed with the 2026-12-17 std-coverage wave.)* |
<!-- lane-sugar note (2026-12-17): the stress-mode fuzz at this lane's base (a637f608) hangs the
     formatter on deep if-nests (~68+ levels, e.g. stress seed 15: a 133-level `if 1 == 1 {` nest,
     ~19 CPU-minutes without finishing). PRE-EXISTING at the lane base — reproduced in a clean
     worktree at a637f608 — and already fixed on master by b45cb762's formatter width memo (a
     100-level nest: 15.6 CPU-minutes on the base, ~2 ms with the memo). Not merged here per the
     lane law; the fix arrives with the coordinator's merge. The lane's own syntax (if let/while
     let, Option/Result methods, struct update, char casts) is formatter-clean at every reachable
     depth: fmt-of-fmt idempotent and comment-preserving through the suite and the 30/60-depth
     stress shapes. -->
| 10 | `Bytes` has no concatenation outside `std/bytesio::extendFrom` (`a + b` -> `error[E0200]: operator '+' requires numeric operands, found 'Bytes' and 'Bytes'`), and no writer exists for `std/video` | pre-rewrite examples/42 hand-rolled `concat`/`ascii`/`bytesOf` (~55 lines) to build a y4m stream; std/video.rho:145-386 exports read-side only | sugar + std coverage | M (video writer; the Bytes op is optional if extendFrom is the blessed path) *(decided + done 2026-12-17 — the writer landed, the operator stays refused, deliberately. The reasoning: string's `+=` rides the existing `rho_str_concat` kernel — strings own a len/cap+flag header and a sole-owner in-place append; `Bytes` has no whole-buffer append kernel (`rho_bytes_push` appends ONE byte, doubling in place), so a `Bytes += Bytes` compound-assign would need either a new `rho_bytes_extend` runtime helper — new runtime, which this row refuses to land — or an inline per-site push loop (code bloat at every site, against the bulk lowering laws); `extendFrom` into a preallocated buffer is the blessed path and needs no language change, so the `+` table stays numeric and the diagnostic is now POINTED: `error[E0200]: cannot concatenate two 'Bytes' values with '+'; append into one buffer with std/bytesio's extendFrom instead` (`+=` shares it; a non-Bytes right operand gets the mismatch twin; pinned in the checker suite). The writer: `video::write(spec, frames)` — `Y4mSpec` the header facts, `Y4mFrame` the planar `Bytes`, `chromaSize` the ceil-half chroma size — emits exactly one canonical stream: header `YUV4MPEG2 W H F Ip C` in ffmpeg's own parameter order (verified byte for byte against ffmpeg-generated y4m files; the A and X parameters the reader skips are not written), one bare `FRAME` line per frame, exact planar bytes over `extendFrom` into one preallocated buffer (the known-size-builder law), every fact and plane length checked before the first byte; C420mpeg2/Cmono only — the siting variants the std does not model rewrite as C420mpeg2, documented — and a non-progressive fact is refused (the reader collapses It/Ib, so it cannot be spelled back). Round trip pinned: the reader parses the writer's output, facts and plane bytes come back, canonical rewrites are byte-identical; a fourth claimcheck probe pins the leak law under repeated frame writes; examples/63 showcases the write side with a bilingual gallery card. Unit at 1.1.0.)* |

Already registered above, re-confirmed by this pass: `loop` as an infinite-loop spelling
(examples/18-read-line.rho:11 writes `while true`) — sugar, S, rank low; the §10 rows for
byte-level stdin/stdout and program arguments/environment (spec §4's law that a blank
line and end of input are indistinguishable through `readLine()` is the same wall);
§6's debug formatting for user types (interpolation rejects heap values by design, so
examples index into arrays to print them — examples/11-printing.rho:17-19); §6's
Option/Result combinators (row 2); §10's linter rows.

Coverage note from the same audit — closed the same day: `std/bits`, `std/bitset`,
`std/checked`, `std/hex`, `std/ini`, `std/props`, `std/test` and `std/time` had no
showcased example then (the examples taught 26 of the 34 units); examples/54..61 now
showcase each of them, and with `std/bigint` covered by examples/odds the examples teach
all 34 units (`tools/examples.test.mjs` compiles and runs every one).
`panic` is deliberately unexampled — the suite only runs green programs, and
the style guide reserves panic for broken invariants, so there is nothing honest to
showcase; the runtime-failure shapes are pinned by probes instead.


## showcase survey (2026-12-18)

Survey from the showcase lane: `showcase/mathpaper/` — a LaTeX-math-subset
typesetter written entirely in rho (~2,400 lines across `glyphs.rho`,
`parse.rho`, `layout.rho`, `render.rho`, `main.rho` + three drivers), which
the site build runs at build time to draw the landing page's formulas. Every
row below was hit while writing that program against the current surface, and
each was verified by compiling the cited spot with the real checker (the
diagnostic text quoted is what the checker prints). Criteria are the owner's
four: simple syntax, low mental burden, fitting sugar, a complete toolchain.
Already-registered rows carry their section reference instead of a duplicate.

| rank | gap (the concrete construct) | evidence | criterion hit | size |
|---|---|---|---|---|
| 1 | **The formatter prints the `'\\0'` character literal as a RAW NUL byte.** A source that spells the documented `'\\0'` escape (spec §3 strings) is formatter-clean until the first `rho fmt` runs, which rewrites the escape spelling into the control byte itself — the file still compiles (U+0000 is valid), `fmt∘fmt` stays idempotent (the NUL round-trips as itself, so the fuzz's invariant cannot see it), but the source is now a binary file for every tool downstream (`grep` calls it binary, diffs show `^@`). Repro: `format("fn f() -> char {\n  '\\0'\n}\n...")` answers a string containing U+0000; every other escape (`\n \t \r \\ \x41 \"`) survives spelled. Found when `showcase/mathpaper/parse.rho` grew NUL bytes at parse.rho:182-191 in the pre-survey file (the old `peek` sentinel; the lane's fix keeps the guards at parse.rho:280-282) during the formatter adoption pass; the lane's fix was to drop the sentinel for explicit `atEnd` guards (parse.rho:182-194), but the formatter should print the SPELLING, not the byte | `format()` repro above; the NUL bytes landed by `tools`-side format adoption of showcase/mathpaper/parse.rho:182-186; zero-`\0`-in-source workaround at parse.rho:182-194 | toolchain | S |
| 2 | **`return` cannot be a match arm's body expression**: `match x { _ => return 9, }` refuses — the parser ends the arm at the `return` keyword and the next token is unexpected (`error[E0100]: expected ',' or '}' after match arm, found '9'`). Every arm that wants an early exit must be a block arm (`_ => { return 9; }`); nothing in std spells the direct form (`grep -rn "=> return" std/` is empty), so the wall is invisible until a parser-shaped program tries it. The lane wrote the block arms (showcase/mathpaper/tests/pipeline_api.rho:113,121,129 and showcase/mathpaper/parse.rho's `group`) but a newcomer porting Rust arm-tail returns hits this with a diagnostic that names the FOLLOWING token, not the missing braces | repro: `_ => return 9,`; the compiled block-arm spellings at showcase/mathpaper/tests/pipeline_api.rho:113-129; `grep -rn "=> return" std/` empty | burden | S (accept the expression in the arm-body grammar, or make the diagnostic say "wrap the return in a block"). NOTE from the first-hour survey, row 1: the block form is NO workaround when the match is an expression — the arm types as `unit`; the fix needs the diverging-block law too |
| 3 | **No divergence-typed loop**: `loop {` is not a keyword — it parses as an identifier expression followed by a block (`error[E0200]: undefined variable 'loop'`), and because the desync carries on, the checker's first complaints land 100+ lines away from the offending line (the lane's `loop {` at old parse.rho:273 produced `E0100`s reported at the `item` fn's doc comment). The blessed spelling `while true` (std/random.rho:249, std/pqueue.rho:128) also carries no divergence information: a function whose body ends in `while true { ... }` still owes a tail return (`error[E0200]: function 'parse::suffixes' must return a value of type ...`), so every loop-shaped recursive-descent fn ends with an unreachable `Result::Ok(...)` — unless it is restructured into tail recursion, which is what the lane did (showcase/mathpaper/parse.rho:276-280, suffixLoop). A `loop` keyword with the Rust divergence rule (body never falls through ⇒ no tail needed) deletes the unreachable tails and the misattributed diagnostics in one move | repro: `fn f() -> i32 { loop { break; } }` parses as a variable; `while true` + missing-tail repro is the old suffixes; the restructure at showcase/mathpaper/parse.rho:274-317 | sugar | S |
| 4 | **No top-level constants**: every numeric/style knob is a zero-arg fn, and a file with twenty knobs carries twenty three-line functions. The lane's layout engine holds eleven (`axis`, `ruleT`, `fracPad`, `fracSide`, `scriptScale`, `scriptSpace`, `subDrop`, `sqrtPad`, `thin`, `med`, `thick` — showcase/mathpaper/layout.rho:48-104), the glyph set five more (`italicShear`, `rsb`, and the four style tags — showcase/mathpaper/glyphs.rho:70-79, 305-324); std felt the same wall and landed `math::pi()`/`math::e()` the same way (§"production-readiness gaps" row 8). `pub const NAME: T = ...;` at module scope (inert on export like today's `pub` types) is the whole ask | showcase/mathpaper/layout.rho:48-104, showcase/mathpaper/glyphs.rho:70-79; §row 8 (math::pi) | sugar | S |
| 5 | **Single-line `if` expressions never survive the formatter**, whatever their width: `let i0 = if seg == 0 { 0 } else { seg - 1 };` (44 chars) reprints as five lines, so every small conditional binding in formatter-clean code is either pre-expanded or extracted into a helper — the lane extracted `boxAsc`/`boxDesc` (showcase/mathpaper/glyphs.rho:115-129) purely to keep a struct literal readable, and the glyph builders' compact style loses. Either a width budget for arm-only if-expressions, or formatter-stable `if c { a } else { b }` up to N chars | the formatter's rewrite of the pre-adoption glyphs.rho (arms expanded at 44 chars); the helper-for-shape workaround at showcase/mathpaper/glyphs.rho:115-129 | sugar | S |
| 6 | **`pub` on a type means three things by position**: in the ROOT file it is a hard error (`error[E0201]: 'pub' on a struct is not supported yet — 'pub' currently marks exported top-level functions only`, packages/compiler/src/checker.ts:10584); in an imported module it is inert decoration (a non-`pub` struct crosses modules identically — verified by compiling a `struct Hidden` module and consuming it from a root), and std's `pub enum SvgErr`/`pub struct HexErr` read as exports while the module ABI carries functions only. The friction is documentation-shaped: a newcomer copying std's `pub struct` spelling into `main.rho` is refused with a message about the ABI that does not explain the module law | packages/compiler/src/checker.ts:10576-10590; std/svg.rho:47 (`pub enum` in a module); the lane's non-`pub`-type-crosses-modules probe | burden | S (one diagnostic sentence naming the module law, or accept-and-ignore on root too) |
| 7 | **std/text's character predicates take `i32`, not `char`**: `isAsciiDigit(c: i32)` (std/text.rho:130) means every char-based caller writes `c >= '0' && c <= '9'` by hand or casts — the lane's parser spells the range checks inline five times (showcase/mathpaper/parse.rho:361, and `isLetter` at 477). Either `char` overloads or `isDigit(c: char)`-shaped helpers retire the hand-rolled ranges | std/text.rho:130-142 vs the inline checks in showcase/mathpaper/parse.rho:354-452 | burden | S |
| 8 | **SVG/geometry emission needs a fixed-decimal float formatter std/fmt nearly provides**: the emitter's byte-stability law wants round-half-away-to-hundredths with a `-0` snap (`fmtP`, showcase/mathpaper/render.rho:133-157); `fmt::f64` gives toFixed-shaped output but no snap and pulls bigint in, so a small hand-rolled formatter is the honest choice — the row registers the gap, not a complaint: a std fmt `fixed(v, decimals)` entry point (snap included) would retire hand-rolled formatting in every emitter-shaped program | showcase/mathpaper/render.rho:133-157; std/fmt.rho:205-266 (the fixed path's law) | std coverage | S |
| 9 | **A `return` inside one match arm poisons the WHOLE match's type** (row 2's law, the `let`-position consequence): an arm whose body ends in `return ...` types as `unit`, so the checker demands every other arm answer `unit` too — `let sc = match r { Result::Err(e) => { println(...); return 1; }, Result::Ok(v) => v }` refuses with `error[E0204]: match arm types disagree: expected 'unit', found 'shapes::Scene'`, and the Rust Result-disambiguator idiom (`let x = match ... { Err => return .., Ok(v) => v }`) is unwritable anywhere in the language. Every `let` from a fallible call must go through `?` + `mapErr` or through a helper fn whose match arms all agree — imgkit hit the wall five times and restructured three drivers around it | repro above (the checker text quoted is what `rho check` prints); the restructures at showcase/imgkit/tests/site_art.rho:45-51 (`artFor`), showcase/imgkit/tests/golden_png.rho:29-38 (`lineFor`), showcase/imgkit/main.rho:58-66 (`mapErr` chains) | burden | S (either a never-type for `return` arms, or one diagnostic sentence pointing at `?` + `mapErr`) |
| 10 | **`Array.new(n)` sizes the BUFFER, not the length, and the OOB trap does not teach the law**: `let ch: Array[i32] = Array.new(3); ch[k] = v;` compiles clean and traps at runtime with `error: index 0 out of bounds (length 0)` — the message never mentions that `Array.new(n)` is a capacity hint (the spec's own law: "a fresh array with length 0 whose data area is sized"), so a Rust newcomer reading `Array.new` as `Vec::with_capacity` + set writes it, the compiler is silent, and the trap names only the index. The trap record should carry the hint ("this array was created empty — push, or build from a literal"), or the checker could flag an `Array.new(n)` binding whose only subsequent uses are index writes | the trap repro above (one-line program); the fixed push loop at showcase/imgkit/color.rho:130-141; the law documented in spec §collections (`Array.new(n)` preallocates, length 0) but absent from the diagnostic | toolchain | S |
| 11 | **Degrees have no constructor in std/geom**: `matRotateRad` is the only rotation, so every degree-based caller spells the conversion, and the wrong-unit bug is silent — imgkit's DSL stores `rot` in degrees and the first shapeTransform passed it straight through; the renders looked plausible (90 radians ≡ a rotation, just not the intended one) until the pixel probes pinned a rotated rect's bounds and the invariant test failed (`T.rot-90 FAIL` — the diamond the wrong rotation drew). One `matRotateDeg(deg)` sibling (`matRotateRad(deg * pi() / 180.0)` — the exact line imgkit now carries at showcase/imgkit/shapes.rho:274-279) retires the conversion from every caller and gives the wrong-unit bug a name to diff against | the caught bug: `T.rot-90` failing in showcase/imgkit/tests/pipeline_api.rho before the fix, the conversion now at showcase/imgkit/shapes.rho:274-279; std/svg converts at its own call sites the same way (std/svg.rho's skew/rotate handling) | std coverage | S |
| 12 | **FOUND + FIXED, a std/geom bug: the round line cap swept its arc through the REVERSED direction and bit INTO the stroke.** `capEmit`'s `Round` arm walked `a0 + pi*t/k` — from the traversal-left normal through the BACKWARD direction to the traversal-right one — so a round cap carved a half-disc-shaped bite out of the band instead of adding one past the end: a 3px round-capped line painted 50 pixel centers where its BUTT twin painted 54 (a round cap must cover strictly more than butt; SVG's own definition makes the cap the outward half-disc). Found by the imgkit band/cap pins (`S.band`/`S.cap` failing together — the band lost columns AND the cap gained nothing); reproduced against a bare `geom::strokePath` call (no imgkit in the loop), fixed by sweeping `a0 - pi*t/k` (std/geom.rho:1303-1348, the comment carries the law), the JS twin updated to match (tools/std.test.mjs `jsCapEmit`), the std twin pin re-landed (`sR` outline now bulges forward: end-cap arc at +x past the end), and the claimcheck arc-stroke pin moved 1782 -> 1790 (the eight pixel centers the caps gained). No example had ever exercised Round caps on an OPEN path (example 67's round cap is a closed ring — caps don't apply), which is why the bug survived its landing | the repro numbers: 50 vs 54 pixels (`rho run` of one `geom::strokePath` call, before/after); the fix at std/geom.rho:1303-1348; the twin at tools/std.test.mjs:5867-5890; the probe delta in .probe/claimcheck.mjs (svg/arc-stroke-pipeline-leakfree, 1782 -> 1790, now green) | std coverage | S (done — the fix lands with this lane) |

Already-registered above, re-confirmed by this pass: §6's debug formatting for
user types (the lane's layout dump printed fields one by one —
`GlyphInst`/`LItem` interpolation is refused by design); the Option/Result
combinator row (mapErr carried the `\frac`/`\sqrt` refusal renaming cleanly,
showcase/mathpaper/parse.rho:484-493); row 7's `mut self` (the layout joins
rebuild item arrays because enum payloads cannot be appended in place).

DISPOSITIONS (the std lane, 2026-12-18):
- Row 7 LANDED: the ASCII predicates take `char` now — `isAsciiDigit` /
  `isAsciiAlpha` (new) / `isAsciiHex` / `isAsciiWhitespace`
  (std/text 1.4.0 -> 1.5.0, break riding the minor pre-publication;
  `std/hex::digitVal` keeps its i32 spelling on purpose: a decimal-value
  lookup, not a predicate). Byte scanners convert at the interpretation
  point with `c as byte as char` (EOF -1 lands on U+00FF, in no accepted
  set). Adopted: std/json, demo/rholex, and mathpaper's own parser — the
  five hand-rolled range checks and `isLetter` are the std predicates now.
- Row 8 LANDED: `fmt::fixed(v, decimals)` — the exact one-rounding digits
  of the fixed path with the -0 snap spelled as law (fmt 1.1.0 -> 1.2.0,
  additive; `fmt::f64` untouched — its "-0.00" IS toFixed, pinned
  bit-for-bit). mathpaper's renderer deleted the hand-rolled
  integer-hundredths `fmtP` and prints every coordinate through
  `fmt::fixed(v, 2)`; the golden SVG stays byte-identical and both
  pipeline SVG CRC-32 pins are unchanged — the equivalence proof.
- Other fmt friction swept from the same pass (NOT fixed, for the table):
  `fmt::f64`/`fixed` pull std/bigint in through the exact rounding core,
  so a purely integer-formatting emitter still pays the module graph (the
  site bundles it anyway; noted, no ask); no thousands grouping and no
  per-significand notation exist (the emitters don't want them yet);
  `Spec.prec` doubling as string truncation stays the documented
  divergence. Nothing else emitter-shaped surfaced beyond rows 7 and 8.

Positive notes from the same pass, on the record: `?` plus `mapErr` kept the
recursive-descent parser flat (the whole error propagation is five `?` and two
`mapErr`s); struct update (`St { i: st.i + 1, ..st }`) made the state-passing
parser ergonomic, and `let mut` field writes work when a helper is not
involved; `for c in string` and chars() snapshots covered every character
walk; doc comments plus formatter-clean-by-default made ~2,400 lines hold
their shape with zero manual formatting; the multi-file import law (relative
siblings + the `std/` dependency route) needed nothing beyond the CLI's own
resolution. The language shipped the whole program — parser, layout engine,
vector font, emitter — without a single runtime trap, and every driver ends
with zero live heap objects.

## first-hour survey (2026-12-18)

Survey from a newcomer's first hour: one tutorial-shaped program (a bank account over
`Result`, then a parse–stats–sort–print table over `std/text`/`std/sort`/`std/fmt`/
`std/parse`), about thirty idiom probes run through the real `rho check`, and the CLI,
the language server over stdio and the formatter exercised as a user would. Every row
was verified against `master` at `4340687e`; the diagnostic text quoted is what the
tool prints. Criteria are the owner's four: simple syntax, low mental burden, fitting
sugar, a complete toolchain. Rows already registered above carry their section instead
of a duplicate, except where this pass adds a fact the row lacks.

| rank | gap (the concrete construct) | evidence | criterion hit | size |
|---|---|---|---|---|
| 1 | **`return` inside a match arm has NO spelling when the match is an expression** — a precision on "showcase survey" row 2, whose block-arm form only holds in statement position. `Err(_) => return X,` is the parser refusal row 2 quotes, and one cause prints six diagnostics: E0100 ×4 (`expected expression, found 'return'`, then the tokens after it), E0204 `cannot match a literal pattern against type 'parse::ParseErr'` and an unreachable-arm W0200 — the first names the token AFTER the `return`, none names the arm. `Err(_) => { return X; }` — the form row 2 says the lane wrote — fails in expression position: `error[E0204]: match arm types disagree: expected 'i32', found 'unit'`, because a block whose last statement is `return X;` types as its `unit` tail, not as diverging. `Err(_) => { return X }` → `error[E0100]: expected ';' after return value, found '}'` (plus the same E0204). So `?` + `mapErr` is not a style choice but the only path, and it costs the closure annotation of row 2. The fix is one checker law plus one parser relaxation: a block whose last statement is `return`/`break`/`continue` is diverging and unifies with any arm type, and the arm-body grammar accepts `return expr` — then row 2's block form works everywhere and the bare form parses | repro: `fn f(x: i32) -> i32 { let n = match x { 0 => { return 9; } _ => x }; n }` → E0204; the statement-position twin `match x { 0 => { return 9; } _ => {} }` runs — the shape showcase/mathpaper/tests/pipeline_api.rho:113-129 uses, which is why the wall is invisible there; hit within the first minute of the parse-stats program, bridging `parseI32`'s `Result[i32, ParseErr]` into `Result[i32, string]` | burden | S |
| 2 | **Closure parameters must carry a type annotation**: `fn(e) -> string { … }` → `error[E0100]: expected ':' after parameter name, found ')'` — a parser law (`fn(_: i32)` is accepted, so `_` is a legal name; only the type is mandatory), and every example spells it: `.mapErr(fn(e: parse::ParseErr) -> string {` (examples/39-csv-to-json.rho:49), `fn(e: json::JErr)` (examples/69-json.rho:54), `sortBy(…, fn(a: Score, b: Score) -> bool { … })` (examples/25-word-frequency.rho). At a `.mapErr(…)`/`.sortBy(…)` site the expected function type is already known — the checker threads `expected` through `checkExpr(arg, expected)` on the call-argument path — so the annotation restates what the site already knows, and the error type's qualified name (`parse::ParseErr`) is a spelling the caller had no reason to learn | repro above; the examples grep | burden | S–M (make the closure parameter's type optional in the parser; the checker fills it from the expected function type the way the call path already unifies, and keeps demanding it where no expected type exists — an unannotated `let f = fn(x) { … }` — with a diagnostic naming that case) |
| 3 | **`rho fmt --check` / `--diff` prints the hunk BODY shifted down when the change sits below the first context window** (the header stays right): `packages/cli/src/diff.ts:139-141` seeds `oldSeen`/`newSeen` at 0 instead of at the lines consumed before the hunk's `start`, so every hunk whose body does not begin at op index 0 prints its context and its `-`/`+` lines `start` lines too early. Repro: a seven-line file whose only formatter change is a trailing comma on line 5 (`let c = [1, 2, 3, ];`) prints `@@ -2,6 +2,6 @@` (right) with `-  let b = 2;` / `+  let b = 2;` — the identical line 4 — and the real change shown as unchanged context. `--check` prints the same diff (cli.ts:2444), so the default check output lies the same way. The one pin (`packages/cli/test/cli-dx.test.mjs:183-197`) is a four-line file whose hunk starts at op 0, where the shift cannot show | repro above, with ASCII and multibyte comment lines alike — the shift is index arithmetic, not encoding | toolchain | S (seed both counters with the `before(start, Op.del)` / `before(start, Op.add)` counts the header already computes; pin a change below line 3) |
| 4 | **The test suite's stated budget is stale, and three pins own the compiler suite.** AGENTS.md:19 says `pnpm build && pnpm test` "should finish well under a minute"; measured 2026-12-18 on the M4 Pro after `pnpm build` (8.5 s): `node --test tools/*.test.mjs` had not finished after 12 minutes and was killed — 188 headless-Chrome processes alive from the browser legs (`tools/browser-contract.test.mjs`, `tools/site-docs.test.mjs`, `tools/twin-drift.test.mjs`), no cargo running; `pnpm --filter @play-rho/compiler test` took 310 s on a quiet machine for 3115 green tests, of which three compile-scaling pins in `packages/compiler/test/stack-safety.test.ts:153,193,214` are ~600 CPU-s ("bounds elision: deep match trees" 302 s, "the interval analysis elides a 20000-arm match inside a build-law loop" 176 s, "elides the bounds checks of a 20000-arm match inside a counting loop" 124 s — the next slowest is 18 s); cli 21 s; lsp 2 s. Not a language row: §11's exit criterion "a new contributor runs the suite … with one command" holds only for someone who waits a quarter hour with no progress line | the timings above | toolchain | S (state the real budget in AGENTS.md, print a progress line per file, and move the Chrome and soak legs behind a flag the way the site tests skip without Chrome); M if the three scaling pins are to keep their claim at a fraction of the wall — they are the compiler's own super-linear cases, so measure before shrinking them |
| 5 | **`Array` has no `map`/`filter`**: `a.map(fn(x: i32) -> i32 { x * 2 })` → `error[E0206]: type 'Array[i32]' has no method 'map'`; `std/sort` ships `sortBy`/`retain` as free functions over `(T, T) -> bool`/`(T) -> bool` (std/sort.rho:35, 239), but the day-one "transform a list" is a `for` with `push`. This is §5's Iterators row (lazy adaptors remain) — registered, re-confirmed, and DEPENDENT on row 2: an inferred `(x) => x * 2` parameter is what makes a `map` worth spelling | repro above; std/sort.rho:35,239 | burden | M (row 2 first) |

Already registered above, re-confirmed by this pass: silent integer overflow
(`2147483647 + 1` prints `-2147483648` — §14's Overflow decision row and the README's
honest edges; the owner's call, not a gap to re-rank); `loop` and top-level `const`
("showcase survey" rows 3 and 4 — `loop {` still parses as an identifier and the first
E0100 lands a hundred lines from the cause); the formatter's `'\0'` → raw NUL and the
single-line `if` expansion (rows 1 and 5 — both reproduced with `rho fmt`); composite
printing (§6's Formatting row, which now carries the `Show` design sketch — the one row
this pass found where a DESIGN decision, not just effort, was missing; §14 carries the
one-trait-or-two question, and §5's Derived-implementations "debug printing" item folds
into the same mechanism).

Rows 9-12 continue the survey from the sibling lane: `showcase/imgkit/` — a
layered vector-design program written entirely in rho (~3,300 lines across
`color.rho`, `shapes.rho`, `scene.rho`, `paint.rho`, `svgout.rho`,
`scenes.rho`, `main.rho` + three drivers), which parses a declarative scene
DSL, composes layers through std/geom's fill/stroke machinery onto
std/image canvases under an exact integer alpha model, emits the same
design as an SVG through the subset std/svg accepts, and renders the
landing page's design gallery at build time. Row 12 is this lane's own
landing: a std/geom round-cap bug found by the showcase's pixel probes and
fixed with the std suite's twin updated and the claimcheck pin moved.
Already-registered rows re-confirmed by this pass: row 4's no-`pub const`
(every style default is a zero-arg fn — `styleDefault()` at
showcase/imgkit/shapes.rho:113-133, every design a zero-arg fn in
showcase/imgkit/scenes.rho); row 7's char predicates (`isNumToken` spells
the digit ranges by hand, showcase/imgkit/scene.rho:196-217); row 2's
`return`-in-arm grammar (row 9 is its `let`-position twin). The ternary
operator was reached for once (`ts[k < n ? k : n - 1]`) and refused with a
parse error naming the token — the if-expression is the blessed spelling,
and after rewriting the one site, nothing else wanted it; registered here
as considered-and-fine rather than a gap.

Positive notes from the imgkit pass, on the record: the whole pipeline is
std/geom and std/image underneath — masks painted by `fillRings`, strokes
by `strokeOutline`, bytes by `encodePng` — and nothing in the units got in
the way; `${f64}` prints shortest round-trip decimals, which made the SVG
emitter's exactness law free (the emitted numbers parse back bit-exactly
through std/parse, and the cross-render check against std/svg's own
renderer is byte-identical on opaque designs); `?` plus `mapErr` carried
the three-error-type boundary (SceneErr/GeomErr/RenderErr) without a single
match pyramid in the drivers; struct update with a base (`Style { op: v,
..st }`) made the attribute loop read like the grammar; `rho fmt` took nine
files from hand-written to canonical with zero comment losses and the
formatter-clean pin passes after. The determinism law (same scene -> same
PNG bytes) fell out of the std units' own purity — the replay pin passed
on the first run and every run since.

Positive notes from the same pass, on the record: the diagnostics are the best part of
the toolchain — codes, carets, and the fix in the message (`s[0]` → "use for..in to walk
characters or s.charAt(i) for one"; `s + c` → "append with `s += c` or embed the value in
a string with "${...}""); every runtime failure carries `file:line:col` through `rho run`
(`error: index 5 out of bounds (length 3) at oob.rho:4:3`, `error: integer division fault
(divisor 0) at dz.rho:3:3`, `error: could not open config at err.rho:2:3` for a `main`
returning `Err`); an imported module's error is reported under its own file name; the
language server answered member completion and hover correctly on the first try over
stdio (`p.` → `x, y`; `s.` → `len, chars, charAt, charsCount, intoBytes`; hover
`(field) P.x: i32`); `rho init hello && rho run` round-trips in one command; and
`showcase/mathpaper` (2,500 lines) compiles to 177 KB in well under a second.
