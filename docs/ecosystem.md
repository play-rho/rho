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
(`std = { package = "@play-rho/std", version = "^0.1.0" }`, installed with
`npm install @play-rho/std`) or a vendored path entry the table spells
instead. An undeclared std import refuses naming both steps.

## The @play-rho packages

| Package | Goal | Depends on | Shape | Acceptance |
| --- | --- | --- | --- | --- |
| `@play-rho/compiler` | The compiler: lexer, error-recovering parser, type checker, IR passes, deterministic reference counting, the WebAssembly emitter, the diagnostic registry, the formatter's engine. | nothing (zero runtime dependencies) | bundled `dist` with one public entry; `VERSION` in its leaf module; the diagnostic registry one row per code | the compiler suite (its `test:fast` filters the soak pins), every `tools/claimcheck.mjs` probe, the site's browser bundle of the same sources |
| `@play-rho/core` | The runtime as a package identity: the allocator, reference counting, object headers, container layouts, string encoding, template formatting, trap record and shadow stack the compiler emits into every module. | nothing | `SURFACE.md`, regenerated from the emitted surface | `packages/core/test/surface.test.mjs` — the surface record cannot drift from what the compiler ships |
| `@play-rho/runtime` | The browser-usable runtime: the wire protocol the generated glue shares — the `rho_abi` load gates, the view machinery, the composite descriptor walk, the WASI streams shims, the module-level error classes, default bindings for std's system-service extern groups. | compiler | `dist` consumed by the glue, the site's runner and the bundler integrations | `packages/runtime/test` plus `tools/abi-conformance.test.mjs` over the real pipeline |
| `@play-rho/cli` | The `rho` command: build, check, run, test, fmt, doc, lint, init/new/package — manifest-based projects, the shared `.rho-cache/`, the size and why reports, the profiles. | compiler, runtime | one `bin` (`dist/cli.js`), the per-command manuals in its help, the manifest grammar — the tarball carries no library trees; `std` and the `@rho-libs/*` packages install with npm like any dependency | `packages/cli/test` (build, run, test, fmt, package, worker, lib-build legs) and the publish gate packing its tarball end to end |
| `@play-rho/lsp` | The language server (`rho-lsp`) over JSON-RPC stdio: diagnostics, hover, completions, rename, go-to-definition, references, semantic highlighting, inlay hints, quick fixes, the degraded states — plus the rho-dap debug-adapter adapter and the Node-free analysis the playground shares. | cli, compiler | `dist` server + the analysis worker the extension and the site host | `packages/lsp/test` — the analysis, completion and degraded-state suites |
| `@play-rho/playground` | Framework-free playground building blocks: program runner, syntax highlighter, code editor, share links, the exports and module-size panels. | compiler, lsp, runtime | `dist` components the site composes; no framework dependency | `packages/playground/test` and the site's page tests running the same components |
| `@play-rho/std` | The standard library as an ordinary rho source package: the units a program imports after declaring the dependency in its `rho.toml` (`std = { package = "@play-rho/std", version = "^0.1.0" }`) and installing the package with npm — nothing injects it, and an undeclared `std/…` import refuses naming both steps. | nothing (rho sources) | `rho.toml` (the authored authority) beside its declared source root `src/` — `import "std/<unit>"` resolves `node_modules/@play-rho/std/src/<unit>.rho`; the `package.json` beside the manifest is the generated publication projection | `tools/packages.test.mjs` (set-equal with the catalog), `packages/std/test/pack.test.mjs` (the tarball recipe), `tools/package-readmes.test.mjs` (the README's install-and-run session), the unit count checked in `tools/roadmap.test.mjs` |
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
harness). Every package declares the compiler's `VERSION` — the one-version
rule `tools/versions.test.mjs` checks.

## The @rho-libs packages

Rho source libraries a program installs when it needs them; each carries its
`rho.toml` (the authored authority) beside its declared source root `src/`
(the same package shape as std), and the CLI ships none of them — a program
that imports one declares the dependency and installs it like any package.
The catalog (`tools/package-catalog.mjs`) is the dependency table in data
form; every package declares std in its manifest, `graphics` adds a sibling
dependency (`binary`), and `nn` adds the kernels its exact-order sum shares
(`kernels`).

