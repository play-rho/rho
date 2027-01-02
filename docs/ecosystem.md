# The package ecosystem

What each package in this repository is for, what it depends on, what it
ships, and what proves it working. The tree is the truth this document
restates: every package lives under `packages/`, every fact below has a
test that fails when it stops holding — `tools/versions.test.mjs` checks the
one-version rule (every package declares the compiler's `VERSION`),
`tools/packages.test.mjs` pins the std and `@rho-libs` unit sets against
the catalog (`tools/package-catalog.mjs`, the package list in data form),
and `tools/publish.test.mjs` pins the public package list and audits every
public tarball. A package added, removed, or re-depended updates this page
in the same change — the same freshness guarantee the errors page carries for the
diagnostic registry.

## The dependency rule

The graph is a tree with two roots. `@play-rho/compiler` depends on nothing
at runtime — zero runtime dependencies, free of Node-only APIs (`fs`,
`path`, `child_process`), so it bundles for the browser; that property is
the charter's pillar and the compiler suite keeps it green. Everything else
in the `@play-rho` scope sits downstream of the compiler; the `@rho-libs`
packages are rho source libraries with no JavaScript dependency graph at
all. The std is a dependency like any other — there is no `stdRoot` option
anywhere in the toolchain, and no host injects anything: a program's
`import "std/<unit>"` resolves through the route its rho.toml declares
(`std = { package = "@play-rho/std", version = "^0.1.0" }`, recorded and
installed by `rho add @play-rho/std`, the manual fallback being the same
entry beside `npm install @play-rho/std`) or a vendored path entry the
table spells instead. An undeclared std import refuses naming both steps.

## The @play-rho packages

| Package | Goal | Depends on | Shape | Acceptance |
| --- | --- | --- | --- | --- |
| `@play-rho/compiler` | The compiler: lexer, error-recovering parser, type checker, IR passes, deterministic reference counting, the WebAssembly emitter, the diagnostic registry, the formatter's engine. | nothing (zero runtime dependencies) | bundled `dist` with one public entry; `VERSION` in its leaf module; the diagnostic registry one row per code | the compiler suite (its `test:fast` filters the soak pins), every `tools/claimcheck.mjs` probe, the site's browser bundle of the same sources |
| `@play-rho/core` (private) | The runtime as a package identity: the allocator, reference counting, object headers, container layouts, string encoding, template formatting, trap record and shadow stack the compiler emits into every module. | nothing | `SURFACE.md`, regenerated from the emitted surface | `packages/core/test/surface.test.mjs` — the surface record cannot drift from what the compiler ships |
| `@play-rho/runtime` | The browser-usable runtime: the wire protocol the generated glue shares — the `rho_abi` load gates, the view machinery, the composite descriptor walk, the WASI streams shims, the module-level error classes, default bindings for std's system-service extern groups. | compiler | `dist` consumed by the glue, the site's runner and the bundler integrations | `packages/runtime/test` plus `tools/abi-conformance.test.mjs` over the real pipeline |
| `@play-rho/resolver` | The shared Node-side resolver every package-aware host imports: `rho.toml`'s authoring grammar (identity, the source root, the `[dependencies]` table) with one parser and one set of refusals, each dependency route resolved to the physical package or directory its imports answer under (the installed package's actual name, the canonical realpath, the `registry`/`workspace`/`file` origin, the configured source root, the readonly status), and the one-way npm publication projection `rho pack` stages and `rho sync` materializes. | nothing | a `dist` library with one public entry; the subset-of-TOML parser underneath rides here | `packages/resolver/test` (the resolution, add/remove and drift suites) |
| `@play-rho/cli` | The `rho` command: build, check, run, test, fmt, doc, lint, init/new/package — manifest-based projects, the shared `.rho-cache/`, the size and why reports, the profiles. | compiler, resolver, runtime | one `bin` (`dist/cli.js`), the per-command manuals in its help, the manifest grammar — the tarball carries no library trees; `std` and the `@rho-libs/*` packages install with npm like any dependency | `packages/cli/test` (build, run, test, fmt, package, worker, lib-build legs) and the publish gate packing its tarball end to end |
| `@play-rho/lsp` | The language server (`rho-lsp`) over JSON-RPC stdio: diagnostics, hover, completions, rename, go-to-definition, references, semantic highlighting, inlay hints, quick fixes, the degraded states — plus the rho-dap debug-adapter adapter and the Node-free analysis the playground shares. | cli, compiler, resolver | `dist` server + the analysis worker the extension and the site host | `packages/lsp/test` — the analysis, completion and degraded-state suites |
| `@play-rho/playground` | Framework-free playground building blocks: program runner, syntax highlighter, code editor, share links, the exports and module-size panels. | compiler, lsp, runtime | `dist` components the site composes; no framework dependency | `packages/playground/test` and the site's page tests running the same components |
| `@play-rho/std` | The standard library as an ordinary rho source package: the units a program imports after `rho add @play-rho/std` records the dependency in its `rho.toml` (`std = { package = "@play-rho/std", version = "^0.1.0" }`) and installs the package — nothing injects it, and an undeclared `std/…` import refuses naming both steps. | nothing (rho sources) | `rho.toml` (the authored authority) beside its declared source root `src/` — `import "std/<unit>"` resolves `node_modules/@play-rho/std/src/<unit>.rho`; the `package.json` beside the manifest is the generated publication projection | `tools/packages.test.mjs` (set-equal with the catalog), `packages/std/test/pack.test.mjs` (the tarball recipe), `tools/package-readmes.test.mjs` (the README's install-and-run session), the unit count checked in `tools/roadmap.test.mjs` |
| `@play-rho/vite-plugin` | Import `.rho` files directly in a vite app: build-time compilation, the wasm asset, the generated glue, a `.d.ts` beside each source, the dev server compiling through the same path as the build. | cli, compiler, runtime | a vite plugin with its fixture projects and declaration generator | `packages/vite-plugin/test` (the fast suite; `browser.test.mjs` is the Chrome leg of `pnpm test:browser`) |
| `@play-rho/esbuild-plugin` | The same `.rho` import story for esbuild: build-time compilation served as generated ES-module glue; a Rollup plugin can wrap it. | cli, compiler | an esbuild plugin + fixture projects | `packages/esbuild-plugin/test` (plugin, mode, rollup legs) |
| `@play-rho/webpack-plugin` | The same `.rho` import story for webpack: a loader + plugin pair compiling each module with the project's `rho.toml` shaping it, the same generated glue, a `.d.ts` beside each source. | cli, compiler | a webpack loader + plugin + fixture projects | `packages/webpack-plugin/test` (plugin, mode, feature legs) |
| `@play-rho/register` | Run `.rho` files from Node: `node --import @play-rho/register app.mjs` resolves every `.rho` import through Node's module hooks, compiled with the project's `rho.toml`. | cli, compiler | an import hook entry point | `packages/register/test/register.test.mjs` |
| `@play-rho/prettier-plugin-rho` | Format `.rho` files from prettier: a thin client over the compiler's canonical formatter — the output is `rho fmt`'s byte for byte, and a refused file comes back untouched, never losing a comment. | compiler | a prettier plugin entry | `packages/prettier-plugin-rho/test` plus `tools/prettier.test.mjs`'s examples and LSP-agreement legs |
| `@play-rho/site` (private) | The website: landing, playground, guide, examples, spec and ABI pages, the std reference, the bench page — static, published under GitHub Pages' `/rho/` sub-path with every URL relative. | cli, compiler, lsp, playground, runtime, vite-plugin | `dist/` static files built by its vite pipeline; the compiler bundled to one lazily loaded `assets/compiler.js` | `packages/site/test` (`site.test.mjs` is the Chrome page leg of `pnpm test:browser`; the corpus, units and i18n tests ride the fast suite) |
| `rho` VS Code extension (`packages/vscode`, private) | Editor support: highlighting, snippets, completions, hover, go-to-definition, rename, formatting, build/test tasks, the server's degraded-state surface. | compiler (it drives the `rho-lsp` and `rho-dap` executables rather than importing the server) | a VSIX — never an npm package | `packages/vscode/test` (extension, grammar, server suites) |
| `@play-rho/realhw` (private) | The real-hardware embedders behind the host replay groups: a real `WebGLRenderingContext` behind `rho_webgl`, Web Serial's USB half behind `rho_serial`, the real WebCodecs circuit, a real `GPUAdapter`/`GPUDevice` behind `rho_webgpu`. | compiler | the drivers implementing the same host interface the recorded replay engine implements | `packages/realhw/test` — the replay contract must answer byte for byte as the replay engine's; the browser leg skips without a browser, naming it |

The public npm list is exactly the non-private `@play-rho` packages above
(`tools/publish.test.mjs` pins it and packs each tarball; the site stays out
of the registry, the extension is a VSIX, `realhw` is a development
harness, and `core` is the workspace's surface record, never a registry
package). Every package declares the compiler's `VERSION` — the one-version
rule `tools/versions.test.mjs` checks.

## The @rho-libs packages

Rho source libraries a program installs when it needs them; each carries its
`rho.toml` (the authored authority) beside its declared source root `src/`
(the same package shape as std), and the CLI ships none of them — a program
that imports one adds the package by name (`rho add @rho-libs/<name>`, which
records the manifest entry and installs through the project's package
manager).
The catalog (`tools/package-catalog.mjs`) is the dependency table in data
form; every package declares std in its manifest, and the sibling
dependencies follow the catalog's rows: `graphics` adds `binary` and the
kernels its byte-window stages share, `audio` adds the kernels its FIR
walks share and the ndarray its spectral transforms route through, `nn`
and `ndarray` add the kernels their exact-order sums and copies share, and
`tensors` adds kernels and ndarray.

| Package | Goal | Depends on | Units |
| --- | --- | --- | --- |
| `@rho-libs/collections` | The ordered containers: ring deque, binary pqueue, bitset, LRU/LFU caches (the ordered map lives in std as `std/omap`). | std | `deque`, `pqueue`, `bitset`, `lru` |
| `@rho-libs/binary` | The byte-level kit: Bytes Reader/Writer cursors, the wire-format codec (varints, tagged fields, COBS, CRC-32), the recorded-host protocol kit (the pending-request table settling out-of-order by sequence, ttl-tick expiry by name, the stream reassembler joining mid-stream and resyncing past damage), DEFLATE/GZIP inflate. | std | `io`, `codec`, `protocol`, `inflate` |
| `@rho-libs/crypto` | SHA-256/512 with their RFC 2104 HMACs and constant-time equality, pure rho. | std | `crypto` |
| `@rho-libs/decimal` | The money fixed-point: a five-limb decimal with total saturating overflow, exact arithmetic, quantize modes, strict positioned parse. | std | `decimal` |
| `@rho-libs/csv` | RFC 4180 CSV: parse over plain, quoted, escaped and multi-line fields, strict record-shape checks, positioned errors, both writers. | std | `csv` |
| `@rho-libs/ini` | The INI config grammar: sections, keys, values, comments, strict positioned errors. | std | `ini` |
| `@rho-libs/xml` | The lenient XML/HTML tokenizer: eight token kinds positioned by character index, references riding raw, the recoveries a hostile driver pins. | std | `xml` |
| `@rho-libs/graphics` | The image and geometry kit: PNG/PPM and the RGBA toolkit, 2D geometry, 3D linear algebra, color spaces, fonts, the SVG subset, the design compositor, hyphenation, the TeX typesetting kernel, the PDF writer. | std, binary, kernels | `image`, `geom`, `linalg`, `color`, `font`, `svg`, `design`, `hyphen`, `tex`, `pdf`, `mesh` |
| `@rho-libs/audio` | The audio and video kit: DSP primitives (FFT, filters, windows), the host audio graph surface, the WAV reader/writer, y4m video frames. | std, kernels, ndarray | `audio`, `dsp`, `wav`, `video`, `blocks` |
| `@rho-libs/web` | The host web surfaces through the extern groups: `rho_canvas`, `rho_webaudio`, `rho_serial`, `rho_midi` (the recorded device session, the SMF reader/writer beside it), `rho_webgl`, `rho_webcodecs`, `rho_webgpu` — each supplied by the host (a built-in recording in `rho run`, the site's real surfaces, or `--extern`), each with its replay contract. | std | `canvas`, `webaudio`, `serial`, `midi`, `webgl`, `webcodecs`, `webgpu` |
| `@rho-libs/kernels` | The numeric kernels: the typed vector/gemm/conv/byte/shared units, the numeric protocol (`Cell`, `Numeric`, `Integer`, `Real`, `Dtype`) with one impl per dtype row, the marker types, and the generic scalar-first surface over `Slice[T.Store]` with preallocated `*Into` outputs and allocating twins: elementwise and math kernels, masks and selection, broadcast-aware binary kernels, blocked fixed-order reductions with sequential spellings, small-integer families, storage conversions (FP8 codecs, f16/bf16/f8 buffers beside their lane arms — a stored lane group to one `F32x4` and back, bit-identical to the scalar codecs over every stored pattern, the dtype table's stored-only float rows widening through them in the protocol's window forms, 4-bit nibble pack), generic GEMM and convolutions, quantization and mixed-precision GEMM/convolution — explicit SIMD window arms under `#[cfg(simd)]` beside scalar fallbacks, per-operation performance classes in the API docs, typed `KerErr` refusals with the zero-divisor pre-scan, and `std/math` calls. | std | `vector`, `vectorf32`, `intvector`, `bytes`, `gemm`, `conv`, `shared`, `protocol`, `markers`, `convert`, `ops`, `reduce`, `mask`, `broadcast`, `smallint`, `matmul`, `convolve`, `quant`, `mixed`, `cmath` |
| `@rho-libs/ndarray` | The dense row-major ndarray, one generic `NdArray[T: Cell]` handle over the allocated storage slot for every row of the kernels' dtype table (the Dtype rows, the mask row `bool` beside them; a user cell joins by its own `impl Cell for T`): the structural surface — shape-checked construction from flat arrays and nested literals, bounds-checked `get`/`set` with the typed `tryGet`/`getOr` reads, the O(1) views (`transpose`/`reshape`/`row`/`col`/`window`/`slice` — views copy zero cells and alias write-through), `toArray`/`copy`/`clone`, value equality and a nested display, the iterators, the bytes accessors; the numeric surface bounded `[T: Dtype]` — the constructors and `astype`, the elementwise family with its no-temporary Into forms and the broadcast join spelled by the plain family, the scalar reductions in the kernels' blocked fixed order with the sequential spellings beside them, the axis reductions with keepdims, the statistics, sort/search, `dot`/`matmul` (1-D promotion, transposed views served by the strided walk, batched ranks) and the norms, and the operator impls beside the functions; the erased `AnyArray` (bytes + shape + tag, the checked `asArray[T]`, the dtype-free names); the mixed-radix FFT; and the dense linear algebra unit over `NdArray[T: linrow.Row]`: the LU (partial pivoting), Cholesky and Householder QR factorizations answering reusable handles with their `*Into` in-place forms, the solvers riding them (`solve`, the triangular pair, `choSolve`, `qrSolve`, `lstSq` with the reported rank), `inv`/`det`/`rank`/`cond` (the 1-norm estimator), `matrixPower` and the pivoted rank-revealing QR, all `Result`-typed over `LinErr` with the stated tolerances and accuracy bounds — the two float rows and the two complex rows under the Hermitian convention. | std, kernels | `storage`, `array`, `numeric`, `anyarray`, `fft`, `linrow`, `linalggeneric` |
| `@rho-libs/tensors` | The tensor container: one file format for arrays and quantized weights — the fixed little-endian header (the `RHOTNSR\0` magic, the 1.0 format version, the CRC-32 over everything after the checksum field), one self-describing record per tensor (the shared dtype tag encoding, the rank, the UTF-8 name, the element count, the row-major shape, the payload's offset and length, the quantization record), payloads at 8-aligned offsets with the 4-bit rows packed low nibble first — `writeTensor`/`readTensor` and `writeSet`/`readSet` over `Bytes` or an open file, views written in row-major order in one pass, and every hostile input answered by the typed error naming the field before any allocation sized by the file's own numbers. | std, kernels, ndarray | `tensors` |
| `@rho-libs/nn` | The neural-network kit: dense layers with ReLU/softmax, the training half (gradients, backward passes, optimizers), the SIMD-accelerated matmul. | std, kernels | `nn` |

`tools/packages.test.mjs` holds both tables against the disk set-equality
both ways — a unit moved, added or removed without its catalog row (or this
page) fails the suite.

## The kernels contract

Every one-dimensional kernel in this package carries an **explicit vector
arm**: a private core declared twice, the `#[cfg(simd)]` walk through the
builtin vector families (`F64x2`, `F32x4`, `I32x4`) and their unchecked
array
windows, and the `#[cfg(not(simd))]` plain scalar loop that the tail of
every accelerated walk uses too and that a `features = []` build answers
with alone. The `kernels/gemm` matmul cores run the same pair shape at
tile grain — a blocked, register-tiled vector walk beside the plain scalar
spelling (every output cell still takes its k-ascending,
one-multiply-one-add chain in a register accumulator — the vector walk
moves no arithmetic). No kernel leans on the compiler's auto-vectorizer to
honor its speed: the vector operation is the same per-cell IEEE (or wrapping
integer) operation the scalar loop performs, so **results never move** —
every answer is one fixed bit pattern under every build, every engine and
every tail shape, and the package's pins hold every driver's output
byte-identical under both builds. A kernel's speed is the source's stated
class, not the recognizer's coverage.

The matmul cores' tile arithmetic (why four rows per register tile, why the
column blocks, where the remainders go) is stated once on the core pair's
comment in `src/gemm.rho`; the measured records against the hand-written
walks, the plain optimized loops and the SIMD-off baselines — on both
engines and across the small, medium, bulk, non-square and tail-unfriendly
sizes — live in the repository's
[measurement records](https://github.com/play-rho/rho/tree/master/lab/results)
and are held by the calibrated gates in the repository's test suite.

The convolution cores state the same contract at window grain
(`src/conv.rho`): the 2-D walks cover a block of output cells per step on
four `F32x4` accumulators (one kernel splat per tap feeds all four), the
FIR walks a block of output cells per step on four `F64x2` accumulators
over a zero-padded signal, and the same padding's out-of-range taps stay
skipped — never added — so every rim cell keeps the `+0.0` a padded
reimplementation would flip to `-0.0`.

Per operation the contract is:

- **A stated performance class.** Every public operation's doc carries a
  `# Performance` section: **Accelerated** (the window arm under a simd
  build, the scalar loop under `features = []`), or **Scalar** with the
  reason — the float `sum`/`dot` promise the strict left-to-right IEEE
  chain (a wider walk would reassociate it), the closure `map`/`zipMap`
  apply a caller function no vector face exists for, and the integer
  division walks have no lane divide in the wasm SIMD set.
- **Deterministic order, documented.** Integer operations are bit-identical
  under any build. Float reductions and dot accumulate strictly
  left to right (element 0, element 1, …, one multiply then one add per
  element where the formula says so); gemm accumulates each output cell over
  `k` ascending. `+Inf`/`-Inf`/`-0.0` and the float `.min()`/`.max()` NaN handling
  follow the language's own builtin semantics, stated per function.
- **Allocation-free cores.** Every `*Into` function writes into a
  caller-provided output array and allocates nothing (the `std/memory`
  allocation-delta checks in the package's test suite hold this). The
  allocating convenience forms (`fill`, `copy`, `scale`, `add`, …) are
  one-call wrappers over the cores.
- **Typed errors, no traps.** Shape mistakes — a length pair asked to agree,
  an output without room, a zero integer divisor, a negative dimension —
  answer `KerErr` variants carrying the numbers; nothing traps on user input.
- **Aliasing answered per operation.** The one-dimensional cores read only
  same-index cells and write each output cell after its reads, so the output
  array may be the same object as any input (in-place `axpyInto(out, a, x,
  out)` is defined and exact). gemm reads cells other iterations still need:
  its `out` must be a third array, a documented caller obligation (rho has
  no identity test, so the check lives in the caller, not in a runtime
  branch).
- **Integer overflow, stated.** The i32 vector arithmetic follows the
  release wrap rule; the vector instruction has no trap face, so a build
  stamping overflow (`[build] overflow = "trap"` or the debug build) must
  hunt through the scalar arm — spell `features = []` beside the trap knob.
  `intvector`'s `sum`/`dot` accumulate in i64, so realistic inputs never
  wrap at all.

**The numeric protocol.** `kernels/protocol` carries the design record's
protocol section (`spec/internals/numeric-surface.md` section 11): the
five traits `Cell`, `Numeric`, `Integer`, `Real` and `Dtype`, their
receiverless members and associated types, the checked division's
`DivErr`, and one impl per row of the dtype table — the plain rows store
and compute in themselves, the narrow rows and the stored-only float rows
store bytes and compute through their widening, the marker rows
(`kernels/markers`) store bytes and compute in `f32`, and `bool` is a
`Cell` row with no compute type. Per-dtype impls plus monomorphization
are the specialization: a bounded body's operators lower to plain
operations, and a match on `T.TAG` folds to one arm per instantiation.
The protocol compiles under both the `simd` tier and its absence — the
SIMD members carry a gated arm and a trap arm under
`#[cfg(not(simd))]`, while the scalar answers stay identical.

**The generic surface.** Beside the typed units, the generic
units (`convert`, `ops`, `reduce`, `mask`, `broadcast`, `smallint`,
`matmul`, `convolve`, `quant`, `mixed`) accept borrowed
`Slice[T.Store]` windows, write caller-provided `*Into` outputs, answer
typed `KerErr` refusals (with the zero-divisor and signed-minimum-over--1
pre-scan before any write) and state every public function's class in
its doc: **Accelerated** for the SIMD window walks of the elementwise
and fill cores, **Scalar** with the reason for the math, mask, strided,
reduction and integer walks (the blocked reduction schedule keeps one
scalar accumulator per vector slot so every build answers the same bits).
The float reductions use blocks of 8192 cells and the pairwise closing
order; `sumSequential` and `dotSequential` keep the strict left-to-right
chain. The math kernels call `std/math`; the storage conversion kernels
implement the OCP 8-bit float rounding and subnormal rules and the
standing 16-bit float round-to-nearest-even rule.

## The ndarray design

- **One canonical order.** Row-major, the layout kernels' gemm spells: the
  last index varies fastest, dimension `d` steps by the product of the
  dimensions after it. The array's own flat IS that layout, so `matmul`
  feeds `gemm.matmul` directly — no input copy.
- **No hidden copies.** `get`/`set` are direct flat indexing — nothing
  copies on the accessor path (an allocation walk in the package's test
  wiring holds this). The operations that DO copy say so in their own
  docs: `fromElements`/`from` (the array owns its cells),
  `reshapeCopy` (the non-contiguous reshape's spelled twin), `flatten`
  (a fresh contiguous rank-1 array, always copies, from any view),
  `toArray`, `copy`/`clone`, `astype`, and `shape` (the shape is the
  array's own, so reading it answers a fresh array). The view names
  copy zero cells — see the views bullet below.
- **Two elementwise registers.** The convenience forms — `add` through
  `divScalar`, `map`/`zipMap`, the six mask comparisons — answer a NEW
  array: readable expressions, one documented allocation per answer. The
  no-temporary forms — `addInto`/`subInto`/`mulInto`/`divInto` and their
  scalar twins, the fused `mulAddInto(out, a, b, c)`, and the axpy
  family (`axpyInto`, `scaleAddInto`, the shared-arena `axpyShared`)
  — write into the caller's own array and allocate
  nothing (the compiled test wiring walks the generated IR and pins zero
  real allocations across the family). Every core reads each cell
  before it writes it, so `addInto(a, a, b)` is the exact `a += b` and
  `out` may alias an input; the fused form composes over a distinct
  accumulator, `mulAddInto(acc, a, b, bias)` the exact `acc = a * b +
  bias`.
- **Scalar reductions, one stated rule each.** `sum`, `product`, `min`,
  `max` and `countTrue` read the cells in one pass and answer a scalar —
  nothing copies. Every float fold is the kernels' blocked fixed order —
  one answer for one length and its values in every build and at every
  worker count — with the sequential spellings (`sumSequential`,
  `dotSequential`) beside them; a NaN cell poisons the fold, and the
  `nan`-prefixed twins are the skipping spellings where the propagation
  differs. An empty axis answers the typed `EmptyAxis`, never a silent
  identity. The folds answer the row's compute type — the dtype table's
  own column (an `i16` sum is an `i32`, a stored-float row computes in
  `f32`) — the accumulator rule the kernels pin per row.
- **The transpose is a view.** `transpose` answers its own handle over
  the same cells — the shape reversed, the strides swapped, zero cells
  copied — aliasing write-through both ways, and `transpose` twice is
  the original layout, `==` to its source. `dot`/`matmul` ride the
  kernels' own cores entered with the arrays' own windows — the stored
  row-major layout, no input copy; a transposed view on either side is
  served by the strided walk (the one documented materialization is the
  non-contiguous corner a stride walk cannot spell), and every refuser
  checks its shape before any work.
- **A window is a view; a broadcast writes its own cells.** `window`,
  `row`, `col`, `slice`/`sliceRanges`, `flip` and `ravel` answer their
  own strided handles over the same buffer — zero cells copied, the
  alias rule riding both directions (a write through the view lands in
  the source's cell, a write to the source shows in the view); the
  language's borrowing accessors hand a loop's kernels windows under
  the slice scoping rule. Broadcasting follows NumPy's rule — ranks
  align from the right, a dimension of 1 stretches, anything else is a
  typed shape refusal: the elementwise family joins through it
  directly, each stretched cell computing from the operand cells it
  follows (0 along a stretched dimension), the Into forms write the
  joined shape into the caller's own array with the whole join gate
  checked before the first write, and `broadcastTo` answers the array
  read at a bigger shape. The walks read their sources strided and
  write their answers in the flat row-major order, cell 0 through cell
  n-1 — one fixed result under every build.
- **Typed shape errors, no traps.** Every recoverable mistake — a shape of
  the wrong length, a zero or negative dimension, an index over its
  dimension, a cell-count disagreement, an elementwise shape mismatch —
  answers `storage.NdError`, matched by variant and payload; the index
  forms are the language's own indexing rules (an out-of-range index
  form traps by the same rules) and the typed index path is `tryGet`/`getOr`. Every
  two-array operation gates the join first, every Into
  form checks before its first write, and nothing a caller can pass traps.
  A zero integer divisor refuses as `DivZero(cell)` naming the first zero
  divisor's flat cell (or `-1` for a scalar divisor) before any write —
  the kernels' own integer-division contract; the language's `MIN / -1`
  corner keeps the language's own trap, exactly as it does through the
  kernels. Float division is plain IEEE: a zero divisor answers an
  infinity or a NaN per cell, never a refusal.
- **Deterministic everything.** One fixed copy order (cell 0, cell 1, …),
  one fixed display (nested brackets, outermost first, cells through the
  language's own number display), per-cell elementwise semantics with no
  cross-cell order to state, and results bit-identical under every build —
  the package has no `std/simd` import and no `#[cfg(simd)]` branch: the
  kernels own the widening, so only speed moves between builds, never a
  shape, an error or a value.
- **The storage substrate and the owning handle.** `ndarray/storage` and
  `ndarray/array` land the design
  record's storage model (sections 4–9 and 17): one handle struct over a
  two-case storage slot (an owning heap buffer or a shared span) with an
  element offset, a rank and inline shape and stride tables for rank 8
  and below — a view allocates exactly the handle and copies no cells —
  alias write-through, the buffer contract, value equality, the borrowing
  accessors under the slice scoping rule, and the pin entry point selected by the
  build's memory flags (`fixed-memory` or the shared-memory build selects
  the answering arm; a growing-memory build answers `NotPinnable`). The
  handle is the package's one array type: the numeric half rides it
  bounded `[T: Dtype]`, the structural surface bounded `Cell`, so the
  mask row and a compute-less user cell keep the structural half and
  are refused the arithmetic with the missing bound named.
- **The factorizations answer objects; the numbers are stated.**
  `ndarray/linalggeneric` is the factorization-and-solver layer over
  that handle, generic over `NdArray[T: linrow.Row]` and instantiated
  per served row: the two float rows (`f64`, `f32`) and the two
  complex rows (`complex128`, `complex64`), the complex rows under the
  Hermitian convention (Cholesky reads `A = L·Lᴴ`, the adjoint notions
  take the conjugate transpose, the reflection carries the phase of
  the leading entry, the decisions stay in `f64`; on the real rows the
  conjugate folds away bit for bit). `lu` (partial pivoting),
  `cholesky` and `qr`
  (Householder) answer reusable factor handles and their `*Into`
  twins factor the caller's buffer in place, the solvers (`solve`,
  `solveLower`/`solveUpper`, `choSolve`, `qrSolve`, `lstSq` with the
  reported rank) ride the handles, and the derived functions (`inv`,
  `det`, `rank`, `cond`, `matrixPower`, `qrPivot`/`qrPivotSolve`,
  `isPositiveDefinite`) compose them. Every routine answers `Result`
  over the one `LinErr`, every rank decision compares a pivot against
  the stated relative tolerance `‖A‖∞·ε·max(m,n)` (the optional
  argument replaces it whole), every backward error is bounded as a
  named multiple of `ε·max(m,n)·‖A‖∞`, a NaN or infinite input
  refuses `NotFinite` before any write, and above their measured
  thresholds the blocked arms ride the kernels' generic GEMM
  (`lab/results/linalg-blocked.json` records the A/B on this surface
  and the per-family floors). Deterministic everything holds here
  too: one fixed pivot choice (the first largest), one fixed walk
  order, one bit pattern per input per form under every build and
  engine.