| Package | Goal | Depends on | Units |
| --- | --- | --- | --- |
| `@rho-libs/collections` | The ordered containers: ring deque, binary pqueue, bitset, LRU/LFU caches (the ordered map lives in std as `std/omap`). | std | `deque`, `pqueue`, `bitset`, `lru` |
| `@rho-libs/binary` | The byte-level kit: Bytes Reader/Writer cursors, the wire-format codec (varints, tagged fields, COBS, CRC-32), the recorded-host protocol kit (the pending-request table settling out-of-order by sequence, ttl-tick expiry by name, the stream reassembler joining mid-stream and resyncing past damage), DEFLATE/GZIP inflate. | std | `io`, `codec`, `protocol`, `inflate` |
| `@rho-libs/crypto` | SHA-256/512 with their RFC 2104 HMACs and constant-time equality, pure rho. | std | `crypto` |
| `@rho-libs/decimal` | The money fixed-point: a five-limb decimal with total saturating overflow, exact arithmetic, quantize modes, strict positioned parse. | std | `decimal` |
| `@rho-libs/csv` | RFC 4180 CSV: parse over plain, quoted, escaped and multi-line fields, strict record-shape checks, positioned errors, both writers. | std | `csv` |
| `@rho-libs/ini` | The INI config grammar: sections, keys, values, comments, strict positioned errors. | std | `ini` |
| `@rho-libs/xml` | The lenient XML/HTML tokenizer: eight token kinds positioned by character index, references riding raw, the recoveries a hostile driver pins. | std | `xml` |
| `@rho-libs/graphics` | The image and geometry kit: PNG/PPM and the RGBA toolkit, 2D geometry, 3D linear algebra, color spaces, fonts, the SVG subset, the design compositor, hyphenation, the TeX typesetting kernel, the PDF writer. | std, binary | `image`, `geom`, `linalg`, `color`, `font`, `svg`, `design`, `hyphen`, `tex`, `pdf`, `mesh` |
| `@rho-libs/audio` | The audio and video kit: DSP primitives (FFT, filters, windows), the host audio graph surface, the WAV reader/writer, y4m video frames. | std | `audio`, `dsp`, `wav`, `video`, `blocks` |
| `@rho-libs/web` | The host web surfaces through the extern groups: `rho_canvas`, `rho_webaudio`, `rho_serial`, `rho_midi` (the recorded device session, the SMF reader/writer beside it), `rho_webgl`, `rho_webcodecs`, `rho_webgpu` — each supplied by the host (a built-in recording in `rho run`, the site's real surfaces, or `--extern`), each with its replay contract. | std | `canvas`, `webaudio`, `serial`, `midi`, `webgl`, `webcodecs`, `webgpu` |
| `@rho-libs/kernels` | The numeric kernels: fill/copy, map/zipMap, scale/axpy, elementwise add/sub/mul/div with scalar forms, exact reductions, dot and row-major dense matmul over contiguous arrays — explicit SIMD window arms under `#[cfg(simd)]` beside scalar fallbacks, per-operation performance classes (Accelerated / Scalar+reason) in the API docs, allocation-free `*Into` cores, typed shape errors. | std | `vector`, `vectorf32`, `intvector`, `gemm` |
| `@rho-libs/ndarray` | The dense row-major ndarray over f64/f32/i32/i64: shape-checked construction from flat arrays, bounds-checked `get`/`set` with the one typed shape error, contiguous `reshape`/`flatten`, `toArray`/`clone`, value equality and a nested display, the elementwise family with its no-temporary Into forms, the scalar reductions, `dot`/`matmul` and the norms, the transposing copy, and the windows and broadcasting — `window`/`row`/`col` reads answering their own documented copies, the NumPy-shaped broadcast join with `broadcastTo` and the zips plus their no-temporary Into twins — the f64/f32/i32 arithmetic rides the kernels package's widened cores, i64 and the walks the kernels do not ship are ordinary loops the vectorizer handles. | std, kernels | `dense`, `densef32`, `densei32`, `densei64` |
| `@rho-libs/nn` | The neural-network kit: dense layers with ReLU/softmax, the training half (gradients, backward passes, optimizers), the SIMD-accelerated matmul. | std, kernels | `nn` |

`tools/packages.test.mjs` holds both tables against the disk set-equality
both ways — a unit moved, added or removed without its catalog row (or this
page) fails the suite.
