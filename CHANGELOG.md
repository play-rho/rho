# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **std/test names the skip** — the Suite gains `skip(label, reason)`: a
  check the host cannot run (a recorded device it does not carry, a
  fixture set it did not bind) is skipped, never failed. The line
  `label: skipped (reason)` joins the report, the exit status stays 0,
  and `checked` does not count it (nothing ran); the report prints the
  failures first, the skips after, and a skip is a named line, never a
  silent one. The device-dependent serial pins in the std-docs codec
  suite convert to the law: each probes its recorded port once with the
  same open the pin makes, records the skip on a refusal, and runs the
  pin unchanged on a present device — a bare `rho test tests/std-docs`
  on a machine without the transcript fixtures is green again, naming
  `serial.roundtrip` and `serial.open` as skipped instead of failing
  them. `rho test` carries the same honesty to its verdicts: a green
  run's suite stdout is scanned for the pinned skip-line shape and the
  lines print indented under the passing verdict (and ride the JSON
  reporter's `skips` field). The skip law is pinned character-for-
  character by the std/test driver.
- **the RC inserter's region-boundary lookup answers the frame itself** —
  `dropFramesUpTo` returns the boundary `loop`/`scope` frame, and the
  `leaveBlock` exit folds the region's landing state into exactly that
  frame object; the walker still indexed the frames array by the frame's
  push-order stamp, which is not an index — after one inlined early-return
  region closed and a second opened, the second region's boundary stamp
  pointed past the array and the inserter crashed with an internal
  TypeError before any balance law could run (the mathpaper showcase
  driver, two sequential `?`-crossings in one caller). A second
  sequential-region scenario joins the rc-inline-region pins red-before /
  green-after through the real pipeline, with the balance check and the
  zero-live-object law beside it.
- **The bare built-in constructors are the documented canonical spelling,
  with a style warning for the redundant qualified forms** — `Some(x)`,
  `None`, `Ok(v)`, `Err(e)` in expressions and match patterns alike are
  the forms the style guide and the guide teach; the checker's new W0217
  (`qualified-builtin-constructor`) warns exactly where a qualified
  `Option.Some`/`Result.Err`/`Option.None` (calls, the value spelling,
  and qualified patterns over a builtin scrutinee) resolves to the same
  constructor the bare form builds, keyed off the checker's own
  resolution law — silent under a shadowing fn or user variant, explicit
  type arguments, a constructor used as a value, a constructor prefix
  under further dots, and the compiler's synthesized bodies. The warning
  carries the mechanical fix (delete the `Option.`/`Result.` head) for
  `rho lint --fix` and the language server's quick fix ("Write the bare
  constructor '...'"), whose rewrite is formatter-clean and compiling by
  construction. The canonical spelling now works everywhere the
  machinery used to know only the qualified one: comptime evaluation
  reads the bare `None` value like the qualified path, and a default
  parameter accepts the bare constructor shapes (`alt: Option[i32] =
  Some(0)`) beside the qualified ones. spec/style.md gains the
  Constructors section (the expected-type rule, the shadowing exception,
  the qualified fallbacks), the guide states the same law, the syntax
  index's Option/Result rows show the bare spellings, and the LSP hovers
  and completions present the bare constructor (`Some(i32)`) for the
  built-ins while user enums keep their qualified labels.

- **The debugger debugs the manifest project** — the `rho-dap` adapter's
  compile is now the project hook: the launched file compiles as the root
  of its `rho.toml` project through the shared resolver's walk (source
  roots, transitive dependency tables, realpaths, the declared std), the
  same resolution the build uses, and an explicitly launched file keeps
  the root (a `rho test`-style launch debugs that file's `main`). The
  compiled set's sources — the root AND every dependency that ships rho
  source — build the session's one source table: breakpoints set per DAP
  source resolve and hit at the canonical file/line (one upload replaces
  its own file's set and no other's), the stop position and the whole rho
  stack (the shadow call stack, read at each park) report the file they
  really sit in, and launch diagnostics land on the file that owns them.
  The no-source boundaries stay honest: TS/JS host code in the project
  answers unverified breakpoints and never stops as rho; a binary
  dependency (`<name>.wasm` + `.abi.json`, no rho source) links through
  its doors and stays opaque — when every door the program reaches
  carries scalars only, the consumer keeps the instrumented build over
  its own memory (a scalar crosses the boundary in the value stack,
  never through the heap) and the debuggee binds the doors to dependency
  instances chained against a core provider, so the rho call site stops
  and steps over the door while the dependency itself never stops as rho
  and never lends a rho location; when a reached door carries a heap
  value, the consumer must join the link's one shared memory (the
  dynamic-core shape, which composes with the release build only), so the
  debuggee loads the linked chain in memory, the launch names the door
  and the value kind in its response and on the console, and the session
  runs the program to completion; a `.wasm` program path launches
  source-less the same way. Every degraded launch says so in the launch
  response and on the console instead of offering breakpoints that cannot
  bind. Two shipped static-data windows that overlap refuse at launch,
  the build's own window law.
- **comptime carries the string and Bytes surfaces** — the evaluator's
  value domain grows the Bytes value (the buffer's bytes verbatim; the
  static pool emits it as one Bytes-tagged object beside the pooled
  arrays) and the operations a compile-time table build needs: string
  concatenation (`+` and the `+=` spelling, the runtime's
  `rho_str_concat` law), the byte and character reads (`len`/`byteLen`,
  `byteAt`, `charAt`, `charsCount`, `chars`), `intoBytes`, the strict
  `string.fromBytes` (well-formed RFC 3629 answers Some, anything
  ill-formed answers None — the exact answer the runtime's Option
  carries), a bytes literal as a comptime value, the Bytes constructors
  and accessors (`Bytes.new`/`new(n)`/`new(n, v)`, `push` storing the
  value's low eight bits, `get`/`getUnchecked`/`set`/`setUnchecked`,
  `len`), `b[i]`, for-in over a string (characters) and over Bytes
  (bytes), and the bytewise `==`/`!=` plus the lexicographic byte
  ordering with the prefix tie. Every op is pure and total on the shapes
  the checker admits, and a failure the runtime would trap on — an
  out-of-range `byteAt`/`get`/index, a negative fill count — refuses at
  compile time naming the bounds; the byte-window spellings that stay
  runtime forms (`sliceBytes`, `charIndexAt`, `fromBytesLossy`) refuse
  by name. The evaluator unit suite holds the family's laws
  (packages/compiler/test/comptime.test.ts: per-op happy and edge paths,
  the comptime-constant-equals-the-runtime-build law both sides, and the
  pooled table shapes — `Array[string]`, `Array[Array[i32]]`, structs
  with string and array fields). The surface's first lever lands with
  it: graphics/hyphen's exception tables parse DEK's list once at
  compile time (the letters, their offsets and their break points build
  under `comptime` and land in the static pool — the flat-pack lookup
  walks one contiguous static string behind a length gate) instead of
  re-parsing the list on every hyphenate call; the doc-example suite and
  the TeX oracle pin the answers byte for byte, and the A/B record
  (lab/results/comptime-hyphen-tables.json, the harness
  lab/comptime-hyphen-tables-ab.mjs) holds the compile-time cost and the
  call-wall windows with the calibration verdict.
- **The `defer` statement's negative and edge matrix lands as compiler
  pins** — the checker's five refusals held to exact message, code and
  pointed span (the two-action-form law over a bare expression, the
  unit-operand capture law in the call and assignment forms, the
  defaults law over a trailing default-filled call, and the two shadow
  laws — a later binding refusing where it would swallow a deferred
  assignment's write target or a deferred call's callee name, the span
  naming the shadowing declaration), beside the runtime laws no other
  suite ran: a closure body's `defer` registering and replaying per
  closure invocation alone, a labeled `break`/`continue` out of nested
  loops replaying every left block's actions innermost first (while and
  for bodies both), a for-loop body registering per iteration, the
  index-target capture law (the base and index capture at the `defer`,
  the write landing at the exit after the return value computes), the
  mut-method receiver as a captured operand, and the natural-return
  order beside a `Drop` hook. Two refusal probes join the claims
  registry beside the three already there, and the registry's regex
  want-table regains the five empty-match replace lines the driver
  prints — the probe had drifted red against the pinned driver.

- **Match's duplicate-binding law and the module import gate's law gain
  their pins** — a name bound twice inside one pattern is accepted with
  the later slot's binding winning and the earlier slot's value
  releasing through the ordinary match walk (scalar and heap payload
  both, leak-free over churn), and `pub` is pinned as the export mark,
  not the import gate: a root `pub fn` calls an imported module's
  non-pub function qualified and runs.

- **`math.pow10` — the float parsers' one exact power-of-ten table** —
  the literal match table 10^0..10^22 beside `pow2`, every entry a
  binary64 value (5^22 fits the 53-bit significand), exact for
  0 <= k <= 22 and stepping in ten-rounding steps outside the window.
  fmt's, json's and parse's decimal fast paths all read this one table
  for their Clinger-bound multiply/divide; the std/math driver pins the
  table element for element (the product law 10^k * 10^m = 10^(k+m) and
  its division mirror over the whole exact window, the entries equal to
  their literal spellings, 10^9 and 10^18 exact as integers), and json's
  bignum digit packing keeps its own exact i64 helper — the integer
  domain the float table does not serve.
- **graphics/tex's measure conversions become one stated pair**
  (`spOf`/`ptOf`, plus `spOfUnits` for the font-units crossing) — the
  round-half-up quantization lived in two byte-identical helper bodies
  (`spOf` and the private `scaledBy`) and the inverse sp -> pt direction
  had no helper at all, spelled as an inline division by `spPerPt()` at
  eight call sites; the rounding now lives once in the private `roundSp`
  that `spOf` and `spOfUnits` share, `ptOf` is the quantum's published
  exact inverse view every `Laid` geometry crosses back through, and
  `scaledBy` is renamed `spOfUnits` and published (the conversion a
  caller composing raw node runs needs for a face's own `advance`/`kern`
  numbers). The line-content window's offset law — a line's content
  starts past the node it breaks at — had three hand-copied spellings
  (`measureLine`, `layoutLine`, `breakPara`'s width recomputation) and
  now has one (`windowStart`), with the end-disc guard named once
  (`hangsPre`). Behavior is unchanged; the std-docs graphics suite pins
  the conversions' edges (the half-quantum tie, its negative direction,
  the just-under case, zero, the exact inverse decimals and the
  half-quantum round-trip budget).

- **The compiler's implementation vocabulary becomes the reserved
  `core/raw` intrinsic module, and the std tree becomes an ordinary
  package** (item 139's slices a+c) — one composite, because they are
  one boundary. The vocabulary — the raw address words, the allocator's
  own entry points, the trap record's writer, the WASI seam's
  buffer-address primitive, the container primitives beneath the
  builtin method surface, the exit handoff — moves into `core/raw`, a
  module the compiler carries embedded (the way core.builtins rides it)
  and supplies identically to a manifest project and a manifest-less
  single file alike: a program reaches it only through
  `import "core/raw"`, the bare primitive names (`raw_load32` and kin)
  resolve nowhere else, and nothing about a name, a route, a directory
  or a manifest entry grants the surface — unsafe implementation
  vocabulary, not a capability, so a std (the official one, a fork, or
  a user-written one under any route) can implement its library over
  the same primitives the official tree uses. The atomic operations and
  the memory statistics' readers are NOT in the module: they are public
  core builtins, callable bare in any source, the atomics gated on the
  build's `threads` feature alone (the tier reserves the shared region
  the operations address; a threads-off build refuses a direct call
  with E0213 naming the flag), `std/atomic`'s typed operations and
  `std/memory`'s counters spelling the user surface over them.
  `rawExit` is the one host-bound function: it lowers to the fixed
  `rho_process.process.procExitHost` import the embedders already bind,
  and the unwind build recognizes its exit landing by intrinsic
  identity — never by the name a source spelled — so cleanup survives
  any rho wrapper spelled around the call (the user surface stays
  std/process's `exit`). The std profile's module-example lint (W0208)
  is selected by `rho lint --std-profile <root>` alone: no directory or
  route name selects it, a plain compile never carries it, and a lint
  run without the flag treats the profile's keep entries as out of
  scope instead of stale. The relocation: the canonical std sources
  move to `packages/std/src`, every `@rho-libs` package's sources move
  under `src/` with an authored `rho.toml` identity table beside them
  (the `package.json` a publication carries is its pack-time
  projection — the entry below), the release catalog and workflow
  publish twenty-three public packages, and `@play-rho/core` goes
  private — its surface is the compiler's to carry, not npm's. The
  runtime's two spawn-hang cures ride the composite: the glue worker's
  abnormal death now sweeps its pending map — the as-found gap the
  spawn-surfaces pin held open — so every in-flight `call()` rejects
  with the death's own words instead of pending until `terminate()`,
  and the pool routes a failure verdict that lands before its worker's
  readiness flag through the readiness ledger —
  ready rejects naming the verdict's own reason AND the verdict still
  lands in joined. The parity fixture
  (`packages/cli/test/capability-boundary.test.mjs`) vendors the
  official std tree under a NON-std route in a temp project and holds
  the same behavior the official tree answers — the container, atomic,
  memory-statistics and seam modules in a manifest project and a single
  file alike, the seam unit compiled alone, the threads-off atomic
  refusal, the exit intrinsic's cleanup through a user wrapper in an
  unwind build — every run through the built CLI exactly the way a user
  does.

- **`rho.toml` is the authored authority for a package, and the
  `package.json` a publication carries is its generated npm projection**
  (item 139's projection slice) — `@play-rho/resolver` carries the one
  TOML parser and the authoring grammar: the `[package]` table's name,
  version, description and license; a configurable source root (`src`
  the default) with pointed refusals; the entry defaulting into the
  root; and dependencies spelled `path` / `{ version }` /
  `{ package, version }`, resolved through the declaring package's own
  Node tree — realpath'd, the origin (registry, workspace or file)
  named, nested shadowing hoisted. The publication projection is
  one-way and generated: the actual npm names with verbatim ranges,
  conflicting ranges and escaping paths refused. `rho pack` regenerates
  the staging `package.json` from `rho.toml` on every run and never
  reads a materialized copy, so packing cannot drift toward a stale
  cache; `rho sync` materializes the projection as the `package.json`
  beside `rho.toml` — the cache a local package manager or workspace
  tool insists on — with `--check` reporting drift, and it never
  overwrites a `package.json` rho did not generate (an authored JS
  surface); rho never reads the materialized copy as authority. The
  drift check is the law's two-surface reading: it compares only the
  fields the projection owns — the identity (name, version,
  description, license), `files` and `dependencies` — so a
  materialization carrying authored npm-surface fields on top (scripts,
  engines, keywords, repository, exports, any field the projection does
  not own) is not drift; those fields are the workspace's own. The
  owned fields are the whole contract, and the release gate's
  `sync-check` gate runs `rho sync --check` over every tracked rho
  source package (`@play-rho/std` and the eleven `@rho-libs/*`) as the
  strict mode.

- **The builtin std dependency is gone: the standard library is an
  ordinary package, declared in rho.toml and installed with npm** — no
  route, name, directory or flag injects `std` or `@rho-libs` into a
  project that did not declare them. The identifiers die at every layer:
  the hosts' scope builders (`withBuiltinStd`, `withBuiltinPackages`,
  `builtinStdRoot`, `builtinLibRoots`, `resolvedStdDependency`,
  `resolvedPackageDependencies`), the compiler's `installedStdRoot` walk
  and the dependency's `builtin` flag, the manifest's `std = false` /
  `std = true` removal spellings (a boolean dependency value names no
  dependency root and refuses with the honest spellings), and the bundler
  integrations' `std?: boolean` option (vite, esbuild, webpack, the
  register hooks). `@play-rho/cli` ships no libraries: the `std/` and
  `rho-libs/` trees beside its dist and the copy step that laid them down
  are gone — the CLI depends only on the compiler, the runtime and the JS
  build tooling, and its tarball carries none of them. An undeclared
  `std/…` import fails with the declaration-and-install cure (the rho.toml
  entry spelled and `npm install @play-rho/std` named), the same voice in
  the CLI, the language server and every plugin. The scaffolds keep
  `rho test` green out of the box with no install: their smoke suites are
  plain code, and the manifest they write documents the std spelling
  beside the other dependency forms. The editor follows the same law: the
  import-path completions list every declared route and its units (the
  std tier was special-cased), the missing-import fixes scan declared
  dependency roots only, installed material (`node_modules`) is not
  renamable, and the manifest subset reader resolves the
  `{ package, version }` spelling the canonical std entry spells. The
  vite plugin stops keying installed packages on a `package.json` `rho`
  marker: the marker is gone from the lib build's generated package
  document (the shipped entry IS the flavor; the wasm's own `rho_abi`
  section is the ABI record), a JS/TS import of an installed package
  resolves through its ordinary `exports` — the shipped entry reads its
  sibling wasm via `new URL` (build with a relative `base` when the
  output should also run from disk) — and an explicit `.rho` import keeps
  the compile path. Wasm's `rho_abi` stays the canonical ABI record.

- **The vite plugin's bare-specifier import answers the flavor an
  installed package ships** (item 140) — a standalone package (the lib
  build's default: a static module) is served as the module object its
  entry answers — instantiated once at import, the object at the
  default export, one direct named export per module member beside the
  named `load<Name>`/`compile<Name>` entries, the surface a plain Node
  import answers — across dev and build alike, while a dynamic-core
  package keeps its callable loader (`auto-core` for the shared flavor,
  `required-core` otherwise). The route previously served the callable
  loader for every flavor, so a bare import of a standalone package
  type-checked against its shipped `.d.ts` in build and ran against a
  different shape than dev already answers on every route it serves
  (SSR externalization in Node, the dependency optimizer in the
  client). `embedGlue` carries the glue's module member list and an
  optional load rename, so the standalone epilogue re-exports its own
  wrapper under the shipped `load<Name>` name, and the generated
  module's header states the per-flavor promise instead of one claim
  that did not hold for the standalone shape. Pinned on every route a
  bare import actually answers: the same shapes table through the dev
  server's externalized leg and through a real build, the auto-core leg
  in dev, the served text (per-flavor headers, member exports, the
  named re-loader) over the plugin's wasm-file route, the client
  route's optimized-dep rewrite, and a plain-Node reference consumption
  — the README's installed-packages section restated per flavor beside
  them, and the browser suite's pre-existing environmental hot-reload
  failure named where it stands.

- **The runtime's worker spawn-failure and abnormal-death surfaces,
  pinned and named** — the spawn legs never executed on a Node host (no
  browser `Worker` global), so the readiness rejections and the death
  paths ran unpinned; a faithful Worker/Blob embedding double
  (`packages/runtime/test/spawn-double.mjs`, the install pattern the
  site's runner suite already uses) lets the real spawn code run here —
  the spawn's script crossing a real Blob and object URL, the engine's
  turns test-driven. The named surfaces: a boot-time script error
  rejects readiness exactly once with the message naming the worker id
  (the pool's and the glue spawn's alike) while a second engine error
  only lands its verdict; a readied worker's death in the
  ready/verdict window settles joined with the failure twin — it never
  rejects readiness and never hangs, and the entry's own late verdict
  cannot overwrite the death's; a pool worker whose body fails before
  ready answers as a spawn failure rejecting readiness, never as a
  verdict; and the glue runner's pending `call()` after an abnormal
  death stays unsettled until `terminate()` — the pool settles its
  in-flight entry, the single glue runner does not, and that pin holds
  the found gap as-is (the real hang the coverage audit suspected,
  named at the site). Every settle-expected await runs under a named
  bound, so a regression that turns a settle into a hang fails loudly
  instead of parking the suite.

- **`rho build --lib` emits a standalone, self-contained npm package by
  default** (item 133) — the first step of the library story, write a
  library, publish it, call it without knowing rho exists, now possible
  with the default shape. The artifact set into `--out <dir>`: the static
  `<name>.wasm` (the ordinary `library: true` build, no `rho.core` import,
  the name section stripped unless `--names`); `<name>.js`, the ES-module
  glue that carries its typed runtime machinery in the file (one frozen
  bundle the CLI build emits from `@play-rho/runtime` — no undeclared
  import, no network or registry dependency), initializes the sibling wasm
  once at import (Node fs or fetch, the same reader `load<Name>()` uses),
  exposes one direct named export per exported function/member — the exact
  validated bindings the module object carries, typed in the declarations
  as `<Module>["name"]` — and keeps the module object as the default export
  beside the retained `load<Name>(source?, options?)` / `compile<Name>`
  entries; `<name>.d.ts` with the direct named declarations over the
  existing module/loader surface; `abi.json` (the static identity and
  boundary) as before; and a complete `package.json` generated from the
  `[package]` table — name, version, description and license ride the
  author's words (two new optional string keys; the description generated
  and npm's `UNLICENSED` spelled when the author names neither, never an
  invented grant), `type: "module"`, `exports`, `types`, `files`,
  `engines`, `sideEffects: false`, and the `rho` marker naming the wasm and
  the `standalone` shape — no hand-filled placeholder, nothing awaiting an
  edit. The dynamic-core shape stays, under `--lib --shared`: the module
  imports the shared `rho.core` surface, an explicit `options.core` stays
  the override law, and a load without one creates the default core
  through the `@play-rho/runtime` package the skeleton declares — and
  `--both` adds the explicit-core loader beside it at `./core`, one wasm,
  one abi.json, each loader holding one law. Proofs: the CLI suite's standalone block consumes the
  artifact set from Node (structs, strings, i64, views, the exported type's
  class, clean heaps), and `node --test tools/libstandalone.test.mjs`
  installs one packed tarball alone and offline into a bare system-temp
  prefix — `tsc --strict` accepting the bare-specifier import and refusing
  a mis-typed call, Node running the same program leak-free, and an esbuild
  bundle answering in a headless-Chrome page and worker. The generated
  glue's browser sibling reader also emits its fetch now: the reader
  returned an undefined binding on every non-Node host.
- **The multi-host acceptance: one sample source, every artifact path, one
  set of values** (item 137) — `examples/projects/multihost` is one
  `rho.toml` project whose single entry module exports every boundary kind
  the component ABI carries (scalars, bool, string, a record, a variant,
  an option, a result, a tuple) plus the allocator's live count, and one
  harness (`tools/multihost.test.mjs`) builds it ONCE into the three
  artifact sets the CLI writes and drives each on its own host: the npm
  library package packed, installed by bare specifier, accepted by
  `tsc --strict` (and refused on a mis-typed call), and run by Node with
  every value pinned and `liveObjects() === 0`; the same package consumed
  by vite (through the plugin's installed-package path — the `rho` marker,
  the build-time ABI gate, the shipped wasm emitted as the build's own
  asset), esbuild and webpack, each bundle run in Node AND in headless
  Chrome off one static server (skipped by name when no Chrome answers,
  `RHO_BROWSER`); the component artifact (`rho build --component`) driven
  by wasmtime through the WAVE syntax — scalars, bool, string, record by
  value, the variant's payload, the option's and result's canonical arms,
  the tuple, and the i64/f64 crossings bit-exact past 2^53 — with the leak
  probe riding the api face itself (`live-count()` after calls, the
  command door's run calling the exports and reading the probe before it
  answers Ok), skipped by name when no wasmtime answers (`RHO_WASMTIME`,
  the engine legs' shared discovery) or when the wasm-tools embed resolves
  nothing; and the WASI command's documented exit status read both under
  wasmtime and through the Node shim over the built bytes. The spawn-heavy
  file rides the load gate like the other CLI-spawning legs. The doc side
  is `docs/hosts.md` — the host matrix and the exact commands, the sample
  named beside each claim. The sample pins itself the corpus's own way:
  `src/multihost.test.rho`, a `std/test` suite the examples law compiles
  and runs.

- **`docs/hosts.md` — the host matrix** — which artifact path answers to
  which host (npm library: Node, browser, the three bundlers; component:
  wasmtime and the component hosts; WASI command: wasmtime and the WASI
  engines, the Node shim), the exact commands for each, the ABI laws the
  paths keep (the package marker, the build-time ABI gate, the canonical
  option disc, the leak probe on the api face), and the multihost sample
  named beside every claim.

- **The dynamic surface's leaf conversion** (item 132's last slice) —
  the fallible cast `d as? T` to a boundary leaf (the scalars i32, i64,
  f32, f64, byte, bool, char, plus string and Bytes) answers
  `Result[T, JsError]`: one `dynamic.as.<T>` door per leaf shape, the
  section row spelling the auto `Result` composite and the throws cell,
  the bridge arm applying the throws wrapper's own discipline verbatim
  (`checkV` validates the host value as the leaf before anything
  allocates, the catch builds the Err arm's two facts — constructor
  name, message text — through the same walk's `buildV`, the module
  owns the tree from the return). The security review's F11 closes with
  it: the first cut's corruption (allocator OOB under the Err-arm
  build, stranded live objects, an id word zeroed) rode the dirty
  tree's unrecorded changes beyond the door — the record's
  re-derivation holds under the same battery extended to the
  conversion (200 seeds, both arms in varied order, fresh instances,
  zero live after every call; 900+ door calls, the leaf law's arm per
  shape), and the door lands with the law pinned. Beside it, the set
  door's scalar value now binds its slot word (a set of a number
  crashed with a ReferenceError — `t0[t1] = t2` with no `t2`; the
  fuzz's set legs pin numbers, bools and i64s beside the pinned
  strings). Every other cast spelling off a dynamic refuses with the
  surface voice naming the leaf set (E0202); a cast off anything else
  keeps its own law. Suites: compiler dynamic 13/0, web-dynamic
  recorded-host 14/0 (the Ok/Err conversion legs and the
  twenty-five-tree loop leg new), boundary-fuzz 21/0 (the
  leaf-conversion leg new), capabilities and abi-conformance green at
  the same build.

- **The dynamic doors' rho values cross out as keepable JS iterables**
  (item 132's JS-iterables slice) — the rich rho values the module sends
  through the dynamic surface (a set's value, a call's arguments) and the
  values an export returns cross as values the host KEEPS: Bytes and the
  typed scalar arrays answer fresh copies (the codec's `readBytes` gains
  the `"view"`/`"copy"` mode pair — the live borrow a plain import
  wrapper hands over stays read-for-the-call-only; the doors and a
  callback's Bytes answer read as copies, because a stored value outlives
  the call and module memory never backs it — a borrow in that position
  read freed, reused bytes as data, a `[7, 8, 9]` array answering
  `[0, 4124, 0]` after later calls re-tenanted its block), the composites
  ride the element walk's own deep copy, and every iteration-law kind
  arrives in the face JS's own protocols iterate (typed arrays, arrays,
  strings, Maps, Sets — a JS consumer's `for...of` walks a rho array,
  Bytes, string, Map or Set held past the crossing). Pinned:
  `packages/cli/test/web-dynamic.test.mjs`'s three new legs (the stored
  collections surviving a 200-round churn, the call argument, the export
  faces), `tools/boundary-fuzz.test.mjs`'s push leg (200 seeds: stored
  copies intact across interleaved free-and-reuse), the codec suite's
  copy-mode pin, and `packages/cli/test/web-closures.test.mjs`'s
  Bytes-answer leg (the wrapper frees the result block as the answer
  crosses — the held copy reads its own bytes after the churn). The
  security review's dynamic section states the keepable-value law.

- **The isolated npm-library consumer gate and the third-party library
  publish story** (item 136) — `tools/isolated-consumer.test.mjs`, the
  consumer proof with no repository resolution anywhere in it: the
  consumer is created under the OS temp dir (never under the repo, so
  Node's upward resolution walk cannot reach any workspace `node_modules`
  — the hole that let the generated glue's undeclared `@play-rho/runtime`
  import resolve unnoticed), the environment is clean (empty `NODE_PATH`,
  a fresh npm cache per run, offline installs), and the zero-undeclared-
  imports law rests on two honest signals: the run itself
  (`ERR_MODULE_NOT_FOUND` is the nonzero answer any unresolvable import
  earns) and a static scan of the consumer's module graph where every bare
  specifier must be a Node builtin or a package present in the consumer's
  own `node_modules`. Two variants: the tarball alone installs and
  typechecks `tsc --strict` from the raw artifact set, with the run legs
  activating when `--lib` emits a self-contained package (today's glue
  imports the runtime, so the gate names that state in its own skip
  message); the shared variant — the author-filled package (the library's
  own version, the runtime declared at `^` of the generating toolchain)
  with the packed `@play-rho/runtime` tarball installed alongside — runs
  end to end: strict accept and mis-typed refusal, Node with pinned
  values and `live=0`, an esbuild bundle that builds and runs with the
  `.wasm` beside it, zero undeclared imports. Wired into the release gates
  as the fast `isolated-consumer` row (`docs/release-gates.md` and
  `tools/release-gate.mjs` in the same change), riding the fast suite with
  the house load gate's named-skip law. Beside it,
  `tools/library-publish.test.mjs` — the publish proof that requires no
  network: `npm publish` against a local registry fixture (a loopback
  server answering npm's real publish PUTs), then `npm install` of the
  published package FROM that registry into an empty consumer, the
  declared runtime dependency resolving through the same fixture, and the
  program running with pinned values — the fixture and the spawns share
  one process, so every npm call there is an async spawn (a synchronous
  spawn deadlocks the event loop both sides wait on). And
  `docs/release-gates.md`'s Runbook 4 — a third-party rho library's npm
  release: prerequisites, the standalone default and the shared variant,
  the author fill-in rules (name, version, the runtime dependency — the
  undeclared-import law), pack/install/publish verification, the version
  rules, and the statement that publishing itself stays the owner's step.

- **The release workflow's lockstep with the package catalogs** (item
  136) — `tools/release-workflow.test.mjs`, the pin that keeps
  `.github/workflows/release.yml`'s lists equal to what the tests audit:
  the publish list and the pack list equal `tools/public-packages.mjs`'s
  `PUBLIC` (the new shared catalog `tools/publish.test.mjs` imports —
  eleven packages, `runtime`, `webpack-plugin` and `prettier-plugin-rho`
  now riding the workflow beside the eight it published before), the
  version-verification list equals `tools/versions.test.mjs`'s
  version-locked `PACKAGES` (which itself grew `webpack-plugin` and
  `realhw` — the drift the lockstep surfaced), the `VERSION` source is the
  compiler's leaf module `packages/compiler/src/version.ts` (the workflow
  read a stale `index.ts` path whose regex matched nothing), the dist-tag
  law (a prerelease publishes under `alpha`, never `latest`) stays
  documented at the publish step that implements it, the GitHub Release
  notes name every published package, and no private package appears in a
  publish or pack list.

- **`rho init --lib` / `rho new --lib`, the library-author scaffold, and
  `docs/libraries.md`** (item 135) — `rho init --lib <dir>` writes the
  library project whole: a rho.toml naming the library entry (no `main` —
  the module's `pub fn`s are the wasm exports), `src/<name>.rho` with a
  small public API, its `std/test` suite, the npm dev harness
  (`npm test`, `npm run build` = `rho build --lib --out dist`,
  `npm run pack` = build and pack the tarball into `dist/`), a README
  carrying the rho-side and JS/TS try-it sections, and a `.gitignore` for
  `target/`, `dist/` and the npm droppings. The scaffold pins the
  workflow: the fresh project is green under `rho test` and
  formatter-clean, the artifact set builds, every harness script runs as
  it stands, and the packed tarball installs into a fresh consumer that
  calls the library from strict TypeScript and Node (the CLI suite pins
  the emitted bytes, the README's rho fence runs beside the module, and
  docs/libraries.md's rho fences are held byte-for-byte to the scaffold's
  own sources — the guide walks the two library shapes, versioning,
  publishing, and the consumer call).

- **`docs/perf-walkthrough.md` — "why is my module slow or large?" as a
  walked path** — the two questions every rho programmer asks, each
  answered with the CLI's own tools against real programs whose sources
  ship beside the doc under `lab/perf-walkthrough/` (the allocation-churn
  pair and its self-timed variant, the cyclic leak, the trapping call
  chain, the trap-plus-leak run, the bench kernel, the
  no/unused/used-import trio, the tiny inlined callee, and the
  `bigscan` project the size report, `why:` chains, `--compare`, the web
  inline threshold and the byte-identity checksums all quote). The doc's
  law is the repository's first law applied to prose: every output it
  quotes is one the shown command printed — the cache's
  compiled-vs-served step lines, the run report's alloc/dup/drop rows,
  the memory report, the bench quiet gate's refusal naming its load, the
  walls ledger's mandel row, the trap line and the debug build's shadow
  stack, the leak verdicts, the full build report, the four `why:`
  answers, the tree-shaking trio's byte counts, the compare deltas, the
  inline-threshold note, and the reported-vs-plain sha256 pair.

- **`rho build --component`, the component-model face** (item 126) — an
  output target, not a second ABI: the same core module, its exports
  speaking the canonical ABI the component model embeds, wrapped by an
  offline `wasm-tools component embed` + `component new` step (the tool
  resolved like `--wasm-opt`'s: `RHO_WASM_TOOLS`, `$PATH`, the Homebrew
  locations; refused with the install hint when absent — the component IS
  the artifact, there is no plain shape to fall back to). The face has
  three pieces. (1) The WIT world generated from the `#[export]` surface
  (`rho:<pkg>@<major>.<minor>.0`, the manifest's `[package] namespace`
  key for everyone else — a WIT namespace is a producer convention, not a
  registry): every export an interface function, every exported type a
  `record`/`variant`/`enum`/`list`/`option`/`result`/`tuple`, `map` and
  `set` as a list of pairs, defaults as optional parameters, docs as WIT
  doc comments, and the kebab naming law refusing what it cannot spell —
  a keyword landing, an unspellable name, two items on one spelling. (2)
  The canonical lift/lower adapters emitted for this target only, from
  the type pool by the same alignment, flatten and discriminant rules
  Layer 0 borrows — parameters flattened, strings and lists as (ptr, len)
  pairs, the whole list into memory past sixteen words, results one flat
  word or one pointer to a layout area whose buffers this module's own
  `cabi_realloc` allocates and whose `cabi_post_return_<name>` frees
  deepest-first — while `rho_abi_*` stays on the JavaScript path. (3) The
  walls: `--lib`/`--web`/`--dts`/`--sourcemap` refuse beside the face,
  an import-carrying module refuses naming the import (the WASI import
  face is the backlog's own item), and an export outside the 0.1.0
  face's carried set — a handle, a closure, a `map`, a `set`, a cyclic
  shape — omits with the kind named, the core module still building. The
  command face is `wasi:cli/run@0.2.6`: `main`'s status lifts 0 → Ok,
  nonzero → Err, zero status exiting 0 and nonzero exiting 1 under
  wasmtime, and a command component carries no imports at all. A build
  with the face on records `component` into the capability list, the
  capability page and the packaging runbook describe the target, and the
  security review (item 88) covers the adapters — the seeded boundary
  fuzz instantiates the core module raw, no glue, and holds the law that
  a malformed crossing traps inside the module with the kind-13 boundary
  record while a canonical crossing answers exactly and the live-object
  count returns to zero after every post-return. Two builds of one
  module are byte-identical, the emitted world parses with
  `wasm-tools component wit` printing the signatures the `.d.ts`
  declares, and a library component round-trips strings, records and
  `result` bit-exactly through a wasmtime host. Pins:
  `packages/compiler/test/component.test.ts`,
  `packages/cli/test/component.test.mjs`,
  `tools/component-face-fuzz.test.mjs`.

- **the documentation sync** — the planning documents take the tree they
  describe. The roadmap's stage sections keep only what has landed and
  point at todo.md for what remains (the nine per-stage "Remaining" lists
  retired): Stage 7 states the landed real-time law, threads tier, SIMD
  tier, exception-handling tier and the engine matrix instead of "Not
  landed"; Stage 8 states `@rho-libs/web`'s extern groups and the protocol
  kit instead of "none of the host bindings exist yet"; Stage 2 states the
  boundary kinds that landed (tuples, heap-element collections, handles,
  closures out, `#[export]` classes, the throws extern, the worker export,
  `RhoError`); Stage 10 states source maps (`rho build --sourcemap`);
  section 7's decision table keeps only the open rows. `spec/1.0-target.md`
  takes the module law's two shapes and marks out only what is actually
  out (`async` syntax, the `#[derive]` pin, DWARF); `spec/versions.md`
  states the ABI pair the compiler declares and names todo.md's open
  items; `spec/reference/types.md`'s slices section stops calling landed
  slice returns out of scope; `spec/style.md`'s allocation block
  regenerates to the registry's live rows (E0252 / W0215, the next codes
  named); `spec/internals/abi.md` states the vite plugin's std law after
  the `stdRoot` removal; and `docs/ecosystem.md` is new — every
  `@play-rho` and `@rho-libs` package's Goal, Depends on, Shape and
  Acceptance law, restating the catalog the tests pin. The freshness pins
  ride in the errors-page pattern: `tools/roadmap.test.mjs` ties the
  roadmap's landed sentences to their anchors and versions.md's two living
  numbers (the ABI pair against the compiler source, the item list against
  todo.md's headings), and `tools/preambles.test.mjs` gains the float
  literal fit law's pin (the four named spellings answering through the
  real pipeline, the fit judged at the literal's own precision). Also
  healed on the way: the syntax inventory's duplicate packed-structs entry
  the reconciliations both grew.

- **asynchronous calls** — a host call can answer later. An `async`
  extern returns at once and delivers its `Result[T, JsError]` to the
  completion closure the call spells, on the host's turn (never
  re-entrantly inside a rho frame; the raw protocol is a trailing i32
  ticket plus one `rho_async_resolve$<ordinal>` export per extern, the
  section's async-imports record naming the rows). `async fn` + `await`
  spells a chain of dependent host calls as straight-line code: each
  `async fn` compiles to a state machine — one heap frame per source fn
  (the state word, the parent delivery closure, the buffered answer and
  one field per local that crosses an await), under the RC balance
  checker and the leak check like any other heap object — and each
  `await` suspends the step and resumes at its delivery, in statement
  position inside an `async fn` (`await` elsewhere is one error naming
  the enclosing function, E0253, the async marks' laws family that also
  refuses the shapes the frame cannot carry: a generic, exported,
  `main` or value-struct-returning async fn, an `async` extern paired
  with `optional` or `throws` or returning unit, and a `defer` inside
  the body). A future is an ordinary value: storable and passable, one
  delivery per binding (a second `await` refuses by name — the first
  consumed it), a never-awaited future warns (W0216, the leak check
  counts its frame), and a future held across an unrelated await saves
  with every other local and restores whole on the resumed pass, so the
  await of a machine that completed unsupervised answers from the
  frame's buffer. `cancelled(f)` reads the frame — true while
  suspended, false once completed — so a loop polling it stops at its
  next await. An exported `pub async fn` answers the host with a
  `Promise`: the entry returns the frame, the
  `rho_async_watch$<ordinal>` plumbing export registers the ticket, and
  the per-ordinal `rho_async_done$<ordinal>` import settles on the
  machine's completion turn — the generated glue binds the settle
  handler and awaits the Promise (a string answer decoded from the
  host-owned pointer and released; the Promise face carries the
  scalars, string and unit, the shapes one done word crosses
  natively). `std/future` carries the library face — the awaited clock
  sleep and `withTimeout`, the race spelled as a library function over
  the completion form, the losing delivery's turn a no-op — the
  playground's recorded net answers `fetch` against a recorded table,
  and the laws live in spec/reference/async.md. ABI 1.8: the
  async-exports and async-imports records (kinds 15 and 16), the async
  face's addition over declaration polish's 1.7.

- **`#[export(worker)]`, the long-export mark** (declaration polish,
  item 84's slice 2) — an exported `pub fn` marked worker (or
  `#[export("jsName", worker)]`) answers the call with a `Promise`: the
  call runs on a worker instance of the same module (its own linear
  memory, its own heap, its own trap records), the result crossing by
  value through the runtime package's worker runner — one worker per
  glue, spawned lazily at the first worker-marked call, the compiled
  module posted once and every call reusing it. The module-level law:
  a worker instance binds no host function (a JS function cannot cross
  postMessage), so a worker-marked export beside a REQUIRED extern
  refuses at the checker (E0252, the worker family row); an
  `optional` extern stays
  legal with its worker-side slot null. A direct print in the
  worker-marked body warns (W0215 — the worker's stdout discards), a
  `[web.views]` entry naming a worker-marked export refuses the build,
  a threads build refuses the spawn by name, and a trap in the worker
  rejects the Promise with the same named RhoError (the record's kind
  words and the source location riding the posted facts). The section
  carries the marks as the worker-exports record (rho_abi 1.7, chapter
  2's kind 14) and the declarations spell the `Promise<T>` rows. Pins:
  the body-seam legs and the checker laws in
  `packages/cli/test/web-worker.test.mjs`, and the real-Chrome spawn in
  `tools/browser-contract.test.mjs`'s worker leg.

- **the language server's degrade laws** (item 120) — a document the
  server cannot analyze degrades by law instead of half-serving. The
  size law: a document above `rho.analysis.maxDocumentBytes` (default
  1 MiB) skips analysis with the single W0214 too-large diagnostic (the
  W02 block's next slot, the language server's phase, family
  'oversized document'; docs/errors.md, the spec's Diagnostics section
  and the site's spec page carry the row) and its imported-file
  publishes go dark. The failure law: a failed analysis — an inline
  throw, a worker's failed message, or a budget firing — publishes an
  EMPTY panel for the current text (never the previous text's
  diagnostics) and clears the imported publishers; the same clear rides
  didClose. The budgets: `analysisTimeoutMs` (30 s default) arms per
  worker post — a run hung past it terminates the worker thread, takes
  the failure shape for that document and never re-runs inline;
  `requestTimeoutMs` (10 s) answers a deferred request
  `RequestCancelled` naming the timeout; `0` disables either. The
  degraded latch: three consecutive analysis failures latch the mode,
  `rho/degradedState` announces every transition (first at initialized,
  beside the startup self-check's identity verdict — the build hashes
  the compiler tree the artifact was built against, the server re-hashes
  the compiler it resolved and a mismatch is a quiet warning naming both
  hashes), and a completed fresh analysis recovers and says so; the
  extension renders the notification in a second status-bar item
  (priority 89, hidden while healthy, the click the restart command) and
  the handshake forwards the `rho.analysis.*` budgets beside
  `rho.inlay/lint/format` (the push sections carry the namespace). The
  document's base text is the live layer — the exact text of the last
  didOpen/didChange, what the client edited against — with the analyzed
  state only the fallback, so an analysis that failed at didOpen still
  serves the next didChange. The deterministic fault seam
  (`failNextAnalysesFor`) drives the laws' suite, and the stdio wire
  test carries the two initialized announcements and the single-skip
  size law end to end.

- **externs from: TypeScript → rho declarations** (item 85) —
  `rho externs from <pkg> [-- members …]` reads a package's `.d.ts` (a
  path, a directory, or a node_modules name through its types entry) and
  emits `extern "ns" class …` declarations for the members the project
  uses: constructors, methods, accessors (a data property maps as the
  accessor pair, a readonly as the getter), statics, and a package's
  top-level functions as a PascalCase module-object class's statics. The
  types map onto the boundary table's kinds (numbers f64, bigint i64,
  `Uint8Array` Bytes, the typed arrays their `Array[T]` rows, `T | null`
  `Option[T]` on parameters, callbacks `fn` values guarded to the invoke
  set, class and interface references extern handles); members outside
  the set are skipped and NAMED (a `Promise` result, a nullish RESULT —
  Option crosses as a parameter only, a function-typed property and
  setter, keyword-collision names); unselected references emit as bare
  extern types; the file is formatter-shaped (`rho fmt --check` holds)
  and lands in a project's `src/externs/` by default. The generated
  declarations compile against item 80's test host and round-trip their
  members leak-free (the extern class round trip drives a recorded host
  object through methods, accessors, a static, a constructor and a
  callback); the extern-handle kind rides ABI minor 1.7 (wire code 23 —
  the opaque host-object reference, distinct from the handle face's code
  21), records the `extern-handles` build policy in the capability list,
  and rides the boundary fuzz and the security corpus (the 2026-12-24
  review extension: 3,569 → 3,609 calls, the materialization law's
  refusals byte-identical in Node and headless Chrome, F10's door-naming
  fix pinned).

- **several entry points over one runtime module: two entries share one
  core instance** — the last tree-shaking slice closes the dynamic shape's
  build: the consuming build walks the dynamic region and stages each
  `[link] separate` entry module at its OWN 64 KiB window (the first at
  the dynamic base, each next at the first page boundary past the previous
  module's static data), relocates the application above every window, and
  `rho run` chains the load over ONE core provider instance — the core
  instantiated once, every entry and the app instantiated against its
  exports and its one shared memory, the chain's type identities resolving
  through the core instance's registry as before. The window law replaces
  the one-dependency cap: a shipped artifact's window is fixed (its baked
  pool addresses ride its bytes) and travels in its `abi.json` `memory`
  block; a build whose shipped windows overlap refuses naming both modules
  and the fixes (`[link] separate` builds each at its own page, or link
  one at a time) — the old blanket two-dependency refusal named the count,
  not the collision. The generated loader's heap aim RAISES only: a module
  loading against a core that an earlier module already serves keeps the
  shared bump pointer above everything allocated so far, so the second
  load never rewinds the heap over the first instance's live allocations
  (the pin re-verified red without the law). The laws live in
  spec/abi.md chapter 6 (the per-module window) and chapter 9 (the
  shared-core compose). The record (`lab/results/several-entries.json`):
  two entries + app over one core at 111,531 total bytes with both runs
  byte-identical to the all-source build's output — the honest accounting
  named beside the numbers (the provider carries every module-independent
  helper; each entry ships only what its consumers reached, pruned
  4,249 -> 2,090 and 4,252 -> 2,093 bytes). Pinned: the CLI suite's
  several-entry block (the disjoint-window build, the one-core direct-load
  pin with each entry's literals intact at their own addresses, the
  overlap refusal naming both, the binary-plus-separate composition) and
  the lib loader's raise-only pin.

- **tree-shaking's stage 3: the string pool prunes with the dead code,
  the size analyzer answers `rho build --report=why:<symbol>`, and the
  bundler-shakeable glue fetches on first use** — the three sub-items that
  rode master while the lane worked, recorded here at the item's close.
  The string pool's data segments walk the kept functions' mentions (the
  `loadStaticString` instructions and the lowering's baked pool pointers in
  both spellings, a live aggregate constant's slots, a kept optional
  extern's lookup literals, a debug build's kept trace names): a dropped
  function's literals stop being emitted and an unused import no longer
  drags its unit's (the record `lab/results/tree-shaking-strpool-reach.json`,
  -77 bytes module on the unused-import fixture, -88 on the debug fixture,
  0 on the fully-live control — the pool's dedup law verified and pinned
  beside it, `lab/results/tree-shaking-strpool-dedup.json`). The build
  report's analyzer grows the per-data-block view with keep chains (the
  chain of reasons an item was kept, the same first-discovery law the
  functions' chains follow) and `rho build --report=why:<symbol>` answers
  one item — a kept function's chain, a tree-shaken name, or a data block
  through its roots (`lab/results/analyzer-why-report.json`; the reported
  and the plain builds write identical bytes, pinned). The vite plugin's
  `.rho` epilogues instantiate on the FIRST WRAPPER USED — one memoized
  instance promise, one promise-returning wrapper per export, no top-level
  side effects — so an app whose every imported binding shakes away ships
  no wasm fetch, and the type-only import ships no runtime code at all
  (the record `lab/results/vite-shape.json`: the type-only bundle carries
  zero wasm bytes; the value-importing control ships the 1,407-byte module
  fetched by the first wrapper used).

- **`rho build --web --inline-max-bytes <N>`: the small module's
  self-contained glue** — a `--web` build whose module is at or below the
  threshold embeds it in the glue as one base64 constant: `load()` called
  without the bytes instantiates the embedded module — no sibling
  `.wasm` fetch, no fs/fork split, one deployable file (the small-module
  case the loaders' embedding has always served by necessity; the
  threshold brings the choice to the CLI's own glue). `[web]
  inline-max-bytes` spells the same in the manifest, the flag overrides
  the key, and `0` — never inline — stays the default: the sibling-file
  shape byte for byte. The threshold names only what the glue reads — the
  `.wasm` artifact lands beside the glue either way, byte-identical under
  both shapes, and the generator refuses a glue asked to carry both
  spellings. The record (`lab/results/inline-max-bytes.json`): a
  1,555-byte module's glue grows by the base64 inflation (1,431 bytes,
  11,536 → 12,967) in exchange for two files becoming one. Pinned: the
  CLI suite's `--inline-max-bytes` block — the embedded glue instantiates
  end to end with the sibling removed, the over-threshold build keeps the
  sibling read with the module bytes identical, the manifest key applies
  and the flag overrides it, and a bad threshold (negative, fractional,
  non-numeric) is the usage refusal.

- **project features: the manifest's `[features]` table compiles a unit's
  optional surface in or out** — the conditional-compilation vocabulary
  widens beside the wasm feature tiers: each `name = true|false` row of the
  manifest's `[features]` table declares one `#[cfg(name)]` selection key
  with its default state, and `rho build/run/test/bench/package --features
  a,b` adds to the defaults for that one build (additive — turning a
  default-on feature off is the manifest's edit). A unit gates its optional
  surface with the same attribute grammar the tier cfgs read
  (`#[cfg(png)]`, the `#[cfg(not(png))]` twin, stacking conjuncts): an item
  under a dropped feature never type-checks, and its code and literals
  never reach the module — the tree-shaking law holds ahead of the walk
  (the record: `lab/results/unit-features.json`, an app whose optional
  codec surface carries 48 pub fns with their literals — 9,203 bytes with
  the surface on, 1,414 without, and no compiled-out literal in the off
  module). The vocabularies stay distinct: a `[features]` name is never a
  wasm tier's name, `#[requires]` still states a tier alone (a contract is
  an engine capability the module's wire records), and no project name
  rides the module's recorded feature list — a project feature is a
  source-selection switch no host probes for. A use of a dropped name is
  the ordinary undefined-name error naming the variant, its flag note
  pointing at the `[features]` route; a name the table does not declare is
  the pointed parse error naming both vocabularies, and a manifest-less
  build keeps the tiers alone (the table is the root project's; the loaders
  honor the defaults the same way a CLI build does). Pinned: the compiler
  suite's `unit-features.test.ts` (the vocabulary laws, the selection
  through an import, the literal's absence read out of the data section,
  the ABI's feature list untouched) and the CLI suite's `[features]` block
  (the off build runs the plain arm, `--features png` the other, the built
  bytes carry the right literals, `rho test` and the file-mode run ride the
  same selection, the flag refuses an undeclared name, the table validates
  keys and values).
- **handles: rho objects living in JavaScript** (item 81) — a
  `#[export]`-annotated struct with `pub` inherent `self` methods takes
  the handle face (spelled `#[export(handle)]`; `#[export(value)]` keeps
  the plain by-value crossing, and an enum or a value struct refuses the
  face — no pointer exists to hold, E0225): its instances cross the web
  boundary as live pointers a generated JavaScript class holds.
  `Decoder.new({ ... })` constructs, the type's `pub` methods are the
  class's members — exported under the dotted names (`Decoder.scale`)
  with the receiver riding the new handle VALUE kind, code 21 at ABI
  minor 1.5 (a type's own `self` is the one position a shape cycle may
  close, the DAG law's carve-out) — and the fields read and write
  through accessors. `dispose()` / `[Symbol.dispose]` release exactly
  once through the module's `rho_release` door (the handle surface's
  name for the same one-strong drop `rho_abi_free` serves), a
  `FinalizationRegistry` is the fallback for an instance the host drops
  undisposed, and the `__rho_live_objects` count returns to zero either
  way; a use after dispose refuses with a `TypeError` naming the member
  and the law — the module never sees the call; a handle crossing back
  as a parameter is checked against the held instance AND the expected
  shape; and the value view survives the face (`Decoder.fromValue(obj)`
  builds a live instance from the plain shape — one class, both
  spellings). The `.d.ts` spells the class whole (the statics, the
  members, `dispose(): void; [Symbol.dispose](): void`), and a TS
  `using` block type-checks against it. The face's members share the
  class's namespace, so `dispose` is reserved and a method spelling a
  field's name refuses (E0226 — the same one-JavaScript-name law a
  rename collision runs), and an `fn`-typed parameter on a face method
  refuses at the position law (E0249 — the callable is the extern
  side's kind alone; its invoke set is E0250's; both codes allocated
  fresh after master's E0246–E0248 throws-extern families took the
  numbers the lane first held — a code is never reused). The capability
  list records `handles`, the section's exported-type rows carry the
  face byte and the method table, the boundary fuzzer takes the handle
  kind into its batteries, the browser contract drives the face's glue
  in Chrome, and spec/abi.md's chapters 2, 5 and 7 spell the law.

- **packed structs, their zero-copy views, and the 16-bit float storage
  types** (item 130) — `#[repr(packed)] struct Vertex { x: f32, y: f32,
  u: u16, v: u16 }` is a value type whose layout is the compiler's
  promise: `sizeOf(Vertex) == 12`, `alignOf(Vertex) == 1`,
  `offsetOf(Vertex, "u") == 8` — fields in declaration order, no padding,
  little-endian; the eligibility law tightens the value struct's (a field
  is a scalar, a fixed array over packed-legal elements, or another packed
  struct — E0214 names each refusal), and `sizeOf` / `alignOf` /
  `offsetOf` fold at the call for every type (a refused shape is E0251,
  the layout family's own code). `Array[Vertex]` stores its elements
  inline and tightly (the stride is the packed size) and crosses to the
  host as ONE `Uint8Array` of `len * size` bytes equal to the
  field-by-field encoding — an `Array[Vertex]` of 1,000 entries hands the
  host one 12,000-byte view with no serialization, through the new
  `array-packed` boundary kind (the ABI pair rides 1.5 → 1.6 —
  master's `fn` and `handle` kinds took edges 20 and 21 while this lane
  was in flight, so the kind lands at edge 22; the kind crosses OUT of a
  module only).
  `Vertex.view(bytes, byteOffset)` is the zero-copy view: field reads and
  writes at the compile-time offsets, bounds-checked at creation, the
  `Bytes` binding moved-and-silenced under the slices' law. `f16` and
  `bf16` are storage-only scalar types (`sizeOf` 2, riding the i32 lane as
  the bit pattern): no arithmetic, no literals, no ordering, no formatting
  — storage and conversion only. `toF32()` is exact; `fromF32` rounds to
  nearest with ties to even, answers an infinity of the argument's sign on
  overflow, reaches zero through the subnormals on underflow, and answers
  the canonical quiet NaN of the target width for a NaN input;
  `toBits()`/`fromBits(b)` move the pattern as an i32 word. Every one of
  the 65,536 f16 patterns round-trips through `toF32` and `fromF32` to
  itself, the NaNs excepted, and the vector path agrees bit for bit:
  item 96's `i16x8` load, store and shuffle act on `Array[f16]` (and
  `Array[bf16]`) directly — the element slot is 2 bytes, eight lanes
  contiguous — the standard proposal having no `f16x8`; the conversion is
  software, scalar or four lanes at a time through `i16x8`/`i32x4`, one
  inline expansion shared by both paths. An `Array[f16]` carries its own
  runtime tag (11, the half-packed array) so the disposal walk recycles at
  cap * 2. The escape and RC records are unchanged (a packed struct's
  slots follow the scalar path; the sweeps run leak-free), and the
  layouts record names the packed form (the type pool's struct record
  spells the packed byte offsets; the flat wire's crossing re-lays them
  to the object form past the header). The law lives in
  `spec/reference/types.md` (the packed section), `spec/abi.md` (the 1.6
  addition, the edge table's kind 22, the packed layout law and the
  half-packed tag in chapter 4, the boundary table's row in chapter 5)
- **the type registry: cross-module type identity resolves at
  instantiation** (item 52 phase 5's slice, over the link item 125's
  slices landed) — a core provider build exports
  `__rho_core_register_type(hash: i64) -> i32` beside its identity
  export: the intern whose key is a type's structural content hash (the
  link record's registry rows — every pool node's tag-free hash — never
  a compiler's mangled name, never a module-local tag). A linked
  program's loader walks every linked module's rows against the one core
  instance before the application instantiates
  (`registerLinkTypes`, exported beside the link's prune and door
  verification): the first presentation of a hash mints the next
  canonical id (ids start at 16, the compile-side base), every later
  presentation answers the same id — so a type two separately compiled
  modules describe resolves to ONE canonical id even when the two
  compiles minted it different module-local tags — and the registry's
  state is the provider reserve's fixed region (the count cell at 40956,
  2048 twelve-byte entries from 40960, below the dynamic window),
  allocator-free and zero-initialized; the intern answers 0 past the
  capacity and the loader refuses naming the count. The core pair rides
  1.0 → 1.1 (the additive law). The acceptance legs: the compiler suite
  instantiates a real provider and pins the one-id resolution and the
  refusal voices; the CLI suite's consumer reaching two of a
  forty-export binary dependency pins the other thirty-eight export
  bodies three-byte `unreachable`, the const pool's segment (its only
  readers pruned) gone whole beside the string pool's kept, and the
  linked run bit-identical to the all-source build. The law lives in
  `spec/abi.md` (chapter 6's registry paragraph, chapter 4's tags, the
  frozen list's new name, the chain step and the conformance legs) and
  the site's spec page renders it; with this slice item 52 phase 5
  closes — the doors, the instantiation lists, `[link] separate`, the
  shared memory and the pruning having landed with item 125's slices.

- **the boundary security review rides every new kind** (item 88) — the
  standing law lands with its first re-run, over the throws-and-results
  surface: the boundary fuzz gains the throws-extern battery (the catch
  law's two facts — the constructor name and the message text, a non-Error
  throw riding `typeof`/`String` — the Ok arm, and the poisoned Ok arm's
  fresh-instance refusal over an in-code-audited garbage pool, full
  messages pinned, 200 seeds) and the `[web.results]` value-mode battery
  (a project build; both arms mirror-checked per seed, the argument law the
  mode must not have changed pinned full-message, 200 seeds); the recorded
  corpus the Chrome leg re-probes grows to 3,569 calls — 2,128 refusals
  byte for byte, 1,441 valid calls bit exact, zero live objects either
  side — with the throws and value-mode rows riding both engines; and the
  export Result's two hostile-module doors are probed with hand-built
  modules under both modes and pinned (the span law refusing a pointer
  past the memory by name, the tag law refusing any tag word outside {0, 1}
  with an Error naming the export — never the RhoError carrier a business
  Err rides). `docs/security-review.md` carries the dated section: no hole
  found, no new accepted risk, the shims' CSP/SRI clause recorded as not
  yet fired, and items 81, 83, 84 and 85 now name their review extension in
  their own acceptance.

- **the site's typed lesson blocks, the interactive stdin lesson and the
  three named time caps** (item 121) — the guide page's body becomes a
  typed block model (`packages/site/src/assets/guide-blocks.ts`): eight
  block kinds (`h`, `p`, `list`, `code`, `table`, `note`, `rho`, `quiz`)
  rendered at build by one renderer (`guide-render.ts`), every
  translatable key riding the guide's copy layer in both languages as
  before. The corpus test (`packages/site/test/guide-corpus.test.mjs`)
  holds the page honest in the `tests/examples` manner — expectations
  live in code, never in comments and never read back from the rendered
  HTML: every `rho` card compiles and runs through the real compiler
  against the model's stated result (and stdout, where a card states
  it), leak-free; the example cards must name real showcased example
  files; every number the prose quotes is recomputed against the
  model's fact table; the rendered card markers must carry exactly the
  source the suite compiles; the three quizzes each carry exactly one
  keyed answer, keyed in the model, graded by the page's engine from the
  same table — the shipped markup carries no trace of which choice is
  right (an attribute, class or marker that names it fails the corpus
  test). The io lesson's stdin gains its interactive door: the `fd_read`
  shim suspends through the JSPI pair (`WebAssembly.Suspending` on the
  import, `WebAssembly.promising` on the export — the engine detection
  `jspiAvailable()` gates the offer), the worker asks the page for each
  line the buffered stdin cannot serve and the lesson opens a terminal
  line while the run waits; the pre-filled stdin form is the fallback
  where the engine carries no JSPI, and the same lesson runs both ways —
  the Chrome leg pins the door the engine chose against the markup's own
  offer. Bytes already handed over serve synchronously (a program
  reading a full buffer never suspends), the cap covers the run's
  compute and not the visitor's typing (the timer retires while a line
  request is open, restarts on the reply), and the visitor program
  never runs on the page thread — no in-place fallback. The runner's
  one limit becomes three named caps, each with its own copy (the
  `card.cap.*` keys, both languages): `DOWNLOAD_LIMIT_MS` (15 s) races
  a hung engine download and refuses with the download-cap message —
  the one ceiling a network can breach on an otherwise fine machine;
  `COMPILE_LIMIT_MS` (10 s) is the page-thread compile's checked
  ceiling, its breach reporting the compile-cap line with the run never
  started (a compile that never returns freezes the page as it always
  has — the honest limit of a synchronous compile, and the compile
  hang's message is its own); `RUN_LIMIT_MS` (5 s) is the worker
  termination the old default covered, now named for what it covers and
  covering only the run. Each cap's message is pinned in both languages
  (`packages/site/test/runner.test.mjs`, the download cap raced against
  a hung fetch on a manual clock), and the budgets the page chunks live
  under are re-recorded with their movers named (the guide's io lesson
  doors and the quizzes' copy moved it past the 86 recording).


- **the LSP's expected surface** — the editor side grows the whole
  editor-grade surface one expects of a language: parameter-name inlay
  hints at call sites (the checker's pinned overload instance names the
  callee's own rows; single-argument calls and sites where overload
  resolution stays uncertain stay quiet — a hint never guesses), the
  configuration surface (`workspace/configuration` pull and
  `workspace/didChangeConfiguration` push over `rho.inlay.*`,
  `rho.lint.*`, `rho.format.*`, seeded from `initializationOptions` at the
  handshake and republished the moment a section changes — a lint knob's
  change re-publishes every open document), auto-import as part of
  completion: a name the prefix matches that exactly one sibling file
  `pub`-exports rides with the `import "file";` line as the item's
  `additionalTextEdits` (a file the document already imports is never
  offered again), Go to Declaration, Go to Type Definition and the Type
  Hierarchy (prepare → supertypes/subtypes, rooted on types and answered
  across the project's files), semantic tokens' `range` and delta shapes
  beside the full answer, the Testing panel — a `TestController` over
  `rho test --list` whose Run profile streams each file's `rho test
  <file>` and reads the exit status as the verdict and whose Debug
  profile launches the file through the `rho` debugger — and the debugger
  gains `setVariable` (a visible local edited in the variables panel, the
  run's later output carrying the write) and conditional breakpoints (a
  small comparison over the frame's visible locals; the iterations the
  condition refuses never stop, an unparseable condition is refused up
  front). The extension's hand-written JSON-RPC client is gone:
  `vscode-languageclient` owns the wire — framing, request ids,
  cancellation, progress, dynamic registration — and registers the editor
  providers from the server's own capabilities, while the extension keeps
  the rho-specific shape (the launch resolution, the debounced didChange
  coalescer, the rho section's push, the save participant). The server's
  wire answers move to the shapes the spec spells: inlay hints carry the
  nested position, `callHierarchy/*` and `typeHierarchy/*` drop the bogus
  `textDocument` prefix, and document highlights number their kinds by
  the protocol (the client library converts).


- **unwinding traps: `defer` and `Drop` run on the trap and exit paths**
  (item 129) — `[build] panic = "abort" | "unwind"` joins the manifest
  and the profiles (`abort` the default). Under `unwind` a trap — and a
  `std/process` exit — throws the module's tags and unwinds through the
  exception-handling proposal's `try_table`: every cleanup-carrying
  function carries a landing pad that replays its not-yet-run defers
  (one flag-guarded replay per registration, reverse registration order)
  and drops its frames' slots (reverse initialization order, the slot
  discipline making the walk replay-safe — a slot the body already
  released reads 0 and `rho_drop(0)` does no memory work) before
  rethrowing outward, so the unwinding visits the frames innermost call
  first and each pad covers only its own frames. The only pads that
  terminate the unwinding are the instance entries — the trap landing
  writes the record from the caught payload, fires the panic hook under
  the abort body's guards, and restores the frame budget to the pre-entry
  value the entry's own prologue saved, so a host shim's recovery of a
  re-entrant export's trap leaves every survivor with a sane counter —
  and the plumbing doors' own typed catch. `std/process`'s exit throws
  the module's exit tag at the call site instead of calling its host
  import there (a host-side throw is one no `try_table` can catch); the
  boundary's exit landing runs the same restore and hands the status to
  the same import, so the host's `RhoExit` surfaces after every pad —
  exit is not a trap: the record stays clean and the instance usable.
  Under `abort` today's shape stands byte for byte (the unset/abort
  agreement pinned), a cleanup-free function emits no wrapper and no pad,
  and the unwind build records the `exception-handling` tier in its
  `rho_abi` section so every host probes before instantiate and refuses
  by name — the default stays `abort` because the floor measurement
  (`lab/results/exception-handling.json`) found wasmtime 40 refusing the
  proposal's bytes (the engine rows in `docs/engine-matrix.md`; the
  matrix names the engines whose default is `unwind` the day every floor
  answers yes). The pads compose after RC insert from facts the lowering
  and rc-insert recorded on the IR, the pass moves nothing (trap parity
  extends to the pads because a pad's instructions are the lowering's own
  replay sequence and rc-insert's own recorded drops, never re-ordered),
  the verifier refuses a bad pad with E0901 (the emit block's next code,
  gap-free — both E09xx codes are compiler-internal), the inliner stays
  out of pad-carrying callees, and the size cost is recorded once
  (`lab/results/unwind-pads.json`: 116 bytes one-time per build, 546 over
  nine cleanup-carrying functions, 8.3%) — Binaryen 125's
  `--all-features -O2` composes, the CLI's wasm-opt suite holding an
  optimized unwind build to the plain build's exact audit. The pins: the
  compiler suite's `unwind.test.ts` (three nested scopes running their
  defers and drops in reverse order with the zero exit check, the
  exit-inside-a-defer handoff, the host re-entry unwinding to the correct
  boundary and restoring the budget, the abort byte-identity, the happy
  path costing nothing), the law in `spec/internals/memory.md`, and the
  guide and spec pages carrying the user-visible rows.

- **the site follows the placement; the libraries get their reference
  pages** (items 55, 51) — the std index lists no host binding:
  `webgl`, `webcodecs` and `webgpu` are units of `@rho-libs/web`
  beside canvas, webaudio and serial, their taglines moved off the std
  copy layer onto the web package's page, so a project depending on
  nothing but std installs no host binding's source (the packages
  test's acceptance project; the web package's manifest names its
  units). The `@rho-libs` packages render as real site pages under
  `/libs/` — the packages index, one page per package, and one
  generated reference page per module and per sub-module — through the
  same `rho doc` pipeline the std pages run: the signatures, doc
  sections and the full source panel generate from the package sources
  at build time, the search index carries every libs route plus one
  exact-title entry per sub-module (`vec`, `png`, `histogram` land on
  their pages), and a directory sub-module's page is a read-only
  namespace slice of its parent (no playground door, no shipped
  composite). The playground's std layer offers the library modules as
  a dependency — a project importing `web/webgl` compiles — and its
  `?std=` door opens a lib route. The site's docs carry the law
  (`packages/site/README.md`), the site test pins the libraries' pages
  and their search entries, and the capability page's host-group rows
  stand unchanged. The landing also guards the run path's
  `SharedArrayBuffer` reads through `globalThis` — a browser page the
  COOP/COEP headers do not isolate has no such binding, and a bare
  `instanceof` raised on every printing run there (the runtime's
  `fd_write` decode and the trap message's decode now read the binding
  safely).

- **exceptions and results as values at the JavaScript boundary** (item
  82) — two halves, one law: expected failures stop riding the throw
  channel in either direction. `extern "dom" throws fn parse(s: string)
  -> i32;` marks an extern group as the catch-at-the-boundary kind: the
  checker wraps the declared return into the extern's own
  `Result[T, JsError]` (the call site's `?`, `match` and `unwrap` see an
  ordinary Result; the declared T stays inside the extern result's flat
  set), the section's import row records the mark in a new trailing
  `throws` cell beside the wrapped composite, and the boundary's wrapper —
  the generated `--web` glue's import dispatch and the compiler package's
  `typedExternImports` convenience layer alike — catches the host function's
  exception and builds the Err arm: `JsError { name, message }`, a
  compiler-provided struct carrying the thrown Error's constructor name and
  message text, the two facts a rho `match` tells apart without parsing a
  message. A group without the mark keeps the default law (the exception
  propagates out of the export call uncaptured). The mark refuses beside
  `optional` (the optional dispatch runs inside the module — no JS boundary
  to catch at, E0247), beside a source-declared `Result` return (the wrap
  is the mark's own doing — a double wrap refuses, E0246) and on a
  unit-returning extern (a unit Ok arm has no boundary spelling, E0248 —
  three new checker codes in the throws wrap's three families,
  `docs/errors.md` regenerated). The declarations spell the plain Ok arm on the imports
  interface (the host answers the value; the boundary catches) and intern
  the `JsError` shape, and a throws group's module exports
  `rho_abi_alloc_obj` (the shells the wrapper builds go through it). The
  grammar carries the mark either order beside `optional`
  (`extern "dom" throws optional fn` is legal source that the refusal
  names), the formatter prints it in the canonical order, and the ABI
  conformance parser reads the new cell. On the export side, the
  manifest's `[web.results]` table moves a named export's Err off the
  throw channel: `[web.results] name = "value"` (the only mode; the
  default stays the throw law) makes that export answer the value union
  `{ ok: true, value: T } | { ok: false, error: RhoError<E> }` instead of
  throwing on the Err tag — the Err arm riding the same `RhoError`
  carrier (`error.payload` is the converted Err value), so an expected
  failure (a parse miss in a hot loop) reads as a value while the
  boundary's own `TypeError` (a caller mistake) stays on the throw
  channel, the two distinguishable by `instanceof` without parsing a
  message. The generated declarations spell the union in the export's
  signature and drop the `@throws`, the configuration validates against
  the module's own signatures (a key naming no exported function, an
  export whose result is not a Result, or any mode but `"value"` refuses
  the build by name), and a host `TypeError` caught by a throws extern
  forwards through a value-mode export with its facts intact
  (`error.payload.name` reads `"TypeError"`).

- **incremental and parallel builds over the compile cache (item 117)** —
  the host-held `FunctionReuseCache` (compiler `incremental.ts`, passed as
  `ProjectOptions.reuse`): the lowering stage fingerprints every function's
  lowering inputs (its checked declaration, signature, the checker's
  resolved view, and — recursively — every resolved callee's fingerprint)
  and re-lowers only the functions whose inputs moved — an edited function
  and its callers — replaying every other function's recorded delta
  (pool interning, funcref-table claims, slot maps, hoisted thunks, closure
  sites) against the running lowerer, verified by state markers and rolled
  back to a fresh lowering on any mismatch. The rebuilt module is pinned
  byte-identical to a from-scratch compile. The watch loop and the vite,
  esbuild and webpack plugins hold one cache per project across rebuilds;
  `rho dts` runs the declaration pass over a worker pool once a tree is big
  enough (the plugins' build-start pass), printing the serial pass's exact
  lines; `lab/incremental-scaling.mjs` records the 2,000-file numbers (the
  record: one leaf edit re-lowered 3 of 22,002 functions, byte-identical),
  and the fast suite's `incremental-scaling` gate watches them under the
  wall-pins law.
- **`rho api diff <from.wasm> <to.wasm>`: the public-API surface diff the
  versioning policy calls for** (item 117) — the classifier diffs two builds'
  `rho_abi` sections (the export, exported-type and import tables the one
  reader decodes) and classifies every change by `spec/versions.md`'s
  classes: breaking (an export removed or renamed — a rename reads as remove
  plus add; a signature, parameter-name, callability or variadic-shape
  change; an exported type removed or reshaped in any row; an import added
  or signature-moved, the host's obligations growing), additive (an export
  or exported type added; an import removed — the obligations shrinking),
  patch (a trailing parameter's default value changed — invisible to a
  caller that spells its arguments). One line per change, then a summary
  tally; exit 0 only additive/patch, 1 breaking or a module without a
  readable section, 2 the usage refusals — the gate the release checklist
  runs before a version is called. The classification is pinned on modules
  the real compiler built (`packages/cli/test/api-diff.test.mjs`: the four
  breaking lines, the additive pair, the default-only patch, the rename as
  remove + add, the zero tally, the no-section refusal, the usage law), and
  the command's page joins the help surface's laws.
- **the publishing runbooks in docs/release-gates.md** (item 117) — three
  runbooks written as the steps that actually run, anchored to
  `.github/workflows/release.yml`'s own steps: the program's `rho package`
  zip (target/package/<name>-<version>.zip — the module, the sources, the
  manifest and only the used `[dependencies]` sources at their
  project-relative paths; `[build] dts = true` shipping the declarations;
  the unpack-and-run law — no registry, no git resolution, no lockfile in
  the archive), the toolchain's npm publication in the workflow's order (the
  tag-against-every-manifest verification, the dist-tag law — a prerelease
  version publishes `--tag alpha`, `latest` reserved for 0.1.0 — the eight
  packages through `pnpm publish` because workspace:^ substitution is why
  release tarballs are always pnpm-built, the tarball collection and the
  GitHub Release; the freeze criterion and a clean `rho api diff` as the
  pre-tag gates, the diff's output the evidence, the classification of
  record in the changelog's Breaking section), and the editor's
  package (the workflow's `vsce package` step landing the .vsix on the
  GitHub Release; the Marketplace publish the owner's manual step at the
  tag's version — nothing is uploaded by the flow itself).
- **the CLI's machine-readable surface** (item 116) — the reporters, the
  exit-code law and the output flags: `rho test --reporter junit|json`
  writes the run's results (the same outcomes the verdict lines read — one
  testsuite per test file, one testcase per suite run, failures carrying
  the rho source location the runner resolved, the suite's own stdout in
  `system-out`, durations the runner timed) as JUnit XML or JSON on
  stdout, the document alone on the channel, the exit status still the
  verdict; `rho lint --format sarif|json` writes the findings as SARIF
  2.1.0 (the driver's rules are the diagnostics registry's rows imported,
  never duplicated; one result per finding or refusing error with its
  location, warning to warning and error to error) or rho's own findings
  shape, the human rendering left off the channels; `rho fmt --format
  json` writes the pass's per-file rows (changed, unchanged, the
  unplaced-comment law's untouched files, the failures); a reporter
  writes stdout synchronously, so a document larger than the pipe buffer
  lands whole. The exit-code law: 2 for a usage refusal — an unknown flag
  or command, a bad flag value, a flag pair that refuses each other, an
  input or project that does not resolve, an unknown reporter or format
  name (the message names the valid values) — against 1 for a compile
  failure and every run verdict (bench's quiet gate keeps its own 2);
  every manual's Exit row states it. `--quiet`/`-q` and `--verbose` are
  global flags every command accepts: quiet drops the progress chatter
  (the profile-selection INFO line, the passing test verdicts, the
  per-file fmt/lint lines), verbose adds the per-step lines (the compile,
  check and per-file step lines on stderr), and the diagnostics and
  refusals always print. Each reporter's schema is pinned field by field
  on the committed reporters fixture (packages/cli/test/fixtures/
  reporters), and a CI workflow (.github/workflows/reporters.yml)
  produces and structurally checks the JUnit and SARIF documents.


- **the SIMD library over item 96's families: the hot std routines' SIMD
  twins** (item 103's library row) — the FIR (`audio/dsp` `convolve`),
  the resampler (`audio/audio` `resample`) and the color converts
  (`graphics/image` `yuvFromRgbImage` / `rgbFromYuvImage`, new image-level
  twins of the per-pixel BT.601 pair) each gain an accelerated arm through
  the capability pairs (the nn law: `#[cfg(simd)]` over the families, the
  bit-identical baseline under `#[cfg(not(simd))]`), every arm agreeing
  with its scalar twin BIT FOR BIT on every input — the FIR by the
  padded-walk law (the lanes take the scalar walk's own ascending-tap
  order over a zero-padded signal; the padded ±0.0 terms move no bit of a
  partial sum that can never be -0.0), the resampler by the per-lane chain
  law (each frame's position, truncation, fraction and blend through the
  scalar loop's own operations; the gather and the hold-last tail stay
  scalar), the converts by the order-free integer law (the byte
  deinterleave rides `load8x8U` + `i8x16Shuffle`, the dot widens the i16
  lanes to i32 exactly against [1, 0] pairs — the weights exceed the
  dot's signed i16 inputs, so the dot widens and the i32 lanes multiply).
  The pins: `std/tests/dsp_simd_api.rho`, `audio_simd_api.rho` and
  `yuv_simd_api.rho` hold both arms of each pair to the same naive
  in-driver references on recorded vectors (every check exact — no
  tolerance anywhere); `tools/capabilities.test.mjs` runs each driver
  under both builds and requires identical output; the suite legs ride
  `tools/std-tests-media.test.mjs` and `tools/std-tests-graphics2.test.mjs`
  (formatter-clean included). The A/B record
  (`lab/results/simd-library.json`, `lab/simdlib-ab.mjs` + the
  `lab/simdlib/` drivers) times each accelerated arm against its own
  baseline on the tiered steady state — fir 4.3x, resample 1.3x, yuv 12x,
  and the fir-reversed shape the honest no-go (the accelerated arm slides
  the second argument; the shape law is on `convolve`'s doc and in
  `std/simd`'s reference, whose new THE LIBRARY section lists the
  routines, their determinism notes and the families the library refuses
  — the one-pole and biquad dependency chains, the FFT's two-array
  gather — with the refusal law that keeps them scalar).


- **the security report policy and the Chrome re-probe** (item 119) —
  `SECURITY.md` beside the changelog: the private reporting channel (the
  repository's own GitHub vulnerability-reporting flow; public reporting
  refused outright), the supported-versions law (pre-0.1.0: `master`
  only — there are no release lines to support yet), the response
  windows (acknowledgment in 5 business days, a verdict within 90) and
  the coordinated-disclosure law (details private until a fix lands; a
  fix carries a pinned test, a changelog entry and, on the host
  boundary, a `docs/security-review.md` update). The release checklist
  names it: the fast `security-policy` gate
  (`tools/security-policy.test.mjs`) joins the runner and the doc's gate
  table in lockstep. The security review's risk 6 closes: the boundary
  fuzz's recorded adversarial corpus — the same seeded workloads over a
  fixed slice of each battery — runs through the production
  `rho build --web` glue in headless Chrome
  (`tools/security-corpus-chrome.mjs`, riding `pnpm test:browser`,
  skipped with a named reason when no browser is found) and must answer
  every refusal byte-for-byte as Node answers it (2,088 refusals and
  1,352 valid calls in the corpus's first green run, zero live objects
  on either side); `docs/security-review.md` carries the dated re-probe
  record.

- **inline collections: inline enums and value structs as elements, captures
  and exports** (item 63) — the inline group layout becomes a first-class
  element layout: an inline enum rides `Array[T]` and fixed-array slots
  under the same packed-group law a value struct does (one group per
  element, no header, no RC word per element — the enum's tag word is
  member 0 of the same flat list), so an `Array[Option[i32]]` of 100 000
  entries allocates ONE object (the alloc-log pin), answers `for`, `push`,
  `set` and the fill constructor, and stays leak-free; a value-struct field
  inside an inline enum inside an array round-trips bit-exact (the
  mixed-width slot law completed: the width cast gains the cross-size bit
  routes — i32/f64 through extend+reinterpret, f32/i64 and f32/f64 through
  the integer class — no float convert anywhere, so a NaN's bits survive
  the round trip; the shape was previously unreachable and emitted invalid
  wasm). An inline-enum element joins the builtin structural equality (the
  member-wise walk `==`, `contains` and `indexOf` answer element-wise), a
  `Set` takes inline enums and value structs as elements (the key law's
  member-wise boxing), and the `Map` value side keeps its pointed E0223. A
  closure capture and a method value take an inline group: the env object's
  capture span packs the member words under the struct-field alignment
  rule, a `let mut` capture boxes into a shared cell whose field is the
  group (every party reads and writes member-wise), the receiver of a
  method value copies member-wise, and the aggregate move law invalidates
  the original (E0208) — the old E0214/E0223 capture refusals turned into
  acceptance. The boundary carries the groups under
  `[abi] canonical = "flat"`: a value struct or an inline enum — an
  all-scalar `Option`/`Result` spelling included — crosses the `pub fn`
  export boundary as its own flat member expansion (the wasm multi-value
  signature speaks the member words directly; the door assembles a group
  parameter member-wise, validates the variant tag against the declared
  set with the kind-13 record, range-checks the narrow scalars, and
  returns a group result as the body's own words, building no object for
  either), and an extern's group parameters and results flatten to a
  multi-value import row; the default pointer wire keeps refusing the
  signature, its wording naming the flat cure, and a group past the
  sixteen-word budget or reaching another group refuses outright (a group
  has no pointer form to keep). Pins: the compiler suite's
  `group-boundary-flat.test.ts` and the array/value-struct/inline-enum
  files' flipped acceptance rows, the claimcheck probes
  `inlcoll/group-array-elements`, `inlcoll/group-captures`,
  `inlcoll/group-equality-and-fixed`, `inlcoll/flat-boundary-groups` and
  the flipped `enum/element-and-capture` (all leak-checked);
  spec/reference/types.md's value-struct and inline-enum chapters and
  spec/abi.md's layout record and flat-boundary chapter carry the law.
  Named as the flat wire's remaining host surface (item 125's, shared with
  every flat shape): the generated declarations and the `--web` glue keep
  the pointer wire's voice — the raw multi-value signature is the wire the
  tests pin, and a glue that speaks the flat rows is the flat-boundary
  slice's own work.

- **the `#[real_time]` allocation proof** (item 103's real-time row) —
  the attribute states the audio-callback law in the language: the marked
  function, and everything its call graph reaches, allocates nothing and
  grows nothing, proven before the program ever runs. The checker walks
  every reached body once for the direct heap shapes (a heap struct
  literal, a boxed enum variant, an array/map/set construction or growth,
  a closure/fn-value/method-value object, a `dyn` box, a string template
  or concatenation, the `?` propagation's failure variant, an extern call
  whose host side allocates) and the direct call edges, dirtiness flows
  backwards along the edges in one bounded fixpoint, and the first site in
  source order that reaches an allocation is the refusal (E0245) — located
  at the call, naming the allocating callee and the hops that reach it. An
  indirect call (a fn value, a dyn dispatch) and an extern call refuse
  outright — the callee is a runtime choice (or a host body) no static
  proof can cover; a value struct and an inline enum stay clean (their
  value is a group of locals, never a heap object), and a clean cycle
  converges — recursion among allocation-free functions passes.
  `spec/reference/realtime.md` states the law in prose with the
  AudioWorklet recipe; the pins live in `packages/compiler/test/realtime.test.ts`
  (the allocating callee refused by name at the call, the two-hop chain
  naming the intermediate hop and the far callee, each direct heap shape at
  its own span, the clean preallocated-buffer callback, the converging
  clean recursion, the variadic gather's refusal beside the one-spread
  shape's pass, the growing Bytes push, the mark riding functions only, and
  the per-template dedup). E0245 is the real-time allocation law — const
  generics allocated E0244 first, and a code is never reused.
- **cooperative cancellation and time-slicing in the chunk loop** (item
  103's cancellation row) — `std/parallel`'s `cancelRun` and
  `cancelRequested`: one flag cell in the coordination block (which grows
  from sixteen to twenty-four bytes — `dataBase()` moves from
  `regionBase() + 16` to `+ 24`; the extra word keeps the block's
  8-alignment, so the i64/f64 cells a program lays at fixed offsets from
  `dataBase()` — the folds' partial cells, the proofs' sums — stay
  unexceptional without arithmetic of their own; programs lay out from
  `dataBase()` relative and keep working), stored by any thread, read by
  every party at its own chunk boundaries. The chunk IS the time slice: a worker checks
  the flag when each chunk's sequence wakes it and arrives EMPTY on a
  cancelled chunk (no kernel — the pool stops working the moment the flag
  is set, the arrival keeps the barrier balanced so the run drains), and
  main checks between chunks — the recipe in the module doc carries both
  halves. The proof (`tests/threads/cancel-map.rho`, three rounds in
  `tools/parallel.test.mjs`'s new pin): a cancelled chunked map stops at
  the chunk boundary with clean state — after the fourth chunk's copy-out
  main calls `cancelRun()` and keeps publishing; the prefix (cells 0..39)
  holds the kernel's exact answers, the suffix (cells 40..99) keeps its
  sentinel, each worker's kernel ran exactly four times, and the protocol
  ends clean (every barrier answers, the shutdown drains, the exit is 0) —
  deterministic across rounds.
- **the bounded MPMC queue over the shared region** (item 103's queue row)
  — `std/parallel`'s `queueInit`/`queuePush`/`queuePop` (plus `queueLen`,
  `queueCap` and the `Queue` handle), the generalization of the SPSC ring
  to many parties: every push and pop claims its position through a `cas`
  on the shared cursor (two racing parties resolve through the atomics'
  total order — exactly one claim lands, the loser re-reads), each slot
  carries a sequence cell that turns it from writable to readable and back
  (the Vyukov turnstile, seeded per slot by `queueInit`), and the blocking
  directions ride the futex patterns — a full producer parks on the slot
  sequence its decision read, an empty consumer parks on the tail cell,
  the publish and the freeing store wake their cell. Every state change
  notifies the cell it changed — the wasm wait wakes only through a notify
  (or its entry-time not-equal check), never through a value change, so a
  claim notifies the tail, a publish the slot, a pop the slot and the
  head: no wake is lost behind the change that caused it. The FIFO law
  holds across all parties: the i-th claim reads the i-th push's value,
  exactly once each, whatever the interleaving. The two-producer
  two-consumer proof (`tests/threads/queue-mpmc.rho` — workers 0/1 push
  their contiguous halves of 40000 items through the 32-slot queue,
  workers 2/3 pop exactly 20000 each) holds count, the exact i64 sums and
  the out-of-range bad count in five rounds of
  `tools/parallel.test.mjs`'s new pin — deterministic across rounds.
- **the atomics' width matrix and the orderings chapter** (item 103's
  atomics row) — `std/atomic` at 8/16/32/64 bits: `loadI8`/`loadI16`/
  `storeI8`/`storeI16` join the 32/64 family (the narrow widths are i32
  words at the site — a load zero-extends, a store truncates, the rmw
  family and the wait stay at 32/64 exactly as the proposal gives), each
  lowering to its one 0xFE instruction (`i32.atomic.load8_u`/`load16_u`,
  `store8`/`store16`) with the stack-depth scan's pinned vocabulary
  extended beside them; the `AtomicI32` handle gains the narrow twin
  methods (`load8`/`load16`/`store8`/`store16`); the module doc carries
  THE ORDERINGS section — every operation sequentially consistent, the one
  total order the proposal gives, no acquire/release spellings to reach
  for and no relaxed load in the surface — and THE WIDTH MATRIX, and
  `spec/reference/atomics.md` states the law in prose (the publish-then-
  flag shape, the rmw's last-write answer, the cas claim, the wait/notify
  inheritance, the alignment law per width); the two-worker orderings
  proof (`tests/threads/orderings.rho`, run three times by
  `tools/threads.test.mjs`) pins the publish-then-flag behavior across
  500 rounds with alternating payload patterns — a reordered store or a
  hoisted read counts `bad`, and the run is deterministic across rounds;
  the std/atomic API driver exercises the narrow widths at their
  documented truncation/zero-extension boundary.
- **the protocol toolkit's first cut and Web MIDI** (item 108) — the
  device-protocol session layer over the codec's framing, and the MIDI
  host seam. `@rho-libs/binary/protocol` is new: the pending-request
  table (`send` arms a request with its sequence number and ttl,
  `settle` matches a reply to its request OUT of order by sequence,
  the deadline tick expires the aged requests by name, the duplicate
  sequence, unknown-sequence re-settle and negative-ttl refusals, the
  pending/settled/expired counters) and the stream reassembler (arbitrary
  chunk cuts rebuild the framed stream, a stream joined mid-frame finds
  its next boundary, and resynchronization walks past damage to the
  next frame start — the driver injects a break at EVERY byte position
  of a recorded stream, byte corrupted and byte removed, and the
  recovery is always an in-order subsequence of the recorded payloads
  missing one contiguous window). `@rho-libs/web/midi` is new on the
  recorded-transcript pattern: the device session over the `rho_midi`
  extern group (the shared input and output pair, the spontaneous
  delivery, the prefix-matched send, the completed exchange, the empty
  recorded farm answering every open with no-such-device), the message
  law (the channel voice messages and the SysEx envelope, their byte
  spellings and range laws, decode and encode) and the Standard MIDI
  File reader and writer (format 0/1, the header and track chunks,
  running status, SysEx events, the tempo and time-signature metas,
  the end-of-track; a recorded file round-trips byte-exact). The
  compiler carries `rho_midi` beside the other recorded groups (the
  replay devices over a JSON transcript directory, the same shape
  rho_serial keeps), `rho run` and `rho test` accept
  `--midi-transcripts <dir>`, and the capability page, the CLI manuals
  and the site's library pages (binary/protocol, web/midi) follow. The
  deferred list — schema-first codecs, Web Bluetooth, WebHID, binary
  WebSocket/WebTransport frames, the File System Access API, the
  compression streams, the Web Crypto host seam, structured clone,
  each with its reason — is on the site's library pages. Drivers:
  `std/tests/protocol_api.rho` and `midi_api.rho` (the exit-code
  suites whose JS oracles in `tools/std-tests-protocol.test.mjs`,
  `tools/std-tests-midi.test.mjs` and `packages/cli/test/midi.test.mjs`
  pin the exact lines and host laws), and the new modules' reference
  pages generate from their sources.
- **the platform libraries' remainder** (item 107) — the first-release
  library cut, each surface with its in-code driver, its recorded vectors
  and its reference agreement: `graphics` grows the separable fixed-point
  Gaussian blur (`blurGaussian`, the SCALE-normalized kernel whose
  constant law holds bit for bit), Lanczos-3 (`resizeLanczos3`, the
  windowed-sinc resampler whose support widens with the decimation, the
  exact-1.0 weight renormalization, same-size the bit-for-bit identity)
  and the exact-weighted area average (`resizeArea`, i64 end to end,
  downscale-only), the tone tools (`levels`' in/out windows around the
  gamma exponent, `curves`' control-point LUT), the premultiplied
  Porter-Duff family (`premultiply`/`unpremultiply` and `porterDuff` over
  the twelve classical operators plus `Plus`, pixel-exact in 255ths over
  the premultiplied form), the color spaces (`toLinearSrgb`/
  `fromLinearSrgb`'s IEC 61966-2-1 transfer, `toOkLab`/`fromOkLab`'s
  published-matrix walk with the anchors pinned to the exact doubles —
  white's l carries the M1 matrix's own 0.9999999999 row sum), and the
  host canvas decode/encode seam (`rgbaForCanvas`/`pngFromCanvasView`);
  `graphics/linalg` grows the frustum (the Gribb-Hartmann extraction over
  the generic float, the sphere's slack form and the box's positive-
  vertex test) and the half-float bulk storage (`f32ArrayToF16Bits`/
  `f16ArrayToF32`, entry for entry the scalar twins' own bits), and
  `graphics/mesh` is the content generation the CPU side runs at content
  time (the grid, box and UV-sphere generators, interleaved scalar runs,
  exact counts); `audio/dsp` grows the RBJ biquad cookbook in full
  (band-pass both gains, notch, all-pass, peaking, both shelves — the
  coefficients pinned against the exact doubles the formulas answer),
  the FFT convolution (`fftConvolve`, the direct walk's answer at
  O(n log n), the two routes pinned within 1e-9) and the STFT
  (`stftForward` and the analysis's `inverse`, the weighted overlap-add that
  reconstructs within the transforms' f64 rounding, the zero-energy
  boundary answering silence); `audio/audio` grows the PolyBLEP
  band-limited saw/square/triangle (pure +-*/ over f64 — bit-exact
  functions of the arguments, the triangle pinned as the integrated
  square), the modulated chorus (frame-domain delay line, linear
  interpolation, the input's own length), the convolution reverb (the
  FFT route over the direct walk, the tail the convolution law states)
  and the compressor/limiter (the one-pole envelope at the frame peak,
  the dB-domain gain at the stated ratio, the level starting AT the
  first frame's peak); `audio/blocks` is new — the streaming block
  interface (the chunk-to-block adapter answering whole blocks in
  arrival order, `finish` the zero-padded tail), the stateful processors
  (gain, the streaming biquad whose answers are the whole-clip
  `apply` walk sample for sample across arbitrary block cuts, the
  two-stage chain) and the ADSR envelope generator (the state machine
  whose retrigger restarts from the level the voice sits at, its
  segments the clip-domain curve's own linear laws one frame behind);
  `web/webcodecs` grows the 64-bit microsecond timestamps with the
  stated wrap rule (`makeFrameAt`/`timestampUs` on frames and recorded
  chunks, `tsAddUs`/`tsSubUs` the wrapping half-arithmetic,
  `tsBefore` the serial-number order), the i420 YUV views
  (`yuvView`'s pixel-addressed planes, bounds answering zero) and the
  sequential decode -> process -> encode pipeline (`newPipeline`/`step`/
  `flush` and `pipelineRun`, the key cadence stated, each chunk's
  recorded metadata riding, the processed frames constructed under the
  source's own layout and timestamp) — the recorded-host side carrying
  the chunk `timestampUs` metadata and the BigInt chunk-time readback
  (the sixteenth extern). Drivers: `std/tests/color_space_api.rho`,
  `image_resample_api.rho`, `image_tone_api.rho`, `dsp_filters_api.rho`,
  `audio_fx_api.rho`, `audio_blocks_api.rho` and `gfx_cpu_api.rho` (the
  exit-code suites whose JS oracles in `tools/std-tests-graphics2.test.mjs`
  and the media/gfx legs re-derive the recorded vectors byte for byte),
  `webcodecs_api.rho` extended over the recorded transcript (the
  timestamp arithmetic, the layout round trip, the YUV reads, the
  pipeline's cadence and flushes, the lifetime count 31/31); the doc
  examples of every new module compile and run. The deferred list —
  morphology past 3x3, dithering, anti-aliased rasterization, wide
  gamut and HDR, parallel tiles, skinning, voice management, glitch
  detection, worker pipelines with backpressure, camera and screen
  capture, audio alongside video, each with its reason — is on the
  site's std page, and the new modules' reference pages (audio/blocks,
  graphics/mesh) generate from their sources.
- **the seams' browser faces and the network layer (item 90, slices b–c)** —
  the standing seam's remaining faces, bottom up. The page shims: the
  browser's stdio (input through the page's input door, output to the
  console) and the playground's in-memory file system are shims of the same
  preview1 functions the CLI's shim serves, carried in `@play-rho/runtime`
  beside its text shim (`wasiFileRootImports` — one seeded directory, the
  prestat dance, the same span laws, the directory namespace staying unbound
  so a module its root cannot serve refuses by name) and re-exported through
  the playground's run path; `std/fs.canonicalPath` lands here — the root's
  resolved spelling a page root and a wasmtime preopen both answer. The OPFS
  shim: `opfsFileRootImports` backs the fs tier with the Origin-Private File
  System — the walk caches the bound directory's handles, files a run
  creates stay pending until the flush makes them real, an unlinked name is
  gone for the run and the flush removes the origin's copy, and the
  access-handle door's two spellings across the engines (the handle
  answering the call, or a promise of it — the walk is where that await
  fits) keep every run call synchronous. `sleep` and `std/net`: std/clock
  gains `sleep(ms)` — preview1's `poll_oneoff` with one relative monotonic
  subscription, the records composed over a scratch buffer the call owns,
  the floor law the host's wait serves (the call answers no earlier than
  its floor; negative and zero answer immediately) — and the wait is the
  `wasi-poll` tier, riding the `[host] wasi = "full"` setting alone (a
  build under a lower setting refuses the declaration, E0238 naming the
  raise) while a host that binds no `poll_oneoff` refuses the module at
  instantiate (`RhoPollUnavailable`, naming the wait, the tier and the
  cure — a browser page, which cannot block its thread at all, answers the
  refusal and points at the language's `await`); std/net's `Socket`
  implements `Reader`, `Writer` and `Closer` over the new `rho_net` group —
  four scalar functions (connect/send/recv/close, negated-errno refusals,
  the address crossing through the named span), no default binding (a
  socket is a live connection no host invents: a host that serves the
  group binds it — `rho run --extern rho_net=<module>`, an import object,
  a test's scripted peer — and a host that binds none refuses the module
  naming the group), reads staged through the socket's own 4 KiB block, the
  trait layer unchanged: `io.readLines`, `io.readLine`, `io.readAll` and
  `io.writeAll` program a socket exactly as they program a file. The
  acceptance holds: rho-written cat, wc and grep print byte-identical
  output in the page (the in-memory shim) as under Node, a page writes and
  reads a file through the OPFS shim with the flush persisting across a
  fresh walk, a page host binding no fs shim still refuses by name, the
  sleep refusal names `await`, and a socket's reader feeds `io.readLines` —
  pinned in the browser-contract suite's page-faces leg (real Chrome, the
  OPFS run in a real worker over loopback), the compiler's host-wasi and
  host-net suites, the runtime's shim suite, the CLI's poll leg, the
  clock/net std drivers, and the `clock/sleep-floor-and-named-refusal` and
  `net/socket-readline-and-named-refusal` claimcheck probes. Docs carry the
  law: spec/abi.md's host tiers and built-in groups, docs/capabilities.md's
  `net` and `wasi-poll` columns, the errors page's E0238 entry, and the
  capability page's clock row naming `wasi-poll` (the badge a browser
  playground shows).

- **compile-time evaluation, opt-in (`comptime`)** — `const NAME: T =
  comptime f(args);` evaluates a pure function at compile time and folds
  the result into the aggregate-constant family's lowering: a heap
  aggregate rides the static pool as one data segment, a scalar folds like
  the constant expressions, and a callee nothing else calls tree-shakes
  away (the comptime lookup tables cost no runtime build and no runtime
  code). The law, every refusal E0239 naming the offending function or
  site: the prefix wraps exactly one call and is the whole constant
  initializer; the callee is a function this compile holds the source of —
  an extern (a binary package's function has no source here to evaluate)
  refuses by name — and everything it reaches stays pure (no I/O, no
  clocks, no allocation side; the evaluator carries the pure data builtins
  — the Array constructors and accessors, the float math and
  classification instructions, the bit intrinsics, the checked arithmetic,
  the float bit reinterprets, the Option/Result data methods, the
  assertions — and refuses every other builtin by name); the evaluation
  runs under the build's budgets, `[build.comptime] max-steps /
  max-depth` in rho.toml (defaults 4,000,000 steps and 256 call frames,
  stated in the reference chapter), and exceeding one refuses naming the
  ceiling; determinism holds by construction — integer arithmetic wraps at
  the type's width (the constant-expression law's shared helper), float
  arithmetic runs in IEEE doubles (f32 rounds after every op, the wasm
  semantics), and every failure the runtime would trap on (a division by
  zero, an out-of-range index, a failed assert) refuses at compile time,
  so a sine table built in `comptime` equals the runtime-built one bit for
  bit. The carried surface: locals, the arithmetic and bitwise operators,
  calls by name (plain functions, methods, generic instances, operator
  impls), arrays, structs, tuples, enums,
  `if`/`match`/`while`/`for` (ranges and sequences), deferred
  declarations, and comptime arguments from the constant-expression
  family (literals, constants declared before it, the arithmetic over
  them); comptime constants evaluate in declaration order, so a callee
  reads only constants declared before its own. Std's range tables are
  the first users: std/regex's digit/word/space range tables and their
  complements build once at compile time (six comptime constants over the
  pure builders), and every escape read answers from the static segment
  instead of rebuilding an Array per backslash. Docs carry the law:
  spec/reference/modules.md's constants chapter grows the comptime family,
  the E0239 row lands in spec/internals/diagnostics.md, docs/errors.md and
  the site spec port (whose table heals its pre-existing E0238-row gap —
  movers named in this entry), the keyword joins the lexer, the formatter,
  the tree-sitter grammar (regenerated, with a lockstep drift guard), the
  syntax index (tests/syntax/comptime-constants.rho compiles and runs the
  construct) and `rho --explain`. The budgets ride EmitOptions.comptime,
  the manifest's `[build.comptime]` (profiles included), and the checker
  options — a program that writes no `comptime` never runs any of it (the
  drain is one queue-length check, the compile-speed pins unchanged).
- **const generics** — a type parameter may be a `const` of scalar type:
  `struct Mat[const R: i32, const C: i32]`, `fn eye[const R: i32,
  const C: i32]() -> Mat[R, C]`, `impl Mat[R, C] { fn transpose(self) ->
  Mat[C, R]; }`, and `[T; N]` (the type and the `[v; N]` repeat count) with
  `N` a parameter or a constant expression over one. The const families are
  the integer widths, `bool` and `char`; an argument is a constant
  expression — a literal of the family, a `const` item, a `const` parameter
  of the enclosing declaration, arithmetic over those — folded in exact
  integers and range-checked into the declared width (E0244 refuses the
  rest: a non-scalar parameter family, a non-constant or wrong-family or
  out-of-range argument, a constant division by zero, a method declaring
  its own const parameters). The written argument list maps onto the
  parameters in written order (a prefix, each slot judged by its
  parameter's kind), and a const argument is never inferred — an unpinned
  const parameter refuses at the call naming the spelling (E0207). Each
  distinct argument tuple instantiates its own copy under the
  monomorphizer's budget (the mangled key spells the values,
  `sumTo__4096`; two call sites with the same tuple share the one body — a
  `[f64; 4096]` sum stays a loop), and the instance body reads its const
  parameters as ordinary immutable locals. The dimensions law: nothing
  solves — `Mat[R, C]` with `Mat[C, K]` type-checks generically, and
  `Mat[3, 3]` with `Mat[2, 3]` refuses naming the conflict (`const
  parameter 'C' cannot be both 3 and 2`, E0207). Impl patterns fix const
  positions with folded constants and match by value under the
  most-specific law (`impl Tile[8]` beside `impl Tile[N]`); ext blocks take
  the parameter form whole. Across a binary package an instantiation
  reaches the consumer only through the list the package records — no
  const argument is inferable at the link. `spec/reference/generics.md`
  gains "Const generics"; the fixed-array grammar (types.md, its site twin)
  takes the constant-expression length.

- **source maps — the DevTools layer** — `rho build --sourcemap[=embedded|external]`
  (and the manifest's `[build] sourcemap` key, the flag overriding it)
  emits a Source Map v3 in the wasm debugging dialect the browsers'
  debuggers consume and appends the module's `sourceMappingURL` custom
  section pointing at it: `"external"` writes `<name>.wasm.map` beside the
  artifact (the section names that side file), `"embedded"` points the
  section at a `data:application/json;base64` URL carrying the whole map —
  one self-contained file, DevTools included. Code generation is unchanged:
  a build without the flag is byte-identical to the plain shape, and a
  build with one differs by the appended custom section alone — the map
  rides the emitter's own collection (the statement boundaries the
  lowering stamps under the option are zero-code marks the emitter answers
  by recording one mapping and emitting nothing), independent of `debug` —
  a release build with a map and a debug build with one are both legal, and
  the debug instruments compose. The map's dialect is V8's: one map per
  module, every mapping on generated line 0 (the `mappings` string carries
  no `;`), the generated column the mapping instruction's MODULE byte
  offset — the same number `Error.stack`'s `wasm-function[N]:0x…` frames
  and the debugger's `Location` spell — the original side the site's
  `file:line:column` resolved from the compile's composite coordinates
  against the file table, and `sourcesContent` embedding every source's
  text, so the Sources panel shows the `.rho` file without a fetch. The
  mapped sites: every instruction that carries a source span (the checked
  operations' trap calls, the user call and allocation sites, the division
  and overflow operators), every statement boundary, and each function's
  entry; a runtime helper's body carries no mappings. Two determinism pins
  hold the shape: two builds of one source answer byte-identical maps, and
  the map maps the `rho_trap` call site's module offset to the trapping
  line (the caller-frame offset is read off the engine's own
  `Error.stack`). The same offset→line table rides the release glue
  (the debug build keeps its fuller shadow-stack rendering): the generated
  surface embeds the compiled table and its trap path rethrows the
  runtime's `RhoError` — the trap record's kind words as the message,
  `stack` rewritten so every wasm frame that maps through the table names
  its `.rho` line:column (`at boom (src/main.rho:3:12)`), the frames that
  map nowhere staying as the engine spelled them — and the playground's
  release error panel reads the same table (both run paths, single file and
  project, compile with the embedded map). The map rides the build cache
  (the spelling is part of the hashed build options; a hit answers the
  stored map beside the bytes, an entry whose map the disk no longer holds
  is a miss), and the optional offline `wasm-opt` pass refuses the map by
  name — it rewrites the code section and every offset the map names. The
  bundler plugins carry the layer: `rhoPlugin` compiles with the map by
  default (the dev middleware serves `<module>.wasm.map` beside the
  content-addressed wasm asset, a build emits it into the assets
  directory), the esbuild and webpack twins write the side file beside the
  bundle's output; `sourcemap: false` on any of them compiles exactly the
  plain shape. `spec/abi.md` gains "Source maps (optional)"; the site
  guide's Debugging chapter shows both layers (the rho-native debugger
  stays primary — the map cannot show a rho value). Pins: the compiler
  suite's source-map describe (the byte-identical off build, the map's
  shape and site set, the engine-offset leg, the determinism pair, the
  no-sources build), the runtime suite's translation describe
  (`parseWasmSourceMap`, `translateWasmStack`, the compact table the glue
  embeds, the helper frames below every mapping, `RhoError`), the CLI
  suite's six build legs (external, embedded, the byte-identical off
  build, the cached rebuild, the wasm-opt refusal, the `--web` glue's
  translated stack), and the vite plugin's browser leg — a breakpoint set
  at a `.rho` line through the module's map pauses at the mapped offset in
  a real Chrome, and the release glue's `RhoError` stack names the `.rho`
  frames.

- **path aliases and `#[cfg(target(…))]`** (item 69) — the module binding's
  alias: `import "graphics/linalg/transform" as xf;` binds the module to a
  file-local alias under exactly the import laws — per-file name, reservation
  and collision checks, qualified use, go-to-definition and file-local
  rename — with whole modules only: an item the module exports is still used
  qualified through the alias, never imported into the file's own namespace.
  The alias is optional, and the plain form binds the path's last segment.
  The conditional-compilation grammar grows the target selection:
  `#[cfg(target(wasm))]`, `#[cfg(target(browser))]`, `#[cfg(target(node))]`
  and their `not` twins select by the target the manifest's new `[host]
  target = "…"` row names (`wasm`, the plain engine target, the default when
  the manifest names none), with the fallback law — a name whose every
  declaration carries a target selection keeps at least one arm under the
  build's target, or an unconditional fallback, or the build refuses by name
  (E0239, `target-arm-coverage`, naming the arms the source spells, the
  build's own target and the two fixes; feature cfgs keep the
  drop-to-nothing law std/atomic's shape stands on). A build whose manifest
  names a target records the decision — the `target-wasm`/`target-browser`/
  `target-node` build-policy names in the `rho_abi` section's capability
  list, the capability page's policy section documents them — so every host
  reading the module sees which arm built; the default records nothing and
  the build stays byte-identical to a manifest that names no target. The
  lockstep follows the grammar: the formatter (an aliased import riding an
  attribute prints as its own unit), the syntax index (the `cfg-target`
  program beside its inventory row), the LSP (the aliased import reads as a
  module binding for go-to-definition, rename and organize-imports, and the
  editor's analysis selects against the manifest's `[host].target`), the
  tree-sitter grammar (the attribute predicate's doubly-nested
  `not(target(…))` shape, highlights rows) and the VS Code keyword face; the
  linalg example project (examples/projects/linalg) aliases the three-deep
  `stage/linalg/transform` path and carries the target arms' dual shape, and
  tests/syntax pins the target law through the real pipeline. The
  claimcheck registry grows the aliastgt and cfgt probe families (11 probes:
  the three-deep alias, the plain form, a directory-module binding, the
  file-local alias, an aliased import riding a target arm, the four targets'
  arm selections, the fallback refusal and the fallback closure).
- **the ABI spec rewritten as the four layers, the numbering frozen**
  (item 125's slice 4, and the item leaves todo.md whole) — spec/abi.md
  opens with the layer map its chapters serve (Layer 0 the core calling
  convention, Layer 1 the section as the module's complete
  self-description, the versioning law, Layers 2/3 the core and the four
  link cases), and the freeze makes the abi-numbering call: the pair
  moves 1.2 → 1.3 — the link and core records (kinds 9 and 10) are the
  third addition, their writers the link landing put behind every
  `rho build --lib` module, and the law's letter (an addition bumps a
  minor and never refuses at run time; the build-time gate is the one
  place a minor refuses) names the writer's landing as the bump, exactly
  as 1.1 rode the panic-hook and variadic-exports records and 1.2 rode
  the VALUE alphabet's growth. The chapters write the landed law whole:
  the kinds table's 9/10 rows carry their payload laws (the doors keyed
  by signature content hash, the callee and segment lists the consumer's
  link prunes from, the type-registry rows; the core record's negotiation
  names), chapter 6 states the four link cases and the consumer's prune
  (the door verification, the one-binary-dependency window law, the
  `rho.link.<dep>` import row), chapter 7's export surface gains the
  doors class, chapter 9 carries the link path's mechanics (the pruned
  module, the link manifest, the run chain, `[link] separate`,
  `rho abi`), and chapter 10's conformance gains the link legs. The
  stale in-flight notes leave (the cross-module link, the `$`-prefixed
  exports, the no_core bootstrap); the genuinely open work keeps its
  note (the layouts record, the `by: handle` attribute and the shared
  type registry — the handle wave's; the post-release reading rules —
  awaiting the first release). spec/versions.md and
  spec/internals/abi.md re-state the pair (the retired pre-grammar
  counter's v1..v10 history leaves the tree), the runtime package's
  marker and the vite README's example re-stamp 1.3, and the
  esbuild/vite fixture declarations re-stamp through their own
  generators. Pins healed naming the mover: drop.test's four sha256
  re-captured (byte lengths unchanged — the minor is a u16 value, not a
  width), the conformance file's reader-identity asserts derive from the
  constants, and capabilities.test's and lib-build's minor pins carry
  the new narrative. Battery: compiler fast 5260 tests / 5247 pass / 0
  fail / 13 named wall-load skips; abi-conformance + libpack + versions
  + package-readmes 102/102; drop 23/23; the compiler's abi/dts/
  capabilities/features/builddefine/interop/lower-edges/overloads/
  host-wasi suites 184/184; cli dts-cache/lib-build/link/host-wasi
  32/32; esbuild 8/8, vite plugin/mode/package 35/35; std-tests-wasm
  3/3; claimcheck unfiltered GREEN=905 RED=0; the site's deterministic
  legs and the changelog browser leg green on the healed pins, and the
  site build renders the rewritten spec through the strict ABI renderer.

- **the link: a package ships its compiled module and another program
  links it through its doors** (item 125's slice 3, the binary-dependency
  half of item 52's phase 5) — a `rho build --lib` module records its link
  surface in the section's new kind-9 record: one `$name` door per host
  export (the plain `name` export the host calls, the `$name` door another
  rho module calls, the same function index under a name no rho identifier
  can spell), each keyed by a SIGNATURE CONTENT HASH — FNV-1a over the
  signature's structural spelling with the module-local runtime tag
  excluded, so two separately compiled modules that spell the same boundary
  signature compute the same hash — and the per-function callee and segment
  lists the consumer's link prunes from; the new kind-10 core record
  carries the rho.core registry names a host provisions a core instance
  against. A package lists the generic instantiations it offers under
  `[lib.instantiate]` in its rho.toml — each listed key compiles one
  instantiation into the module under its own `$name` door (the checker's
  mangled spelling, `dup[i32]` under `dup__i32`), a key that is not an
  instantiation spelling of the package refuses (E0241) and one whose
  signature leaves the door boundary set — the flat shared-heap kinds,
  scalars, string, Bytes and the scalar arrays, a fn value having no door
  spelling — refuses (E0242). The consumer links the binary dependency the
  loader's own law: a dependency root carrying `<name>.wasm` beside its
  `abi.json` and no sources binds a SURFACE synthesized from the
  dependency's own section (never a hand-spelled copy — the checker
  type-checks against what the dependency shipped), an unlisted generic
  call refuses naming the two fixes (E0239: depend on the package's
  sources, or ask its owner to list the instantiation), and the build
  PRUNES the linked module to the doors the program reaches — every
  unreached function's body becomes three bytes `unreachable` (no index
  remap, no instruction decoded), every unreferenced data segment drops
  whole, module and section rewritten together — and writes the link
  manifest beside the app's module. `rho run` chains the load: one core
  instance (the compiler's core-provider build), then every pruned
  dependency against it, the shared bump heap aimed above every module's
  static pool, then the app — the linked program's output is bit-identical
  to the all-source build's. `[link] separate = ["image"]` builds a SOURCE
  dependency with the lib shape and links the resulting module. The new
  `rho abi <file.wasm>` reads any rho module's self-description — the
  declarations (.d.ts), the abi.json and the capability list, the link
  doors printed for a linkable one. The boundary's flat-door check
  (`flatDoorValue`) sits beside the host boundary's table so the two
  crossing surfaces cannot drift; the split's checker successor keeps its
  ceiling with the seed's parsing half in its own fragment
  (checker/linkseed.ts).

- **the trait system: object upcasts and downcasts, `Self` in trait objects,
  default method bodies, supertraits** — a `dyn Shape` downcasts to its
  concrete type by `match` (`match s { c: Circle => ..., _ => ... }`: the
  arm's typed binding tests the box's concrete type and binds the payload
  statically; a type outside the trait's impls refuses at compile time —
  E0206, the box only ever holds an impl receiver — and the typed form on a
  non-`dyn` scrutinee refuses with the form named, E0204; the catch-all arm
  stays required, a typed arm never proves coverage) and upcasts along the
  supertrait chain (`d as dyn Super` re-boxes the payload under the
  (supertrait, concrete type) vtable — the box's +12 slot names the concrete
  type, the upcast compares it against the source trait's impls, every
  compare arm a slot-identity const the emitter's table compaction keeps
  and renumbers — so the fresh object dispatches and downcasts exactly like
  a directly boxed one; unrelated traits refuse, and an implicit
  dyn-to-dyn widening still refuses: the explicit form is the one that
  visibly allocates). A trait using `Self` only in the receiver position or
  as the result of a Self-free method (`fn wrap(self) -> Self`) keeps its
  object form — the vtable entry calls the impl method and boxes the answer
  into a fresh `dyn Trait` (the claim memoizes before the thunks build, the
  boxed-result thunk re-claims its own vtable) — while a `Self` parameter or
  a nested `Self` result (`Array[Self]`) keeps the trait out of `dyn`: the
  operator traits all declare `other: Self`, which is what keeps them
  static-only, stated. Trait methods carry default bodies: an impl that
  omits the method inherits it (the checker synthesizes the impl-side
  method from the trait's own signature and body — deep-cloned per impl,
  the checker's node-identity-keyed answers demand it — so the body checks
  exactly like a written impl method, `Self` the impl's target and
  `self.other()` resolving through the impl's own set, the inherited
  defaults included; overrides win, and the other defaults dispatch to
  them; defaults ride static dispatch, bound dispatch and the dyn vtable
  alike; a malformed default body answers with one diagnostic, the trait's
  remaining members parse on). Supertraits: `trait Shape: Show` — an impl
  of Shape requires an impl of Show for the same type (drained after every
  impl registers, so the file's impl order never turns a later impl into a
  false refusal; a generic template wants the matching template; a cycle
  refuses at the declaration), and a `dyn Shape` upcasts to `dyn Show`.
  Each law carries its tests/syntax fixture (the downcast match extends
  dyn-trait.rho; trait-super.rho and trait-defaults.rho join — the
  fmt-flavored default `toStr` renders through the impl's spec in the test
  tree), its refusals, and its LSP hover (the downcast binding, the
  supertrait name, the default's resolved signature); the spec's trait
  chapters carry the law (generics.md's dyn chapter rewritten — the
  downcast and upcast rows replacing the two unsupported lists — beside
  the new Supertraits and Default method bodies sections and the site
  port's twin). The `.d.ts` of an exported `dyn` parameter stays outside
  the boundary table: a trait object crosses no host boundary in 0.1 (the
  export refusal names the supported types), the law the ABI chapter
  states.
- **threads phases 2.5–4: the futex patterns as a documented library, the
  browser worker pool, the region knob, the per-worker trap record, and
  the phase-4 probe that closes the worker-heap question**
  (todo item 102; phase 4's per-worker heaps do not land — the probe's
  numbers closed the item: the allocation-shaped workload (a decimal
  digit string per element, the object-per-element map a worker body
  cannot run) spells allocation-free bit-exactly, the encoded spelling
  is 1.688x faster than the natural one on one thread, the pooled
  encoded lane wins 0.906x at four workers at the phase-2 crossover's
  winning kernel point and 1.86x end to end, and the tax the numbers
  name is region traffic no heap partition removes — see
  `lab/results/threads4-heaps.json` and the lab note's phase-4
  section). std/atomic grows the pattern library
  over the existing poll/notify primitives: `handoffI32`/`handoffI64`
  (store first, then notify, answering the wake count — the publish half
  of every wait/notify exchange), `waitPastI32`/`waitPastI64` (the
  generation counter's wait: park past the value the blocking decision
  read, answer the fresh one — parking on a fresh load is the
  lost-wake/deadlock bug), and the reusable sense-reversing barrier
  `barrierInit(base, parties)` + `barrierWait(base, sense) -> fresh` —
  the caller carries each round's answered sense back in, which is what
  makes the barrier reusable (an arrival counts for exactly the round
  its caller is passing through, so a fast party's next-round arrival
  can never be absorbed by the previous round's reset). The two-worker
  proofs pin each pattern deterministic across three rounds through the
  real pool: the handoff's woken + fast-path totals exactly one per
  exchange with both tokens exact; the generation handshake answers
  every round exactly once per worker; the barrier's three rounds hold a
  data dependence that makes an early release visible (r1 = 2, r2 = 40,
  r3 = 8000). The browser embedding lands: `@play-rho/runtime` grows
  `spawnRhoWorkerPool` (the `--workers` law in browser vocabulary — N in
  1..64 over one compiled module and one shared `WebAssembly.Memory`,
  the limits read from the import section by the compiler host's walk's
  twin, refusals carrying the CLI's texts, a Blob-inline worker whose
  import table is rho.memory plus the WASI trio, and a module importing
  anything else refusing by name since a JS function cannot cross
  postMessage) and `readSharedMemoryImport`; the playground gains a
  threads toggle (compiles the threads build, spawns the pool, runs main
  against the pool's memory through `instantiateRho`'s new
  `opts.memory` — a host may hand ITS shared memory instead of letting
  the loader create one — and terminates the pool on every exit path;
  the page needs cross-origin isolation, which the local preview sends
  and GitHub Pages cannot, and the toggle states that law where it
  holds), with the site's browser suite running the workers-add proof
  on the page and reading `counter=2000` exactly; and the vite plugin
  grows `workers` (the same law at the bundler: the same refusals, the
  glue binding `rho.memory` itself from the import's own baked limits
  with a host-provided memory winning and the instance's memory exposed
  as `module.memory`, the pool spawned before any export runs, `main()`
  wrapped to join after a successful run and terminate on a failed one,
  the declarations spelling `main(): Promise<...>`, SSR environments
  loading without the pool) with a Chrome E2E over the threads fixture.
  `[build] shared-region-bytes` spells the shared region's size (the
  compiler API's `EmitOptions.sharedRegionBytes`; an 8-aligned integer
  of at least 16 bytes, reserved as static data so the memory auto-fits,
  refused without the threads feature, byte-identical when unspelled) —
  pinned by the emit report's heapStart delta, the refusals, and a pool
  proof whose cells live past 4096. A worker that traps now reads its
  own record at trap time and posts it with the verdict, and
  `rho run --workers` renders the per-worker failure located like
  main's traps (`worker 1: integer division fault (divisor 0) at
  tests/threads/worker-trap.rho:27:5` — the per-worker COPY of the
  record stays undone: the worker-side read gives the diagnosis
  everything it needs without moving a fixed emitter constant). One
  shared-memory law fell out of the sharing: every TextDecoder site
  over the module's linear memory (the compiler host's WASI shim, the
  runtime's, the playground's fs shim and panic renderer) copies a span
  before decoding when the buffer is shared — `decode` refuses a
  shared-buffer view by its own law, and plain memories keep the
  zero-copy subarrays. The pool gains `ready` (the blob-fetch law the
  vite plugin's browser E2E exposed: a worker's bootstrap — the Blob
  URL's script fetch — is the main thread's own task, so a page-thread
  main that spins on worker-produced flags right after the spawn
  starves it forever; each worker now posts a readiness message after
  its instantiation, `pool.ready` settles when all are up and rejects
  with the named failure when one cannot start, and the generated
  `main()` awaits it before its first call — the playground's
  worker-thread main has no such starvation, and awaiting there is
  harmless). Docs: lab/notes/threads.md carries the landed phases, the
  phase-4 probe's numbers and their verdict, spec/internals/memory.md
  the region's paragraph and the knob, spec/abi.md the glue's binding
  and the plugin's option, docs/engine-matrix.md the threads row's
  browser answer with the floors named.

- **fixed arrays index by a runtime expression and print through Show** —
  `a[i]` on a `[T; N]` compiles for any integer expression, the
  length static so the check is one compare against `N` and an out-of-range
  value traps (the kind-1 index-out-of-bounds record naming the index and
  the length); the lowering picks the shape the receiver can carry — a
  group binding of at most 16 elements (`FIX_INDEX_SWITCH_MAX`) dispatches
  member-wise through the IR switch over the index (the fallback arm the
  trap, zero allocation), a heap-object field path (a fixed-array field of
  a heap struct, at any depth, at any length) reads and writes through the
  new `rho_fix_getg`/`rho_fix_setg` helper family — object, offset, index,
  length, stride — with the compare-and-trap inside the helper (the stride
  an explicit argument: a `.field` step below the index narrows the
  addressed slot while the stride stays the element's own fact; a literal
  step above a runtime one folds into a flat index exactly), and a longer
  local group refuses with a pointed E0215 naming `for v in arr`, the
  heap-object route and `arr.toArray()` — while an out-of-range LITERAL
  stays the compile-time E0215 (a literal the compiler can already judge
  never reaches a runtime trap). Writes take the same shapes, compound
  assignment included, the value side evaluated once before either. `for v
  in arr` (and `for i, v`) no longer unrolls at the lowering step: the loop
  is ONE real body indexing by a cursor — a short array (up to the dispatch
  budget) rides the group temp with zero allocations, a longer one
  snapshots its elements once into a heap buffer released at the loop's
  end (`[f64; 4096]` sums in one loop body where the old lowering expanded
  4,096 copies), and break/continue/labeled jumps ride the real loop's
  machinery; the unroll pass's budget may still unroll a body it qualifies,
  and the fixed-array read shapes (a switch, a helper call) are not flat
  bodies, so a loop that reads its elements stays one body. Show is
  synthesized for fixed arrays — the `[a, b, c]` printer, elements joined
  by `, `, nested arrays and value-struct elements printing their own forms
  inside — and therefore structs holding them; `println([1, 2, 3])` prints
  and `.show()` rides the synthesized impl like any method call (heap
  elements stay refused, so the printer's recursion terminates). Pins: the
  compiler suite's fixed-arrays describe grows the runtime-index and Show
  set (dispatch read and trap record, computed write, heap-field path at
  any length, the nested flat fold and composed read, member steps above a
  runtime index, the 4096 loop, the short zero-allocation loop, the Show
  prints, the jump laws); the claimcheck probe
  `fixarr/runtime-index-and-show` runs the whole surface through the real
  pipeline; spec/reference/types.md's fixed-array chapter, the builtins
  page, the diagnostics registry and the site spec port carry the law.

- **the numeric and optimization-level levers** (item 100) — `std/math`
  grows the exact-op family: `fma(a, b, c)` (software, correctly rounded,
  portable — a 106-bit limb product and the addend aligned onto one exact
  frame, every corner from signed zeros through overflow to full
  cancellation decided on the true value), `divRound` and `sqrtRound` and
  the `toI64Round`/`toI32Round` conversions under the new
  `RoundMode` enum (`NearEven`, `NearAway`, `Zero`, `Floor`, `Ceil` — the
  rounding-mode family lifted out of `decimal`; `NearEven` on the quotient
  is the language's own `/`). The family is pinned bit-for-bit against
  exact BigInt references (523 fma points, 213 division pairs x 5 modes
  plus the hardware row, 169 sqrt points x 5 modes, the conversions with
  `Zero` on the cast's bits). `--opt none|size|speed` gives the pipeline
  defined semantics (`spec/internals/pipeline.md`): `speed` is today's
  release byte for byte, `size` stands the growth passes down and halves
  the inline budgets, `none` keeps only the semantically required shape
  for debugging the compiler — a program's result is identical at every
  level, held on a fourteen-program corpus leg. `rho bench` records
  time-to-first-result: a per-file `startup` table (engine named,
  `instantiate_ms` and `first_call_ms`) in the `--json` record and a
  start-up line under each file's kernel lines.

- **`dynamic`, JavaScript values without a declaration** (item 132's
  landed slice) — the bare `dynamic` type name resolves in any signature
  with no declaration written: a JavaScript value crosses the boundary as
  the `[RC header][namespace][id]` record the extern handles ride (rho_abi
  1.9, wire code 24, taken from the record grammar's reserved range — the
  addition over the async face's 1.8),
  materialized through the same object table and released through the same
  `rho.js_release` law, and the module drives it through the synthesized
  `rho_extern_js` doors — `get`, `has`, `index`, `set.<V>`, `call.<tok>`
  (one import per value shape), the JSON form's `json`, and the `for`
  walk's `iter`/`next`/`doneOf` — implemented by the generated web glue's
  own bridge (never a user binding; the declarations name no host group and
  spell the type `unknown`). The slice's cheaper answer is recorded first:
  `lab/results/jsonvalue-boundary.json` states what the `JsonValue`
  boundary answers (flat homogeneous documents through the element-walking
  kinds, any document through text + `json.parse`) and what only a dynamic
  answers (identity, behavior, non-JSON values, live iteration, the result
  side). `Show` prints the JSON form: the `json()` door answers
  `JSON.stringify`'s own face — a value stringify declines (a function, a
  symbol, a top-level `undefined`) spells its bounded `(<typeof>)` form,
  one it refuses (a cycle, a BigInt) raises the host's own `TypeError`
  uncaptured — and the synthesized `Show` impl prints exactly that string,
  the print gates and a written `.show()` alike. A `for` over a dynamic
  streams the host iterable through the iterator protocol's own doors: the
  loop binds the iterator once, pulls one `{ value, done }` wrapper per
  step, ends on its done flag, and the loop variable is the yielded
  element held opaque — no index binding, no destructure, no zip form
  beside it. The leaf read is open now — the fallible cast `d as? T` to a
  boundary leaf converts through the `dynamic.as.<T>` door (the next
  bullet), and every other cast spelling refuses with the surface
  voice — and the checker
  holds the surface: clone refuses with the
  capability law (E0253), composites refuse with the member law (E0228),
  non-boundary set values with the boundary voice (E0202). The section
  records the `dynamic` build policy; a module that never writes the type
  compiles byte-identical. The boundary fuzz's dynamic battery rides the
  kind's type tests (any value materializes, identity intact, no trap,
  200 seeds; the walk's opaque elements and the JSON form's edges pinned
  beside) and the recorded-host web legs answer the nested read, the
  method call, the array iteration and the printed form, each ending at
  the zero-live pin; the 2026-12-24 security-review extension names the
  kind (F11: the leaf-conversion door cut, not shipped broken; F12: the
  export-result shell drop fixed).

- **the fuzz harness gains three families for the surfaces the earlier
  campaigns left blind** — `routes` lays whole package trees on disk and
  drives the manifest pipeline the way `rho build` does: `[package]`
  source roots at every law's edge (the valid spellings beside a missing
  root, a root naming a file, absolute and climbing spellings, empty and
  non-string values), `[dependencies]` tables at theirs (path deps
  inside the project and every refusing shape; the route/package and npm
  spellings with the install laid out; the uninstalled registry dep; two
  routes at one npm package with conflicting ranges; two spellings whose
  routes collide; `std` as false / true / a path / an empty table; the
  mixed and unknown-key tables; invalid dep names; a duplicate TOML key;
  a dependency whose own manifest carries a bad source root), and the
  undeclared-route probes — the oracle pins the refusal's law by name at
  the stage that owns it (load or walk), the scope table's exact route
  names, and a compile through the answered scopes whose every loaded
  module a declared route accounts for. `fmtgen` takes fresh grammar
  draws and inserts comments at the placements the generators never
  produce — first line, last line, trailing after code, doc runs above
  items, standalone and nested block comments, and a block comment
  wedged between the tokens of a `} else {` line — pinning the parse
  survival of whole-line insertions beside the formatter's structural
  contract. `smap` compiles with `build.sourcemap` and holds the map's
  laws: v3, one mappings line, decoded segments ascending by module byte
  offset inside the emitted wasm, every source a loaded file with its
  text embedded verbatim, each mapping's line/column resolving inside
  its own file's text and to the file the composite base search answers,
  the embedded spelling's section decoding to the same document, two
  builds byte-identical, and — over projects every user file of which
  keeps a statement — the map's file set equal to the compiled unit set.
  Each family rides the harness's reproducibility pins. The routes
  family's probes also wrote the default-source-root boundary down where
  it lives now: the spelled key's filesystem refusal stays at the load,
  the manifest-only project (features and dependencies around bare files
  beside rho.toml) keeps loading with the default `src` unvalidated, and
  the source-roots and authoring-grammar suites pin both sides.

### Changed

- **the std's remaining free-function surfaces read as impl methods** —
  the dogfood law the ordered map and the bitset established (the
  wrapper-free spelling is the only spelling for a type's own
  operations) reaches the rest of the library's method-shaped surfaces,
  the free functions that take the type's own instance as their first
  parameter moving into inherent impl blocks beside their types: json's
  `Json` (the getters and shape tests, `get`/`getOr`/`atOr` and the
  other key reads, `equal`/`depth`, `serialize`/`serializeText`, and
  `JErr`'s `errMsg`/`errPos`), toml's `TomlValue` (the accessors and
  key lookups, `getPath`, `equal`, `format`/`formatDoc`, `toTree`, and
  the generic `decode[T]` through the method's own type-argument list,
  plus `ParseErr`'s `errMsg`/`errLine`/`errCol`), regex's `Regex`
  (`isMatch`/`find`/`findAll`/`split`/`replaceFirst`/`replaceAll`) and
  `Match` (`group`/`groupCount`), random's `Xo` (the seven draws plus
  `shuffle`, whose element type rides the method's own `[T]` list — the
  old "a method cannot carry its own type parameter" note is void since
  the generic-method landing), bench's `BenchResult`
  (`nsPerOpMin`/`nsPerOpMedian`/`summarize`), log's `Level`
  (`levelRank`/`levelName` become `rank()`/`name()` — the receiver
  qualifies, the type prefix leaves), the utf8 feed (`push`/`finish`),
  and std/test's two generic checks: `eq`/`eqShow` are `impl Suite`
  methods now, the documented free-function accommodation (the failure
  line's interpolated composite could not ride a `mut self` argument)
  reading the law's own shape since the RC cure, the two rebinding
  driver sites becoming plain statement calls. Each unit's module
  header states the census: what became methods, and what stays free
  and why — the constructors (`json.obj`/`member`, `toml.parse`/
  `parseAs`/`encode`/`fromTree`, `regex.compile`, `random.new`/
  `restore`/`xoshiro256new`/`splitmix64`, `bench.bench`/`benchBatches`,
  `log.levelOf`/`levelParse`, `text.utf8FeedNew`, `test.suite`/
  `ulpDiff64`/`approxF64`) take no instance of the type they build, the
  byte helpers' receiver is the builtin `Bytes` a unit stores but does
  not own, and the regex Pike VM's internal walkers stay private/free
  exactly as they were. Every caller migrates — the std drivers and
  doc fences, the examples and their pins, the demo and showcase trees,
  the rho-libs, the claims probes and the LSP exemplars — with the
  printed lines byte-identical everywhere (the output-identity law),
  and the toml claims table learns the five accessor pins the std test
  gained so the registry copy and the driver answer together.
- **the tree writes the bare constructors** — every replaceable qualified
  `Option.Some`/`Option.None`/`Result.Ok`/`Result.Err` across std, the
  rho-libs, the compiler's and the tools' rho fixtures, the language
  server's hover/completion text, the CLI's fixtures, the playground
  snippets, tests and golden output, the README's fences and the
  generated site copy now spells the bare form; qualification remains
  only where it is load-bearing (explicit type arguments, shadowing
  names, constructor-value positions, ctor chains under further dots).
  Hover signatures for the built-in variants present the bare
  constructor, and the language server's enum-qualifier completions
  detail the bare spellings.

- **the LSP's worker universe lives across its jobs and every analysis
  state is cut to the query surface** — the worker dispatch re-cloned
  the whole project file universe per attempt (the initial post and
  every `need` round), and the ok answer carried the full
  checker tables plus a second copy of every imported diagnostic
  group's source. The universe now lives in the worker thread for its
  life: the server keeps a mirror of what the thread holds, revalidates
  the live set per dispatch (every path an open document's last check
  served, through the overlay and the mtime-keyed read cache — the
  same walk the memo gate runs), and posts only the delta — moved
  buffers, moved disk files, need-round fills, and the paths no open
  document serves anymore. The freshness law is unchanged: text
  reaches the worker only through a read the server validated at post
  time, and a fresh thread repopulates through the existing need loop.
  The analysis job's returned state keeps exactly the tables the
  editor queries read (name-keyed and node-keyed resolutions, flow,
  context) and drops the lowering-only tables in inline and worker
  mode alike. Over a 31-file root importing five std units the
  per-keystroke outbound clone falls 919 KiB -> 3 KiB (a cold thread's
  one-time first dispatch posts the whole live set once), the inbound
  answer sheds its generator tables, and the full round's wall moves
  to 1.005x the old (median paired ratio; the analysis dominates) —
  the record `lab/results/lsp-worker-universe.json`.

- **the references walk's candidate memo retains the rows the walks
  read, not the whole check** — the reverse walk (references, rename,
  call hierarchy's disk documents) memoized each candidate importer's
  full `ProjectCheck`: the composite source string, the root file's
  second unshifted parse, and every checker table. The memo now
  retains the module list (paths, bases, sources, per-file ASTs) and
  the merged program's query-surface tables; cap and validity laws
  unchanged. A references walk over eight importers whose checks load
  the 31-file std closure holds the memo at 0.82x its old mass (50.9
  -> 41.7 MB, ten entries — the mass that left is, per entry, roughly
  the closure's own text; the AST and node-keyed tables remain because
  the walk's occurrence resolution genuinely reads them — the record
  `lab/results/lsp-candidatecheck.json`).

- **a revived worker state shares its served text with the session** —
  each document state arrived over the thread boundary carrying its
  own clone of every served file's text, so K open documents of one
  project held K equal copies of the closure's sources. Revival routes
  each module's source through a session intern table keyed by path
  (and the document's own text through the live layer's string), so a
  path's text is retained once. Six open documents retain 102.5 ->
  97.2 MiB (the closure's ~0.9 MB of text held once instead of six
  times, plus the slimming above); the graphs themselves stay per
  root by construction — the merged program is the root's own items
  plus its import closure, and every query answers from that program —
  so the store's comment states the boundary: what shares soundly is
  the parse supply per thread, the served text per session, the
  query-surface tables per state (the record
  `lab/results/lsp-documents.json`).

- **std/bits carries the reader its writer always mirrored, and both
  surfaces move onto impl methods** — the writer's free puts retire into
  `impl BitW`: `put`/`put64` write in the writer's own order (the mask
  law and the one-bit-at-a-time equivalence unchanged), `tell`/`spill`
  read the accounting, `flush` pads the final partial byte on the order's
  pad side; the receiver roots in a `let mut` binding and one home per
  operation (the stdalias law the deque stateful surface set). The new
  `BitR` gives reads the same object shape, mirroring the writer's
  register law (pending bits, whole-byte fill): built by
  `readerMSB`/`readerLSB` — with `At` twins taking the free reader's
  cursor spelling for mid-buffer starts, a negative start clamping to
  bit 0 — advanced in place by `read`/`read64` (0..=32 / 0..=64, masked,
  n = 0 reads 0, a 32-bit read the full two's-complement pattern),
  `align` skipping to the byte edge, `tell`/`remaining` the cursor
  laws; every failed read leaves the cursor untouched and names it
  ("exhausted" or "bit width out of range" at the cursor the read was
  asked at), and `read(n)` of what `put(n)` wrote returns the same
  value. The former free reader spellings (`readBitsMSB`/`readBitsLSB`/
  `readBits64MSB`/`readBits64LSB`) and free puts retire in the same
  minor. The DEFLATE codec keeps its private register loops, each site
  naming the measured reason: the fold onto the public objects was
  built, run and measured — the decoder's puff walk reads one bit per
  step and the public read's call boundary and Result cost it 3.7x
  decompression (median 316.5 -> 1156.4 ms over 60 decompressions of
  the 60,005-byte prose fixture, 24 interleaved pairs, the calibration
  kernel flat), the encoder's one-to-three narrow puts per symbol
  1.14x compression — so `BitR`/`BitW` stay inflate-private with the
  numbers beside them (the record
  `lab/results/inflate-bitreader.json`). The seeded grids (520 reads
  per order against the JS BitReader, 520 write/read round trips
  against the JS BitWriter) and the boundary driver ride the new
  spellings, empty input and the max-width splits included.

### Fixed

- **`bigint.divmodBig` answers a zero-magnitude divisor with
  `(zero, zero)` instead of a nonsense division** — the module header's
  no-traps law promises every out-of-domain argument a documented
  result, but the long-division entry carried a `b` nonzero precondition
  instead of one, and its actual out-of-domain behavior was the absurd
  `(a, a)`: the quotient equal to the dividend, the remainder right
  behind it, both violating the `0 <= r < b` law the entry states. The
  guard answers `divmodSmall`'s documented out-of-domain result, the doc
  comment states the law, and the std/bigint driver pins it beside the
  function's first direct pins at all (the q·b+r division law over a
  2^64-boundary magnitude, the exact, zero-quotient and by-one shapes,
  and `bitLen`'s bit counts) — every internal caller (fmt, parse,
  json's bignum) divides by nonzero magnitudes, so no existing printed
  line moves.
- **The examples tree lints clean: 47 findings cured at the source** —
  `rho lint examples` exits 0 again, zero findings over its 132 files
  (it stood at 47 across 18: 30 W0207 missing-doc, 10 W0211
  redundant-widening-cast, 4 W0212 manual-unwrap-or, 3 W0209
  manual-index-loop). Every pub item the examples ship now carries its
  `///` paragraph — the threads tier's three `workerMain` arms, the
  host-face projects' whole pub surface, dyn-walk's four dual-target
  export pairs; the two-arm unwrap matches spell `unwrapOr`
  (04-collections' Map lookups, 88-cleanup's result fold,
  parse-results' digit read in the entry and its suite); the
  redundant widening casts and the one identity cast are gone
  (12-casts-and-bytes teaches the widening law the language's own
  way, `5i32 == 5i64`, the value kept where it flows); and the manual
  index loops pace with `for i in 0..xs.len()` (93-toml-config's
  zones and valves, 95-device-session's chunk cuts). Every example's
  printed lines are unchanged — `rho test tests/examples` passes
  byte-identical — and the pins' replications follow the cured
  spellings. Examples carry no lint-keeps.toml and none was added:
  every cure is in the source.
- **A generic `mut self` method whose failure line interpolates a composite
  value compiles** — the RC balance refused the shape (E0900, `unbalanced
  RC: slot '$t1.fnTail' has unresolved ownership at function exit`), the
  limitation std/test's `eq`/`eqShow` accommodations document: the checker
  materializes the interpolated value's Show printer, its match-tail body
  splices into the method as an early-return region, and every live path
  out of the region leaves through `leaveBlock` while the dispatch's dead
  fallback is `unreachable`, so no branch merge ever ran before the
  continuation. The region's landing state is now the merge of its
  `leaveBlock` exits folded with the fall-through (the balance verifier and
  the inserter both read the continuation from that merge), so the
  deterministic-RC law holds on the shape — every strong count taken drops
  on every exit path, the leak counter reads zero through the real runner —
  and the false refusal lifts. The compiler suite's rc-inline-region file
  pins the minimized seed red before the cure and green after, the
  two-module spelling of the documented probe, the byte-exact failure line,
  and the fifty-iteration loop plus the bool-returning sibling ending at
  zero live objects.

- **One stale call site in the std-docs numeric suite returns to the
  printer's form** — the dogimpl migration's call-site rewrite left
  `numeric.test.rho`'s `decimal.Dec.fmtParts` check hand-wrapped across
  five lines where the printer's own width law (100 columns; the call is
  95) spells one line, so the doc-examples suite's formatter-clean pin
  went red on the base. The file is formatted back (fmt∘fmt idempotent),
  and the suite's own character-exact run pins that the rewrite carried
  no behavior.

- **The LSP's worker run table stops holding every need round's entry
  for the session's whole life** — a worker `need` round moved the run
  to a new seq and re-registered it without dropping the old entry,
  though no worker message can ever answer the old seq again: one
  handle per need round (carrying the dispatch text, the universe
  seeds and the promise) stayed in `workerJobs` until shutdown, and
  every first dispatch of a document takes a need round, so an
  open-edit-close session accrued entries without bound — a
  50-document probe climbing ~1.98 MB of js heap per open-edit-close
  cycle with every document closed, the heap snapshot's retainer walk
  naming the table. The cure is the delete the other exits already do:
  the superseded seq drops the moment the run moves on, and a settled
  analysis leaves the table empty (the pin drives open-change-change
  through a real need round and asserts zero entries after every
  settle; the interleaved A/B's publishes stay identical leg to leg —
  the record `lab/results/lsp-workerjobs.json`). Beside it the per-uri
  generation counter dies with the document's close: its only readers
  are the in-flight publish guards, and against a missing entry every
  guard suppresses, so a closed document's straggler dispatch cannot
  publish and a thousands-of-files session no longer holds one entry
  per uri ever dispatched.
- **The esbuild plugin parses each compile's source map once** — the
  glue offset table called `parseWasmSourceMap` twice per module (once
  for `sources`, again for `frames`), two full JSON parses of the same
  map per compile; the parsed map is now read twice instead, the
  generated glue bytes identical (the plugin's fast suite pins them).
- **`rho build` answers the shared region's orphan build shape with the
  E0256 diagnostic instead of a raw stack** — the manifest loader accepts
  `[build].shared-region-bytes` without the `threads` tier on purpose (a
  profile may layer the feature in), but the pairing was judged only at
  emit time, by a thrown internal error no CLI layer caught: the build
  command died printing a JavaScript stack, with no diagnostic, no
  positioned output and a nonzero exit by accident. The pairing is now
  the compile's own contract at the check stage in both drivers (the
  single-file path and the project driver), refusing with the build
  feature gates' new E0256 (`shared-region-contract`) whose message names
  the cure — add `"threads"` to the build's features list, or drop the
  key — and pointing at the module like every other gate; the emitter's
  refusal stays as the direct-API backstop, and the value-shape backstop
  (an unaligned or tiny region byte count) keeps its throw because no
  host path can reach it (the manifest loader refuses those itself). The
  registry, the spec's diagnostics page and the site's spec page carry
  the new code; the code census's repro pins it, and the build-gates
  suite pins the orphan, the paired build and the project path.
- **A panic-unwind build's boundary wrapper carries the wrapped runtime
  body's result type** — the wrapper a `panic = "unwind"` build puts
  around the plumbing exports (`rho_drop`, the boundary allocators, the
  table doors, `rho_abi_reset`, `rho_gc_collect`) typed its outermost
  block and its handler region void, but a fixed runtime body ends with
  its result ON the stack (no trailing `return`, unlike a lowered rho
  body), so the normal-completion branch handed the value to a block
  whose end expected none: every wrapped body that answers a value
  failed wasm validation at instantiate. `rho build` with
  `cycle-collector = true` (or `heap-reset = true`, or the ABI boundary
  allocators) beside `panic = "unwind"` produced a module no engine
  accepted — `Compiling function "rho_gc_collect" failed: expected 0
  elements on the stack for fallthru, found 1`. The wrapper now types
  those blocks with the body's result valtype straight off the runtime
  defs table; a void body keeps the bytes it always had (the abort
  build's output is unchanged — the wrapper runs in an unwind build
  only), and a future multi-result wrapped body has no spelling and
  fails loudly at emit instead of shipping invalid bytes. The
  cycle-collector suite pins the collector's and the reset's own laws
  through an unwind build (the exact counts the abort builds answer,
  instantiation included).
- **The unwind boundary wrapper's scratch slots sit after the wrapped
  body's parameters** — the wrapper counted its six record slots from
  the body's declared locals alone, but wasm numbers the parameters
  ahead of the declaration, so a parametered body's landing window slid
  up over the body's own locals: `rho_abi_table_insert` (six i32
  parameters, a declared run with an i64 inside it) emitted a module no
  engine accepted — `rho build` with `panic = "unwind"` beside any
  export signature carrying a `Map` or a `Set` failed validation at
  instantiate. Bodies whose miscomputed window happened to land on i32
  slots only were silently wrong the other way — the landing clobbered
  the body's parameters and read the record back from the same wrong
  slots, so the record survived by accident while the parameters lay
  clobbered under it. The wrapper now takes the parameter count
  off the defs row beside the result valtypes, and the pins hold the
  cured wrapper at all three faces: the Map/Set boundary instantiates
  under unwind and the table doors drive, a trap raised inside a
  wrapped door lands its record exact at the boundary's landing (the
  invalid-span kind 13 with its index and bound words, the allocator's
  out-of-memory kind 2 with the length readable — the plumbing leaves a
  pending record alone, a clean export entry clears it), and the
  boundary drop frees exactly the host-held allocation.
- **A write through an immutable slice view keeps the mutability law's
  own refusal** — an element write, compound write or `setUnchecked`
  through a view binding declared `let` refuses with the index-write
  and mut-call diagnostics naming the view binding and its `let mut`
  fix, the owner's mutability never lending the view one; the pin holds
  the refusals beside the legal shape (a `let mut` view over an
  immutable owner writes through and leaks nothing).
- **The `[package].source` root answers its filesystem law at the
  manifest load** — a source root that names a file, or names nothing,
  now refuses where every consumer reads rho.toml, with the same
  pointed discipline as the absolute-path and `..`-climb refusals: the
  message names the manifest and the key and states the directory law.
  The misfires this closes: `source = "main.rho"` compiled nothing yet
  `rho pack` staged the file as the source tree, and
  `source = "nosuch"` let `rho sync` materialize a projection whose
  `files` named a directory that is not there — both exiting 0. The
  pack staging's own source-root check remains the backstop for the
  default root's absence (a manifest with no `source` key and no `src/`
  tree still serves `rho test`'s files and refuses at the staging,
  whose check is pinned now), and the empty spelling's refusal — the
  one that names the default in its cure — is pinned beside its
  siblings at both the shared grammar and the CLI.

- **The dependency walk's identity is the canonical realpath, and a
  symlink or a self-named package can no longer walk past the cycle
  guard** — the guard compared lexical spellings, and every path edge
  points strictly down the tree as spelled, so two shapes reached the
  walk and never the guard: a symlinked path dependency whose target
  lies back up the tree (`geom = "vendor/loop"`, `vendor/loop` pointing
  at the project root) descended one nested spelling per level until
  the kernel's symlink limit answered "does not exist" at a
  32-deep path, and an npm package that depends on its own name resolved the
  nearest `node_modules/<name>` walking up — itself — which the guard
  did catch but no test pinned. The walk now keys its visiting and seen
  sets on the canonical realpath: one directory on disk is one scope,
  answered once, however many names or spellings reach it, and any
  dependency whose canonical root lies on the current path is the
  `circular dependency` error naming the chain (`circular dependency:
  . -> vendor/loop`). A path dependency through a symlink to a plain
  directory still answers as one plain scope and compiles; the false
  "cannot cycle by construction" claims in the manifest comments now
  state the real law (the spelling points edges down; the guard guards
  by identity). Pinned in the CLI's dependency suite: the npm
  self-dependency's circular error, the symlink self-cycle's circular
  error, and two routes through two spellings of one directory
  answering one scope.

- **A vendored target whose rho.toml spells the `[package]` header
  quoted publishes under its authored name** — the publication
  projection's narrow scan compared the raw header text, while the full
  manifest parser accepts a quoted key wherever a bare key stands, so
  `["package"]` read as the `[package]` table where the build runs but
  as no table at all where the projection staged the npm name, and the
  published identity silently fell back to the route. The scan now
  reads a quoted header key as one basic string — the same grammar the
  parser applies — so both readers answer one identity; the
  literal-quoted `'...'` key spelling the parser refuses stays
  unwrapped (broken TOML answers the route fallback there, exactly
  where the full loader refuses the manifest). Pinned beside the
  vendored-name test in the resolver suite, both spellings.

- **The parsed-module supply's trust law is pinned at both faces** —
  the loader validates a supplied entry against the served text and the
  build's cfg vocabulary and nothing more (the host only records
  loader-produced pairs), so an entry whose recorded AST carries spans
  past the file's end, or diagnostics the served text never produced,
  serves as-is: the recorded spans shift by the module's base exactly
  as a fresh parse's do, and the published file is the span's composite
  position, never the record's stamp. The test exists so a future
  defensive validation cannot silently change replay behavior.

- **The vite plugin's hot-reload leg failed for three real plugin
  defects, none environmental** — the failure the per-flavor
  bare-specifier landing had named environmental was three layered
  dev-server defects, each diagnosed against vite 7.3.8 and cured in
  the plugin. The first 500ed every real app's first `.rho` import: the
  plugin's load hook watched every compile unit, and every compile
  carries the embedded core-builtins rider — a synthetic display path
  no resolver answers — while vite 7 records every watched file as an
  added import and resolves the added imports after the module's own,
  so the rider's failed resolution failed the whole served module (and
  the failed module sat in vite's resolve-failed set, so the next
  `.rho-cache` write flushed it into a full page reload of the failing
  URL); the watch loop now watches real files only. The second
  silenced the hot swap: the dev epilogue primed the hot cell through
  the fresh module's accessor, which nothing ever calls (the page holds
  the previous generation's bindings), and vite's `fetchUpdate`
  captures the module's callbacks before it fetches the update, so the
  callback that ran belonged to the previous generation — a closure
  whose bytes URL is the old text's (observed live: the re-run fetched
  the old content-addressed wasm and the cell kept answering the
  pre-edit instance); a re-run is now an update already applied — it
  clears the cell's promise and primes its own fresh text's bytes, and
  the fresh instance's arrival announces `rho:hot`. The third crashed
  vite 7's client: the plugin sent `{ type: "error", err: null }` ahead
  of every applied update (the old clear convention) and the client
  renders the payload as an overlay and dies reading its fields; vite's
  own update message clears the refusal overlay on every supported
  version, so the plugin stops sending the clear. The browser harness's
  wrapper evaluations await properly beside them, and the leg runs
  green on a real machine.

- **The walls ledger's timing-key classification matched substrings, and
  count-channel records read as uncovered timing debt** (item 141) —
  the coverage classifier demanded wall rows from any record with a key
  containing "ms" as a substring, so `component-lift-recycle` and the
  wide-drop pair classed as timing on `elemsPerArray` (page-delta
  censuses whose channel lines say the numbers are load-independent
  counts), and the comprecycle record's missing row read as uncovered
  coverage debt on master. The classifier now matches the key's last
  path segment by words: a segment names time only when one of its own
  words is a time word — the units (`wall_ms`, `min_ms`, `spawn_s`,
  `direct_table_us`, `per_call_ns` and their kin), the wall nouns
  (`wall`, `walls`) and the wall ratio (`ratio`) — while checksums
  never count, words that merely embed the letters (`elemsPerArray`,
  `arms`) never count, and load readings (`loadavg1mStart`) never
  count. Seven records flip, each resolved by its own channel's words:
  the census records reshape to census kind with the probe command kept
  as prose — `component-lift-recycle` needs no row, the
  misclassification cured — and `jsonvalue-boundary`, `registry-hash`,
  `relaxsimd` and `opcodes` are newly timing with their wall rows
  carried.

- **The two consumers the per-flavor bare-specifier landing left
  spelling the old served shape, both caught by the batch gate** — the
  multihost acceptance's vite app imported the served module as a
  callable loader (the default export awaited as one validated instance
  per call, the bundler law the landing retired for standalone
  packages), so the built bundle threw `TypeError: O is not a function`
  at the module-object default export in Node and in the page alike;
  the app now spells the standalone flavor's served surface the way the
  plugin's own suite pins it — the module object at the default export,
  the members at import — with the file's header and per-app comments
  restated to the same law. The vite-plugin README check's marker regex
  still demanded the dynamic flavor's literal core pair, which the
  restated installed-packages section no longer spells (the standalone
  marker carries `shape`, not `core`); the check now matches the stated
  shape and keeps both load-bearing assertions — the abi pair must
  track the compiler's ABI version, and the module path must stay
  package-relative.

- **A trapped worker's pool verdict could answer the engine's bare
  fallback ("unreachable") instead of the worker's own located record**
  (item 142). The pool's instances all instantiate against the SAME
  shared memory, so the trap record's six cells are global, and every
  export entry's prologue cleared the kind word at its door — a plain
  store whose landing point the scheduler picks. Under peak load a
  sibling instance's entry-start clear (main's or another worker's) could
  land in the window between a trapped worker's record fill and its own
  trap-time read: the read answered kind 0, the verdict carried no
  record, and the report said `unreachable` where the fault and its
  file:line:col belonged. The cure lives in the run shape: no pool
  instance is ever re-entered after a trap (each entry is called exactly
  once), so `rho run --workers` compiles the entries' reset out — the new
  `EmitOptions.trapRecordReset` (default true, every other host's
  recovery law unchanged) — which leaves the fills as the record's only
  writers within the run and makes the trapped worker's read complete.
  The read completes or the fallback is taken, never a torn answer; and
  the verdict render never mixes the two — a record-carrying failure
  renders its record's text (located like main's traps), the raw engine
  text answers only a verdict that read nothing. The option rides the
  compile cache's key with the rest of the build, so a `--workers` run
  and a plain run of the same file are different entries (a pre-change
  plain entry's bytes stay correct for plain runs). Pinned in the threads
  suite: the two byte shapes (the reset store present on the default
  build, absent under the pool shape, the fill present under both), and
  the stress test — six serial rounds plus three waves of four
  simultaneous CLI pools over the trapping proof — that fails only under
  the torn read and holds under load.

- **The component face dropped every camelCase-named export from the WIT
  world, and wrote the option discriminant in rho's own numbering where
  the canonical ABI spells none=0/some=1 — the two breaks the multi-host
  acceptance's wasmtime leg exposed** (item 137). The first: the world
  walk unwraps each lifted export's component core name
  (`pkg/api#read-line` → `read-line`) and re-spells it through the kebab
  mapper, whose loop answered "" for a `-` — so `pub fn liveCount` lifted
  onto the core module and vanished from the world (the embed then never
  lifted it, and a host's call named no such export). The mapper now
  carries its own documented contract: a `-` rides through, runs collapse,
  edges trim — a rho identifier never carries one, so no source-named item
  spells differently, and the component face's already-kebab names are
  fixed points. The second: the option is the one variant family whose
  rho numbering (Some=0/None=1) disagrees with the canonical ABI's
  (none=0/some=1) — an enum's declaration order and Result's ok/err pair
  match on both sides, which is why every variant and Result crossing was
  correct while `Option[string]` answered swapped arms (`maybe(3)` read
  `none`, `maybe(0)` read `some("")`). The adapter now spells the mapping
  in exactly one helper (`canonicalCase`) applied at the three crossings —
  the result area's disc store, the parameter's arm chain and the
  post-return's freeing walk — so the canonical boundary reads and writes
  canonical numbers and the rho arm chains keep their own. Pinned at both
  layers: the compiler's component suite drives the canonical wire's
  areas (the disc law named), and the multi-host harness's wasmtime leg
  calls the real component — `maybe(3)` reads `some("positive")`,
  `maybe(0)` reads `none`, `live-count()` is a world export again. The
  compile cache's key bumps to v6: the emitted adapter and world bytes
  changed under the standing ABI pair, so a pre-fix component build must
  not answer a fixed one.

- **`std/fs`'s `FileKind` answered a different kind per host — the same
  file was `File` under `rho run` and `Other` under wasmtime — and a
  multi-batch `listDir` lost one entry per batch and trapped under
  wasmtime** — two layered breaks in the fs tier's dirent/filestat
  reading, both exposed by the selfhost lane's tree walk (a recursive
  walk of `std/` answered 753 files under `rho run`'s Node shim and 38
  under `wasmtime run --dir .`, every directory misclassified and the
  walk never descending). The law is WASI preview1's own filetype enum —
  unknown 0, block device 1, character device 2, directory 3, regular
  file 4, socket dgram 5, socket stream 6, symbolic link 7 — and
  wasmtime 40 writes it exactly (measured raw through a hand-written wat
  at the filestat struct's filetype byte, offset +16: regular 4,
  directory 3, a symlink at lookupflags 0 gives 7 and follows to 4 at
  flags 1; a fifo's `path_filestat_get` answers EINVAL outright). The
  Node shims were the odd hosts: the CLI's `node:fs` shim wrote
  1 file / 2 directory / 3 symlink (writeStat and the `fd_readdir`
  d_type bytes alike) and ignored the lookupflags; `std/fs.rho`'s
  `kindOf` mapped those invented numbers. All now speak the spec enum —
  the CLI shim's filestat byte, its dirent d_type byte and its
  lookupflags law (bit 0 set follows a link, clear lstats it), the page
  shim's seeded root and the OPFS shim beside it, and `kindOf` maps the
  spec's numbers — so the same file answers the same kind on every host.
  The second layer rode behind it: `listDir`'s batched `fd_readdir` walk
  resumed each 4 KiB batch at `d_next + 1` (one entry lost per batch
  boundary on BOTH hosts — `std/tests`, the one directory past 4 KiB of
  records, listed 108 of its 109 files), and wasmtime writes a record
  the buffer edge cut as a PARTIAL tail (header plus as many name bytes
  as fit), whose name the unguarded reader read past `used` — a raw
  trap the moment the cured walk first descended. `listDir` now stops
  the batch at a cut record and resumes at `d_next` itself, the cookie
  that names the first entry not yet taken — the next batch re-emits the
  cut entry whole. Convergence, measured: the selfhost walk probe now
  answers 755 files and 2,532,581 bytes on BOTH hosts (the tree's real
  count — the old 753 already carried a batch loss), and the fs tier's
  own new gate compiles one walk kernel over a seeded tree (a file, a
  subdirectory, a nested directory and a symlink, entries name-sorted so
  no host's readdir order rides) and requires byte-equal stdout under
  `rho run` AND wasmtime, beside a byte-level pin on the shim's
  filestat/dirent bytes (4/3/7) that runs with no wasmtime at all. The
  selfhost record's note stands as measured; the probe's raw filetype
  wat gained the fix its data string needed (`link.txt` had been spelled
  `blink.txt`, so the symlink and fifo readings were stale directory
  bytes) and now reads 4/3/7 with the fifo's EINVAL named.

- **a deep self-referential arithmetic chain crashed the compiler with a
  raw `RangeError: Invalid string length`** — constprop's GVN key was a
  STRING that spelled its operands' key texts, and a computation's value
  number was that full text, so a binding feeding two operand slots per
  rung (`acc += (acc * a) / b;` rung over rung — the perf-walkthrough
  lane's crash) embedded the previous rung's text twice and the key
  doubled per rung: measured 49,103 characters at rung 10, 50.3 M at 20,
  ~51.5 G would-be at 30, past Node's max string length at rung 24 — a
  raw RangeError out of the key's template literal, no diagnostic. The
  key is now an interned identity: the operator head plus the operand
  value numbers, compared structurally through nested maps and minted a
  small number on first sight, O(1) per link whatever the chain's length.
  The equivalence classes are the string key's — constant and token
  identities are the same values the string spelled, and where the old
  concatenation was ambiguous about the operand split it over-merged (an
  unsound CSE no real program can hit) — so the pass's folding and
  rewrites are unchanged: the whole examples corpus compiles
  byte-for-byte identical, the constprop pins hold with no re-record.
  The compiler suite grows two pins: the 40-rung ladder (well past the
  old crash point) compiling and running the exact i32 recurrence value,
  and the all-constant 30-rung ladder still folding to no surviving binop
  with the exact answer.

- **the runtime import codec's typed-array read threw the engine's bare
  `RangeError` on a corrupt array header** — `readArray` (the rich extern's
  `Array[i32]`-family parameter decode in `@play-rho/runtime`) trusted the
  length and data pointer it read out of module memory without the span
  check its sibling reads (`readString`, `readBytes`) keep, so a module
  writing a corrupt length into its own array header handed the host the
  constructor's bare "Invalid typed array length" (or a bare DataView
  `RangeError` on the `Array[bool]` path) instead of the boundary's named
  refusal. The read now checks the 24-byte header and the
  `len * element-width` data region against linear memory's size before the
  first byte moves, and a corrupt header refuses with the same
  "rho boundary read refused" phrase the other parameter decodes answer,
  naming the import, the span and the memory's size.

- **the ABI section's record order was crossed and `rho build --web`
  silently wrote no glue for doc'd worker exports** — the emitter wrote
  the worker-exports record (kind 14) before the docs record (kind 13),
  and the reader's strictly-increasing order law refused every module
  carrying a doc comment above `#[export(worker)]` — the corpus-real
  shape — at read ("record 13 appears out of the fixed order"), so
  `generateAbiJson` answered undefined and the web build emitted nothing
  where its glue belonged. The blocks sit in increasing order again, the
  section reads whole, and the shared compile cache's key bumps a
  version for the changed section bytes (a pre-fix entry demonstrably
  served the broken output).

- **the formatter dropped the export mark's arguments** — `#[export(worker)]`,
  `#[export(handle)]`, the rename form and the comma form all printed back
  as bare `#[export]`, silently changing the mark's meaning on the
  formatted file (the face mode fell to the bare-mark default). The
  printer now carries rename, face mode, worker and the comma form whole,
  and the fuzz's generators decorate their programs with the full
  attribute family so the oracles see the marks.

- **an unbound optional extern's trap named nothing** — the trap record
  always carried the words ("unbound optional extern 'ns.name'") but the
  CLI's trap renderer and both generated glue flavors dropped them,
  answering a bare "runtime failure (kind 12)" where the spec names the
  extern. The renderer and the glue switches quote the record's message,
  so the trap reads `unbound optional extern 'env.fetch' at file:line:col`.

- **std/toml's month bound refused with another site's message** — month
  13 answered code 21's "duplicate key in inline table", a message no
  month site could truthfully raise (inline-table duplicates answer a
  different code; the month bound was code 21's only raiser). The
  message reads "month out of range", parallel to the day bound's.

- **the module law's cross-feature refusals** — two files of one
  directory module declaring one name under opposite cfg variants
  refused as duplicates at load although every build keeps exactly one
  (the duplicate law now reads only what this build keeps; co-selected
  duplicates still refuse, and cross-file target arms join one arm
  group); the project driver's target-arm coverage refusal carried the
  wasi gate's code where every other surface says the arm-coverage code;
  and a link dependency handed to the embedding API with no bytes
  crashed the ABI reader with a raw `TypeError` instead of the
  instantiation refusal naming the two fixes.

- **two unwind-build defects the trap-in-cleanup audit cured** — an
  `unwind` build whose `defer` calls a user function the inliner folded
  away at the natural-replay site crashed emission with `internal: call
  to 'fn' has no function index` (the landing pad's replay was the
  callee's only remaining voucher and the reachability walk scanned
  bodies alone; the walk drains the pads beside the bodies now), and a
  rho tag raised INSIDE the export boundary's own landing — a deferred
  action trapping during the pad replay, a `Drop` hook failing mid-walk,
  a panic hook that traps or exits while it fires — escaped the module
  as an uncaught `WebAssembly.Exception` with no record written and no
  state restored, today's-trap contract broken at exactly the frame
  that promises it; the landing's work runs guarded now (the trap tag
  writes the inner payload's record — the kind word stays the trapping
  operation's own — and restores the entry state, the exit tag hands its
  status to the same host import, the hook never fires twice), and the
  edge rows pin every answer: the trap-in-defer matrix, the exit
  landing's own cleanup, the hook's failure, loops whose slots hold
  heap values, the instrumented builds, and the E0901 refusal ladder's
  four named refusals.

- **the negative/combination audit over the newest language surfaces
  found and fixed four compiler bugs** (the slices, const generics, packed
  layouts and the surfaces they ride; every row a real program through the
  real pipeline, pinned under `packages/compiler/test/view-element-audit.test.ts`
  and `packages/compiler/test/feature-edges-audit.test.ts`). (1) A fixed
  array, a tuple and — for the packed-struct views — a heap `Array[T]`
  accepted the two view families into their element positions, and every
  downstream carrier (a fn return, a closure capture, a heap-struct
  embedding) then carried a borrowed view past its owner's scope: the
  probe shape returned a `[Slice[i32]; 1]` whose view rooted at a dropped
  local and the caller's element read landed in freed memory. The E0216
  family refuses the element positions now (the fixed-array element is
  the family's new carrier; the packed views refuse the array and tuple
  positions in their own borrowed-address voice). (2) The group-element
  get family (`rho_array_getg…`/`…p…`, both widths) released the receiver
  it was handed while three of its call shapes passed a reference the
  caller kept — the view's owner word, the binding's own local, the
  match-slice's borrowed read — so the first element read of an
  `Array` whose element is a struct freed the array and every later read
  answered the freed block's bytes (a use-after-free, leak-invisible:
  the release balanced the missing dup). The family grew the `_b`
  borrowed twins (`rho_array_get<sig>_b`, the scalar twins' law) and the
  borrowed-owner sites name them under `borrowRecv`; the `loadLocal`-dup
  sites keep the owned twins, balanced as before. (3) The packed byte
  assembly for a wide member (an f64/i64 whose stride breaks its natural
  alignment) emitted an INVALID module both ways — the load's high half
  OR'd its first byte against the low half's i64, the store's first byte
  skipped the i32 wrap — `rho_array_getpdi_b` refusing at
  `WebAssembly.Module` with a raw engine message; both assembly loops
  start and end their words correctly now. (4) A const-generic call
  site's IR call carried no span, so the debug build's shadow-stack trace
  named every generic call frame `line 1, offset 0` after a trap; the
  site's span rides the call like a plain call's and the trap trace
  points at the written spelling. The audit also reworded the SIMD
  carrier diagnostic that spelled `Slice[byte] (and on Slice[byte], …)`
  for the extended loads (one honest carrier now), and the slices spec's
  refusal list names the fixed-array element carrier.

- **binary/io's `overReader` leaked its whole source chain per
  construction** — `overReader(r)` over any std/io trait object left the
  dyn box, its concrete cursor and the source bytes alive past every
  scope (3 stray live objects per overReader at the exit census, 3 more
  for every further construction). Two compiler halves on the mut dyn
  dispatch's fallback path — the receiver that is not a borrowable
  place, here the pull closure's capture of the dyn parameter. The
  lowering materialized an owned receiver temp and still dispatched
  under the consumed-box law, so the reference-count insert transferred
  the temp to the vtable thunk and the thunk (built for the borrowed
  convention, which never releases the box) dropped it never; and the
  `call_indirect` emitter cleared the callee slot unconditionally where
  the plain-call and tail-call paths already skip the clear for a
  borrowed receiver — with the borrowed spelling in place the clear
  zeroed the slot before its frame-end drop could fire. A mut dispatch
  now always takes the borrowed shape at every receiver (the call reads
  the box; the caller's own reference drops at the frame end), and the
  indirect dispatch skips the clear exactly as the other two paths
  spell. Programs end with zero live objects again; the leak oracle
  (std/memory.liveObjects) rides the binary/io battery
  (`std/tests/io_api.rho`) with one baseline across four stages — the
  first read, the typed round trip, the drained read-to-end, and a
  three-iteration construction loop — each pinned at zero.

### Changed

- **the Duration and Instant helpers become the impl methods their
  call sites already read as** — `divModBy`, `isNegative`, `addChecked`,
  `subChecked`, `addSat` and `mulChecked` move from `std/time` free
  functions onto `impl Duration`, `betweenMs`, `sinceMs` and `since`
  move onto `impl Instant` (inherent impls live in the type's own
  module, the module law's own shape), the free spellings leave, and
  every in-repo caller — the std drivers and the property suites, the
  claims and claimcheck probes, the examples and their pins, the demo,
  the CLI's clock and WASI suites, the lab probes — spells the method;
  the printed lines and the pinned outputs are unchanged, and nothing
  is published, so no compatibility window.

- **the std/test checks spell the method form** — the free-function
  wrappers over the `Suite` methods leave (`suiteNew` died as the alias
  it was; `failed`/`checked`/`report`/`exitCode`/`isTrue`/`eqBool`/
  `eqI32`/`eqI64`/`eqStr`/`eqBytes`/`eqF64`/`approx` were wrappers the
  receiver spelling answers better), every in-repo caller migrates to
  `s.eqI32(...)` and friends, and the suite-threading helpers in the
  demo tools and the std-docs harnesses become verbs (`mut s`, no
  return, statement calls). The per-view counter law the wrappers
  answered leaves with them: one suite, one counter, the shared
  failures array. The two generic checks stay module functions with
  the true reason stated at each — their failure lines interpolate the
  values themselves, and the interpolated composite text cannot ride a
  `mut self` call's argument yet, while the free form records in place
  through the language's receiver-first ride (`s.eq("label", want,
  got)` reads and counts exactly like a method call).
- **the bitset's operations become the `Bitset`'s methods** — the
  sixteen module functions move into an inherent `impl Bitset` beside
  the `Index`/`Eq` impls: `test`/`has`/`count`/`isEmpty`/
  `allocatedWords`/`bits` read through `self`, `flip`/`setRange`/
  `clearRange` mutate through `mut self`, and `union`/`intersection`/
  `difference`/`complement` answer NEW sets. The free `set`/`clear`
  die onto the write surface that already carried their walks —
  `s[i] = true` sets and grows, `s[i] = false` clears and trims, one
  home per walk — and `new()` stays the free constructor the sibling
  containers spell.
- **the ordered map's operations become `Omap`'s methods** — the
  sixteen `omap`-prefixed module functions move into an inherent
  `impl Omap[K, V]` (`len`/`get`/`getOr`/`has`/`keys`/`values`/
  `pairs`/`lowerBound`/`upperBound`/`at`/`min`/`max` read through
  `self`; `insert` rides `mut self` and answers the map to keep using,
  `m = m.insert(k, v)`, with the storage law's two halves exactly —
  the in-place replace seen through every alias, the fresh-key copy
  the old value survives; `remove` answers a fresh map and chains).
  The constructor drops the `omap` prefix it only carried for
  qualification and spells `omap.new(sample, less)`, the sibling
  containers' constructor law; `sortedKeys`/`sortedEntries` stay
  module functions with the reason stated at each — their receiver is
  the builtin `Map`, a type the module does not own.

- **the LSP stops compiling the import closure twice per keystroke** —
  the analysis job ran the import closure through the compiler twice:
  the project check, then the query analysis' resolved check — the same
  loader, every unit re-parsed, the merged program re-checked. The
  query analysis now assembles from the project check's own CheckResult
  when it ran: the lint voices agree (always in production — lintAll is
  false on both dispatches), the doc's tables and the project's tables
  are one object graph instead of two equal copies, and the build
  target rides the project check's selection the query analysis
  silently ignored. Interleaved A/B over a std/json-importing keystroke
  root reads 0.515x the old wall (median of 24 paired ratios) and
  −45.3% retention across six open documents — one shared check graph
  per document instead of two (the record
  `lab/results/lsp-analysis-reuse.json`) — with the overlay-edit pin
  proving an imported unit's diagnostics and hover tables refresh
  without a server restart.

- **the per-keystroke re-check stops re-parsing the unchanged import
  closure** — after the reuse above a keystroke still paid one full
  load of the import closure: every imported unit whose text had not
  moved was re-lexed and re-parsed each time. The project driver takes
  a `parsedModules` supply (`ProjectOptions.parsedModules`): a bounded
  host cache of units' parse results — module, parse diagnostics, the
  exact source text, the declared cfg vocabulary — the loader consults
  before it parses and refills with its own fresh parses. A validated
  hit replays the recorded parse exactly as a fresh one (spans, doc
  runs, parse diagnostics included); a moved unit invalidates exactly
  itself; a stale entry costs a fresh parse, never a wrong one; and
  every consumed AST enters the run as a structural copy of the
  recorded object, so the cache stays pristine across compiles and
  threads. The LSP holds one cache per analysis thread — the worker's
  for its life, the inline server's for its own — and the reuse above
  composes with it (when the check result is reused, nothing loads at
  all). Interleaved A/B over the reuse record's keystroke shape reads
  0.718x the remaining wall (median of 24 paired ratios), the parse
  sweep holds 0.703/0.731/0.739/0.739x at 4/12/24/48 unchanged units,
  and the dependents shape (one import edited per round) 0.757x with
  exactly one parse per round — the record
  `lab/results/lsp-parsecache-ab.json`, ratios only, the session's
  load named; six open documents retain 2.46 MiB more on the supply
  side, the bounded cache's own mass (1.88 MiB for a 45-entry closure,
  the cap 256).

- **the served-shape story states the per-flavor law everywhere the old
  single shape survived** — `docs/hosts.md` documents the standalone
  default (static wasm, own runtime, init once at import, the module
  object at the default export with direct named exports beside
  `load<Name>`, the marker carrying `shape: "standalone"`) with
  `--shared` and `--both` as the flag-away flavors, its consumer
  example matching the multihost harness's pinned program;
  `docs/libraries.md` leads with the standalone import and moves
  `load<Name>FromUrl` to the flavor where it is the default export;
  and the site's twolibs card consumes both packages as the standalone
  shapes they ship, the en and zh copy stating the same per-flavor
  story (the lib-scaffold guide's pins move to the fences the
  rewritten doc serves).

- **the generated declarations' unnamed bare spellings leave — a
  generated module's name is required** — every in-repo caller already
  passes one (the manifest's module-name, else the output artifact's
  basename), so the unnamed compatibility surface was dead weight:
  `rhoTsNames` takes a required string and refuses an unnamed call with
  the pointed message of its own, the declaration and glue options take
  `moduleName` as a required property so the type checker proves every
  caller names its module, the Module header line and the cross-module
  naming-law line emit unconditionally in both declaration flavors and
  in the glue, the `RhoError` import alias goes (it existed only for an
  unnamed module's bare Err carrier to collide with the runtime
  import's own name — the glue imports plain `RhoError` and constructs
  it directly at the three trap-rethrow sites), and the provably-dead
  empty-prefix sanitize branch goes with it (`rhoTsPrefix` never
  returns empty). The suites' bare pins are rewritten to the named
  shapes.

- **the strength pass's per-site list rescans leave** — the IR passes'
  last per-site rescan family: every DCE removal paid `indexOf` plus
  `splice` over the whole body list, every processed loop scanned for
  its position (and scanned again per register group), the domination
  span's start walked the whole prefix, and every register prologue
  landed by a splice whose memmove also made the driver re-visit placed
  bodies. The cures: DCE victims mark-and-compact once per touched
  list, the loop driver passes its walk index into processLoop, the
  span start walks back bounded over the span the check legalizes (the
  exact scan stays as the fallback), and prologues land by one rebuild
  per touched list. The compspeed corpus's programs compile
  byte-identical old vs new in the same process (24/24 entries,
  gen/match-20000 alone 846,648 bytes) with RC balance verified on
  every finished module; the rescan shapes' per-10x ratio falls from
  13.8-17.1x into the linear band, and the pass's new 8000-loop ceiling
  pin (the bound 500 ms) reads 136.4 ms cured where the pre-fix pass
  measured 725.6 ms (the A/B record
  `lab/results/strength-rescan-ab.json`).

- **four compiler churn cures, each differential-verified byte-identical
  old vs new in the same process** — every artifact byte identical
  across the compspeed corpus plus nine definite-assignment law probes:
  the wasm, the Source Map v3 JSON (embedded-mode modules included) and
  the diagnostics, riding two complete dist trees that differ only in
  the four cured modules (the record `lab/results/perfhot-four.json`).
  The checker's definite-assignment loop snapshots become a restore
  journal — the body's real additions journaled at the one add site and
  retracted at the exit, O(changes) instead of O(assigned-name-count);
  264 snapshots copying 13,200 entries became 264 journal pushes
  journaling 72 ids. rc's mention queries become a per-kind membership
  switch spelling the same roles the list walks — 35,906 queries that
  each allocated a fresh list now allocate none. Extern-class and
  method-call receiver lookups answer from a def-keyed index built
  lazily over the append-only registration (first row wins, the scan's
  `find` order) instead of spreading the declaration table per query —
  2,401 spreads became 1 build plus 2,401 lookups. Sourcemap assembly
  binary-searches the file table instead of walking it from index 0 per
  mapping site, and the embedded URL builds into one pre-sized buffer
  instead of a per-group string chain — 9.32M linear steps became 0.92M
  probes on the 157-file std composite, the map+URL builders ~2.6x
  (ratio 0.38 min/median of interleaved rounds). The walls stay parity
  where V8's fast paths already were cheap; the counts carry the churn
  claim.

- **the electron demo compiles the canonical std and `@rho-libs` trees
  live** — at first request the main process reads the repository's own
  trees (`std/` with the test drivers excluded, every `@rho-libs`
  package with `node_modules` and `*.test.rho` files out) and serves
  them as one document keyed by the display paths the compiler's
  candidate law spells; the window's resolver answers a file probe with
  the located source and a directory-entry probe with the whole module
  tree — the enumeration law the disk hosts spell — so a window always
  compiles against the tree as it stands on disk. The nine tracked
  vendored copies leave `demo/electron/std`, and the rot they were
  hiding is cured with them: the lazy-sum probe spelled `iter.lazyMap`,
  the free function the canonical std removed when impl methods gained
  their own type parameters — it moves to the inherent impl's generic
  `.map` and its CLI stdout pin holds byte for byte. All four demos and
  probes hold byte-identical in a real Electron (8/8), the smoke
  screenshot refreshed.

- **the cleanup pass's safe-now residue lands** — the orphaned fuzz
  seeds, the one-shot codemod and the dead esc kernels move to
  `backup/orphans-2026-12` (docs/perf-walkthrough.md stays: the audit's
  orphan claim did not hold, the live doc drives it); the walls-retake
  skeleton writer states laws instead of TODO markers; the dead
  invoke-area constants leave the emitter's layout, and five
  in-file-only exports un-export (the workspace build and the cli
  build/profile legs prove nothing imported them); and fourteen
  change-narration sites — the abi reader's version-history paragraph
  among them — become the laws they carried, the addition/break
  numbering law staying and the per-minor ledger pointing at
  spec/abi.md's chapter 1.

- **the link's byte assembly builds through the compiler's ByteWriter**
  (the optimization survey's finding 6, `lab/notes/optsurvey-2026-12-24.md`)
  — link time and memory on binary-dependency builds. `pruneLinkedModule`
  assembled the rewritten module through JS `number[]` builders pushed one
  byte at a time (`link.ts`'s `out`/`codeOut`/`dataOut` and the
  `rho_abi` section rewrite), so every module byte cost a tagged array
  slot and kept bytes were pushed twice (builder, then the assembly's
  re-push) before the final `Uint8Array` copy. The builders are now the
  emitter's own growable `Uint8Array` writer
  (`packages/compiler/src/wasm/encoder.ts`'s `ByteWriter`), every
  verbatim span (kept bodies, kept segments, untouched sections,
  unmodified record payloads) copying in one bulk `set`. The linked
  module's bytes are IDENTICAL — the law, asserted per case every run by
  `lab/perfopts2-linkbuf.mjs` against the committed verbatim copy of the
  old implementation, and held structurally by the link pins
  (`packages/compiler/test/link.test.ts`,
  `packages/cli/test/link.test.mjs`, both suites green). The A/B record
  (`lab/results/linkbuf-ab.json`, before = master 18a215630, the probe
  self-contained so a re-take reproduces the pair): on a 2.63 MB
  dependency with every const door reached, the number[] element writes
  drop from 5,229,904 per prune to zero (the load-independent measure),
  the smallest heap the prune completes under drops from 73 MB to 31 MB
  (the node floor of ~27-29 MB — the transient fell from ~17x the module
  size to within the floor's noise), and the interleaved wall reads
  53.1 ms → 0.85 ms (62x, min-of-21, taken at a 1-minute load average of
  73-182 on 12 cores with the calibration kernel healthy at 1.005x — the
  ratio is the verdict, never an absolute wall); the prune-heavy shape
  (the const pool dropped) reads 0.8 ms → 0.4 ms, and the everyday
  8-export library stays sub-millisecond both sides. The survey's row 7
  (the core registry's linear intern) measured out a no-op in the same
  lane: `lab/results/registry-intern-scale.json` holds the scale ladder —
  the whole quadratic totals 1.20 ms at the absolute 2048-entry capacity
  wall (one-time at instantiation, beside a 3.97 ms provider instantiate
  floor) and 0.08 ms at the 40-shape corpus scale — so the slot-hash
  rewrite stays refused, measurement over churn.

- **the incremental lowering's rebuild short-circuits fingerprinting by
  file** (the compile-cache layer's own next lever, `ProjectOptions.reuse`):
  before any per-function fingerprint walk, the session computes the dirty
  file set — a file is dirty when its content hash moved (source text plus
  the `place` string the fingerprints bind), when the compile-wide
  name-keyed tables moved (the resolution index's `globalDigest`), or when a
  file in its recorded external dependency set is dirty (the worklist
  fixpoint over the recorded graph, cycles included). The recorded
  dependencies are exactly the file-external inputs a fingerprint reads:
  every callee's declaring file (externs included, attributed through the
  callee signature's `nameSpan`) and the declaring file of every struct,
  enum or constant whose content a resolved view or a signature embeds. A
  clean file's functions admit their recorded fingerprints without the walk,
  and a dirty walk mixes a clean callee's RECORDED fingerprint instead of
  re-walking its subtree (a deterministic hash of proven-unchanged inputs is
  the recorded value), so a hot caller costs one lookup per clean callee.
  The rebuilt module stays pinned byte-identical to a from-scratch compile;
  `RHO_INCREMENTAL_DIRTY=0` restores the every-function walk, and
  `lab/incremental-dirty.mjs` records the A/B (`lab/results/
  incremental-dirty.json` carries it: the leaf-edit rebuild's fingerprint
  phase drops from all 22,002 functions to the touched files' 12; the pins
  count them, load-immune, in `incremental.test.ts` and the scaling gate).
  A panic-mode
  flip between rebuilds now drops every cache entry: the unwind lowering's
  pads ride the reuse options key, which they did not before (a flip used to
  replay the abort-mode bodies).

- **the constant-folding pass shares its per-arm tables copy-on-write** —
  compile speed on match-heavy and machine-generated code (the
  optimization survey's finding 2, `lab/notes/optsurvey-2026-12-24.md`):
  a lowered match nested one `if` per arm and every arm CLONED the
  entry tables, so a 20,000-arm match copied up to 512 entries 20,000
  times and the pass was the top compile phase (1753 ms of ~4843 ms
  phase totals, 51% of that fixture's wall). The arms now read the
  parent's tables through O(1) copy-on-write views (`constprop.ts`'s
  Layer: a split allocates one small object, an arm's own writes land
  in its own delta maps, a lazy per-layer resolve cache keeps deep
  reads O(1) amortized) and the joins decide per key over the arms'
  own writes only — the merge law unchanged (a local stays constant
  only when every arm still holds the same value, a binding an arm
  KILLED joins as killed, and the table cap clears on the same shapes,
  now reading the exact effective size). The A/B record
  (`lab/results/constprop-cow.json`) proves the sharing observationally
  identical: the emitted wasm is byte-identical to the flat walk's
  (sha256 recorded beside the numbers), the pass folded the
  20,000-arm match with ZERO table entries copied where the old walk
  copied 24,738,176, and the pass itself runs ~2.5x faster on that
  shape (612.7 ms vs 1555.1 ms, min-of-5 interleaved, taken at a
  1-minute load average of 51.8 on 12 cores — the ratio is the verdict,
  never an absolute wall; the clone counts are the load-independent
  measure). `CompileResult.constProp.clonedEntries` carries the counter
  the compiler suite's sharing pin reads: an arm split copies none,
  whatever the arm count, and the one deliberate copy the law keeps
  (the blockScope multi-exit snapshot's own-delta copy) lands in the
  same counter, never hidden.
- **std/math's exact-op family reads subnormal operands whole** — the
  coverage audit's new battery (std/tests/math_round.rho, the RoundMode
  law table in printed form, riding
  `tools/std-tests-fmt-parse.test.mjs`'s std/math block) exposed three
  frame bugs the family's own reference tests shared and so never saw.
  The shared decode (`decodeAbs`) handed a subnormal's significand out
  with the raw -1074 exponent while every consumer reconstructs the
  value as `sig * 2^(e - 52)` — 52 binary scales small — so
  `divRound` folded exact representable quotients to zero
  (`divRound(3e-323, 2.0)` answered `0.0`; the true 3 quanta are
  representable), hid the half-quantum ties from the nearest modes, and
  `sqrtRound`'s walk answered roots 2^26 times small
  (`sqrtRound(5e-324)` answered 2^-563; the true root is 2^-537) or
  ~2^-35 relative off. The decode now returns -1022 (the frame's own
  convention); `divRound`'s pre-division alignment doubles `sb` until it
  passes `sa` (a subnormal denominator can sit far below one doubling's
  reach — a mixed normal-over-subnormal pair once answered garbage
  `1.9990234375` for the exact 2^52); and `sqrtRound` normalizes the
  significand to full width before the walk (a small k starves the cut's
  54 significant bits). The JS references in
  `tools/std-tests-fmt-parse.test.mjs` rebase the same way — their
  `scale` was taken before their own subnormal rebase and `refSqrtRound`
  walked the raw width, so the "exact reference" agreed with the bug it
  was judging — and the corner tables gain the discriminators (the
  destroyed exact quotient, the odd-parity half-quantum tie, the mixed
  pair, 1e-320's root pinned on `Math.sqrt`'s own bits). The doc
  examples' printed claims that had drifted (divRound's Zero-mode line,
  fma's composed-form value) re-read the real outputs.
- **the complexity survey's second pass fixes two more quadratic compile
  paths** — the post-merge acquittal walk (the real-time proof, the
  atomics/MPMC/cancellation row, the SIMD twins, the pass widenings, the
  CLI reporters, the throws-wrap and `[web.results]` validation) flagged
  two sites in the item-99 widenings and proved both with back-to-back
  size pairs through the real compiled passes
  (`lab/memsurvey/widen-judge.mjs`: pass-only measurement, a 10x pair
  plus a 4x-step sweep, ratios only — never absolutes; the record rides
  `lab/results/complexity-survey-2026-12-23.json`'s postMerge block).
  Escape's branch-select merge recognition walked the whole function
  body twice PER carrier — the bare-declare scan and the exactly-one
  bindings count — so a merge-heavy body paid carriers-times-body twice
  (sweep exponent 2.0 measured, 1.9 s at 2000 carriers in one pass
  call); one index pass over the lists (the first bare declare per
  local, the per-consumed-local binding count) now feeds the carrier
  loop and the recognition reads two Maps. Hoist's stage-C judge
  rescanned every judged call per qualifying receiver (sites x judged
  alias checks per loop, 13.5x per 10x input on a type-disjoint shape);
  the judged calls now build one inverted index in a single walk —
  argument root nodes, unknown-root alias keys, the error kind's
  wildcard flag — and the per-receiver judge is three set reads, the
  old typesMayAlias law retired into the memoized canonical aliasKey
  (the same-root rule drops the old type guard because the identity
  chase is type-preserving at every step). Both passes read linear band
  after their fixes (the sweep steps 2.9-6.6x per 4x, exponent ~1.0),
  the reference-pipeline control compiles byte-identical (13024 /
  94028 / 170035 wasm bytes), and the touched passes' checks stay green
  (217 on the widened-pass set).

- **the optimization passes take the shapes they refused** (item 99) —
  five widenings, each re-riding its pass's own soundness argument with
  every kept refusal pinned byte-identical
  (`lab/results/widenings.json` holds the A/B, one block per widening
  on its kernel, re-taken on a calibrated-quiet machine with the
  wasmtime engine leg, the reference-parity control and the corpus
  compile time riding it). Hoist's loop scan takes the header-neutral
  allocations (a fresh object has no aliases; a struct field store
  writes no +12/+20; a dropField releases one reference while
  survivors pin) and stops rejecting a call wholesale — it poisons
  only the receivers its arguments can alias, by identity root through
  write-once copies. The counting-loop unroll's init scan crosses the
  unswitch's guard `if` under branch exclusivity (`while` ancestors
  never cross), so guard-specialized loops unroll. The vectorizer
  tracks push-built lengths through presize's rewrite, admits a second
  receiver under the min-bound law (one hoisted `len(Y)` read plus one
  `i + step <= len(Y)` conjunct — aliased receivers included) and
  rewrites the horizontal add as four lane extracts in the exact
  scalar association (bit-identical; Bytes and overflow-stamped adds
  refuse). Escape promotion dissolves boxed enums (a tag slot plus
  per-(offset, heapness, width)-word payload slots, the partial
  variant's unwritten heap slots null-seeded), the mut receiver
  through a borrowed field read, the whole-value move into a
  qualifying target, the branch-select merge (slot stores out of the
  arms' allocations, homed at the carrier's bare declare) and the
  dying-container move (rc-insert's last-use discipline carries the
  transfer). The widened stage-C surface needed one correctness guard:
  the strength reducer's frozen-value law (a write-once copy whose
  chain never reaches the induction reads the copy, never a
  re-derivation — descending used to cancel two reads taken at
  different program points into `i - i`). Measured: the
  unswitch/unroll guard loop ~22x faster compiled, the escape kernels
  2.4–34x, the push-built vectorized read ~1.5x, the hoist kernels and
  the min-bound pair within noise to slightly ahead, the reduction
  within noise; the reference kernels stay byte-identical with flat
  walls, the corpus compile-time median is 1.005x and the
  compile-scaling pins hold. The laws live in
  `spec/internals/pipeline.md` (the pass widenings) and
  `spec/internals/memory.md` (escape promotion).

- **docs/errors.md regenerated from the merged registry** — the page is
  generated, and the committed copy had the E0244 and E0245 (real-time)
  sections interwoven: one example block carrying both codes' messages,
  both reproducer programs inside one rho block with a brace missing. The
  re-render also heals the freshness pin the garble red.


- **the compiler devirtualizes across the call boundary by per-site
  specialization** (item 98) — the same-frame pass sees only the closure
  objects its own function constructs, so a function that dispatches
  through a fn value it received, or through a field of a struct it
  received, kept its `call_indirect` forever and its callee could not
  inline (`std/iter`'s lazy driver measured ~2x the hand-rolled loop on
  exactly that shape). The new pass (`devirt-inter.ts`, immediately after
  the same-frame pass, before constant folding, `devirtInterOpt` default
  on) proves each direct call site's argument identities with the
  same-frame pass's own fact machinery run caller-side — the inliner has
  by then flattened the construction chain into the caller, so a fn-value
  argument names a specific `allocClosure`, a trait-object argument names
  an `allocDyn` vtable, and a struct argument's fields carry their own
  facts (the stage closures of a view, the scalar constants beside them).
  A proven site clones its callee (a fresh `$d<n>` function, body verbatim),
  seeds the clone's parameters with the site's facts, and the seeded walk
  rewrites the clone's dispatches: closure dispatches direct to
  `table[fnSlot]`, trait-object dispatches direct to
  `table[vtable + methodIndex]` (the +12 slot law written once at
  allocation, the same soundness basis the same-frame pass states, extended
  with an alias-sweeping field kill and the same refusal discipline — call
  results, heap reads, redefinitions, disagreeing branch merges and
  loop-carried reassignment stay indirect), and a non-heap field load
  whose construction constant is known becomes that constant. A clone
  commits only when its walk rewrote something; capture-free fn facts
  share one instance (the shared thunk makes them dispatch-identical);
  capture-bearing facts keep their allocation site. The walker kills each
  local's fact at its last operand read — a dead local's entry is pure map
  weight, and the guard constants of a deeply nested match chain would
  otherwise accumulate into every later branch copy, the quadratic the
  big-match compile-scaling pin caught (the loop phases snapshot and
  restore the read counts, so the record walk, the gated walk and the
  post-loop code each start from the entry counts; each walk also runs on
  its own copy of an instance's seed, so the stored seed stays pristine
  across rounds). The budgets are the
  item's pair — the inliner's global instruction budget caps total cloned
  volume, and the instance law is the monomorphizer's in miniature (one
  clone per distinct seed key, four instances per function, specialization
  chains four deep); instrumented builds refuse stamped bodies (a clone
  runs under a new name), and both optimizing levels run the pass — on
  dispatch-heavy code the pass plus its second inline round is net-shrink,
  so the size level rides it at the halved budget exactly as the first
  inline round; `none` builds never run it. Because the proven dispatches
  are created after the pipeline's
  inline round, the pipeline now runs a SECOND `inlineFunctions` round
  right after the pass (same budgets, same eligibility laws) — the item's
  motivating gap was that such a callee "cannot inline", and the splice is
  the compiler-side answer. The second round rides one inliner widening:
  a borrowed-env call site (`borrowRecv` on the call, the callee's first
  parameter `borrowedRecv` and fn/dyn-typed — every devirtualized
  fn-value dispatch and a mut trait-object dispatch's dyn thunk) inlines,
  binding the env as a borrowed `loadLocal` read, the shape rc-insert
  already balances alive-at-exit; a user `mut self` method's struct-typed
  borrowed receiver is NOT admitted — rcborrow's read-only-call rewrite
  judges those sites whole, and they keep their calls. Measured on the
  std/iter trio A/B (`lab/iterlazy/interdevirt-ab.mjs`,
  `lab/results/interdevirt-trio.json`): the lazy driver's fused loop loses
  its two per-element `call_indirect`s (census 6 -> 4; the survivors are
  the dead table-referenced composition bodies), the specialized
  terminal's take-bound words fold to constants, and the eager and
  hand-rolled spellings compile byte-identically across the switch with
  every variant answering equal checksums and live == 0. The committed
  walls rode load 355 at calibration 8.3-12.8x with a 30% spread between
  IDENTICAL binaries — the record is marked walls-re-take-owed and its
  ratios are direction only (the on side read lazy/loop 0.98, eager/loop
  1.56, vs off 1.73/2.20); the instance-heavy compile-scaling pins hold
  (the pass's per-function walks are linear and its cloning is
  budget-bounded). The specialized loop still pays its take-bound branch:
  constant propagation's loop regions start fresh by design and the bounds
  elision's counting law refuses compound conditions, so the branch
  structure survives even where the field load folded — named in
  `spec/internals/pipeline.md`'s new interprocedural-devirtualization
  section. Pins: the `devirt-inter: the specialization law` suite
  (specialization per proven argument, the unprovable site alongside,
  instance sharing and the cap, the loop-reassignment refusal, the
  struct-field chain with its folded constants, the trait-object vtable
  dispatch, the byte-identity and level laws) and the healed
  `devirt: post-inline pass` pins whose rewritten dispatches now splice;
  claimcheck's `devirt/post-inline-inlined-caller` probe asserts the
  end-to-end splice (zero callIndirect, zero fnref calls left in main).
- **the i64 constant-division strength reduction is kept only where it
  wins** (item 100's measured verdict) — the shift-plus-bias rewrite keeps
  the power-of-two window (it ties the native division and compiles
  smaller); the multiply-high magic path measured 1.1-2.0x SLOWER than the
  native `div_s` on the built-in engine and a wash on wasmtime, so every
  non-power-of-two constant divisor now rides the plain native division
  and the magic construction leaves the tree
  (`lab/results/i64-div-strength.json` holds the A/B; the two const-use
  size pins re-record with the mover named). Constant division results are
  unchanged — the differential suite drives both paths against exact
  references.
- **the anonymous heap layouts intern by content** (item 100's shared
  vtables) — the shared `let mut` cells and the closure/`dyn` capture
  layouts key their registered type ids on the layout content (alignment,
  size, heap-ness, weakness) instead of the value types' nominal names, so
  a generic's same-layout instantiations share one registry row and one
  drop-dispatch branch (the 600-instantiation fixture compiles 5.0%
  smaller — `lab/results/vtable-share.json`). Invisible to dispatch by
  construction: user structs and enums stay nominal, and a closure object's
  behavior lives in the funcref slot it stores, never in the layout.

- **the emitter's instruction coverage grows its first families** (item 96's
  emitter half — the SIMD-library remainder stays in the item) — every
  signed narrow reduction (a cast to `i8`/`i16`, the binop-law masks) emits
  ONE `i32.extend8_s`/`i32.extend16_s` where the shift pair
  (`const N; shl; const N; shr_s`) spelled four instructions, the values the
  same two's-complement readings; an enum `match` whose pre-terminator arms
  are all payload-free variant patterns over contiguous tags (the
  terminator the wildcard, or nothing) lowers to one IR `switch` node the
  emitter spells as ONE `br_table` over one nested block per target — the
  per-arm flag chain it replaced built a test `if` per arm (the item's
  six-arm probe: 16 `if`, 34 `local.set`) — with every tag outside the case
  set routed to the fallback and sparse matches (more than eight fill
  entries), payload patterns and guards keeping the O(N) chain; a splat
  whose operand the plan serves as a constant emits the whole vector as
  one `v128.const` literal (the lane value replicated little-endian; the
  scanner decodes it and the re-recorded sweep pins that 12 occurs while
  `i8x16.shuffle` still never does); identity conversion pairs
  (`(a as i64) as i32` and every widen-to-64-then-read-back chain) fold to
  the second convert's own effect on the original word — the extend is
  dead; and the temp-IR diet: a producer whose sole read is the ADJACENT
  next instruction's condition, store source or return source loses its
  trailing `local.set` and the consumer loses its `local.get` (the value
  rides the operand stack one step — the while-condition fold's
  straight-line twin), the compile-time budget one linear walk and the
  compile-scaling pins holding. std/atomic grows the fetch family's
  remainder: `subI32/I64`, `andI32/I64`, `orI32/I64`, `xorI32/I64` and
  `xchgI32/I64` (every one answering the OLD value through the plan's
  one-instruction `atomicRmw` inline: 0x25/0x26, 0x2c/0x2d, 0x33/0x34,
  0x3a/0x3b, 0x41/0x42) and `memory.atomic.wait64` as `pollI64`/
  `AtomicI64.poll`, so the wide cell parks on the i64 word itself instead
  of an i32 flag beside it. Each shape is bit-identical where the law says
  so and the byte deltas are the folds' own — the byte-identity pins
  re-recorded with the mover named (structs −4, weak −4, strings −12,
  Option[string] −4, the signfix probe's gap 20→19), the emit-and-run pins
  in the compiler suite's `instruction-coverage.test.ts` (the extends
  present with the shift-pair byte shape asserted absent, the six-arm
  dispatch's `br_table` with every arm answering exactly case by case, the
  literal consumed, main's body free of adjacent set/get pairs over one
  temp), the one-scratch-build A/B in `lab/results/opcodes.json` (the
  dispatch kernel −185 bytes with `br_table` 0→1, the fir tap narrowing
  kernel −20 with the extends 0→1/0→3, the const splat +22 bytes for −2
  instructions recorded as measured), and `lab/notes/opcode-coverage.md`
  naming every family's state with the SIMD remainder's floor. Threads
  13/13 through the shared emitter, claimcheck unfiltered GREEN=890 RED=0,
  compiler fast 5151/0.
- **the `rho_abi` section gains its record grammar** (item 125 slice 1) —
  the positional layout's integer version counter (`RHO_ABI_VERSION = 8`)
  and its trailing-bytes versioning are gone. The section now opens with an
  8-byte fixed prologue, `[u16 abiMajor][u16 abiMinor][u16 coreMajor]
  [u16 coreMinor]`, no LEB — a host that only wants the identity compares
  two u16s and parses nothing — and continues as length-prefixed records
  (`[u8 kind | bit7 must-understand][u32 byte length][payload]`) in a
  fixed order: identity (the compiler version with the build id beside it,
  the slot item 86 fills), the wasm feature set, the capability set, the
  type pool, the exported-type list, and the export and import tables.
  The reading law: an unknown record whose must-understand bit is clear
  skips through its byte length, one whose bit is set refuses naming the
  record number, a duplicate or missing required record refuses, and every
  payload is consumed exactly; canonical LEB128 everywhere else, overlong
  encodings refused. The numbering restarts at abi 1.0 / core 1.0 — an
  addition now bumps a minor and never refuses at run time (the old counter
  moved on every append because an old reader's law refused trailing
  bytes); a major break refuses naming both pairs. The section's concrete
  types live in a length-framed TYPE POOL — node id = index, by-value
  edges reference only smaller ids so a by-value cycle refuses in O(1),
  one node per monomorphization keyed by the structural hash of the node's
  canonical encoding (never a compiler mangled name), signatures carry
  composites as `type-ref` leaves, and an unknown pool node kind makes the
  exports that reach it uncallable, never the module. The old fields ride
  the new grammar unchanged: the same identity, features, capabilities,
  exported types and boundary signatures are recorded, only the shape
  moved (the byte counts moved +42 with it — the byte-count and sha256
  pins re-recorded on the composite naming both movers, the grammar and
  the trap-law landing that shared the window, and the vite/esbuild
  fixture declarations re-stamp `rho ABI 1.0`). ONE READER:
  `readRhoAbi` is rewritten once in the compiler's abi.ts and names its
  refusals through an optional callback the host loader and the CLI gate
  speak through; `readRhoAbiVersion` and `readRhoAbiFeatures` are deleted
  (their callers read the one reader), the generated glue's load-time
  guard reads the prologue's two u16s and nothing else, and
  tools/reliability.test.mjs's hand parser is deleted — the one duplicate
  the law allows is tools/abi-conformance.test.mjs's parser, rewritten
  from spec/abi.md chapter 2 alone. `RhoAbiMismatch` carries both pairs
  (`moduleVersion`/`hostVersion` as `{major, minor}`); the installed
  package marker's `abi` field carries the `"1.0"` string; records 8
  (layouts), 9 (link) and 10 (core) are assigned numbers whose writers
  land with the later slices. The rho-side reader lands with the same
  grammar: std/wasm's walk reads the prologue, the record spans and the
  framed pool, materializes `type-ref` nodes back into the flat pool the
  unit has always answered (a node-id-to-row map, because a node's leaf
  edges land before its own row), exposes the build id the identity
  record carries, and its hand-built fixture suite
  (`std/tests/wasm_api.rho`) is rebuilt on the records — the empty
  module's section, the defaulted parameters, the pool's struct/enum
  nodes, the unknown edge refusal and the skippable unknown node all
  spelled byte by byte, the replay leg pinning the decode against the
  compiler's own reader field by field. The forward-compatibility legs
  ride the conformance file: an unknown clear-bit record spliced into a
  real artifact's section skips (the module still instantiates and runs
  leak-free), the same record with the must-understand bit refuses
  naming 42, and a reserved VALUE code in edge position refuses naming
  the number, over a payload spelled from the spec chapter alone. The
  load-time gates everywhere speak the pair: the compiler's host, the
  runtime package's `instantiateModule` and `checkAbiVersion` refuse a
  differing `abiMajor` naming both numbers and load a higher
  `abiMinor`; the generated glue passes its generation-time pair and no
  longer emits its own walk.

- **Layer 0's trap laws land in every module** (item 125 slice 2, first
  chunk) — the specification export names are frozen
  (`memory`, `rho_abi_alloc`, `rho_abi_alloc_obj`, `rho_abi_free`,
  `rho_trap`, `__rho_live_objects`, with the leak twin and the six
  statistics getters beside them; a new name joins additively as an
  `abiMinor`, a changed meaning is a major), and the trap record gains its
  read side: every module exports `rho_trap(ptr, cap) -> len`, which
  answers 0 with nothing pending, otherwise the record's fixed 24 with the
  six words copied when the caller's buffer holds them (a sizing probe
  writes nothing) — never traps, never clears. The ENTRY LAW: `main` and
  every `pub fn` export store kind 0 in their prologues, so a clean call
  after a trap clears the record at its door and `trapState()` (the host
  helper, the glue method and `rho_trap` alike) reads exactly what the
  trap wrote, between the trap and the recovery entry — the boundary
  plumbing is not in the entry set, so a raw host's post-trap read through
  `rho_abi_alloc` leaves the record alone. The RESET LAW: `rho_abi_reset`
  requires an outstanding count of zero — while a trap record is pending
  and the trapped call's surviving allocations (`__rho_trap_leaked()`'s
  difference) are nonzero, the reset answers 0 and drops nothing; the way
  out is reading the pair, then making a clean export call, then
  resetting, and the generated glue refuses by name before the module is
  ever asked (the module-side answer is the raw host's). The three
  OWNERSHIP CLASSES are stated once in spec/abi.md chapter 5 — owned
  blob, owned heap reference, borrow (externs and the future rho↔rho link
  only) — with the boundary's four reading laws (check before allocate,
  tag checks, span checks, the view refreshed once per allocation), and
  the "invalid boundary span" trap kind is number 13 (renumbered in the
  union with the optional-externs landing, whose unbound-extern record
  took 12): the deterministic
  refusal the flat boundary's wasm-side checks will report (the JS path
  already throws it — the walk's `checkSpan` refuses a length past the
  memory's end naming the numbers, the composite reads and the import
  codec validate every pointer and length before the first byte moves,
  and the build path refreshes its memory views exactly once per
  allocation). The byte-count and sha256 pins re-recorded from real
  builds naming the mover (the `rho_trap` export entry, its section sig
  row, its name-section entry and body, and the pair-i32 type row where
  no included helper held one: +172 on the bare module).

### Added
- **indexing overloads and cast-invoked conversions** — a user type joins
  the index surface with one impl, and the conversion spellings join the
  same way. `impl Index for Grid { type Item = i32; fn get(self, i: i32)
  -> i32 { ... } fn set(mut self, i: i32, v: i32) { ... } }` makes `t[i]`
  and `t[i] = v` legal on that type (the compiler provides the trait —
  a user `trait Index` refuses as a duplicate): the read dispatches to the
  impl's `get` and the write to its `set`, lowered exactly as the written
  method calls lower (the compound forms read, compute and write back;
  the write needs a `let mut` root, the read never does; a generic
  template `impl Index for Grid[T]` covers every instantiation and a
  `T: Index` body reads through the bound with `T.Item` naming the
  element). `t[i]` is the trapping read — `get` answers `Item`, never an
  `Option`, and an impl binding `Item` to an `Option[...]` refuses; the
  non-trapping read is the author's own `tryGet`/`getOr` method — and an
  impl for a type whose `t[i]` already answers (`Array[T]`, `Bytes`, the
  fixed arrays, the slice views, `Map`/`Set`, `string`) refuses: the
  built-in index is the compiler's own. `s as T` converts through `impl
  From[S] for T` for every pair the scalar cast table does not own (the
  same impl `?` consults, one conversion serving both surfaces; the
  target joins as a struct, enum, scalar prim, `string` or `Bytes`; a
  pair the table owns refuses at the impl — the built-in law wins where
  both apply), and `s as? T` is the fallible spelling, answering the
  `impl TryFrom[S] for T` method's own `Result[T, E]` (`as?` never borrows
  the table — it is total — and binds exactly like `as`).
  collections/bitset and graphics/linalg/mat gain index impls (the
  bitset's reads stay no-trap per its universe law; the matrices read
  row-major flattened and trap out of range naming the index), their
  drivers byte-identical; `string.fromBytes` and the parser's integers
  are reachable as `as` and `as?` in the new example
  (examples/92-index-and-conversions.rho, pinned in
  tests/examples/index-conversions.test.rho); the refusals are pinned
  (an `as` with no `From`, a cast-table-pair impl, an `Index` on a
  builtin index, the `Item`-binds-Option law), a user index out of range
  traps with its located record while the same type's `tryGet` answers
  None, and the syntax index, the tree-sitter grammar (with the `as?`
  shape), the errors page's conversion-impl family and the spec's
  indexing and casts chapters carry the law.
- **the manifest's `[host]` table and the WASI tier gate** — the host
  surface a build names, spelled and enforced. `[host] wasi = "none" |
  "streams" | "fs" | "full"` (absent: `"full"`, byte-identical to the
  shape before the key existed) says which WASI preview1 tiers the
  module's host offers — `none` none at all (the module instantiates
  from the empty import object), `streams` fd 0/1/2 (`fd_read`,
  `fd_write`, `proc_exit` — what print, readLine and a status main
  need), `fs` that plus the file functions (std/fs), `full` everything
  the seam declares. The compiler enforces the named surface at every
  need (E0238, the errors page's host-surface law): the print family and
  `readLine` refuse at their call sites under `none`, a
  status-returning `main` refuses at the entry point (its `_start`
  wrapper imports `proc_exit`; a unit main's wrapper imports nothing and
  compiles, a library build has no wrapper at all), and a
  `wasi_snapshot_preview1` extern declaration refuses at the declaration
  when its tier is withheld — the file functions under `streams`, any
  preview1 function under `none` — each refusal naming the setting
  verbatim and the raise-to spellings. The recording follows the
  imports, not the setting: the section's capability list now records
  the tiers the import section carries with the emitter's fixed imports
  included (a print-only module records `wasi-streams` without
  declaring any extern; a status main records it the same way; a `none`
  build records neither tier). The named fs refusal lands in the shared
  loader beside `rho run`'s: `@play-rho/runtime`'s `instantiateModule`
  refuses a module whose import section names preview1 fs-tier
  functions and an import object binding none of them with
  `RhoFsUnavailable` — the functions and the shim cure named, on the
  bytes, compiled-module and streamed source shapes alike — never the
  engine's bare missing-import error.

- **generic methods, partial impls, ext blocks and generic fns as values**
  (item 58) — the four surfaces that close the lazy-view note's walls: a
  method of a generic impl (inherent or ext) may declare type parameters of
  its own — the instance binds the impl's parameters, the call's arguments
  bind the method's own (an explicit list `xs.project[string](...)` pins a
  prefix), and each call site materializes its own instance under the
  monomorphizer's depth budget, the mangled name carrying the method's
  bindings (`Lazy[i32,string]__map__f64`); an inherent impl may fix some of
  the type's parameters (`impl Box[T]` beside `impl Box[i32]`) and a call
  resolves to the most specific matching impl — a fixed position must
  dominate every rival, two incomparable winners are the coherence error
  E0200 naming both; the `ext` block adds methods to a type from any module
  (`ext[T] List[T] { fn sum() -> T {...} }` — the header's parameters bind
  the target's positionally, `ext List[i32]` is refused because
  specialization belongs to the inherent impls, which only the type's own
  module writes; impl ownership is now law: an inherent impl only in its
  type's module, a user trait's impl only in the trait's or the type's
  module (builtin traits exempt), E0237 naming the offender); and a generic
  function spelled with its type arguments is a fn value (`idOf[i32]` passes
  as `(i32) -> i32`), with an expected fn type inferring the instantiation
  where it binds every parameter. std/iter's lazy view spells the fluent
  cross-type `.map[V]` and `.andThen[W]` again — `iter.lazyMap` is retired
  (the composed stage's dormant identity call rides along, the unit's block
  comment owns the cost) — and the syntax-index gains the two composite
  rows (generic methods, ext blocks). The editor surfaces move with the
  language: hovers spell a method's own parameter list, dot completions
  list ext methods beside the type's own and spell `[V]`, the tree-sitter
  grammar and both highlighters know `ext`, `rho doc` lists impl and ext
  blocks under Implementations.
- **associated types and consts** — a trait names its own members and the
  impls bind them. `trait Iter { type Item; fn next(mut self) ->
  Option[Item]; }` declares an associated type (an associated const,
  `const CAP: i32;`, works the same with an integer type), the impl binds
  each member exactly once (`type Item = i32;`, `const CAP: i32 = 64;` — a
  generic impl's binding may name its own parameters, and an impl that
  omits, invents or duplicates a binding refuses with E0236, the errors
  page's unbound-associated-member law), and a generic body bounded by the
  trait reads the binding through the projection — `T.Item`, `Self.Item`
  inside an impl — in every type position, with a fixed-array length or a
  repeat-literal count reading an associated const per instantiation
  (`[f32; T.CAP]`, `[0.0; T.CAP]`; the resolved value rides the ordinary
  literal fields, so the lowering sees the fixed array it always did). A
  bound may constrain the member (`fn drive[T: Iter[Item = i32]](it: T)`
  accepts only impls binding `Item` exactly as `i32`), and a trait with
  associated members has no `dyn` form (a flat vtable needs every
  signature concrete; a member is a per-impl name). The LSP renames,
  references, highlights and go-to-definition through the projection off
  the checker's own use records. std/iter's lazy view is rewritten over
  the new `View` trait — the pipeline's element types are the trait's
  associated members (`type Item = U; type Raw = T;` bound once, the
  requirement signatures spelling `Self.Item`), the method bodies, mangled
  names, fused-loop cost shape and every driver output byte-identical.
  The formatter prints the members in written order and round-trips the
  constraints and projected lengths (fmt∘fmt fixed point); the syntax
  index registers the construct (tests/syntax/associated-types.rho), the
  tree-sitter grammar, its highlights, the VS Code tmLanguage and the
  playground highlighter keep step, and spec/reference/generics.md carries
  the law.
- **slice follow-ups — bulk fill and copy over slice windows, slice SIMD
  windows, and the scope-end un-move** (item 66) — the four named
  slice follow-ups land together. The bulk fill/copy recognitions key on
  slice windows: a fill loop whose bound is the view's own length and
  whose value traces to a producer outside the loop rewrites to ONE
  `memory.fill` through the view's owner word, a copy loop over two
  windows to ONE `memory.copy` (the loop-invariant view words
  materialized where the rewrite's splice needs them; the counting law's
  deleted check groups or the `*Unchecked` names are the proof, exactly
  as for collections; a rebind of the view inside the loop keeps the
  scalar spelling). The pre-sizing pass accepts a view's length as the
  bound: a fresh-array push loop whose condition reads the view's len
  word (inline snapshot or hoisted `let n = s.len()`) pre-allocates that
  capacity, refusing when the view or its root is written between the
  hoisted read and the loop. The SIMD windows join the slice surface:
  `loadF32x4(i)`/`storeF32x4(i, v)` and the `i32x4` twins plus their
  `*Unchecked` hatches — an element view indexes 4-element windows, a
  `Slice[byte]` view indexes 16-byte windows and carries both lane
  families (an element view wants its own, E0206), each checked against
  the view's own length with the element check's record, riding the
  array/bytes helpers over the view's owner word — no new runtime
  functions; stores refuse through a `let` view (E0218) and through a
  view whose root is moved (E0200), and a pinned emit test holds the
  slice twin's window bytes identical to the array twin's. And the move
  learned to end: the scope-end un-move — the scope that created a view
  ends with the root's restore, so after the block the owner is an
  ordinary mutable binding again (writes, `push`, reassignment, a fresh
  root view) while a use inside the view's scope still refuses (E0200,
  the moved-into-a-view voice); a view bound further out holds the
  silence to the shallowest live view's scope, a caller-side freeze
  lifting the same way at the statement's scope. The pass also caught a
  real wrong-code bug on the way: the slice `*Unchecked` hatch's helper
  calls rode an unmarked receiver, so rc-insert dropped the owner per
  call and a rolled loop freed the owner mid-flight — the freed block's
  link byte landed in slot 0 (any fill/copy loop past the unroller's
  bound computed garbage, on master since the hatch landed); the calls
  now spell `borrowRecv` exactly as the indexed access does, and three
  value pins hold the hatch's rolled-loop values exact. Real numbers: a
  4 KB window fill saves 1.67 µs per operation against its element-loop
  twin (a 1.6x median ratio) and a window copy 1.72 µs (1.22x), both
  legs sharing the same buffer-setup shape so the delta is the
  operation's own saving (lab/results/slice-window-ab.json, interleaved
  same-process rounds, load averages recorded in the record);
  tools/examples.test.mjs compiles and runs every example on the union,
  the compiler package's suite is 5178 pass / 0 fail with the new pins
  (presize 4, bulkcopy 5, simd 10, slices 6 + 3 hatch pins, the
  tests/syntax/slices.rho tour section extended), and the `slices/*`
  claimcheck probes stay green.

- **the file seam's examples run in the browser** — the examples gallery
  gains the file tools' own group: `87-cat.rho`, `88-wc.rho` and
  `89-grep.rho`, the three programs std/fs's header names as the seam's
  copy-me shapes, each with a Run button that works. A card's run binds an
  in-memory preview1 file root (the playground package's fs shim, the
  page-host answer to `rho run`'s `node:fs` shim and wasmtime's preopen)
  seeded with the `input.txt` the card carries in its own markup, so the
  browser answers the same bytes the command line answers over the same
  file — the site test holds the two hosts to that equality, byte for
  byte, through the CLI's real shim. The playground itself stays without
  a file system (the std picker's marking still gates std/fs and
  std/stream by name — a visitor-typed program there refuses exactly as
  before, now with the fs tier's own refusal spelling it); the curated
  cards are the fs-capable surface.
- **tuples and heap-element collections cross the host boundary** —
  the boundary value table grows five kinds, riding `RHO_ABI_MINOR = 2`
  and the section grammar's addition range: the **tuple** (edge code 15 —
  the anonymous positional struct spelled inline with its own layout
  records, `name, size, tag, count, (offset, EDGE)^count`; JavaScript
  maps it to the fixed-length array `[t0, t1, ...]`, element j at
  position j, a wrong arity refusing at the tuple itself), **Array[string]**
  (16 — the heap-element array over string objects, `string[]` both ways),
  **Array[S] over an exported struct or tuple** (17 — one EDGE for the
  element type, the element's own array converted element by element),
  **Map[K, V]** (18 — key EDGE then value EDGE) and **Set[T]** (19 — one
  EDGE). The copy law is one rule for all five: every crossing is a DEEP
  COPY element by element — a result read out of linear memory into fresh
  JavaScript values, a parameter allocated into the module's memory one
  object at a time — and no view ever exists over a collection (the
  typed scalar arrays' `[web.views]` mode is theirs alone). The
  validation law names the position: a wrong element is refused as
  `xs[j]`, a tuple's as `t.j`, a table entry's as `#N` with the key
  spelled `#N.key` — the whole tree checked before the first allocation,
  so a wrong tree costs one `TypeError`, never a half-built table. The
  **key law**: a Map's keys and a Set's elements must be kinds the
  module's hash table can hash and compare by content — the integer
  scalars, bool, char, string, Bytes — a composite or float key refuses
  (E0228's clause spells the fix: key the entries by a scalar or a
  string, or export the pairs as a plain struct); Map values and
  everything else recurse freely (`Map[string, Point]` as legal as
  `Map[i32, i64]`). A table PARAMETER builds through two new
  specification exports — **the table doors**, `rho_abi_table_new(tag,
  wide)` and `rho_abi_table_insert(obj, kLo, kHi, vLo, vHi, kStr)`,
  present exactly when a signature carries a Map or a Set (an import row
  carrying one needs no doors): the shell allocated by the module's own
  hash-table machinery (chapter 3's 40-byte layout, 16-byte slots — 24
  under the wide bit for an i64/f64 value), one insert per entry in the
  JS Map's order, the module's own hash, probe, growth and modification
  counter doing the work, and the doors' guards trapping with the
  kind-13 record (a tag outside 4..9, a wide bit past 1, a wide set) that
  the generated glue never meets — it validates the same shapes on its
  side and refuses as a `TypeError`. A table RESULT reads the live slots
  in the table's own slot order (hash order, deliberately unspecified —
  the same order rho's iteration answers, never the JS insertion order).
  A heap-element array parameter allocates through `rho_abi_alloc`'s new
  kind 14 (the 24-byte array object over pointer slots). The extern side
  reads the same kinds: a collection parameter decodes BORROWED (the
  host reads the live table or array during the call), and the extern
  RESULT set stays flat (the element-walking collections and the
  composite kinds are parameter-side only, the refusal now says so).
  The checker's boundary walk recurses the five kinds at any depth, the
  generated glue's descriptors and strict-tsc declarations spell them,
  and the refusals keep the set honest: an array over enum values, a
  nested Result, an Option inside an Option and a recursive shape stay
  outside (E0228's list updated). Every cell is round-trip-tested (the
  web glue's suite pins tuple, Array[string], Array[struct], Map and Set
  out and in, slot-order reads and the doors' slot builds end to end,
  leak-free), the seeded boundary fuzz hammers the five kinds with
  hostile shells, wrong elements named at their index and table
  position, lying `size` properties and wrong table classes through a
  JS mirror predicting the exact messages, and spec/abi.md carries the
  law: chapter 2's edge table (15..19, the alphabet 0..19 assigned),
  chapter 4's tuple row, chapter 5's five table cells with the copy,
  key, table-door and slot-order paragraphs, chapter 7's frozen export
  list naming the doors, and chapter 8's borrowed collection decode.
- **untyped light closures infer their parameter types from the body** —
  `fn(a, b) => expr` checked with no expected fn type no longer hits the
  inference wall when the body itself names the types: every use of a bare
  parameter must agree on one type, and the shapes that pin one are the
  binary or comparison operand beside a typed operand (`let f = fn(x) =>
  x * 2;` infers `fn(i32) -> i32` — the literal's own default; the other
  operand may be any expression the checker can type context-free, a typed
  capture included), the parameter as a method-call receiver (`fn(s) =>
  s.len()` pins `string`), and the tail expression's own type for the
  return (a zero-parameter `fn() => 42` infers `fn() -> i32`). The
  method-receiver shape races the concrete builtin surfaces — `string`,
  `Bytes`, `i32`, `i64`, `f32`, `f64`, in the builtins reference's own
  table order — every method the body calls on the parameter must exist on
  the survivor, and the first surface that carries them all takes it, so
  `s.len()` reads `string` (the string row stands ahead of the Bytes row)
  and `b.push(1)` reads `Bytes`; the generic rows (`Array[T]`,
  `Map[K, V]`, `Set[T]`, `Option[T]`, ...) sit out because their type
  arguments cannot be named from the closure alone, so a collection
  receiver keeps the pointed wall and the typed form spells the intent.
  A disagreement — two uses naming two different types — is one error
  naming both uses, each use's site riding the diagnostic as a secondary
  label; a parameter nothing pins keeps the pointed wall, the body never
  checks, and a call on the refused binding stays silent — the
  "value of type '<error>' is not callable" cascade is gone (the refusal
  is exactly one diagnostic, also for a binding refused by any other
  initializer). The expected-type path is unchanged (a fn-typed parameter,
  an annotated let, a return position, the generic-call and enum-method
  expectations, and the parameters-only partial scheme), the wall family's
  voice is rewritten for the new law (E0230 keeps the code; the honest
  walls stay where the body pins nothing or a generic call's parameter
  binds nothing), hover in the language server spells the inferred type on
  the closure's `fn` keyword (a new feature-parity pin holds it for a
  no-expectation closure), and the spec's closure chapter, the E0230 page
  and the site's spec port carry the law.
- **the threads tier's examples** — `examples/` carries the tier's two
  shapes as real jobs, both on the showcase's law (general capabilities
  only, no new language surface): `90-parallel-filter.rho` — the pool
  box-filters a 20x24 grayscale frame through the shared region and
  reduces the row-strips to one exact total — and `91-ring-pipeline.rho`
  — a producer/consumer pipeline on the bounded SPSC ring, worker 0
  pushing the mixed readings into the 8-slot ring, main draining it with
  the FIFO law checked in code and the exact i64 total reduced. Each
  file is the tier's dual-arm shape: the threads arm under
  `#[cfg(threads)]`, the serial baseline under `#[cfg(not(threads))]`,
  so the file compiles and runs under EVERY build — under a default
  build the serial arm answers (that is the browser card's run too),
  and a tier-declared build's `rho run --workers N` answers the same
  bytes through the real pool. The filter's map needs no pool size, and
  the examples say why: the strips distribute through the exactly-once
  claim (std/atomic's cas law), and the deterministic reduction folds
  the per-strip cells in strip order — the cells' contents and the
  fold's order are both the workload's own, never the scheduler's — so
  the total is bit-identical at every pool size; main additionally
  filters the same frame serially and refuses itself on any mismatch.
  The pipeline names its parties (the ring's law is one producer, one
  consumer): the worker calls the free functions (the worker law), main
  carries the `SpscRing` handle, and the backpressure parks both sides —
  the producer while the ring holds its 8 items, the consumer while it
  is empty. The acceptance holds the serial, the one-worker and the
  four-worker runs byte-identical: tools/examples.test.mjs compiles each
  file's threads build, runs the prebuilt module through the real CLI
  pool at workers 1 and 4 (three rounds per size, the run's own exit law
  carrying the leak check), and holds every run's stdout equal to the
  serial arm's — "filter=ok 20x24 chunks=6 total=58163" and
  "pipeline=ok items=64 cap=8 empty=0 total=2690197472", the lines the
  in-code pins under tests/examples/threads.test.rho replicate and hold.
  The site's examples gallery gains the threads group with both cards
  (the browser compiles each threads-off and runs the serial arm), the
  bilingual title map gains the two entries beside the three the IO
  landing owed (cat, wc and grep joined the gallery without their
  entries — the coverage pin they left red heals here), and the gallery
  chunk's budget re-records with the examples as the named mover.
- **the ordered map joins std; `ini`'s sections index** — `std/omap` moves
  from `@rho-libs/collections` into std (std ships 39 units now; the
  package catalog's std row grows it and the collections package keeps
  the rest), because `Map` and `Set` iterate in an order unspecified
  across toolchain versions and the ordered map is the one collection
  every program eventually needs — a std-only project now imports it with
  no second dependency. Beside the move the unit owns the unordered map's
  sorted reads: `sortedKeys(m, less)` answers the builtin table's key
  snapshot in key order and `sortedEntries(m, less)` the (key, value)
  pairs aligned with it, under the same strict weak ordering every omap
  operation takes — the stated order every report, export and
  deterministic test walking a hash table wants (the table stores no
  ordering, so it rides in as an argument; the twins never trap, an empty
  table answers empty snapshots). `@rho-libs/ini` builds the parse plan's
  section index — a `Map[Bytes, i32]` from the section name's bytes (the
  trimmed header name, hashed once) to its first position — so
  `getSection` reads in O(1) after parse: the per-header cost no longer
  grows with the section count (it was a linear `rangeEq` walk over every
  section collected so far, O(S²) per file, the std-algorithms census's
  examined-and-kept site — the plan-field rule that kept it is gone).
  Reopening a section stays insert-if-absent, so the insertion-order law
  is unchanged. The A/B (`lab/stdalg/run.mjs`'s inisec kernels, the
  before body compiled against the pre-fix snapshot, both sides gated on
  the same section count, best pass of eight interleaved): the before
  side's doubling slope climbs 1.61/2.70/3.51/3.33 while the after side
  holds 1.19/1.49/1.61/1.60, and S=1600 reads 10.97 ms before against
  0.83 ms after. The acceptance legs moved with it: the packages test's
  std-only acceptance project imports `std/omap`, the census record and
  note carry the re-measured row, and the site's std pages, capabilities
  row and FAQ answer the new home (the examples' leaderboard imports it
  from std).
- **raw triple-quoted strings** — `"""…"""` spells verbatim text: no escape is decoded,
  a line terminator inside is kept, and `${...}` carries no interpolation, so WAT, JSON,
  WGSL, regex and SQL embed without escaping. The one exception to verbatim: a `"""`
  inside is written `\"""` (a backslash directly before the quote that would open the
  closing delimiter stands for that quote alone), which also lets the value end next to a
  quote. Multi-line literals follow the C#/Kotlin indentation law — the closing `"""`'s
  own line carries the indentation whitespace stripped from every content line, blank
  lines exempt — with E0011 (raw-string-layout) refusing a line that breaks it. The
  formatter prints a raw literal as written, the site's highlighter and the VS Code
  grammar color it as a string, and the tree-sitter grammar parses it. A
  `tests/syntax/raw-strings.rho` fixture embeds a JSON document and a regex and reads
  them back byte-exact.


- **constant-time character access — every string carries an optional side
  index, and the byte surface joins the method table** (item 64) — a
  string object's layout gains one pointer word (STR_IDX at +20, data
  moved to +24): a side index mapping scalar positions to byte offsets,
  `null` while never built. `charAt`, `charsCount`-relative reads and the
  new `s.charIndexAt(b)` consult it, so indexed reads over a non-ASCII
  string are constant-time after the first. Non-ASCII literals (and every
  constant-pool twin) get their index AT BUILD TIME — an extra data
  segment the section loader patches into the slot before main runs — so
  a literal never builds an index at run time; heap strings build theirs
  lazily on the first non-ASCII indexed read (one decode walk to count,
  one to place — at most once per string, freed with the string by the
  drop walk, cleared by the in-place `+=` growths that move the bytes,
  and shared with the string's refcount so a retain carries it);
  ASCII strings never build one (the flag answers every read), and
  concatenation answers an unbuilt slot. The cost law: 4 bytes per
  scalar, built once, recorded in lab/results/strchar.json with the
  acceptance kernel beside it — the 10k-scalar CJK string indexed 10k
  times reads in ~34 ns/read median (~15 best) against the ASCII twin's
  unchanged ~0.4 (master's pre-item charAt walked the same loop at
  ~9.6 µs/read; the 10k×40 warm loop moves 5258.71 ms → 2.45 ms median,
  ~2100x, and charIndexAt's binary search holds 8.6 → 29.5 ns/read
  across n=1000 → n=30000 where a linear walk would grow 30x). The byte
  surface: `s.byteLen()`
  (today's `len()` under the byte spelling), `s.byteAt(i) -> byte` (the
  string's own UTF-8 byte, a located out-of-range trap past the end),
  and `s.sliceBytes(a, b) -> string` (the byte window copied verbatim,
  both bounds validated at creation, free to cut through a multi-byte
  scalar — bytes are bytes). The encoding library stays std/text's; the
  pins live in tests/syntax/strings.rho (the "héllo" byte values, the
  slice laws, charIndexAt's boundary/floor/end answers, and the
  both-surfaces-agree walk over a mixed string) and
  packages/compiler/test/str-char-access.test.ts (the literal pool's
  build-time index, the build-at-most-once page pin, the free-and-clear
  on in-place growth, the recycle round).
- **std/parallel — the bounded SPSC ring** — the threads tier's queue over
  the shared region: one producer, one consumer, raw i32 words through two
  monotonic counters (head, the items ever pushed; tail, the items ever
  popped) and `cap` slots at the layout `ringInit` writes
  (`base + 16 + (i % cap) * 4`; a capacity below 1 clamps to 1, so every
  law stays total). The futex patterns carry both blocking directions,
  each keeping both of its laws: the handoff — a crossing stores its
  value or counter first and notifies second, so no wake loses its event —
  and the generation counter — a party parks on the counter value its
  blocking decision read, never on a fresh load, because parking on a
  value read after the decision can wait out the very pop that answered it
  and deadlock both parties (the counters are the generations; the stress
  rounds caught exactly that shape in the first cut, and the fix is the
  law now stated in the unit header and both functions' docs). `ringPush`
  parks a full producer on the tail cell, `ringPop` parks an empty
  consumer on the head cell, `ringLen` answers a tail-then-head occupancy
  snapshot, `ringCap` the stored capacity, a party started before the
  program's main (the pool spawns first) parks on the capacity cell until
  `ringInit`'s store-and-notify lands, and `SpscRing`/`ringAt` carry the
  main-side handle twin whose methods fold to the free functions — the
  parties call the free functions, the worker law. The acceptance is the
  100k exchange: worker 0 pushes 0..99999 through a 64-slot ring, worker 1
  pops all 100000 holding each value against its position (any lost,
  doubled or reordered item breaks the out-of-order count), and main pins
  count=100000 with the exact i64 sum 4999950000 after both done flags —
  `rho run --workers 2` through the real pool, one hundred stress rounds
  and the suite's five green with the run's own exit law carrying the leak
  check (workers cannot allocate; main allocates nothing but the printed
  lines). The ring driver (`std/tests/parallel_ring_api.rho`,
  tools/parallel.test.mjs) pins the fast paths single-threaded and
  leak-free, the unit's tagline grows the ring with the site's parallel
  tagline (English and Chinese) moving in step, and the ring completes the
  item the heap statistics started: the todo carries no SPSC entry.
- **the canonical-flat boundary — `[abi] canonical = "flat"`** (item 125
  slice 2, second chunk) — the manifest's `[abi]` table gains `canonical`,
  spelled `"off"` (the default, byte-identical builds) or `"flat"`; an
  unknown key or value refuses at the manifest naming the key and the two
  spellings. Under `flat`, every root-module export whose signature
  carries a flat-eligible composite crosses on the FLAT wire: a struct
  one wasm value per field in declaration order, a boxed enum the i32
  tag word plus one value per payload slot of the widest variant's
  layout — within a sixteen-slot budget, every slot a boundary scalar
  (the integer/float rows at their wasm widths, bool and char as i32
  words), an enum's payloads POSITIONALLY UNIFORM (slot j the same
  scalar type in every variant that carries one, so one layout serves
  all), and a flat result always answering the widest arity (a
  payload-less variant reads zero slots). Everything else keeps the
  pointer wire: an `#[export]`-annotated type (class handles cross by
  pointer), an Option or a Result (their all-scalar spellings are inline
  enums the boundary refuses outright, and the boundary-legal ones carry
  a heap or composite payload), a composite with a rich or nested field,
  and anything past the budget. The build records the fourth
  build-policy name `canonical-flat` in the section's capability list —
  the export rows still describe the SHAPES (the same heap-form records,
  the generated declarations and the JS API unchanged), the policy row
  is what says the WIRE is their flat expansion, and a host that does
  not implement it refuses a module carrying the name rather than call
  the flat wire with the heap convention. THE DOOR: the build sets a
  thunk in front of each flattened body — the module's first wasm-side
  kind-13 emitter — validating the flat slots IN WASM before the first
  byte moves (the tag against the declared variant count, a narrow
  scalar against its range with the range's top or floor the refused
  bound, a char against the surrogate holes, every rich parameter
  span-checked header-then-payload with the span's start and the refused
  length in the record), writing the boundary declaration's site into the
  offset cell, then constructing the heap object the body reads and
  unpacking the object the body returns into the flat slots. A
  generated-glue host never sees these traps — the glue validates the
  same shapes on its side and a wrong call refuses as a `TypeError`
  naming the export and the parameter without crossing (the trap record
  stays clean, the heap stays empty) — while a raw host that skips the
  checks meets the kind-13 record instead of a silently corrupted read:
  the checks are the module's own law now, not the glue's courtesy. The
  glue marshals the flat wire both directions (the struct's slots from
  the plain object's fields, the enum through a per-export helper taking
  the variant name or the tagged object to tag plus slots, the flat
  result read back into the same JS shapes), and the default build
  generates the heap-form glue untouched. spec/abi.md carries the law
  (chapter 5's "The flat boundary" and "The flat door" beside the
  composite law, chapter 2's policy list naming all four build policies,
  the kind-13 row already spelled), docs/capabilities.md re-renders the
  fourth policy, and the pins hold: the default ("off") build stays
  byte-identical to the pre-flag builds on flat-shaped sources (the
  drop suite's byte pins re-verified from real builds), the flat build
  genuinely differs. Tests: the compiler suite grows canonical.test.ts
  (11 checks — the wire both directions, the byte-identity leg, the
  policy row with deep-equal export rows, the boxed-enum slots, the
  kind-13 tag/range/signed/char traps with the record's cells read, the
  span door over a live string, a wild pointer and a corrupt length, and
  the two eligibility keeps), the cli suite grows flat-glue.test.mjs
  (5 checks — the round trips through the generated glue with the
  instance left clean, the JS-side refusal that never crosses, the
  declarations' unchanged shape spellings, the default heap-form glue,
  the manifest refusals), and the standing suites re-pin (traps, abi,
  traplaw, e2e, export-attribute, capabilities, drop's byte pins, the
  conformance file). The union's riders fixed in this landing:
  std/wasm's rho-side reader and the hand-built wasm_api fixture now
  spell the import row's trailing optional cell the optional-externs
  landing added (the row ends 0 for the ordinary import, 1 plus the
  `rho_optional` slot for an optional one; the rho decode refused every
  section carrying an import, and AbiImport carries `optionalSlot` —
  the replay leg pinned it, the load-skipped union re-run had hidden
  the gap), and the charter's preamble counts thirteen kinds now (the
  preambles test's count words with it).
- **variadic functions — a trailing rest parameter, the spread call, the
  heterogeneous print family** (item 73) — `fn f(a: i32, rest: T...)`
  gathers the call's remaining arguments into one array the callee owns
  (`rest: Array[T]`, every array surface working on it), the element type
  homogeneous and inferred from the gathered arguments (a bare name that
  names no visible type introduces the function's own parameter; a
  disagreement refuses naming both types, an empty tail is an empty rest
  for a concrete element and the cannot-infer valve for an inferred one).
  The call site spreads an `Array[T]` or a `Slice[T]` as its last argument
  (`f(prefix, xs...)`), the source read never consumed, prefix and spread
  gathered into one array in written order; a spread with an argument after
  it, a parameter after the rest, and a spread to a non-variadic callee are
  pointed syntax/checked refusals, and closures, externs, trait
  requirements and defaults refuse the carrier. Overload resolution reads
  arity windows: the fixed member wins at its own arity, a variadic member
  matches every count at or above its required prefix, the tail ranking
  against the rest's element. `print`/`println`/`eprint`/`eprintln` are
  heterogeneous builtins of any arity — each argument through its own law,
  one space between operands, `println` newline-terminated, nothing packed
  and nothing allocated (the exact bytes pinned at `println("a", 1, 2.5,
  P { x: 1 })` writing `a 1 2.5 P { x: 1 }`). The zero-alloc refinement:
  a callee that never stores `rest` receives a `Slice[T]` view over the
  caller's storage, so a spread-only call site files zero allocations (the
  alloc-log's two-hundred-call run reads one build — the source literal's
  own — against the storing form's 201). The boundary: `#[export]` of a
  variadic `pub fn` records the gathered array as its last row (the
  grammar's optional variadic-exports record, kind 12 (the panic hook's
  flag record took 11), written only when non-empty with a clear
  must-understand bit), the raw declarations keep
  that row for direct hosts, and the glue spells the JS rest parameter
  (`...rest: T[]`), validating each element; an inferred element refuses at
  the boundary and an export never refines. The editor surfaces carry the
  source shape (signature help's `rest: i32...` with the gathered tail
  naming the rest slot, hover and the formatters spelling the element),
  the syntax index carries `tests/syntax/variadics.rho`, and the
  claimcheck registry grows the variadics probes beside the zero-alloc
  refinement's custom pass.
- **the bundler tools point at the `.rho` line, remember their compiles, and
  hot-swap a running program** — every host's refusal now carries the
  structured position beside the message: esbuild's `errors[].location`,
  webpack's `loc` on the reported error (copied onto the wrapper error the
  stats JSON reports, so every editor problem matcher reads it), and the
  vite build failure's rollup `loc`/`frame`/`id` — the .rho file, the
  1-based line, the 0-based column and the line's own text, resolved into
  the diagnostic's own module (an imported unit's error points into that
  unit's file). One compile cache under `.rho-cache/` beside the project's
  manifest serves every host that compiles a `.rho` file — the CLI's build
  and run, the register, and the vite/esbuild/webpack loaders — keyed on
  the toolchain version and the compiler's ABI pair, the root source's
  hash, the manifest's hash, the mode, the resolved emit options and the
  std setting, with the whole recorded import closure re-hashed on every
  lookup: a hit answers the same bytes plus the re-read unit list (which
  feeds the watch graphs, the debug glue's source table and the per-unit
  declarations), a failure is never cached, and a corrupt or raced entry
  is a miss — a warm session compiles a project once per load instead of
  n+1 times. Every `.rho` under the host's root gets its `.d.ts` at
  buildStart from its own cached compile — a fresh checkout type-checks
  before the first build touches a `.rho` import — and `rho dts --project`
  is the same pass for CI. The vite dev server hot-swaps instead of
  reloading: `handleHotUpdate` recompiles the edited root or unit, a
  refusal rides the error overlay (file, line, the compiler's own words)
  and declines the update so the page keeps its running module, a success
  clears the overlay, announces `rho:hot` on the dev server's channel and
  re-runs the affected glue modules, whose self-accept swaps a fresh
  instance into a shared hot cell the page's held export bindings dispatch
  through (the registered writer carries over). Dev serves the wasm from
  the plugin's own middleware as a content-addressed URL asset
  (`application/wasm`) and SSR reads the cache's on-disk copy — no base64
  and no per-byte decode loop anywhere. `main` rides the glue's own
  wrapper in every embedding flavor (validated like any other method,
  inside the debug carry's try/catch, so a debug build's trap in the
  program body renders with its rho location). An installed `rho build
  --lib` package passes the build-time ABI gate before any glue is
  served: a package whose `rho.abi` major differs from this build's
  `@play-rho/runtime`, or whose minor is newer than the runtime's, fails
  the build naming both pairs and the fix — stricter than the reader's law
  on purpose, because a build controls both sides.

- **`std/toml` — the manifest's format reads in rho** — a TOML 1.0.0
  parser, writer and structural equality beside `std/json`, written in rho:
  `parse(text) -> Result[TomlValue, ParseErr]` over the document model
  (tables, `[[array-of-tables]]` headers, inline tables, dotted keys, the
  four scalar types with their literal forms — basic, literal and
  multi-line strings with every escape, decimal/hex/octal/binary integers
  in the signed 64-bit range, floats through std/parse's exact
  decimal-to-double conversion, booleans — and datetimes as their exact
  literals), positioned errors naming the line and column, and the
  specification's table rules enforced at parse time (a header defines a
  table once, super-tables may arrive after their children, inline tables
  are closed, `[[t]]` grows only by its own header, duplicate keys refuse
  however they are spelled). `TomlValue.get(path)` walks dotted paths with
  quoted segments; `format(value)` and `formatDoc(table)` write the
  canonical style the manifests are written in — scalar entries first in
  key order, then the sections, floats in the shortest round-trip form —
  and `formatDoc(parse(text))` is a fixed point that reparses equal.
  `encode[T]`/`decode[T]`/`parseAs[T]` carry rho values across the tree
  through the synthesized `json.ToJson`/`json.FromJson` impls where the
  types fit (a `Json.Null` refuses — TOML has no null — and a datetime
  refuses the tree). The conformance corpus is the official toml-test
  1.0.0 set, vendored under `std/tests/fixtures/toml`: all 156 valid
  documents parse to their `.json` trees and all 259 invalid documents
  return a positioned `ParseErr`, byte-exact through a generated driver
  (no network at test time); every `rho.toml` in this repository parses
  and re-formats to the fixed point; the site's unit page and the
  claimcheck probe reading a manifest's `[dependencies]` land with it.

- **the panic hook, and error context** — `setPanicHook(fn(trap: TrapInfo))`
  records a function the runtime calls on every trap before the exit:
  `TrapInfo` carries the kind, the message, the source location and, in a
  debug build, the frames innermost-first; the hook may log, flush, or end
  the process with its own code through `std/process.exit` (which throws
  `RhoExit` on embedder hosts), and a trap inside the hook ends the run
  immediately; re-registration displaces the previous hook silently. The
  hook rides the ABI's record grammar as a kind-11 record with a clear
  must-understand bit at abi 1.1 — an older reader skips it by the
  grammar's own law — and a build that registers no hook emits no record:
  without the hook the program's bytes are today's. Error context is the
  library answer: `std/error`'s `Context[E]` wraps an error with a
  message, `err.context("reading config")` converts through the same
  `From` surface `?` already consults, and `Show` prints the chain
  newest-first (`staging: reading config: Missing`) through however many
  `?` hops the error took. The site's debugging page shows the hook in
  en and zh, the ABI conformance suite reads the new record through the
  spec-only parser, and claimcheck carries the hook and chain probes.

- **the IO traits and the host seams** — std grows the surfaces a program
  reads and writes through. `std/io` is the trait layer, pure rho:
  `Reader`, `Writer`, `Closer` and `Seek` (`mut self` methods through
  bounds and `dyn` objects alike), the positioned `IoError` they answer
  (`NotFound`, `Access`, `Exists(pos)`, `NotDir`, `IsDir(pos)`, `Io(pos)`,
  `WouldBlock`, `BadFd`, `Other(errno)`, read with `errMsg`/`errPos`
  without a `match`; a refused call moves nothing and nothing traps), the
  free functions generic over them (`readLine` — the clean end is
  `Ok(None)`, never confused with an empty line — `readLines`, `readAll`,
  `copy`, `writeAll`) and the adapters (`bufReader`, `bufWriter`,
  `bytesReader`, `bytesWriter`, `limitReader`, `countingReader`,
  `multiWriter`, `discard`). The host surface is WASI preview1, declared
  `extern "wasi_snapshot_preview1"` in exactly two std units and nowhere
  else: `std/stream` (fd 0/1/2 — `stdin()` a buffered `Reader`,
  `stdout()` and `stderr()` the sinks) and `std/fs` (`File`, a
  `Reader`/`Writer`/`Closer`/`Seek` over one descriptor; `open` and the
  one-call helpers `readFile`, `readText` (UTF-8 validated), `writeFile`,
  `appendFile`, `stat`, `exists`, `remove`, `mkdir`, `mkdirAll`,
  `listDir`, `rename` — paths relative to the host's root). The compiler's
  `rho_abi` section records the two tiers (`wasi-streams`, `wasi-fs`) a
  module's imports carry, and a host binding no fs shim refuses the module
  by name at instantiate (`RhoFsUnavailable`, naming the functions and the
  cure) instead of a bare missing-import trap; the checker's seam law
  resolves the raw address vocabulary only at the two seam units. Hosts
  bind the same functions: wasmtime natively (the preopen is the root),
  `rho run` over the process's stdio and working directory, `rho test` in
  a temporary directory it removes, the CLI's `node:fs` byte shim for
  embedded and test hosts. The builtin `readLine()` answers
  `Option[string]` now — `None` is end-of-file, `Some("")` the empty line
  — and `binary/io`'s cursor objects read through any `std/io` `Reader`
  (`overReader`). The std suite pins the whole surface: the trait laws
  over the in-memory adapters, the standard doors through the host shim,
  and the file seam's round trips, seeks, appends, metadata, listing and
  every positioned refusal over a seeded root (the acceptance's `cat`,
  `wc` and `grep` are examples 87–89, byte-identical under `rho run` and
  wasmtime — the engine-parity sweep binds the fs tier on both legs, a
  seeded temp root each, and its fast subset pins the three tools and the
  std/fs driver under both engines; the shim answers preview1's own errno
  numbers and the spec's filestat and dirent record layouts, so the same
  filesystem state names the same number under every host).

- **`defer` — the block's deferred actions** — `defer <call>;` and `defer
  <assignment>;` register an action the enclosing block replays at every
  exit: the block's natural end, every `break` and `continue` it surrounds,
  every `return`, and a `?` that leaves the function — the same exit walks
  the frame's release walk (and so `impl Drop`) rides. The actions run
  last-registered first, innermost block's actions first when several blocks
  leave together; a loop body's `defer` registers per iteration, so each
  `continue` and `break` ends exactly its own pass; a registration covers
  only the exits that follow it. The arguments evaluate at the `defer`
  (Go's law): a call's receiver and arguments, an assignment's value and its
  target's base object and index compute once, when the `defer` line runs,
  and every exit replays the action over those captured values — a binding
  captured by a `defer` stays fully usable after it (reads retain, nothing
  moves). A trap runs no deferred actions under the default panic mode, the
  same law `impl Drop` states. The checker refuses the shapes with no
  capture to replay (a bare non-call expression, a `let`, a control
  transfer), a unit-typed operand (the exits would re-run it instead of
  replaying a capture), a deferred call leaning on parameter defaults (the
  defaults would evaluate at the exits), and a later binding that would
  shadow a deferred assignment's variable target (the exit-time write would
  land in the shadow). The LSP offers the keyword beside the other
  statement keywords and its analysis walks the deferred statements; the
  formatter prints the form back. The law lives in
  spec/reference/statements.md's "Deferred actions: `defer`" section; the
  runnable pins are tests/syntax/defer.rho (compiled, run, leak-checked and
  formatter-clean by the syntax index), the examples' 88-cleanup.rho with
  its tests/examples/defer.test.rho suite, and the claimcheck probes for
  reverse order, the exit kinds, per-iteration replay and evaluation at the
  defer.

- **optional externs with a rho fallback; the extern parameter side gains
  the export boundary's kinds** — `extern "ns" optional fn ...;` declares a
  host service the program can live without. An optional extern contributes
  NO wasm import: the module declares one funcref table over the kept
  optional externs' signatures and exports it as `rho_optional` (the section
  grammar gains the import rows' optional cell and the table export kind),
  the loader writes the pairs the host binds into the table after
  instantiation — through `@play-rho/runtime`'s `wasmBridgeFunction`, since
  a plain JS function is not itself a funcref — and a host that binds none
  of the group instantiates the module anyway. A call to an unbound slot
  traps before the dispatch with a record naming the extern
  ("unbound optional extern 'ns.name'") at the call site, and the program
  probes instead of calling blind: `externBound("ns", "name")` answers
  whether the pair is bound, so the fallback is one `if` away, and a build
  carrying an optional extern records the `optional-externs` capability.
  The extern parameter side, meanwhile, takes the export boundary's set
  through the runtime package's converters: the typed scalar arrays
  (`Array[i32]` crosses as an `Int32Array` — a live view over module
  memory in the `--web` glue's wrappers, a fresh copy in the
  `typedExternImports` convenience layer) and the composite kinds — a
  struct a plain object, an enum the variant name or the tagged object,
  `Option[T]` the inner value or `null`, tuples as structs — decoded under
  the borrow law (the host reads during the call; the objects recycle when
  it returns). A Result parameter refuses (an Err arm has no receiving
  mapping on the extern side), a parameter's shape runs the export
  closure's walk (E0227/E0228, the path spelled), and the results stay
  flat. The generated declarations spell both sides: the optional property
  in the imports interface, the composite shapes and the typed-array
  unions in the parameters. spec/abi.md carries the cells (the grammar, the
  kind-12 trap row, the extern protocol, the export name), and the extern
  suite, the runtime suite and the web-glue tests pin every law.

- **the float literal fit law, and four reserved words** — a float literal
  whose digits round (IEEE round-to-nearest, ties to even) to infinity, or
  a non-zero literal whose digits round to zero, is a compile error (E0234,
  page in docs/errors.md) naming the two nearest representable neighbors,
  with `inf` and `0.0` spelled explicitly — `1e999` and `1e-400` refuse
  where they used to compile to `inf` and `0.0` silently, while `1e308` and
  `1e-308` compile; the same law holds at `f32` for a literal that fits f64
  but not f32, and it reaches every literal position (a binding, a const
  initializer, a default parameter, an array element, a match pattern at
  the scrutinee's width, an overload adaptation at the chosen width). The
  width is the literal's own: a suffix decides, an expected `f32`/`f64`
  types an unsuffixed literal, and without either the literal is f64.
  Alongside, `ext`, `async` and `await` join `derive` as reserved
  words — keywords of the lexer, refused in every position an identifier is
  expected with a pointed diagnostic naming the construct each is saved for
  (the ext extension impl, the async/await call forms)
  — so the roadmap's unwired constructs cannot drift into use as identifiers
  before they land; `defer` was among them when this entry landed, and its
  statement above wires the word, so it leaves the reserved set with its own
  entry.

- **the synthesized `Clone` — the deep copy** — `x.clone()` answers a value
  that shares no heap object with `x` (assignment stays the retain). The
  compiler synthesizes the copy on demand for every type whose members
  themselves carry the law, exactly as it synthesizes a Show printer or a
  structural `Eq` walk: every primitive copies (a string's pointer moves
  with its retain — immutable, so sharing IS a deep copy); `Array`, `Map`,
  `Set` and `Bytes` build a fresh container and clone their elements; a
  heap struct, enum or tuple rebuilds member-wise, composite members
  dispatching through their own `clone` (self-referential shapes resolve by
  name); value structs, fixed arrays and inline enums copy flat. `Clone` is
  a compiler-provided trait (`fn clone(self) -> Self`), a `T: Clone` bound
  materializes the walk like a `T: Show` bound, and a user `impl Clone for
  T` declared anywhere in the module wins — over the synthesized walk and
  over a member refusal alike. The never-copy shapes refuse with their own
  pointed wording: closures and function values (the value is its
  environment), `Weak` (upgrade first), slices (clone the owning
  collection), trait objects (`Clone` only through a `Clone` supertrait,
  which the language does not carry yet), and a fixed-array receiver
  (assignment is already the member-wise copy). A member that refuses the
  walk refuses the owner's `.clone()` naming the member and the two ways
  out — a user `impl Clone`, or another member type. The editor surfaces
  ride the checker's `cloneDefaults` set (dot-completion and hover beside
  `eq`/`cmp`'s); the alloc-log counters pin the copies in the compiler
  suite's clone-synthesis tests, and the `tests/examples` clone suite holds
  the deep-copy computation to its exact values (spec/reference/types.md's
  "The deep copy" section states the law).

- **build-time constants and build identity** — a `const NAME: T = …;` may
  be overridden at build time: `rho build --set NAME=value` (repeatable, and
  on `rho run` and `rho test`), `[build.define] NAME = "value"` in `rho.toml`
  (the manifest's record of the overrides, so a rebuild with the same inputs
  is the same bytes), and `define: { NAME: "value" }` on the vite, esbuild
  and webpack plugins and the register hook, layered over the manifest's
  table per key. The value is a literal (int — decimal, hex, octal or
  binary, range-checked; float; bool; string, verbatim) checked against the
  declared type at compile time: a mismatch is a compile error naming both
  the constant and the value (E0233, page in docs/errors.md), and an
  override of a constant the source does not declare is a warning naming the
  name (W0214). The synthesized literal becomes the initializer, so both
  const families (the source-inlined scalar literal and the folded
  aggregate/expression family) carry the build's value to every use site —
  a git hash, a build time, a version. The defines are identity inputs: two
  builds of one source with the same table are byte-identical. Alongside,
  `--build-id none|content|hash|<string>` (default `none`, the byte-identity
  law) records a build identity into the `rho_abi` section's new trailing
  field (ABI v9): a literal verbatim, `content` as the SHA-256 over the
  compile's source plus the defines, `hash` as the SHA-256 over the module's
  pre-section bytes (changing the section and nothing else, by
  construction). `rho run --build-info` prints the identity (of a compile or
  a prebuilt module), the generated glue reports it on its module object
  (`buildId`), and `abi.json` repeats it under `abi.buildId`; the field is
  spelled in spec/abi.md's section grammar, and std/wasm's conformance
  reader reads it (its `RHO_ABI_VERSION` moves to 9 with the grammar).

- **the trap law** — a trapped instance stays safe, and its leak is counted.
  Every runtime kernel traps BEFORE it mutates a memory structure (the
  allocator's grow path, a push's buffer swap, a map's rehash, the
  disposal/trace/alloc-log table reservations), so after any trap the free
  lists and every RC header are valid and the same instance answers further
  calls correctly (the trap record itself stays pending across those clean
  calls — write-on-trap, cleared only by `main`'s re-entry). Every export
  entry (`main` and
  every `pub fn` export) records the live-object count in its prologue, and
  after a trap the new specification export `__rho_trap_leaked()` — in every
  module, beside `__rho_live_objects` — answers the difference: the trapped
  call's surviving allocations, an upper bound the host reads through
  `trapState() -> { kind, leaked }` on the compiler's host API and the
  generated web glue (item 94's `memory.stats()` reads the same record). The
  guidance lands with the number: logical invariants may be broken, so a
  stateful kernel is re-instantiated after a trap and a stateless one may
  continue; resources held only by locals (files, handles) leak until
  unwinding lands. The laws are pinned in spec/internals/memory.md and the
  guide's debugging page, and by real programs trapping inside a push, a
  set's overwrite drop hook, a rehash and a sort's permutation, each
  continuing on the same instance with exact outputs and an exact leaked
  count.
- **the spec preambles** — the charter states the behavior laws the
  reference assumes. `spec/charter.md` gains "What the language defines"
  (arithmetic wraps in the default build — the two's-complement edge with
  the byte's modulo-256 mask — while a debug build traps at the crossing;
  the numeric casts truncate and saturate; every checked failure fills the
  six-word trap record whose kinds are the ABI's table; and the sandbox has
  one doorway to undefined behavior, the `*Unchecked` spellings used
  outside their proof, with everything beyond the sandbox the host's word)
  and "The determinism law" in its two layers (same compiler and same
  inputs answer the same bytes, correctness judged by tests rather than
  cross-version byte comparisons; one artifact answers the same on every
  engine the matrix measures, with floating point following the engine's
  IEEE arithmetic under the tier law and the hash collections' slot order
  deterministic within a toolchain and unspecified across versions).
  `spec/reference/types.md` states the float literal's value law (the IEEE
  round-to-nearest of its digits at the type's own precision), and
  `spec/style.md` gains the string-building rule: hot concatenation rebinds
  through `+=` or gathers and joins — never a chained self-rebind, the
  quadratic shape — citing the lab records that measured the amortized
  in-place append and the per-character cost of the interpolated append.
  `tools/preambles.test.mjs` is the freshness pin: the preamble's wrap
  values compile and run through the real pipeline, the charter's trap-kind
  count stays in step with `spec/abi.md`'s table, every unchecked builtin
  row keeps its sandbox sentence, the hash-order and byte-identity
  sentences stay tied to the sections they point at, and the style rule's
  cited records still state what they are cited for. The site's style page
  regenerates from the same `spec/style.md` through the site's build.
- **synthesized `Eq` and `Cmp`, and `derive` as a reserved word** — a
  struct, enum (payloads included, `Option`/`Result` and the inline and
  value layouts with them), tuple and value struct whose members themselves
  carry the law now compare and order with no source impl: the compiler
  synthesizes the structural walks on demand exactly as it synthesizes a
  Show printer. `==`/`!=` compare member-wise; the ordering operators
  compare lexicographic in declaration order, enums by tag then payload;
  a member with no law (a map or set field, a string under `<`, a function
  value) refuses the owner's operator naming the member, and a user impl
  declared anywhere in the module replaces the walk outright. The map/set
  key law and `==` agree: the key table's field-walk hash and the
  synthesized equality spell the same member sequence, so a value that can
  key a table is a value `==` can compare (the E0231 user-`impl Eq` wall
  stays — a user equality and the table walk could disagree). Tuples order
  now (they were equality-only); a tuple element carrying an impl
  dispatches to it under `==`, while `Array[T]` keeps the inline element
  law and still refuses struct/enum elements. `derive` is a reserved
  keyword — the lexer carries it and every identifier position refuses it
  with the pin the word is saved for ("reserved for a future `#[derive]`
  pin"; the attribute itself is not wired yet). The language server offers
  `eq`/`cmp` on types whose walk it materialized, hovers the walk's law
  signature, and colors the keyword; the grammar and the playground
  highlighter color it with the keywords.

- **std/memory — the heap's statistics** — the question "how much heap is my
  program using" has a surface. The allocator keeps counters beside its free
  lists (allocations, deallocations, live bytes, the high-water mark, the
  per-size-class histogram) in a bump-reserved region; every module exports
  the read-side as six specification functions (`__rho_stats_allocs`,
  `__rho_stats_frees`, `__rho_stats_live_bytes`, `__rho_stats_high_water`,
  `__rho_stats_pages`, `__rho_stats_hist`) beside `__rho_live_objects`, and
  the identity is the allocator's own: `allocations - deallocations` answers
  the live counter at every pause, so the exit-time leak check and the
  statistics agree by construction — a clean run reads zero everywhere, a
  leaking run names its leak in both voices. `std/memory` is the
  program-facing surface (`stats()`, the scalar readers, `classCount(i)`);
  the scalar readers allocate nothing and need no host group. `rho run
  --mem-report` prints the totals after the run — under a failure too, the
  memory surviving a trap — with one line per class still holding live
  objects. The exports ride the export table the `rho_abi` section already
  keeps (no new record kind), the browser playground and the docs pages
  serve the unit through their std layers, and the dynamic-core shape reads
  the counters through the shared core. Item 94's ring half stays in the
  todo.
- **the ergonomics batch** — the eight small walls a user hit in the first
  week come down. Collections built without any type information refuse
  with E0232 naming every fix (`Array.new[C]()`, `Array.new(count, fill)`,
  an annotation on the binding; `Map.new[K, V]()`, a keyed or annotated
  `{}`/`Map.new()`), the LSP offers a quick fix that annotates the binding
  with the diagnostic's own example and the edited program compiles, and
  nothing defaults silently to `i32`. A tuple bound through `let mut`
  destructuring (`let mut (a, b) = …`) declares writable names — the
  binding is the mutability, the tuple is still a value, and the
  formatter's printers keep the binding's `mut` (both had dropped it,
  silently changing the AST). `byte`, `u16`, `i8` and `i16` widen into
  generic argument positions, collection element positions and `push`
  (`u32`/`i32` into `i64`), the lossless widening call boundaries already
  apply, so a `Bytes` → `Array[i32]` build reads without an `as` chain.
  `Map.getOrInit(key, build)` takes a zero-parameter closure evaluated
  only on a miss — on a hit nothing runs and nothing prints — and stores
  its answer under the key. `Map.set` of an existing key during iteration
  replaces in place (the iteration order law is unchanged) while
  new-key insertion during a walk still traps. The immutable-binding
  refusals point at the declaration — the `E0218` mutator, index-write and
  field-write spans name the `let` the fix edits, where the diagnostic's
  own "change its declaration" note lives.
- **the prettier plugin** (`packages/prettier-plugin-rho`) — `.rho`
  formatting through prettier: the plugin declares the `rho` language
  (extension `.rho`, editor language id `rho`) and is a thin client over the
  canonical formatter — a parser that runs the compiler's `formatResult` and
  a printer that emits exactly that text, so its output is `rho fmt`'s byte
  for byte and formatting it again changes nothing. The unplacedComments law
  holds at the plugin boundary as it does for `rho fmt`: a parse error or a
  comment the printer cannot place hands the source back untouched, never
  dropped. The repository carries a `.prettierrc` naming the plugin, and
  `prettier --check examples` is a fast-suite leg
  (`tools/prettier.test.mjs`) alongside the VS Code agreement leg — the
  language server's `textDocument/formatting`, the formatter the extension
  drives, answering the plugin's bytes. Both old contracts (fixpoint,
  parity) are pinned over every `examples/` and `std/` `.rho` file in the
  package's own suite, through real prettier invocations, with the parity
  leg also taken through the real `rho fmt` command. The plugin rides the
  publish gate's public list; the root README's tarball recipe packs ten.
- **the borrowed-receiver surface** — a mut method's receiver generalizes
  from a plain binding to a place: a chain of field, heap-index and `get`
  steps over a `let mut` root (`grid.rows[r].cells.get(c).bump()`), the
  checker resolving the chain to its root binding and step path, the
  lowerer borrowing that one heap slot and routing the writes back; the
  refusals keep the lost-write law (a chain with no root binding, a slice
  element step, a step into a moved value, an immutable root) with the
  bind-the-step-first fix in the message. `mut self` lands on the value
  structs and inline enums (the group ABI: members in as flat locals, the
  final members out as extra results written back through the place) and
  on enums, whose mut body may reassign the whole `self` to a new variant
  of the same enum — the boxed layout constructs the new payloads first,
  releases the old variant's heap slots, and rewrites tag and payload
  words into the borrowed slot in place. Mutating requirements dispatch
  through trait bounds (static, the impl's receiver mutability required
  to agree with the requirement's) and through `dyn` (the vtable thunk
  takes the box as a borrowed view, so a call through the object mutates
  the box the binding still owns). A method value of a mut method is a
  closure over the binding's shared cell — the same rooting law a call
  lives by; every other root refuses. And the borrow-sandwich pass learns
  the read-only user call: a callee whose receiver parameter provably
  never escapes (every mention borrow-shaped, no store, every direct site
  a dup-over-live-local window) rides the borrowed ABI — the parameter
  enters `borrowedRecv`, the site's dup and the frame-end drop delete —
  so `self.report()` inside a mut body costs zero RC operations where it
  cost a dup-plus-drop pair; bodies reachable through the function
  reference table keep their owned ABI, and the trap-parity and
  RC-balance verifiers judge the rewrite. The rcborrow A/B record
  (lab/results/rcborrow.json) gains the read-only row.
- **the const-receiver refusal completes the mut place law** — a mut call
  whose receiver's root is a constant now refuses under `E0218` for every
  receiver carrier: the value-struct and inline-enum group ABI (whose
  place walk answered no error for a constant root, so
  `const p: Point = …; p.bump()` compiled and silently lost the write)
  joins the heap-pointer and builtin-mutator walks that already refused
  it, all three with the identical message and the bind-first fix
  (`let mut c = <the constant>; c.bump();`). The immutable-`let` and
  parameter roots of a group receiver keep their own voices beside it,
  the `docs/errors.md` E0218 row names the constant root and its fix, and
  a value-struct fixture's constant binds into a `let mut` to take the
  write while the constant's own reads stay at the static value.
- **the wall-pin load guard** — the fast suite never asserts wall-clock
  against a loaded machine, on three layers, every guard's decision law
  pinned by tests that drive it with synthetic numbers (no real sleeping,
  no live-load dependence). The wall pins (`packages/compiler/test/wall-pins.ts`,
  behind `constprop.test.ts`'s perf pin and `scaling.test.ts`'s cadence and
  ceilings) run five guards: the fixed-kernel calibration gate and the
  churn probe they had, plus the mid-pin re-validation every timed pin now
  pays immediately before it asserts — the 1-minute load average against a
  saturation bar, a kernel re-read, the pin's own round times
  spread-checked, the gate's probe re-run against its gate-time floor —
  and a bound that breaches skips on load or re-measures once on a
  re-validated quiet clock before it throws, so the ceilings still bite a
  real regression on a quiet machine. The scaling gate also anchors its
  probe compile against the compile's own quiet reference — the guard for
  same-priority load that leaves the calibration kernel at ~1.0x while
  every compile inflates uniformly (no spread, no floor drift; the
  compile itself is the signal). The saturation bar lives once in
  `src/calibration.ts` next to the calibration kernel, and the spawn-heavy
  legs (walls-retake, wasmparity, initool, reliability, the std-tests
  drivers, the cli suite's test-run file) read it through
  `tools/load-gate.mjs`'s pre-flight: on a saturated machine they skip
  with a named reason and exit 0, because the observed failure there is
  not a false red but a dead runner. `RHO_WALLPINS=1` forces the wall
  pins past the spread guards and `RHO_LOADGATE=1` the spawn-heavy legs
  past the load bar; neither can force past a misbiased calibration or an
  inflated compile anchor.
- **std/process — exit, cancellation and the interrupt registration** — a
  program ends itself with a status and hears its host's stop request: the
  unit reads the `rho_process` extern group (three scalar, allocation-free
  functions — `procExitHost(code)` the exit handoff, `cancelPoll()` the
  host's interruption flag, `armInterrupt()` the registration handshake;
  exit deliberately rides this namespace because a std unit's extern arrives
  module-qualified, so re-declaring the WASI `proc_exit` spelling would
  break every host's fixed shim, the engine's own included) and answers
  `exit(code: i32)`, `cancelled() -> bool` and
  `onInterrupt(f: () -> ())`, each stating its behavior per host. Under
  `rho run` and `rho test` the run ends at once and the CLI process exits
  with `code` (truncated to the low byte, the way a WASI `proc_exit`
  truncates; the exit-time leak check does not run — the program ended
  itself, and its abandoned locals are the abort mode's law until item
  129's `unwind` lands); under `rho run --wasmtime` the preloaded process
  bridge forwards the status to the engine's own `proc_exit` and the engine
  exits natively (the bridge serves the cancellation poll with a plain 0 —
  an engine run is never cancelled); under a Node embedder (the register
  hook, a library over the generated glue) and in the browser the call
  throws `RhoExit(code)` — the shape the glue's `proc_exit` shim has always
  thrown — for the caller to catch. Exit is never a trap: no trap record is
  written, the instance stays usable, and the next export call runs.
  `cancelled()` is the interruption that works everywhere: a process host
  never sets it (its own signals end the process; the shell's law), the
  generated glue's module object carries `setCancelled()` for the page or
  embedder, the compiler group takes a host's own `cancelled` answer, and a
  long loop polls at the cadence the unit states — one host call per poll,
  the only stop a running kernel accepts, the cooperative path that lets a
  polling program end cleanly (its objects dropped, the leak check zero)
  where the page's hard stop is the worker's termination.
  `onInterrupt(fn)` is the registration whose dispatch no host serves yet —
  calling a rho handler back needs the core handler slot (the panic-hook
  machinery, items 65 and 80) — so every host refuses it by name at the
  call (`RhoRefused`, the message naming the function and the alternative:
  poll `cancelled()`, end with `exit(code)`), leaving no trap record and a
  usable instance; under `--wasmtime` the refusal comes one step earlier,
  at the spawn, naming the field. The unit is a std system service: the
  capability row rides the capability page's `process` column, the spec
  page states the per-host table, and a host without the group refuses an
  exit- or poll-reading module at instantiate naming the pair.

- **std/env — the program's arguments and environment** — a command-line
  tool's first inputs land: the unit reads the host's argv and environment
  through the `rho_env` extern group (eight scalar, total,
  allocation-free reads — length-then-bytes, every out-of-range index
  answering -1, so even an engine with no custom-import support serves the
  group through a fixed forwarding module) and answers `args() ->
  Array[string]` (the program's own name first), `env(name) ->
  Option[string]` (the last pair's value, the effective one a shell
  answers), `has(name) -> bool` and `envAll() -> Array[(string, string)]`
  (the host's order, duplicates kept). Every supported host binds the
  group: `rho run` passes its own argv through — the arguments after the
  input file become the program's argv, the input name leading — with
  `process.env` behind it, and `rho test` binds the same shape (the
  suite's path as argv[0]); wasmtime carries the same snapshot through the
  WASI argv and environ it serves, via a generated bridge module the run
  preloads (`rho run --wasmtime prog.rho a b` runs an env-reading program
  exactly as the in-process engine does); the browser hosts answer the
  playground's own program (the bare program name, no environment) — the
  site's run paths, the debug worker and every glue the tooling generates
  (Node's register hook and the esbuild/vite/webpack loads read the real
  process argv and environment there). `--extern rho_env=<shim>` replaces
  the group wholesale on every host, the namespace-level replace law the
  clock keeps. A malformed-UTF-8 value decodes lossily (one U+FFFD per
  maximal subpart, the WHATWG rule) rather than trapping, a host without
  the group refuses at instantiate naming the import, and a module that
  reads neither argv nor environment carries no `rho_env` import at all.
  The unit is a std system service: declared, never implicit — its
  capability row rides `rho doc --capabilities` and the capability page's
  `env` column.

- **overflow traps on a release build, opt-in** — `[build] overflow = "trap"`
  turns the debug builds' `i32`/`i64` `+`/`-`/`*` overflow checks on in a
  build that carries no other debug instrument: the same per-op test on the
  wrapped result, the same located record (`integer overflow at
  <file>:<line>:<col>`, the operands' low words riding the record), no
  `debug_assert`, no shadow call stack — for the protocol and money code
  that wants the trap in production too, the build shape a plain debug
  build could not give it. The default stays `"wrap"` (the wasm wrapping
  law, `2147483647 + 1` is `-2147483648`, silent and documented); the
  compiler option is `EmitOptions.overflow`, the key rides the same
  manifest plumbing debug does — `[build]` alone or layered through
  `[profiles.dev]`/`[profiles.release]` in every host (the CLI's commands,
  the vite/esbuild/webpack plugins and the register loader through the
  shared per-file context), profiles overriding `[build]` key by key — and
  a release build that opts in records the `overflow-trap` build-policy
  name in the module's `rho_abi` capability list, so the capability page
  and the bench records see it. The build bytes differ from the plain
  release module only inside the functions that carry a source-level
  arithmetic site (the report's per-function weights pin it), the
  constant-folding pass keeps refusing the stamped sites, and the scaffold
  template, `rho help build`'s key list, the site guide (both languages)
  and the spec page's integer law all name the key. The cost is a number,
  not a guess: the bench kernels under the opt-in, measured as an A/B
  against the plain release build through wasmtime (min-of-7 per side,
  machine loaded far past the quiet-window bar — load 65-113 — so the
  absolute walls carry the load, the ratio is the record), run the
  two-checked-adds-per-iteration `sumLoop` shape about 2.4-2.5x its plain
  time (50M iterations, two i64 checks each) and the call-dominated
  one-check-per-call `fib` shape 17-34% over plain (fib(35), one i32 check
  per call) — the checks cost where the source-level adds sit: a tight
  arithmetic loop pays per iteration, a call-dominated kernel pays per
  call.

- **the LSP's production floor** — every parse and type check of the
  language server runs in a worker thread: the server thread does only
  I/O and protocol, a job's file universe travels with it (the import
  walk answers `need` rounds by reading the misses on the server
  thread), and `$/cancelRequest` lands at the analysis checkpoints — a
  superseded or cancelled run dies there instead of finishing in the
  queue's order, a request that races an in-flight analysis defers and
  answers RequestCancelled or from the freshest state, and a lost
  worker degrades to inline analysis with a log line. The per-document
  memo validates each served file by the law of where its text came
  from (the disk file's mtime, the open buffer's exact text, the
  recorded absence of a failed candidate), so a change re-checks the
  changed file and the open documents whose check served it — the
  instrumented re-check count per keystroke is exactly the changed file
  plus its importers — while a same-text publish answers from the memo
  without a job. The open-documents overlay sits in the one resolver
  every check shares: an open buffer's current text answers before the
  disk is touched, so an unsaved edit in an imported file shows its
  diagnostic in the importer without a save. The extension registers
  `ImplementationProvider` and `CallHierarchyProvider`, maps LSP code
  action kinds onto `vscode.CodeActionKind` (the refactorings reach the
  Refactor menu, organize imports the Source menu), passes
  `context.only` through, and declares the editor context menu entries
  and the Refactor/Source Action keybindings. `rho-lsp` runs the worker
  by default (`RHO_LSP_INLINE=1` pins the inline mode), and the checker
  tables a job returns revive across the worker boundary
  (`reviveCheckResult`).
- **`@play-rho/runtime`, and the glue's own hardening** — the toolchain's
  runtime package holds the wire protocol the generated glue used to
  re-implement inline: the `rho_abi` load gate (`readRhoAbiVersion`,
  `moduleAbiVersion`, `checkAbiVersion`), the instantiate paths — raw
  bytes, a `WebAssembly.Module` compiled once and instantiated many times
  (every instance its own linear memory, heap and leak counter), and a
  `Response` streamed through `WebAssembly.instantiateStreaming` with the
  buffered read as the fallback — the WASI stream shims under the full
  span law, the view cache that re-wraps when a grow replaces the buffer,
  the import-boundary codec, the composite descriptor walk with its ABI
  tables, and the error classes (`RhoOOM`, `RhoExit`, `RhoAbiMismatch`,
  `RhoFeatureUnsupported`, `RhoRuntimeError`) exported at module level so
  a consumer can `instanceof` them and the generated `.d.ts` can name
  them. The generated glue becomes one import of the names it reaches plus
  one wrapper per export, and `load()` accepts a compiled module while a
  new `compile()` entry answers one, gated against the glue's own ABI
  version. Default bindings for std's system-service groups — `rho_clock`
  (`performance.now`/`Date.now`), `rho_securerandom`
  (`crypto.getRandomValues`, chunked past the one-call cap), `rho_log`
  (`console`, the level rank mapped to the console method) — ride the
  glue's import loop, so a browser consumer of a `std/clock`,
  `std/securerandom` or `std/log` library needs no shim, and an
  `options.imports` entry overrides any default; the vite plugin demands
  `externs` only for groups that are not built in. The sibling-wasm path
  hands the fetch's `Response` to the streaming instantiate instead of
  reading `arrayBuffer()` first. The package is browser-compatible by
  construction; its suite pins the machinery over modules the real
  compiler compiles, the boundary value proofs ride the cli suites, and
  the publish gate packs the runtime into the consumer install the cli
  tarball's glue resolves.
- **aggregate constants** — a `const`'s initializer may be any literal of
  its declared type (array, struct, enum, tuple, nested) or a constant
  expression over scalar constants; the checker folds it once and the
  lowering emits heap-shaped constants as static immortal pool objects
  below the heap with baked pointers and emit-time pruning over the kept
  mentions, while value shapes assemble at the mention with zero
  allocation. A constant is still not addressable for writing: whole,
  indexed and field writes through a constant name refuse naming the
  bind-first fix, and an alias is an ordinary shared reference. The std's
  per-call table rebuilders become build-time pools — `std/unicode`'s
  range blob parses into pools when the compiler builds, `std/case` and
  hyphen's tables with it — and the census record holds the delta: the
  wide-char kernel answers 1283 ms with 5.5 ms (×233 at record, ×464 on
  the landed tree), hyphen's accessor 15.9 ms to 1.7 ms per 200k calls,
  with `rho doc` rendering the initializer value.
- **the real WebGPU embedder completes the real-hardware halves** —
  `RealGpuSession` implements the recorded replay engine's device interface
  over the platform adapter: the creation laws answer by name before any
  platform call (an illegal map combination refuses instead of poisoning
  the device), the stream counter performs the replay's positions, dispatch
  binds the stream's frame through the pipeline's auto layout, and the
  settle pump makes every read byte's provenance a real queue write, copy,
  or dispatch; the write-mapped half commits through the real `mapAsync`
  range, and the two-worker sync bridge runs the module in a worker over
  `Atomics.wait`. The driver runs twice — the Node replay oracle over the
  fixtures and the real adapter in headless Chrome (Dawn's software
  fallback) — with the legs skipping by name where the platform answers
  no adapter.
- **std/wasm reads the section grammar the compiler emits today** — the
  reader follows version 8 (the trailing core-version pair after the type
  table, the Global export kind), and the foreign-version law keeps its
  teeth: a v7-shaped payload and a v9 future one both read as no section,
  with only the version-only fast path naming what it found.
- **dynamic libraries** — `rho build --lib` emits the dynamic artifact set:
  `<name>.wasm` importing `rho.core` (and the modules it uses), a
  one-function `<name>.js` loader, a `<name>.d.ts` with no `rho_*` wire
  identifier (every exported type constructed through `Type.new`), and
  `<name>.abi.json`. The core negotiation is semantic: the section records
  `coreMajor`/`coreMinor`, the provider exports `__rho_core_version()`, a
  differing major or an unmet minor is a `TypeError` naming both numbers,
  and a newer minor loads. A dynamic module instantiates from plain
  JavaScript — no rho package on the page, the hand-written WASI shims of
  the conformance suite provisioning the core. The release artifact drops
  its name section (kept by `--names`) and, besides its `#[export]` names,
  carries only `$`-prefixed link exports; two builds of one source stay
  byte-identical across trees. The vite plugin stops counting `rho.core`
  imports as host externs (every dynamic package import failed under vite
  build before), and the emitter's module ceiling holds with the
  runtime-globals, export-surface, name-section and data-section modules
  extracted.
- **the vectorizer's candidate walk survives deep match trees** — the
  element-wise loop vectorizer's `collect` drives an explicit frame stack
  in the visit order the recursive form spelled, the ancestor path becomes
  linked nodes (O(1) per nesting level instead of a copy per descent — the
  quadratic path-copying is gone), and the gap-clean predicate runs off an
  explicit list. The 20000-arm deep-match trio compiles in 2.96s solo
  where the recursion crashed at 11.2s, nothing depth-proportional remains
  in the file, and the vec pins' firing and refusal shapes are unchanged.
- **diagnostics carry their structure** — the E0207 monolith (one code for
  every generics problem) splits into named families: type inference keeps
  E0207, type-expression arity laws extend E0220, generic declarations and
  generic methods' own parameters answer E0229, light closure walls answer
  E0230, and Map/Set key-type refusals answer E0231 (next code E0232). A
  `Diagnostic` now carries `notes` (span + message), `help`,
  `suggestion` (structured did-you-mean) and `data`: the CLI prints the
  rustc shape and keeps the fields in `--diagnostics json`, the LSP maps
  notes to `relatedInformation` and help to a footer, and every quick fix
  dispatches on `data` — the extension's message-text regular expressions
  are deleted. E0200 gains root-cause notes where the checker knows the
  cause (the annotation that forced the type, the pattern that should have
  bound the name); the parser answers the shapes of not-yet-language with
  exactly one diagnostic each (a trait method's default body, the `ref`
  pattern, `where` clauses); `rho --explain` and the errors page carry the
  notes' examples.
- **leaks fail by default** — `rho run` and `rho test` read the module's
  live-object counter after a `main` that returned, and a non-zero count
  fails the run: `rho test` marks the file failed (the verdict names the
  report's first allocation site as `at file:line:col`, so the editor's
  problem matcher shows the diagnostic on the allocating line), `rho run`
  exits 1, and the report the `--leak-report` histogram renders — one line
  per leaked type with its allocation sites, a `[Drop]` mark on a stranded
  hook's row — prints under the failing line, closing with a fix note that
  names the `weak` spelling (`Weak.new` / `.upgrade()`) that breaks a
  cycle. The runs turn the allocation log on for their own builds, so the
  report names sites without a manifest key. A build that leaks on purpose
  (a daemon that never drops its state, a fixture exercising a leaking
  shape) opts out with `allow-leaks = true` in `[build]` — profile-layered
  like every build key — and the setting rides the module's `rho_abi`
  section as the `allow-leaks` name in the capability list, so a prebuilt
  module keeps its opt-out wherever it runs (`rho run out.wasm` reads the
  record; the name moved no ABI version). The external wasmtime engine
  exposes no counter, so its runs skip the check. Landing this exposed a
  real codegen bug: the float formatters, the `std/fmt` Spec helpers and
  the ABI boundary allocators called `rho_alloc` without the third
  argument an alloc-log build adds, so `println(3.5)` under
  `--leak-report` produced a module no engine would validate — the call
  sites now emit the site argument (the runtime helpers record 0), and an
  alloc-log build validates everywhere again. The churn leg that joined
  the alloc-log suite exposed a second, older bug in the side table
  itself: a growth-time rehash copied tombstones into the fresh array as
  if they were live entries (the walk's live-key test read `non-zero`,
  not the `unsigned > 0` its own comment states), and each copied
  tombstone later reused as one dropped the tombstone count below zero —
  the load law under-fired until a probe ran past the last empty slot and
  the program spun forever, reproducibly, on layouts a single string
  literal's length could shift. The rehash now skips tombstones; the new
  churn leg (a retained set crossing the load law while same-round junk
  dies) is the detector, and `rho run --leak-report` on a JSON- and
  map-heavy program — the showcase's logsum render suite — runs to
  completion again. `rho bench` keeps its own
  clean-heap refusal; the checker's struct-reference-cycle lint and the
  language server's write-site lint keep their shapes — the type graph
  itself is not linted (linked lists, trees and parent links are
  legitimate type cycles, and a graph lint over them would be noise).
- **out of memory carries its source** — the OOM trap record's offset word
  now holds the allocating expression's site: `rho_alloc` takes the site
  as its third argument in every build (it was an alloc-log-only
  argument), the failed-grow path files it into the kind-2 record in trap
  mode and passes it to `rho.oom(bytes, site)` in hook mode, and the
  generated glue's `RhoOOM` carries `bytes` and `site` — a debug glue also
  renders the located message. `rho run` prints the report the record
  deserves: the refused size, ` at file:line:col` where the allocation
  rode a sited call (a heap struct, enum, closure or trait-object
  construction), and ` (pages X/Y)` — the pages the run reached against
  the module's declared maximum, wasm32's 65,536-page ceiling when it
  declared none, which is the law the manifest docs and the site's guide
  now state: set `max-pages` deliberately. A debug build adds the shadow
  call stack under the same line, the frames the other trap kinds ride.
  Allocations inside shared runtime helpers (raw buffer growth, string
  building) still name no site — the same 0-law the leak report's site
  column keeps — so a report with no position points at the collection
  operation, not at nothing. The trap suite's OOM pins carry the site
  (playground panel, CLI's sited and helper-shaped runs, and two
  claimcheck probes that drive real programs past a 64-page maximum).
- **the indexed-element read's RC elision** — the borrow sandwich's shape
  now reaches the element slot: a read `a[i]` of a heap element through an
  indexed path, whose window holds no call of any kind and whose array
  binding is never written or consumed, marks the get borrowed-result and
  deletes the drop, so the emitter skips the element's `rho_dup` with no
  new emitter machinery and the balance verifier's existing
  borrowed-destination law covers the rewrite. The census kernels the
  arena probe measured answer 256,000 dups + 257,000 drops per run → 0 +
  1,000 (wall ×0.732) and the promoted reuse leg ×0.270, the second
  stability window agreeing; results are bit-identical across sides and
  rounds on every run, the six refusal shapes (move into a binding,
  consuming call argument, returned element, match scrutinee, owned
  receiver, nested-array step) are pinned byte-exact off vs on, and the
  compile-speed pins hold. The elision rides its own default-on switch,
  the lab A/B's off side.
- **the real-hardware embedders behind webgl, webserial and webcodecs** —
  the new private `@play-rho/realhw` package implements the exact interface
  the recorded replay engines implement, and each leg proves the SAME
  compiled driver answers byte-identically on both engines: the replay
  oracle over the fixtures in Node and the real backend in headless Chrome
  (SwiftShader GL, the software WebGPU adapter flags, a loopback server for
  the secure-context APIs). The webgl leg walks the recorded sessions'
  exact command stream and holds the real frames to the GL raster law;
  the webcodecs legs record a live encoder's session, replay it behind the
  binding, and cross the real decoder's I420 planes through the exported
  boundary with digest equality; the serial legs ride the recorded
  contract unchanged and pin the real no-port enumeration law, with the
  device transport leg guarded by name where no port exists. The legs ride
  `test:browser` and skip cleanly without a browser.
- **the Electron demo's smoke gate** — `pnpm test:electron` launches the real
  Electron app hidden and proves the demo end to end: every built-in demo and
  every new-surface probe compiles in the window and runs in the worker through
  the Run button's path, held to its verdict (exit 0, the `ALL PINS OK` line,
  one `ok` per file, 0 leaked objects, probe stdout byte-identical to the CLI's
  answer, the picture canvas's center pixel present, a non-empty screenshot);
  launch failures and missing binaries skip with their name and exit 0, a
  harness-reported failure is always exit 1; a killed child's silenced
  grandchild can no longer hang the run (the resolver reads `exit`, destroys
  the streams, and a settle failsafe backs it); the leg rides `test:all`
  between the browser legs and the soak pins.
- **The bootstrap core in rho, `std/wasm` (todo 52, phase 6)** — the heap
  layer itself moves into rho source and the wasm world gets its std unit:

  - The **core route's raw vocabulary**: address primitives
    (`raw_load32`/`raw_load64`/`raw_load8` and the `raw_store` twins,
    `raw_mem_size`/`raw_mem_grow` — each one plain memory instruction at
    the site, the atomic inlines' law), the allocator-entry primitives
    (`rho_alloc`, `rho_raw_alloc`, `rho_dup`, `rho_drop` — the RC layer's
    own bodies, callable where the RC pass will not insert them), and the
    trap vocabulary (`raw_trap` — stage the record's kind/operands and
    trap). The checker resolves them only inside the core route
    (`CORE_ONLY_PRIMITIVES` behind `coreRanges`, the std-only law's
    mechanism with no user-surface twin), everywhere else the name is
    unknown with the route named. The instruction intrinsics need no new
    surface: the scalar methods already are the one-wasm-instruction
    vocabulary.

  - **`packages/core/no_core/mod.rho`, the bootstrap core** — the block
    law (header strong/weak/tag, payload +12), the 32-class ladder and its
    inverse word for word, the free lists (exact-class pops, LIFO, the
    block's first word as the link), the bump over `memory.grow` with the
    emitted allocator's grow amortization, the release law (strong, then
    the weak read, recycle onto the class list when the tag registry
    recovers the capacity, abandon otherwise, the live counter honest),
    the immortal law, and the kind-2 OOM record. The compiler carries it
    embedded (`tools/gen-core-builtins.mjs` now folds both modules; drift
    pins both sides). A module built on it instantiates from plain
    JavaScript with NO import object and no rho package on the page
    (`tools/core-no-core.test.mjs`: the plain-JS leg drives every heap law
    through exported fns and holds both live counters to 0; the carried-
    not-loaded law keeps ordinary compiles byte-invisible; the gate
    negatives refuse the raw names outside the route).

  - **`std/wasm`** — what a rho program itself needs about the wasm world:
    the `rho_abi` section grammar as a reader (`readAbi`, `abiVersion`,
    `abiSection`, `sectionNames`; the reader follows the section the
    compiler emits — v8, the core version pair included — and a v7
    artifact reads as no section), the flat VALUE pool answering the
    recursive grammar a rho type cannot mirror, strict UTF-8 names, and
    the reading law whole (malformed, truncated, unknown kind, trailing
    bytes, foreign versions all read as no section; the version-only fast
    path reports what it finds). The suite
    `std/tests/wasm_api.rho` builds the section's bytes by hand in rho and
    holds its checks in-code (std/test Suite, exit status); the replay leg
    (`tools/std-tests-wasm.test.mjs`) compiles a real `#[export]`
    fixture, feeds the artifact to std/wasm inside rho, and holds every
    field — exports, imports, the type table, the core pair, the pool —
    to what the compiler's own reader answers for the same bytes.

  The spec retires what this landing proves (spec/abi.md's conformance
  chapter names what stands; spec/internals/core-builtins.md records the
  vocabulary and the bootstrap proof; the remaining in-flight is the
  `[host]` build tiers).

- **core.builtins in rho, `std = false` proven (todo 52, phase 3)** — the
  builtin method surface begins its move into rho source:
  `packages/core/builtins/mod.rho` carries the families a rho program can
  spell — the Option/Result combinators (`map`, `mapErr`, `andThen`,
  `unwrapOr`, the tag tests) and the Array search/end/mutator family
  (`contains`, `indexOf`, `first`, `last`, `clear`, `truncate`, `insert`,
  `removeAt`) — as generic reference implementations whose doc comments
  state each method's laws. The compiler embeds the module
  (`tools/gen-core-builtins.mjs` folds the .rho into a committed generated
  string; the drift pin refuses a stale copy) and the loader appends it to
  EVERY compile after the root and its imports — the placement law's
  "reachable without an import" layer — while the method dispatch stays
  exactly as today: every function is generic and none is pub, nothing
  monomorphizes, the reachability walk tree-shakes the module whole, and
  every existing byte pin holds byte for byte. The census
  (`spec/internals/core-builtins.md`) classifies all ~95 method spellings —
  24 rho-expressible today (19 landed here, 5 already rho in
  `std/checked.rho`), ~71 requiring the phase-6 intrinsics (header/raw
  memory access, one-instruction wasm, the kind-8 trap record) — and states
  the dispatch-flip plan. The manifest's `[dependencies] std = false`
  removes the builtin std ALONE: a project carrying the key compiles and
  runs arrays, maps and sets (the acceptance leg,
  `packages/cli/test/std-false.test.mjs`), a std import refuses naming the
  manifest key, `std = true` refuses with the three honest spellings, and
  every host (the CLI, esbuild, vite, webpack, the register hook) honors
  the removal with the same resolver-wrap law its own `std: false` option
  uses. The suite `tests/core-builtins/core-builtins.test.rho` drives the
  landed functions through the real pipeline — concatenated after the
  module (the namespace shape the dispatch flip will call through), no
  std, no import, leak-free.

- **The arena-per-frame prize probe (todo 20's Layout row, report-only
  lane)** — what escaping-but-frame-bounded allocation (a game frame's
  collections, scratch strings, maps) costs through today's pipeline,
  measured before any lever, with the bump allocator's cost model
  hand-simulated beside it. Four families of frame kernels
  (`lab/arena/*.rho`, 1000 frames each) run leg-interleaved through
  `lab/arena-probe.mjs` — today's churn shape, the hoisted-reuse
  alternative (the collection allocated once, fields overwritten in
  place per frame), and the bump cost model (one region, an offset per
  frame, reset at the frame's end; the strings sim copies the same byte
  count by hand into a Bytes scratch, so it understates) — with exact
  allocation counters from separate builds and min-of-12 walls under the
  churn guard (`lab/results/arena-probe.json`, ledger row added; the
  note is `lab/notes/arena.md`). The verdict is report-only: the reuse
  alternative already banks ~68% of the struct frame's ceiling prize
  (today 1.264 ms, reuse 0.539 ms, sim 0.190 ms per 1000 frames of 64
  particles — x0.426/x0.150, stable across four same-day runs), so the
  compiler-recognized arena's honest residual on that shape is small and
  partly layout, not RC; the no-reuse shapes carry the real prize
  (per-frame scratch strings x0.133 — strings are immutable, hoisting
  does not exist for them) but capturing it means arena-backed string
  values, the row's largest surface (a second value representation
  through every string op, the RC walks, the balance verifier's scope
  pairs, the gating), staged on a workload census showing hot programs
  dominated by unhoistable per-frame strings/maps; and a pure-rho
  `std/arena` packaging is refused in the note because its accessor
  calls would pay the very receiver dup/release traffic the lever
  exists to remove. The probe also surfaces a cheaper adjacent lever:
  the indexed-element field read lowers to `rho_array_get_b` (the
  element's bump inside the call) + one `rho_drop` per read — 256k
  bump+drop pairs per frame set, identical in the churn and the reuse
  shapes — which an RC-elision lever on existing representations could
  fold without any arena.
- **`@play-rho/core` — the runtime extracted as a package, the emitted
  bytes identical (todo 52 phase 2)** — the runtime the compiler emits
  into every module (allocator, reference counting, object headers,
  container layouts, string encoding, template formatting, the trap
  record, the shadow stack, and the collection and text primitives the
  lowered code calls) becomes a documented interface with a package
  identity: `packages/core` ships at the toolchain's version with the
  placement law as its README (what the compiler emits calls to is core;
  the environment provides nothing there) and a generated surface record,
  `packages/core/SURFACE.md`, rendered by `tools/gen-core-surface.mjs`
  from the emitter's own tables — the fixed runtime's signatures and call
  graph (`RUNTIME_DEPS`), the demand-included families (text, wide-slot,
  borrowed-receiver, inline-enum, group-array), the boundary membership
  four fixture compiles read off real artifacts, and the fixed low-memory
  constants. The record cannot drift: `packages/core/test/surface.test.mjs`
  re-renders it and fails the suite on a stale file, and the one-version
  law's audit lists the package (`tools/versions.test.mjs`). The
  extraction is organizational — no emitter byte moved, the compiler's
  standing byte pins (the Drop-free trivial/structs/weak/strings hashes)
  hold unchanged — and the conformance leg (a) grew the application-build
  proof with it: `tools/abi-conformance.test.mjs` now also builds the
  spec's fixture with `rho build` as a manifest project, asserts the
  import section names the WASI streams subset alone, loads it with the
  hand-written shims, and holds two builds of the one source
  byte-identical. spec/abi.md states the extraction (chapter 1's identity,
  chapter 3's layer note, chapter 10's conformance law); spec/versions.md
  gains the package's version rule. No loader exists, none is planned in
  the package — loading is the host's job (spec/abi.md chapter 9); the
  emitter's move to rho source stays phase 3's core.builtins and phase 6's
  `no_core`.

- **The wasm engine start-up split and the per-commit regression-flag gate
  (todo 20's Measurement row, measurement-only lane)** — two tools and one
  committed record, no compiler change. `tools/engine-startup.mjs` measures,
  per engine available on the machine, what it costs to take a compiled rho
  kernel from nothing to steady execution — boot (the engine process on an
  empty script, the same spawnSync wall for every engine), module (bytes →
  `WebAssembly.Module`), instance (the WASI imports bound), first `main()`
  and steady (min-of-N calls, churn re-check under a wall budget) — engines
  interleaved inside every round with the starting engine rotating,
  min-of-rounds recorded, loadavg in the record; the committed lab kernels
  (mandel, fft, resize, json at the tool's own small size table) compile
  once and every engine is held to the golden checksum line plus zero live
  heap objects, values only, never wall-clock. The reference machine's
  split (lab/results/engine-startup.json, ledger row added): the macOS
  system jsc (framework 21623), bun 1.3.13's embedded JSC and Node v26's
  V8 14.6 converge at steady state (mandel 0.77/0.80/0.72ms, json
  7.69/7.36/7.17ms — JSC's OMG tier catches the hot loops), and the
  start-up phases are where they differ (module compile: V8 0.01-0.02ms vs
  the JSC family 0.10-0.22ms; boot: jsc 5.3ms, bun 10.8ms, node 29.5ms;
  every kernel's first call costs 2-30x its steady call); SpiderMonkey is
  absent on this machine and answers a named SKIP row while the run exits
  0 (the RHO_BROWSER skip-if-absent pattern; never brew-installed for a
  measurement). The note is lab/notes/engines.md; the fast leg
  (tools/engine-startup.test.mjs) runs the tool end-to-end and pins the
  record's shape. `tools/regression-flags.mjs` is the manual/pre-release
  per-commit gate — invocation in its header and the note, NOT wired into
  the fast suite: it re-runs the committed lab kernel records
  (compute-baseline, escape-stack, rcborrow, vec-autovec — the bars are the
  current side of each: rho_ms, post, on, scalar+simd) against fresh runs
  on the current compiler and flags only when fresh min > committed bar ×
  1.5 beyond BOTH churn guards on a machine the compiler's calibration
  kernel proves healthy — a uniformly slowed machine skips with the named
  reason and exits 0 (observed live: calibration 3.8x over the anchor →
  clean skip), a failed bar or fresh churn re-check is unjudged, and a
  checksum that disagrees with the record's committed value is STALE —
  reported loudly, never compared. Exit 1 means "re-measure under the
  quiet-window recipe", not "guilty". Its fast leg (tools/regression-flags.test.mjs)
  drives fixture bars — huge → exit 0, tiny → exit 1, moved checksum →
  STALE — and accepts the calibration skip and churn-unjudged rows, so the
  leg stays green on a loaded machine.
- **lab: per-engine function-size budgets for tier-up measured and
  answered — no emitter lever warranted (todo 20's Codegen row)** — the
  measurement-first lane lands its record, not code
  (`lab/results/tierbudget.json`, harness `lab/tierbudget.mjs`, note
  `lab/notes/tierbudget.md`, walls-ledger row riding the record): one hot
  element-wise kernel compiled at four controlled emitted body sizes
  (379 B - 101 KB of wasm wire body, size added by pad statements behind
  never-taken runtime branches, with a per-pass checksum tying every pad,
  flag configuration and both engines to one value) probes V8's
  Liftoff-to-TurboFan tier-up and wasmtime's in-run behavior. The
  answers. V8's tier-up TRIGGER is size-independent — the budget sweep
  moves the knee 0/5/16 batches at `--wasm-tiering-budget` /4, default,
  x4, exactly the documented executed-bytes model — while what size
  moves is the TurboFan compile tail (0.3/0.5/9/820 ms at
  0.4/1/9.7/101 KB, superlinear) plus the Liftoff instantiate cost on
  the same curve (0.01/0.04/3/272 ms), so a hot kernel at or under
  ~10 KB of emitted body is on TurboFan within ~10-15 ms of becoming
  hot while a ~100 KB kernel runs ~1.2 s on Liftoff before the fast
  tier exists and never reaches it inside a sub-second hot window;
  after the knee every size converges to the same tiered steady state
  (2.3-3.9x over the Liftoff ceiling, uniformly ~2.7x under the eager
  whole-module compile, which inlines the module's small access
  builtins the per-function tier-up compile leaves as calls — the
  trace's native code sizes pin that). wasmtime 40 in the repo's
  embedding (`rho run --wasmtime` spawning `wasmtime run`) never leaves
  unoptimized code in-run: per-pass costs are flat from 20k to 400k
  passes at or under the `-O opt-level=0` reference on every size. The
  corpus survey (8151 functions over examples, lab kernels, the std
  units and the std test programs; median 307 B, p99 7 KB, max 83 KB
  with the tail entirely std/tests mains) shows the deferral regime
  occupied only by cold test mains, so the supported guidance is
  documentation — keep a hot kernel at or under ~10 KB of emitted body —
  and nothing the emitter builds today comes near the regime: the
  auto-vectorizer's own size delta is +74 B on a 1132 B loop body. No
  emitter change lands; off-build pins untouched; claimcheck GREEN=819
  RED=0 on the lane's tree.
- **The optional offline `wasm-opt` pass — `rho build --wasm-opt[=1|2|3]` and
  the `[build] wasm-opt = true` manifest key (todo 20's Codegen row)** —
  Binaryen's optimizer plumbed as build-side tooling, exactly as the
  roadmap's stage-3 list scoped it ("never required, never in the browser
  compiler"): the binary resolves through `RHO_WASM_OPT` (an explicit path),
  `$PATH`, then the Homebrew locations, and the invocation is fixed —
  `--all-features` (every feature tier rho can emit parses), `--debuginfo`
  (the `name` section stays; the module's `rho_abi` section survives as any
  custom section does), and the level flag, bare meaning `-O2`. The speed
  ladder only: `1`/`2`/`3` map to `-O1`/`-O2`/`-O3`, the size-shrink levels
  are refused by the validator with the law named — this lever is a
  run-performance lever, never a byte-size lever. The absence shapes follow
  the `RHO_BROWSER` pattern: the flag-given spelling refuses with a named
  message, the manifest spelling skips cleanly with a stderr note, and a
  set-but-unusable `RHO_WASM_OPT` refuses in both shapes. The semantics
  guard is the hard half: the pass runs between emission and every consumer
  (the artifact, the `--web` glue, the declarations, `rho package`'s archive
  module), and a failed pass ships nothing — a nonzero exit carries
  wasm-opt's own report as the named cause, an exit-0 run whose output
  fails `WebAssembly.validate` is refused the same way, and an exit-0 run
  that wrote nothing too, so a broken module can never pass through
  silently as the artifact. Behavioral identity is pinned in
  `packages/cli/test/wasmopt.test.mjs` (13 legs + the two absence legs that
  trade places with them on a machine without binaryen): a kernel built
  plain and through the pass prints byte-equal stdout on both, `main()`
  equal, `__rho_live_objects()` zero on both, the two-node Drop cycle
  leaker reporting the SAME live count plain and optimized (the allocation
  log survives the pass), instantiation under BOTH engines (Node's
  `WebAssembly` and `wasmtime run`, stdout byte-equal across engines), the
  `[build]`/profile layering legs, `--lib` and `rho package` legs (the
  archive's module is the optimized one), and the refusal fakes (a real
  executable through `RHO_WASM_OPT` exiting nonzero, writing garbage,
  writing nothing — each refused, nothing written). The manifest key parses
  through the same `[build]` key parser the profiles layer over
  (`layerProfileOver` gains the key), the known-keys refusals and the help
  page's key list name it. The honest record (`lab/results/wasmopt.json` +
  `lab/wasmopt-ab.mjs` + `lab/notes/wasmopt.md`, a walls-ledger row): the
  four lab kernels, one compiler, three flavors of the same module,
  exactness held to the JS replicas — parity to slightly worse at run time
  (V8 0.94–1.11x, wasmtime spawn-dominated 0.92–1.13x, instantiation
  parity), stated plainly: the pass is an optional offline tool, not a
  systematic speed win through rho's own pipeline, and the record frames
  run speed only, never module bytes.
- **the `tail-call` tier's codegen: the emitter's `return_call` at the
  lowered direct tail shapes (todo 20, the Codegen row)** — `tail-call`
  moves out of the reserved tiers into an opt-in codegen tier: a build
  that declares it lets the emitter answer a lowered tail call — the RC
  pass's adjacent `call` + `return` pair, the form `return f(...)`, a
  trailing call and an `if`/match arm's explicit tail return lower to —
  with the tail-call proposal's `return_call` instead of
  call-then-return, so the caller's frame does not survive the call.
  These are the edges the tail-recursion pass leaves plain: a tail call
  into a function that does not close a cycle back, a cycle the pass
  disqualified (a non-tail cross edge, a captured parameter, a body past
  the size bound), and the hidden trampoline's own entry wrappers. The
  shape's safety is stated twice by the IR itself (the call transfers its
  heap arguments, the return transfers its source out), adjacency is the
  conservative filter (rc-insert's frame-end drops for any live tail
  reference break the match, so a firing site owns nothing but the value
  it hands on), the callee's flattened result widths must equal the
  caller's (wasm validates `return_call` against the caller's own
  results), and the stack-budget discharge and debug shadow-stack pop run
  before the opcode so both accounting views stay exact through any
  length of chain. The recording follows the per-byte tier law (a fired
  site is the emitter's mark, read like `usesV128`; a declared build with
  no eligible site stays baseline and records nothing; the off build is
  byte-identical to the pre-tier emitter — proven against a master-era
  compiler across five program shapes). The honest wall is the indirect
  form: every lowered fn-value and trait-object dispatch holds at least
  one owned reference alive at the tail (the let-bound value's own
  release, or the method receiver's), so its release always sits between
  the dispatch and the return and the plain bytes keep every such site —
  a deep fn-value cycle still traps at the budget with the tier on, and
  lifting the wall needs an rc-insert-level tail law that lands with its
  own proposal. Probes first, both engines, hand-assembled modules:
  Node 26.15.0 validates and runs a 10,000,000-call `return_call`
  ping-pong (and the indirect form); wasmtime 40.0.0 compiles and runs
  both. The proofs (`tailcall.test.ts`, the fast suite): a 2,000,000-call
  disqualified mutual cycle completes where the off build traps with the
  stack-budget record's kind 4; a heap-RESULT chain crosses 400,000 tail
  frames with the returned object released exactly once
  (`__rho_live_objects` == 0); answers are bit-identical across the gate
  at depths both builds run; unit-returning cycles reach constant depth
  the same way. Records: `lab/results/tailcall.json` +
  `lab/notes/tailcall.md`; `spec/internals/pipeline.md` gains the tier's
  section; the capabilities vocabulary reads `tail-call` as a body-inferred
  tier.

- **`[build].static-closures` — non-capturing closures as static immortal
  pool objects (todo 20's codegen lever, the half the engines carry)** —
  the on build folds every non-capturing closure creation to one
  `i32.const`: the address of an immortal pool block below the heap start,
  the string-literal pool's law exactly (`IMMORTAL_RC` strong word, zero
  weak word, capture-layout tag, the hoisted body's remapped funcref-table
  slot at +12; one block per distinct tag-and-slot pair in deterministic
  kept-function order), so the creation performs no allocation, no
  free-list traffic, and its dup/drop churn is range-checked out by the RC
  twins' existing below-the-heap-base guard. The value IS the function's
  identity — unobservable, because the checker refuses fn equality,
  hashing, show and serialization. Capturing closures, method values and
  trait-object boxes keep today's heap objects (their captures and vtable
  payloads are real state), the IR keeps its `allocClosure` instruction so
  reachability, table compaction, the RC balance verifier and
  devirtualization read the same instructions, the indirect dispatch is
  untouched, the threads tier composes (the pool reserves after the shared
  region), and the off build emits not one byte differently — so does an
  on build whose program has no pool site. Measured
  (`lab/results/static-closures-ab.json`, era A/B against a master-era
  compiler, churn-guarded): the churn kernel — 2M fresh closures through a
  non-inlinable barrier — runs ×0.284 (19.6 → 5.6 ms) with the
  allocation counters 2,000,000 → 0; dispatch-dominated shapes (a
  per-sort comparator, a devirtualized local) stay at parity, honestly
  named: the dispatch residual is the typed-funcrefs rung's, not this
  lever's. The typed-references probe is recorded fresh on both engines
  (`lab/results/funcref-probe.json`, harness `lab/funcref-probe.mjs`):
  node 26 runs every shape natively (the staged V8 flag is gone — typed
  function references ship), plain wasmtime 40 refuses `call_ref` and the
  GC-struct shape (function-references off by default; the ABI's
  plain-wasmtime contract pins it), and the reference-types instructions
  (`ref.func`, `ref.null func`, `table.get`/`set`) run everywhere but
  cannot call a funcref without `call_ref` — so the representation lever
  stays staged with its measured ceiling (0.40 ns/dispatch), the gate
  being plain wasmtime accepting the GC-struct shape. The compiler tests
  (`packages/compiler/test/static-closures.test.ts`) pin the counters
  delta exactly (56 → 4, the delta IS the non-capturing creations), the
  byte-identity edges, the runtime's composite-key path over a static eq
  closure, and the threads composition;
  `spec/internals/memory.md` states the pool's law beside escape
  promotion.

- **The std's packages (item 55)** — the flat 57-unit std tree becomes the
  package catalog: `@play-rho/std` (the default, implicit, pure set plus
  its one host-facing area, the system services: `clock`, `log`,
  `securerandom`, `bench` and the `rho_stream` adapter `std/io`) and eleven
  packages under the `@rho-libs` scope, installed only when a program
  needs them — `collections` (omap, deque, pqueue, bitset, lru), `binary`
  (the pure `Bytes` Reader/Writer, codec, inflate — the `rho_stream`
  adapter stays among std's services so codec drags no host group),
  `crypto`, `decimal`, `csv`, `ini`, `xml`, `graphics` (image, geom,
  linalg, color, font, svg, design, hyphen, tex, pdf — the one package
  whose dependency graph adds `binary`), `audio` (audio, dsp, wav, video),
  `web` (canvas, webaudio, serial, webgl, webcodecs — the host-bound surfaces) and `nn`.
  Every package ships its modules at the package root (the npm layout
  law), releases at the toolchain's version, and names exactly the
  catalog's dependencies in its rho.toml and its package.json (graphics:
  std and binary; every other package: std) — `npm install
  @rho-libs/graphics` pulls std and binary and nothing else, pinned by
  `tools/packages.test.mjs` (the disk answers the catalog set-equal both
  ways, the manifests carry the catalog's tables, the packaged std layout
  resolves a unit's bare siblings, and the acceptance projects compile:
  a std-only program over arrays, a map, clock and log; a graphics program
  riding graphics and binary alone). No `std-` prefixes: the dependency key
  in `rho.toml` is the import prefix, an import spells
  `graphics/image`, and a scoped npm dependency
  (`"@rho-libs/graphics" = { npm = "^0.1.0" }`) resolves
  `node_modules/@rho-libs/graphics` while its imports route under the
  unscoped name. Every unit carries one `// version:` line fewer than
  before — all of them: no tool ever read the lines, so the codemod
  deleted them, a module's version is its package's `[package]` version
  (spec/versions.md rewritten), and `tools/versions.test.mjs` pins the
  absence. The helper census's real duplicates consolidate:
  `bigBitLen`/`bigDivmod` live once in `bigint` (`bitLen`, `divmodBig` —
  fmt, json and parse import them; parse and json's private limb
  toolkits lose their parallel copies), the exact `f64` power-of-two table
  is `math.pow2` (fmt, parse and math's own exponent walks share it),
  `math.isFin` is the geometry kernels' one finiteness guard, `parse`'s
  radix digit value reads `hex.digitVal`'s table, and ini's byte-range
  skimmers take their own names (`trimSpaceStart`/`trimSpaceEnd` — text's
  `trimStart`/`trimEnd` are the string trims' home). The harnesses
  enumerate packages: the CLI's `fmt`/`lint` over the std tree walk every
  package (the lint keeps move with their files — one `lint-keeps.toml`
  per package root), `rho lint` inside the repo's library routes the
  builtin dependencies at the source trees (never at the packaging
  copies, so a climb and a package route answer one module), the LSP's
  dependency units come from the same table, `copy-std` copies every
  package, and the site splits its std-sources chunk per package and per
  module (`std-sources/std/<module>.ts` beside each package index, the
  playground serving @play-rho/std only). The site's docs pages fetch a
  library module for the cards (`data-needs="graphics/image"` resolves
  `assets/std/<pkg>/<module>.rho`, the generated `std-lib-modules` table
  the build's card check shares). std/atomic (the threads tier's
  coordination surface) joins @play-rho/std — the language's parallelism
  primitive, like simd.
- **spec/abi.md amends to the v7 section — the exported-type table and the
  `#[export]` law stated (todo 52 phase 1's seam with todo 51 phase b)** —
  the spec's chapter 1 now states the module format version as 7 and the
  law the counter's move rode: every version 4-7 append was additive (each
  existing field kept its place and meaning; a v6 payload is a v7 payload
  without the final count byte) yet each still renumbered, because the
  append moves the payload's end and the reading law has an old reader
  refuse rather than step over — a v6 reader meeting a v7 section reads
  trailing bytes, which its own no-trailing-bytes law calls malformation;
  the counter only stays put when an old reader genuinely passes the
  extension over (a new name riding a count-driven list, a new entry a
  table's own count carries). Chapter 2's grammar gains the exported-type
  table's field spec (`types = u32:n typeValue^n`, kind 4 struct / 5 enum
  records only — a type the closure law refused never reaches the table),
  the deterministic definition order (structs in declaration order, then
  enums in declaration order), the export-free module's single zero-count
  byte, the reader's `types` name, and the payload-end law moving to the
  last type row. Chapter 7's `#[export]` in-flight note flips into law,
  read off the landing: the three export classes (specification names —
  with the allocators' presence law extended to the table: any row exports
  `rho_abi_alloc_obj`, a rich annotated member the plain pair; entry
  exports — `#[export]` under the rho name verbatim, `#[export("jsName")]`
  renaming the wasm export section, the section's export table and the
  generated declarations while the rho-side name stays callable; source
  names — the default entry-file rule unchanged); the mode (one root mark
  is explicit mode and only annotated items cross; no mark keeps the
  default rule; an imported module's mark never re-exports); the export
  closure (every type a signature reaches is pub and boundary-crossable,
  member by member, the path spelled — E0227 privacy, E0228 boundary,
  E0214 inline groups; an annotated type runs the walk on its own
  members); placement (E0225: non-pub, no-slot kinds, generic types,
  illegal renames) and the one-name-per-export collision (E0226). The
  `$`-prefixed dynamic link exports and name-section stripping stay in
  flight (phases 4–5). Chapter 5's declarations note updates to what
  phase b shipped: an annotated type joins the signature composites'
  declaration walk (interface / discriminated union, one interning table),
  the class-per-type surface still phase 4's law. The conformance section's
  leg (a) states what the aligned test now parses: the v7 table under the
  reader's `types` name, the fixture a default-mode module whose table is
  the empty count. spec/versions.md's ABI-format section carries the same
  growth list through v7 and the same append law (its skip-safely examples
  corrected to what this reader actually passes over). The site's
  /docs/spec/abi page regenerates through the same strict-subset renderer.
  Gates: pnpm build exit 0; pnpm test exit 0 (the conformance leg rides
  v7-aligned); node tools/claimcheck.mjs unfiltered GREEN=815 RED=0;
  rho fmt --check std 140 formatted; rho lint std 27 keeps.
- **spec/abi.md — the ABI as a specification, `rho-abi-1` (todo 52 phase 1)** —
  the compiled module's contract written down against today's artifacts, in
  eight chapters: the `rho_abi` section's grammar byte by byte (format
  version 6, the feature and capability lists, the export and import tables,
  the VALUE kinds with their payloads, the v4 default records, the reading
  law's refusal behavior), the memory and heap (the low-memory map, the
  object header's strong/weak/tag words, the 32-class free-list allocator,
  the string/array/Bytes/Map/Set/closure layouts, the trap record's twelve
  kinds, the shadow stack, the frame budget), types and layouts (the
  reserved builtin tags, per-module monomorphization with mangled keys and
  the 65536-id budget, the enum variant packing, tuples, value structs,
  closures and dyn boxes), the boundary value table (the glue's conversion
  law pinned cell by cell, the composite pointer protocol and its ownership
  law), the import-object surface (today's statically whole module: WASI
  streams subset, `rho.oom`, `rho.memory`, extern namespaces), the export
  naming law, the host extern protocol (the built-in `rho_*` groups,
  declare-and-bind, the borrow/alloc contract, zero as the failure report)
  and the loading paths (plain loading first, `instantiateRho`, `rho run`,
  the `--web` glue, the vite plugin). Versioning law: the document's major
  tracks the compiler's major and is incompatible, minor is additive, the
  section's format version stays its own counter (spec/versions.md), and
  `@play-rho/core`'s version is the toolchain's (the core split itself is
  phase 2 — the spec states the law, the artifact still embeds the runtime).
  Where a chapter's subject is in flight (the `#[export]` entry-export
  class, `$` link exports, the dynamic `--lib` shape, the `[host] wasi`
  manifest tier, `abi.json`), the current law is stated and the delta named
  in a short in-flight note. The conformance section's leg (a) is
  implemented — `tools/abi-conformance.test.mjs` compiles a fixture program,
  instantiates it with ONLY hand-written `wasi_snapshot_preview1` shims
  (`fd_write`, `fd_read`, `proc_exit`, no rho package in the import object),
  calls `main`/`_start` per the documented entry law, exercises every
  boundary shape class (scalars, strings, a struct, an enum, Option, Result,
  `Array[i32]`, `Array[byte]`) through the raw-pointer ownership law, asserts
  `__rho_live_objects() === 0` after every exchange, parses the section with
  a reader written from chapter 2's grammar (pinned field by field and
  deep-equal against the compiler's own `readRhoAbi` — the grammar's proof:
  a disagreement is a spec finding, fixed to the artifact), and pins the
  reading law's refusals (a truncated payload reads as no section; a foreign
  format version is refused by `instantiateRho` naming both numbers). Legs
  (b) dynamic loading and (c) core-hash refusal ride the spec as pending
  rows with their laws stated (phases 4–5). The site ports the spec:
  `/docs/spec/abi` renders `spec/abi.md` through a dedicated strict-subset
  renderer (chapters, tables, grammar fences — failing the build on anything
  outside it, like the style guide's), joins the docs section's reading
  order (nav, hub card, pager chain, prerender, search index) with bilingual
  chrome copy, and the section's page-count pins move nine → ten.
- **Escape promotion: non-escaping struct constructors never allocate (the
  stack-allocation half of item 20's Allocation-and-RC row)** — a
  conservative escape analysis over the pre-RC IR
  (`packages/compiler/src/escape.ts`, wired after the loop rewrites and
  immediately before rc-insert) qualifies a heap-struct binding whose every
  write is the constructor's own pairing (`allocStruct` followed adjacently
  by the binding of its result — declaration or loop-carried reassignment
  alike) and whose every other mention is a field access (a direct
  `loadField`/`storeField` base, or a plain read temp whose every mention is
  a base role), then dissolves the object into plain frame slots: the fields
  become ordinary locals — heap-typed field slots carry the standard
  owned-reference discipline (reads dup, overwrites release the old value,
  the frame-end and break/continue walks release them exactly where the
  object's own disposal walk used to) — and the allocation, the header and
  the container's `rho_drop` never exist. The rewrite obeys the positional
  mirror (every value-carrying mention of the binding is replaced at the
  same instruction position by the matching slot mention, bare deferred
  declarations included), which is what keeps rc-insert's frame homing
  honest for the inliner's early-return carriers — the shape whose first
  draft mis-homed the slots inside the synthesized block and tripped the
  balance verifier (`struct-update.rho` was the catcher; the suite pins it
  now). The refusals are the soundness fence, each pinned in
  `packages/compiler/test/escape.test.ts`: a return, a call argument, a
  store into another object, a closure capture, a whole-struct copy, a
  mut-method receiver (direct or through a borrowed field read), a
  branch-select merge, a user `Drop` hook on the struct or a direct field
  (the hook fires at count-zero and reads the dying fields — and the walk's
  declaration-order disposal would reorder sibling hooks against frame
  slots' reverse-initialization drops), a weak field, and a group-typed or
  V128 field. A refused constructor compiles byte-identically to the no-pass
  shape (the drop-hook suite's weak pin stays byte-exact);
  `__rho_live_objects` and the allocation counters never see a promoted
  object because it never existed. Boxed enums are the named widening path
  (a tag slot plus per-variant payload slots; `enumTag` reads a packed type
  word the slot shape must reproduce); tuples already ride the zero-heap
  group shapes. Measured (era compilers, master 9de5d4ad base at a detached
  worktree; `lab/escape-stack.mjs` committed per the walls ledger's
  escape-proto TODO; TEN lanes on the machine, legs interleaved per round,
  min-of-12 with the churn guard green, stdout equality and leaks 0 on every
  run of every leg; three refusal controls byte-identical across the
  compilers; lab/results/escape-stack.json): the standing struct-churn shape
  at 2M — the borrow-sandwich prototype's honest +9.3% regression, whose
  mechanism analysis named the remaining alloc/drop cycle as the cost —
  drops its loop's 2M allocs and 2M drops entirely (x0.029 on V8,
  x0.147 on wasmtime); the per-iteration Vec3 shape x0.06
  (V8); the heap-field struct x0.15 with the field's own
  per-iteration release honestly remaining; the refusal controls ride the
  byte-identical band (the boxed-enum churn and the array-stored structs
  compile to identical modules, x1.02 and
  x1 on V8, x1.09 and
  x0.778 on wasmtime under load-70+
  spawn noise); and the compile-scaling record itself is the linearization's
  proof: 2000 six-line functions (4000 constructor pairings) whole-compile at
  x0.983 of master. The
  prize probe (counters through the real pipeline before any change) is
  lab/results/escape-prize.json; the notes are lab/notes/escape.md; the
  law's contributor summary lives in spec/internals/memory.md.
- **`#[export]`: the host boundary gets its own marker (todo item 51,
  phase b)** — `pub` served three audiences (importers, the wasm export set,
  the generated `.d.ts`); now the boundary's mark is the attribute grammar's
  export form. `#[export]` on a `pub fn` exports it under its rho name;
  `#[export("jsName")]` renames the JS-facing export — the wasm export
  section, the `rho_abi` rows and the generated declarations carry the JS
  name verbatim while the rho-side name stays the module's own call target —
  and must spell a legal, unreserved JavaScript identifier; `#[export]` on a
  `pub` struct or enum exports the type so JavaScript can construct it: the
  `rho_abi` section (format version 7) gains the exported-type table, one
  shape record per annotated struct or enum — even a type no export's
  signature mentions — and the emitter roots the type's Drop hook so a
  host-built object releases through `rho_abi_free`. A module with at least
  one `#[export]` is in explicit mode: only annotated items cross, the
  unannotated `pub fn`s keep only their module surface; a module with none
  keeps the default rule (the root file's `pub fn`s), so existing projects
  change nothing. The export closure walks every type an export's signature
  reaches — parameters, results, fields, enum payloads, Option/Result
  inners, generic arguments, transitively — and exports it automatically,
  with two path-named refusals: a reached type that is not `pub` (E0227,
  the private-in-public law on the whole path) and a reached type carrying
  a member that cannot cross the boundary — a closure or fn value, a trait
  object, a slice view, a `Map`/`Set`, a weak reference, an array over heap
  values, a nested `Result`, an Option inside an Option, an inline group, a
  type reaching itself (E0228). `#[export]` on a non-pub item, an item kind
  with no export slot (a trait, a constant, an extern, an impl or trait
  method), a generic type or an illegal rename is E0225; two exports
  resolving to one JavaScript name is E0226 naming both. The language
  server shows the same diagnostics while typing, with the fixes "add
  `#[export]` to 'T'" and "make 'T' pub". `.d.ts` and `abi.json` generate
  only after these pass.
- **Element-wise loop vectorization over the BASELINE simd tier (item 20's
  Codegen row)** — an auto-vectorizer for the element-wise shapes the
  language's own laws can prove. A counting loop whose bound is a receiver's
  length (`let n = a.len(); while i < n { c[i] = a[i] + b[i]; i += 1 }` — the
  `for i in 0..a.len()` spelling included) and whose body is pure same-index
  element-wise computation rewrites into a 4-wide windowed main loop
  (`while i + 4 <= end`, unchecked `rho_simd_*` window calls, the `wasm:
  "v128"` lane ops) plus the original scalar body as the tail — exactly the
  IR a hand-spelled std/simd loop produces, so every downstream pass sees
  ordinary std/simd code; no emitter change rides the pass, and it runs only
  where the SIMD tier is on (the off-tier build is untouched, byte for byte).
  The firing law is trap-parity-first: a checked loop's windowed rewrite
  would trap up to three iterations earlier than its scalar twin's first
  out-of-range element, so the pass fires only where nothing it emits can
  trap — the counting law proves `end == len(X)` at loop entry, the build law
  proves every sibling receiver's length from same-sized `Array.new` builds,
  and the strict scan admits nothing that could change a length between the
  builds and the loop. Two parameters could alias, so the two-parameter
  library shape stays scalar (pinned); an accumulator stays scalar (no
  horizontal add in std/simd — pinned); the debug build's overflow-stamped
  ops and the instrumented build's step calls stay scalar (pinned). Proofs:
  the 1..257 exactness sweep (every odd size drives the scalar tail) for the
  f32 add/wide and i32 add/bitwise bodies, in-program and across separate
  compilations, leak-free, bit-identical (`packages/compiler/test/
  vec.test.ts`). Measured (the committed A/B, `lab/results/vec-autovec.json`;
  method and the engine-prize probe in `lab/notes/vec.md`): the pass's output
  runs the big element-wise kernels 5.7-10x faster than the scalar spelling
  on both engines (V8 and wasmtime 40, kernel-only ratios, churn-guarded) and
  the L1-resident shapes 7.4-13x — the scalar twin's per-element bounds
  checks are most of the gap. The engine-prize probe
  (`lab/results/vec-prize.json`, `lab/vec-ab.mjs`) answered the go/no-go
  before any compiler complexity landed: the scalar loop does not auto-tier
  to SIMD on either engine, and the hand-spelled std/simd shape is already
  1.4-7.8x faster than the scalar spelling on both engines.
- **std/parallel — the threads tier's data-parallel lane with a
  deterministic reduction order (todo item 20's Parallelism lever,
  phase 2)** — the library shape phase 1's note sketched, over the same
  primitives, with no new language syntax and no new compiler surface:
  every item `#[cfg(threads)]`-gated (the off build compiles the unit to
  nothing — byte-identical, pinned — and stays pure in the capability
  matrix like std/atomic). The unit packages the chunked lane the heap's
  single-threadedness forces: the program stages heap-array slices
  through the 4 KiB shared region as raw words (`copyInI32`/`F32`/`F64`
  and the `copyOut` twins, each element riding its bit pattern), the
  workers map disjoint slices per chunk with std/parallel's
  allocation-free helpers (`sliceStart`/`sliceLen`, the overflow-free
  contiguous split whose answer is a pure function of (len, workers);
  `currentCount` for the partial tail; the `waitGo` park between chunks),
  main parks per chunk on the last arrival (`publishChunk` resets the
  barrier BEFORE publishing — a worker that observes the new sequence
  observes the fresh barrier — and `waitChunk` answers once per publish),
  and per-worker partials fold in WORKER-ID ORDER (`foldI32`/`I64`/`F32`/
  `F64` — the deterministic reduction order: a non-commutative combine
  pins the order itself, and a float total is bit-identical per (len,
  workers) instead of per scheduler mood). The shutdown is a protocol,
  not a leap: `shutdown` publishes the negative sequence, the worker
  stores its partial cell and then `signalDone`s its flag (the store
  before the signal is the law), and main `waitDone`s every flag before
  the fold — the race a first draft of the recipe has, owned by the unit
  so a program cannot spell it. The proofs ride the suite
  (tools/parallel.test.mjs, 6 checks, beside tools/threads.test.mjs in
  the fast suite): two workers mapping disjoint chunk slices produce
  exactly the serial answer (the split leaves the scheduler nothing to
  reorder), and the fold-order proof holds a non-commutative combine to
  the worker-id order's answer — 126, not the swapped cells' 270, three
  rounds each — beside the API driver (every function at its documented
  boundary, single-threaded, leak-free, RC-verified) and the gate/shape
  pins. The measured cost of the shape lives in the committed record
  (lab/threads2/, lab/results/threads2-parallel.json, the design note's
  phase-2 section): every pooled checksum matched its JavaScript replica
  of the program's exact association bit for bit; at a trivial kernel the
  copy protocol dominates (three atomic-word crossings per element plus a
  handshake per chunk — 3.55x / 5.54x serial's wall at one Horner step,
  two and four workers), and the record's `ratio_vs_serial` ladder over
  the per-element kernel cost states where the lane breaks even: between
  16 and 128 multiply-adds per element — at 128 steps the two-worker lane
  is at parity (1.013x) and the four-worker lane answers 1.5x FASTER than
  the serial loop (0.670x), while the reduce shape (one crossing, a
  trivially cheap kernel) pays 5.8x and 14.3x from the other side.
  `[build].max-pages` is the shared memory's grow ceiling, NOT the region:
  the record's `max_pages_leg` pins the ceiling path at 512 pages while
  the region stays the emitter constant. Worker-side allocation stayed at
  zero throughout — nothing in the useful shape needed it, so the
  design note's per-worker-heap clause remains a decision for a future
  revision, not a silent workaround.

- **`rho bench` (the Measurement row's per-commit regression flag)** — the
  project-level entry to the wall-measurement recipe
  (lab/notes/wall-measurement-recipe.md). `rho bench [paths...]` discovers
  `*.bench.rho` files the way `rho test` discovers tests — each one a rho
  program whose `main` runs std/bench's `bench()` per kernel and prints one
  summarize line per kernel (`name: batches=N iters=M min=Xms median=Yms`),
  the protocol the runner parses — and measures them one file at a time: one
  untimed warm-up per file (its heap must come back clean, and every timed
  round must repeat the warm-up's protocol shape), then five timed rounds.
  The runner reports per kernel the best (the rounds' minimum of the lines'
  min), the median (the rounds' median of the lines' median) and the round
  spread, and every number's line names the calibration and the load it rode
  (the honest-measurement law). The quiet gate refuses to report numbers on
  a loaded or slowed machine — the compiler's calibration kernel inside its
  band (@play-rho/compiler/calibration, the module wall-pins.ts re-exports,
  one source of truth for the kernel, the anchor and the factor) plus the
  recipe's load bar (< 1.5), exiting 2; `--force` overrides with a loud
  warning. `--json` writes the run's record (the lab results record shape,
  the walls-ledger classifier reads it — a record committed under
  `lab/results/` needs its ledger row like any other member of the family);
  `--baseline <record>` is the per-commit regression gate: it compares
  today's best readings against the record's stored numbers (its own shape
  or a lab record's `kernels.<name>.rho_ms`), refuses a record whose kernels
  do not match today's bench set naming both sides, refuses a record without
  its `.quiet.json` sidecar (numbers from a loaded machine are not a
  baseline) unless `--allow-loaded` says otherwise, and exits 1 when a
  kernel regresses beyond the noise bar — the record's own `noise_bar` where
  it carries one, else the recipe's 1.5x re-run bar. Bench defaults to the
  release profile (item 53's mode law). The calibration core moved to
  `@play-rho/compiler/calibration` (`src/calibration.ts`) so the CLI's gate
  reads the same anchor the wall pins and the lab's quiet gates read;
  `wall-pins.ts` re-exports it unchanged for every existing importer.
  Pinned in `packages/cli/test/bench.test.mjs` (discovery, the protocol,
  the gate through the documented `RHO_BENCH_GATE_MOCK` synthetic-reading
  seam, the record, the compare) and `packages/cli/test/mode.test.mjs`
  (bench's release default); no test asserts a wall-clock value — the gate
  readings in tests come from the mock, never the machine.
- **std/serial — the host's serial ports, the recorded-transcript host binding
  (todo 35)** — the smallest of the remaining host bindings, chosen to establish
  the recorded-data pattern: eight externs under the new `rho_serial` group
  (open with line settings, close, write/read, the DTR/RTS/break signal lines,
  the positioned error's exchange counter, liveness) wrapped by a pure-rho unit
  whose error surface names the OS condition — `no such device`, `device or
  resource busy`, `port not open` (closing twice included), `invalid argument`,
  `input/output error`, `would block` — each positioned at the port's exchange
  counter (bytes written plus read; tombstoned at close, so a read after an
  explicit close is still positioned). The `Port` value carries the lifetime
  law: copies share the one port, the drop hook releases the host port and its
  buffers mid-exchange, an explicit close answers once and every later call
  refuses named. The built-in group is the deterministic replay engine over
  recorded transcripts — JSON fixtures (path, line settings, hex
  request/response exchanges, per-exchange signal-line requirements; the
  format spelled in the group's header and the unit's doc), parsed by the
  compiler's `parseSerialTranscript`, replayed timing-independently by prefix
  matching (a completed request queues its recorded response; a write matching
  no exchange is `input/output error` and commits nothing; a line-gated
  exchange answers only under its recorded DTR/RTS/break). `rho run` and
  `rho test` bind the group on every run — the empty recorded farm by default
  (every open refuses with `no such device`, the module still instantiates),
  `--serial-transcripts <dir>` names the fixture directory (the repository's
  live under `std/tests/fixtures/serial`, recorded through the real codec),
  `--extern rho_serial=<shim>` replaces wholesale, `--wasmtime` refuses a
  serial module by name, and the capability page lists the unit under the new
  `serial` column (the playground's badge picks it up as unbound there). The
  round trip composes std/codec's CRC framing and std/io's reader; the tests:
  the std/tests driver's law table plus the host-side lifetime count
  (`tools/std-tests-serial.test.mjs`), the CLI legs (`packages/cli/test/
  serial.test.mjs`), the doc fences compiled and pinned in
  `tests/std-docs/codec.test.rho`, and two claimcheck probes
  (`serial/round-trip-law`, `serial/lifetime-law`).
- **std/webcodecs — the host's video frames and encoders, the second
  binding on the recorded-transcript pattern (todo 35)** — frames in and
  out with sizes, strides and pixel formats stated, frame pools with
  strict ownership, and an encoder surface over the recorded transcript,
  through fifteen externs under the new `rho_webcodecs` group wrapped by a
  pure-rho unit. FRAMES IN: a frame is built from rho memory with its
  layout STATED at construction — width, height, pixel format (rgba, bgra
  — one row stride; i420 — three plane strides, each at least its plane's
  row bytes) — and the buffer must carry the bytes the strides spell; the
  frame owns a host-side copy from the moment it answers. FRAMES OUT:
  `copyTo` answers a plane's logical bytes (packed rows of the visible
  width, the stated strides applied reading), the view sized to the plane
  or refusing with `ShortBytes(needed, given)` — the numbers are the
  error, `errNeeded`/`errGiven` read them without a match. POOLS:
  `acquire` answers cleared packed frames of the pool's one stated shape,
  `release` takes them back, and the ownership law is strict — a frame
  released twice refuses, a frame released to a pool that did not issue
  it refuses, a frame used after its pool closed refuses, the explicit
  close names the outstanding count (`InUse(n)`), and the drop hook
  releases the pool's frames with it (hold the pool while its frames are
  out — the value dies when the last reference moves or drops). ENCODERS
  OUT: `newEncoder` binds a recorded device by name and canvas (the
  recording answers only its own canvas, at the create and at the encode),
  `encode(frame, opts{keyFrame})` consumes the next recorded chunk in
  transcript order under its key-frame request — a mismatching encode
  refuses positioned at the chunk cursor and moves nothing, past the
  transcript's end it refuses at the cursor — and `flush` answers the
  encoded-since-last-flush chunk list, each chunk's recorded bytes
  byte-decodable through std/codec's field walker. The built-in group
  rides `rho run` and `rho test` by default (frames and pools are pure
  host state on any host; the encoders replay the empty recorded farm —
  every create answers no-such-encoder — until `--webcodecs-transcripts
  <dir>` names the JSON fixtures, whose chunk bytes were generated through
  the real codec, never reimplemented by hand in JS); `--extern
  rho_webcodecs=<shim>` replaces wholesale, `--wasmtime` refuses a
  webcodecs-reading module by name, and the capability page lists the
  unit under the new `webcodecs` column (the playground's badge picks it
  up as unbound there). The tests: the std/tests driver's law table plus
  the host-side 20-created-20-released count
  (`tools/std-tests-webcodecs.test.mjs`), the CLI legs including the
  mid-encode drop's leak-free release under `__rho_live_objects()` with
  the group's created/released counts answering equal
  (`packages/cli/test/webcodecs.test.mjs`), the doc fences compiled and
  pinned in `tests/std-docs/media.test.rho`, and two claimcheck probes
  (`webcodecs/frame-laws`, `webcodecs/encode-lifetime-law`).
- **std/webgl — the host's WebGL contexts, the third recorded-transcript
  host binding (todo 35)** — the GL pipeline over the serial binding's
  recorded-data pattern: thirty-nine externs under the new `rho_webgl`
  group (create with the recorded drawing-buffer size, close, the
  positioned error's call counter, liveness; the shader/program pipeline —
  create, source, compile, status, attach, link, use, the location
  queries; create/bind/bufferData over `Array[f32]`/`Array[i32]`/`Bytes`
  through the unit's own little-endian encoders; the fixed-function state
  (enable, vertexAttribPointer, viewport, clearColor, clear); the two
  draws; the four uniform*f uploads; create/bind/texImage2D with the
  stated RGBA8 level-0 whole-image layout, the stride exactly `w*4`;
  readPixels into the caller's `Bytes` with no silent clip; the pinned
  state reads) wrapped by a pure-rho unit whose error surface names the
  condition — `no such context`, `context exists already`, `handle not
  live`, `invalid argument`, `replay mismatch` — each positioned at the
  context's call counter (tombstoned at close, so a call after an explicit
  close is still positioned). The `Ctx` and each resource carry the
  FramePool-shaped ownership law: copies share the one value, the drop
  hooks release the host side (a dropped context releases its whole
  resource pool mid-draw), an explicit `delete`/`close` answers once and
  every later call refuses named — and a RELEASE is a registry event, not
  a stream command, so a mid-draw drop never desyncs the recording. The
  built-in group is the deterministic replay engine over recorded command
  streams — JSON fixtures (name, drawing-buffer size, the closed command
  vocabulary in strict order; the format spelled in the group's header and
  the unit's doc), parsed by the compiler's `parseWebglTranscript`
  (argument schemas, resource-reference and answer validation), replayed
  timing-independently: the next call must equal the recording's next
  command — same name, same arguments (floats by their f32 bits), same
  bytes — and a match answers the recorded result; a mismatch is the
  `replay mismatch` refusal that moves nothing (the cursor, the counter
  and the registries stay, so the recorded call made next matches; the
  reads' no-clip law refuses a small ask the same way). The recorded
  context answers only its own recorded size. `rho run` and `rho test`
  bind the group on every run — the empty recorded farm by default (every
  create refuses with `no such context`, the module still instantiates),
  `--webgl-transcripts <dir>` names the fixture directory (the
  repository's live under `std/tests/fixtures/webgl`, the bytes generated
  through the unit's own encoders and std/bytesio's 16-bit writer),
  `--extern rho_webgl=<shim>` replaces wholesale, `--wasmtime` refuses a
  webgl module by name, and the capability page lists the unit under the
  new `webgl` column (the playground's badge picks it up as unbound
  there). The tests: the std/tests driver's law table plus the host-side
  lifetime count — five contexts built and closed, fifteen resources
  created and released, the size-mismatched create's context released the
  same instant (`tools/std-tests-webgl.test.mjs`), the CLI legs
  (`packages/cli/test/webgl.test.mjs`), the doc fences compiled and pinned
  in `tests/std-docs/graphics.test.rho`, and two claimcheck probes
  (`webgl/round-trip-law`, `webgl/lifetime-law`).
- **web/webgpu — the host's WebGPU devices, the command-buffer shape over
  the recorded-transcript pattern (todo 35)** — the deterministic half the
  command-buffer form allows without a GPU: twenty-seven externs under the
  new `rho_webgpu` group (the session's lifetime and the recorded
  adapter's facts — its identity strings, limits and features read back as
  the RECORDED facts they are; buffers and textures created with stated
  sizes and usages at the WebGPU spec's own usage bits; the queue write;
  the command encoder's copy pair under the stated layout law —
  bytes-per-row carrying the row, the real spec's 256-alignment for
  multi-row copies, rows-per-image carrying the extent, the block the
  `(h-1)*bytesPerRow + w*4` arithmetic sizes — and the compute pass:
  begin, the pipeline over a recorded WGSL module, the dispatch answered
  from the fixture's recorded storage-buffer bytes, the end; the finish
  answering its encoded-command count, the submit matching its recorded
  marker; the mapped-range reads, state beside the stream) wrapped by a
  pure-rho unit whose error surface names the condition — `no such
  adapter`, `device exists already`, `handle not live`, `invalid state`,
  `invalid argument`, `replay mismatch` — each positioned at the device's
  call counter (tombstoned at close; where webgl folded its binding-state
  refusals into `NotLive`, this unit's pass and map state is its own
  `InvalidState`, and `NotLive` stays the liveness family). The `Dev` and
  its destroyable resources (`Buffer`, `Texture`) carry the
  FramePool-shaped ownership law: copies share the one value, the drop
  hooks release the host side (a dropped device releases its whole pool
  mid-session), an explicit `destroy`/`close` answers once and every later
  call refuses named — and a RELEASE is a registry event, not a stream
  command, so a mid-session drop never desyncs the recording; a dispatch
  whose recorded outputs name a destroyed buffer refuses without consuming
  (the peek/commit split webgl's lane pinned). The built-in group is the
  deterministic replay engine over recorded command streams — JSON
  fixtures (the adapter's facts as the header, the closed command
  vocabulary in strict order, a dispatch's recorded outputs whole 4-byte
  words never past the buffer's recorded size; the format spelled in the
  group's header and the unit's doc), parsed by the compiler's
  `parseWebgpuTranscript`, replayed timing-independently: the next call
  must equal the recording's next command — same name, same arguments,
  same bytes — and a match applies the state (a write's bytes land, a
  dispatch's recorded outputs overwrite the named storage buffers' leading
  bytes, the copy pair moves rows under the stated layout, the
  texture-to-buffer direction zeroing the padding the stride leaves); a
  mismatch is the `replay mismatch` refusal that moves nothing. The real
  GPU half is the serial binding's real-USB clause — a real-WebGPU
  embedder behind the same group, out of this lane's scope and recorded as
  the unit's own note. `rho run` and `rho test` bind the group on every
  run — the empty recorded farm by default (every create refuses with `no
  such adapter`, the module still instantiates), `--webgpu-transcripts
  <dir>` names the fixture directory (the repository's live under
  `std/tests/fixtures/webgpu`, generated by the committed
  `tools/generators/webgpu-fixtures.mjs` pair — a rho driver's run through
  the real compiler laying the sessions' bytes, built through the unit's
  own encoders, and a freshness pin holding the committed fixtures to its
  output byte for byte), `--extern rho_webgpu=<shim>` replaces wholesale,
  `--wasmtime` refuses a webgpu module by name, and the capability page
  lists the unit under the new `webgpu` column. The unit's own encoders
  (`u32Bytes`/`f32Bytes`/`u32At`/`f32At`, `copyBytes`/`bytesPerRowFor`/
  `stageRows`, the stated-stride texel readers) are the composition the
  writes, reads and pins ride. The tests: the std/tests driver's law table
  plus the host-side lifetime count — four devices built and closed,
  twenty-two resources created and released, the balance closing exactly
  (`tools/std-tests-webgpu.test.mjs`), the CLI legs
  (`packages/cli/test/webgpu.test.mjs`), the doc fences compiled and
  pinned in `tests/std-docs/graphics.test.rho`, and two claimcheck probes
  (`webgpu/round-trip-law`, `webgpu/lifetime-law`).

### Changed

- **the extract function action keeps writes** — a selection that rebinds
  an outer binding (`x = v`, `x += v`) offers an extraction whose new fn
  returns the written binding and whose call site rebinds it, so the edit
  compiles and runs to the program's own answer (before, the write rode a
  parameter copy and was silently lost, or the offered edit did not
  compile at all); a write through a place (`xs[i] = v`) extracts with a
  `mut` parameter riding the shared object, and several escapes still
  refuse naming the count.
- **the std's and the libraries' largest units split into readable pieces
  (todo 51)** — a split is cut and paste under the module law: every file
  of the tree shares one namespace, so no import edit and no call site
  moves. `std/json` becomes `{mod, scan, tree, numbers, bignum, write,
  equal}`, `std/text` `{mod, case, lines, search, utf8, utf16}`,
  `std/regex` `{mod, parse, classes, emit, vm}` and `std/iter` `{mod,
  lazy, extremes}`; `graphics/linalg` becomes the sub-module directories
  `{vec, mat, quat, transform}`, `graphics/image` `{png, resample, yuv,
  histogram}` beside its own `{mod, rgba, mask}`, and `graphics/geom`,
  `graphics/svg`, `binary/inflate` and `nn/nn` split into files — every
  file under about 800 lines (the bound is a test's law now,
  `tools/packages.test.mjs`). `rho doc` reads the tree: a package page
  lists the modules it holds, a module page is its module doc with the
  items grouped by file and its sub-modules with a one-line summary each,
  a sub-module renders as its own page, a library package directory
  (rho.toml, sources at the root, no entry file) documents as the package
  tree instead of refusing a missing `src/main.rho`, and the capability
  page answers one row per module — the maximal source reading, the union
  over the whole tree, exactly the walk the capability page's composite
  states. The harnesses follow the move: the std suites, the site's
  payload and std chunks, the LSP's dependency units and claimcheck's
  probes all enumerate the directory units.
- **std/json's member sort keeps its worst case linearithmic** — a closed
  object's member list was sorted by a stable insertion sort, O(m²) shifts
  and key comparisons per object on the parse hot path, with the
  reverse-ordered member list a real document can carry as the worst case.
  `sortMembersInPlace` now rides the insertion sort for the first 24
  members (the typical object's path, unchanged) and a natural bottom-up
  merge sort past that: maximal non-descending runs, adjacent-run
  ping-pong merges, one scratch copy — both branches stable under the same
  strict-`<` tie law, so every input answers the same sorted, deduped
  array bit for bit. Measured (the committed A/B,
  `lab/results/stdalg.json`; method in `lab/notes/stdalg-census.md`): the
  16-object x M-member reverse-ordered kernel moves from the quadratic
  band (3.7x wall per member doubling at m=2048) to the m·log m band
  (2.06x) — 297 ms → 18 ms at m=2048, no regression at m=64. The census
  beside it walks all 57 std units: the per-call table/blob rebuilds
  (unicode, case, hyphen), ini's O(S²) section scan and the smaller
  bounded keeps are examined and kept with their reasons and growth
  curves; the member-sort pins (30-member reverse, duplicate-laden and
  already-sorted lists answering byte-identical canonical output) joined
  std/json's driver.
- **An import names a module, never a file — the module law lands (todo 51,
  phase a)** — the project grammar's three nouns are the law now: a
  **unit** is a `.rho` file or a directory of them; a **module** is what
  an import names and what compiles as one — the file `x.rho`, or a
  directory `x/` holding the entry `mod.rho` beside its sibling units,
  `pub` its boundary; a **package** is an npm-distributed directory
  holding a `rho.toml`, a `package.json` and its modules. An import is
  extension-less (`import "json";`, `import "std/json";`) and the `.rho`
  spelling is refused outright with the pointed fix — "an import names a
  module, not a file: write 'json'" (E0224; nothing is published, so
  there is no compatibility window). The candidates for `x` are, in law
  order, the file module `x.rho` and the directory module `x/mod.rho`,
  searched at the importing file's directory, then the enclosing package's
  root, then the named dependency's root; several answering is E0212
  naming both shapes (`util.rho` and `util/mod.rho`), and a path inside a
  module is refused with E0211 — "the files of 'json' are not modules;
  import 'json'" — while the cannot-resolve message lists the module
  shapes it tried; the self segment never spells (`import "./json";` is
  refused with the fix `import "json";` — the file's own directory is
  where unqualified names resolve). A directory without `mod.rho` stays a plain folder of
  file modules (`src/geom/vec.rho` stays `import "geom/vec"`); a
  directory module's files share ONE namespace — a split is cut and
  paste, no import edits, call sites unchanged — and a duplicate
  top-level name across two of its files is E0200 naming both files,
  diagnostics keeping per-file positions. The repository's own trees move
  with it: the kept codemod (`tools/codemod-import-ext.mjs`) stripped the
  extension from every import literal (std's sibling imports spell
  `import "text";` now, resolving beside the importing unit), the legacy
  `../std/<stem>.rho` keys left the site's `std-units.ts`, the
  playground's `project.ts` and the electron demo's `app.ts` together
  with the tests pinning them — every host registers one canonical key
  per unit (`std/<stem>.rho`) and its resolver joins a candidate spelled
  without a directory against the importing file's directory, the vendored
  demo std copies are refreshed verbatim from the repo's `std/` (image's
  sibling `math` joins the closure), and the LSP offers only module paths
  — the auto-import completions, the missing-import quick fixes, organize
  imports, the import-path completions and the document links all spell
  `vec` and `geom/vec`, never a file name.

- **The collector survives `rho_abi_reset` (the repeat-after-reset law,
  item 56's named follow-up)** — a `rho_gc_collect()` run after a
  `rho_abi_reset()` plus fresh re-leaks left two of thirty-two objects
  undisposed in the ring-with-trees shape, and read the plain ring's rank
  one cycle short. The reset's wholesale rewind zeroed the heap span and
  the collector's scratch-stack and alloc-log cells, but the disposal
  walk's stack kept its own cells — base, top and capacity — in the
  low-memory runtime region the rewind never touches, while its entries
  live in the heap the rewind hands back out. With the stale capacity the
  push's fast path (`top < cap`) wrote entries straight into whatever the
  fresh bump allocated over the old region — round two's own blocks —
  corrupting headers, counts and trailers until the next collect
  mis-rooted its survivors; the debug build's shadow-call stack carried
  the same latent break. The reset now zeroes both regions' cells (the
  shadow stack's in the debug build), so every lazily-reserved bump
  region re-reserves above the then-current bump exactly like the first
  round. The reset round law is pinned in
  `packages/compiler/test/cycle-collector.test.ts`: collect, reset,
  re-leak, collect — every round answers the exact cycle count, ends at
  zero live, runs each `Drop` hook once per node, and leaves nothing for
  the next reset, three rounds deep, at 256 pages; the plain ring's full
  rank after a reset; and the reset-only build's wholesale drop repeated
  across rounds.
- **The cycle collector repeats (todo 56)** — `rho_gc_collect` was a
  one-shot: after the first collect answered, a fresh cycle allocation
  trapped out of bounds in `rho_alloc`, a second collect trapped inside
  the walk, and a `Drop` hook reading an island-internal field string
  over-disposed (more hook runs than nodes, `__rho_live_objects` at −20).
  Three soundness fixes in the collector's passes: the disposal's child
  walk releases only rooted children's counts (a GRAY child dies through
  the pop loop's once-guard and a DEAD child's first word is already a
  free-list link — the old unconditional decrement bent the allocator's
  lists, and its re-push only queued duplicates); every gray member's
  `Drop` hook now runs in its own pass straight off the registry walk,
  before disposal frees the first block, so a hook reading an
  island-internal field retains and releases a live header instead of
  re-killing a freed one (the release's count round trip on a freed block
  whose link read zero read as a fresh death and pushed the block twice);
  and the freed answer is now the drain's back-edge sum — an edge whose
  target is already gray within the same piece — instead of
  `edges - nodes + islands`, which read differently depending on whether
  a tree hanging off a cycle sat earlier in the registry than the cycle
  (a ring with two leaf subtrees answered three cycles or six for two
  rings, by history). `rho_abi_reset` additionally zeroes the heap span
  it rewinds: every lazily-initialized bump region (the alloc-log table's
  empty-or-tombstone probe, the collector's scratch stack) reads the bump
  law's zero-above-the-pointer when it re-reserves, and the stranded
  previous round's words hung the first such probe. The repeat law is
  pinned in `packages/compiler/test/cycle-collector.test.ts`: collect,
  allocate fresh cycles, collect again — zero live twice, one hook run
  per node across rounds, a collect on the clean heap answering zero;
  the field-string hook shape at 200 rings answering 200 with the live
  counter never negative and exactly one hook per node; and the
  tree-beside-the-cycle shape answering one cycle per ring in any drain
  order. All three builds cap at 256 pages, the audit probe's bound.

- **The host's mode decides debug — and the plugin's options shrink
  (todo 53)** — one precedence in every host: an explicit option
  (`rhoPlugin({ debug })`, `--debug`, `--profile`) beats the profile the
  mode maps to (`[profiles.<mode>]` layered over `[build]`), which beats
  `[build]`, which beats the compiler default. `rho run` and `rho test`
  default to the dev profile when the manifest defines one, `rho build` and
  `rho package` to release; `--debug` is a one-off flag on run, test and
  build (refused on a prebuilt module, like every compile-shaping flag);
  and a `.rho` file named directly honors the manifest found walking up
  from it (or compiles standalone, silently, when there is none). Mode
  detection is per host — vite keys on `NODE_ENV`, then `config.command`
  (a `config.mode` naming a `[profiles.<mode>]` table selects it), webpack
  on `compiler.options.mode`, esbuild and `@play-rho/register` on
  `NODE_ENV` — and every automatic decision logs one INFO line naming its
  mode, its signal and its profile. The warning law: a release build with
  `debug = true`/`"full"` (or with alloc-log or coverage on) is a WARNING
  naming the cost and the fix; `strict: true` or `RHO_STRICT=1` makes it an
  error; a dev build with `debug = false` is an INFO line; and
  `debug = "full"` warns without a debugger's request — features never
  vary by mode. The plugins' options become `config`/`mode`/`debug`/
  `features`/`externs`/`dts`/`std`/`link`/`strict` (the same set, precedence
  and log lines in the vite, esbuild and webpack plugins and the register
  loader): `std: false` refuses `import "std/…"` with an error naming the
  setting, `stdRoot` is gone (std is the `@play-rho/std` dependency,
  overridden by a path dependency in `rho.toml`), and the plugins now read
  the manifest's `[build]`, `[profiles.*]` and `[web]` — `[web.views]`
  finally applies under vite. What debug carries in the browser: the glue
  renders the trap record and the shadow call stack under a runtime error
  (`integer overflow at src/app.rho:5:9` under the `at fn (…) ← …` trace,
  the playground's own path), a dev build prints the leak report to the
  console on page unload, and `debug = "full"` stays a debugger's request
  (the DAP adapter), never a mode's.

- **field reads borrow their base: the borrow-sandwich pass deletes the
  paired increment/decrement around borrow-only reads** — rc-insert's read
  discipline turned every read of a heap local into `dup t, x` plus a release
  of `t`, even when the window's consumer only reads: a scalar field load, a
  `storeField` container base, a borrowed call's receiver or argument. The
  pass (rcborrow.ts, between temp-local coalescing and the balance verifier)
  deletes the pair and points the reads at the source slot: the temp may ride
  borrow positions only, the source is never written or consumed inside the
  window (a consumed slot is emitter-zeroed; a borrowRecv `callIndirect`
  callee is a read and composes with the borrowed-env convention, while the
  `cfnref$` owned-env thunks' dup'd closure arguments stay real transfers
  that refuse), no control instruction sits between, and nested windows
  rewrite outer-first. The object's count never rises and never reaches 0,
  so weak-timing modules observe identical answers and the verifier's law is
  unchanged. Measured: the particle-system get/mutate/set loop runs ~2x
  faster (32.3 vs 64.4 ms at 2M steps, the six dup/drop pairs per iteration
  were the loop's dominant cost), json@8MiB lands on the noise floor, and the
  record carries one honest regression with its mechanism pinned (the
  allocate-then-read shape's removed calls were hiding its store-to-load
  exposure — the stack-allocation design in lab/notes/escape-analysis.md is
  that shape's fix, with the shadow-stack emitter hooks named). Final-IR
  dup/drop: 40-image-pipeline 1057/1805 -> 486/1234, 48-compress 557/944 ->
  389/776, json 514/1087 -> 452/1025. See lab/notes/escape-analysis.md and
  lab/results/escape-proto.json. The landed lever re-measures through its
  own off switch (`borrowSandwichOpt: false`, one compiler for both sides,
  era-free): lab/results/rcborrow.json carries the walls, the final-IR
  table and the honest structChurn regression beside its committed harness
  (lab/rcborrow-ab.mjs).
- **the loop-invariant hoist resolves the compound-index form's dup-temp
  receiver to its invariant source** — `counts[b] += 1` in a loop lowers the
  receiver to a per-iteration `dup` of the outer table, and the hoist scan
  refused the temp wholesale, so the compound form kept re-reading its
  receiver's header words on every iteration. The scan now records each dup
  (destination -> sources): a receiver whose only in-loop writes are dups of
  one never-written, never-dropped heap local names that local's object for
  the whole loop, the prologue reads the source's length and data pointer
  instead of the temp's, and the borrowed-site demand relaxes for resolved
  receivers only (the form's owned write-back drops the per-iteration temp
  while the source keeps the object pinned; an unresolved receiver's drop
  would still refuse). Values are bit-identical — the hoisted words equal
  what a per-access load through the temp read, and no bounds check is
  removed — so the same failing index reports the same length and offset as
  before. The corpus census (161 units collected, 126 compiled) counts the
  refused class at 248 (site, loop) pairs across 122 unit/function rows
  (`text.editDistance`, the image histograms, `audio.echo`,
  `inflate.buildHuff`/`canonCodes`/`dynamicFrom` among them), all resolved
  to zero; the four reference kernels compile byte-identical (the survey's
  banked verdict holds — `lab/notes/receiver-length-tracking.md`), a
  dedicated compound-form histogram kernel (`lab/rcvlen-kernel.rho`) shows
  the magnitude on the engine that still pays the loads — wasmtime 40.0.0
  -13% net of the spawn floor, byte-identical fir control ±6% on the same
  windows — V8 between parity and -25% across windows (its own wasm load
  elimination sometimes absorbs the reads), and total corpus compile time is
  unchanged (ratios 0.958-1.017 under parallel load). The census A/B and
  method live in `lab/rcvlen-census.mjs` / `lab/rcvlen-ab.mjs` / 
  `lab/results/rcvlen-dup-temp.json`; the hoist pins carry the resolution
  (the dup-fed sites annotate onto the source's pair, the loadField names
  the source, and a rebound-source twin keeps per-iteration loads).
- **the playground's std picker marks the units it can run** — the
  capability matrix's inference now answers the browser playground's unit
  list. The site's build step renders the std tree through the capability
  page's own walk (`tools/capabilities-page.mjs`'s rows — the compiler's
  `inferSourceCapabilities`, the same inference `rho doc --capabilities`
  and the generated page read) into a per-unit index
  (`app/data/generated/std-capabilities.ts`), crossed with the engine
  grid's Chrome row and the playground run path's host-group binding set —
  named for the first time as `BOUND_HOST_GROUPS` beside the run path that
  binds them (`rho_clock`, `rho_canvas`, `rho_webaudio` in
  `@play-rho/playground/core`). The std view renders the index: every
  unit's row is marked per its capability row — bare when the unit runs
  here (the pure rows, the simd rows under the browser's yes, the bound
  clock, canvas and audio rows), and with a badge naming the missing
  capability when it does not: std/io (the `stream` group),
  std/log (`console`) and std/securerandom (`crypto`) today, and any
  wasm tier a refusing engine row names. The badge and the row's tooltip
  read the page's copy layer, so the language switch re-renders them;
  the list now renders at mount (it used to wait for a filter keystroke),
  and a gated row stays clickable — opening the unit is the honest way to
  meet the named refusal at instantiate. The index is generated, never
  hand-maintained: `tools/capabilities.test.mjs` pins its content law
  (per-unit answers recomputed from the rows) and the file's freshness,
  the playground package's core test pins the binding set's run behavior
  over the real std units (a bound group's unit runs through the page's
  own execute path, an unbound group's unit refuses naming the group),
  and the site's fast leg pins the marking copy both languages render the
  badges with.
- **the `unwrapOr` match has its own lint (W0213 manual-unwrap-or), and
  `rho lint std` gates at exit 0 over a named keep list** — the checker
  records every two-arm `match o { Some(x) => x, None => d }` it resolved
  over the builtin Option/Result (the Result twin included, either arm
  order, qualified or bare spellings), and `rho lint` renders the
  suggestion with a mechanical fix that spells the match as
  `scrutinee.unwrapOr(fallback)`. The fix fires only where it is
  behavior-identical: the method evaluates its fallback eagerly (the match
  evaluates it only on the absent arm), so a computed fallback — a call, an
  index, arithmetic, a block with a `return` — never reports, a loose
  scrutinee's fix takes the grouping, and the fix refuses a comment outside
  the two regions whose text survives (the scrutinee's and the fallback's).
  The type truth is the checker's own, so a user enum with `Some`-spelled
  variants never records. The census ran over std and the whole tree:
  every hit was a true positive, std's sixteen became `.unwrapOr(...)`
  through `rho lint --fix`, and the tree carries none. The manual-index-loop
  backlog the fixer refuses is now named, not open: `std/lint-keeps.toml`
  carries one `[keep.<label>]` table per deliberate keep (code, path, line,
  reason — the diagnostic's own refusal clause plus what the loop is);
  `rho lint` honors the nearest `lint-keeps.toml` walking up from each
  linted file, suppresses exactly those findings, and refuses a stale entry
  (one whose finding moved or was fixed) and a malformed one, so the gate
  stays honest — `rho lint std` exits 0 while every keep is named, 27 of
  them, and the W0212 singles the lintfix3 landing left standing behind the
  all-or-nothing-per-file law are applied now. The W0210 diagnostic's
  fixless wording names its refusal facts, so a keep's reason quotes the
  diagnostic.
- **the `rho_debug` section is binary, and it spells only what the build
  kept** — the instrumented build's step-hook map and the coverage build's
  statement map (todo 42's encoding law) leave UTF-8 JSON behind. Three
  laws: a tree-shaken body's frame is dropped — its code never reached the
  module, so no stop can ever name its id (the text-and-json probe of the
  todo's measurement carried 137 frames for 23 kept bodies; the section now
  spells the kept 3, and the frame ids stay the lowering's, so a stop's
  (frame, stmt) pair reads the same); a spillable local is recorded ONCE
  per frame with the live range(s) naming it — the run(s) of the frame's
  step list whose spill lists the local — instead of every step repeating
  the full locals list; and the payload is LEB128 integers over ONE shared
  string table (function names, local names and the rho type spellings
  intern once and ride as indices), version 2, with the region base as the
  one signed word and the `cov` payload (base + every slot's source span)
  spelled in the same integers. The readers move together: the DAP adapter
  and the playground debugger decode through the shared `readDebugSection`,
  whose decoded shape (and each stop's visible-locals set) is exactly what
  the JSON spelled, so `rho-dap`'s and the playground's suites pass
  unchanged, and `rho test --coverage`'s report is byte-for-byte the same
  values (it reads the counters through `EmitReport.coverage`, untouched).
  `rho build --report` prints the section's size against the code section —
  `rho_debug section N bytes (F frames, L locals, S steps) against code
  section X bytes` — as a measurement, not a gate: the text-and-json
  fixture's section fell from 623,929 bytes (the JSON era's shape at
  today's std tree; 541 KB on 2026-12-20) to 534, and the kept-heavy
  examples fell ~50x (69-json 642,254 -> 12,346; 39-csv-to-json
  1,051,189 -> 18,680).
- **std's accelerated/baseline pairs land for the linear-algebra and image
  hot paths (todo 34)** — every accelerated kernel in `std/nn` (the
  `matmul` and `matmulBlocked` products, the `add`/`sub`/`hadamard`/`scale`
  elementwise family, `conv2dValid`/`conv2dSame`, `denseBackward`,
  `sgdStep`, `sgdMomentumStep`) now carries its `#[cfg(simd)]` arm beside a
  bit-identical `#[cfg(not(simd))]` baseline, and `std/image`'s PNG
  defilter gains the Up-row add as the unit's second pair (`addPrevRow16`:
  per-byte SWAR through the i32x4 windows — clearing each byte's high bit
  before the add keeps every carry inside its byte, and the xor restores
  the result byte's top bit, so the bytes land the exact mod-256 sums).
  Because an export is one ABI name, each pub kernel is a one-call wrapper
  over its private pair (the shape std/image's `copyRow16` pioneered); the
  units compile pure under `features = []` and instantiate from the empty
  import object. `tools/capabilities.test.mjs` pins the law end to end:
  the unit's own api drivers run under both builds and print
  byte-for-byte identical lines (the default side stays pinned against its
  `Math.fround` oracles), and a 65 541-column Up-filtered PNG walks all
  65 536 byte pairs through the SWAR add under both builds against the
  fixture's own recurrence. The capability page
  (`docs/capabilities.md`, regenerated by `tools/capabilities-page.mjs`)
  gains the engine cross the todo named: the unit matrix crossed with the
  engine matrix's committed grid for the three engines the repo tests,
  stating per engine what runs — the test holds the committed grid to the
  live probe answers (Node in-process always, wasmtime when one is on
  PATH) and recomputes the per-engine verdicts from the unit rows.
- **`rho lint --fix` is sound, and it leaves canonical text** — the std sweep
  of 2026-12-20 found the fixer buggy three ways and worked around each by
  hand; all three are fixed in the tool. A parenthesized operand's fix
  deletes exactly the ` as T` text after the closing paren (the parser spans
  `(x)` like its inner expression, so the operand's recorded span stops
  inside the grouping — the old region ate the paren and left loud E0100s).
  The revert law compiles the file AS WRITTEN: a program-shaped file (a
  `*.test` file, a file declaring `fn main`) is its own root, and the old
  recheck compiled the pre-fix in-memory source, blessing a rewrite that
  broke the bytes on disk while reporting the file fixed. And the checker's
  redundant-cast recording no longer flags a cast whose removal re-types
  the operator: a pair of casts each redundant only while the other holds
  the width (`checked.rho`'s `a as i64 + b as i64` overflow forms,
  `font.rho`'s bounds sum, `image.rho`'s blur differences), a shift's
  width-bearing left cast, and a cast the sibling literal's adaptation
  leaned on (`len as i64 * 8`) all stand unflagged — the narrower form the
  fixes would compile into still type-checks, so only the revert law stood
  between a mechanical fix and a silent semantic change. `--fix` also
  writes the fixed file in the formatter's canonical form (an unplaceable
  comment leaves the raw fixed text; a comment is never lost), so the trees
  the repo pins formatter-clean come out of `--fix` gate-green. `std` is
  re-fixed through the repaired tool: 69 unsound W0212s stop reporting and
  14 sound singles the sweep's hand-workaround had kept are now applied;
  `rho lint std` names 105 deliberate keeps (86 W0210, 19 W0212) where it
  named 188.
- **the runtime's slot hash mixes eight bytes a step, and `Map`/`Set`
  probing walks a control-byte array** — the slot hash is an xxhash64-style
  mix (one 64-bit round per eight-byte little-endian load, two overlapping
  in-bounds u32 tail rounds, the avalanche folded to i32, the result forced
  past the two slot sentinels as before), and each slot carries a state
  byte in a compact array beside the slots (0x00 empty — free on the
  zero-filled allocation, 0x01 tombstone, occupied = `0x80 | hash >>> 25`).
  The probe keeps the old walk's fast paths — the start slot's cached-hash
  word answers a hit at the run head, its empty byte answers a miss or
  hands an insert its write slot — and the displaced walk reads the byte
  array, so empty and tombstone tests never touch the slot array. Map and
  Set iteration order is unspecified across toolchain versions and
  deterministic within one (the standing law); this change moves that
  order. Disposal recycles the control array beside the slot array.
  A/B-recorded in `lab/` (todo 20's Layout row): rho 0.97x on the composite
  `strmap` unit against the previous emitter, fill 0.96x, 40-char keys
  0.91x, warm gets 1.00x (`lab/results/strhash.json`,
  `lab/notes/strhash-map.md`).
- **the CLI help surface is rebuilt** — `rho help <command>` (and
  `rho <command> --help`) prints a one-screen page per command: a usage
  line, a one-line summary, the flags as an options list, at least one
  worked example, and the command's own exit-status line (`rho run`'s
  seven-paragraph wall is gone), and `rho help` with no command prints the
  command list with one-line summaries — the same lines the pages carry,
  so the list cannot drift from them. The stale-list law lands with the
  pages: no page hardcodes a count or enumerates a list another surface
  owns — the lint page names no lint code (it points at `rho lint --list`
  and `rho --explain`), the reserved feature tiers are read out of the
  compiler's own table at run time, and the [build] key list lives on the
  build page alone with the other override pages pointing back at it. The
  manuals live in one per-command table (`packages/cli/src/help.ts`); the
  parser↔manual cross-check keeps its directions and gains the shape laws
  (usage, summary, options, an example, the exit status, the 44-line
  screen ceiling) in `packages/cli/test/help.test.mjs`.
- **`std/json`'s parse is restructured onto a byte cursor** — the ~1 MiB
  json kernel runs at 1.40x its hand-rolled JavaScript twin, down from
  3.58x: the parse caches the document length once and reads bytes
  unchecked behind the loops' range proofs, scans strings in two phases
  (a validating walk folding each escape's UTF-8 length, then a presized
  materialize whose escape-free bodies are raw span copies), builds the
  tree on an explicit stack whose scalar frames ride parallel i32 stacks
  over two arena arrays, and scans each number once so the float path
  rides Clinger's exact bound, falling to the shared bignum converter
  only on a miss. No `pub` surface changes; every pinned message,
  offset and golden holds bit for bit.
- **the first principle reads "WebAssembly first."** — the "WebAssembly is the
  target, not the first of several … no native backend is planned" wording
  leaves the overview, the README, the spec page and the charter, and
  "Native backends" leaves the charter's and the roadmap's non-goals: the IR
  and the memory model stay portable, and the principle says nothing about
  what comes next. `spec/1.0-target.md` drops its native-backend aside.
- **integers: the lossless widening, and the literal-law audit fixes** —
  a `byte` value widens to `i32` or `i64`, an `i32` value to `i64`, an
  `f32` value to `f64`, wherever it flows into the wider slot: either
  operand of `+ - * / %` or of a comparison (`< <= > >= == !=`), a shift's
  left side (the count itself never widens — a bare literal count keeps
  its own `i32`, so `b << 1` with `b: byte` is an unmasked i32 shift), an
  argument, a `let` or assignment value, a return, a field initializer,
  a block tail (an `if` unifies its arms to the wider width). The inserted
  widening cannot change the value, only its width. The boundaries hold:
  integers and floats never mix implicitly (the mismatch error names the
  cast), `char` and int never mix, the bitwise three `&`/`|`/`^` take one
  type on both sides (the mismatch error says to cast), a generic `T`
  pins exactly (no widening through `T`), collections demand exact
  element types, a compound assignment widens only its value into the
  place, narrowing stays explicit with `as`, and an overload resolved
  only through widening loses to any exact-match member — two members
  both reachable only by widening are an ambiguity (E0205), never a
  silent pick. Alongside, **`Bytes.get(i)` answers `byte`** (as do
  `getUnchecked(i)` and the `b[i]` read, the value `for b in bytes`
  always yielded): a read feeds an `i32` slot or expression with no cast,
  and the sites that want i32 width — the bitwise operands, the index
  arithmetic — spell `as i32` now (std migrated throughout; the
  luma-weight and CRC shapes carry the explicit widths with a comment
  saying why). The literal law loses the i32 wrap window: a literal
  outside its annotated type's signed range is E0200 naming the range
  (`2147483648` is an error, not `-2147483648`; the hex bit patterns wait
  for `u32`), and unary minus folds into the integer literal before the
  range check, so the minima spell directly — `-2147483648` and
  `-9223372036854775808i64` compile (the `-9223372036854775807i64 - 1`
  idiom keeps working beside them). A cast the widening makes redundant
  is **W0212** (`redundant-widening-cast`): `rho lint` and the language
  server report it where the value already widens to (or already carries)
  the cast's target, with a fix that deletes the ` as T` text and never
  touches a comment in the deleted range; a plain compile stays
  warning-free. Pinning: `tests/language/widening.test.rho` runs the
  acceptance lines through the real pipeline (the `.len()`/i64 mix, the
  `Bytes.get` i32 slot, the minima's values, the overload ranking, the
  generic exactness), the compiler suite gains the widening-boundary
  census and the rewritten literal-range block, the LSP suite pins the
  W0212 publish and its code-action removal, the claimcheck registry
  trades `lit/i32-wrap-window` for `lit/i32-wrap-window-reject`, the two
  minima probes, seven `widen/*` probes and
  `lint/redundant-widening-cast`, and `docs/errors.md` is regenerated
  (49 codes). The spec's type-system section and its Chinese twins state
  the new laws.
- **the site's Chrome-leg pins re-measured against the landings the fast
  loop never saw** — the site's Chrome page test rides the browser suite,
  so the canvas landing and fill40b's std/lru, std/log, std/xml (the
  shipped std units are 56 now), the docs50 landing's migration guides and
  cheat sheet, and prim3's builtin-primitive registry docs each landed
  under stale pins. Re-measured, every moved pin naming what joined: the
  api page's doc-fence count 149 → 157 (canvas 1, log 5, lru 1, xml 1
  fences); the payload sweep 52 `?std=` arrivals / 537 unique / 54
  multi-file → 56 / 567 / 58, every payload still compiling on arrival;
  the api page's section and card counts 53 → 57 and 52 → 56; the std
  unit chunks total 874.60 → 920.88 (< 960, the four new unit chunks);
  the api chunk past its 160 ceiling at 160.09 (< 168 — the
  `Weak.new`/`upgrade` and `fromBits`/`fromBytes` doc runs); the search
  index past its 95 ceiling at 95.80 (< 102 — the primitive registry
  docs); the run worker past its 6 ceiling at 7.18 (< 8 — the canvas
  landing's `rho_canvas` extern group joined the run paths, as the clock
  landing's `rho_clock` did before); regex's unit chunk past its stale 23
  ceiling at 23.01 (< 24 — the inline-enums landing moved its cells onto
  Slot/Cell); the changelog page's kind list gains the second Unreleased
  Deprecated (std/test's free-function wrappers, per spec/versions.md's
  deprecation law); the phone-width drawer carries the nine-page Docs
  panel (15 links); and the keyboard walk's second panel stop is the
  migration guide. Page fixes beside the pins — the static fallbacks the
  copy updates missed (each page's no-JS text must BE the dictionary's
  English): the guide's memory paragraph ships the `Weak[T]` spelling,
  the guide's modules paragraph gains the `std/canvas` extern clause, the
  FAQ's cycle card reads `.upgrade()`, the cheat sheet's method note
  drops a stray space inside `<code>?</code>`, and the examples gallery's
  memory lede and the weak example's static title carry `Weak[T]` too.
- **the debugger lands: the instrumented `debug = "full"` build and the
  `rho-dap` Debug Adapter Protocol adapter (todo 42's phases 2 and 3, on
  top of phase 1's shadow-stack backtraces)** — `debug = "full"` in the
  rho.toml `[build]` section is the instrumented build: everything
  `debug = true` carries (the debug_assert checks, the overflow traps,
  the shadow call stack) plus the debugger's leg, in three pieces. The
  lowering inserts one zero-argument call to a synthetic
  `rho_debug.step` extern at every statement boundary — before the
  statement executes, so a stop reads the values the statement is about
  to see, and a `let`'s own binding is not visible at its own boundary —
  and records each site's span and the locals visible there (innermost
  scope first, shadowed names resolved to their innermost binding;
  scalars, heap pointers and the values of boxed `let mut` captures
  spill, group-typed and v128 locals never do). The emitter spills each
  site's visible locals into the function's frame shadow block — 8-byte
  slots laid out after the counter region, a boxed cell's value loaded at
  the value's own width — writes the (frame, stmt) header ids, and spells
  the whole layout in a `rho_debug` custom section (JSON: the region's
  absolute base, every frame with its id, function name, block base, the
  spillable locals' names, slots, widths and rho types, and the statement
  sites with their source spans). The step call rides the ordinary extern
  call machinery — every IR pass treats it like any other void extern
  call — with one refusal: the inliner keeps a stamped callee a call,
  because a spliced copy would execute under the caller's name and emit
  the caller's frame id, misattributing the stop and leaving every
  breakpoint armed on the callee's site unhittable. `build.debug` widens
  to `boolean | "full"` in the manifest, the parse accepts the spelling,
  and `"full"` implies alloc-log exactly as `true` does. The hosts bind
  the import under the clock's law: the compiler's `run()` takes
  `debug: { step }` (one `DebugStepEvent` per boundary — frame, stmt and
  the instance's memory — and a blocking callback pauses the module, the
  breakpoint law) and binds a no-op whenever the module carries step
  sites but no observer; `rho run`/`rho test` do the same, so an
  instrumented module runs at full speed with no debugger attached, and
  `--extern` cannot override the namespace (`rho_debug` joins
  `wasi_snapshot_preview1` and `rho` as host-provided). `--wasmtime`
  refuses the instrumented build by name — the hook needs the
  in-process engine, the oom-hook law. The phase-2 acceptance lands as
  the design did: the hook binds on every instrumented run, and an
  instrumented module runs like the plain debug build — same result,
  same stdout, same export surface — with the `rho_debug` section as the
  only delta; a program with no statement boundaries collects no sites,
  adds no extern and stays byte-identical to the plain debug build. The
  adapter (`rho-dap`, in `@play-rho/lsp`) speaks the Debug Adapter
  Protocol over stdio with Content-Length framing: initialize/launch,
  breakpoints by source line (verified against the statement sites, an
  unverified line named), configurationDone, threads/stackTrace/scopes/
  variables (the locals decoded from the spilled slots — scalars by
  value, strings by reading the heap object, collections and composites
  summarized), evaluate (the frame's visible locals by name — no
  pretending there is a runtime evaluator for a compiled language),
  continue/next/stepIn/stepOut (the step flavors ride the debug build's
  shadow-stack depth), and the disconnect/terminate pair; the module's
  stdout streams as output events. The debuggee runs in a
  `worker_threads` worker whose step import parks in `Atomics.wait` —
  the main thread resumes it and reads its memory over a
  SharedArrayBuffer control channel — so a stopped debuggee holds no
  main-thread state; the session core (`DebugSession`) and the protocol
  layer (`DapServer`) are browser-safe and transport-free, the seam the
  playground's phase-4 panel will drive. VS Code integration ships as
  the launch shape — `{"type": "rho", "request": "launch", "program":
  "app.rho"}` (or `source`/`path` for a client that carries the text) —
  documented on the adapter and beside the guide's debugging card; the
  wire protocol itself is pinned by the lsp suite's DAP client-stub test
  over the real adapter, session and worker debuggee (breakpoint stop,
  locals, the three step flavors, evaluate, output streaming, exit — a
  full VS Code debug-session test stays disproportionate against that,
  and the extension's own editor tests keep their lane). Tests:
  `tools/debug-step.test.mjs` pins the boundary semantics, the spill
  (including a boxed i64 spilling whole — a pointer-width load would not
  even validate), the section's shape, the inliner's frame law, the
  no-op run and the section-only-under-"full" delta; the lsp suite's
  `debug-dap.test.ts` pins the protocol wire behavior end to end; the
  claimcheck probes (`debug/step-hook-presence`, `debug/step-noop-run`,
  `debug/step-absent-plain-debug`) hold the import surface, the no-op
  completion and the plain-debug absence through the real pipeline.
- **std/test grows the `mut self` method form and a generic `eq[T]`** —
  the suite once threaded a value through every call (`let s =
  test.suiteNew(); let s = test.eqI32(s, "add", 3, 4);`), the spelling
  from before the language had `mut self`. The checks are methods now:
  `let mut s = test.suite(); s.eqI32("label", want, got);` — `suite()`
  builds the suite, every check (`isTrue`, `eqBool`, `eqI32`, `eqI64`,
  `eqStr`, `eqBytes`, `eqF64`, `approx`) and every verdict (`failed`,
  `checked`, `report`, `exitCode`) rides the receiver, and the suite is
  the one object: every alias sees the count advance. Beside them
  **`eq[T]`** is the generic equality check over the language's `==`:
  the builtin structural equality compares by value (the primitives,
  string, Bytes, tuples and arrays) and a type with a user `impl Eq`
  uses its own law — structs, tuples and enums pin their checks without
  needing `Show`; the failure line renders both sides through Show
  (`label: want P { x: 1, y: 2 }, got P { x: 3, y: 4 }`); `f64` keeps
  plain IEEE `==` there (no NaN clause — comparisons that can meet a
  NaN stay on eqF64 or approx). A method cannot carry its own type
  parameter, so `eq[T]` and `eqShow` stay module functions that record
  in place — the receiver spelling `s.eq("label", want, got)` is the
  language's receiver-first ride onto the module function and works
  exactly like a method call. `approxF64` and `ulpDiff64` are
  unchanged. The unit moves to 1.1.0; its driver runs the method form
  and pins the generic check character-for-character (the in-place
  count included), and every `tests/examples/*.test.rho` suite plus the
  examples tree (`examples/60-test.rho`, the example projects' own
  `src/*.test.rho`) spells the method form.
- **the error convention (todo 30) is closed: the style guide's Errors law
  gains its two tree-true allowances, the std suite pins the string-error
  census, and the showcase chain example migrates to the local-enum shape**
  — the audit against spec/style.md's four-part law: std's 29 error types
  (11 multi-shape enums, 18 single-shape structs carrying the reason and,
  where one exists, the position as fields) are all `pub`, every
  Result-returning unit names its own error type or a
  bridged/reexported one, the five `From` bridges (svg/design ← geom,
  image ← inflate, audio ← dsp, codec ← io) carry the crossings, and the
  only `Result[_, string]` spellings in the units ride `///` doc-fence
  mains teaching exactly that form. Three landings close the item:
  spec/style.md's first Errors bullet now states the shapes the tree
  actually ships — a unit whose failures share one shape answers a `pub`
  struct carrying the reason and, where one exists, the position, matched
  by the struct pattern — and the second bullet gains
  the not-enriching allowance: a unit extending another unit's surface may
  answer that unit's error type (std/bits rides bytesio's `BioErr`;
  std/font's `pathPoly` walk refuses exactly when std/geom's flattener
  does and answers `GeomErr`) — both with zh twins in spec/zh/style.md;
  the std suite gains the error census (no unit returns a string-error
  `Result` outside a doc fence — the scan strips `///` lines and reads the
  joined remainder, so a formatter-wrapped type cannot hide — and every
  error type a unit declares is `pub`); and examples/39-csv-to-json, the
  three-unit chain (csv, parse, json), drops its three `mapErr` adapters
  for a local `AppErr` — one variant per unit, a `From` bridge apiece, a
  `RoundTrip` variant for the fixed-point refusal — whose bare `?`
  crossings fail the compile if a bridge goes missing and whose failure
  line reports through the synthesized Show (`error:
  Csv(csv.CsvErr { … }) at 39-csv-to-json.rho:24:14`, pinned by hand
  through a run of the failing shape); the examples leg pins the chain's
  shape (no `mapErr` in the code, `main` answering `Result[i32, AppErr]`,
  one bridge per lifted unit) and the example's run is byte-identical
  (stdout unchanged, exit 150).
- **the README is the landing page — 1,379 lines become 353** — what and
  why, two compiled snippets (the fib example and a `?` / `Result` /
  format-spec program), install and get started, `rho help` named as the
  tools' manual, the tarball recipe and links. The reference material moves
  to its homes: the works-today list links [docs/status.md](docs/status.md)
  (the claimcheck-generated page it already was), the safety contract's home
  is the site's spec page, the std table's home the site's std reference,
  and the long laws — imports and dependencies, the std-as-builtin-dependency
  order, the boundary and the build profiles — live in
  [spec/overview.md](spec/overview.md), the interop page and
  `rho help <command>`. The principle paragraph states the charter's law
  verbatim: WebAssembly is the target, not the first of several — no native
  backend is planned. The drift-proofing harness re-keys to the smaller
  page: `tools/readme.test.mjs` pins the two snippets' results and the
  nine-tarball recipe, the syntax index's readme markers cover exactly what
  the README carries (the spec keywords keep pinning every construct), the
  site test's safety sentinels pin the spec page alone, the roadmap's
  stage-11 line and the cycle diagnostic's cause text point at the new
  homes (`docs/errors.md` regenerated).
- **builtin primitives are std-only; the surface is camelCase** — the
  snake_case runtime primitives (`array_new`, `str_from_bytes`, `weak_new`,
  `f64_from_bits` and their kin) resolve only inside the files the project
  loader resolved under the `std` dependency; everywhere else the name is
  undefined (E0205) with the camelCase spelling named in the message, since
  every primitive has a user twin. Before hiding them the missing camelCase
  twins landed: `Weak.new(v)`, `w.upgrade()` (the `Weak[T]` method surface),
  `f64.fromBits(b)`, `f32.fromBits(b)`, `string.fromBytes(b)` and
  `string.fromBytesLossy(b)` join the existing statics and constructor
  sugar, `Weak[T]` is the weak-reference type's only spelling (the lowercase
  `weak[T]` form refuses with the pointed error naming `Weak[T]`), and
  `rho doc --builtins` lists exactly `print`, `println`, `eprint`,
  `eprintln`, `readLine`, `assert`, `debug_assert` and `unreachable` under
  Functions — the primitives moved to a separate runtime registry documented
  in the new spec/internals/primitives.md. The naming law goes into
  spec/style.md (user-visible names are camelCase or PascalCase; snake_case
  belongs to the runtime primitives and is never user-visible), the tree's
  user-code call sites migrated to the surface (examples, tests/syntax,
  lab kernels, the claimcheck registry's probes — which gain the
  std-only refusal pins and a camelCase surface run), and the std tree's
  own calls moved onto the surface spellings too.
- **a trait impl now carries exactly its trait's requirements — an extra
  method is refused at the impl (E0222), and the generic-impl crash it
  used to crash the checker with is gone** — `impl Trait for Type` (and
  the generic template `impl Trait for Type[T]`) declaring a method the
  trait does not require is refused: the diagnostic names the method and
  the trait's requirement set and points at the inherent-impl fix
  (`move 'extra' into an inherent 'impl P'`), the method never registers
  on the type, and a call site spelling it reads the ordinary no-method
  error (E0206) instead of a `TypeError` from the checker's generic
  trait method materializer — whose requirement lookup (`find(...)!`)
  could miss on exactly this shape (a generic impl with an extra member,
  then a call to it) and is now guarded. The law was always the spec's —
  the trait is the whole contract, nothing else belongs in the impl —
  and it now holds on both impl forms; the fix it names compiles (the
  method moves into `impl P` / `impl W[T]` and works as an ordinary
  method), the operator traits, `From`, `Drop`, the Show and json-tree
  synthesis keep their exact shapes, and the census pins E0222 with a
  compiling reproducer (`docs/errors.md` regenerated; the claimcheck
  registry gains `trait/impl-extra-method-refused` and
  `trait/impl-extra-method-generic-refused`).
- **string templates: the format-spec grammar's wider surface, and the
  decimal reading** — `"${expr:spec}"` grows the knobs the digit law
  always wanted: alignment letters `>` and `^` beside `<` (center splits
  the pad `need/2` left, the rest right; strings and the `bool`/`char`
  plain forms sit left until an explicit `>` right-aligns them — the
  Spec default the examples always pinned), grouping commas `,` every
  three digits behind the sign and any radix prefix (`1234567:,d` is
  `1,234,567`, `200byte:,b` is `11,001,000`), the radix prefix flag `#`
  (`255:#x` is `0xff`, zero-fill lands behind it: `255:0#8x` is
  `0x0000ff`), the exponent types `e`/`E` rounding the exact digits at
  the precision (`12345.678:.2e` is `1.23e4`), and a dynamic width or
  precision — `${expr}` — any `i32` expression evaluated at run time,
  unbounded where the literal digit runs keep their 1024/27 bounds. The
  knobs read in Rust's order (`<` `>` `^`, `+`, `0`, `,`, `#`, width,
  `.prec`, type), every element at most once, misplacement an E0100 at
  its character, and the checker refuses every spec its type cannot take
  (E0200): `,` on a `bool`, `#` without a radix type, a dynamic part
  that is not `i32`. Alongside, **`fmt.roundHalfAway(v, digits)`**
  answers the decimal question the eye asks: the shortest decimal that
  reads back as `v` — the digits the template spells — rounded at the
  digit, ties away from zero, the result the f64 nearest to that decimal
  (`roundHalfAway(2.675, 2)` is `2.68` where `${2.675:.2}` is `2.67`,
  because the binary 2.675 is really 2.674999...; `-0.5` at 0 rounds to
  `-1`, signed zero passes through, nan and the infinities return
  unchanged). std/fmt moves to 1.4.0; the language tests gain
  `tests/language/string-templates.test.rho`, the claimcheck registry
  the default-law, knob and roundHalfAway probes.
- **the default float text is the Rust-Debug-like layout** — the digits
  stay Dragon4's shortest round-trip form, but the layout law changes:
  fixed while the decimal exponent of the leading digit sits in -4..15,
  scientific `d[.ddd]e[-]exp` (no `+`, no zero padding) outside it, and
  an integral value in the fixed layout carries a trailing `.0` —
  `1.0` prints as `1.0` (not `1`), `-0.0` keeps its sign, `3.5` is
  unchanged, `1e-4` prints as `0.0001`, `1e-5` as `1e-5`, `1e15` as
  `1000000000000000.0`, `1e16` as `1e16`, and `1e21` stays scientific.
  A float's text can never read as an integer's again. JSON's own number
  law is untouched (`2.0` serializes as `2`). The compiler's
  shortest-digits oracles follow the new layout, the exponent switch
  points are pinned (`1e-4`/`1e-5`/`1e15`/`1e16`), and every
  float-printing pin across std, the examples, the showcases and the
  site moved to the new spellings.

- **`rho test` runs its files in parallel on worker threads, with a
  per-file timeout** — the old runner executed its files one after another,
  so a hung test hung the whole suite and a big suite paid its wall time
  serially. Files now run on a pool of worker lanes — one thread per lane,
  as wide as the machine's cores (`os.availableParallelism()`, capped by
  the file count) — each lane keeping its worker alive across its files
  (the engine import is paid once per lane) and replacing any worker a file
  kills. Every verdict is the same `runOneTest` computation as before, the
  same engines and the same output law: verdict lines print in the
  discovery order (sorted paths) the moment all earlier files' verdicts
  have printed, so the output reads exactly like the serial run's, and the
  exit status is 0 only when every file passed. **`--timeout S`** (default
  60, `--timeout 0` disables) bounds each file's whole run, compile
  included: a file still going when the deadline lapses has its worker
  terminated — the one interrupt a wasm `loop {}` cannot outwait — and
  fails naming it (`✘ <file> — timed out after Ss`), with the stdout it
  printed before the kill indented under the line; under `--wasmtime` the
  external engine's own spawn kills itself at the same deadline, so no
  engine can hang past the limit. **`--coverage`** is accepted and refused
  for now: it will report per-statement line coverage with an LCOV summary
  once the debug section carries the per-statement counters, and until
  then the flag fails naming that instead of silently running without it.
  The built cli.js now runs a command only as the entry script (the
  workers import its engine as a module), and `--timeout`/`--coverage`
  ride the help↔parser cross-check; the new `testrun.test.mjs` pins the
  ordered verdicts under out-of-order completion, the timeout naming with
  partial output, filter/list under parallelism, and the wasmtime
  verdicts.

- **the recursion limit is a stack-byte budget, not a call count** — the
  depth check counted calls and fired at 5000 regardless of frame size, so a
  frame-heavy program died on the ENGINE's stack first: a frame-heavy
  recursion produced V8's raw `RangeError: Maximum call stack size exceeded`
  with a `wasm://` stack instead of rho's record, and `std/json` had to become
  an explicit-stack state machine to stay under it. The check now charges
  bytes: at emit time every function's frame is measured — its slots plus its
  emitted body's peak operand-stack depth (a mechanical walk over the bytes,
  `scanBodyMaxStack`), plus a fixed 448-byte overhead standing in for the
  engine's own per-frame cost — the prologue charges that size against one
  mutable global and traps with kind 4 when the charge would pass the budget,
  and every return path discharges it. The trap reads `error: stack budget
  exceeded (used 520192 of 524288 bytes) at fib.rho:3:3`, naming the
  overflowing function's declaration — rho's record on Node, JavaScriptCore
  and wasmtime alike, where the old check let the engine go first. The
  default budget is 524288 (512 KiB), the smallest native wasm stack across
  the three engines (wasmtime's 512 KiB fiber stack is the floor) minus a
  margin; `rho.toml [build] stack-budget = N` sets it in bytes and
  `stack-budget = 0` disables the check (the compiler API spells `stackBudget:
  false`). A frame-light recursion now runs to ~900 frames under the default
  where a frame-heavy one stops near 230 — measured, not assumed: the
  compiler suite pins the proportionality (doubling the budget doubles the
  frames that fit), the light-vs-heavy gap, and the balance of every
  early-return path under a deliberately small budget. **`depth-limit` is
  removed**: the manifest key and the `--depth-limit` flag are refused with
  the replacement named (`'depth-limit' was renamed to 'stack-budget'`), and
  the compiler option is `stackBudget`. `main` and the exports still reset
  the counter, so re-entry after a trap stays clean.

### Added
- **the threads tier: shared memory, atomics and the two-worker pool
  (todo item 20's Parallelism lever, phase 1)** — `threads` joins
  `[build].features` as the one opt-in tier with codegen: a build that
  declares it imports its linear memory (`rho.memory`, shared limits —
  the emitting shape the hosts answer: the compiler's `instantiateRho`
  and the CLI's byte host read the limits back out of the import section
  via `readSharedMemoryImport` and create the ONE
  `WebAssembly.Memory({ initial, maximum, shared: true })` every instance
  shares, exporting it under the usual `memory` name), reserves a
  4 KiB shared region between the static data and the heap start
  (immortal, zero-initialized, never allocated over — `atomic.regionBase()`
  answers its address), and gains std/atomic: the typed atomic surface
  (`AtomicI32`/`AtomicI64` handles plus the raw free functions — load,
  store, rmw-add answering the old value, cas, the infinite-timeout
  `pollI32` futex wait and `notifyI32`), every item `#[cfg(threads)]`-gated
  so the off build compiles the unit to nothing and stays byte-identical
  (same module size, no import, no recorded tier — pinned). The
  primitives are std-only (`STD_ONLY_PRIMITIVES`; user code cannot spell
  the snake names), lower to plain calls, and expand AT EMISSION through
  the element-access inline machinery to one 0xFE atomic instruction per
  site — no runtime helper body, no call at run time, no IR kind added;
  scan.ts's two body walkers learned the 0xFE vocabulary under the same
  unknown-sub-opcode-throws checksum law the SIMD space keeps (the
  encodings were pinned against V8 by an opcode scan: notify at 0x00,
  the waits at 0x01/0x02, the fence at 0x03 with its reserved byte,
  cmpxchg at 0x48 — constants in emit/ops.ts now). The probe verdicts
  that decided the shape (lab/notes/threads.md): Node 26 / V8 answers
  everything natively — including `memory.atomic.wait`/`notify` called
  from inside wasm and two `worker_threads` sharing ONE Memory object —
  while plain wasmtime 40 validates the tier and then refuses — a module
  defining the shared memory fails at instantiate ("shared memory
  support is disabled for this engine"; `-W threads=y -W shared-memory=y`
  accepts it) and a rho threads module fails one wall earlier under a
  plain `wasmtime run` ("unknown import: `rho::memory` has not been
  defined" — a plain command provides no host glue), so the opt-in
  declaration keeps the default build engine-portable, exactly the
  engines law requires. The host glue: `rho run --workers N` (1..64) spawns N
  worker_threads (packages/cli/src/run-worker.ts), each instantiating the
  same module against the same shared memory and calling the designated
  `#[cfg(threads)] pub fn workerMain(workerId: i32) -> i32` with its id
  while main runs — a successful main joins the pool, a failed or thrown
  one terminates it; `--wasmtime` and non-threads modules refuse by name.
  The proofs ride the suite (tools/threads.test.mjs, 13 checks): two
  workers × 1000 atomic adds on one cell total exactly 2000, and two
  workers cas-claiming ranges of 0..999 off one shared cursor sum to
  exactly 499500 whatever the claim order — deterministic by protocol,
  three rounds each — beside the byte-shape pins, the cfg-gate pins, the
  E0213 contract pin, and the std/atomic API driver (every primitive and
  handle at its documented boundary, leak-free, RC-verified). The
  engine matrix's threads row now says what phase 1 answers per engine,
  and docs/capabilities.md renders the new unit (pure as loaded — the
  threads requirement is the build's selection law). Phase 2+ (the
  data-parallel loops with the deterministic reduction order, the futex
  patterns, the playground's worker story) build on this note's laws:
  RC values never cross a thread, worker pools come from the glue, and
  what crosses is raw memory only.
- **the cycle collector and the whole-heap reset (todo 12's two opt-in
  builds)** — `[build] cycle-collector = true` links every heap object into
  an intrusive registry (an eight-byte trailer per object, riding the
  allocator's size-class slack, its offset a pure function of the block's
  class so every reuse reads the same two words) keyed by a per-type shape
  table (the strong pointer-holding field offsets; enums per variant; the
  builtin collection tags' element and hash-slot walks inline), and exports
  `rho_gc_collect() -> i32`: Bacon–Rajan trial deletion over the whole heap
  in five passes — stale-entry unlink and buffered-count snapshot, the
  internal-reference subtraction (for RC the internal count IS the strong
  count, so what remains is the external reference count), root restoration
  with the BLACK flood, the garbage flood that counts each island's nodes,
  edges and components, and a once-only GRAY disposal whose Drop hooks run
  exactly once per object (a hook may allocate — its objects sit the pass
  out — and must not resurrect). It answers the number of cycles freed (the
  garbage's circuit rank: one independent ring per connected island),
  deterministic for a deterministic program, full-heap and
  O(live + dead-since-last-collect), idle-time work between calls — legal
  whenever the program is not mid-call, a host-held view or unfreed rich
  result reading as the external reference that roots its own flood. The
  reuse law is what makes the registry sound across churn: a freed block's
  entry goes stale (DEAD, still linked) and the block's next allocation
  RESUMES it in place when the preserved state word says so, links fresh
  when a collect unlinked it (UNLINKED), and the object/raw free-list split
  (the raw table a gc build's own static region) keeps every block on one
  team for life so an entry can never point into memory a raw buffer owns;
  each node holds exactly one in-edge, every walk from the head terminates.
  `[build] heap-reset = true` exports `rho_abi_reset() -> i32`: one registry
  walk drops every object (each Drop hook exactly once, in registry order),
  marks every entry UNLINKED, and rewinds the allocator wholesale — the bump
  pointer back to the heap start, both free-list head tables emptied, the
  live counter and the registry zeroed, the collector's scratch stack and
  the alloc-log table re-reserved fresh — answering the objects dropped; the
  per-request tool for request-shaped workloads, legal only while the host
  holds no view (the generated web glue refuses `reset()` while a view it
  handed out is live). Both flags are pay-for-what-you-use: a build with
  neither emits no trailer, no registry, no table and no export, and is
  byte-identical to the plain shape (pinned per shape in code and compared
  byte-for-byte against a master-built twin); either composes with
  `alloc-log` (both paths retire the leak-report entries, so the table keeps
  counting exactly what `__rho_live_objects` counts). Manifest keys in
  `[build]` and `[profiles.<name>]`, the acceptance pinned in code: a
  cycle-building soak ends at zero live objects after `rho_gc_collect()`
  (2010 rings collected, live 12060 -> 0), `rho_abi_reset()` returns the
  leak count to zero and leaves the allocator working, a cycle of Drop
  structs shows in the leak report's `[Drop]` row (the leak-report lane's
  pin), and a string the host holds across the collect survives it.
  spec/overview.md gains the collector and reset sections beside the leak
  report and the cycle lint.
- **`loop { break EXPR; }` — the divergence loop is an expression that hands
  a result out, and `for a, b in xs, ys` — the two-sequence zip form** (the
  two language gaps todo item 13 named). `loop` joins `if` and `match` as an
  expression: it reads in initializer, argument and tail positions, statement
  position is the ordinary expression statement, and its value is the join of
  its break exits — every `break EXPR;` targeting the loop contributes
  `EXPR`'s type, every bare `break;` contributes unit, and all exits unify
  against the first contribution (two different exit types are one E0200 at
  the offending break; a `break` with a value inside a `while` or a `for` is
  refused, naming `loop` as the spelling that hands a value out). A lone
  identifier between `break` and the semicolon resolves as a loop label when
  an enclosing loop carries it and otherwise as the value (`break found;`), so
  the old label misspelling now speaks in the label voice either way; a
  labeled break never carries a value, and `break label value;` is one
  pointed refusal naming both spellings. The never-observed law covers the
  loop no break targets — it answers the expected type (unit where there is
  none) — and makes divergence typing exact: the must-return proof now reads
  the resolved break targets, so a loop whose every `break` belongs to an
  inner loop is proven diverging and owes no tail return, where the old
  conservative scan demanded one. The lowering is the ordinary constant-true
  `while` shape with the break value riding a loop-result local (the break
  site stores, the loop's join reads), so no new IR, runtime or RC shape
  exists; the RC verifier's `brk` mark keeps a loop body whose every path
  broke from being read as a terminated scope. The zip form binds the header's
  two names as the two element bindings, one per sequence, position-wise to
  the shorter side: both sequences evaluate once, in order, at loop entry, and
  each side keeps its single-sequence law (arrays and `Bytes` read the entry
  length, a table side walks its own slots with the fail-fast modification
  check and skips a dead slot alone, a string side decodes in place, a slice
  side rides its own window) — the shared yielded ordinal is the only state
  two sides negotiate through, and one `mut` relaxes both bindings. A range
  or fixed-array side refuses (E0200 naming the reason), a third sequence is
  refused at the comma, and the index form (`for i, v in xs`) is unchanged.
  The formatter prints both forms back idempotently, comments intact; the
  project pass rewrites a `break`'s value expression like a return's (the
  module qualification a `break helper(x);` inside an imported unit needs),
  the LSP answers hover/completion/occurrences on the zip's second binding
  through the checker's zip types and walks `loop` bodies everywhere the
  statement form did (the scope, interp-ident and context walkers gained the
  expression case), and the tree-sitter grammar parses all three shapes
  (`loop` joins `if` and `match` as a block-like expression, the labeled
  form stays a statement, `break` takes the value, `for` takes the second
  iterable) with lockstep guards pinning them. std migrates its one
  rejection-loop shape (`random.nextIntIn` hands the accepted draw out of
  the loop expression), and the Loops example shows both forms beside the
  while (its twin pin and the site's two result badges follow). Pinning:
  `packages/compiler/test/loop-value.test.ts` and
  `zip.test.ts` (compile-run-RC-verify laws and the exact-wording refusals),
  the rewritten `loop.test.ts` and `labels.test.ts` pins,
  `tests/language/loop-value.test.rho` and `zip-form.test.rho` (real std/test
  suites over the run-time shapes), the syntax index gains `for-zip.rho` and
  its inventory row while `loop.rho` now runs the break-value shapes, and
  `spec/overview.md`'s statements section states both laws (the old "There is
  no `break value` form." sentence is gone).
- **capabilities — the compiler computes what a module needs, the build
  selects what compiles, and the page says what runs where** — the
  compiler infers each module's capability set from its body (the built-in
  `rho_*` host namespaces its kept externs read — clock, canvas, audio,
  crypto, console, stream, debug — the `simd` tier its `V128` types and
  SIMD builtin calls use, and the wasm tiers its `#[requires(...)]` /
  `#![requires(...)]` contracts state) and records it in the `rho_abi`
  section's new capability list (ABI v6 — the feature list's tiers plus the
  built-in host groups, in canonical order, tiers first; `readRhoAbi`
  answers it and every hand-walked reader was moved with it), so a module
  describes itself: a pure module records nothing and instantiates from
  the empty import object. Conditional compilation selects per item before
  anything type-checks: `#[cfg(simd)]` / `#[cfg(not(simd))]` on an import,
  a function, a method, an impl block or a type compiles exactly the
  variants the build's `[build].features` list selects (the deprecated bare
  `simd` key folds onto that list), a use of a dropped name is the ordinary
  undefined-name error naming the variant, an impl whose target type dropped
  drops with it, and a stated `#[requires(...)]` contract refuses at its
  use (a call, a first-class fn or method value, a constant read), a type
  item's at its declaration, a module's at the attribute — the existing
  E0213 (`feature-disabled`) carries both shapes, naming the feature and
  the flag; the E03xx block stays reserved. `rho doc --capabilities` lists
  one row per unit (`pure` for the empty set, a file or a directory or a
  project), and `docs/capabilities.md` — the generated capability matrix
  over the whole std tree, regenerated by `node tools/capabilities-page.mjs`
  and pinned fresh against the sources — runs the same inference, so the
  page, the command and the section cannot drift. std carries the worked
  example: every std/simd wrapper is `#[cfg(simd)]`, so a no-features build
  compiles the unit to an empty module and importing it stays clean (a use
  of one of its names names the variant), and std/image's scanline copy is
  the unit's one baseline-plus-accelerated pair — `copyRow16` under
  `#[cfg(simd)]` through the 16-byte SIMD windows, a byte-loop baseline
  under `#[cfg(not(simd))]` beside it — decoding the same PNG
  byte-for-byte under both builds, pinned through the real pipeline
  (the accelerated build records `simd`, the no-features build records
  none and instantiates from `{}`; the pure std units compile under
  `features = []` and instantiate from the empty import object, the
  acceptance the capability page's own rows decide).
- **std/image 1.2.0: the media fill-ins** — five pure-rho kernel groups
  over the existing RGB8 surface, every one additive (the RGB8/RGBA API
  and every existing pin byte-identical). `blurBox` is the separable
  two-pass box blur whose row and column sums stay exact integers and
  divide ONCE at the end — the deferred-division law that makes the
  two-pass answer bit-identical to the direct 2D box sum (pinned twice:
  in-driver against the driver's own naive `boxDirect` walk, and in
  tools/std.test.mjs against the JS direct oracle; radius 0 is the
  fresh-copy identity, the sliding windows make the work O(1) per pixel
  per pass). `erode3x3`/`dilate3x3` are the per-channel min/max over the
  edge-clamped 3x3 window `convolve3x3` reads, with `open3x3`/`close3x3`
  as their composites — the boundary laws pinned by hand (erosion keeps a
  solid square's center pixel alone, dilation floods the field, opening
  restores the square exactly, closing keeps the flood; constants ride
  all four unchanged; opening kills an isolated speck, closing fills an
  isolated hole). `histogramGray`/`histogramRgb` are the fixed 256-bin
  counts (the luma bins ride toGray's weights; the RGB bins are three
  consecutive channel runs), each histogram's total the pixel count by
  construction. `yuvFromRgb`/`rgbFromYuv` are BT.601 FULL-RANGE in 16-bit
  fixed point — gray exact at both ends, and the round trip lands within
  ONE per channel across every 2^24 color (measured exhaustively; the
  step-17 sweep pins it). `resizeBicubic` is the Catmull-Rom twin of
  `resizeBilinear` — the same sample mapping and precomputed-per-column
  shape, the 4x4 clamped neighborhood in a fixed f64 op order the JS
  oracle mirrors term for term, the grid points passing through exactly
  (the identity resize reproduces the input bit for bit; constants ride
  upscales unchanged). The unit moves to 1.2.0 (additive minor); the
  image/ probe family gains the five law probes (blur separability,
  morphology boundary, histogram totals, YUV round trip, bicubic grid
  points), all leak-free, and the std.test.mjs image leg pins the new
  driver lines against the recomputed oracles.
- **the diagnostic-code registry and the generated errors index — every
  code explained, reachable from everywhere** — the compiler's diagnostics
  table is now the machine-readable registry
  (`@play-rho/compiler/diagnostics`): one row per allocated code with the
  stable short name, the phase, the family (one code per family inside a
  phase block), what the family covers, the rule behind the code (its
  cause), the repair (its fix), a representative message and a minimal rho
  reproducer. The census test pins every field, compiles every reproducer
  and holds it to exactly its code, walks every compiled raise site in the
  compiler and the language server (a raise site without a registry entry
  fails the build, in both directions), and holds each phase block
  gap-free with its next free code derived from the table. The allocation
  policy is data beside the codes — `E0001`-`E0009` lexing, `E0100`
  parsing, `E02xx` the checker and the project driver, `E03xx` capabilities
  and features (reserved until a design allocates into it), `E04xx`
  reserved, `E0900` emission, `W02xx` checker warnings and style lints —
  the existing codes unchanged, and the extension rule documented where
  the codes live: a new rule takes a new family code (the next free number
  of its block), a code is never reused, a message joins an existing code
  only when the fix is identical, and the registry entry lands in the
  commit that adds the raise site. The index: `docs/errors.md` is
  generated from the registry (`node tools/gen-errors-page.mjs`), one
  anchor per code carrying the registry text and the reproducer's own
  compiled output verbatim, held byte-for-byte by a freshness test. Reach
  it from everywhere: `rho --explain E0200` prints the row in the terminal
  (case-insensitive on input; an unknown code refuses, naming the closest
  match and the reserved blocks), `rho check` names the page's anchor
  under every code it reports (`docs/errors.md#E0200`, on stderr, so
  stdout stays the diagnostics' channel), and the language server attaches
  the same anchor to each diagnostic as its "more information" link. The
  spec's Diagnostics section (en and zh) and the site's spec page document
  exactly the allocated set — the census holds them to the table.
- **`std/canvas` — the host's 2D drawing surface, the first binding of
  the roadmap's platform wave** — eleven externs under the `rho_canvas`
  namespace (`canvasCreateHost`/`canvasCloseHost`, the size reads, the
  fill/stroke paint state and rects, and
  `canvasPutPixelsHost`/`canvasGetPixelsHost` — ImageData in and out as
  plain `Bytes`), wrapped in rho as a `Canvas` value whose drop hook
  closes the host surface when the value's strong count reaches zero.
  THE LIFETIME RULE is the binding's law, stated in the unit header and
  pinned from both sides: a pixel buffer is module-owned memory the host
  reads or writes DURING THE CALL ONLY (the raw boundary — length in the
  heap header at +12, payload behind the data pointer at +20; a
  convenience copy layer answers the same — the surface shows the bytes
  as of the call, later edits to rho's buffer never show), every call on
  a closed handle answers the dead-canvas laws (width and height 0,
  drawing no-ops, put/get false, a refused `open` included), and nothing
  on the module ever traps. THE PIXELS cross straight (unpremultiplied)
  RGBA, row-major, top to bottom: put replaces (the ImageData law), and
  fills composite source-over with opaque-replace and transparent-no-op
  exact on every host. The built-in software canvas — a new
  `SoftwareCanvas` in @play-rho/compiler with the stated integer-cover
  fill, crisp-ring stroke and exact-blend laws (one Math.round per
  channel, ties toward +infinity) — rides `rho run` and `rho test` by
  default, bound for exactly the modules that declare the namespace
  (`rhoCanvasGroupFor`, the clock's law; its per-run surfaces attach
  beside the instance), the site's run paths bind a REAL canvas where
  one exists (an OffscreenCanvas surface in the run worker — a worker
  has no document, so offscreen is the canvas a worker draws to — a page
  canvas on the main thread, the software canvas as the floor) through
  the playground core's host options, and `--extern
  rho_canvas=<module.mjs>` replaces the group wholesale. The `--wasmtime`
  refusal covers the new namespace (it links no host functions, refusing
  up front naming the pairs), the extern-shortfall message names both
  built-in groups, and the run help gained the canvas paragraph. THE
  DEMO: `demo/interop/canvas-host/` — a TypeScript project whose rho
  exports render the demo scene through the binding, round-trip ImageData
  and box-blur a buffer, the manifest's `[web.views]` marking every pixel
  result zero-copy (the host reads the answer where it lies in module
  memory and frees it with `release(view)`; skipping the release is a
  leak `liveObjects()` shows — pinned from both halves) — run against
  the recorded scene in `recorded/scene.json`, no browser anywhere
  (`record.mjs` is the recording's generator and its drift guard),
  verified end to end by `tools/canvas-demo.test.mjs` (build, recording
  check, the host's pinned lines, `tsc -p .` accepting the host and
  refusing a mis-typed call, the `rho run` report, formatter-clean
  sources). THE PINS: the std driver `std/tests/canvas_api.rho` runs the
  ImageData round trip, the refusal laws, the fill/blend/stroke vectors,
  the borrowed-window law and the drop-closes-every-surface count under
  a counting surface maker (tools/std.test.mjs's `std/canvas` block,
  plus the eleven-pair import-section shape, the no-group instantiation
  refusal and the tree-shaking law); the CLI leg
  (`packages/cli/test/canvas.test.mjs`) pins the default run's exact
  pixels, the `--extern` wholesale replacement (a refusing shim answers
  the dead canvas), the `--wasmtime` refusal and `rho test`'s binding;
  four claimcheck probes (`canvas/uncalled-extern-no-import`,
  `canvas/called-names-import`, `canvas/pixel-window-roundtrip`,
  `canvas/blend-half`) hold the laws through the pipeline; the
  capability listing carries canvas under its host group
  (docs/status.md's `## canvas`, the spec's import-surface table and its
  new host-canvas section, the guide's host-reading-units paragraph).
  The unit ships at 1.0.0.
- **structural `Map`/`Set` keys — user types key tables through the
  compiler's synthesized walks** — the key-type law widens from the six
  primitive leaves and `Bytes` to every composite whose members are key
  types: tuples, structs (`value struct` included) and enums (`Option` and
  `Result` included). The checker checks the law recursively at the
  `Map[K, V]`/`Set[K]` annotation and synthesizes three walks per key type
  (the Show synthesis's shape): `T__key_hash` (FNV-1a over the members,
  strings and `Bytes` by content, an enum folding a distinct constant per
  variant before its payloads), `T__key_eq` (member-wise `==`, enums
  matching variant against variant) and `T__key_clone` (a member-wise
  rebuild; strings shared, `Bytes` copied byte-wise, nested composites
  through their own walks). A `value struct` key boxes member-wise into the
  equivalent anonymous tuple at every operation — the slot's one key word
  carries a pointer like every other heap key, the type tag says key-heap so
  the disposal walk releases the staged copies, and iteration (`for`) unboxes
  into the binding, while `keys()` refuses the snapshot (an `Array` cannot
  hold the group). Each insert deep-copies its key (`T__key_clone`), so a
  later write through the caller's reference cannot corrupt the entry, and
  the live-object count returns to zero after the table drops. The refusals
  keep E0207 and each name their reason: a user `impl Eq` (the impl's
  equality and the field-walk hash could disagree), a float member (a
  float's bit pattern is not its value), `dyn`, closures, `Array`/`Map`/`Set`,
  `weak`, `Slice`, `V128`, `unit`, and a shape that reaches itself through
  its members (no bounded walk). The runtime gains the `*_c` operation
  family (`rho_map_set_c`/`get_c`/`has_c`/`remove_c`, `rho_set_add_c`/
  `has_c`/`remove_c`, plus the wide-value twins): the table operations take
  the precomputed hash and an eq closure (a fn-reference thunk over
  `T__key_eq`), probe hash-first and dispatch the closure only on a hash
  match — so equal keys answer equal hashes and collisions still resolve by
  content. Pinned end to end: `tests/language/structural-keys.test.rho`
  (the std/test suite whose checks run insert/lookup/remove/iterate over
  tuple, struct and enum keys, the mutation law, the Bytes deep copy and the
  value-struct surface), `packages/compiler/test/structural-keys.test.ts`
  (the law matrix with reasons, the synthesis dedup, the `keys()` refusal,
  and the runtime laws with `__rho_live_objects()` at zero), the claimcheck
  registry's `keys/*` probes, and the updated key-law pins the old
  primitive-only wording carried (`spec/overview.md`'s collections section
  spells the new law; `docs/errors.md` and `docs/status.md` regenerated).
- **`std/lru` — the bounded caches (todo item 40's fill-ins)** —
  `lru.newLru(cap, sample)` and `lru.newLfu(cap, sample)` build the two
  cache shapes a web program reaches for, one `Cache[V]` struct and one
  impl behind both: LRU evicts the smallest recency stamp, LFU the
  smallest (hits, stamp) pair with the older stamp breaking ties. `get`
  records a use and takes `mut self` (the receiver roots in a `let mut`
  binding), `peek`/`has` observe without disturbing the policy, `put`
  inserts-or-replaces and evicts one entry per pass past the cap — an
  O(n) scan of the builtin Map, the cycle-free shape, the textbook
  linked-list LRU being a reference cycle rho's deterministic RC cannot
  free — plus `remove`/`clear`, and `pairs` answers the entries in
  EVICTION ORDER, victim first, a stable sort into a fresh array. A fresh
  entry never falls to its own put at cap >= 1; `cap <= 0` holds nothing
  and never traps. Keys are `string` (the web cache shape — the builtin
  Map hashes primitive keys only) and the value type rides in on the
  sample witness, the deque law. The unit sits flat in `std/` (item 33's
  tier reorganization will move it to `std/data/lru`);
  `std/tests/lru_api.rho` pins the twelve-law table line-exactly with the
  JS pins in `tools/std.test.mjs`, the doc fences pin through
  `tests/std-docs/services.test.rho`, and the claimcheck registry gains
  the `lru/` probes.
- **`std/log` — levels and a pluggable sink (todo item 40's fill-ins)** —
  five levels in severity order (`Level.Trace`..`Level.Error`, ranks 0..4
  through `levelRank`/`levelOf`, the lowercase names through `levelName`,
  an ASCII case-insensitive `levelParse`), and a `Logger` that is a gate
  plus a sink: `write` hands the pair (rank, message) to the sink only
  above the gate. The default logger carries the NO-OP sink gated at
  Info — importing and writing costs one rank compare and touches no
  host. `setSink` plugs ANY rho closure (`(i32, string) -> unit` — a
  collector, a filter, a printer), `setGate`/`gate` move and read the
  gate, `atLevel` guards the caller's own expensive formatting (the gate
  saves sink I/O, never the argument's cost — rho has no lazy arguments),
  and `calls`/`gated`/`clearCounts` count the writes each side of the
  gate. `newHostLogger` is the host-backed one: its sink calls
  `rho_log.logWriteHost(rank, msg)`, named ONLY inside that closure, so a
  program whose loggers all carry rho sinks carries no `rho_log` import
  at all (the io.overHost reach law), and the sink's return is unit —
  logging is one-way. The unit sits flat (item 33 moves it to
  `std/dev/log`); `std/tests/log_api.rho` pins the rho-sink law table,
  `tools/std.test.mjs` runs the host-sink leg against a real `rho_log`
  group (lines arrive rank-first, gated writes never do, and the import
  sections pin both ways), and the claimcheck registry gains the `log/`
  probes plus the runner's `rho_log` line collector beside the
  securerandom one.
- **`std/xml` — the lenient XML/HTML tokenizer (todo item 40's
  fill-ins)** — a flat character scan in rholex's recovery style: it
  NEVER traps and NEVER stops, turning any input into a positioned token
  stream plus a list of positioned `Recovery {msg, pos}` records naming
  everything the input got wrong. `xml.overStr(s)` builds one; `next(mut
  self)` pulls tokens — one per call, `Tok.Eof` once, `None` forever —
  and every variant's FIRST payload is the token's start as a CHARACTER
  index (the regex law). Eight kinds: `Text` (raw — references
  unresolved, a prose ampersand and a `<` that begins no markup are
  ordinary text), `Open` (name, `Attr` list in document order with
  quoted/unquoted/valueless forms and the self-closing bit), `Close`,
  `Comment`, `CData`, `Doctype` (internal-subset brackets honored),
  `Pi`, `Eof`. The recovery law: a construct the input cuts short still
  yields its token with everything the input carried, plus ONE recovery
  at its start — truncated tags, comments, CDATA sections, declarations
  and PIs; unterminated attribute values; duplicate attributes (first
  kept, the HTML law); the whitespace in `</ name>`; close-tag
  attributes (parsed and discarded); references that begin and never
  close, and `&;` — while an ampersand that cannot BEGIN a reference
  recovers nothing. Nothing recurses, so 10,000 nested tags tokenize
  exactly like two. The unit sits flat (item 33 moves it to
  `std/data/xml`); `std/tests/xml_api.rho` pins the happy-path table,
  `std/tests/xml_hostile.rho` sweeps truncation and corruption at every
  position of a construct-complete document — an independent JS oracle
  in `tools/std.test.mjs` recomputes the recovery counts — and pins all
  eleven recovery messages word-for-word, and the claimcheck registry
  gains the `xml/` probes.
- **todo 50's docs additions: the migration guides, the cheat sheet
  generated from the syntax index, and two more cookbook recipes** —
  /docs/migration/ carries the three origin guides (TypeScript, Rust,
  AssemblyScript), each a concept table (the source concept, its rho
  spelling, the difference in one clause), the traps in both directions,
  and one ported example whose rho half compiles and runs in the browser
  (the before/after sections pin the three questions every port answers
  and the std/test suite shape that finishes one); /docs/cheatsheet/ is
  the one-page card — its syntax table is generated at build time from
  the syntax index's inventory, one row per construct, grouped
  (tools/syntax-inventory.mjs is now the shared table the index test and
  the site build both read, so a construct that joins the language cannot
  miss the page), and its Option/Result method tables are generated from
  the compiler's own builtin tables — the same surface the LSP's
  completions serve; the cookbook gains two recipes, JSON decoded into a
  struct (`json.parseAs[T]` and the synthesized `toJson()` round trip)
  and a canvas frame's pixel filter (the BT.601 luma loop over RGBA8,
  the byte law on display); the docs hub, the nav and the section's
  prev/next pager count nine pages now (guide, migration, cookbook, faq,
  cheatsheet, spec, style, interop, examples — the one reading order
  they all share). Every new card compiles and runs cleanly in the fast
  suite's site-docs leg, which also pins the cheat sheet's completeness
  against both inventories, and every new string carries its Chinese
  twin in the copy layers.
- **`@play-rho/webpack-plugin` — the webpack build joins the bundler
  story** — a loader + plugin pair under `packages/webpack-plugin`: the
  plugin wires one `module.rules` entry (`enforce: "pre"`) and carries the
  project-level options; the loader compiles every `.rho` import with
  @play-rho/compiler during the build and serves the same generated
  ES-module glue the register and the esbuild plugin serve (instantiated
  once at import time, one binding per `pub fn` plus `main`, `liveObjects`
  and `setWrite`, the module object as the default export, the wasm riding
  the source as base64). A `rho.toml` above the source shapes the build
  exactly as it shapes `rho build` (`[build]`, `[web]`, `[dependencies]`;
  `import "std/json";` works with no manifest), and the `manifest` option
  pins one `rho.toml` for sources the walk-up cannot reach. The same
  artifacts the vite plugin produces: the module JS, and a `.d.ts` beside
  each `.rho` source and each imported unit (compiled standalone for its
  own), pinned by `tsc --strict` legs over the fixtures. A compile error is
  a webpack module build failure carrying the compiler's diagnostics —
  file, line:col, snippet — never a raw crash. Browser targets: with no
  `features` spelled, the project's browserslist (found walking up from the
  webpack context) maps onto the gates with an INFO line naming the
  deciding query, `rhoWebpackPlugin({ features: ... })` overrides browserslist
  and manifest alike, and with no opinion anywhere the manifest's own
  `[build] features` stands (a webpack build has a manifest channel; an
  absent opinion must not clobber it). The glue is an ES module with
  top-level await: builds spell `output.module` + `library.type: "module"`
  and the `topLevelAwait` experiment. Alongside, the loader surface the
  integrations share moved into `@play-rho/cli`: the browserslist mapping
  is now `@play-rho/cli/browserslist` (the vite plugin re-exports it under
  the same names; the refusal texts name the calling integration through a
  `remedy` option, default unchanged), `generateModuleDeclarations` lives
  in `@play-rho/cli/embed` beside the other loaders' machinery (the vite
  plugin re-exports a wrapper pinning its header to its own name),
  `rhoProjectOptionsForFile` grows the `features` and `manifest` overrides
  (the gate riding last, like a CLI flag), and the externs refusal of
  `rhoModuleSurface` names the integration the loader belongs to.
- **the language server's refactorings: extract function and extract
  variable, inline variable, organize imports (sort, drop the unused, add
  the missing through auto-import), call hierarchy, and
  `textDocument/implementation`** — the resolution machinery rename and
  references built now answers the everyday edits it enables, every action's
  result held to the real compiler by `packages/lsp/test/refactorings.test.ts`.
  Extract function takes whole statements of one block into a fn inserted
  above the enclosing one (its doc comment stays), its parameters the free
  reads in first-use order — each spelled `mut x: T` when the selection
  writes through it, a builtin mutator (`xs.push(v)`) or a call to a fn
  whose matching parameter is `mut` included — one escaped binding returned
  as the new fn's tail (`let mut` spelled at the call site when the binding
  is), a covered tail expression flowing through the call site without a
  semicolon, and the refusals read as rules: a selection across match arms
  or a block boundary, a carried `return`, a `break`/`continue` whose loop
  is outside the selection, `self`, several escapees, a free variable whose
  type cannot be named. Extract variable takes one expression — a whole
  selection, or a caret's innermost cover (the operator's expression when
  the caret sits on the operator) — into `let extracted` inserted above the
  expression's statement at the statement's indentation, the name numbered
  past anything the fn or module already binds, refusing where no statement
  list hosts the new binding (a bare match arm's body) and when a name the
  initializer reads is not visible at the insertion point. Inline variable
  replaces a single-use binding's one use with its initializer (parenthesized
  when the initializer is not an atom) and deletes the declaration line,
  under the stated purity law (a printing builtin, a mutator, an extern, a
  `dyn` dispatch, a call through a fn value, a body the tables expose no
  source for — each refuses; a user fn's body is checked transitively,
  depth-bounded, recursion-tolerant) and the shadowing law (every name the
  initializer reads must resolve to the same binding at the use site).
  Organize imports sorts the block by module path, drops the exact
  duplicates and the unused — an import whose binding name no identifier
  reads, the token stream and the AST's interpolation parts included, while
  a parse that produced nothing refuses to drop — and adds the missing
  imports the auto-import search answers for: an unresolved module-shaped
  use (`head.member` where the head binds nothing) matched against exactly
  one sibling file of that stem, the builtin std unit of that stem, or
  exactly one dependency-routed file, each line spelled the way the build
  routes it; a comment wedged between imports still refuses the sort. Call
  hierarchy rides `prepareCallHierarchy`/`incomingCalls`/`outgoingCalls`:
  the item is always the declaration (a use site prepares it like rename
  resolves), incoming calls fold the forward closure rename walks with the
  reverse importers whose call sites it never sees (a use-site preparation
  reaches a declaring file the session never opened, its disk analysis
  memoized exactly like a reverse walk's candidate check), outgoing calls
  name the callees through the checker's own records and drop the ones with
  no declaration of their own (variant constructors, builtins, dynamic
  dispatch through a fn value). `textDocument/implementation` answers the
  impl blocks a trait declaration, a `dyn Trait` type position or a
  trait-typed binding names, each in its own file's coordinates across the
  analyzed document's whole import closure. The capabilities advertise
  `implementationProvider`, `callHierarchyProvider` and the
  `refactor.inline`/`refactor.extract`/`source.organizeImports` action kinds
  beside `quickfix`.
- **`std/linalg`** — a new unit with the 3D math vocabulary of every
  WebGL/WebGPU scene, written in rho over ONE generic set of value structs:
  the precision is spelled at the instantiation (`Vec3[f32]` for a render
  loop's vertices, `Vec3[f64]` for the world math around them), and every
  operation monomorphizes into straight-line wasm arithmetic — a value
  struct is a group of locals, so a 100 000-vertex transform loop over a
  flat `Array[f32]` allocates nothing per frame (pinned by an IR scan of
  the compiled module and the leak check, `linalg/transform-loop-zeroalloc`
  in the claimcheck registry). The surface: `Vec2/Vec3/Vec4` with the
  componentwise operators plus dot/cross/length/normalize/lerp (the
  `(1-t)` form — t = 0 and t = 1 answer bit-exactly)/distance/reflection;
  column-major `Mat3/Mat4` (fields `mRC` declared column 0 first, vectors
  multiplying from the right, the layout `uniformMatrix4fv` reads with no
  repacking); `Quat` with the Hamilton `*`, the exact sandwich `rotate`,
  and `slerp` (shortest-path through the double-cover flip, endpoint
  bit-exact, the f32 trig widened to f64 and rounded back once); the
  constructors — translate, scale, axis-angle and euler rotations, the
  right-handed `lookAt` (degenerate frames answer the identity, never a
  NaN), the OpenGL-convention `perspective` and `ortho`; the exact
  adjugate inverses (`inverseOr`, the fallback spelled at the call site, a
  zero determinant answering the fallback with no epsilon) with
  `(m.inverseOr(z)) * m == identity` pinned bit-for-bit over exact
  matrices; bounding boxes and spheres with ray hits (`Option[T]` t
  values, the slab and quadratic tables pinned); and the half-float
  conversions (`f32ToF16Bits` round-to-nearest-even with the RNE overflow
  law that sends 65520 to the half infinity, `f16BitsToF32` the exact
  expansion). The operator traits pin `Self x Self -> Self`, so `*`
  composes (`m1 * m2`, `q1 * q2`) and the vector products are named
  methods (`m.mulVec4(v)`, `q.rotate(p)`) — the header states the law.
  Every value-struct method and constructor documents its storage law, and
  every doc example compiles, runs and is pinned character-exactly in
  tests/std-docs/numeric.test.rho; the driver (std/tests/linalg.rho) is
  pinned line by line against an independent JS twin (the same formulas
  over Float32Array/Float64Array math, bit-for-bit where the operation is
  exact, 4 ulp where rho's own sin/cos/tan/acos kernels meet the host
  libm).
- **the json tree now carries rho values both ways: std/json 1.5 declares
  `ToJson`/`FromJson`, and the compiler synthesizes the impls the Show
  printer's way** — no derive, no attribute syntax (todo 32's answer, used
  for todo 37). The two traits live beside the `Json` type:
  `trait ToJson { fn toJson(self) -> Json; }` and `trait FromJson`, whose
  one method is a conversion like `From`'s — the impl header names the
  type (`impl json.FromJson for P`) and `fn fromJson(v: Json) ->
  Result[P, JErr]` takes no `self`. A `.toJson()` call, a qualified bound
  (`T: json.ToJson` / `T: json.FromJson` — type-parameter bounds now
  parse module-qualified trait names, the law every imported type
  follows), a `dyn json.ToJson` cast, or the new reading entry point
  `json.parseAs[T](text)` — parse plus the decode in one call —
  materializes the compiler-provided impl for the concrete type the first
  time the program needs it, one function per type, a never-needed type
  costing nothing. A user impl (either trait) always wins. THE SHAPE is a
  law: a struct's field names are the keys written in key order (so a
  synthesized object holds the parsed tree's laws — the ordered getters,
  the positional `equal`, the canonical serialization), a tuple or
  `Array` is an array, `Option` is nullable (`None` is null), `Result` is
  `{"ok": t}` or `{"err": e}`, `Bytes` and `string` are JSON strings
  (Bytes keep their raw bytes, valid UTF-8 being the caller's contract),
  i32/i64/byte are exact numbers, f32/f64 follow the number law, `char`
  is a one-character string, a payload-less enum variant is the string of
  its name, and a payload variant is `{"tag": Name, "values": [...]}` —
  the payloads in declaration order. Reading inverts writing: every
  decode failure is the unit's `JErr` naming the failing member
  (`field 'x': expected a number`), one path step per level, at `pos` -1
  (a tree carries no document offsets; only `parse`'s own failures do,
  and they ride through `parseAs` unchanged); a member the type does not
  name is ignored; an integral field refuses the float spelling. A member
  with no tree form — a `Map`/`Set` (a table's member order is its
  history, not a document law), a `weak`, a function value, a fixed
  array — leaves the type without impls and refuses at the call site,
  naming the blocker and the impl that would spell the tree by hand.
  Recursive shapes terminate (the conversion's signature registers before
  its body checks, so a `Chain` through `Option` resolves its nested need
  by name). Example 39's pipeline becomes the round trip: a CSV table in,
  a canonical JSON array out, the document read back into the records it
  came from, fixed-point-checked — the hand-built `Json.Obj` members are
  gone. Pinned in `tests/language/json-synthesis.test.rho`, the compiler
  suite's `json-synthesis.test.ts`, and seven new `json/*` claimcheck
  probes (docs/status.md's `## json` section); spec/overview's
  traits/modules section states the law in both languages.


- **The drop hook: `impl Drop for S { fn drop(mut self) { ... } }`** — a
  struct can run code at its own release: the hook's body runs the moment a
  value's strong count reaches zero, BEFORE the heap fields are disposed and
  the block returns to its free list, so the body reads its own fields while
  they still hold their values, prints them, calls their methods, records
  them elsewhere. `Drop` is a compiler-provided trait (a user `trait Drop`
  is refused, like `From`), and its one requirement spells `mut self` — the
  receiver is the mut-self borrowed view, the same convention every mutating
  method rides, which is why `dyn Drop` has no trait-object form (the dyn
  vtable forwards the payload by value) and a `[T: Drop]` bound names the
  impl without dispatching it. The hook fires through the EXISTING iterative
  disposal walk — the walk's struct branch calls the hook before that
  branch's field disposal — so a 20,000-deep chain of dying `Drop` structs
  stays at constant Wasm call depth (the probe pins it with a shared ledger
  every hook bumps), and a hook that itself drops objects re-enters the walk
  safely: a pending block's strong count reads a dying marker (-1, not 0)
  until its disposal finishes, so a mid-walk `rho_weak_drop` can never
  retire a block whose memory the walk — or a hook's own allocation — could
  still touch. The hooks fire in reverse declaration order at a scope's end,
  and through `?` early returns and `break` everything the exiting frames
  hold releases on the way out; the header law (new E0221, registry row
  included) refuses everything without a death to hook: no `Drop` on a value
  struct (never on the heap), on an enum, on a primitive or a slice, on a
  generic type's parameter form (one `impl Drop for S[i32]` per
  instantiation), exactly one method spelled `fn drop(mut self)` with no
  return value, one hook per struct. An explicit `t.drop()` call is an
  ordinary mut call — it runs the body and releases nothing; the hook still
  fires at the object's death. Cycles never drop, and the leak report now
  says so: a stranded row whose type carries a hook is marked `[Drop]`
  (`2 × Node [Drop] (allocated at main.rho:6, main.rho:7)`). The cost law
  is the alloc-log precedent's: a Drop-free program's release build is
  byte-identical to the pre-hook shape (sha256 pins over four programs,
  captured at master f501a32c). Tests: the compiler's `drop.test.ts` (the
  release law, the refusals, the weak-parked-block retirement, the byte
  pins), `tests/syntax/drop.rho` in the syntax index, twelve `drop/*`
  claimcheck probes, and the CLI leak-report suite's `[Drop]` cases; the
  spec's overview carries the drop-hook section (EN and ZH twins) and the
  diagnostics census holds E0221's row.

- **`std/decimal`** — a new unit with the money fixed-point: a `value
  struct` of sign, scale 0..=18 and five 30-bit limbs enforcing the i128
  unscaled bound (±2^127 − 1, the reach that lets two full-scale amounts
  multiply without losing a bit; zero is never negative, the canonical
  form every operation answers). THE OVERFLOW LAW is total and saturating,
  stated in the header and pinned at the boundaries: every operation
  computes its exact result first in unlimited digit precision — digits
  below the type's resolution truncate toward zero (fraction digits first,
  the value keeps its leading digits — 1e38 − 1e-18 lands as 38 nines at
  scale 0), and a magnitude that cannot fit even at scale 0 saturates at
  the representable edge (the bound itself); division by zero saturates
  the same way (a/0 on the sign's edge, 0/0 on +0 at the requested scale)
  — nothing traps, nothing wraps, no arithmetic call ever fails. The
  surface: `fromI64` and `fromI64Scaled` (the cents constructor),
  `add`/`sub`/`mul` with scale composition (mul at the sum of the scales,
  capped at 18), `div` and `quantize` taking `Round.HalfAway` (ties away
  from zero) or `Round.Banker` (ties to even), `trunc` (toward zero) and
  `round`, `compare` with value equality (`impl Eq` aligns scales, so
  `0.1 + 0.2 == 0.3` reads as written; `impl Add`/`Sub`/`Mul`/`Cmp` make
  money read as math), `fromString` — the strict money grammar answered
  as a `(Dec, Option[DecErr])` pair whose refusals carry the reason and
  the offending byte (a digit required before and after the point; the
  out-of-range and too-many-fraction-digits refusals land on the digit
  that caused them) — `toDecimalString` keeping the scale's trailing
  zeros with no exponent (the round-trip is a fixed point), `fmtParts`
  (sign, the `,`-grouped integer part, the fraction digits — the pieces
  a caller feeds through fmt's spec for currency lines), and `toF64`
  delegating to the exact conversion std/fmt now publishes
  (`decimalToF64`, the correctly rounded decimal → double the float
  formatter itself runs on; std/fmt moves to 1.5.0, additive). The
  arithmetic runs on plain decimal digit arrays, the only limb code being
  the two conversion helpers; a value struct cannot leak because it is
  never born on the heap. Driver std/tests/decimal.rho pins 539 lines —
  the money laws, the constructors at i64's corners, the ties of both
  modes, every parse refusal, the saturation corners, and a 40-case
  seeded grid — recomputed line by line by the JS BigInt twin in
  tools/std.test.mjs (the overflow law's strip and saturate paths
  included); the claimcheck registry gains the `decimal/` probes and
  docs/status.md the `## decimal` section.
- **`std/unicode`** — a new unit with the Unicode text forms and measures,
  written in rho over the real UCD data (snapshot 18.0.0, generated by
  tools/unicode-tables.mjs, which self-checks the derived tables against the
  host's own Unicode implementation — `String.normalize` over an exhaustive
  single-code-point sweep and a 12-million-pair starter-and-mark grid,
  `Intl.Segmenter` over 60k randomized strings — before a table lands).
  `nfc`/`nfd` are the canonical composition/decomposition forms (UAX #15):
  the full decomposition table with stable canonical ordering, the
  composition pair table built minus the exclusions and the non-starter
  decompositions, and the Hangul syllables riding the algorithmic law (no
  table rows for the 11172 syllables); the compatibility forms (NFKC/NFKD)
  stay out of scope 0.1.x. `graphemes`/`graphemeStarts`/`graphemeCount` cut
  the extended grapheme clusters of UAX #29 with the full rule battery
  (GB3's CR x LF, GB4/5's control breaks, the Hangul syllable rules,
  GB9/9a/9b's mark tails, GB9c's InCB conjunct rule, GB11's emoji ZWJ
  sequences and GB12/13's regional-indicator pair law). `isWideChar` and
  `columnWidth` answer the East Asian width column at two cells per W/F
  character — the deliberately minimal measure a caller's line-break
  measurer and monospace column math build on. The unit imports std/text
  (the UTF-8 encoder's home) and nothing else; the direction is priced —
  a unit's string literals are retained module-wide, so std/text must never
  sit on this unit's ~100 KB edge, and the CJK script predicate keeps its
  home in std/text. Driver std/tests/unicode.rho pins 69 rows against the
  host oracle (String.normalize, Intl.Segmenter, the committed EAW extract),
  a claimcheck probe pins the laws leak-free, and the doc examples are
  pinned in tests/std-docs.
- **inline enums — the two-layout law** — an enum whose every payload is a
  non-heap type (scalars, value structs, tuples, fixed arrays, other inline
  enums; `V128` excepted) and whose widest variant's flattened payload fits a
  tag word plus two payload words is represented INLINE: the value is a group
  of plain wasm locals (member 0 the variant-index tag, the payload words
  after at the alignment rule), copied by value, never allocated, never
  counted by the reference-counter — a `find` answering `Option[i32]`
  allocates NOTHING over 100 000 calls (the acceptance pin, IR scan and live
  objects flat). One heap payload anywhere — a `string`, a `Bytes`, a heap
  struct — keeps the whole enum on the boxed layout, byte-for-byte the bytes
  the pre-inline compiler emitted (a fully boxed program's module is pinned
  byte-identical across the landing). THE WHY: `Option[i32]`-shaped answers —
  a lookup, a parse, a find — paid a box plus RC traffic per call for a value
  that is two words; the inline layout makes the absent case free like the
  value structs made the groups free. Placements: locals, parameters and
  returns (the multi-value ABI carries an inline enum as its tag plus payload
  words, so a `Map[K, Option[i32]]` lookup reads as one flat call through the
  new `rho_map_get_o` runtime flavors with no allocation), and heap-struct
  fields (the enum's members embed at the field's offset; a field read or
  write carries exactly the RC traffic a scalar field has — none; the shape
  `std/deque` used to hold its ring). Payload slots are variant-independent,
  and each slot's declared word is the WIDEST member any variant puts at that
  position, so `Yes(i64)` beside `No(pair)` keeps the i64 bit-exact while the
  narrower variant's word reinterprets at the copy sites (float pairs
  bit-reinterpret; integer pairs wrap and zero-extend — both bit-preserving
  for the word itself). `match`, `if let`/`while let`, `?`, the method surface
  (`isSome`/`isOk`/`unwrap`/`unwrapOr`/`map`/`mapErr` — Result keeps its
  no-`unwrap` law on both layouts) and the `Show` printer behave identically
  on both layouts. Refused, each naming the carrier and the boxing
  alternative in a pointed **E0223** diagnostic (the errors page gained the
  family): `Array`/`Map`/`Set` elements and keys — the message spells the
  `Array[BoxedOpt]`-over-`struct BoxedOpt { v: ... }` alternative — and
  closure captures (the env stores reference-sized slots); the `pub fn`
  export / `extern` boundary refuses an inline enum too (the host ABI carries
  single values and heap pointers), which moved the interop demo's absence
  cell to `Option[string]` — a heap payload keeps it boxed, one pointer
  across the boundary, the JS story unchanged. The boxed law's corpus
  migrations, each a version bump with every pin unchanged: **std/deque
  1.2.0** (ring slots are `Slot[T]` wrapper cells — arrays refuse bare enum
  elements) and **std/regex 1.1.0** (the compiled program rides one-field
  `Cell` cells, and the per-instruction emit spellings moved into small
  scalar-arg helpers so the 100-deep nesting compile keeps its stack
  budget). Pins: the compiler suite's `inline-enums.test.ts` (zero-allocation
  find, both-layout method/match, boxed byte-identical and behavior, value-
  struct payload round-trip, no-RC field, the refusals, the width law,
  multi-value calls), eleven claimcheck `enum/` probes (the `## enum` section
  of docs/status.md), and spec/overview.md's "Inline enums: the two-layout
  law" section (en and zh).

- **`std/iter` 1.5: the lazy view grows the producers — `enumerate`,
  `chunks`, `windows`, `chain`, and the free `lazyZip` / `lazyFlatten`** —
  the exit-shaped terminals beside the fused-loop terminals: the same one
  fused walk over the view's fields with the answer shaped at the exit.
  `enumerate()` pairs the survivors with their SURVIVOR indices — the same
  counter the take bound checks, never the raw slots — `chunks(n)` cuts
  the survivors into consecutive runs with the tail chunk carrying the
  remainder (a non-positive `n` answers no chunks, never a trap),
  `windows(n)` answers exactly `survivors − n + 1` overlapping windows
  and nothing when the chain yields fewer than `n` (no short window), and
  `chain(more)` appends a second array after the survivors with the take
  bound bounding the survivors only. THE WHY: the view had `map` /
  `filter` / `take` only, so every indexed, grouped or appended read of a
  filtered pipeline materialized the survivors first — a `collect()` the
  caller never wanted. The producers are TERMINALS, not wraps, and the
  shape is forced by the same compiler walls the lazy-view block comment
  records: zip and enumerate need the survivor INDEX in the produced
  value and chunks/windows need grouping state across survivors, neither
  of which rides a per-element closure — and a closure counting its own
  calls would answer the first consumption and lie on the second (the
  view is a value; the stateless walk re-answers, which the driver pins
  by consuming one view twice). The cross-type spellings sit beside
  `lazyMap` for its clause (a method of a generic impl cannot declare its
  own type parameters): `lazyZip(v, ys)` pairs the k-th survivor with
  `ys[k]` and stops at the shorter side, `lazyFlatten(v)` answers the
  pieces' elements in piece order with `take` bounding the PIECES. The
  allocation law holds — the product's own arrays are the only heap
  traffic, the pipeline never materializes — and every answer is pinned
  beside an eager twin (`arrays.zip`/`concat`/`flatten`,
  filter-then-loop) in the driver, with chunks/windows recomputed by the
  JS slice oracle in `tools/std.test.mjs`; the new doc examples ride the
  collections std-docs suite, and the claimcheck probe
  (`std-law/iter-lazy-producers-leakfree`) holds the whole law leak-free
  through the real pipeline. The unit moves to 1.5.0; every existing pin
  unchanged.
- **`std/text` 1.9: the literal seam's limited forms, and one metric** —
  `replaceFirst(s, from, to)` (the one-splice twin of `replaceAll`: the
  first occurrence spliced and the scan stopped there — a `to` containing
  `from` changes nothing further; a miss answers `s`, an empty `from`
  never splices, replaceAll's law), `splitN(s, sep, n)` (the
  at-most-n-pieces cut: the first `n - 1` separators cut exactly like
  `split` — empty pieces included — and the remainder rides WHOLE as the
  final piece; the budget caps the CUTS, not the contents — the CSV and
  arg-parser shape that kept post-processing split's output to rejoin the
  tail; a non-positive `n` answers no pieces, `n == 1` answers `[s]`, an
  empty separator follows split's one-piece law), `splitOnce(s, sep)` (the
  first cut as an `Option` pair — `Some((before, after))` at the first
  occurrence, `None` on a miss, and an empty separator cutting at
  position 0 under `indexOf`'s empty-needle law, where split's one-piece
  answer is the piece-count law for a separator that matches everywhere),
  and `editDistance(a, b)` (Levenshtein under the UNIT COST LAW: one
  insertion, deletion or substitution costs 1 — no weighted table, and a
  transposition is NOT one operation, "ab" -> "ba" costs 2; that is
  Damerau's extension and out of scope). THE COST LAW: a two-row dynamic
  program over the CHARACTERS (the module's index law), the rows
  `min(na, nb) + 1` wide after the shorter string rides the columns —
  two i32 arrays per call whatever the input lengths, symmetric in its
  arguments, an empty side answering the other's character count, the
  no-trap law intact. THE WHY: the fill-ins survey — `replaceAll` existed,
  the first-only and limited forms did not, and the distance metric every
  fuzzy-match caller kept hand-rolling. The drivers pin every documented
  edge (`tools/std.test.mjs` recomputes every editDistance line against
  its independent JS reference and adds a seeded 154-pair grid), the new
  doc examples ride the text std-docs suite, and the claimcheck probe
  (`std-law/text-literal-seam-leakfree`) holds the whole seam leak-free
  through the real pipeline. The unit moves to 1.9.0; every existing pin
  unchanged.
- **`std/io` and `std/codec` — the byte-cursor objects and the wire-format
  kit (todo 38)** — every decoder in the tree hand-rolled `bytesio` calls
  with its own position variable; protocol work (Serial/USB, containers)
  needed a reader whose end is an `Option` and the varints, tagged fields
  and checksum framing the roadmap's stage 8 assumes. `std/io` answers
  with a `Reader` over a `Bytes`, an `Array[byte]` or a HOST STREAM —
  `read(n)` answers `Result[Option[Bytes], IoErr]` (`Ok(None)` at the
  clean end, exactly `n` bytes otherwise, a positioned `Truncated` at the
  asking position when the source ends first, the failed call consuming
  nothing), the typed reads `readByte`/`readI8`/`readU16LE`…
  `readI64BE` mirror bytesio's widths in place, `readUntil` reads through
  a delimiter byte, `readAll` drains, `skip`/`seek` bound and position,
  and a `Writer` over a growable `Bytes` carries bytesio's endian writes
  (`writeU8`…`writeI64BE`, `writeBytes`, `writeStr`). The host stream
  rides the `rho_stream` extern namespace — but the pull is a function
  value stored INSIDE the reader, named only in `overHost`'s closure, so
  a program whose readers are all buffered carries no host import at
  all; a bound host serves short chunks that the reader reassembles and
  retains (the std suite drives it against a chunked JS host). The
  cursor objects are `mut self` (the receiver roots in a `let mut`
  binding; a copy is another view of the SAME cursor), and the unit's
  error law is the style guide's: one `IoErr` enum with positioned
  variants (`Truncated`/`OutOfRange`/`NegativeLength`), `errMsg`/`errPos`
  readers, nothing traps. `std/codec` builds on it: LEB128 varints
  unsigned and signed (canonical encoders; decoders liberal within the
  ten-byte i64 budget, refusing wider encodings or bits past the
  value/sign as positioned `Overlong`), the tagged-field key shape
  `(field id << 3) | wire type` with field ids 1..=0x1FFFFFFF and wire
  types 0/1/2/5 (groups refused; unknown fields skip, the
  forward-compatibility law; hostile lengths bound against the reader's
  remaining bytes before anything is pulled), COBS byte stuffing over a
  0x00 delimiter (at most one overhead byte per 254, no escapes, the
  frame exactly what `readUntil(0)` yields) and CRC-32 checksum framing
  over std/hash (the checksum computed over the raw payload, verified
  before anything answers). Every decode rides the `From[io.IoErr]`
  bridge and reports where the failed ELEMENT started; encoders and
  decoders are `mut self` methods on `Encoder`/`Decoder` (a mut
  parameter cannot be spelled on a free function), the framing half
  total functions over whole buffers. THE ACCEPTANCE: a recorded serial
  frame — a fixed 36-byte sequence as a UART link carries it, rebuilt
  independently by the JS oracle in `tools/std.test.mjs` — decodes
  through both units with no index arithmetic
  (`std/tests/serial_frame.rho`), and the recording truncated at EVERY
  byte position, plus every single-byte corruption, answers a positioned
  refusal, never a trap (`std/tests/codec_hostile.rho`). The drivers'
  law tables are pinned exactly in `tools/std.test.mjs` against
  independent JS oracles (DataView, BigInt LEB128, a JS COBS and CRC-32),
  the claimcheck registry gains `std-law/io-unit-surface`,
  `std-law/codec-wire-laws` and
  `std-law/io-codec-serial-frame` (status page regenerated), the doc
  fences' outputs are pinned in the codecs std-docs suite, and both
  units ship at 1.0.0 with their version-audit rows.
- **`std/crypto` — SHA-256, SHA-512, their HMACs, and the constant-time
  compare, pure rho** — the digests every web use that touches tokens,
  signatures or key derivation was missing (`std/random`'s header has said
  "NOT cryptographic" since birth; now the cryptographic half exists
  beside it, honestly labeled). Both hashes are FIPS 180-4 to the bit over
  `Bytes` and UTF-8 string entry points (`sha256`, `sha256Str`, `sha512`,
  `sha512Str`); HMAC is RFC 2104 exactly — a key longer than the block
  (64 bytes for SHA-256, 128 for SHA-512) hashed first, the zero-padded
  key block XORed with ipad/opad (`hmacSha256`, `hmacSha256Str`,
  `hmacSha512`, `hmacSha512Str`); and `ctEqual` folds every byte pair's
  XOR into one accumulator so no mismatch short-circuits the walk —
  lengths are public, unequal lengths answer false up front. THE HONEST
  LAW, stated in the module header: pure rho means NOT constant-memory,
  NOT side-channel-resistant beyond the compare — the hashes' run time is
  a function of the message length alone, and key material moves through
  ordinary memory under the ordinary collector; a threat model needing
  scrubbed buffers or cache hardening needs the host's crypto library.
  The proofs are the published vectors, pinned bit-exactly: the std
  suite's new driver carries the FIPS 180-4 sets for both hashes (the
  empty message, "abc", the 448-bit message, the two-block chain, the
  one-million-'a' long input) and RFC 4231's HMAC test cases 1..7 for
  both widths, with every block-boundary grid line (74 lengths around the
  64/128-byte edges) recomputed by node:crypto — the independent JS
  oracle — and matching; three claimcheck probes (`crypto/sha2-fips-
  vectors`, `crypto/hmac-rfc4231`, `crypto/ct-compare-laws`) hold the
  same values through the real pipeline; and the new std-docs suite pins
  the doc examples' exact lines. The K tables are computed by integer
  arithmetic like the CRC tables (an unused import costs 344 bytes;
  calling pulls the whole surface in), every rotation rides the one-
  instruction `rotr` intrinsic with the specification's own counts, and
  the unit ships at 1.0.0.
- **`std/securerandom` — the host's secure byte source through one
  extern** — `secureBytes(n)`, the capability `std/random` explicitly
  refuses to fake: the unit declares `rho_securerandom`'s extern and
  wraps it with one law, `n <= 0` clamping to the empty Bytes without a
  host call (the clamp law `arrays.repeat` states). The two hosts it
  documents are the browser's `crypto.getRandomValues` (the Web
  Cryptography API) and Node's `crypto.randomBytes`; any other host binds
  its own group — `rho run --extern rho_securerandom=<shim.mjs>`, or an
  import object carrying `{ rho_securerandom: ... }` (the raw form binds
  the wasm field, spelled `securerandom.secureBytesHost`; every host
  loader strips the `file.` qualification when the plain name is
  absent). THE REFUSAL LAW: `rho run` binds no securerandom group by
  default, so a host without the capability fails the module at
  instantiation with the missing-import error naming
  `rho_securerandom` — never a silently weak stream, never zeros, never
  a pseudo-random fallback; and a module that imports the unit without
  drawing carries no import at all (the dead-extern tree-shaking law, an
  unused import measured at 0 bytes). The std suite's new leg runs the
  driver under a counting group — the clamp proves itself from the host
  side (zero and negative requests never reach it), lengths pass through
  exactly, two 32-byte draws differ, eight 16-byte draws are pairwise
  distinct — and pins the refusals: a plain instantiate without the
  group throws naming the namespace, the toolchain's `run` names the
  exact pair, and the import section carries the one qualified pair when
  the draw is live. Two claimcheck probes (`securerandom/uncalled-
  extern-no-import`, `securerandom/host-bytes-through-abi` under a
  deterministic draw table, plus `securerandom/called-names-import`
  pinning the section and the raw Bytes boundary) hold the laws through
  the pipeline; the unit ships at 1.0.0.

- **value structs and fixed arrays are returnable — the multi-value wasm
  ABI** — `fn add(a: Vec2, b: Vec2) -> Vec2` compiles. The old single-result
  ABI was the one wall the value lane kept: E0214 refused every function,
  method and closure return of a `value struct` or a `[T; N]` ("returning it
  would box it straight back onto the heap"), so vector math allocated or
  wrote through out-parameters and `impl Add for Vec2` stayed closed. The
  wasm multi-value result list (baseline in every engine since 2021) carries
  the group instead of boxing it: a group result flattens to ONE wasm result
  per scalar member (`flattenWasmResults`, the exact mirror of the parameter
  ABI's flattening) — the callee's `return` pushes the members first-to-last
  (member 0 lands at the operand stack's bottom), and the caller's call
  collects the answers into the destination group's consecutive locals
  popping top-down, so the collect order is pinned by the same member list
  both ends read. The RC law is the value lane's own: a group is unboxed
  locals, so the return path moves it with ZERO RC operations — no dup, no
  drop, no allocation on either side of the call (the compiler suite's IR
  scan pins the workload at zero `dup`/`drop`/`dupReg` instructions and zero
  allocation shapes, and the `vsret/return-zero-rc-law` probe holds the law
  through the real pipeline). What opens: functions, methods (a `mut self`
  method on a heap struct returning a value struct included) and closures
  (the hoisted body's `call_indirect` type carries the flattened results;
  the checker's fn-type law opens with it), fixed arrays `[T; N]`, and the
  operator traits for value structs — `impl Add/Sub/Mul/... for Vec2`
  compiles and `a + b` lowers to the impl's mangled method, its `Self`
  return an ordinary group return. What does NOT move: the host boundary
  keeps its refusal (a `pub fn` export taking or returning a value struct
  is still E0214 with the pointed host-ABI message, externs the same), and
  slices keep the E0216 return refusal — slice returns are item 11's phase
  2, a lifetime law, not an ABI one. The heap lane is untouched by
  construction and pinned: a heap struct returning through the same ABI
  keeps its single-result signature (`(i32) -> (i32)` in the type section),
  its `return` one `local.get`, and its call site the two-byte `call;
  local.set` collect — the compiler suite's white-box `vsret-abi` pins
  decode the type section and the call/return byte streams for both shapes.
  The registry's E0214 row loses the return carrier; the wording of every
  surviving carrier is unchanged.
- **`rho build --report[=file]` and `rho run --report` — the build report
  and the run report** — "why is my module slow or large" now has a
  user-facing answer. `rho build --report` measures the emitted module
  after the build: every code-section body's byte weight in section order
  (`fn` lines for the kept user functions, `rt` lines for the
  demand-included runtime helpers, the `_start` wrapper last), each user
  function carrying the chain of reasons the tree-shaking kept it —
  `main (program entry) -> checksum (called by main)`; a pub export roots
  at `(export)`, a hoisted closure at `(closure in ...)` — plus the
  tree-shaken names, the string pool's literal count and bytes, the
  imports, and a per-unit split for a multi-file build (each source file's
  own bodies and bytes, resolved from the declarations' composite-source
  offsets). The weights are the code section's own entry sizes, so the
  entries plus the one count prefix sum to the section payload and the
  header line to the section's encoded size — the compiler pins the sums
  against a plain decode of the module, and the mandel kernel's report is
  the acceptance leg. `--report=<file>` writes the text to the file
  (`-` and the bare flag mean stdout); `--compare <prev>` reads a previous
  report and prints the per-function deltas over it — changed, new and
  gone, totals on the header line. The report is measurement only: a
  reported build emits bytes identical to an unreported one, and `--lib`
  refuses the pair. `rho run --report` recompiles with the run
  instrumentation on — a counter region of three i32 words per function
  (allocations, dups, drops) between the static data and the bump heap,
  one balanced increment per site — and prints, to stderr after the run,
  the exit-time live-object count plus one `counters <fn> <allocs> <dups>
  <drops>` line per function whose counters moved: allocations attributed
  to the function whose code causes them (object constructions and calls
  to allocating runtime helpers; a callee's traffic stays in the callee's
  row), the inlined element-access sites' dup/drop included, the
  runtime's own helper work unattributed. The acceptance run ends at zero
  live objects with the allocating sites named; a run that traps ends
  before any report; `--report` refuses beside a compiled module and
  beside `--wasmtime` (the counter table is the in-process engine's to
  read). Compiler surface: `EmitOptions.onReport` receives the whole
  report as an `EmitReport` object and `EmitOptions.counters` turns the
  instrumentation on — a host can consume the report directly.
- **Default parameter values — a trailing parameter may carry `= expr` and a
  call may omit the argument** — `fn pad(s: string, width: i32 = 8)` needs no
  overload pair and no `Spec`-with-`..base` object for the one-knob case. The
  default evaluates AT each omitting call site (the expression compiles into
  every call that omits it, exactly like a written argument — a defaulted
  string literal allocates a fresh object per omitting call, and the RC law
  is the written argument's), never in a hidden thunk. The default must be a
  constant expression — a literal, a `const` item or an enum constructor
  (E0200) — and type-checks against its parameter; on a generic function the
  type check runs per call site against the instantiated signature, and a
  default mentioning a type parameter is refused. Defaults are trailing (the
  parser refuses a required parameter after a defaulted one), never ride
  `self`, and never take part in overload resolution: an overload member
  cannot carry one, and neither can a trait requirement, a trait impl method
  or an `extern` (E0200); closures cannot spell them. On an exported `pub fn`
  the folded default VALUE rides the `rho_abi` section (ABI v3 -> v4: one
  has-default byte plus the value per export parameter), the generated
  `.d.ts` spells the parameter optional (`width?: number`) in the raw and the
  glue flavor alike, and the glue's wrapper fills an omitted JS argument with
  the same constant (an export's default must fold to a scalar or string — an
  enum-constructor default stays legal on non-exported functions, E0201).
  Signature help names the defaulted parameter and shows its value
  (`fn pad(s: string, width: i32 = 8) -> string`); hover and `rho doc` mirror
  the written declaration. std collapses its first knob sites:
  `hex.digitChar(d, upper = false)`, `hex.encodeI32(v, digits = 8, upper =
  false)`, `hex.encodeI64(v, digits = 16, upper = false)`, and
  `test.approxF64(a, b, maxUlps = 4, absTol = 0.0)` /
  `test.approx(s, label, want, got, maxUlps = 4, absTol = 0.0)` — call sites
  that spelled `false`/`8`/`16`/`4, 0.0` drop them.
- **running `.rho` from Node, and the other bundlers** — the only build
  integration was the vite plugin; a Node project had to run
  `rho build --web` and import the artifact by hand, and Rollup, webpack and
  esbuild users had nothing. Two new packages join the workspace, both
  riding one shared loader surface (`@play-rho/cli/embed`: the project
  context at a `.rho` file — the `rho.toml` walk, the `[build]` emit
  options, the `[dependencies]` graph, the `[web]` glue configuration — plus
  the compile diagnostics as one refusal message, and the embedding of the
  `rho build --web` glue into one ES module). **`@play-rho/register`**:
  `node --import @play-rho/register app.mjs` resolves every `.rho` import
  through Node's synchronous module hooks (`module.registerHooks`, the
  loader-thread `register()` spelling being deprecated in current Node) —
  the file compiles at import time, the wasm instantiates once (top-level
  await), and the import answers one function per `pub fn` plus `main`,
  `liveObjects` and `setWrite`, with the whole module object as the default
  export; `rhoRegister({ externs })` from a wrapper binds a host module for
  `extern` declarations, and a compile failure refuses the import with the
  compiler's own diagnostics (file, line:col, snippet — code
  `RHO_COMPILE_ERROR`, no stack frames of a raw engine crash). The esbuild
  plugin (`@play-rho/esbuild-plugin`) compiles the same import at build
  time and serves the same glue — `externs`/`stdRoot`/`simd` options, the
  wasm inline as base64, a `.rho` compile error as an esbuild build failure
  carrying the diagnostic — and its README ships a working Rollup wrapper
  (one `load` hook capturing the plugin's own esbuild handler), run
  against a real `rollup()` build by the package's suite. The register
  suite runs the documented command end to end in a temp dir with the
  package linked the way npm lays it down: the import, the manifest and
  std-import flows, the externs pair, the broken-file refusal (the
  diagnostic in the message, and no stack frames anywhere in the report).
  The interop page gains a "Node, no bundler" section whose three cards are
  pinned by the site-docs suite to real runs of the documented commands.
  `@play-rho/webpack-plugin` completes the set on the same surface (its own
  entry above).
- **debug builds keep a shadow call stack — a trapped run prints its rho
  stack with locations** — the third instrument behind `debug = true`
  (beside `debug_assert` and the overflow checks): every call whose callee
  has a rho frame pushes one entry — the CALLER function's pool-interned
  name and the call site's composite-source offset — onto a linear-memory
  shadow stack (state cells in the trap record's reserved window, entries
  bump-reserved with doubling growth, the drop-stack's reservation law),
  and every return path pops the innermost entry. A trap unwinds without
  running any return path, so the frames in flight survive in memory until
  the host reads them — engine-independent by construction, the same law
  the trap record has — and `rho run` prints them under the trap's own
  line as `at sum (list.rho:5:5) ← main (list.rho:10:3)`, innermost first,
  the innermost line of the whole stack being the trap line itself; a
  runaway recursion's render is depth-capped at the innermost 20 frames
  plus `... N more`. `main` and every `pub fn` export reset the entry
  count like they reset g_stack, so re-entry after a trap starts fresh,
  and a chain through an exported function restarts the trace at that
  boundary — the budget's own restart law; the pops are guarded so that
  restart can never drive the count negative. The two features compose:
  the stack budget charges the 12 shadow bytes with every frame
  (`frameBytes`), so a depth the budget admits has exactly the memory its
  shadow stack needs. Release builds push nothing, include no helper,
  carry no name pool and stay byte-identical to the unchecked shape
  (verified once against the pre-change compiler, pinned by
  debug-false-is-the-default byte equality). The compiler exposes
  `readTraceStack` (frames innermost-first, names decoded) and
  `formatTraceLine` (the joined, capped `at ...` line); `run()` composes a
  `trace` field beside `error`; the playground's `executeProgram` decodes
  the same cells into the rendered text's second line and a structured
  `stackTrace` array. Tests: the compiler suite pins the frame walk (deep
  and shallow chains, an indirect call through an array-dispatched
  closure), the clean-run zero, the re-entry and export-boundary resets,
  the budget-composition depth law, and the release byte law;
  `tools/debug-backtrace.test.mjs` pins `run()`'s exact `error` + `trace`
  lines including the cap; the CLI suite pins `rho run`'s stderr (debug
  and release) and the wasmtime leg's engine-independence; the new
  claimcheck probes (`trap/trace-list-overflow-debug`,
  `trap/trace-caller-chain-debug`, `trap/trace-reentry-fresh-debug`) hold
  the stack, the caller chain and the re-entry law through the real
  pipeline.

- **the leak report and the struct-reference-cycle lint — the tooling half of
  the cycles decision** — reference counting cannot free a cycle and the
  exit-time check was a single number, so a leak had no shape. It has one
  now: under a build with the allocation log on (`[build] alloc-log = true`,
  or `debug = true`, which implies it) every heap allocation records
  `(type tag, allocation-site offset)` in a side table keyed by block
  address and the disposal walk removes the entry, so the table holds
  exactly the objects `__rho_live_objects()` counts — and a build without it
  is byte-identical to the plain shape. `rho run --leak-report` (which also
  turns the log on for the runs it compiles itself) walks the table after
  `main` returns and prints the histogram to stderr, one line per leaked
  type — `2 × Node (allocated at main.rho:6, main.rho:7)` — with the sites
  resolved against the composite source the way a trap record's location is;
  a clean run prints nothing, runtime-helper allocations report as
  `runtime helpers`, a prebuilt module without the log reports the live
  count and names the flags, and `--wasmtime` refuses the pair (it cannot
  read the table). The lint catches the shape at the declaration: W0207
  builds the struct field-type graph (an edge where a struct declares a
  field of another heap struct), and a strongly connected component of size
  > 1 whose every edge is strong warns once, naming the back edge and the
  `weak[T]` spelling that breaks it — weak back edges, enum payload spines
  (the `List` enum self-references), struct self-reference (W0206 owns the
  write-site self-store), collections, tuples, fixed arrays and generic
  instantiations all stay quiet. The compiler suite pins the table
  end-to-end (leaked cycles name their type tags and allocation offsets,
  clean runs end at zero live entries, rehash growth keeps the counts, the
  off build is byte-identical), the lint's fire and silence cases, and the
  CLI suite pins the report's exact lines; the spec grows a leak-report
  section in the language reference (en and zh), the errors page documents
  W0207, and the claimcheck probes hold the whole law leak-free through the
  real pipeline.
- **`std/random` grows the `Rng` object — the stateful surface beside the
  pure functions** — `random.new(seed)` builds one, and the `impl Rng`
  methods advance the four words in place under the mut-self law (the
  receiver rooted in a `let mut` binding): `r.nextInt(lo, hi)`,
  `r.nextF64()`, `r.nextGauss()`, with `r.save()` answering the `Xo`
  snapshot and `random.restore(snap)` resuming it. THE WHY: the unit is
  state-passing by design ("no global state exists"), and every draw was a
  two-line state thread — `let p = random.nextIntIn(x, lo, hi); x = p.0;`
  — whose forgotten second half repeats a draw silently, a real bug class
  the spelling itself invites (the design predates `mut self`). Each method
  is the same arithmetic wrapped, so zero drift by construction: the object
  and the pure functions are STREAM-IDENTICAL from the same seed, draw for
  draw, and the pure functions stay for replay and stateless callers.
  `shuffle` keeps its free-function spelling — a method cannot carry its
  own type parameter — driven through the object with
  `random.shuffle(r.save(), xs)` and `r = random.restore(s.state)`. The
  std suite's new driver counts the equivalence at zero mismatches over
  every method (750 `nextInt` grid draws including the inverted range, a
  thousand `nextF64` and a thousand `nextGauss`), pins `save` word-for-word
  against the pure state, the restore replay, and the
  shuffle-through-the-object spelling; the compiler suite pins the `let`
  (non-`mut`) `Rng` refusal at its first mutating call (E0218) against the
  shipped unit; the numeric std-docs suite pins the new doc examples'
  exact lines; and the new claimcheck probe
  (`random/rng-object-equivalence`) holds the whole equivalence law
  leak-free through the real pipeline. The unit moves to 1.2.0; every
  existing pin unchanged.
- **bytes literals `b"\xFF\x00"` — raw content bytes, never text** — the
  literal the `\x` restriction above makes room for: `b` sits directly
  against the quote (`b"x"`; a spaced `b "x"` stays the identifier beside a
  string), the escape set is the byte-flavored subset — `\xNN` with any
  byte value 00–FF (the spell that justifies the literal), `\\`, `\"`,
  `\n`, `\t`, `\r`, `\0` — and `\u`/`${...}` have no meaning here: bytes
  are not text, so a bytes literal carries no interpolations and no
  Unicode escapes, and an unknown escape is refused (E0005). The literal
  IS a `Bytes`: `b"\xFF".get(0)` is `255`, and `len()`, indexing, `==`,
  iteration, mutation and `Bytes` keys all answer it like any other
  `Bytes` value. Every mention is a fresh object — a `Bytes` is mutable
  and reference-counted, so unlike a string literal it can never share one
  immortal pool copy — and `b""` is the empty `Bytes`.
- **import aliases, and per-file module namespaces** — `import "std/json" as j;`
  names the module in this file, so a long stem repeats once instead of at
  every use and two dependencies can both ship a `vec.rho` (imported side by
  side under two aliases). Module names live per file now: the project-wide
  stem-uniqueness rule is gone, and two imports of one file that land on the
  same name are one error naming both lines and the `as` fix. An alias is an
  identifier — not a keyword, not reserved (`Option`/`Result`), and not
  colliding with a top-level item of its file — and it replaces the stem
  entirely, so a file whose stem is no usable identifier becomes importable.
  The plain form is unchanged: without `as`, the stem is the module name, and
  every existing import compiles as it did. The formatter prints the alias
  back unchanged; `rho doc` titles the module with its stem; the LSP resolves
  go-to-definition through an alias to the target file, renames an alias
  file-locally (the `as` token and every use in that one file), and its
  auto-import quick fixes keep generating the plain form. Pinned by the
  compiler's multi-file suite, a `tests/language` suite over two same-stem
  units, two claimcheck probes (`alias/two-same-stem-run`,
  `alias/collision-reject`) and the LSP alias tests.

- **debug builds trap on integer overflow** — the second instrument behind
  `debug = true` (the flag that already keeps `debug_assert`): every
  source-level `+`, `-` and `*` on `i32`/`i64` runs a per-op overflow test on
  the wrapped result and traps with a located record, `integer overflow at
  <file>:<line>:<col>` — the division fault's shape (new trap kind 9; the
  operands' low 32 bits ride the record's operand words). The schemes are
  exact at every boundary: add/sub use the sign-change test
  (`((a^r) & (b^r)) < 0` — five instructions, no branch until the trap), i32
  mul widens to i64 and checks the high bits against pure sign extension (one
  i64 multiply, no division), i64 mul probes with a guarded division (the
  divisor is held out of both wasm trap corners — zero and `MIN / -1` — so
  the probe itself cannot fault). Release keeps the wasm wrap contract:
  the checks key on a span stamp the lowering writes only in debug builds, so
  an unchanged source's release module is byte-identical to the unchecked
  shape and the debug module is the only one that grows; arithmetic the
  compiler introduces (loop steps, address registers) never carries the stamp
  and stays unchecked in every build. `std/checked` migrates to trap-free
  internals — the i32 forms compute widened, the i64 checked forms delegate
  to the builtin methods, the i64 wrapping forms reassemble the wrapped value
  from 32-bit lanes — pinned bit-exact against the previous behavior by its
  driver in both builds. The raw operators' wrapped values pin under
  `tests/language/int-wrap.test.rho` (release), the two-build law under
  `tools/debug-overflow.test.mjs`, the kind-9 records under the compiler's
  traps suite, and the claimcheck registry gains the debug-trap and
  release-wrap probes. The spec overview gains the Debug builds section
  (en + zh).
- **`Array.new(count, fill)` and the tabulate form — the fill family** —
  the everyday constructors a ten-element array of zeros kept costing a
  loop: `Array.new(count, fill)` is a length-`count` array whose every slot
  holds one value evaluated ONCE, so `fill`'s type must be value-semantic
  or immutable — scalars, `byte`, `char`, `bool`, `string`, tuples and
  enums (`Array.new(n, Option.None)` is fine: the slots share the one
  object, and none of those types can be mutated in place). A mutable
  reference type — struct, `Array`, `Map`, `Set`, `Bytes`, `dyn` — refuses
  with the fix named: `'Point' is a mutable reference type: every slot
  would alias one object; build the elements with Array.new(n, fn(i) =>
  …)`. That tabulate form is the second overload: `Array.new(count, fn(i)
  => …)` calls the closure once per index `0..count` (a light closure
  inferring `i: i32` and `T` from the expected array, a typed closure, or a
  first-class fn value), so each slot is a fresh object. `Bytes.new(count,
  fill)` is the same law at a byte, one bulk fill over the exact
  allocation. A count here is a LENGTH, not the one-argument forms'
  capacity hint: a negative count traps with the new kind-10 record (the
  count as computed, the call site as the reported position) while
  `Array.new(n)` / `Bytes.new(n)` keep their clamp, `count == 0` is empty,
  and the fill form is one allocation — no per-element pushes (the
  `rho_array_fill_val*` runtime family, the store-loop twin of the
  bulk-fill helpers). The fixed-array repeat literal `[v; N]` (`[0.0; 16]`
  is a `[f64; 16]`) joins under the same sharing rule: one value, `N`
  copies, the same refusal naming the constructor for a reference-typed
  `v`. The `Type.new` completion table and signature help carry the
  two-argument forms (the first parameter named `capacity` in the
  one-argument form, `count` in the two-argument forms), and the
  `array/new-fill-law`, `array/new-tabulate-distinct`,
  `array/new-fill-struct-reject`, `array/new-negative-count-record`,
  `bytes/new-fill-law`, `bytes/new-negative-count-record`,
  `fixarr/repeat-literal` and `array/new-fill-count-zero-and-clamp` probes
  hold the family alongside the new `tests/language/array-new.test.rho`
  suite.
- **the guide teaches the modern surface: slices at work, lazy views, and
  dispatch through `dyn`** — three runnable cards on the teaching page,
  each compiled and run by the browser selftest like every card there.
  `window-stats.rho` cuts the windowed-statistics shape `84-load-report.rho`
  made canonical: one root view over a data table, the borrowed
  `Slice[f64]` mean, every window a re-slice of that root (the empty range
  legal, ties keeping the first window), and no window array ever built.
  `lazy-census.rho` runs the census shape `83-word-census.rho` teaches: one
  eager token array, then every question a lazy view — `lazyMap`'s
  cross-type projection, `filter().count()`, `first()` short-circuiting at
  the hit, `take(2).join(" ")` bounding the survivors — each terminal one
  fused loop, no intermediate array anywhere. `dyn-shapes.rho` boxes three
  impls behind one `Array[dyn Area]` and lets the loop dispatch through
  the vtables, no `match` — with the when-to-reach-for-dyn law stated in
  the prose beside it. The collections and traits stops gain the matching
  paragraphs (en + zh, same key law as every stop), and the guide's own
  pins move honestly: 43 cards on the page, 43 playground-linked, 433
  unique deep-link payloads.
- **`bytesio.repeat(value, count)` — the n-bytes-of-one-value builder** —
  the plane fill the wire formats kept spelling by hand: a fresh `Bytes`
  whose every byte holds `value`'s low 8 bits (`value & 0xFF`, the
  writers' own masking law — `writeU8(buf, v)` is the one-byte twin of
  `repeat(v, 1)`), `count` of zero or less answering the empty buffer
  (the clamp law `arrays.repeat` states, with `Bytes.new(count)`'s
  capacity floor still riding). The survey that landed it counted the
  same `fn fill(n, value) -> Bytes` push loop in `42-video-motion.rho`,
  `63-video-write.rho` and the video unit's own driver — the Y4M chroma
  planes all three build — and every one of those sites is now one call.
  The unit moves to 1.4.0, the module header's append-only paragraph
  names the new starting point, and the bytesio driver pins the fill,
  the mask (261 lands as 5, -1 as 255) and both clamp arms.
- **`hex.encodeI32` / `hex.encodeI64` — one integer's unsigned pattern
  as hexadecimal** — the single-word spellings the nibble loops kept
  re-implementing: `v`'s unsigned bit pattern as hex, most significant
  nibble first, zero-padded on the left to at least `digits` digits (a
  floor, never a cap — exactly `text.padStart`'s law; the answer is
  never empty, zero encodes as "0"), lower or upper case via `upper`,
  the encoder's selectable case as everywhere else in the unit. THE WHY:
  the survey counted hand-rolled copies in `70-text-encodings.rho`
  (a UTF-16 unit as four digits, a code point at its minimal width),
  `73-bytesio-format.rho` (a byte as two), both examples' test pins, and
  the fixed-width digest pair `std/hash.u32Hex`/`u64Hex` spells on the
  same arithmetic — one function now serves them all, the UNSIGNED
  pattern being the law that does it: a negative i32 is its
  two's-complement bits (`encodeI32(0 - 1, 8, false)` is "ffffffff"),
  the same view `bits.u32Decimal` prints in decimal, and the 64-bit
  twin answers the digest width (`encodeI64(0 - 1i64, 16, false)` is
  "ffffffffffffffff"). The unit moves to 1.2.0; the codec driver pins
  the word spellings, both floor arms, zero under every request,
  `INT_MIN`'s and `i64.MIN`'s unsigned views, and both cases.
- **`omap.omapGetOr(m, k, fallback)` — the builtin Map's `getOr` in the
  omap* voice** — the value at `k`, or `fallback` when no equivalent key
  is present, one call carrying the fallback law the counting reads kept
  spelling `omapGet(m, k).unwrapOr(fb)` per line (the leaderboard's
  totals are the shape). Same equivalence as everywhere else in the unit
  — present exactly when the lower-bound slot holds a key neither less
  than `k` nor greater, `less`-based, never `==`, O(log n) — and the
  fallback is an ordinary argument, always evaluated, on a hit discarded
  (rho has no lazy arguments; the doc says so). The unit moves to 1.2.0,
  continuing the parity program its header records since 1.1; the omap
  driver pins the counting loop, every hit arm, and the miss and
  empty-map fallbacks.
- **`json.getOr` / `json.atOr` — the fallback reads over the tree** —
  the builtin Map's `getOr` law carried over JSON: `getOr(doc, key,
  fallback)` answers the value under `key` (string key, `get`'s own
  lookup and duplicate-keys law) and `atOr(arr, i, fallback)` the
  element at `i` (`at`'s own bounds law), a miss answering the caller's
  value — `getOr(doc, "absent", json.Json.Null)` being the spelling
  that turns a path read into a value whose every shape question answers
  None, no match per site. THE WHY: the doc walks kept spelling the same
  Option-dance helper by hand (`69-json.rho`'s `value()` and its pin are
  the shape), the same per-line tax `Map.getOr` retired on the builtin
  tables. The fallback is an ordinary argument — always evaluated, on a
  hit discarded. The unit moves to 1.3.0, the header's boundary history
  names the new spellings, and the json driver pins hits, key, index,
  wrong-shape and empty misses, the Null stand-in and the usable-Str
  fallback.
- **`typedImports` — extern host functions in natural JavaScript, no
  linear-memory addresses anywhere** — the JS host path's extern surface
  (`run(source, { typedImports })`, and `instantiateRho`'s option of the
  same name) now marshals both directions, so a host callback never sees a
  heap pointer: a rich `string` parameter arrives decoded (the non-fatal
  UTF-8 law), a `Bytes`/`Array[byte]` parameter arrives as a fresh
  `Uint8Array` copy the host may retain and mutate (a view would die with a
  memory growth; the copy cannot), `bool` crosses as a JS boolean both ways,
  the other scalars pass through (`i64` as `bigint`, `char` as its code
  point), a unit result ignores the callback's return, and a rich result may
  be a plain `string` or `Uint8Array` — the wrapper allocates through the
  module's own `rho_abi_alloc`, fills the payload, and hands the module the
  pointer it owns — or `null`, which crosses as 0, the boundary's
  allocation-failure report the call site traps on. The signatures come from
  the module's `rho_abi` section import table, one wrapper per declared
  extern the table covers (the field lookup follows `rho run --extern`'s
  law: the exact wasm field first, then the plain name after the `file.`
  qualification an imported file's extern carries), so an entry no
  declaration names is ignored and a declared extern the table does not
  cover stays unbound for the named missing-import error — whose pair list
  now excludes what the typed table actually covers instead of naming every
  pair in an uncovered namespace. Anything but the natural shape for a rich
  result is a `TypeError` naming `module.field` — validation on the
  JavaScript side of the boundary — and the kind-6 trap a null result
  produces now reads as `the extern host function returned no result (null)
  at line:col` in `run`'s `error`, where it used to surface as the engine's
  bare `unreachable`. The raw `imports` option is unchanged and documented
  as the escape hatch (a rich parameter arrives as the heap pointer, a rich
  result is allocated and filled by hand); where both options name the same
  function, the raw form wins. Sixteen pins in
  `packages/compiler/test/typed-externs.test.ts` drive the layer through the
  real pipeline (strings both ways, empty-string results, retained and
  mutated copies, the bool/bigint scalars, the null-result trap text at its
  site, the raw-wins law, the qualified plain-name binding, and the leak
  counter on every scenario). The taught paths updated with it: the compiler
  README shows `typedImports` as the headline form beside the raw
  `imports`/`instantiateRho` escape hatch, the root README's extern law
  names the typed form before the raw shim contract, and the interop page's
  no-bundler card now runs the SOURCE through `run` with typed externs —
  its old text named a `.wasm` path and handed a `string` extern's callback
  a raw pointer, an example that held only as pseudo-code.
- **`Map.getOr(key, fallback)` — the presence-tested read in one call** —
  the hand-rolled `m.get(k).unwrapOr(fb)` shape (the counting idiom the
  showcases spelled per line) is now one builtin method answering `V`:
  the value at `key` when present, `fallback` when not, the receiver
  keeping its value exactly like `get` does. The name rides Option/Result's
  `unwrapOr` voice — the `...Or` suffix is the language's "or the
  fallback" law — and the bare `map_get_or(m, k, fb)` spelling resolves
  beside it, wired through the same tables (`RHO_BUILTIN_FUNCTIONS`,
  `MAP_METHODS`) so `rho doc --builtins`, the website's API reference and
  the editors show it by construction. The fallback is an ordinary
  argument — always evaluated, on a hit included (rho has no lazy
  arguments; the doc says so) — and the lowering composes the two proven
  shapes (map_get's lookup plus unwrapOr's branch), so rc-insert's
  borrowed-receiver rewrite and the RC balance apply unchanged. Set gains
  nothing: `has` is already its presence test, and a set holds no values
  to default. Pins: 14 in `packages/compiler/test/map-get-or.test.ts`
  (hit/miss, the eager-fallback law, every slot width, the generic
  user-struct map, the bare spelling, the builtin-wins rule over an
  imported unit's same-named fn, leak counters), three probes in
  `tools/claimcheck.mjs`, and the spec's Map paragraph.
- **`run(source, { stdin })` — the compiler's one-call run helper** — the JS
  API's batteries-included path: `@play-rho/compiler` now answers "compile
  this source and tell me what the program did" in one call —
  `await run(source)` returns `{ ok, exit, value, stdout, stderr,
  diagnostics, wasm, instance, error }` with no wasm bytes handled anywhere.
  The host law is `rho run`'s: the WASI preview1 shims, `readLine()` input
  served from `stdin` (a string or bytes; without one the program reads an
  empty input instead of failing to instantiate), the built-in `rho_clock`
  clock bound exactly when the module declares it (`rhoClockGroupFor`), the
  `rho.oom` hook derived from the build options (`build: { oom: "hook" }`),
  and extern declarations through `imports` — with the built-in namespaces
  merging UNDER the caller's groups, so naming `rho_clock` replaces the
  default clock wholesale, exactly like `rho run --extern`. `exit` is the
  process status (`main()`'s return truncated to the low byte, unit main → 0),
  `value` the untruncated return, `instance` the live module for callers that
  go on to call its exports. A failure is a result, never a throw: compile
  errors come back as `diagnostics` alone, and a failed run as a one-line
  `error` carrying the same text and `line:col` location `rho run` prints —
  a missing `main`, an uncovered extern naming the wanted pairs (the
  missing-import helper, ported from the CLI's law), an out of memory, and
  every checked trap (an out-of-bounds access, a division fault, a depth
  overflow, an assertion with its message, a `Result` main's Err with its
  payload) — resolved against the composite source when `resolve` makes it a
  multi-file run. Everything `compile` accepts rides the same call. The
  taught paths were reordered to match: the compiler README runs the
  one-call `run` snippet first and documents the compile-then-instantiate
  pair as the embedder's escape hatch, and the root README's extern law
  names `run` beside `instantiateRho`. Twenty-two pins in
  `packages/compiler/test/run.test.ts` drive the helper through the real
  pipeline: the exit-status truncation law, stdout/stderr capture by fd, the
  stdin chunk service, the clock with and without an override group, the oom
  hook, multi-file runs, and every failure shape.
- **`rho build --web`'s glue reads its sibling module: `load()` needs no
  wasm bytes** — the generated ES-module glue's entry, `load(source,
  options?)`, now accepts a call without the bytes: the glue reads its
  sibling `<out>.wasm` itself — Node fs or fetch, the same sibling law the
  `--lib` build's default export has always applied — and names the cure
  when the read fails ("pass the module bytes as loadApp()'s first
  argument"). An options object in the first slot is recognized as the
  options (`loadApp({ write })`, no positional null — a buffer source still
  takes the slot when it rides it), and the declarations spell the same
  law: `loadApp(source?: BufferSource | AppLoadOptions | null, ...)`. The
  bytes-required signature is unchanged for an embedded glue whose host
  supplies the bytes itself (`@play-rho/vite-plugin` re-emits the same text
  with its own loader — its anchor law untouched). The consumer-facing
  teaching now shows the byte-free call everywhere it showed the
  readFile-and-pass flow: the interop page's `app.mjs` card is
  `await loadLibrary()` with no module path in the file, the page's lede
  names the no-bytes law first (the raw `WebAssembly.instantiate` card stays
  as the labeled appendix), the `js-caller` demo's caller and README call
  `loadApp()` bare, and the CLI's `--help` web-glue paragraph spells the
  sibling read. Pinned by `packages/cli/test/web.test.mjs`: the bare call
  answers through the sibling module, the options-in-first-slot call, the
  missing-module refusal naming the cure, and the new declaration text.
- **`rho init`'s scaffold reads like the language's own code** — the generated
  `src/main.rho` prints the way the language does now: the builtin `println`
  on a plain string (`println("hello, world")`), where it used to spell the
  pre-interpolation workaround (`let mut spec = fmt.spec(); spec.prec = 0;
  println(fmt.str("hello, world", spec))`) whose body comment taught the
  Spec's default-precision truncation of plain strings — a problem string
  interpolation retired. The import teaching (std is a builtin dependency,
  its items are used qualified, a relative import resolves against the
  file's directory) stays as the header comment; the program's observable
  behavior is unchanged (`rho run` prints `hello, world`, the smoke test
  stays green out of the box), the scaffolded module sheds the fmt
  flattening it no longer carries (the wasm drops from ~9 KB to ~2.5 KB),
  and a new pin holds the clean-first-run law: a fresh scaffold's check,
  build, run and test all succeed with empty stderr — zero warnings of any
  severity — and `rho run` prints exactly the pinned line.
- **chained re-slices and `rho watch`'s watch set: two behavior fixes** —
  a chained re-slice (`xs[0..4][0..2]`) now answers the outlives law exactly
  as the two-step spelling does (the conditional-assigned chained form was
  refused with E0216 while its semantically identical two-step twin compiled:
  re-slices inherit the owner's scope through `SliceExpr` sources the way
  they always did through identifiers, and the field-path chain's refusal
  stays — it is the freeze's honest life, pinned so the distinction cannot
  erode); and `rho watch` keeps a deleted file in its watch set when the
  compile that missed it ends in error, so recreating the file rebuilds
  instead of leaving the watcher quiet until an unrelated save (a clean
  compile's import closure still replaces the set outright). Thirty-three
  edge pins around the new surface describe both fixes and the neighborhood
  (three-hop field-path views, Bytes ties at interior 0x80, watch's invalid
  manifest recovery and debounce-0, the lazy view's filter-after-map raw
  law, the LSP repair hook's no-fire cases, and the bench validators the
  build and the tests now share).
- **the language server's cross-file seams: a unit's other importers, the std
  surface by name, and the toolchain's std read-only to rename** —
  references and rename key their reverse walk on the DECLARING unit, not the
  open document: renaming `lib.helper` from a use site in main.rho now edits
  main.rho's sibling importers of lib.rho too (a rename that used to leave
  them behind and break the build), and the importer candidates join from
  three bounded, path-deduplicated sets — the declaring file's directory and
  project tree, the session's open documents (the only place a dependency
  unit's user-side importers are knowable without a workspace root), and each
  open document's own tree (the open projects' disk importers) — every
  candidate still facing the definitive test (its project check must actually
  load the declaring file), pre-filtered to real import lines
  (`import "std/text"` matches, a doc-comment mention or `mytext.rho` never
  does) and memoized like the forward checks. A std unit participates both
  ways: references to `text.toUpper` from the main file reach the
  declaration in the std source and the project's other importers, and
  references from an opened std unit's declaration reach the session's
  importers. Rename never edits the toolchain's own std: a declaration in
  installed material (the declared std dependency under `node_modules`)
  declines the rename box
  and refuses with the escape hatch named, while a vendored std
  (`[dependencies] std = …`) is the project's own file and renames like any
  other — and both rename proofs re-check the renamed project with the real
  compiler, so a landed rename is a compiling rename. `workspace/symbol`
  gains the dependency units' pub surface (the builtin std above all): a fn
  in a unit no open file imports is findable by fuzzy name, the unit stem as
  its container, listed once against the loaded units and the project disk
  index — one readdir tree per dependency root, every unit file read through
  the mtime-keyed parse cache, so a repeat query is O(files) stats and no
  re-analysis. Pinned by `packages/lsp/test/cross-unit-navigation.test.ts`
  (sibling-importer references and rename with the compile proof, the std
  both-ways references, the std rename refusal and the vendored rename, the
  unimported unit's findable pub fn, the loaded unit listed once, the
  private-helper absence).
- **`rho watch`: the dev loop — the inner edit → `rho run` cycle closes itself** —
  `rho watch <file.rho>|<dir>` resolves its target by the same source-or-project law
  `rho run` keeps, builds once and reports (`ok` with the build's milliseconds and its
  warning count, or the first diagnostic's own `file:line:col` line), then watches the
  files that build actually loaded — the import closure the compiler hands back
  (`project.modules`), plus every governing `rho.toml` (the root manifest and each
  dependency project's own; the toolchain's builtin std stays out, the way it stays out
  of `rho package`) — never a directory glob. Every save recompiles with one line of
  report; `--run` re-executes the program after every good build as a detached child
  running `rho run` (stdout and stderr stream live; a nonzero exit is one line), and the
  next save kills the previous run's whole process group — SIGTERM, SIGKILL after a
  grace — before the replacement starts, so a long-running program never blocks the
  loop and two runs never interleave their output. The watchers sit on `fs.watch` over
  the smallest set of directories covering the set and are filtered against it (a
  stranger `.rho` the build never loads rebuilds nothing); events coalesce inside a
  50 ms debounce (`RHO_WATCH_DEBOUNCE_MS` overrides it), and an event whose file's
  mtime and size still match the last build is that save's tail, not a new change — a
  save-all storm is one build. Compile failures are lines, not exits: watch stays up
  for the fix. Ctrl-C (or SIGTERM) closes the watchers, kills any running child, prints
  one summary — `watched 12 files, 34 builds, 2 errors` — and exits 0; the nonzero
  exits are the start-up refusals (a missing input, a directory with no `rho.toml` at
  or above it, a compiled module named for watching — run it with `rho run`) and a
  watch that cannot observe. Pinned end-to-end by `packages/cli/test/watch.test.mjs`:
  the closure's saves and the stranger's silence, the storm as one rebuild, the
  streamed `--run` output, the process-group kill with no survivor, and the exit codes.
- **`Bytes` gains a total order** — `<`, `<=`, `>` and `>=` compare two buffers
  lexicographic by unsigned byte: the first differing byte decides, and a prefix
  tie orders the shorter buffer first (the standard byte-string order — the
  content law `==` spells bytewise extended to a total order, so sort keys,
  binary-format fields and tables keyed by bytes order through the operators
  instead of hand-rolled loops). Same placement as the equality it mirrors: a
  builtin, never a user-`impl Cmp` surface — one borrowed runtime compare
  (`rho_bytes_cmp_borrow`, the ordering twin of the hash tables' equality
  helper, reading both buffers through their indirect data pointers) answers
  the three-way sign and each operator reads it against zero. Mixed operands
  are the pointed refusal (`cannot compare values of type 'Bytes' and 'i32'
  with '<'`), and the aggregates stay equality-only — `Array[T]` and tuple
  ordering still refuse unchanged. `std/json.bytesCompare` keeps its
  signature and its hand-rolled loop dies: the body reads off the operators,
  the serializer's canonical key order byte-identical (std 123/123; the new
  surface pinned operator-by-operator, prefix ties, both-empty, 0x80+ bytes,
  refusals, and an end-to-end `sort.sortBy` over `Array[Bytes]`).
- **std/iter 1.4: the lazy view — combinators that allocate nothing per
  element** — `iter.lazy(xs)` wraps an array in a `Lazy[T, U]` struct
  holding the whole pipeline (the root array, the filter and map stage
  closures, two presence flags, `take`'s survivor bound), `.filter(p)` /
  `.map(g)` / `.take(n)` compose by rebuilding that struct (one small
  allocation per wrap, a closure only when a second stage of the same kind
  composes — never an array of elements; the first filter or map installs
  the caller's fn directly, so a depth-1 pipeline's fused loop makes exactly
  the calls the hand-rolled loop makes), and the terminals — `.count()`,
  `.sum()` / `.sumI64()` / `.sumF64()` (each body monomorphizing per element
  type; a non-numeric element refuses at the call site, naming the
  operation), `.collect()`, `.forEach(f)`, `.first()`, `.join(sep)` — each
  run ONE fused loop with zero per-element heap traffic, so a filter that
  drops most of a large input never materializes what it drops and the peak
  pages stay at the root's. The stage laws are stated where the eager half's
  are: `.filter` always tests the RAW element (even after a map — the
  mapped-value reading is the eager twin's to spell), `.map` composes in
  written order, `.take` bounds survivors, the view holds its root alive and
  never mutates it, every answer pinned in the driver beside an eager twin.
  The cross-type projection is the free function `iter.lazyMap[T, U, V]`
  (a generic impl method cannot declare its own type parameters — the unit
  documents the boundary and its two siblings: no partial impl
  instantiation, and the branch-merge law that forces the dormant-identity
  design). Measured (lab/notes/std-iter-lazy.md, loud-machine caveat):
  filter+map+sum over 100k i32 — same peak pages as the hand-rolled loop,
  zero pipeline allocations, wall between the loop and the eager spelling,
  with the remaining gap attributed instruction-exact to first-class fn
  values being indirect calls (a compiler devirtualization lever, recorded
  for the roadmap). Bench trio + runner live in `lab/iterlazy/`, the record
  in `lab/results/lane-stditerlazy.json`.
- **the editor answers the dot the parser drops, and the no-method hint
  performs its own cure** — a dot typed inside an argument list
  (`text.contains(s.trim()., "x")` mid-edit) used to complete to the general
  keyword list: the parser recovers nothing for the statement the dot lives
  in, so no field access existed to read a receiver from. The language server
  now re-checks a patched copy of the source — a placeholder member right
  after the dot, the partial prefix dropped, every span at or before the dot
  untouched — with the document's own import resolution, and reads the
  receiver's type off the checker's own tables; the repaired position answers
  exactly what an intact one answers (the receiver's method surface, the
  imported units' callable fns ranked beneath it, the typed prefix filtering
  — a generic-call receiver included: `iter.map(xs, fn(t) => t.len()).`
  inside an argument list offers Array[i32]'s methods with `iter.sum` as the
  whole call). The method-sugar refusal also gains the fix its hint implies:
  the E0206 refusal whose hint names exactly one imported unit's free
  function (`'text.split' is a free function of an imported unit; call it
  qualified with the receiver first: 'text.split(b, ...)'`) carries a quick
  fix that rewrites the dot call into that qualified call — the receiver
  becomes argument 1, the written arguments follow — while the plural hint
  (several units ship the name: an ambiguity, not a mechanical choice) and a
  receiver the rewrite cannot move verbatim (a call result, the hint's
  ellipsis spelling) stay fix-less. Applied and re-checked, the rewrite lands
  on the qualified spelling's own pointed verdict (the real argument
  mismatch) in place of the no-method wall — the hint's stated law, now
  mechanical.
- **calling rho never requires naming a `.wasm` — sources and project
  directories are the interface** — every manifest-aware command (`rho run`,
  `rho build`, `rho check`, `rho doc`, `rho test`, `rho package`) takes a
  project directory (or a `rho.toml` path) in place of the working directory:
  `rho run examples/app` finds the manifest at or above the named directory
  and acts on that project, no `cd` needed; `rho test` compiles a named
  directory's tests with that project's `[build]` options and
  `[dependencies]` graph (a test file named directly stays single-file);
  `rho package` spells its optional `[<dir>]` argument, which the parser used
  to swallow silently. A compiled module named to a source-only command
  (`rho build`, `rho check`, `rho doc`, `rho fmt`) is refused with the pointed
  cure (`rho run app.wasm`) instead of a wall of binary-noise parse errors,
  and a directory with no manifest at or above it is refused naming the
  directory and `rho init`. `rho run app.wasm` stays accepted as it was.
- **the visibility walk behind every identifier loses its quadratic term** —
  the analysis pass builds a visibility-interval index once per document
  (every local binding records the byte intervals where it is visible, every
  AST-context site records the interval that yields it, shadowing encoded as
  a nesting forest folded outermost-first), and the identifier classifier,
  hover, go-to-definition, completions and rename answer from binary searches
  over those intervals instead of walking the AST from the module root per
  position (a 138 KB single-giant-function file: semantic tokens
  235.3 → 5.2 ms; a 140 KB many-declaration file 18.6 → 11.3 ms). Exactness
  is pinned by differential tests against the kept reference walks at every
  byte offset of a battery of quirky constructs (shadowing, `if let`/
  `while let`, match guards, destructures, `for` iterables, closures,
  interpolated strings, struct-literal bases, deferred declarations,
  broken-document error recovery).
- **std's integer-scalar shapes, ASCII predicates and find/flatMap** — the integer-scalar shapes get their
  home (math 1.3: `abs`/`absI64`/`min`/`max`/`minI64`/`maxI64`/`clamp`/
  `clampI64`/`clampF64` — the clamp laws stated, the `abs(MIN)` wrap corner
  pinned, ties answer the first arg, NaN and −0.0 pass through), text 1.8
  completes the ASCII predicate trio (`isAsciiUpper`/`isAsciiLower`/
  `isAsciiAlnum`, char-typed, underscore documented not a member), iter 1.3
  gains the short-circuiting `find` (find/position agreement pinned) and
  `flatMap` (one walk, `f` called exactly `len(xs)` times); the header's
  method-seam paragraphs name where the builtin receiver surface ends and
  the free spelling begins (checked's twins documented, no bump).
- **const-at-use inlining** — a write-once const temp's bytes emit at its
  single reader's operand position instead of round-tripping through a
  `local.set`/`local.get` pair — the stack-free twin of the local-cleanup
  pair fold, so the reader may sit any distance away and nothing crosses
  control flow; luma's and fir's fill loops emit 8 fewer instructions per
  iteration (83 → 75 and 111 → 103), every kernel module shrinks (luma
  4889 → 4800, fir 6029 → 5933 bytes), checksums bit-identical everywhere;
  refused shapes pinned (division fault checks, checked sites, push
  branches, flag-1 set indices, argConv positions), `opt/const-use-fires`
  joins claimcheck and the probe's size pin owns 3996 bytes.
- **the language server answers the daily-driver seams** — a std fn's hover
  carries the unit's doc comment above the signature (the plain-fn path
  rendered a bare signature); completion after `.` offers the imported
  units' pub fns whose first parameter accepts the receiver — the type
  arguments substituted into the signature, the snippet inserting the full
  call with the receiver pre-filled (`text.split(s, sep)`) — so the std
  surface is discoverable beside the method-sugar spelling; and an
  imported file's diagnostics publish under their own URI at their own
  coordinates (the problem panel lists the broken file under itself),
  with the ownership law: an open import is never overwritten by the
  root's disk walk, and a fixed import, a dropped import or a closed root
  clears its stale publish. The per-edit semantic-token refresh also loses
  its quadratic rescans — the bracket state is maintained incrementally
  and the ranges answer through one binary-searched line-start index
  (a 140 KB many-declaration file: semantic tokens 73.6 → 46.7 ms,
  document symbols 344.7 → 0.5 ms, folding 602.7 → 0.3 ms).
- **method-call sugar resolves over imported std** — a call `recv.name(args)` the
  receiver's own surface cannot answer (built-in, impl and trait methods, the enum
  vocabulary) resolves to an imported unit's free function `name` whose first
  parameter takes the receiver: with `import "std/text";` in scope,
  `s.contains(needle)` calls `text.contains(s, needle)`, and over std/iter
  `xs.map(fn(x) => x * 2)` infers the generic instance from the receiver like any
  call. The receiver's own surfaces always win, a root-file fn is never a candidate,
  overload sets resolve per call site through their existing machinery, and two units
  offering a name the receiver fits are an ambiguity (E0205) naming both signatures.
  A receiver the sugar handles directly — a binding, literal, field or index chain,
  call result, collection literal — resolves; other receiver shapes (a slice view's
  creation included — its re-check would report the view's own move) and receivers
  nothing takes keep the E0206 no-method error, which now names the qualified call
  when an imported unit ships the name. The same fall-through gives an
  Option/Result receiver its missing surfaces: a name outside the builtin enum
  vocabulary (`isSome`, `unwrapOr`, `map`, ...) now walks the user impl surface and
  the sugar before the plain no-method error, so a user method or an imported unit's
  fn of the name resolves where the error used to fire at the vocabulary gate.
- **std's boilerplate killers land** — fifteen additive conveniences the
  callers kept re-spelling: text 1.7 (`lastIndexOf`, `stripPrefix` /
  `stripSuffix`, `splitWhitespace`, `lines`, `eqIgnoreCase`), iter 1.2
  (`max`/`min` over i32, i64 and f64 — `Option`, `None` on empty, NaN under
  the comparison law both ways), arrays 1.1 (`zip` truncating to the
  shorter side, `flatten` one level), json 1.1 (`get`/`member` take the
  key as a string and carry the byte conversion at the boundary, `asText`
  folds the Str unwrap and the UTF-8 decode). Every function carries its
  why-doc and a compiled example.
- **`rho run` takes a compiled module** — `rho run app.wasm` (the playground's
  Download button's file included) runs the bytes as they stand: no
  recompile, the same engine and host law, the `rho.oom` hook bound when the
  module's own imports declare it, and the `rho_abi` section gated first (a
  foreign version quotes the mismatch message, no section refuses as not a
  rho module); build flags refuse beside a `.wasm` by name, and `--wasmtime`
  runs prebuilt modules too.
- **string growth fills its block** — above the 256-byte fine band, the
  owned-grow branch of `+=` and the scalar-append family rounds the requested
  capacity up to the allocator class boundary the allocation lands in anyway,
  so a 64 KiB `+=`-grown string fills its 128 KiB block exactly instead of
  straddling into a 256 KiB one (the growth probe measures 13 → 7 peak
  pages); the fine band keeps its doubling byte-for-byte, the ASCII flag
  and the exact-class reuse law are untouched. The A/B record
  (`lab/results/strgrow.json`) re-measures the restored doubling law against
  the landed one through the real pipeline: the survey's 32 KiB chain drops
  6 → 2 peak pages (its final block 128 KiB → the request's own 64 KiB
  class), the boundary sweep's every endpoint lands the after-law block on
  the request's own class where the doubling law's is 2x, `std/text`'s join
  and repeat sites ride the same ladder shape (26 → 14 and 23 → 12 pages at
  240 KB), and the bytes/array chains, the JSON encode kernel and the
  exact-size footprint population hold identical.
- **bool-parameter exports are callable from the playground** — the panel
  rendered a checkbox but parsed HTML's "on" as the value, so every bool-arg
  call refused; the checkbox state now feeds the call and a toggle washes a
  stale outcome.
- **enum wrappers are 16 bytes** — the variant tag packs into the type-tag
  word (`typeId | variant<<16`), so every `Option`/`Result`-style heap
  wrapper drops from 24 to 16 bytes and the payload moves to +12 (wide
  payloads keep their 8-alignment at +16); the 16-bit type-id budget is now
  enforced with a loud throw past 65536, and the generated web glue records
  the Option/Result slot offsets in the descriptors instead of recomputing
  them — the ABI version goes 2→3 under the offsets-recorded law, so a
  stale out-of-repo glue refuses loudly rather than misreading the tag.
- **unsigned ordering is a builtin** — the `u`-prefix family of the unsigned
  views completes: `ult`/`ule`/`ugt`/`uge` on `i32` and `i64` answer bool
  through the wasm unsigned-comparison instructions (one instruction each,
  `lt_u`/`le_u`/`gt_u`/`ge_u`), and `ucmp` is the three-way -1/0/1 form under
  the `Cmp` trait's sign convention (the branchless `ugt - ult`, three
  instructions, no branches, no traps). Both operands read as bit patterns —
  `(0 - 1).ugt(0)` is true where the signed `<` says -1 < 0, and
  `(i64 MIN).ucmp(i64 MAX)` is 1 — so sort keys, CRC words, hash words and
  length fields order through these instead of std/bits' XOR-bias emulation,
  which dies with the builtins it anticipated (`cmpU32`/`cmpU64` are gone;
  std/bits 1.2.0 keeps the unsigned decimal spellings
  `u32Decimal`/`u64Decimal` for printing bit patterns). Same placement law as
  every int method: the receiver's width types the argument, so a cross-width
  (the mixed signed/unsigned case), bool, float or string operand is the
  pointed E0200 unify refusal and wrong arity the E0206 — no implicit
  widening, no mixed-sign comparison. Constant folding covers the four
  comparisons at both widths (the fold is bit-exact against the instruction).
- **the ergonomics fixes** — `Option[T].unwrap()` lands as the
  trapping builtin (Some answers the payload, None ends the run with a kind-8
  trap record naming the operation; method form only, Result keeps its
  unwrapOr vocabulary); `?` now rides `Option[T]` in an Option-returning
  function — Some unwraps to v, None returns None, no From involvement, and
  the Option-in-Result-function mix stays refused with the message naming both
  kinds; a forgotten std or dependency import finally says so —
  `text.split(...)` without the import reads `unknown name 'text' — std/text
  exists but is not imported; add 'import "std/text";'` (the fix as the
  primary message; a typo keeps the plain unknown wording, and the
  LSP/playground import quickfixes accept both voices); the string `<`
  refusal now names the way out (`text.compare(a, b)` under
  `import "std/text"`); and `sort.byCmp(items, cmp)` sorts by the Cmp sign
  convention (negative = a first, the `impl Cmp`/Rust `sort_by` law), so the
  "b minus a" reflex writes the descending order it means — std/sort 1.5.0,
  stability pinned through the sign form.
- **a `Result` main's `Err` renders the payload's value, not just the
  variant** — the failure line renders the payload exactly the way `print`
  renders the same value: printable scalars and strings as before, and an
  enum error type in the Show source shape (`NotFound` bare, `NotFound(3)`,
  `NotFound("gone")` under the quoted-nested law, multi-payload variants,
  struct payloads recursively) — through the error type's own `impl Show`,
  else the compiler-provided default materialized on demand; an enum no
  printer can serve keeps the matched variant's name. Exit codes, the one-line
  stderr shape, the `?` site position and the kind-7 record contract are
  unchanged.
- **the LCG fill rewrite's group clones own their temps, and a silent
  miscompile dies** — the fill-loop clone construction is fixed (the
  recurrence's step chain no longer re-runs per element), so luma's and fir's
  fill loops emit 60% fewer instructions per group; the same work now refuses
  the shape it used to miscompile — a user-local write spelled between the
  grouped store and the loop's counter update was silently dropped (a wrong
  checksum with a green RC verifier), and that shape is refused instead.
- **std's stateful wrappers grow mut-self methods; the free spellings
  retire** — `impl Heap[T]` and `impl Deque[T]` carry the stateful surface —
  `h.push(j)`, `h.pop() -> Option[T]`, `d.pushFront/pushBack/popFront/popBack`
  — under the mut-place law (`let mut` at the root), with the readers
  (`peek`, `len`, `isEmpty`, `front`, `back`, `capacity`, `toFrontArray`)
  taking plain `self`; pops answer the element directly, so a drain spells
  `while let Option.Some(v) = h.pop()`. One home per operation: the free
  spellings are deleted, not delegated (pqueue 1.1.0, deque 1.1.0), and the
  aliasing law is the mut-method law — mutations are visible through every
  alias, and the old value-versioned wrinkle where a pop through one binding
  silently cleared another binding's slot is gone. `Vec`/`Array` builtins keep
  their own push/pop; omap is deliberately untouched (its insert/remove
  return new map values — snapshot semantics).
- **the site's documentation moves under one roof** — /docs/ is the hub for
  guide, spec, style, interop and examples (each with a sidebar TOC, prev/next
  pager and breadcrumbs), the old routes answer static meta-refresh redirect
  pages with canonical links, /spec/ stays as the alias of /docs/spec/, and a
  build-time key-lint fails the build when any English string lacks its
  Chinese twin across all copy layers. Skip-to-content is every page's first
  Tab stop, every run output is aria-live=polite, and the playground gains a
  status line (position, tab size, compiler version, last-run time).
- **bounded interpolation knobs, a null-guarded boundary read** — the interpolation format-spec knobs are
  bounded and honest: a width digit run past 1024 or a precision run past 27
  is refused at parse with a pointed E0100 naming the bound (ending the two
  wrong outputs); the typed scalar-array boundary fuzz caught
  a real glue hole — a missing or null argument crashed the count read before
  the shape check could raise the pointed TypeError, and the glue now
  null-guards the read; the collection NaN/-0.0 law is pinned (contains(NaN)
  is false, indexOf(NaN) is -1, -0.0 IS 0.0 for contains/indexOf/==); the Show
  self-referential-cycle trap is pinned (the call-depth record at the limit,
  nothing on stdout); and the fuzz grammar gains seven shallow families for
  the surfaces it never generated (slice views, user-Show printlns, mut-self
  methods, From/? chains, light closures, indexed field writes, field
  punning).
- **doc comments become powerful** — a backtick span in any doc comment that
  names a real item cross-links to its page anchor (three reference shapes:
  `std/<unit>`, `unit.item`, bare same-unit names), and a link-integrity test
  fails the build for any span that does not resolve; `# Params` / `# Returns`
  / `# Errors` / `# Panics` sections render as definition lists on item
  entries while staying readable bullets in `rho doc` and the LSP hovers; and
  the search index gains per-item entries led by name and signature (searching
  "fixed" lands on `std/fmt/#fn-fixed`). Four units migrate to the full
  convention (omap, bitset, csv, ini).
- **npm packaging lands: `@play-rho/std` and npm dependencies in
  rho.toml** — `packages/std` ships the units as `@play-rho/std` at their
  `std/<unit>.rho` paths (version synced like every package); `import "std/x"`
  gains a node_modules leg — declared override, then installed
  `@play-rho/std`, then the bundled std; and `[dependencies]` gains the npm
  spelling `words = { npm = "^4.0.0" }`: `import "words/mod";` resolves under
  the nearest `node_modules/words` (the convention: a rho npm package ships
  `.rho` files at its package root; installing is npm's job, the compiler
  never fetches, a missing install is a manifest error naming the command).
- **closure parameters infer where a newcomer writes them** — the light
  closure `fn(x) => x * 2` now takes its parameter types from the expected fn
  type at two sites: the builtin enum-method path (`Result.mapErr`,
  `Option.map`/`andThen`) and generic call sites — non-closure arguments bind
  the type parameters first, then the deferred closures read the substituted
  parameter type. A parameter nothing binds keeps the honest wall, now naming
  the explicit-type-args valve.
- **std/pdf — rho writes PDFs** — the document builder (pages, vector ops
  with 3-decimal spelling and pointed refusals), `drawText` (base-14
  Helvetica quick text with the Latin-1/WinAnsi mapping law), `drawTextGlyphs`
  (honest text through `font.glyphPath` with advance+kern pen movement), and
  `writePdf`'s deterministic byte-exact xref layout. The oracle proves it for
  real: qpdf `--check` clean, pdftotext extracts the quick-text strings and
  not the glyph-outline ones, and every pinned emission is compared byte-exact
  against an independent twin writer.
- **the website's information architecture, and the first proof of it** —
  docs/site-plan.md lays out the go.dev-inspired information architecture
  (Docs / Lib / Playground / Changelog / Repo), the URL map with static
  redirect pages, and the site's budgets and page contracts; the same change
  ships the proof: design tokens (light+dark), a new chrome (topbar, grouped
  nav, drawer, footer), and the landing page rewritten in the new system with
  the zh surface intact.
- **one home per std function** — the compat-alias layer is deleted before
  npm publication can freeze it: `sort.concat/slice/copyOf` → `arrays.*`,
  `iter.reverse` → `sort.reverse`, `color.alphaOf/combineAlpha/blendChannel`
  → `image.*` (version bumps per the break-rides-minor law: sort 1.4.0,
  iter 1.1.0, color 1.1.0). `regex.split/replaceAll` were judged not aliases —
  they take a pattern, exactly the ops regex keeps.
- **explicit type arguments at call sites: `id[i32](5)`, `Map.new[K, V]()`,
  `Result.Err[T, E](e)`** — a named callee (a bare `f`, a module path, an
  enum's variant constructor, or the builtin constructor sugar) may carry a
  `[T, U]` list before the call's `(`; it maps positionally onto the callee's
  type parameters and may be a PREFIX of them — every written argument is
  fixed, the tail keeps inferring, and the caller's expectation still never
  binds anything. This unlocks zero-sample constructors (`newStack[i64]()`,
  `Map.new[string, i32]()`, `Array.new[T](n)`, `Result.Err[i32, string](e)`,
  `Option.None[i32]()`). The parse never rewrites an indexing shape — the
  list is consumed only when it spells types AND `(` follows immediately, so
  `a[i]`, `xs[a..b]` and `fns[0](x)` keep their meaning — and every callee the
  list cannot mean refuses in the new E0220 family naming what it is and the
  spelling that works.
- **std's own code dogfoods its own sugar** — std's own code adopts its idioms
  across pqueue/deque/random/math, and seven new runnable std
  demo drivers (base64, checked, deque, inflate, parse, time, wav) join the
  suite.
- **ParseErr.pos names the crossing digit** — an integer out of range now
  reports the first digit whose consumption left no representable value
  ("2147483648" stops at index 9, "-2147483649" at 10), verified by a
  3788-input differential sweep against an independent BigInt reference.
- **std/text learns to break lines** — `text.breakPoints` answers the raw
  break-before positions under a curated UAX #14 subset (one opportunity per
  space run at its end, every pair inside a Han/Hiragana/Katakana stretch, the
  script-line boundary where CJK meets Latin) with kinsoku guards vetoing
  breaks after 13 opening brackets and before 27 closing marks;
  `text.lineBreaks(text, maxWidth, measure)` is greedy first-fit over those
  chunks with a caller-supplied measurer (the character grid, or std/font's
  advance+kern for real type), trailing ASCII whitespace trimmed, and an
  over-wide unbreakable chunk gets its own line — never dropped, never split.
  text 1.6.0.
- **every std unit speaks the doc system** — all 37 remaining units migrate to
  the doc-comment surface: 89 doc blocks across the 40 units, every one
  compiled, executed and leak-checked with its output pinned from a real run;
  every /std/<unit> page renders the module intro, sections and highlighted
  fences with copy buttons, and the search index carries every unit's prose.
- **the desktop demo: rho runs in Electron** — demo/electron is a real desktop
  app: one window, a monospace editor with debounced typecheck-on-keystroke
  against the real std units, Run/Stop with the site's 5 s worker limit,
  streaming stdout/stderr panes, and PPM output rendered as a picture.
- **npm, both directions, proven by running** — demo/interop/npm-interop: a
  rho library built with `rho build --lib`, packaged as an npm module with the
  generated glue and typed declarations, consumed by a plain Node project
  through a `file:` install (the RFC's own test vectors pass); and a rho
  program calling real npm packages (pluralize, leven) through its externs.
  No compiler or CLI change was needed.
- **field writes through indexed places: `items[0].n = 5` compiles** — an
  index expression over a mutable, place-addressable base yields a PLACE, so
  the assignment mutates the shared element object in the array's own slot
  (zero RC operations on the chain, the array read as a borrowed load); a
  whole heap-field overwrite releases the element's old field reference
  exactly once, and the compound forms (`items[0].n += 1`) and value-struct
  fields ride the same place. The write's mutability law is the field law's —
  the chain must reach a `let mut` binding — genuinely value-shaped chains
  keep the E0200 family with the cause named, and mut-method calls through an
  index step stay refused (E0218 unchanged).
- **compiler: the constant folding/propagation pass lands** — a new IR pass
  sits after user-function inlining: it binds non-heap scalar locals to
  compile-time values, folds pure operations over known operands, CSEs pure
  scalar computations within a region, and removes exactly the producer
  instructions its own rewrites orphaned. Safety laws: every folded value is
  bit-for-bit what the emitted wasm instruction answers (wraps, shift-count
  masking, `f32` through `Math.fround`, `-1.0 * 0.0` to bit-exact `-0.0`);
  trap-shaped divisions never fold; floats fold only when every operand and
  the result are finite; only non-heap scalars are rewritten, so the RC
  discipline is untouched. The motivating shape — `x += k()` where
  `k() = 360.0 * pi() / 180.0` — folds to one `f64` constant.
- **std/color: the color unit the showcases hand-rolled around** —
  `Color { r, g, b }` with the strict constructor (`rgb(r, g, b) ->
  Result[Color, ColorErr]`), 24 named constants, alpha-keeping and
  alpha-dropping hex parse and format with character-indexed refusal voices
  that never trap on hostile bytes, the integer HSL pair (round-half-up, the
  360 wrap), fixed-point `mix(a, b, t)` at t 0..255, the WCAG contrast ratio
  x100 (black/white exactly 2100), and the terminal `ansi256`/`ansi16`
  nearest-match law whose base 16 reads FROM the named constants.
- **format specs in string interpolation (`"${expr:spec}"`)** — std/fmt.Spec's
  semantics per knob: `.N` is the exact fixed form on floats (round half away
  from zero on the binary value — `0.125:.2` is `0.13`, `2.675:.2` is `2.67`,
  `-0.001:.2` prints `0.00`) and the char-safe cut on strings; `N` is a
  minimum width (numbers right-aligned, strings/`bool`/`char` left), `<`
  forces left, `0` zero-fills after the sign (`-42:08` is `-0000042`), `+`
  prefixes exactly the bodies that print no `-`, and `x`/`X`/`o`/`b`/`d` pick
  the radix. Knobs read left to right in Rust's order; a qualified path call and a
  struct literal's field colons never read as a spec; a bad grammar is refused
  at compile time (E0100), a spec that does not apply to the expression's type
  is refused at check (E0200), and a heap-typed expression with neither a
  builtin form nor a `Show` impl keeps the pointed refusal naming the trait.
- **Mutual tail-recursion elimination** — a component of the call graph whose
  every intra-component call is a tail call eliminates into one hidden
  trampoline: `ping`/`pong` alternating tail calls now run 1,000,000 deep
  where the un-eliminated form trapped at the depth limit (5000), and
  tree-shaped workloads get the same constant-stack law self-recursion had.
  The qualification law is all-or-nothing per component — any non-tail
  intra-component edge or any member's parameter captured by a closure
  disqualifies the WHOLE component, which keeps plain, correct, depth-bound
  recursion (pinned to trap at the configured `depthLimit` rather than
  misexecute).
- **mutating methods: `fn bump(mut self)` lands** — the callee receives a
  BORROWED view of the caller's object: no retain at the call site, no drop in
  the callee, and the mutation is visible through every alias. The receiver
  must be a mutable place — a `let mut` binding or a field chain over one;
  call results, literals, immutable roots and paths through call or index
  steps are refused — and the body's `self` is mutable but never moveable
  (`return self` dups). Refusals live in the reserved family E0218, one
  diagnostic per site naming its carrier and the workaround (trait and
  operator-impl and enum and value-struct receivers, method values, closure
  captures of `self`, whole-binding assignments, mut calls on bare type
  parameters).
- **doc comments grow up: module docs, named sections, and tested
  examples** — a `///` run opening a file is the MODULE's doc; `# Named`
  section headers and fenced code blocks are parsed by one shared
  zero-import module, and `tools/doc-examples` compiles every fenced rho block
  in every doc run across `std/` and `examples/` (`// expect-print:` lines
  make it run and pin stdout leak-free; a deliberately broken fixture fails
  the suite naming the lie). Consumers: `rho doc` renders the module doc and
  per-item sections; the LSP attaches doc runs to fn hovers, impl-method
  hovers, struct-field completions and signature help; the site's std pages
  gain the Module intro, sections as real sub-headings, and fences as
  highlighted figures. fmt, json and math migrate fully.
- **the language-ergonomics surfaces land: `loop`, arm-body `return`, and
  top-level constants** — `loop { BODY }` is a keyword; a body with no
  `break` is PROVEN diverging — the checker treats it like a `return` for
  everything downstream (unreachable code after it, and the fall-through rule
  needs no tail return), labels resolve through the same machinery `while`
  uses, and expression position is refused with the statement-only law named.
  `return` may be a match arm's body without braces, and a provably diverging
  arm contributes no TYPE to the join. Top-level constants: `const NAME: T =
  EXPR;` (annotation required; `pub` accepted and inert — a constant has no
  runtime existence to export; the initializer must be a scalar literal
  honoring the annotation; every use site inlines the literal; constants
  mangle to `module.NAME` and ride the ordinary import law). E0217 is the new
  family; the LSP gains the keywords, whole-form snippets, constant
  hover/completions/outline symbols, navigation, rename and workspace symbols.
- **bench page: rho vs JavaScript, live, in your browser** — the lab's four
  kernels (mandel, fir, luma, fnv) compile in the browser from the very
  sources `pnpm bench` measures and run in a worker against hand-written
  JavaScript twins of the same algorithmic shape. The methodology is on the
  page, bilingually: a correctness gate before any timing (the lab's recorded
  checksums exactly), one untimed warm-up, then up to nine timed runs
  reporting MEDIAN and p25–p75 quartiles — never the mean. The SIMD condition
  is a real capability probe driving a three-state variant radio (fir carries
  the SIMD variant; mandel, luma and fnv say, per kernel, why no variant
  exists); the live table quotes exactly one lab number — the lab's own
  rho ÷ JS ratio — and blends nothing.
- **std/image 1.1.0: the compositing surface — RGBA, alpha, and the coverage
  mask** — `Rgba { w, h, pixels }` with the exact integer alpha laws
  (`alphaOf`, `combineAlpha`, `blendChannel` — an opaque paint writes bit for
  bit), the ops `rgbaNew`, `rgbaFromImage`, `over` (source-over), `plus`
  (additive, saturated), `erase`, `maskOnto` (the anti-alias primitive) and
  `imageFromRgba` (the flatten: alpha dropped, the one place alpha is lost);
  decode grows `decodeRgba` and encode `encodePngRgba` beside the RGB pair,
  with palette `tRNS` honored for color type 3 only; and `Mask { w, h, cov }`
  is the per-pixel 0..255 coverage surface, filled exactly by std/geom's
  `fillRingsCov`. Named out of scope in the header: color management, float
  premultiplied arithmetic, exact non-premultiplied source-over.
- **std/geom 1.2.0: `fillRingsCov`, the fill's anti-aliased coverage
  twin** — the same refusals and machinery as `fillRings`, but a span paints
  exact per-pixel coverage into a std/image Mask: each pixel row samples four
  sub-scanlines while the horizontal integral stays exact, quantized
  round-half-up into one byte, so an axis-aligned shape answers exact
  quarter-grid bytes (quarter 64, half 128, full 255). `fillRings` stays the
  exact hard-edge law — both paths first-class.
- **showcase/imgkit adopts the coverage surface** — a new driver proves layer
  compositing end to end over the new std surface: the same device paths
  through `fillRingsCov` → `maskOnto` compositing two shapes over each other
  on an RGBA canvas, with the RGBA PNG round trip keeping alpha intact.
- **spec: the data-layout trio is designed** — value structs, `[T; N]`
  fixed-size arrays and slices carry their laws in spec §2 under a "(designed,
  not yet shipped)" header, with the refusal codes (E0214/E0215/E0216) and the
  planned ship order value types → fixed arrays → slices.
- **the Show trait: `println` and `${…}` over user types** — the language's
  one printing contract, `trait Show { fn show(self) -> string; }`, a
  compiler-provided declaration beside the operator traits. The print gates
  widen: a type carrying Show renders through its impl (a user impl, or the
  compiler-provided default printer synthesized on demand — one per printed
  type, so a module that prints nothing user-typed grows by nothing), and a
  type that could carry it but doesn't is refused with the trait named. The
  defaults render in source shape — `P { x: 1, y: 2 }`, `Fork(Tip, 20, Tip)`,
  `(3, "wasm")`, `[1, 2, 3]`, `{"rho": 4}`, `Bytes` as `0x`-prefixed lowercase
  hex, `Some(..)`/`None`, `Ok(..)`/`Err(..)` — under two laws: a string
  printed directly is raw while nested inside a composite it prints quoted
  with the lexer's escapes, and a `Map`/`Set` prints in its loop order,
  stated, not sorted. `dyn Show` falls out of the object-safety rule;
  std/test grows `eqShow[T: Show]`; `rho doc --builtins` carries a Traits
  section.
- **std/font: TrueType (sfnt) outline fonts parse** — the sfnt directory,
  `cmap` formats 4 AND 12, `loca`/`glyf` quadratic outlines (implied on-curve
  midpoints, composite glyphs under offsets and transforms), and `kern` format
  0 pair kerning — GPOS and CFF are the named v2 boundary. THE HOSTILE-INPUT
  LAW: every read is bounds-checked against the span it belongs to, so a
  truncated or hand-corrupted table answers a pointed `FontErr` through
  `errMsg` — never a trap. The API: `faceNew(data) -> Result[Face, FontErr]`,
  `glyphPath(face, codepoint)` plus `glyphPathById`, `metrics(face, size)`,
  `advance`/`kern` in font units, and `pathPoly`/`pathPolyT` — the Path
  flattens through `geom.flattenQuad` into a `geom.Poly` ready for
  `geom.fillRings`.
- **std/geom + std/svg: arcs and stroking** — std/geom's
  `strokeOutline`/`strokePath` turn one polyline into the filled outline a
  stroke covers: `LineCap.Butt/Round/Square` on an open path's two ends,
  `LineJoin.Miter/Round/Bevel` at every corner, SVG's miter-limit law, and
  the zero-length-subpath law (butt nothing, round a disc, square a square).
  std/svg's `A`/`a` joins the subset — the W3C endpoint-to-center conversion
  (identical endpoints omit the segment, a zero radius degrades to a lineto,
  a negative radius is taken as its absolute value, out-of-range radii scale
  up per appendix F.6.6), the arc split into exact cubic slices riding the
  same transform + flatten machinery as a `C` command. Both units 1.0.0 →
  1.1.0.
- **`if let PATTERN = EXPR { ... } else { ... }` and `while let PATTERN =
  EXPR { ... }`** — the two-arm match spelled flat. The pattern grammar,
  binding rules and lowering are the match's own: the pattern must be
  refutable (an irrefutable one is rejected with `bind with 'let' instead`),
  bindings live in the branch that earned them, `else if let` chains read
  flat, and the formatter prints both forms back.
- **`main` may return `Result[T, E]`** — the ok type stays inside the statuses
  main already admits and the error type must be renderable. `Ok(v)` is the
  value main returns; an `Err` fails the run with one pointed stderr line —
  `error: <payload> at <file>:<line>:<col>`, the payload rendered like
  `print`, the position naming the site in main that exits — then ends with a
  nonzero exit under every engine. The trap record carries kind 7 with the
  site offset and the payload string's address, which `rho test` quotes in
  failure reports.
- **`std/math` grows the named constants `pi()` and `e()`** — pure functions
  returning the exact doubles (`pi` is `acos(-1.0)` bit for bit).
- **`Option[T]` and `Result[T, E]` carry a builtin method surface** —
  `isSome`/`isNone` and `isOk`/`isErr` answer the variant tag;
  `unwrapOr(fallback)` answers payload-or-fallback with the receiver kept
  whole; `map(f)`/`mapErr(f)` rebuild the enum; `andThen(f)` chains a function
  returning the same builtin enum. `unwrapOrDefault` is deliberately absent —
  rho has no `Default` law a heap payload could fall back to.
  `rho doc --builtins` documents the surface; LSP completions and signature
  help list it.
- **Struct update syntax: `P { x: 7, ..base }`** — the base must be the SAME
  struct type, the listed inits evaluate first in written order and override,
  and every unlisted field copies field-wise from the base, which is read,
  never consumed. `P { ..base }` is the plain field-wise copy.
- **A `char` stringifies and appends** — `'x' as string` is a fresh
  one-character string holding the scalar's UTF-8, and `s += c` appends a bare
  `char` in place (amortized, no intermediate one-value string). `+` stays
  string-only: `s + c` is rejected with the two spellings that work named.
- **the LSP lint voice gains W0206, the direct reference cycle** — an
  assignment or `push` that stores a struct value into a slot of itself
  (`a.next = Option.Some(a);`, `a.kids.push(a);`) is a reference cycle the
  reference counter cannot free, and the shape is now checked at the write;
  the message names the remedy — keep one side `weak` (`weak_new`/
  `weak_upgrade`) or remove the self-reference. Legitimate shapes stay quiet
  for stated reasons: chain steps, field write-backs, the `weak` spelling,
  self-referential type definitions, and the two-step mutual cycle — the
  exit-time leak check remains its detector.
- **spec: mutating methods (`mut self`) are designed** — the borrowed-receiver
  law written into spec §2 under "(designed, not yet shipped)": the callee
  receives a borrowed view, the receiver must be a `let mut` binding or a
  field chain over one, and the body's `self` is mutable but never moveable.
- **value structs land** — `value struct Name { ... }` is the struct
  declaration with one leading (contextual) modifier, stored inline: no heap
  object, no RC, one wasm local per scalar field, and every copy —
  assignment, argument pass, method receiver — is those fields' plain copies.
  Fields must be non-heap, checked at the declaration and again at every
  generic instantiation, with the finite-layout law refusing self-containment;
  the member order is one shared order (the group's wasm locals, byte offsets
  inside a containing object, and the flattened parameter ABI). Refused
  placements (function returns, closure captures, `dyn` boxing,
  `Array`/`Map`/`Set` elements and keys, enum payloads, `weak[T]`, the
  export/extern boundary, heap-typed or self-referential fields) carry pointed
  E0214 diagnostics naming carrier and workaround. `value` stays an ordinary
  identifier everywhere else.
- **fixed-size arrays land** — `[T; N]` is an inline, unboxed sequence of
  exactly `N` elements, built as the value-struct law over same-typed
  members; `N` is a plain positive integer literal (`[T; 0]` refused) and the
  element law is the value-struct law's twin — non-heap only. Indexing is
  `a[i]` with `i` a compile-time integer literal in `0..N` — out of range or
  computed is family E0215 (a type error naming the length and the valid
  range, never a runtime trap), and the pointed alternatives are `for v in
  arr` (the unrolled element sequence) and `arr.toArray()`, the one copying
  escape hatch to a heap `Array[T]`. Whole-array assignment copies
  element-wise, parameters take the flattened element ABI, and fields embed
  inline inside heap objects. Refusals carry the value-struct law's pointed
  E0214 diagnostics.
- **slices land** — `xs[start..end]` is a borrowing view over an `Array[T]`
  or `Bytes` region (three view words, plain member copies, never a heap
  object). The surface: creation, `len()`, element access `s[i]` / `s[i] = v`,
  re-slicing `s[a..b]`, `for v in s` and `for i, v in s`, and
  `getUnchecked`/`setUnchecked`. Only a named binding of
  `Array[T]`/`Bytes`/`Slice[T]` can be sliced — a call result or field path
  has no owner whose scope protects the view; slicing a binding moves it (the
  name is silenced for every later use, the message naming the re-slice
  spelling as the way back). The outlives law records each view's ROOT owner
  scope and fires where a view is assigned into a shallower scope (E0216);
  bounds trap, never clamp. Returns, closure captures, `dyn` boxes,
  collection elements, enum payloads, fields, and the export/extern boundary
  refuse in the view's voice; the grammar spells both bounds only
  (`xs[..end]`, `xs[start..]`, `xs[..]` — the others are pointed E0100s).
- **The language server learns the struct-update surface and the impl
  interior** — struct-literal field completions offer exactly the struct's
  not-yet-provided fields, with the `..` slot correctly offering nothing; the
  real find: nothing inside impl method bodies answered (`self.`, receivers,
  locals and hover were dead exactly where real code lives) — they are live
  now; enum-variant and constructor hover honors the shadow gate; signature
  help's active parameter follows the caret.
- **The release-gates system lands** — spec/release-gates.md states the
  11-row gate table, spec/versions.md the package semver law under 0.x, the
  ABI format-version law, std unit versions and the deprecation ladder, and
  `tools/release-gate.mjs` runs the whole thing with a hard never-publishes
  law. The workflow gains the fifth public package (`@play-rho/vite-plugin`),
  and the /bench page publishes the honest engine record.
- **examples: the `fmt.spec()` column dance is gone** — the five table
  examples now spell one immutable struct update per column — `let col =
  fmt.Spec { prec: 4, ..fmt.spec() };` — riding the struct-update syntax;
  the printed bytes stay pinned unchanged. Named/keyword arguments were
  considered and refused for this burden.
- **i64 at the TypeScript boundary is `bigint`, decided by measurement and
  pinned** —
  the `rho build --lib` artifact set passes `bigint` straight through, and the
  generated declarations say `bigint` for every i64 cell: exports, parameters,
  `Array[i64]` elements, `Option`/`Result` payloads, and externs in both
  directions; a `number` argument is a compile error and, untyped, a
  `TypeError` naming the parameter. A number default would pay one conversion
  per call and import a rounding bug class above 2^53 — there is no opt-in
  switch; the guarded recipe (`BigInt(x)` in; `Number(y)` out exact while
  |y| ≤ 2^53 − 1) is documented on the interop page in English and Chinese.
- **examples: the showcase reaches honest std coverage** — six showcases land:
  `68-bigint` (34-digit exact arithmetic past the i64 wall),
  `69-json` (strict parse, the Int-vs-Float number law, structural equality),
  `70-text-encodings`, `71-random-shapes`, `72-sort-once`, and
  `73-bytesio-format` (a real little container written and read both ways).
- **std/geom + std/svg: vector geometry and an honest SVG path fill** —
  `std/geom` carries the affine transforms (the SVG `matrix(...)` shape, exact
  algebraic `matInvert` refusing exactly-singular determinants), the bezier
  evaluators (t = 0 and t = 1 return the endpoints bit-exactly), adaptive
  flattening within tolerance, Liang-Barsky line clipping, the even-odd point
  test, and the scanline polygon fill: pixel centers at (x + 0.5, y + 0.5),
  the half-open vertex rule, nonzero and even-odd winding over one ring or a
  multi-ring `Poly` (holes compose; rings never bridge), spans half-open
  [xa, xb) in center coordinates — the seam is a documented law, not a
  surprise. `std/svg` is the renderer on top: the `d`-attribute subset M L H V
  C S Q T Z with the relative twins, the SVG number grammar including the
  implicit separators, M's implicit linetos, and the S/T reflection law. NO
  <text>, no gradients, no arcs, no stroking — anything outside the subset
  parses as a pointed `SvgErr` (`Unsupported` names the letter, `Malformed`
  names the character, `errPos` the index), never a guessed shape, and the
  path walk completes entirely before one pixel moves. New units at 1.0.0.
- **std/video writes y4m** — `video.write(spec, frames)` emits exactly one
  canonical stream: the header line in ffmpeg's own parameter order (verified
  byte for byte against ffmpeg-generated files), then one bare `FRAME` line
  and the planar bytes per frame. The color tags are the two the reader
  accepts (C420mpeg2, Cmono); the siting variants rewrite as C420mpeg2 — the
  one header detail a rewrite does not carry, documented rather than guessed —
  and a non-progressive stream fact is refused outright. Every fact and every
  frame's plane lengths are checked before the first byte is emitted. The unit
  moves to 1.1.0.
- **Typed scalar arrays join the zero-copy view mode** — the `[web.views]`
  configuration now covers `Array[i32]`, `Array[i64]`, `Array[f32]`,
  `Array[f64]` and `Array[char]`; a view-mode result is the exact typed class
  over the result object's payload region (`Int32Array`, `BigInt64Array`,
  `Float32Array`, `Float64Array`, `Uint32Array` for code points), riding the
  byte views' laws unchanged (one registry, `release(view)`, views valid until
  a call that may grow memory). `Array[bool]` is excluded, honestly: JS has no
  boolean typed array, and a plain `boolean[]` cannot alias module memory.
- **Collections by copy** — the typed scalar arrays cross the JavaScript
  boundary as parameters and results under the same pointer/length contract,
  each element kind its own boundary kind code (rho_abi 8..13). A parameter
  takes the plain JS array or the exact typed-array class; every element is
  validated before anything allocates, and a wrong element is a `TypeError`
  naming the parameter and the element index. A result comes back as a fresh
  typed array copied out of module memory. The arrays cross nested inside the
  composite kinds too (validated element-wise with pointed paths like
  `grid.data[2]`); export-side only — externs keep the flat scalar/buffer set
  for now.
- **A JS comparator drives a rho sort, end to end** — rho's exported sort
  calls a host-supplied JavaScript comparator N times mid-call through a
  scalar `extern`, and the generated glue passes the JS function through
  unwrapped. The opposite direction — a rho closure crossing OUT as something
  JS can call — remains a design sketch.
- **Nine showcased programs take `examples/` to full standard-library
  coverage** — one example per previously unexampled unit: `54-bits.rho`,
  `55-bitset`, `56-checked`, `57-hex`, `58-ini`, `59-props`, `60-test`, and
  `61-time`, each with verified `// expect:`/`// expect-print:` headers and a
  gallery card with bilingual titles.
- **`examples/62-extern-clock.rho` is the first runnable extern showcase** —
  it declares the two `rho_clock` externs itself and pins only the laws an
  honest host keeps (monotonic ordering, a non-negative span, a finite wall
  reading) — never a raw reading. An example may declare
  `// externs: <namespaces>` in its metadata header, and the test harness
  binds each named namespace from a host-side function table.
- **Two showcased programs close the last feature-coverage holes** —
  `52-function-overloads.rho` teaches the overload set as its own topic, and
  `53-simd.rho` is the first example over `V128` and `std/simd`.
- **Compile profiles** — named build configurations in the manifest: a
  `[profiles.<name>]` table spells the same keys as `[build]` plus two new
  ones (`simd`, `debug`), and `rho build --profile <name>` (also `rho run`,
  `rho test`, `rho package`) selects it. The precedence law is one chain:
  compiler defaults < `[build]` < the selected profile < the command's flags.
  The feature matrix rejects the unsafe combinations: `fixed-memory` against
  an explicit `max-pages`, `oom = "hook"` under `--wasmtime`, and `simd =
  false` against a program that calls a SIMD builtin — every call site fails
  with the new pointed diagnostic E0213. The `simd` gate is the compiler's
  first build feature gate (the fixed-width SIMD proposal shipped in
  Chrome/Edge 91, Firefox 89, Safari/iOS 16.4, Node 16.4 and Deno 1.9 — a
  module carrying v128 does not even load in an older engine), and
  @play-rho/vite-plugin maps that deployment law onto the project's
  browserslist automatically (conservative where it cannot prove;
  `rhoPlugin({ simd: ... })` always wins). The `debug` key compiles the
  previously API-only `debug_assert` checks.
- **The language server's editor surface lands in full** — full-document
  semantic highlighting wired for real coloring in VS Code (`semanticTokenScopes`
  maps every legend token type to the TextMate scopes the grammar already
  paints); the lint voice continues with W0204 (an expression statement that
  computes a kept value and drops it) and W0205 (`==`/`!=` between two
  computed floats — the warning names an epsilon rather than offer a fix); and
  the `textDocument/inlayHint` capability prints `: T` after every `let` whose
  annotation the checker inferred.
- **Integer bit intrinsics and unsigned views** — methods on `i32`/`i64`
  receivers exactly like the float math intrinsics: `rotl(y)`/`rotr(y)`,
  `clz()`/`ctz()`/`popcount()` (answering in the receiver's own width),
  `byteswap()`, `udiv(y)`/`urem(y)` (BOTH operands read as unsigned bit
  patterns, trapping only on a zero divisor), and `shr_u(y)`. Rotate and shift
  counts are masked by the width (the wasm law): `rotl(x, 32)` is `x`,
  `shr_u(x, 33)` is `shr_u(x, 1)`. `std/bits` grows the unsigned-order layer
  on top: `cmpU32`/`cmpU64` (-1/0/1 over bit patterns) and
  `u32Decimal`/`u64Decimal` (the full unsigned decimal text). The silent-wrap
  arithmetic law is untouched.
- **`std/case`** — a new unit with Unicode's simple one-to-one case mappings
  over the letter blocks a byte-cast cannot reach (Latin-1 Supplement, Latin
  Extended-A and -B, Greek and Coptic, Cyrillic). `case.upper` and
  `case.lower` binary-search the tables; characters whose full mapping is not
  one-to-one (ß, the multi-character cases) and everything outside the blocks
  pass through untouched. The unit is opt-in on purpose: the target tables ride
  in string literals, so keeping them out of `std/text` leaves every text
  importer's unused-import DCE budget untouched.
- **The collection constructors complete the preallocating family** —
  `Array.new(n)`, `Map.new(n)` and `Set.new(n)` join `Bytes.new(n)`:
  `Array.new(n)` is a fresh, EMPTY array whose buffer serves `n` appends
  before the next growth; `Map.new(n)`/`Set.new(n)` pre-size the hash table
  (the next power of two at or above `n`, never below the 8-slot starter).
  Counts below the starter clamp to it; capacity stays unobservable from rho
  code.
- **`std/text` — the byte-range half of case mapping beyond ASCII** —
  `toUpper` and `toLower` now also map the LATIN-1 accented letters by the
  one-delta path (the multiplication and division signs excluded). Everything
  else keeps the documented pass-through (µ, ß, Greek, Cyrillic — `std/case`
  answers those for callers that opt in).
- **`std/inflate` — the encode half of DEFLATE** — `deflateRaw` runs one
  greedy LZ77 pass and returns the smallest of the stored, fixed-Huffman and
  dynamic-Huffman encodings; `deflateFixedRaw` and `deflateDynamicRaw` pin
  each path on its own; `zlibCompress` and `gzipCompress` wrap the winner with
  RFC 1950/1952 envelopes and check values (the output is a pure function of
  the input). Every encoder function is total (no error cases exist) and every
  round trip is checked twice: through the unit's own decoder and through
  Node's zlib. **std/image's `encodePng`** switches its IDAT stream to the
  unit's own DEFLATE instead of stored blocks (the 512x512 scale raster's PNG
  drops from 787 KB to 380 KB).
- **`std/random` — the distributions on the uniform core** — `nextGaussPair`
  and `nextGauss` (Marsaglia's polar method), `nextExponential` (the inverse
  CDF, always positive), `nextBernoulli` (p <= 0 false, p >= 1 true, NaN
  false), and `shuffle` (Fisher-Yates over a copy — the input array is
  untouched — with every one of the n! permutations exactly equally likely).
- **Two more showcased programs** — `48-compress.rho` (a log corpus compressed
  three ways) and `49-case-map.rho` (one mixed-script sentence through both
  case layers), wired into the site gallery.
- **The language server completes the extern feature's namespace** — inside an
  extern declaration's module string, the completions offer the wasm import
  modules the document's externs already use; a dot position whose receiver
  matches exactly one type's name case-insensitively completes that type's
  members; an extern's hover carries the host-provided marker naming the
  `(module, field)` pair it imports and the `rho run --extern ns=shim.mjs`
  binding.
- **The language server's insertion and naming surface** — a generic type
  completed in a type position arrives as its whole bracket form
  (`Array[${1:T}]$0`), because a bare `Array` in an annotation is not a type
  yet; and the camelCase half of the naming law gains its own lint, W0203 — a
  declared function, method, parameter or local binding whose name starts
  uppercase warns once per declaration with the suggested spelling in the
  message and a rename quick fix that applies across the file.
- **std/regex: linear-time regular expressions** — a pattern compiles to a
  Thompson NFA and matching simulates the live-state set per input byte, so
  match time is O(pattern × input) always — the engine cannot backtrack.
  Everything that needs backtracking is refused at compile time with
  positioned `RegexErr` diagnostics naming the law: backreferences,
  lookaround, word-boundary, hex escapes, named groups, inline flags.
  Character classes, anchors, greedy and lazy repetition, the control escapes,
  and the split-keeps-trailing-empties law are pinned against a host-RegExp
  oracle. The unit joins the versions table as row 37 at 1.0.0.
- **The CLI's developer experience** — `rho test` gains `--filter
  <name>` (repeatable, OR semantics, exit 1 with a named error when nothing
  matches — a typo can never produce an empty green run) and `-q` (quiet);
  `rho fmt` gains `--diff` (a unified diff of the would-be formatting, the
  file untouched, exit 1) and accepts `--check --diff` together; `rho check`
  stops hiding errors after the first — every file's diagnostics print, then a
  per-file tally closes the run; and `rho new <dir>` scaffolds a runnable
  minimal project verified green out of the box.
- **The dead-code and legacy removals, each with its proof** — every deletion carries its
  proof: the parser's set-path defensive arm and the wasm scanner's
  never-occurring `v128.const`/`i8x16.shuffle` arms go, seven orphaned barrel
  re-exports leave the compiler's index; kept deliberately with proofs: the
  emitter's `binOpOpcode` default arms and the CLI's no-rho_abi branches. Zero
  TODO/FIXME/XXX/HACK markers remain in any source.
- **The playground sheds its clutter** — the page's bottom help block is
  deleted outright; the editor gains a right-click context menu (Format,
  Rename — built at the caret) and a hover toolbar (Format, Run, hidden when
  idle); Rename is the F2 shortcut and the context menu only; exactly one Run
  button remains (the exports panel's per-row buttons are relabeled Call);
  the example selector moves above the file list.
- **The optimizer learns the full constant-trip unroll — fir now beats the
  Rust reference** — a counting loop whose trip count is a compile-time
  constant is rewritten as straight-line body copies (guards: trip 2..64,
  body ≤ 512 IR instructions, ≤ 8 unrolls per function); an element site whose
  index resolves to a write-once constant folds its whole address into the
  memarg offset; and f32 bits riding word slots emit direct `f32.load`/
  `f32.store`. The fir kernel measures 27.76 ms → **12.6 ms** (rho/rust 1.23 →
  **0.59**) with checksums bit-identical; two real bugs fell out of the work
  and are fixed (the walk's path-restore sentinel truncated nested loops; the
  value structs' group shapes were not remapped in unrolled copies).
- **The std reference pages become real documentation** — every unit page
  renders each pub fn's real signature with its SOURCE parameter names, doc
  comments as real rendering, per-item `#` anchors and a two-level sticky toc,
  and the search index gains one entry per documented item; the index page
  groups the unit cards into 7 bilingual labeled sections; and the stale
  spelled counts die from the ledes — the cards are the count.
- **The build-profiles guide verified claim by claim** —
  every claim in the guide's build-profiles stop verified against the code,
  and TWO real discrepancies fixed in `rho build --help` (the build-options
  paragraph missed `simd` and `debug`; profiles carry the same 9 keys as
  `[build]`); README gains the Build profiles section.
- **Written in rho: a LaTeX-math typesetter — the large-project proof, and
  the usability findings it surfaced** — `showcase/mathpaper/` is 2,477 lines of pure
  rho that parses a LaTeX-math subset, lays it out on a metrics-driven box
  model, and renders stroke-path SVG (no `<text>` ever). The landing page
  renders SIX formulas at build time through the real pipeline (the build
  FAILS on drift). The project surfaced its own usability findings —
  8 ranked, with file:line evidence: findings with file:line evidence: the formatter prints
  `'\0'` as a RAW NUL byte, `return` cannot be a match arm's body, there is no
  divergence-typed loop, no top-level constants, single-line `if` expressions
  never survive the formatter, `pub` on types means three things by position,
  std/text's char predicates take `i32` not `char`, and std/fmt nearly
  provides the fixed-decimal `-0`-snapping emitters need.
- **The kernel walls re-measured, and fir's win confirmed** — every
  kernel re-measured by the real harness with checksums bit-identical across
  all 24 fields: **fir runs at 0.57x of Rust** since the constant-trip unroll,
  fnv at 0.66x with the pre-sized fill in place; all four kernels meet the 1.5x law.
  The fresh run also corrected three stale records in the committed baseline.
- **The playground's media view** — a run whose captured stdout begins with a
  PPM (P6) or PGM (P5) header renders as a picture on a canvas, and a run
  beginning with a RIFF/WAVE header gets a native audio player; detection keys
  on the output format alone, and anything else keeps the plain text view.
  The stdin half of that loop: **Load file** beside the program input feeds a
  visitor's own image or audio file to the program through stdin — as base64
  text wrapped at 76 columns per line, because rho 0.1's stdin is a text law —
  and the program decodes the lines back with `std/base64`; files over the
  2 MiB cap refuse with the reason in the status line. Gallery examples
  `50-image-from-stdin` and `51-audio-from-stdin` close the loop.
- **The host clock, and a benchmark harness on it** — `std/clock` wraps the
  two `rho_clock` externs (`monotonicMs`, `wallEpochMs`, both f64
  milliseconds) as typed values: `Instant` (`now`, `atMs`, `betweenMs`/
  `sinceMs`/`since` with the exact f64 antisymmetry law), `epochMs`/
  `epochSeconds`, `toDuration` into std/time's canonical `Duration`, and
  `nowRfc3339`/`epochRfc3339`. `std/bench` builds the harness on that reading:
  `bench(name, iters, body)` answers `minMs`/`medianMs`/`totalMs` plus
  `nsPerOpMin`/`nsPerOpMedian` and a one-line `summarize` — measurement only,
  never an asserted timing. `rho run` carries the built-in `rho_clock` group
  by default (`--extern rho_clock=<module.mjs>` replaces it wholesale),
  `rho run --wasmtime` refuses a clock-reading module up front, and only a
  reachable clock extern puts `rho_clock` in the import section.
- **SIMD** — the language's first vector capability. A new primitive type
  `V128` (a pure 16-byte value like `f64`, never on the heap): splat
  constructors, the f32x4 arithmetic family, i32x4 add/sub/mul and the
  lane-blind and/or/xor, `f32x4ExtractLane`/`f32x4ReplaceLane` with
  compile-time literal lanes, and 4-lane window load/store over `Array[f32]`,
  `Array[i32]` and `Bytes` (plus `+Unchecked` spellings for hot loops). Every
  op lowers to one wasm instruction — zero runtime calls — and every heap or
  JS-boundary placement refuses loudly at compile time. Hosts feature-detect
  before instantiate (`RhoSimdUnsupported` names itself on v128-less engines);
  the `std/simd` unit wraps all 28 ops as total one-liner functions.
- **`std/nn` — the training half of the neural-network unit** — the losses
  pair with their gradients (`mseGrad`, `softmaxCrossEntropy` with the
  row-stable log-sum-exp form, plus `softmaxCrossEntropyGrad`), the backward
  primitives mirror the forward ops one to one (`denseBackward`,
  `conv2dBackward`, `maxpool2x2Backward`), and the optimizers carry their
  state as values (`sgdStep`, `sgdMomentumStep`, `adamStep` with
  bias-corrected moments; a `BadParams` error class covers out-of-domain
  hyperparameters). Every op allocates fresh outputs and never touches its
  arguments.
- **`std/audio` — the audio-processing layer** — a `Clip` carries interleaved
  f32 samples in [-1, 1] plus the rate and channel count; `mix`/`mixInto`,
  `toMono`/`toStereo`, `applyGain`/`normalize`, `fadeIn`/`fadeOut`/`applyAdsr`,
  `rms`/`dbfs`/`peak`, linear `resample`, absolute-index `sine`/`square`/
  `saw`/`triangle` generators, `echo` and `softClip`, and
  `fromWav`/`toWav` bridges to the i32 lane. Every function answers
  `AudioErr` (EmptyBuffer, RateMismatch, BadParams, in that stated order) and
  never panics.
- **The composite boundary cells of the value-mapping table (rho_abi v5)** —
  structs cross as plain JS objects, field by field, nested included; enums as
  their variant name string when payload-less, a `{ tag, f0, ... }` object
  when not; `Option[T]` as `T | null`; `Result[T, E]` as the Ok value or a
  thrown `RhoError` carrying the converted Err payload. Composite-bearing
  exports carry `rho_abi_alloc_obj(size, tag)`; the glue validates every
  argument recursively — a wrong call is a TypeError naming the parameter and
  the field path, never a trap — and the generated .d.ts spells interfaces,
  discriminated unions, `| null` and `@throws` docs that compile under
  `tsc --strict` with no `any`. Nested Results and `Option[Option[T]]` stay
  outside the boundary; externs keep the flat scalar/buffer set.
- **`std/nn` — neural-network operators over row-major f32 matrices** —
  matmul in the cache-friendly i-k-j order (plus a bit-identical blocked
  twin), transpose, the elementwise family, sigmoid, tanh and row-stable
  softmax, the dense layer, k x k conv2d in valid and same padding, the 2x2
  max pool, and seeded xavier/he init. Every fallible call answers
  `Result[_, NnErr]` (ShapeMismatch/Empty/BadKernel).
- **`std/dsp` and `std/video` — media analysis in pure rho** — `std/dsp` is
  audio signal processing over Array[f64]: the iterative radix-2 Cooley-Tukey
  FFT and its inverse (in place), the symmetric Hann window, magnitude
  spectra, direct convolution, and the RBJ audio-EQ biquads. `std/video`
  decodes the y4m raw-video container (C420, C420mpeg2 and Cmono), copies
  per-frame Y/U/V planes, computes per-plane mean luma, and scores motion as
  the mean absolute luma difference; anything outside the accepted subset is
  a positioned `Y4mErr` answered before any decode.
- **First-class std imports, and extension-less imports generally** — the
  standard library is an ordinary dependency named `std` (an explicit
  `[dependencies] std = …` in the project's own rho.toml still overrides it
  with a vendored copy). Imports are extension-less now: candidates are the
  importing file's directory, then the named dependency's root, and at each
  location the exact path first, then the path with `.rho` appended —
  `import "std/json";` and `import "std/json.rho";` name the same file, and
  an import several candidates answer is E0212 naming every answer. The
  compiler itself has no std-specific code; the CLI ships the std units beside
  its dist output.
- **The website playground fetches the std units a visitor's own imports
  name** — every tab is scanned for std-spelled imports, each missing unit
  (and, transitively, the units it imports) loads into the project's file
  map, a fetched unit joins the tab strip, and the compile resolves them. A
  unit that fails to load is a readable error line over its import statement,
  never a crash.
- **Collection literals** — `[a, b, ...]` builds an `Array[T]`, `{k: v, ...}`
  a `Map[K, V]`, and `{a, b, ...}` a `Set[T]`, in every expression position.
  The element type comes from the context when one is written, otherwise from
  the first element; the rest must match it (no heterogeneous fallback). `{}`
  is the empty map; the empty set is `Set.new()`, and a one-element set keeps
  its trailing comma (`{ x, }`). A `{` that leads a statement keeps its block
  meaning, and a match arm body's braces stay a block too. Lowering is exactly
  the builtin sequence, so the literals ride the same reference-counting
  discipline as the calls they stand for.
- **Constructor sugar on the builtin collection type names** —
  `Array.new()`, `Map.new()`, `Set.new()` and `Bytes.new()` resolve to the
  same zero-arg builtins the bare spellings name. Element/key/value types come
  from the context's expected type; the sugar applies only when the receiver
  names no local — a variable shadowing a type name keeps its meaning.
- **Deferred initialization** — `let x: T;` declares a binding without a
  value. The first plain assignment initializes it — exactly one on a
  non-`mut` binding, any number on a `let mut` one — and every read before it
  is a compile error under the standard conservative definite-assignment
  rules. The annotation is required, and only a simple named binding defers.
- **`Bytes.new(n)` preallocates** — a fresh buffer with length 0 whose data
  area is sized for `n` bytes, so the next `n` appends never reallocate
  (growth still doubles, now from `n`). Counts below the plain form's 8-byte
  starter clamp to it; the reservation shows in peak memory, not in any
  rho-visible surface.
- **Bytes element write** — `b.set(i, v)` and `b[i] = v` (compound forms
  included) overwrite one byte in place — bounds-checked with the whole `b[i]`
  expression as the trap-record site, storing the value's low eight bits. Map
  `set` on a key the table already holds is now a documented law: the entry
  updates in place — the slot keeps its key and its position in the iteration
  order, the replaced value is released exactly once.
- **The Bytes escape hatch mirrors Array's exactly** — `b.setUnchecked(i, v)`
  joins `b.getUnchecked(i)`: the same shape and value law (an i32 stores its
  low eight bits), no check emitted, and out-of-range undefined within the
  sandbox, documented exactly as the Array pair's contract is.
- **The std dedup set** — helpers the demo tools and std units had been
  hand-rolling privately become the published API, each with its twins
  deleted: `text.utf8Width` and `text.utf8Push`, `bytesio.bomSkip` and
  `bytesio.peek` (the byte at i, −1 past end — bytesio's no-trap law), the
  published `hex.digitVal`/`hex.digitChar`, and
  `text.isAsciiDigit`/`isAsciiHex`/`isAsciiWhitespace` — the whitespace law
  is deliberately the FOUR-character JSON/lexer layout set, not the
  six-character trim rule.
- **`@play-rho/vite-plugin`: import `.rho` files directly in a vite app** —
  every `.rho` import compiles during the build with the same project
  resolution the CLI uses, the wasm binary ships as a build asset, and the
  import resolves to generated ES-module glue instantiated once at import
  time. Host functions for `extern` declarations come from one module
  configured once (`rhoPlugin({ externs: "./src/rho-env" })`); a module
  declaring externs without the configuration is a build error naming the
  pair. A `.d.ts` is written beside each `.rho` source, so
  `import { twice } from "./app.rho"` type-checks with no editor plugin;
  compile errors surface as vite errors with file, span and a caret snippet.
- **The vite plugin ships a browser E2E suite** — a `vite build` of the
  fixtures served over HTTP, driven in headless Chrome; skipped visibly with
  no browser.
- **Indexing sugar and labels** — `a[i]` reads and `a[i] = v` writes over
  `Array` and `Bytes` (compound assignments included), with the whole index
  expression as the trap-record site; a label before a loop (`outer: while
  ...`) lets `break outer;` / `continue outer;` target it from any depth
  inside (function-scoped, unique among the enclosing loops, never crossing a
  closure boundary); `for i, v in items` binds the element's 0-based position
  as a fresh immutable `i32` alongside the element.
- **The std completions** — wrapping and saturating add/sub/mul for both
  integer widths, a binary search over sorted arrays, `indexOfFrom` and
  `count` over text, the hyperbolic family with ulp-bounded `expm1`, and an
  exact `fmod` built on integer significands.
- **Path dependencies in a project manifest** — `[dependencies]` names a
  vendored project by bare relative path and an import's first segment routes
  through it, under an exactly-one law that names both candidates on ambiguity
  and never reaches into a dependency bare-named. Each project's table routes
  only its own files, dependencies nest with their own manifests, the graph is
  acyclic by construction; `rho package` mirrors the used dependency sources at
  project-relative paths with each reached dependency's manifest, so the
  archive unpacks into a project that rebuilds. The language server resolves
  dependency imports the same way, so definition, hover and diagnostics cross
  the boundary (a drift test pins the server's strict manifest scanner to the
  CLI's loader). Path dependencies only — no registry, no git resolution, no
  lockfile, no versions.
- **`extern` declarations take the rich boundary set the exports take** —
  `string`, `Bytes` and `Array[byte]` cross an import as ONE wasm i32 — the
  heap object's pointer, its length in the object header at +12. A rich
  parameter is a BORROW (the module's own RC releases it afterwards); a rich
  result is a pointer the host allocated by calling the module's exported
  `rho_abi_alloc(len, kind)` first; zero is the allocation-failure report (the
  call site checks a rich result for 0 and traps with a new kind-6 trap record
  naming the call site). Exports and externs accept exactly the same set via
  one shared boundary table, so the two surfaces cannot drift; the `rho_abi`
  section records the import surface too, bumping the ABI version to 4. The
  web glue WRAPS rich externs: a rich parameter arrives decoded, a rich result
  may be a JS string/`Uint8Array` the wrapper allocates — or null, which
  crosses as 0 and traps — and anything else raises `TypeError` naming the
  import.
- **A declared npm surface for `@play-rho/cli` ahead of publication** — the
  package gains an `exports` map with two subpaths: `@play-rho/cli/glue`
  (the glue and declarations generators: `generateGlue`,
  `generateGlueDeclarations` with their option/result types) and
  `@play-rho/cli/manifest` (the project loader: `loadManifest`, `entryPath`,
  `loadDependencyScopes`, the manifest types and `ManifestError`). The CLI
  itself stays a bin, not a library entry (the package root is deliberately
  undeclared).
- **The glue's import-side type spelling lives in one place** —
  `rhoValueTsType` takes a `"glue-import"` flavor that unions `| null` onto a
  rich result, while parameters and scalars spell exactly as before; the CLI's
  exported `generateGlueDeclarations` and the vite plugin's own `RhoImports`
  interface both route through it.
- **`walkDeclarableMethods` gains an opt-in `{ includeMain: true }`** — the
  `rho_abi` section records the module's `main` entry (no parameters; the
  result restricted to `i32`, `i64` and unit), so a flavor whose module object
  exposes `main` declares it from the section. The raw flavor's default is
  unchanged.
- **The module×WASI story is proven and documented end to end** —
  spec/overview.md gains "7. Modules and WASI" (what a module exports and
  imports, the browser recipe, the native recipes, library-author guidance),
  pinned by `tools/wasi-interop.mjs` through the real CLI in one run: shape,
  both wasmtime paths, node:wasi, host-called exports with leak checks, the
  extern refusal/round-trip law, and a `rho package` archive that rebuilds
  byte-identically.
- **The website stops linking the markdown sources** — the language overview
  and the changelog become real pages (`spec/`, `changelog/` — the changelog
  rendered from `CHANGELOG.md` at build time so it cannot drift), the README's
  safety contract is ported onto the spec page, and the landing's install card
  teaches the npm flow. A new DOM assertion suite gates nav consistency, 4.5:1
  copy contrast in both schemes, phone-width overflow, and the
  markdown-source link ban.
- **`rho doc [<file>] [--builtins] [--out <file>]`** — renders a file's or a
  project's public API as deterministic markdown, with the declaration's
  `///` comment run as its description; `--builtins` documents the builtin
  types' methods from the same pure-data table the language server's
  completions and hovers read, so documentation and editor agree by
  construction. Every std unit now speaks in `///`.
- **Function overloads** — same-named free functions in one module resolve by
  argument count, then exact parameter types, with unsuffixed numbers,
  collection literals and bare `None` re-inferring per candidate. The members
  mangle only for the wasm `name` section; the boundaries are each a pointed
  diagnostic: generic functions, externs and impl methods never join a set,
  identical signatures are a redefinition, a bare overloaded name refuses to
  pick a member, and `pub` overloads are the documented 0.1.x boundary (the
  export ABI, the `.d.ts` glue and `rho doc` carry one signature per name) —
  overload private helpers instead.
- **The showcase surfaces teach the new spellings** — every std unit, std test
  driver, example and demo program builds its fixed tables with collection
  literals and constructs with the `Array.new()`/`Map.new()`/`Set.new()`/
  `Bytes.new()` sugar (360 call sites); the migration is byte-law-abiding (the
  renames compile to byte-identical modules).
- **The editor speaks the collection syntax** — completing after a builtin
  collection type's dot offers the `.new()` constructors (the shadowing law
  honored), the map-literal and set-literal templates sit beside the type
  names, literal diagnostics keep their spans, and a deferred binding's hover
  says when no initializing assignment precedes the position.
- **Codegen closes the attribution's remaining levers with results
  bit-identical to the goldens** — a new LCG-recognition pass rewrites a
  counting fill loop's wrapping-`i32` recurrence into 4x groups advanced by
  the ring constants; the const-init counter spellings join the induction
  recognizers, so every for loop now strength-reduces and range loops elide
  their bounds checks; and the zip conjunction elides pre-step checks on
  either receiver. Two soundness holes in the strength reduction closed, one
  of them miscompiling on master: a `continue`'s duplicated step used to
  desynchronize the address register, and a hoist site an inner loop claimed
  let an outer register read its pointer word before it existed.
- **The compiler exposes the two queries the editor needs to speak
  exactly** — `CheckResult.flow` answers the definite-assignment state at any
  recorded position of a deferred binding, and `CheckResult.overloads` carries
  each overload set's member signatures in declaration order; hover,
  completion details, and renaming from any member of a set (which moves the
  whole set) consume both.
- **std's checked-arithmetic module is a documented API** — all 22 functions
  of `std/checked.rho` are `pub`, so `rho doc std/checked.rho` lists the
  wrapping/saturating/checked families the module always contained.
- **The examples finally run the standard library** — the first three programs
  that `import` std at all: a transport checksum (base64 + CRC-32 over a
  text-only channel), a pendulum notebook, and a sine tone written as a WAV
  file and read back. The website's examples page gains a standard-library
  group whose cards compile in the browser as multi-file projects.
- **The standard-library showcase grows to honest coverage** — the print
  queue (deque + pqueue with the FIFO tie-break), seeded darts estimating pi
  with seed replay, the club leaderboard (omap + stable sortBy, ties kept in
  roster order), the weather table (RFC 4180 CSV → JSON), and
  examples/projects/odds — a whole rho project whose lottery odds compute
  C(67, 33) exactly over std/bigint's magnitudes.
- **The allocator's small-object footprint drops** — size classes below 256 B
  step by 8 and 16 bytes instead of only powers of two, so a 21-character
  string lands in a 24-byte block instead of a 64-byte one; peak memory for
  the live-string surveys falls 29-34%. It also exposed and fixed a
  latent capacity-word bug: `rho_str_concat_n`'s ASCII-flag accumulator was
  initialized to a bare 1, so every all-scalar interpolation stored `total |
  1` into the capacity word — power-of-two classes masked it; the fine band
  resolves them.
- **The website grows up** — the examples page ships its real English fallback
  text (a guard test fails the build when any translatable element's fallback
  drifts), the guide gains four sections (enums, tuples, several files as one
  program, the test-file convention) each carried by a runnable card, and a
  standalone `chrome.js` adds the theme toggle, the mobile nav drawer, and
  site search (`Ctrl/⌘+K` over a build-time index).
- **Signature help** — typing inside a call's argument list shows the callee's
  signatures with the active parameter highlighted, in the language server,
  the VS Code extension and the playground. Overloads list one entry per
  member with the arity-fitting one first; module-qualified callees and method
  calls resolve too, with the receiver hidden from the parameter slots.
- **Auto-import completions** — an identifier that is not in scope but is pub
  in another project file completes with its qualified spelling, the `import
  "x.rho";` line riding along as an additional text edit (deduplicated
  against files already imported and every in-scope name). A new rank tier
  puts these below locals and file declarations but above keywords.
- **The editor stops re-analyzing on every keystroke** — the VS Code client
  coalesces changes per file under a debounce (`rho.lsp.changeDebounceMs`,
  default 200, flushed before any request), and the server drops a superseded
  analysis instead of publishing it. Incremental text sync was measured
  against this and refused.
- **Rename and references now cross the project** — a reverse-import index
  finds the files that import the open one, so renaming an exported item
  updates its importers through one workspace edit, references lists the
  reverse sites, and workspace symbol search covers indexed files no editor
  has open. Code actions and rename share one workspace-edit application path,
  which now also accepts `documentChanges`.
- **Import document links and folding ranges** — `import "x.rho"` lines are
  document links (manifest dependency paths resolved), and the server reports
  folding ranges for function, struct and impl bodies. The client declares
  snippet support truthfully.
- **`std/image` — PNG and PPM images in pure rho** — `decodePng` reads bit
  depth 8 in gray, gray+alpha, RGB, RGBA and palette, de-filters all five PNG
  filter types, verifies every chunk's CRC-32 and inflates the IDATs through
  `std/inflate`; `encodePng` writes the mirror image with stored-block zlib
  (no compressor in the standard library yet); `readPpm`/`writePpm`
  interoperate with classic tooling. The pixel ops — `toGray`,
  `resizeBilinear`, `crop`, `flipH`, `flipV`, `convolve3x3` — allocate fresh
  and never mutate their argument, and every `ImageErr` variant names the
  failure and carries the byte offset it was found at.
- **Reliability contracts for long-running hosts** — the instance contract is
  pinned per trap class: each trap escapes as exactly a
  `WebAssembly.RuntimeError` with the record's kind and operands filled; the
  record stays pending across clean calls; the trapped call's heap objects
  stay stranded (+1 per object); and the instance is reusable for clean calls
  — reusable, never pristine. A host-driven soak drives 30,000 exported calls
  with allocation churn and ends at zero live objects (`RHO_SOAK_LONG=1`
  scales it to 2,000,000); a seeded boundary fuzzer hammers every export
  through the glue — malformed input always raises exactly a `TypeError`
  naming the first malformed parameter, never a wasm trap. The README gains a
  "Safety, stated precisely" section separating the tested guarantees from the
  honest edges.
- **`char` crosses the export boundary, and buffers can cross as zero-copy
  views** — a `char` parameter or result rides the wasm i32 its Unicode
  scalar value occupies and reads back by its own name in the `rho_abi`
  section, mapping to its code point number by default, with a per-export
  configuration mapping it to a one-character string instead (a string
  parameter must hold exactly one code point; a result outside the scalar
  range reads as U+FFFD).
- **The web glue's buffers gain a per-value view mode** — configured per
  export in the manifest's new `[web]` section (`[web.views]`, with `true`
  taking every buffer value or a table naming `arg0`, `result`; `[web.chars]`
  spelling `export = "string"`). A view-mode buffer result is not copied out
  and not freed: it comes back as a real typed array over the result object's
  payload region in module memory, and the host releases the object with the
  glue's new `release(view)` — never calling it leaks, a copy or a double
  release is a `TypeError`. A view is valid until a call that may grow memory
  (a growth detaches it). A view-mode buffer parameter allocates in module
  memory exactly once and the module owns it from the call on.
- **The boundary's validation table widens to the full stated rule set** — a
  `char` argument must be a Unicode scalar value, an `Array[byte]` argument is
  bounded in elements, and a `Uint8Array` over a detached `ArrayBuffer` is
  refused up front with a `TypeError` naming the parameter.
- **The shipped rich-boundary bug the view mode surfaced is fixed** —
  `rho_abi_alloc(len, 3)` sized an `Array[byte]` parameter's data buffer in
  bytes while the module's own array law reads elements at the 4-byte slot
  stride — every element access past the second walked past the buffer. The
  allocator now follows the kind's own shape, and the glue scatters a
  parameter's bytes into the slots and gathers a result's bytes out of them,
  so an `Array[byte]` kernel crosses real bytes both ways.
- **The playground calls exports** — after a successful compile, the exports
  panel lists every exported `pub fn` with exact signature, one input per
  scalar parameter, and a Run button that calls it in the run worker under the
  same time limit as a program. Each call instantiates a fresh module from the
  same bytes (reuse after a trap would be unsound), so repeating a call gives
  the same answer; results render in JavaScript terms, and a trap prints the
  same located message the program path does. The panel's decisions live in
  `@play-rho/playground`, beside a wasm section reader and a `.wasm` download
  helper.
- **Unicode escapes in string and character literals** — `\uXXXX` (exactly
  four hex digits, BMP) and `\u{...}` (one to six hex digits, full range). The
  escape must name a Unicode scalar value: a surrogate half and anything above
  U+10FFFF is a compile error with a span covering the escape, next to the
  malformed shapes. Both forms work in interpolations and in character
  literals.
- **Strings convert to and from bytes** — `string.from_bytes(b)` decodes a
  `Bytes` buffer as UTF-8 and answers `Option[string]` (None unless
  well-formed RFC 3629); `string.from_bytes_lossy(b)` always builds a
  string, replacing with U+FFFD one time per MAXIMAL ill-formed subsequence
  (the WHATWG / Unicode recommended practice); and `s.intoBytes()` moves the
  string's bytes into a fresh `Bytes` of the exact length and consumes the
  string. All three consume their input.
- **The cast table is complete** — `byte as f32` and `byte as f64` are
  defined, riding the unsigned wasm conversions, so byte 255 lands on 255.0 —
  never -1.0, which the signed conversion would have produced. The numeric
  cast matrix is now total over i32/i64/f32/f64/byte.
- **Float values gain the four classification methods** — `isNaN`,
  `isInfinite`, `is_finite` and `is_normal`, answering bool per the IEEE
  categories: `isNaN` is `f != f`, the infinities are NOT normal (matching
  Rust's `is_normal`).
- **i32 and i64 gain the five checked arithmetic methods** —
  `checked_add(y)`, `checked_sub(y)`, `checked_mul(y)`, `checked_div(y)`,
  `checked_rem(y)` — each answering `Option[T]`: Some of the mathematical
  result when it fits, None on overflow. The boundary laws at the exact
  corners: MIN * -1 is THE multiplication overflow in both widths; division
  answers None for a zero divisor AND for MIN / -1; remainder answers None
  only for a zero divisor — MIN % -1 is defined here as 0, exactly what the
  wasm `rem_s` instruction answers.
- **Bounds-checked element access with source locations** — every
  `array.get`, `array.set`, `bytes.get` and `array.pop` compares the index
  against the length unsigned and branches to a cold trap path that writes a
  trap record (kind, index, length, source offset, source name) then traps;
  no imports are involved, so the record survives on every engine.
  `rho run` catches the resulting RuntimeError and prints
  `error: index 12 out of bounds (length 3) at demo.rho:6:10`;
  `getUnchecked`/`setUnchecked` opt out explicitly, and a new exclusion pass
  renames provably-in-bounds sites to the unchecked helpers (for loops,
  snapshot lengths) — but only when the body can provably neither capture the
  receiver nor call anything that might mutate it.
- **Interval-based bounds-check elimination below the counting proof** —
  loops the counting shape rejects go through a sound interval analysis over
  the loop's integer state: symbolic linear forms, induction recognition,
  receiver lengths from snapshots or build loops, and a rename gate demanding
  exact algebra — the whole loop refused on any capture, allocation, field
  store or user call. fir renames its two hot sites, luma all four; the pass
  also hardened the counting proof's own aliasing: a foreign call between
  build and read really kills the build law (it silently elided before).
- **Every runtime failure carries a rho location** — kind 3, integer division
  fault (divisor 0 and the MIN / -1 overflow, the operands and the division
  site in the record); kind 4, call-depth overflow (default limit 5000;
  `depth-limit = 0` in rho.toml turns the check off; reset on entry by `main`
  and every export, so a trapped run cannot poison re-entry); kind 5,
  assertion failure — `assert(cond, msg)`, `debug_assert(cond, msg)` (compiled
  in only under EmitOptions.debug) and `unreachable(msg)` fill the record's
  message words (non-literal messages are rejected). The CLI prints each from
  exported memory; under `rho run --wasmtime` a trapping program prints
  wasmtime's own crash report (documented difference).
- **Floats are first-class at the instruction level** — f64 and f32 gain the
  thirteen single-wasm-instruction methods — `sqrt`, `abs`, `floor`, `ceil`,
  `trunc`, `nearest` (ties-to-even), `min`, `max`, `copysign` — with the wasm
  laws pinned bit-exact (`min`/`max` propagate NaN and order zeros by sign).
  Bit reinterps cross the float/integer boundary with no bits touched:
  `x.toBits()` and the `f64_from_bits`/`f32_from_bits` builtins round-trip
  exactly. Integer division and remainder by a constant lower to
  multiply-high + shift; divisor 0 keeps the trapping div, and the i32
  MIN / -1 trap is preserved.
- **Match exhaustiveness is joint across arms' nested patterns** — a variant
  is covered when some unguarded arm targets it and every payload column is
  jointly covered, so two arms with complementary `Inner` payloads beside
  `Outer.Z` are exhaustive together (the per-arm test used to demand one
  pattern cover the whole type). Struct-scrutinee matches use the same
  machinery. Guards, ranges and float literals never contribute, and a
  recursion budget answers "not proven" on adversarial shapes.
- **Host-callable modules** — a root-module `pub fn` compiles to a wasm export
  under its own name, its signature checked at compile time, and exported
  functions root the dead-code walk next to `main`. Build-time EmitOptions
  shape the module: out-of-memory reporting through the kind-2 trap record by
  default or through the opt-in `rho.oom` hook, and initial/maximum pages and
  a fixed-size mode. The unconditional `rho.oom` import is retired: a module
  that neither prints nor reads imports nothing. Every module carries the
  standard `name` custom section and rho's `rho_abi` section.
- **Extern declarations: host functions a module imports** —
  `extern "env" fn now() -> f64;` declares one; the checker validates it
  against the boundary scalar set; `pub extern` is a pointed error and a
  generic extern is rejected. The emitter appends one import entry per
  reachable extern — an uncalled extern contributes no import, so a module
  whose only extern is dead still loads with an empty import object.
  `instantiateRho`/`wasiImports` accept a HostImports object merged ahead of
  the built-in shims; the multi-file flattener renames an imported module's
  externs instead of dropping them; and `rho run`/`rho test` on an extern
  program fail with a clean message naming the missing (module, field) pair.
- **The ABI version gets its consumer** — `instantiateRho` reads the
  `rho_abi` section and refuses a different version with `RhoAbiMismatch`
  naming both versions, before instantiation; a module without the section
  still loads, and `readRhoAbiVersion` is exported for the glue.
- **Build options through rho.toml and flags** — rho.toml gains an optional
  `[build]` table (`oom`, `initial-pages`, `max-pages`, `fixed-memory`,
  `module-name`), and the same options exist as flags on
  build/run/test/package, each overriding the manifest; an effective maximum
  below the initial size is rejected up front. An oom-hook module refuses to
  run under `--wasmtime` before compiling.
- **`rho run` reads stdin lazily and writes stdout byte-exact** — a
  pull-based reader serves fd_read chunks on demand, so a producer that keeps
  the pipe open no longer blocks a program that reads one line and exits; a
  byte-mode WASI shim sends fd_write bytes raw, so invalid UTF-8 and binary
  output are no longer corrupted into U+FFFD; and `rho build`/`rho check`
  accept `--diagnostics json` (a stable JSON array on stdout, human
  diagnostics on stderr).
- **The standard library begins: five importable units written in rho** —
  `sort` (stable merge sort, lower/upper bound, dedup, reverse, fill, copy),
  `text` (split/join/trim/replace/search, padding, ASCII case mapping), `hash`
  (FNV-1a 32/64, CRC-32), `parse` (i32/i64 radix 10/16 with exact error
  positions; f64 parsing bit-exact against the host), `math` (sqrt/exp/ln/
  log/pow/trig with range reduction, the inverse trig family bit-exact).
  Importing a unit without calling it adds under 200 bytes to the module.
- **Eight more std units, 73 public functions** — `bytesio` (typed endian
  reads/writes over `Bytes` with a caller-carried cursor), `bits` (MSB- and
  LSB-first bit readers/writers), `deque`, `pqueue` (binary min-heap; equal
  keys' order documented as unspecified), `bitset`, `fmt` (width, precision,
  alignment, sign, radix — f64 fixed output bit-for-bit against Node
  `toFixed`), and `base64`/`hex` (RFC 4648 vectors, strict decoding pinning
  the position of every rejection). Struct methods cannot mutate `self` in
  rho 0.1, so cursor-like APIs carry the position explicitly — the pattern is
  documented in the unit headers.
- **`json`, `csv` and `ini` become standard-library units** — the three demo
  engines move to `std/` with API drivers calling every public function; the
  demo programs shrink to CLI shells over the units.
- **std grows text comparison and validation, two hashes, random numbers, and
  bigint** — `text` gains `compare` (code-point order — correctly ranks
  astral-plane points above U+E000 that UTF-16 comparison mis-orders) and
  `isValidUtf8` (RFC 3629 complete); `hash` gains Adler-32 and canonical
  XXH64; `random` is a new unit (xoshiro256** seeded by splitmix64, an exact
  53-bit [0,1) float, Lemire's unbiased bounded integer); `bigint` is
  extracted from std/fmt's private 30-bit-limb engine. Every std unit ends
  its header with a `// version:` line, enforced by a test.
- **Incremental UTF-8, CRC-64, SipHash-2-4, and an ordered map** — `text`
  gains the `Utf8Feed` state machine for stream-shaped inputs (pushes
  accumulate complete code points, the first RFC 3629 violation is an error
  positioned at the offending sequence's first byte); `hash` gains CRC-64
  (ECMA-182) and plain SipHash-2-4 (pinned against the official reference
  vectors); `omap` is a new unit: an ordered map with O(log n) lookups,
  upsert-replaces-in-place, snapshots on insert-of-new and remove, ordered by
  a strict-weak-ordering closure the map stores at construction.
- **std gains compression, audio, time and property testing** — `inflate`
  (full DEFLATE decompression with strict zlib and gzip wrappers; stored-block
  compressors give the round trips, documented as size-competitive-only);
  `wav` (strict PCM read and canonical write, 8/16/24/32-bit, 1..8 channels,
  i32-normalized samples exact both ways); `time` (`Duration` with checked and
  saturating arithmetic, civil date/time conversion exact for all i64 days,
  strict RFC 3339 both directions); `props` (seeded generators with shrinking
  and a check runner that reports the first failing case shrunk to a minimal
  one). `text` (1.0.0 → 1.1.0) gains UTF-16 code units out and strict UTF-16
  back, and Latin-1 both ways with out-of-range code points an error at their
  char index — never silent corruption.
- **Reliability and contract tests for the callable-module surface** —
  nineteen tests pin the production contracts: a module that needs no host
  imports nothing and instantiates with an empty import object; two instances
  of one module keep per-instance heaps and globals; ~250 scalar export calls
  match JS mirrors bit-for-bit; six out-of-bounds calls throw exactly a
  RuntimeError with a kind-1 record the test reads back; a 200k-iteration
  heap-churn soak keeps memory at one page; and three builds compile
  byte-identically twice.
- **The module-surface contract runs in Chrome** — a browser-contract suite
  drives headless Chrome: 60 boundary export calls across every boundary
  scalar return the exact JS-mirror value (floats cross as IEEE-754 bit
  patterns so NaN, -0.0 and subnormals stay exact), an out-of-bounds call
  throws exactly a RuntimeError whose kind-1 trap record deep-equals the
  record the Node engine writes for the same bytes, and two instances in one
  page keep independent heaps. Firefox and Safari are out of scope of this
  harness, and the file says so.
- **The export-limit diagnostics' contracts are pinned** — all five
  export-restriction diagnostics hold message, code and span, plus both
  closure-move assign errors and the check-order law; two OOM-adjacent
  reliability contracts (an OOM abort inside a NON-main exported call leaves a
  kind-2 record readable after the trap; synchronous instantiation with an
  empty import object — the AudioWorklet path — works); checker diagnostic
  spans are held to the offending token by seven representative pins; and LSP
  positions are pinned as UTF-16 code-unit offsets.
- **A performance lab with a locked baseline** — four kernels (mandel, fir,
  luma, fnv) implemented three times with the same algorithm (rho, Rust to
  wasm32-unknown-unknown, JavaScript) with exact checksums agreeing bit for
  bit; `lab/run.mjs` measures best-of-5 on V8 and wasmtime and records
  compile/instantiate/first-call startup, module bytes and memory growth into
  `lab/results/baseline.json`; `tools/lab.test.mjs` re-runs the small kernels
  and guards module sizes at baseline x 1.25.
- **The fuzz harness generates the whole language, and the formatter oracle
  runs the program** — the grammar generator covers every surface it never
  produced (payload enums with all arm kinds, generics, weak, Bytes loop laws,
  closures capturing heap values, cast laws, `?` chains, externs with
  deterministic hosts); the formatter oracle compiles and runs the formatted
  text and must match the original's stdout, return value and live-object
  count.
- **The claimcheck probe suite grows with the surfaces it guards** — a TRAP
  expectation mode, an out-of-bounds sentinel, inlining probes, and an
  EXTERN-RUN mode running programs against real JS host imports.
- **The editors present floats and decode runtime failures** — after-dot
  completion on f64/f32 receivers lists the thirteen methods and `toBits`;
  hovering a float method or `from_bits` call shows the exact signature; and
  the playground and site decode the trap record instead of printing the
  engine's raw `unreachable` — the out-of-bounds index and length with the
  failing site resolved to line:col, the refused allocation size, the division
  fault's divisor, the depth limit, and assertion failures with their message.
- **`examples/25-word-frequency.rho` joins the showcase** — a real program
  walking a text, counting words into a `Map` through `Option` matching, and
  insertion-sorting a struct array through a `Cmp` impl. The site's Chinese
  copy gets three fluency fixes from a native read.
- **`std/test` joins the library as the recording test suite** — a `Suite`
  value threaded through the checks, each check appending its failure line to
  the suite's shared array, so one program run counts every failure instead of
  trapping at the first. Every check kind's failure message is pinned
  character-for-character; `eqF64` spells the IEEE equality law (`==` plus
  both-NaN); and `ulpDiff64`/`approxF64` give the sign-magnitude ulp metric
  with `absTol` as the documented near-zero escape. The suite ends in
  `exitCode(s)` so `main`'s result is the process exit status.
- **`std/fmt` gains the exponent float form** — `f64Exp` prints `d.ddde±X`
  bit-for-bit Node's `Number.prototype.toExponential` across the whole double
  range: the decimal exponent computed EXACTLY by bignum comparisons, the
  digits with the fixed form's away-from-zero ties, a rounding carry moving
  the exponent up, Node's exponent spelling, and the fixed form's sign law.
- **`std/sort` gains the two collection workhorses** — `retain(a, keep)`
  compacts in place (stable, exactly like `sortBy`; a copied array value
  shares the compaction under the documented collection-aliasing law),
  `concat(a, b)` appends into a NEW array with both inputs untouched, and
  `slice(a, start, end)` copies a clamped sub-range. The unit version bumps
  to 1.1.0 (fmt joins it).
- **The std side of the module×WASI story is pinned at every leg** — one
  program importing `std/json` runs the same bytes four ways (both wasmtime
  paths, node:wasi, the browser shim) with the same stdout and exit status;
  the honest refusal is pinned (a `--oom-hook` build cannot load under plain
  wasmtime, naming `rho.oom`); and the vite plugin's `stdRoot` modes are
  pinned on the dev-server path too.
- **One command, one data path for the benchmark numbers** — `pnpm bench`
  writes `lab/results/baseline.json`, keeps a dated copy, and refreshes the
  prebuilt Rust module; the site build validates the committed file against
  the lab's kernel registry (a stale baseline fails the build) and renders
  it; the landing page's lab table is generated from it (the hand-edited rows
  and hand-written dates are gone), and a new `/bench` page renders the whole
  record with every number carrying its measured-at date.
- **the error-pipeline sugars: variants as functions, `?` with From
  conversion, light closures** — a single-payload enum variant spelled where
  the fn type `(P) -> Enum` is expected IS the constructor (multi-payload
  variants refuse with the pointed E0205 voice); `impl From[E] for F { fn
  from(e: E) -> F { ... } }` is consulted at every `expr?` whose operand's
  error type differs from the enclosing function's — the lowerer inserts
  exactly one `from` call on the early-return path (the impl header's own law
  is the new E0219 family; `trait From` is reserved); and light closures
  `fn(a, b) => expr` take their parameter types and return type from the
  expected fn type, refusing without one with the honest wall (E0207; arity
  mismatches E0208).
- **`showcase/imgkit` — a layered vector-design program, the second
  showcase** — ~3,300 lines of rho across seven modules: a declarative scene
  DSL (every refusal a positioned `SceneErr` — short reason, 1-based line,
  character offset), a shape/layer document model over std/geom's Mat2d, the
  compositor rasterizing each shape through std/geom's own fill machinery and
  blending source-over through the exact integer alpha model, linear
  gradients, and an SVG twin emitter whose `d` strings parse back through
  std/svg's own parser to the exact device points the painter rasterized —
  byte-identical cross-render. THE LAW the kit is named for: same scene →
  same PNG bytes (the whole pipeline reads no clocks and walks no maps),
  pinned live by the render-twice-encode-twice replay. The landing page
  embeds the four designs as data URIs at build time (an unexpanded marker
  fails the build).
- **the mathpaper typesetter's std-ergonomics gaps become real std
  surface** — the two gaps it hit (char-typed text predicates, fixed-decimal
  emitters) are the std work that follows.
- **std/text's character predicates take `char`** (text 1.4.0 → 1.5.0,
  breaking — the signature change rides the minor under the 0.x law, nothing
  is published yet) — `isAsciiDigit`, `isAsciiHex` and `isAsciiWhitespace`
  now accept the character itself, where they took `i32` code points;
  `isAsciiAlpha` joins them. Byte-level scanners convert their peeked byte at
  the interpretation point with `c as byte as char`: EOF spelled -1 rides the
  low 8 bits onto U+00FF, a non-member of every accepted set, so every
  documented answer survives the conversion.
- **std/fmt.fixed(v, decimals)** (fmt 1.1.0 → 1.2.0, additive) — exactly
  `decimals` digits after the point, ties away from zero, bit-for-bit toFixed,
  with the one law the fixed path deliberately lacks — THE SNAP: a value whose
  ROUNDED magnitude is zero loses its minus, so -0.001 at 2 decimals is
  "0.00", never "-0.00". No Spec rides along; `fmt.f64` itself is untouched
  (its "-0.00" spelling IS toFixed's).
- **field punning in struct literals** — `P { x, y }` is a language form: a
  bare identifier field means `field: field`, the field name bound to the
  in-scope value of the same name. The pun desugars to the longhand at the
  name's own span — no new ownership semantics — and the one diagnostic
  extension is the bare identifier that is NEITHER a field of the struct NOR
  a binding in scope (one pointed error instead of the longhand pair). The
  written form is preserved (punned prints punned, longhand does not
  normalize); struct patterns keep their own shorthand.
- **collection ergonomics: builtin Array equality, the eight
  Array methods, and std/arrays + std/iter** — builtin structural equality
  (`==`/`!=`) now answers for `Array[T]`, `[T; N]` and `Bytes` under the
  tuple comparison's own element law (unequal lengths false; strings by
  content, Bytes bytewise, nested arrays and tuples recursively; a
  struct/enum element refuses at compile time with the tuple wording). The
  Array method surface gains `insert(at, v)`, `removeAt(at)` -> T,
  `contains(v)`/`indexOf(v)`, `first()`/`last()` -> Option[T], `clear()`, and
  `truncate(n)` (clamped, never traps). The std side: std/arrays 1.0.0
  (concat/slice/copyOf moved out of std/sort 1.2.0 → 1.3.0 with the three
  `sort.` spellings kept as delegating aliases, plus `repeat`, `range` with
  THE STEP LAW pinned — step 0 answers empty, end exclusive — and
  `joinChars`), and std/iter 1.0.0 (the eager combinators over Array[T]:
  map/filter/fold, the three concrete sums, maxBy/minBy with the
  first-of-equal law, take/drop clamping, reverse, forEach; NO lazy iterators
  — the unit header states the alloc-per-combinator law itself).
- **`rho: Check Project` and `rho: Format Project` — the two task-type
  subcommands that had no command entry point** — the `rho` task type always
  accepted `check` and `fmt` alongside `build`/`test`/`run`, but the command
  palette only offered three of the five: the entry points now mirror the
  CLI one-to-one, each running the best matching task in the folder the
  focused document belongs to (project-wide where a manifest is reachable,
  the focused file otherwise — `check` and `build` take a file, `fmt`
  searches the folder the way `rho test` does when nothing is focused). The
  status bar's toolchain menu carries the two new items beside the old
  three, and a `rho: Troubleshoot Toolchain` command reports the CLI probe
  directly — the healthy version, or the failure with the install command
  and the `rho.cli.path` setting as the fixes (the same dialog the status
  bar's warning state offers, now reachable from the palette). Behind the
  five task commands sits a shared cached probe (`rho.cli.path` keyed, a
  healthy answer reused for the status bar's 10-minute interval, a failed
  one for 5 seconds), so a command click answers from the picture the
  status bar already has and a burst of clicks cannot start a probe storm.
  Pins: the extension suite checks the registered command set against the
  manifest both ways and the manifest test pins the category/title spelling,
  `test/tasks.test.mjs` drives the two new commands and the gate over real
  folders and a real missing binary, and `test/toolchain.test.mjs` pins the
  cache against traced wrapper scripts.
- **`83-word-census.rho` — a word census over the lazy view** — the
  text-analysis pipeline the lazy combinators were built for: one eager
  token array (maximal ASCII-letter runs), then one fused
  `.filter(...)`/`lazyMap(...)` chain per question — the words, the letters
  they spend, the rare-word share, `first()` at the page's twelve-letter
  lead, `take(3).join(" ")` over a prefix scan — so the filter that drops
  most of the page never materializes what it drops and no intermediate
  array exists anywhere. The pin in `tests/examples/functions.test.rho`
  holds the printed census line for line and the view's own law on a side
  corpus (`take` bounds the filter's survivors, `count` answers without a
  collect).
- **`84-load-report.rho` — paging and windows over borrowed views** — a
  50-hour demand curve read many ways and copied never: one root view
  (`data[0..n]`), fixed-size pages re-sliced from it (the last one runs
  short, the empty range reads as a view of nothing), each page through a
  `Slice[f64]` parameter that borrows, and the best six-hour window found
  as one walk of re-slices — no window array ever built. The pin in
  `tests/examples/structs.test.rho` holds all seven page lines, the best
  window, and the no-copy law (the borrowed mean equals the hand walk over
  the same slots).
- **`85-route-ledger.rho` — the counting read in one call** — a service's
  request log summarized through `Map.getOr`: the hits and millisecond
  tables grow by the counting idiom (`hits.set(route, hits.getOr(route, 0)
  + 1)`), and the error table stays deliberately sparse, so the report's
  per-route error read is the fallback doing real work — a clean route
  answers 0 with no presence test. The report sorts the key set once (the
  builtin Map's pair walk promises no order) and reads every column through
  `getOr`; the pin in `tests/examples/collections.test.rho` holds the
  aligned table, the worst-average walk, and the eager-fallback law from
  both sides (a hit discards the fallback's value, a miss answers it, the
  argument ran on both reads).
- **`examples/projects/binstore` — a record store as views over one
  buffer** — the multi-module showcase for the byte-buffer surface: the
  vendor dependency `binlib` exposes a fixed-width record store (id u32,
  quantity u16, weight u16, all big-endian) over one `Bytes` buffer, and
  the consumer cuts the record views at the call site (`all[r*8..r*8+8]`)
  while the decoders read them borrowed — the shape E0216 forces, a
  returned view would dangle, so the decoders take the view. The project's
  own suite pins the exact bytes on the wire, both weight walks (the
  library's whole-buffer walk and the report's per-record views land on
  the same total), both lookup sides, and the rendered report line for
  line. All four join the site gallery with bilingual titles; the project
  rides the playground's examples tree.
- **the release policy — how a release is called, and what 0.1.0
  stabilizes** — spec/versions.md gains the publication and stability
  halves of the versioning law. Prereleases publish to npm under the
  `alpha` dist-tag as `0.1.0-alpha.N`, with `latest` reserved for 0.1.0
  (the Release workflow now derives the dist-tag from the version it
  publishes: a version carrying a prerelease identifier goes out with
  `--tag alpha`, a plain version keeps the default `latest`). The freeze
  criterion is stated and computed — no breaking entry under the
  changelog's new `### Breaking` heading for 14 consecutive days (read
  from the section's own git history; a breaking entry sitting in
  `[Unreleased]` is red on sight), the syntax index green, and
  `node tools/release-gate.mjs` green — with the first two legs run by
  the new `freeze` gate (`tools/freeze-check.mjs`), added to
  docs/release-gates.md's gate table and the runner in lockstep. The 0.1.0
  stability statement fixes what the first published line binds: the
  reference's syntax frozen under the 0.x rules (`0.x.0` may break,
  `0.x.y` may not), the std units riding their own `// version:` lines.
  After 0.1.0 a breaking change is a minor bump with a migration note,
  and language editions are the long-term mechanism once a second break
  is needed. spec/zh/versions.md carries the Chinese twin of the full
  document.

### Changed

- **iteration without snapshots: strings decode in place, Map and Set
  carry the fail-fast modification counter — the most common loops
  allocate nothing before they start** — `for c in s` no longer
  materializes an `Array[char]` of the whole string: one cursor rides the
  byte offsets and each iteration decodes ONE scalar through the new
  `rho_str_decode_at` under the same law `chars()` applies (a byte that
  cannot join a well-formed UTF-8 sequence yields one U+FFFD and consumes
  exactly one byte; `for i, c in s` still binds the character ordinal, so
  every existing pin keeps its numbers). `for x in set` and `for (k, v) in
  m` walk the table's own slots — the new `rho_ht_live`/`rho_ht_key`/
  `rho_ht_val` per-slot walkers (with `8`/`8f` and borrowed `_b` twins)
  read cap, the modification counter and each slot straight from the
  object, and the flat `(k, v)` pattern binds key and value directly, so a
  string loop, a Set loop and a flat Map loop allocate NOTHING (the
  compiler suite's new IR-scan pins count zero `allocStruct`/`rho_alloc`
  in the loop functions, and the `iter/*` claimcheck probes pin the call
  sites: no snapshot helper, no pair builder, one borrowed-walker site per
  shape). The whole-pair `for kv in m` form binds a heap tuple, so each
  iteration allocates exactly the one pair the binding owns — still no
  entry-sized snapshot up front (the old `rho_map_pairs` snapshot pass and
  its six width variants are deleted). THE WHY: the old loops paid O(n)
  before they started against the pay-for-what-you-use rule. THE BREAKING
  CHANGE: the old "mutate freely inside the loop" semantics is replaced by
  the Java rule — Map and Set objects grow a modification-counter word
  (the layout moves 32 -> 36 bytes) bumped by every counted mutation (a
  `set`, an overwrite included, an `add` of a NEW element, a removal of a
  PRESENT key; a no-op add, an absent remove and every read bump nothing),
  a loop records the generation at entry and its per-iteration check
  compares before any slot read, trapping with the new kind-11 record
  (`map changed during iteration`, the message pinned in the pool words;
  `index`/`length` carry the recorded generation and the counter read;
  `offset` names the loop — the check that discovered the change, the same
  where-the-check-ran law every other record kind follows; a mutation
  before `break` leaves no check to fail). Iteration order stays the slot
  order, deterministic within a toolchain version — the old snapshots
  walked the same order, so every order pin holds unchanged. The law is
  stated in the overview's iteration bullets and Map/Set sections (en +
  zh twins), the drift harness reads the new keywords, the compiler suite
  pins the trap records (both generations, the loop's site, the message
  bytes, a mutation inside a called function still reporting at the loop,
  and clean re-entry after a trap), and the registry trades the two
  snapshot-behavior probes for the trap records (`formap/mutation-trap`,
  `formap/removal-trap`, `formap/kv-mutation-trap`,
  `formap/callee-mutation-trap`, `formap/mutation-trap-reentry`,
  `evalorder/set-mutation-trap`) plus the clean-law probes
  (`formap/other-map-writes`, `formap/noop-shapes-clean`,
  `formap/drain-via-keys-array`).
- **the one mutability law: every write through a binding requires a mutable
  root** — `let xs = Array.new(); xs.push(1)` and `let m = Map.new();
  m.set(k, v)` compiled while `c.bump()` on a `let c` was refused (E0218),
  so "immutable by default" was true for fields and false for collections,
  the split invisible until a reader compared the two. Mutability is now a
  property of the binding, everywhere: a builtin mutator (`push`, `pop`,
  `set`, `setUnchecked`, `insert`, `removeAt`, `clear`, `truncate` on an
  `Array`; `push`/`set`/`setUnchecked` on `Bytes`; `set`/`remove` on a
  `Map`; `add`/`remove` on a `Set`; `setUnchecked` on a `Slice`; the SIMD
  window stores), an index write (`a[i] = v` and its compound forms, over
  arrays, `Bytes`, fixed arrays and slices), and a `mut self` call — each
  refuses with E0218 on a `let` root, reusing the mut-self voice with the
  offending method named (`receiver of a mut call must be a mutable place:
  'xs' is immutable, and 'push' writes through the caller's object —
  change its declaration to 'let mut xs'`), and a write into a fresh
  temporary the value would die in (`Array.new().push(v)`) refuses the
  same way. Readers stay free on `let`: `get`, `len`, `has`, `keys()`,
  `values()`, `getOr`, `contains`, `indexOf`, `first`/`last`, the
  `*Unchecked` reads, re-slicing, and iteration — `for (k, v) in m`
  snapshots the table at loop entry, so iterating a `let` map is a read. A
  parameter is a binding like any other: one the body writes through is
  declared `mut xs: Array[T]` (closures take `fn(mut m: Map[K, V]) ->
  ...`), and a loop header may spell `for mut x` (or `for mut (k, v)`) to
  make the element bindings writable — the optional index binding of
  `for i, v in` stays an immutable counter either way. The caller owes
  nothing: a `let` binding handed to a `mut` parameter compiles, because
  arrays are references and the parameter's `mut` is exactly the
  declaration that the callee's writes ride. Field writes already refused
  a `let` root; the mutators and index writes joined them, and the
  migration flipped every declaration the mutators reach across std, the
  examples, the tests and the showcases (a mechanical rewrite each refusal
  names — the planned `rho lint --fix` will mechanize it for user code).
  The overview states the law once (§2 "The one mutability law", en + zh
  twins); the errors page's E0218 entry covers the whole family; the
  syntax index gains `tests/syntax/mutability.rho` (compiled, run,
  leak-checked); the compiler suite pins every mutator family on `let`
  versus `let mut`, the reader freedoms, the parameter and `for mut`
  forms, the shadow-rebind scoping and the formatter round-trip
  (`mutability-law.test.ts`); and seven claimcheck probes
  (`mut/push-let-refused` through `mut/for-mut-and-readers-let-ok`) hold
  the law through the real pipeline.
- **`pub` has one meaning on every kind of item, in every file** — the
  false refusal is gone. `pub` marks an item as its module's surface —
  visible to importers, listed by `rho doc` — and is accepted on a struct,
  an enum, a trait and a constant in every file; the old checker refused it
  on those kinds in a root file with "'pub' on a struct is not supported
  yet", a message that was wrong twice over (imported items were already
  all visible, and `rho doc` already listed the pub surface). In the root
  file of a program or library build, `pub fn` additionally exports to the
  host — that law is unchanged, and `rho build --lib` still roots exactly
  the root file's `pub fn`s. The rule is stated once in the overview's
  Modules section (§7, en + zh twins); `rho doc` gains the pub-constant
  listing (`## Constants`, the `pub const NAME: T` contract line) so every
  pub kind renders; a std unit checked as a root file (`rho check
  std/bits.rho`, the unit's pub fns taking the export roles) now checks
  clean. The claimcheck registry pins the new behavior (`modsurf/
  pub-surface-import` — a non-root file's pub struct, enum, trait and const
  all usable through the import, leak-free — and `pub/root-surface-kinds` —
  the same kinds accepted in the root file itself).
- **the error convention, stated and applied: one `XxxErr` per unit,
  `From` bridges at the crossings, `Show` for the report** —
  spec/style.md's Errors section grows from two bullets to the full law
  (en + zh): the error type is a pub, matchable enum named `<Thing>Err`
  traveling as `Result[T, ThingErr]`, its variants positioned (the
  reason and where it sits ride together); a unit that calls another
  unit bridges the crossing once with `impl From[E] for F` and every
  call site writes the call and a `?` — no per-site `mapErr` ladder;
  `Result[_, string]` is for `main` and the examples only; and a failure
  line rides the compiler-synthesized Show — `error:
  Font(Truncated("…")) at example.rho:29:9`, the variant's name, its
  payloads and the position. Applied to the units that still spelled
  crossings by hand: std/svg declares `From[geom.GeomErr] for SvgErr`
  once and its five geometry crossings read as plain calls; std/design
  bridges `GeomErr` into `DesignErr.GeomErr` the same way (four sites);
  std/image's IDAT inflate and std/audio's dsp crossings lose their
  hand-rolled wrapper helpers for the bridges (`From[InflateErr] for
  ImageErr`, `From[dsp.DspErr] for AudioErr` — the one dsp rejection a
  spectrum call can hit is the size law, answered as `BadParams`);
  every refusal is byte-identical to what the wrappers wrote, and the
  design and svg drivers gain the bridged-refusal probes (a non-finite
  coordinate refusing inside std/geom, landing as the wrapped variant,
  matched by name), with `err/from-bridge-std` joining the claimcheck
  registry for the two-`?`-deep shape. std/tex's `TexErr` goes pub so a caller can match
  the unit's own error type — the last std error type a caller could
  not name. The std/font and std/tex doc fences now teach the
  convention with runnable two- and three-unit chains (a small local
  enum, a `From` bridge apiece, bare `?` crossings, no `mapErr`), and
  tests/language/error-from.test.rho pins the language shape: the
  bridged `?` returning early, the inner variant matched through both
  lifts, and the Show text pinned character-exactly.
- **the JS glue accepts safe integers for `i64`** — an `i64` parameter
  (scalar, `Array[i64]` element, or an i64 slot inside a composite) takes a
  `bigint` or a `number` for which `Number.isSafeInteger` holds, converted
  with `BigInt(v)`; anything else keeps the `TypeError` naming the
  parameter, worded "an i64 (bigint, or a safe integer number)". Results
  stay `bigint` — exactness above 2^53 is the documented law, and
  `Number(bigint)` remains the caller's choice. The generated `.d.ts`
  spells `bigint | number` on i64 parameters and `bigint` on results (the
  raw `rho build --dts` flavor keeps the engine's `bigint` row both ways);
  the interop page's live demo accepts the number spelling in the same
  law. Pinned by the i64 law test in `packages/cli/test/web.test.mjs`,
  the Array[i64] and composite crossings, the boundary fuzzer's updated
  mirror, and the strict-tsc legs in `packages/cli/test/lib-build.test.mjs`.
- **BREAKING: `\xNN` in a string literal is ASCII only (00–7F)** — Rust's
  rule, closing the conflation where a byte spelling silently meant a code
  point: today's `"\xFF"` is `ÿ`, a two-byte string that reads as a byte.
  Now the spelling is refused with E0005 and the pointed fix names both
  legal spellings — `"\u00FF"` for the scalar, the new bytes literal
  `b"\xFF"` for the raw byte. Character literals keep `\xNN` as the scalar
  with that code point (a single `char` has no bytes/text ambiguity), and
  every `\xNN` at or below `\x7F` keeps working. The tree's own sources
  needed no migration — the only `\xNN` escapes in std, examples and tests
  were already ASCII.
- **`assert(cond, msg)` (and `debug_assert`, `unreachable`) take an
  interpolated message** — the message people want is
  `assert(x < n, "${x} >= ${n}")`, and now it compiles: the static parts go
  to the string pool exactly as a plain literal's do, and the interpolated
  values are formatted at trap time into the message bytes the trap record
  points at, so the host prints the formatted text through the same
  msgPtr/msgLen pair as before — `assertion failed: 10 >= 5` — with no host
  change on any surface (CLI, in-process runner, playground, web worker).
  Interpolations type-check under the ordinary template law (each piece's
  type, its `Show` dispatch and its format spec), pieces are evaluated only
  on the failure path, and a plain literal message behaves exactly as
  before. The message must still be a template expression: a computed
  (runtime-built) string has no compile-time parts to place, and is refused
  with E0200 naming the law and the template spelling.

- **the two fir transforms reverted for their byte cost re-land on the
  current pass architecture: the accumulator-chain fusion and the
  while-condition inversion** — the bundle-size pin that reverted them is
  retired policy (module size is a recorded fact, never a goal), and both
  come back with the unsound-shape laws the revert message promised
  encoded as the plan scan's own guards
  (`packages/compiler/src/wasm/emit.ts`). The **accumulator-chain fusion**
  (plan `skipStore` + producer-less `skipGet` pairs): a run of
  `acc = acc + p` sums — write-once temps, the accumulator read back only
  by the next add of the run — keeps the running value on the operand
  stack, one `local.get acc` at the run's head and one `local.set acc` at
  its tail, the intermediate set/get round-trips gone; purely positional
  deletions, nothing reorders, so every value stays bit-identical. Two
  unsound shapes are refused and their laws ARE the scan: **interleaved
  accumulators** (`n += 1; s += c` unrolled) park deferred stack values on
  top of each other — the operand stack is LIFO across chains, so the span
  between a skipped store and its consumer may only park values folded
  into that consumer (the scan requires every deferred instruction in the
  span to reach the next member through its single-reader chain and every
  plain instruction to be emission-neutral and consume no parked value);
  and the **inter-accumulator transfer** (`a = a + x; s = s + a`) whose
  tail store writes the OTHER accumulator — the run's last kept store must
  write the same accumulator the head store writes, or the next head reads
  a stale local. Discovery is structural; the span laws read the final
  candidate set through a drop-and-revalidate fixpoint, because a later
  step can skip a store inside an earlier step's span. The
  **while-condition inversion** (plan `invertCmp`): the if-less while's
  condition producer emits inverted so the branch test drops its
  `i32.eqz` — one op per loop iteration in every kernel; integers invert
  freely (signed and unsigned — `ult` is the exact negation of `uge`),
  floats only `eq`/`ne`, because `lt` and `ge` disagree on NaN operands.
  The FIR forensic correction the re-landing recorded: the first cut's
  commit message said both unsound shapes were refused before landing, but
  the shipped code encoded neither — rebuilding the pre-revert tree shows
  the transfer shape miscompiled (`a += 2; s += a` over 7 trips answered
  14 where the spelling demands 56) and the interleaved shape never formed
  (no unroll fired on it there), so neither refusal was ever exercised.
  Measured on the current kernels (fir's tap loop is now fully unrolled,
  so its chain is 32 members per sample loop): fir module 5877 -> 5748
  bytes, emitted ops 2387 -> 2320, the tap loop 360 -> 297 ops/iteration
  (31 fused boundaries — per tap `load, load, mul, get acc, add, set acc`
  becomes `load, load, mul, add` — plus 5 inverted loop tests); luma
  4754 -> 4749, fnv 4500 -> 4496, mandel 3885 -> 3883 bytes; all four
  kernels' checksums bit-identical pre/post. Compiler bundle bytes
  recorded as a fact, never a goal: the site's compiler.js grows
  202344 -> 203391 gzip (the span-law machinery costs more than the first
  cut's discovery-only scan). Pins: the fused one-get/one-set shape, the
  f32 rounding law across the ride (2^24 + 1.0 rounds away at every add)
  and both refusals' un-fused local traffic in
  `packages/compiler/test/acc-chain-invert.test.ts`; probes
  `opt/accfuse-fires`, `opt/acc-transfer-refused`,
  `opt/acc-interleave-refused`, `opt/condinvert-fires`,
  `opt/condinvert-nan-refused` join claimcheck (+5). The fir note
  (`lab/notes/fir-tap-loop-gap.md`) restates the pair as landed with the
  measurement table and the forensic correction.
- **the interop demos teach the extern boundary in the docs' new order**
  — natural JavaScript values first, the raw pointer encoding as the
  escape hatch underneath. The npm → rho demo's `words` unit and the
  npm-interop README spelled the extern surface raw-first ("a string
  RESULT is an object the host allocates through the module's own
  exported rho_abi_alloc before the pointer comes back"), the glue's
  marshaling a parenthetical; they now lead with what a host actually
  handles — decoded strings in, plain strings and numbers out, `null`
  the allocation-failure report — and name the borrow/alloc encoding as
  the law only a `rho run --extern` shim implements itself. The
  README's host-path notes also name the compiler's `typedImports`
  (`instantiateRho`/`run`) beside the glue as the marshaled path, with
  the one honest difference stated: buffer parameters arrive there as
  fresh copies a host may retain past the call, where the glue borrows
  a view for the call only. No demonstrated contract moved — the demo
  hosts always spoke natural values through the glue; the same three
  externs, the same pinned lines and refusals, `tools/jscaller.test.mjs`
  and `demo/interop/npm-interop/third-party/test.mjs` pass untouched.
- **the playground page is a real IDE shell** — the icon rail's
  one-view-at-a-time sidebar is gone. The left column now stacks three
  collapsible sections — EXPLORER (the project's file tree, the examples
  gallery of single files and whole projects, and the std library with its
  filter, each a collapsible group), OUTLINE, and TOOLS (the share link,
  the .wasm download, the wrap setting) — every header a chevron carrying
  its honest `aria-expanded`; the bottom panel carries six tabs — Output,
  Problems (with its badge), Input, Exports, Module, and a working Tests
  tab that discovers the project's `*.test.rho` suites, runs each in the
  same worker under the same time limit, and reads the verdict off the
  exit value (a Run-all walks them when there are several) — behind the
  dominant editor. Both drag handles and the phone drawer stay; the
  title bar keeps Run/Format/Share/Download. The DOM law is pinned by the
  site suite's IDE test (the three sections, the three Explorer groups,
  the six tabs, exactly one Run button), and the reading-order geometry
  probe rides beside the screenshots.
- **the compiler's const-at-use scan and dead-binding cleanup shed their
  quadratic walks** — two compile-side scans that the flat-output shapes
  (one very long function, thousands of single-use locals) paid
  quadratically are now indexed and batched. `planFunc`'s const-at-use
  reader search (`packages/compiler/src/wasm/emit.ts`) used to answer each
  write-once temp's "who reads me once?" with a `find` over the whole
  instruction list — O(producers x instructions) per function; the plan now
  builds one reader index per list (the first reader per local, with
  exactly the absences the `instrReadsLocal` predicate keeps: dup copies,
  drop disposals, store-field bases) and looks the reader up in O(1); the
  enumeration is exported as `instrReadLocals` beside the predicate, and a
  parity battery in `packages/compiler/test/const-use.test.ts` pins the two
  to agree on every instruction family. `cleanupOrphans`
  (`packages/compiler/src/constprop.ts`) used to `indexOf`-and-splice its
  list per removed binding, so a removal cascade paid O(removed x list);
  the pass now marks the doomed locals in a set and compacts each touched
  list once, order-preserving, refusing a double-feed exactly as the index
  check did. Compiled output is byte-for-byte identical with and without
  both patches (the 97-module examples corpus hashes the same), so the win
  is pure compile time: per-compile CPU (min-of-3, `process.cpuUsage`,
  load-immune; 2026-12-19) at 12,000-unit shapes drops 1907 -> 188 ms
  (many single-use locals), 1551 -> 137 ms (a local chain of the same
  length) and 1559 -> 143 ms (one long function) — 9-11x less CPU — and
  the compile-cadence ratios at N vs 4N fall from the quadratic band
  (8.5-21.7x) into the linear one (2.8-4.4x).
- **the IDE shell's polish round: the chords leave the editor, and a
  measurement pass fixed what the screenshots could not show** — the
  page's chords now answer from anywhere, not only inside the editor:
  Ctrl/Cmd+Enter runs and Ctrl/Cmd+S formats from the sidebar, the panel
  or a button (the save chord is claimed even before the language service
  is up, so the browser's save dialog is unreachable from the page at
  all); F8 walks the Problems tab's list (Shift walks it back, wrapping),
  landing the caret on each diagnostic's span and naming the step in the
  status line; Escape closes the bottom panel when the focus sits inside
  it, the desktop editor's law, beside the drawer's existing one. The
  landing is visible: a Problems row's click (and every F8 stop) pulses
  the span — a one-beat `rho-pulse` wash in the editor that fades and
  goes (a still wash under `prefers-reduced-motion`). The Tools section
  grew the keyboard block the chords deserve — run, save, rename, F8,
  Escape as text and kbd chips, both languages, so no chord hides. The
  same measurement pass (computed styles in headless Chrome, light and
  dark) fixed what pixels alone hid: the tab strip's `+` had default
  browser button chrome (a gray outset square in dark, contrast 2.1:1);
  the light scheme's sidebar captions, gutter numbers, status-bar
  readouts and accent-as-text marks (the ρ logo, the file glyphs, the
  root chip, the result value) all sat under the 4.5:1 small-text bar on
  their grounds and now clear it (the IDE's own aliases darken in light
  only — dark never moved); the light comment token and the completion
  popup's fn chips darkened past the same bar; the Explorer's group
  headers speak with the section headers' voice (one size, one weight,
  one tracking); the Tools' share field lines up with its Copy twin; and
  the code comment token is one step darker everywhere the light scheme
  shows code, docs pages included.
- **the packages' pre-registry consumption story is documented where an
  installer actually looks, with the module-type facts beside it** — every
  claim driven against the real packed tarballs. The root README's Packages
  section, the compiler README's Install section and the CLI README's
  install area now spell the working recipe: pack the public packages with
  `pnpm pack` (pnpm rewrites the inter-package `workspace:^` ranges to
  plain `^0.1.0`, where `npm pack` leaves the protocol in place and a
  consumer's npm refuses the tarball with `EUNSUPPORTEDPROTOCOL`), then
  install all the tarballs in ONE npm command — npm resolves the
  inter-package `^0.1.0` ranges against the sibling tarballs named
  together in that command, while a lone tarball install sends npm to the
  registry for the unpublished names (a 404); the CLI's global form — the
  cli tarball and its compiler dependency in one `npm install -g` command
  — is documented beside it, and the lsp, vite-plugin, playground and
  vscode READMEs each name what their package's tarball install must ride
  with. The module-type facts sit where the install
  story is told: `@play-rho/compiler` is ESM-only (its `exports` map
  carries `import` conditions only, so `require()` answers
  `ERR_PACKAGE_PATH_NOT_EXPORTED`), the `rho build --web` glue is an ES
  module, so the package that builds one into its own tree sets
  `"type": "module"` or renames the glue `.mjs` (requiring the `.js` glue
  from a CommonJS package fails on `import.meta`), and the `rho build
  --lib` skeleton's package.json already declares `"type": "module"`, so
  the installed glue imports as ESM from any consumer, a CommonJS app
  included — the root README's `--lib` artifact list states the field now,
  and the interop page's two-libraries caption carries the fact in English
  and Chinese. The README harness grew the teeth to keep it honest:
  `tools/package-readmes.test.mjs` packs the four registry-free tarballs
  and installs them in the documented one-command form, then drives the
  installed tree (the `require()` refusal, the import running the
  quick-start program, the rewritten `^0.1.0` range the installed cli
  carries), and `tools/readme.test.mjs` pins the root recipe's spelling.
- **the CLI's refusals name the near miss, and every manifest error
  displays its path by the CLI's display law** — a production-quality pass
  over every error path the `rho` binary can print, driven through the real
  binary command by command. A typo'd flag or command now names the
  closest real spelling (`rho build x.rho --max-page 4` — did you mean
  '--max-pages'?; `rho buld` — did you mean 'build'?), case-blind within a
  small edit distance, while a short flag (`-Q`) suggests only its own
  case-variant and only when that flag exists on the command, and nothing
  sits close means no suggestion at all. Every `ManifestError` message now
  interpolates the manifest path through the same display law the CLI's
  printers keep — relative to the working directory when that is shorter,
  absolute otherwise — so a project worked on in place sees
  `error: rho.toml: unknown '[build]' key 'bogus' — …` where every message
  used to print the whole absolute path. `rho run --extern env=missing.mjs`
  says where the resolver looked and names the working-directory path law
  instead of the loader's raw text (which named the CLI's own file as the
  importer); a shim that fails to load for any other reason keeps the
  loader's own message. `rho help <command>` refuses a second topic ("it
  takes one command name; 'rho help' with none prints the full manual") —
  a trailing `--help`/`-h` still prints the manual — and the dormant
  missing-input guard inside the parser gained the accepted-flags hint and
  manual pointer its sibling refusals always carried.
- **the full `rho help` manual now carries every command manual's topic
  paragraph, as its own reading guide always promised** — the
  `rho run <module.wasm>` paragraph, the `rho init/new` scaffold paragraph,
  and the `rho help` paragraph (which states the `rho <command> --help`
  convention and the `--` law) were each reachable only through
  `rho help <one command>` and missing from the full manual's output. A new
  cross-check in the CLI suite asserts the subset relation for every
  command, so a paragraph added to one command's manual but not the full
  manual fails the build.
- **`RHO_WATCH_DEBOUNCE_MS` refuses a value that is not a nonnegative
  integer** — the watch paragraph documents the constraint, but a mis-set
  value used to be silently ignored and the session ran at the 50 ms
  default, the one silent-ignore left in a CLI whose law is "never silently
  ignored". The override is now read (and a bad one refused with the value
  and the constraint, exit 1, no banner, nothing watched) before anything
  is watched — the same class as a target that does not resolve at start.
- **the compiler devirtualizes the closure calls the inliner re-opens** —
  a fn value passed as an argument kills the lowerer's same-frame devirt
  fact (`lower.ts`'s `devirtFacts`), but when the argument-receiving
  function inlines, its parameter becomes a plain local of the caller's
  frame holding the caller's closure object, and a new post-inline pass
  (`devirt.ts`, immediately after the inliner, before constant folding)
  rewrites the inlined body's `call_indirect` into a direct `call` of the
  hoisted body whenever the callee is provably the object of a same-frame
  `allocClosure`. The facts track the object, not the variable's
  exclusivity: copies, moves, `let` inits and dups carry them; every other
  redefinition, a `drop`, and a branch merge whose arms disagree kill them;
  escapes (argument, store, capture) never do, because a closure object's
  funcref slot (+12) is written exactly once at creation. Each `while` runs
  a recording pass whose fixpoint admits only locals whose entry fact and
  every in-cycle assignment agree on one closure site — a per-iteration
  copy chain off a stable parameter qualifies, a chain off a loop-reassigned
  local does not — and rewrites inside nested loops gate on the outermost
  loop's map. The rewrite is ABI-identical (the callee keeps its
  env-argument consumption; RC insert and the balance verifier see an
  ordinary call), the dead slot load is deleted with it, and the resulting
  direct calls are ordinary inlining fuel for the wasm engine. Measured on
  the lab trio (interleaved A/B, one run): the eager `map`/`filter`
  pipeline's two per-element indirect calls become direct calls its loops
  run 40% faster (eager/loop 2.85 -> 1.78, wall best-of interleaved
  passes), eager module bytes 4648 -> 4600; the lazy view's fused loop and
  the hand-rolled loop are untouched, and the four lab kernels compile
  byte-identical with bit-identical checksums (no fn values, no rewrite
  surface). The refusals are the soundness: loop-carried reassignment,
  array- and field-fed callees, and trait-object dispatch (`allocDyn`'s
  vtable base is deliberately untracked) stay indirect — pinned by the
  `devirt: post-inline pass` suite and claimcheck's
  `devirt/post-inline-inlined-caller` probe.
- **slice indexing sheds its bounds check where the length is known** — the
  compiler's counting proof now admits a slice view's length word as a
  bound and deletes the inline check group at bare-counter pre-step sites:
  a `for i in 0..n { sum += row[i] }` walk over a slice runs without the
  per-element length read and compare pair (the slice-window kernel
  measures ~31% faster; the quiet-machine wall re-take rides the lab
  record). The soundness rests on slices being anonymous value structs —
  the three view words are function-local copies no call can change — and
  the refusals are spelled in spec: condition-spelled loops
  (`while i < s.len()`) keep their checks, and shapes the proof cannot
  read refuse to elide.
- **the slice bounds elision covers the condition-spelled bound** — the
  interval analysis now runs over slice receivers: a `while i < s.len()`
  walk treats the view's len word as a condition snapshot (the condition
  re-derives it every iteration; the body walk refuses the one mutator a
  view has — a rebind — and every other instruction, foreign calls
  included, is length-neutral for a value struct), so sites whose index
  interval stays inside `[0, len)` lose their inline check groups under
  the same external-reader fixpoint the counting law's slice deletion
  runs, with the pre-step law inside the interval itself (a site the step
  may have run before observes the counter shifted onto the bound, where
  the slack folds to 0 and the check stays). Write sites and fills take
  the same proof; the shared-negative-compare shape carries the
  induction's own identity clause. The scope is exact: a loop whose every
  tracked receiver is a view keeps the view's body law, while a heap law
  beside a slice bound stays strict (the foreign-call refusal survives
  wherever an alias could reach the array), a descending walk keeps its
  checks (an entry-list len word is not a condition snapshot), and the
  bulk byte copy/fill rewrite still refuses slice windows (its receiver
  chase is keyed on collections, not views — named follow-up). The shape
  the first slice landing documented as a refusal now carries nine
  positive pins and six refusal pins (slice-bounds 26 total), and
  claimcheck grows 557 → 558 with bounds/slice-condlen-elided (the
  condition-spelled window walk, run + leak-checked).
- **The playground fills the viewport** — the page's layout becomes a
  full-height app frame: the document never scrolls on the playground route,
  the editor takes the remaining height with a 140px floor and the panels
  scroll internally, phones keep one viewport tall with a single internal
  scroller, and browsers without `:has()` keep the page-flow fallback.
- **A single-line `if` expression survives the formatter** — a chain written
  on one line and fitting the 100-column budget stays on one line (the law
  runs one way only: a chain written across lines is never merged; a comment
  inside the braces still forces the multi-line form); whole chains decide
  together.
- **`Bytes` concatenation refuses with the path named** — the checker's
  diagnostic for `+` and `+=` on `Bytes` operands names the blessed spelling
  ("append into one buffer with std/bytesio's extendFrom instead"); the
  refusal itself is deliberate and unchanged.
- The README's std size claims are re-measured rather than inherited: the
  per-unit `Lines` column carries the counts `wc -l std/*.rho` gives at this
  tree, and the repository-layout table lists the probes directory.
- **Computed-fill pre-sizing** — a fresh array plus a counting push loop
  storing one computed scalar per iteration compiles to one exact-capacity
  allocation plus bounds-proven element stores instead of a doubling push
  sequence (peak linear memory fir 685 → 257 pages, fnv 45 → 17); the
  uniform-constant fills keep their one-instruction `memory.fill`, and every
  shape the recognition cannot prove keeps its pushes.
- **The std sources spell their bit work through the compiler's integer bit
  intrinsics** wherever the old form was an exact hand emulation of one
  (`popcount` in bitset.count, `shr_u`/`rotl` across hash and random's
  round steps, byte writers pushing `shr_u(k)` extractions); digests, streams
  and generated files are pinned unchanged.
- **Every runnable rho code card on the site opens in the playground** — each
  card's bar carries a build-time "Run in playground" link whose href carries
  the card's own shown source in a `?code=` query (it works without
  JavaScript), plus a Copy button; the guide and spec overview render their
  prose in the full text ink.
- **The showcased examples meet the quality bar** — every file carries a
  title that says what it teaches, a single-topic shape, and idiomatic std
  usage; Result-match pyramids collapse into `?` chains (main cannot return
  `Result`, and the examples now teach that shape); the defensive
  `0 - 1` / `math.acos(0.0 - 1.0)` spellings disappear everywhere (`-1` and
  `-1.0` compile); outputs are byte-identical except where the example's
  expect was rederived with it.
- **The `rho_abi` custom section carries each exported function's SOURCE
  parameter names, and the generated TypeScript surfaces spell them (ABI
  version 2)** — the raw declarations, the ES-module glue's declarations and
  its TypeErrors all name parameters from the section
  (`parameter 'pin'` where they said `arg0`), falling back to the positional
  `argN` spelling for a parameter the section does not name. The manifest's
  `[web.views]` keys stay positional (`arg0`, `result`) on purpose.
- **The website's navigation is grouped, and the landing page is short** — the
  topbar's link lists collapse into four stable categories identical on every
  page (Learn, Reference, Ecosystem, Project); the landing keeps four
  sections (6349 px tall at a 1280-wide window against 9175 before); and the
  topbar's version tag is no longer hand-copied — it derives from the
  workspace root package.json.
- **The std library's API documentation is complete, and stays that way** — 65
  doc cells across 25 units were empty (std/checked's whole
  arithmetic surface, the error shapes of the codecs and parsers, the value
  shapes, `text.compare`, `bytesio.loadBE`); every cell now carries a
  precise `///` run, trait and impl methods carry their own doc field, and
  `tools/std-doc.test.mjs` fails on any empty pub-surface doc cell.
- **The playground treats the standard library as always importable** — a
  typed `import "std/json";` resolves the moment it compiles, with no picker
  and no file joining the project — the tab strip's std select is gone, and a
  std unit is never a tab. Every unit's source rides the site build as one
  lazily loaded chunk; a project file of the same name keeps precedence.
- **The interop story ships its publishing shape** — the `rho_abi` format
  version resets to 1 (the first published ABI; the version bumps only when a
  published ABI changes incompatibly — the development numbering lives only
  in this repository's history); and publishing arrives with `rho build
  --lib`, which writes the artifact set a TypeScript app installs as a
  package into one `--out` directory: `<name>.wasm` compiled as a library
  (the reachability roots are the `pub fn` exports alone, so `main` is dead
  code there and everything the exports never reach is tree-shaken with it),
  `<name>.js` glue instantiating a fresh module per call, `<name>.d.ts`, and
  a `package.json` skeleton. Two libraries install side by side without
  colliding (every generated name carries its module's name); the vite plugin
  recognizes an installed package by the `rho` field and serves its prebuilt
  wasm through the same glue.
- **Appending a scalar to a string stops allocating the intermediate
  one-value string** — `s += "${expr}"` where the interpolation carries
  exactly one scalar piece lowers to one `rho_str_concat_*` call that formats
  the piece straight into the accumulator's buffer; every `std` text path
  that appends per character rides the lever with no source change.
- **The std/nn elementwise family and the two SGD steps join the four-lane
  SIMD walk** — `add`, `sub`, `hadamard`, `scale`, `sgdStep` and
  `sgdMomentumStep` walk FOUR elements per step through f32x4Add/Sub/Mul —
  bit-identical to the scalar loop for EVERY input, NaN payloads and signed
  zeros included; `db` splits into per-column chains (bit-exact, ~1.1x); the
  shapes still scalar have their reasons re-checked against the current
  compiler.
- **The site's remaining doc pages finish the full bilingual pass** —
  /guide's seventeen sections, /interop's captions, the gallery's group prose
  and every example title, the std source links and the api page's generated
  prose all swap with the language now; ten captions carried their `<code>`
  markup through a textContent swap (rendering literal tags) — they swap as
  HTML. Drift pins hold the localized content to its sources (every gallery
  example needs an `EXAMPLE_TITLES` entry; every std tagline must equal the
  header the build parses).
- **The spec page catches up with the shipped language** — six sections it
  lacked (SIMD vectors, collection literals and constructor sugar, function
  overloads, `rho doc`, the formatter, Modules and WASI), adapted from
  spec/overview.md and mirrored 1:1 in Chinese; the stale wordings go (the
  pipeline says a default build imports nothing in the `rho` namespace).
- **The newest surfaces get the same contract discipline** — the typed-array boundary's edges close (payloads landing
  exactly on the 64 KiB page bound, depth-two composites with the refusal
  naming the full field path, zero-length views, release ordering, strict
  `[web.views]` spellings), the pre-sizing pass fills its recognition edges
  (every slot width fires; the LCG composition is PROVEN firing), and the std
  edges join (bitset's 64 edge, an all-ones-seeded XXH64, splitmix64's
  counter wrap).
- **The newest surfaces' negative and edge laws are pinned** — the V128 windows get their second half (checked STORES record the
  same OOB shape as loads, a negative index cannot slip past, Bytes windows
  round-trip at unaligned indexes, the `+Unchecked` spellings are
  bit-identical twins); the web glue's remaining cells close (an Option
  PARAMETER maps null to None, i64 rides exact bigints past 2^53, a struct
  Err payload hands the converted object to the thrown RhoError); and the
  run worker ignores an answer arriving after its limit answered timedOut.
- **The playground's program input (stdin) moved out of the topbar's button
  row into the editor column** — a labeled strip between the tab bar and the
  editor, where it feeds; the redundant hint sentence is gone.
- **The playground page now reads top-down like the program it hosts** — the
  code first (editor with file tabs), the program input below it, then the
  actions and the outputs those actions produce; the topbar keeps none of the
  page's controls. Two honesty fixes ride along: stdin's Clear button
  actually disappears in text mode, and the editor shows the site's
  keyboard-focus ring when Tab enters it.
- **The website's spec, style-guide and changelog pages are bilingual** — the
  language switch swaps each page's body region, not only the chrome;
  `/changelog` renders `CHANGELOG.zh.md` merged release by release over the
  English structure (a release the translation has not caught up with falls
  back to English — the rule is stated on the page in both languages); and
  `spec/zh/overview.md` translates the specification in full. Drift pins
  hold every pair together.
- **The loop hoist absorbs the loop's own length reads** — inside a loop
  whose body provably cannot change any object header, every annotated
  len-shaped call site is replaced by a copy of the one length local the pass
  already hoists, so `while i < a.len()` compares against a single prologue
  load (borrowed calls only; a push/append in the body, a rebound receiver, a
  nested loop with a mutation, or a foreign call keeps its per-iteration
  call).
- **Breaking (TypeScript surface only): the glue's and declarations'
  generated TypeScript names carry the module's own name as a prefix** — a
  module named `app` declares `AppRhoModule`, `AppRhoError`,
  `AppRhoImports`, `AppLoadOptions`, the `loadApp` entry, and prefixed
  composites — two glues import into one source with zero identifier
  collisions; the error's runtime `name` property stays `"RhoError"`. Callers:
  `load` → `loadApp`, the error class → `AppRhoError`. Nothing is published
  yet, so this is a clean break, not a deprecation cycle.
- **std cleanups, behavior-identical and driver-pinned** — fmt
  and props cut through std/text's substring (private copies deleted), text.
  padStart repeats its pad column once, dsp's fft/ifft and parse's
  parseI32/parseI32In use `?`, omapKeys and omapValues iterate for-in, and
  bigint's bare `Some` sites spell `Option.Some`.
- **Bulk copy/fill recognition** — a counting loop whose body moves bytes
  between two byte collections under proven bounds becomes one
  `memory.copy`, and a counting loop storing one loop-invariant byte becomes
  one `memory.fill`; both fire only where the sites carry the bounds elision's
  `_unchecked` names, and the copy helper keeps the scalar loop's own byte
  order for the one overlap direction where memmove would differ.
- **`rho fmt` sorts import runs** — consecutive imports separated by nothing
  but whitespace and comments come out as one canonical block, sorted by the
  path as written; comments keep the import they describe across the reorder,
  and one the reorder cannot attribute leaves the file exactly as written.
- **The website's compiler bundle stops being a barrel** — it now exports
  exactly the names the pages read off it (the dts generator and wasm host no
  longer ship twice): 128.26 → 124.89 KB gzip.
- **The fir kernel's gap closes: 2.33x → 1.28x against Rust** — two levers in
  the emit planner: the sign-fix fold (a spelled-out zero extension is
  `i64.extend_i32_u`, so the comparison and branch are not emitted) and
  address walkers sharing one register with the delta folded into the memarg
  offset. Two further transforms measured real but could not fit under the
  compiler bundle's size cap and were reverted, documented for a re-land.
- **The coverage gaps close** — the language server answers
  identifier completions only outside prose; std/json's, std/time's and
  std/csv's error positions pin their exact `msg@pos`; `rho test`'s
  semantics are pinned (without an `// expect:` header a non-zero `main`
  return never fails a run); and the two compiler suspicions
  are pinned (an overload set called inside a generic body picks per
  instance; the weak-aware last-use veto holds when a closure env carries a
  `weak[S]`).
- **The website is re-platformed onto React 19 and React Router v8 with
  prerender** — ten routes build to static index.html files under the /rho/
  sub-path, one vite chunk per route beside a shared runtime chunk; page
  bodies still come from the same build-time sources; the install story is
  npm-only.
- **`rho run --extern [<namespace>=]<module.mjs>` provides the host functions
  a program's extern declarations import** — the shim's default export (when
  an object) is the namespace's function table, otherwise its named exports
  are; functions cross as raw wasm imports (i64 as `BigInt`, rich
  `string`/`Bytes` under the borrow/alloc law); a wanted function no shim
  exports is one clean error naming every missing pair (checked before
  instantiate); and `--wasmtime` cannot link host functions.
- **The vite plugin registers the builtin `std` dependency** — a vite app's
  `import "std/json";` resolves like the CLI's; its `stdRoot` option picks
  the shipped directory (default), a vendored root, or `null` to switch the
  builtin off.
- **`demo/interop/js-caller` is the as-if-installed JavaScript story** —
  three rho modules plus `std/fmt`, `rho build --web --dts`, and a
  `@ts-check` caller that imports the generated glue (a deliberately
  mis-typed call fails `tsc`).
- **The five snake_case builtin method spellings are camelCase, and nothing
  answers the old ones** — `char_at` → `charAt`, `chars_count` →
  `charsCount`, `is_nan` → `isNaN`, `is_infinite` → `isInfinite`,
  `into_bytes` → `intoBytes` (the qualified form follows:
  `string.intoBytes`). Breaking, with no aliases — nothing is published yet.
  The bare snake builtins (`str_len`, `array_new`, ...) stay as accepted
  aliases, and `is_finite`/`is_normal` keep their method spelling for now.
  `bytesio.BIOErr` is `BioErr`, std/props' `text_sub` is `textSub`, and the
  examples' snake helpers are camelCase.
- **The checker speaks the style guide: warning W0201** — fires once per
  declaration on an underscore inside a function, method, parameter or local
  name, and on a type, trait or enum member that is not PascalCase with
  acronyms capitalized once (`CSVParser` warns, `JErr` does not); `self`, the
  discard `_` and the accepted bare builtins keep their spellings; the
  warning never fails a compile.
- **Every `W0201` warning ends with the suggested spelling it carries** —
  `(write 'textSub')` — and the language server turns the clause into a
  quickfix: "Rename to 'textSub'", renaming the declaration and every
  reference in the open file. The fix refuses when the suggestion is already
  taken in scope, when the tokens no longer spell the warned name, and on
  impl or trait methods.
- **The formatter breaks lines at a print width of 100 columns** — the
  argument lists of calls and `fn` declarations (one argument per line,
  trailing commas), collection and struct literals, and the top-level
  operators of a binary chain, which stay at the end of their line. A line
  whose overflow no break point can shorten keeps its one-line form, and a
  comment the printer cannot place still leaves the whole file untouched.
- **The instance contract is written down and pinned by probes** — an
  instance is reusable after a trap inside an exported call, but never
  pristine — each trap strands exactly one object, the pages never grow
  across trap/reuse cycles; two instances of one module share nothing; and a
  main-less library build imports nothing. `instantiateRho` now accepts
  `compile(...).wasm` directly under `tsc --strict`.
- **`Bytes` has an extend: `bytesio.extendFrom(dst, src)`** — appends every
  byte of `src` to `dst` in one call, and `writeBytes` is renamed to it (same
  argument order, same copy law). The length is read once, so aliasing is
  defined: `extendFrom(b, b)` appends a copy of the original contents and
  `b` ends holding its old bytes twice.
- **Diagnostic codes re-numbered into a documented, gap-free family scheme
  (messages byte-identical — only codes moved)** — `E0203` deferred init /
  use-before-assign, `E0204` match patterns and exhaustiveness, `E0205` calls
  / overloads / builtin argument errors, `E0206` traits / impls / `dyn` /
  method resolution, `E0207` generics / inference, `E0208` closures /
  captures, `E0209` module/path rules; `E0200` stays the fallback voice.
  The policy is spelled out in the spec's Diagnostics section, the table is
  exported as data (`@play-rho/compiler/diagnostics`), the playground badges
  each diagnostic with its code, and the LSP's published diagnostics keep
  carrying codes end-to-end.
- **Known-size `Bytes` builders preallocate** — inflate's stored-block
  writers size their output exactly, `wav.write` sizes `44 + data + pad`,
  and the three UTF-8 encoders reserve the character count as a lower bound;
  output bytes are unchanged everywhere, what moves is peak memory.
- **Unused std imports drag only the dependency's retained string literals,
  not its code** — the tree-shaking law holds, but `import "hash.rho";` with
  no call keeps hash's pull on `text`'s literal pool (~+0.3 KB per unused
  import of the three modules that gained a `text.utf8Push` dependency).
- **std speaks the idioms it ships** — `?` arms,
  deferred init, direct returns, the arity overload json's parseLit collapses
  into; and six `pub` functions with zero consumers since birth are gone
  (`ini`'s `sectionCount`/`keyCount`/`sectionNameBytes`, `props`'s
  `genU32`/`genI64`, `time`'s `wholeSeconds`).
- **The builtin constructor specs live in `builtins-doc.ts`** beside the
  function and method tables they document — the language server's local copy
  is gone, so completion, hover and the rendered API reference cannot drift
  apart.
- **`rho build --dts` and `rho package` no longer skip an imports-only
  module** — the gate writes when either side of the boundary declares
  something (ABI's import table describes the typed `RhoImports` interface a
  host author needs); a module with neither still skips.
- **The type checker's messages speak in the user's terms** — block
  diagnostics name their context (`else branch: expected 'i32', found
  'string'`), immutable assignments state the concrete rewrite
  (`change its declaration to 'let mut x'`), non-exhaustive matches carry the
  `'_ =>;` hint, and `Name.Variant` on a non-enum explains the qualified-path law.
  Message codes, spans and severities are untouched.
- **Two optimizer passes join the backend** — induction-address strength
  reduction (ONE i32 address register per site over the affine form `m * i +
  R`, the start value must dominate the loop) and bulk-fill (a fresh
  allocation followed by a uniform-byte counting push loop rewrites to one
  `__rho_*_fill_new` helper painting the data with a single `memory.fill`).
  luma runs 2.88 → 2.68x against Rust and its memory growth falls 344 → 129
  pages.
- **`Array[byte]` is byte-packed (rho ABI version 3)** — element i lives at
  data + i, one byte per element — the same layout `Bytes` always had;
  element access expands to `i32.load8_u`/`i32.store8` with no index scaling;
  byte arrays carry their own disposal tag; and a store through a byte array
  keeps the value's low eight bits, so the planner elides a feeding mask and
  cast. The boundary ABI changes with the layout: `rho_abi_alloc` kind 3
  allocates `max(len, 4)` byte-packed slots, and the web glue's `Array[byte]`
  results and views come back as `Uint8Array` instead of `Uint32Array`.
  Kernel effect: luma byte-array memory growth falls 4x.
- **The loop-invariant hoist accepts loops containing bounds-elided
  stores** — the elision renames a store to its `*_unchecked` twin with an
  `elided` flag; the hoist now distinguishes the elided sites from the
  user-facing `setUnchecked` builtin and hoists their receiver's data pointer,
  since a proven in-bounds store writes element data and never a header.
- **The RC-insert pass adopts owned operand temps into borrowed-twin runtime
  calls** — a two-heap-operand call (string equality, `str.len`, array push)
  whose argument is a call result, a static string or a concatenation temp
  now rides the borrowed twin with one explicit post-call drop. Five
  white-box shape probes pin the elisions as shipped (a regression that reverts
  an elision goes RED even though the program still runs clean).
- **`@play-rho/vite-plugin` becomes publishable** — the `private` flag is
  gone, and a new release gate (`tools/publish.test.mjs`) packs all five
  public packages and audits the tarballs (only dist output, README and
  LICENSE ride along; `workspace:^` ranges come out substituted; every
  `exports`/`bin` target exists inside the archive).
- **Strings and byte buffers cross the export boundary (rho_abi version
  2)** — `pub fn` exports now accept `string`, `Bytes` and `Array[byte]`
  parameters and results next to the scalars (structs, wider arrays, maps and
  `char` stay outside; externs keep their scalar-only rule). Every rich value
  is one wasm i32 — the heap object's pointer — with its length in the object
  header at +12. The host builds a parameter with the newly exported
  `rho_abi_alloc(len, kind)` and releases a result with `rho_abi_free(ptr)`
  — never calling it leaks, and the leak shows in `__rho_live_objects`. The
  two helpers export only when an export needs them.
- **`rho build --web` writes a JS glue beside the module** — an ES module
  with one async `load(source, options?)` resolving to an object with one
  method per export (plus a `liveObjects()` leak counter) and a matching
  `.d.ts`. The glue enforces the boundary before anything crosses — every
  parameter validated with a `TypeError` naming the function and parameter (a
  wrong call can never trap the module), buffer lengths bounded before
  allocation — and instantiates with exactly the imports the module declares
  (none at all for a library, WASI shims for a program, `rho.oom` in hook
  builds, any `extern` pair through `options.imports`). `--web` supersedes
  `--dts` for the declarations path.
- **TypeScript declarations generate from the module's `rho_abi` section** —
  `rho build --dts` (or `[build] dts = true`) writes the declarations next to
  the module: one `export declare function` per export under the scalar
  mapping (i32/f32/f64/byte to `number`, i64 to `bigint`, bool to `boolean`).
  The output is deterministic and the suite runs `tsc --noEmit --strict` over
  it.
- **Element access is emitted in place** — Array/Bytes get/set and the
  collection len bodies expand at each call site instead of calling a runtime
  helper, with the same decision feeding the demand-driven inclusion set.
  Emitted modules shrink (fir 3793 → 3477 bytes) and hot loops run faster on
  the Liftoff tier; semantics are preserved bit for bit.
- **User-function inlining under budgets** — a new pass inlines direct calls
  to small, non-recursive functions (a 30-instruction body budget, a
  per-caller cap, a global budget). Every site becomes a region, so the
  inlined callee's locals die at exactly the lifetime the standalone call's
  frame had; multi-site callers trade bytes for frames.
- **Three reference-count elisions close the gap between string-heavy loops
  and the borrowed-receiver machinery** — `string.len()` gets a borrowed twin;
  `==` over heap operands borrows both sides (one `rho_str_eq_borrow` call);
  and a heap local with zero remaining mentions after a consuming call is
  passed directly instead of dup'd-then-dropped (gated off in modules that
  name the weak functions). Emitted call sites in a 10k-iteration build+read
  loop drop from 12 to 8.
- **Match unreachability analysis is linear in arms for the common
  literal-dispatch case** — patterns fold into per-shape state, replacing the
  per-arm pairwise scan; warnings, wording, spans and edge-case outcomes are
  unchanged, and a 2000-arm match compiles ~2.3x faster.
- **The playground editor is CodeMirror 6, and the site speaks two
  languages** — line numbers, active line, history, bracket matching and
  auto-indent, with the analysis service behind extensions (completion,
  hover, lint squiggles, occurrence marks, F2 rename); all chrome and page
  copy lives in one dictionary in English and Simplified Chinese
  (`data-i18n` attributes, the choice persisted in localStorage, both
  languages sharing one URL).
- **The README tracks the new surfaces** — the Status section documents the
  full trap-record surface alongside the bounds-elision and unchecked escape
  hatch, and the float instruction surface; the Written-in-rho section now
  leads with the standard library.
- **The docs tell the truth** — every planned item's documented status states
  the real one; the stale prose goes with it (README's std table, the
  leftover "production" spellings, the LSP paragraph, the spec's zh mirror).
- **The import-surface law is stated where the story is sold, and the
  one-program-every-host claim is measured** — one reachability walk from the
  roots decides every import row (`proc_exit` never in a library build,
  `fd_write`/`fd_read` for a reachable print/read, `rho.oom` only hook-built,
  `rho_clock.*` only for a reachable clock extern, one entry per extern a
  call actually reaches); the wrong "a library build has no WASI imports at
  all" claim is healed; and one multi-unit program compiles once, its import
  set compared name-for-name, the same bytes answering identically under
  `rho run`'s built-in clock, `--extern`, node:wasi, the site's run worker,
  and a raw `instantiateRho` embedder.
- **The std reference gets a real page per unit, and stops linking out to
  GitHub for its sources** — `/std` is now the index (one card per unit), and
  each card links the unit's generated reference page at `/std/<unit>`
  (`rho doc`'s output over that unit's source, generated at build time): every
  `pub fn` with its exact source signature, the struct/enum/trait shapes,
  impl blocks, and the unit's complete source in a collapsible panel. The
  GitHub source links are gone from the std and api generators themselves;
  each unit page rides its own lazy route chunk.
- **a typo earns its suggestion: did-you-mean across every name surface the
  checker refuses** — when a mistyped identifier sits next to a name the
  program declares, the diagnostic now says what the user plausibly meant,
  in one voice on every surface: `undefined variable 'coutn' — did you mean
  'count'?`, `undefined function 'computeTotl' — did you mean
  'computeTotal'?`, `struct 'Point' has no field 'xx' — did you mean 'x'?`
  (field reads, field writes, struct literals), `type 'Array[i32]' has no
  method 'pushh' — did you mean 'push'?` (the user impl surface plus the
  built-in method tables `rho doc --builtins` renders),
  `enum 'Color' has no variant 'Reed' — did you mean 'Red'?` (value and
  pattern positions), `unknown type 'String' — did you mean 'string'?`,
  and the same clause on unknown enum, unknown struct, and the
  assignment-target walk's undefined variable. The law is one helper
  (`closestName`, restricted Damerau-Levenshtein — a transposition is ONE
  edit, so `coutn` sits one edit from `count`): one edit is always close
  enough, two edits only for a name of six letters or more (`make` must
  not read as `main`), never a distance as large as the written name is
  long, and the winner must be unique — a tie or a far typo keeps the
  plain message, so a suggestion names the cure, never a guess. The LSP's
  rename quickfix accepts the compiler's clause beside its own candidate
  computation (both laws agree on the repair), so the editor fixes keep
  firing on messages that now carry the clause. Pins: the quality corpus's
  did-you-mean section in `packages/compiler/test/diagnostics-quality.test.ts`
  (every surface, the no-false-hint controls — `total`, `bogus`, `zed`,
  `fibbonacci` — and the short-name law: `xx` suggests `x`, a one-letter
  typo suggests nothing).
- **one report per root cause: the cascades that read as a wall now
  attribute** — five shapes that avalanched one mistake into several
  diagnostics now report the root and stay quiet (or honest) about the
  followers. A non-name after `let` (`let 5 = 3;`) reported four parser
  errors at the same tokens; the missing name is the whole mistake, the
  parser skips the unreadable remainder to the `;`, and one report remains.
  A field access whose name the parser could not read (`p.` before a `}`)
  followed its expectation error with `struct 'S' has no field '<error>'` —
  the recovery placeholder is now a shared `RECOVERY_NAME` the checker
  resolves silently, so it never reaches a user-facing message (field
  reads, field writes, variant patterns). `mut fn bump(self)` in an impl
  cascaded into `cannot assign to field of immutable variable 'self'` for
  every write in the body — the recovery now honors the written intent (the
  receiver parses as the `mut self` the `mut` before `fn` declared) and the
  one error teaches the spelling: `a mutating method is spelled on its
  receiver: write 'fn bump(mut self)'`. A use through a failed import
  (`vec.sum(...)` after an unresolved `import "vec.rho";`) re-reported as
  `unknown enum 'vec'` behind the E0211 that named the import — the
  driver records the failed import's module name and blanks its qualified
  uses (E0212's ambiguous imports likewise). And two honest-reporting
  fixes from the same audit: a typo'd match-arm variant (`Reed` for `Red`)
  used to warn the arms after it unreachable AND fake the match exhaustive
  (the recovery wildcard read as a total coverer) — it now asserts nothing,
  so the exhaustiveness error names the genuinely missing variant and no
  false unreachable warning fires; and an unterminated block comment or
  string marks its parse follow-ons `downstream` (every token past the
  truncation is inside the construct the user never closed — the link is
  proven), so `rho check`'s tally reads `3 errors in 1 file (2 roots,
  1 downstream)` instead of a wall of three. Pins across the quality
  corpus's one-root-cause cases and cascade-attribution describes.
- **`std/hash`'s fixed-width hex spellings are one line over `std/hex`** —
  `u32Hex`/`u64Hex` re-expressed as `hex.encodeI32(v, 8, false)` /
  `hex.encodeI64(v, 16, false)`: the same digits they always printed —
  eight and sixteen lower-case hex digits, most significant first — now
  spelled by the one home the nibble loop has owned since hex 1.2.0 (a
  32-bit pattern is never wider than eight digits, so the width floor
  always answers exactly the digest width; the same holds at sixteen for
  the 64-bit pattern). The output is byte-identical, and the hash driver
  now pins the two spellings agreeing on the corners — zero, one, the
  all-ones views, both sign bits, and the digest-shaped values. The
  names stay for compatibility (the digest callers keep their spelling);
  the unit moves to 1.2.0, the audit row and the doc runs stating the
  wrapper shape.

### Deprecated

- **`json.bytesEqual` / `json.bytesCompare` — deprecated; the
  language's own `Bytes` operators are the equality and ordering
  spelling** — both fns carry laws the builtins have owned since `Bytes`
  gained its total order: `==`/`!=` are byte-for-byte structural
  equality (length gate then bytewise walk, capacity and construction
  history not compared) and `<` and friends are lexicographic order by
  unsigned byte, the shorter buffer first on a prefix tie — exactly what
  the two helpers answered, so an operator call site needs neither fn
  nor an import. Deprecated per spec/versions.md's deprecation law: both
  doc runs grow a `# Deprecated` section naming the operators as the
  replacement, the unit's own member walks (the key binary searches, the
  equality walker, the sorted construction) read the operators directly,
  and both fns keep working — every existing caller compiles unchanged.
  The minor that deprecates is json 1.4.0, and the earliest version that
  may remove them is 1.5.0. The compiler's deprecation lint (W0202)
  today sees only the legacy bare-constructor builtins, so for these
  functions the doc mark and this entry are the warning surface.

### Fixed

- **the runtime package's `rho.abi` marker tracks the ABI pair again** —
  the collection-kinds minor (abi 1.2) left the field at `1.1`, so the
  plugins' build-time gate (`checkAbiWithinRuntime`, reading the field
  through `runtimeAbiPair`) refused every fresh `rho build --lib`
  package: the skeleton's own marker carries the compiler's `1.2`, a
  minor "newer than the runtime's", and a vite build over an installed
  package failed naming both pairs. The field wears `1.2` (the same pair
  the runtime's own gate exports), the runtime suite pins the field to
  that pair so the next minor bump cannot skip it, the vite-plugin gate
  tests read both sides from the compiler's exported constants (the
  newer-minor fixture rises to `1.3`), the README's example marker
  spells `1.2`, and the installed-package vite build and the
  package-readmes marker pin run again.

- **the shared compile cache's key carries its own version** — the key
  named the toolchain version and the ABI pair, but an output change
  that moves neither (the object-layout moves do exactly that) served
  stale bytes: a `.rho-cache` entry written before the string header's
  +24 move answered a +20-layout module to the post-move glue, and the
  plugin fixture builds decoded garbage (verified: the union's
  `.rho-cache` entries poisoned the vite/esbuild/webpack fixture builds
  red until the caches were cleared). The key hashes a `v` field of its
  own — `v: 2` invalidates every pre-move entry once — and the law
  stands in the key's comment: bump `v` whenever an output-dialect
  change rides without a toolchain or ABI bump.

- **the std package's tarball never carries a compile cache** — the
  `files` list shipped the directory modules (`json`, `iter`, `toml`,
  `regex`, `text`) whole, so a local compile of any of them wrote
  `.rho-cache/` beside its `mod.rho` and `npm pack` carried the cache
  into every tarball built on such a tree (the packaging-recipe test
  red on master's own tip once a test run had compiled a std module).
  The list gains `!**/.rho-cache` (npm's files negation), the versions
  pin carries the entry, and the tarball's payload is the units, the
  manifest, the README and the license — nothing else — again.

- **A temp an allocation reads keeps its store: the emit plan's read-count
  scan missed the operand reads of `allocStruct` fields, `allocEnum`
  payloads and `allocClosure` captures** — the plan's fold laws judge a
  single-write temp by its total read count (a producer suppresses its
  trailing `local.set`, the value riding the operand stack into the
  adjacent consumer, only when the temp is read exactly once), but the
  scan that counts reads noted only the three allocation shapes'
  destination writes, while its enumeration twin (`instrReadLocals`) and
  the consumer-boundary predicate (`instrReadsLocal`) both count their
  field/payload/capture sources. A temp read by an adjacent comparison AND
  by a surviving struct construction therefore looked single-read: the
  fold suppressed the store and the construction's `local.get` answered
  the unwritten wasm local — zero — where the spelling demands the
  produced value. The miscompile needed every leg together: the same
  operand expression spelled twice (the constant/GVN pass commons the two
  `u16 as u32` casts into the first's temp), the first instance consumed
  by an adjacent comparison (the pair fold's consumer), and an escaping
  construction (a non-escaping struct is dissolved into frame slots whose
  `declareLocal` init the scan already counted, which is why the shape
  hid). Observed live in std/wasm's rho-source ABI reader: the prologue's
  `abiMajor as u32` — compared once early, then read again by the `Abi`
  construction ~340 lines later — answered 0, not the 1 the compare had
  accepted (the lane that met it bound the value into a local early as a
  workaround — `recordedVersion`, bound before the record walk — and this
  fix retires it: std/wasm spells the natural `version: abiMajor as u32`
  at the construction again, the replay leg and the reading-law suite
  answering green on the natural spelling). The scan
  now counts the three allocation shapes' operand reads, in step with its
  enumeration twin; counting more reads only refuses folds, so every
  other fold decision keeps its shape. The same audit closed the walk's
  one remaining count-honesty gap: a `callIndirect`'s optional `dst` was
  never noted as a write — refuse-or-inert by construction (no fold can
  key on it, `callIndirect` is not a `producerDst`), but the honest count
  guards the single-write producer map against a multi-write local
  masquerading as single-write. Pinned by
  `packages/compiler/test/alloc-field-read.test.ts` (the minimized
  program and the call-heavy-walk form, compiled and run) and the claim
  probe `opt/alloc-field-read-fresh`.

- **The module law's browser leg catches up: the four Chrome-only reds the
  landing left behind** — the law's copy moved without the artifacts and
  pins only the browser suite reads (`pnpm --filter @play-rho/site
  test:browser`, excluded from the fast gates). The guide's and the std
  page's copy-layer dictionaries still spelled the retired imports
  (`guide.modules.body`'s `import "geometry.rho";`,
  `std.try.lede`'s `import "json.rho";`) against shipped HTML that had
  already moved to the extension-less law — the i18n fallback-drift guard
  names the first and the second hid behind it; both dictionaries (en and
  zh) follow the law now. The examples page's Node-side reference runs
  resolved std units through the pre-law flat-key contract, so
  std/base64's and std/hash's bare sibling imports (`import "text"`,
  `import "hex"`) refused with E0211 and red `33-transport-checksum.rho` —
  the reference `resolve` joins an as-written candidate against the
  importing file's directory and answers located (`{source, display}`),
  the contract the deep-link sweep and the playground's engine already
  run. The `?code=` docs-card test built its multi-file link with the
  retired spelling — an E0224 refusal under the law, so the project never
  ran and the output wait timed out — and spells `import "geometry";`
  now; the sibling-import quick-fix pin expected `Import "vec.rho"` where
  the shipped fix button spells the module (`Import "vec"`, the
  playground's quick fixes having moved with the law) and follows it. The
  cheat sheet's imports row spelled `import "vector.rho";` (the syntax
  inventory's display spelling) — it shows `import "vector";` and
  `spec/reference/syntax.md` regenerated through the real generator. A
  new fast-leg pin (`packages/site/test/import-spellings.test.mjs`)
  scans the copy layers, the hand-written pages and the syntax inventory
  for the retired spelling, so this drift class fails before the build
  instead of only in Chrome.
- **A wrong qualified path through a real module blamed the module with the
  wrong kind — `unknown enum 'vec'` on a module, `unknown type
  'vec.Point'` with no cure, and a pattern's `vec.Red` could claim an
  import was missing that the file already had** — the resolution rows
  that name a missing item now ask what the written name IS before
  calling it unknown. A qualified path whose head is a module of the build
  (`vec.Point`, `vec.Wrong.Red`, the struct literal `vec.Wrong { …
  }`) keeps the module out of the blame: the diagnostic names what the
  module lacks — `module 'vec' has no type 'Point'`, `module 'vec' has
  no enum 'Wrong'`, `module 'vec' has no struct 'Wrong'` — with the
  did-you-mean running on that module's own names and answering the
  full path the user can paste (`vec.Iten` suggests `vec.Item`), and
  a tail that exists but is the wrong kind says so (`'vec.helper' is a
  function, not a type`). A pattern that skips the type level
  (`vec.Red`) now says the head is a module and names the enum
  carrying the variant when exactly one does (`'vec' is a module, not
  an enum: the variant lives at 'vec.Color.Red'`) — replacing the
  forgotten-import wording that, in the very case it fired most, was
  false: the import was already there. A bare module in a type or
  struct position says what it is (`'vec' is a module, not a type`,
  `'vec' is a module, not a struct`), and the same honesty reaches the
  non-module qualifiers: a struct or trait used where an enum was
  written (`'Point' is a struct, not an enum`), an enum built like a
  struct literal (`'Color' is an enum, not a struct`). A head nothing
  answers for keeps the plain wording — `unknown enum 'Widget'`,
  `unknown type 'nosuch.Point'` — a typo earns no module story, and
  the make/main bar holds through the new pools (a short tail with no
  one-edit neighbor gets no did-you-mean). E-codes and spans are
  unchanged; the compiler's diagnostics-quality corpus pins every new
  row, the false-hint control included.

- **A builtin method's hover showed the bare signature whenever its
  documentation lived on the linked builtin — `charAt` and `getOr` (24
  siblings with them) hovered mute, and a slice view's or fixed array's
  methods hovered not at all** — the builtins-doc tables spell a method
  two ways: with its own `documentation` text, or with a `builtin` link
  to the `RHO_BUILTIN_FUNCTIONS` entry that carries the contract (the
  one-table design that keeps `rho doc --builtins`, the website's API
  reference and the editors in step by construction). The completion path
  resolved the link; the hover path and signature help read the raw
  spec's `documentation` field alone, so the 26 linked entries — every
  string, Map and Set method, plus Array's and Bytes'
  `push`/`pop`/`get`/`set`/`len` — rendered the signature with no
  contract after it, `s.charAt` and `m.getOr` among them. And the hover's
  receiver dispatch spelled two surfaces wrong: a slice's methods were
  looked up under the display spelling the receiver kind never carries,
  and the fixed array under no name at all, so `sl.len`,
  `sl.getUnchecked`, `sl.setUnchecked` and `f.toArray` hovered null —
  signature help had no slice or fixed-array branch either. The fix is
  one exported law: builtins-doc.ts now exports
  `resolveMethodDocumentation` (the resolution the aggregated render
  tables already enforced at import), and the editor's four raw-table
  consumers — method hover, numeric-method hover, after-dot completions,
  signature help — resolve through it; the table lookup accepts the
  receiver kinds beside the display names, and signature help gains the
  slice and fixed-array branches (`sl.len` keeps its established field
  hover — the view's length is a group-member read — with the contract
  riding signature help). A builtin method's hover now teaches its
  contract like a std fn's does, word for word what `rho doc --builtins`
  renders; `getOr`'s hover carries the changelog-documented law (the
  `m.get(k).unwrapOr(fb)` shape, the eager fallback, the receiver keeping
  its value) in the spec's own voice. Pins: the compiler's new
  `builtins-doc.test.ts` holds every function, type, method,
  constructor-sugar and trait entry to a resolved, non-empty contract and
  re-checks the both-ways surface law (every spelled call compiles at its
  spelled arity, one argument past refuses, a name no table spells
  refuses); the LSP's new `builtin-method-docs.test.ts` opens one
  document per method — 121 of them — and fails unless hover and
  signature help both carry the resolved text, `charAt` and `getOr`
  pinned word for word.

- **`rho fmt` mangled every string literal whose value carries `${` — the
  `\${` escape printed unescaped, so the formatted source re-lexed as an
  interpolated string, a different program** — the printer re-spells a
  string literal from its runtime value, with escapes for `\`, `"`, the
  quote and the control characters, but not for the dollar: a source
  `"a\${b}"` (the escape that keeps `${b}` as text) came back as
  `"a${b}"`, which the lexer reads as an interpolation of `b`. When the
  re-spelled body happened to parse as an expression the output slipped
  through the safety net silently (parse-clean, comments all kept);
  when it did not — `${}`, for one — the re-parse failed and
  `formatResult` answered with the never-lose-a-comment refusal, blaming
  perfectly placeable comments for the whole file. The fix is one clause
  at the printer: a `$` immediately before `{` spells `\${` (a bare `$`
  with no brace after it is literal text on re-lex and stays unescaped),
  and the escape now round-trips — `rho fmt` on such a source is a
  no-op. The formatter suite pins the shape end to end (the placeable
  comments kept, the AST unchanged, the formatted source compiled and
  run to the original's stdout through `instantiateRho`), and the
  strings suite pins the compile-level law the escape spells: `"a\${b}"`
  compiles and its runtime value is the literal five characters
  `a${b}`.

- **`time.isNegative` read every positive sub-second duration as
  negative — the loaded-machine clock-pin flake, root-caused and fixed** —
  the doc said "strictly before zero", but the body answered true whenever
  `seconds == 0 && nanos > 0`, which in the canonical form (sign in
  seconds alone, nanos always `0..1e9-1`) is exactly a strictly POSITIVE
  sub-second duration: `ofMillis(3)` was "negative", `0s + 1ns` was
  "negative". The clause compared the wrong sign; the law is
  `d.seconds < 0 || d.seconds == 0 && d.nanos < 0`. THE WHY it took a
  reproducer to find: the std/clock pin "since nonnegative" failed once in
  a heavily loaded suite run, and the obvious suspect — the host's
  monotonic clock stepping backward — is not what happened. The
  reproducer (compile + run the clock driver in a tight loop, twelve CPU
  burners saturating the machine) caught the line answering false at ~0.5%
  of runs while every instrumented read stayed monotone — 0 backward steps
  across ~1e9 `performance.now()` calls (loaded and quiet), the same
  verdict from a C probe over `mach_absolute_time`,
  `CLOCK_MONOTONIC` and `CLOCK_MONOTONIC_RAW`, and every failing run
  carrying a POSITIVE measured span: `clock.since(t2)` truncates to whole
  milliseconds, so any span in `[1ms, 1s)` built a positive sub-second
  Duration, hit the bug, and answered the pin's `isNegative(...) == false`
  with false. Quiet machines mostly stay under 1 ms there (the span
  truncates to the zero Duration, which the bug never touches — 0.25% of
  quiet runs failed, 0.5% loaded, every failure's span between 1.4 ms and
  11 ms). The time driver pins the honest law in code — a hand-built `0s +
  1ns` is not negative, `ofMillis(999)` is not, `-1ms` (the canonical
  `-1s + 999ms` split) is — and the clock pin stands unchanged, now
  deterministic under any load. The unit moves to 1.2.1, the correction
  patch the versions audit's law gives a silently wrong answer.

- **rholex, the demo tokenizer, accepts the `\uXXXX` and `\u{...}` string
  and character escapes** — the unicode escape forms the compiler's lexer
  accepts, the brace form being what `rho fmt` writes when it
  canonicalizes a control-character `\xNN` escape; the demo lexer answered
  them with "unknown escape sequence", so a formatter-clean source
  carrying one failed the tool's zero-diagnostics corpus law. The scanner
  carries the compiler's exact law and diagnostic texts now: `\uXXXX`
  with exactly four hex digits, `\u{...}` with one to six naming a
  Unicode scalar value, the surrogate-half and U+10FFFF range diagnostics
  verbatim, and the compiler's recovery positions (the scan resumes on
  the character that broke a malformed shape, so the token still runs to
  its close). Ten new fixtures in `demo/tools/rholex/rholex.test.rho` pin
  the two valid forms and every malformed shape's rendered diagnostic,
  and the corpus law over the repo's sources lexes clean again.
- **the rho extension's command palette, its dead terminals, and the
  settings that pretended a restart would do** — a production-usability pass
  over the VS Code extension, each fix driven against the real suite. The
  palette spelled every command twice (`rho: rho: Build Project`): the
  titles embedded the `rho:` prefix the `rho` category already renders, so
  the titles lose the prefix and every command carries the category —
  `rho.restartServer` included, which had none. `rho: Show Toolchain Menu`
  and `rho.showInstallHelp` were registered by the status bar only, so with
  `rho.statusBar.enabled` off the palette listed a menu command that answered
  "command not found" — both now register on activation, unconditionally (the
  menu must answer with the status bar off; the tests pin the registered set
  against the manifest in both directions). Pointing a task command at a
  missing CLI started a task that died in its terminal with a bare "command
  not found" and nothing actionable — the commands now probe first through
  the shared cache and show the troubleshooting dialog instead, and the
  per-command refusals cover all five subcommands (`nothing to check`,
  `nothing to format` beside the older three). And two settings lied about
  when they apply: `rho.lsp.changeDebounceMs` was read once per client
  construction, so the README's "restart after changing rho.lsp.*" promise
  broke for it (the debouncer is rebuilt on every server start now, pinned
  by a test that restarts with a 5 ms window and watches the flush), and
  `rho.statusBar.enabled` says "takes effect after a window reload" in its
  description instead of staying silent. `rho: Restart Language Server` runs
  under a progress notification (the handshake is the slow part and the
  click deserved the feedback), and the quick-fix provider advertises its
  `quickfix` kind, letting the editor filter without calling into it.
- **a frozen copy of the induction no longer walks the strength register** —
  `reduceInductionAddresses` (`packages/compiler/src/strength.ts`) resolved
  a site index THROUGH write-once copies of the induction as if every copy
  were a live alias: with `let j = i` before the loop and `a.get(j)` inside
  it, the register walked at the induction's rate and the program read
  a[1], a[2], a[3] where it reads a[1] three times (60 instead of 30); and
  a frozen base in a combination (`let base = i` before the loop,
  `a.get(base + i)` inside) folded the base into the live induction and
  walked past the true indices (60 instead of 90). The resolve now knows
  which instruction lists the loop contains: a copy producer OUTSIDE them
  executed once before the loop, so the local it wrote is a frozen
  snapshot of the induction's entry value — the site's index never steps,
  the register refuses it and the per-access address stays; a copy INSIDE
  the loop re-reads its source every iteration and stays live exactly as
  before, so the walker-sharing shapes keep every register. Three probes
  in `tools/claimcheck.mjs` pin the law: `opt/strength-frozen-copy-refused`
  (the frozen-site program answers 30), `opt/strength-frozen-base-value`
  (the frozen-base combination answers 90) and
  `opt/strength-frozen-base-irshape` (the combination's register still
  fires — a refusal regression would be silently slower, not wrong).
- **`rho check <file>` checks the file the way its project uses it** — naming one
  module of a multi-file project used to run the single-file law on it and
  false-fail: a library file's `pub struct`/`pub enum` refused with E0201
  ("'pub' … is not supported yet") and its rich-typed `pub fn`s refused as
  export shapes, because a lone file is a program and a program's exports
  must be ABI-safe. A file argument now checks in its own project's context
  (a `rho.toml` at or above the file, found by the same walk-up every
  manifest-aware command uses): the entry and a `*.test.rho` check as the
  programs they are — the root rules, with the manifest's `[dependencies]`
  routing their imports — and any other file checks as a module of the
  project, exactly the way an import of it compiles: `pub` stays the
  module's public-surface notation, the export rules don't apply, and
  imports route through the manifest's dependency graph — so a library
  module checks cleanly mid-development, before anything imports it. The
  project-directory shape still checks the entry's import closure; naming
  the file is how a module the entry never reaches gets checked. A file
  outside any project keeps the root law unchanged, a real type error still
  fails with its own positioned diagnostic, and the `.wasm` refusal stands.
  Five pins in `packages/cli/test/project.test.mjs` ("rho check's
  file-argument shapes") drive the shapes through the real CLI; `rho help
  check` and the README's Projects section state the law.
- **the generated glue's WASI shims enforce the span law** — the shims every
  `rho build --web` consumer ships did no iovec validation at all: a lying
  table pointer threw a host RangeError into the embedding app, and a
  lying span decoded whatever the claim spelled (65,496 garbage characters
  from one 40/0xfffffff0 pair) and answered errno 0. The generated
  `fd_write` now checks the table, the count, the result pointer and every
  span before the sink sees a byte, and the generated `fd_read` walks
  every span in a pre-pass before the first pull — the same law, errno 8,
  no host exception, zero decode on a lie.
- **`fd_read`'s span law is literally "before any byte moves"** — a validation
  pre-pass now walks every iovec entry (the in-process shim and the CLI's
  byte-mode shim alike) before the first pull, so a lie in a later entry
  costs the honest earlier spans neither their input nor their bytes: a
  refused call leaves the source stream and the module's memory exactly as
  it found them (before, an honest first span pulled and filled, and if it
  exhausted the source the lie was never reached — the call answered 0 with
  a partial fill). The fill loop keeps its own per-span check: an earlier
  span's fill can overwrite a later entry of a self-overlapping table, so
  every write stays bounded by the values it actually uses.
- **the playground's code pane is the protagonist again** — the two output
  panels took their content height FIRST (flex `0 1 auto`, no cap), so a
  chatty run's result and diagnostics squeezed the editor to 225px of an
  811px column at 1440×900 and to its 140px floor on a laptop window; the
  panels now cap at 24% of the column each (long output scrolls its own
  body in place), the editor's floor is 280px, and the app frame widens to
  1360px. Re-measured in headless Chrome at desktop, laptop and phone
  sizes: 280×842, 280×673, 440×358, frame centered.
- **the formatter no longer fuses a numeral field access into a float** —
  printing `1 . 0` (tuple-element access on a literal) emitted `obj.field`
  unconditionally, so the two tokens re-lexed as the single float `1.0` and
  `rho fmt` changed the program's meaning; on the assign-target spelling the
  mangled output failed to re-parse and the whole file fell back untouched.
  The printer now emits `1. 0` — a space after the dot — for exactly the one
  shape whose lexer scan absorbs dot+digit; no other sibling token pair
  is fusable.
- **the counting law no longer lets a loop counter past its bound** — a
  counter write in the post-step position (`i += 1` after the body's last
  use) or inside a nested `while` unlocked the renamed bound, and indexed
  reads past the length ran unchecked (an out-of-bounds read answering a
  value where the language contract traps). The pre-step law restores the
  check: every site after the last step keeps it, and a step hidden in a
  nested loop refuses the rename. Any program that relied on the silent
  read was already illegal; programs now trap where the contract always
  said they would.
- **the wav reader now refuses what its law always refused** — an unknown
  chunk after the `data` chunk fails as `trailing chunk` and an unknown
  chunk once the format is known but before `data` as `bad chunk order`,
  each at the offending chunk id; the strictness was documented twice in
  the unit header but the chunk loop skipped unknown chunks anywhere, so a
  file carrying metadata after its samples (ffmpeg's `LIST`) silently
  read. The `std/hyphen` header and docstring also state the real law now
  — words hyphenate per maximal letter run at their word offsets (the
  TeX-validated behavior) — instead of claiming a-z-only words answer an
  empty list.
- **A light `=>` closure now reads its parameter types at a multi-candidate
  overload call** — the closure argument of an overload set was checked
  context-free before any candidate was considered, so it always hit the
  E0207 wall; it now defers, accepts a member whose fn parameter takes its
  arity, and checks under the winning member's fn type. Every argument still
  checks exactly once on every path.
- **The formatter no longer rewrites escape spellings into raw control
  bytes** — a source that spelled the documented `'\0'` escape was
  formatter-clean until the first `rho fmt` run re-emitted the CHARACTER
  itself (grep called the file binary, diffs showed `^@`). The printer now
  spells what the lexer accepts: `\t`, `\r`, `\n` and `\0` keep their short
  forms, every other C0 control takes the general `\u{...}` escape — the
  VALUES are identical, so every vector stays byte-exact. All five offender
  files are healed; no rho source in the repo is binary to grep anymore.
- **`rho build --dts` declarations stopped lying about rich values** — the
  raw flavor's export-side rows spelled the JS row (`greet(name: string)`)
  but what the wasm export takes is ONE i32 — the heap pointer — so tsc
  happily type-checked calls that silently corrupt. Every non-scalar value
  spells `number` exactly where the export takes a pointer; the JS rows stay
  where a wrapper actually converts them, in the `--web` glue's declarations.
- **Struct-literal inits evaluate in written order** — the documented law now
  holds: the lowering walked the struct's field declaration order and pulled
  each init by name, so `P { y: f(), x: g(), ..base }` ran `g()` first. The
  fix evaluates the written list into temps first; the base still evaluates
  after all listed inits.
- **Bare enum-variant constructors stopped hijacking each other across
  units** — the checker's gate let the first unit whose types mention Option
  in a type-body position flip the resolution mode for the whole project, so
  every other unit's bare `Some(bytes)` failed to compile. Only a user fn or
  a user enum's variant shadows the built-in fallback now; bare constructors
  resolve by expected type everywhere.
- **The formatter's width law could take effectively forever on deeply nested
  code** — the flat attempt re-rendered a whole statement subtree just to
  measure the first line, costing 2^(k − depth) renders on a deep nest (a
  100-level `if` chain hung for good). The render is now memoized; the output
  is unchanged (an identity check over all tracked `.rho` files is
  byte-identical), and the seed's 100-level source formats in about 2 ms.
- **The compiler fuzz never learned the corpus's clock externs** — mutated
  modules with `extern "rho_clock"` declarations died on the engine's
  missing-import error; the runner now binds a deterministic constant clock
  for modules that declare the pair, keeping the nondeterminism oracle's
  meaning.
- **The csvjson suite's UTF-8 decoder test runs again, unskipped** —
  pinning the clean path end to end; the neighboring stale "what readLine
  produces" voices are retired everywhere else they survived.
- **The temp-local coalescing pass's read enumeration missed the three SIMD
  IR kinds** — a temp with one counted read and one SIMD read could fold its
  only counted reader and strand the SIMD read on a never-written local (a
  miscompile class one rewrite away); both switches now carry the kinds, and
  the fir wall falls ~46% with coalescing on.
- **The WASI interop probe's `rho_abi` pin named format version 4 after the
  composite-boundary bump moved the format to version 5** — the pin now reads
  the version the compiler actually emits, and the probe reports all green.
- **The language server's missing-import quickfix no longer treats the
  toolchain's builtin `std` as a suggestion root** — its generic names
  (normalize, trim, sort, ...) refused every one-answer suggestion that
  collided with them; explicit std imports resolve exactly as before.
- **Rename, highlight, hover and definition now see identifier reads inside
  string interpolations** — `"${x}"` folds into one lexer token and the
  occurrence walks never descended into the literal's parsed parts, so
  renaming a binding used in an interpolation left the old name inside the
  string and the renamed program failed to compile.
- **The builtins reference printed a spelling that did not compile** —
  `string.intoBytes(s)` was documented as a qualified call while the
  checker's qualified-call fallback covered only the `from_bytes` pair; the
  fallback now covers `intoBytes` too.
- **Four complexity and stack-safety fixes** — struct-literal field matching
  was O(F^2) (a 16,000-field literal: 752 ms → 68 ms); the monomorphization
  queue drained with `Array.prototype.shift` (O(I^2)); the inliner's
  transformList recursed over nesting (a deep lowered match overflowed the JS
  stack — it carries the WalkFrame pattern now, 60,000-deep IR driven); and
  the string pool's immortal literals were copied with a spread push that
  throws past V8's argument limit (chunked at 4096 bytes; a ~200 KB literal
  compiles).
- **`dyn Trait` over a trait whose method signatures name `Self` resolved
  past the documented object-safety rule** (`canBeTraitObject` was never
  called), and the signature's Self then failed as `unknown type 'Self'`; the
  guard now fires where `dyn` is written, naming the bound that does work.
- **The bounds-check-elision pass walked recursively** — its loop analysis
  threw past ~6,500 match arms; it carries the WalkFrame pattern now, and the
  pipeline compiles twenty-thousand-arm matches in about a second (the
  measured ceiling is ~830,000 arms).
- **A module's static data segment had to fit the initial pages** — a literal
  pool past 64 KiB could not instantiate at the default build. The default
  now auto-fits (initial pages are max(1, ceil(heapStart/64 KiB))) while an
  explicit initial-pages stays a contract: too small fails at compile time
  with the required page count named.
- **Eleven checker and closure assertions upgraded from substring matches to
  exact message + code pins**, each confirmed by running the diagnostic
  first.
- **The multi-file flattener now rewrites tuple types and tuple-literal
  elements like any other position**, lifting the bind-to-a-local-first
  workaround from std/bytesio.
- **Four fuzz-harness bugs had been silently masking coverage** — the
  mutation worker never ran at all (its runner resolved a relative import
  from the parent directory); worker IPC flattened wasm bytes to plain JSON;
  mutated programs that trip one of rho's defined trap records raced the kill
  timer and were reported as failures; and the multi-file generator used an
  unimported name, so every multi seed was rejected uncounted.
- **The language server's stdio transport caps one framed message at 10
  MiB** — a corrupt or hostile `Content-Length` header used to make the
  parser buffer the whole claimed body; an over-long claim is now one
  readable parse error naming both the claimed length and the cap, and the
  stream resyncs at the next header.
- **A `textDocument/didChange` for a document the client never opened is now
  ignored** instead of applying its ranged edits against an empty base and
  inventing text the editor never showed; a change whose version is below the
  stored one is dropped as well.
- **The language server's fallback signature printer mirrors the written
  declaration** — the `[T, U]` type parameter list is kept and an unwritten
  return stays unwritten instead of the invented `-> unit`; a drift guard
  holds both signature printers to byte equality over every top-level fn in
  std.
- **std/geom's round line cap bit INTO the stroke** — the cap's half-disc arc
  was swept through the BACKWARD direction, so a round cap carved a bite out
  of the band instead of adding one past the end (a round cap must cover
  strictly more than butt). The fix sweeps through the segment's forward
  direction; no test had ever exercised Round caps on an OPEN path, which is
  why the bug survived the stroking landing.
- **method sugar over a call result no longer refuses when the call's closure
  argument carries only a style warning** — the replay gate read the
  closure's check by its whole-diagnostic delta, so a W0201 naming lint on
  the closure's parameter (or a W0202 deprecation lint inside the body)
  counted as dirt: `iter.map(xs, fn(snake_x) => snake_x * 2).sum()` failed
  with the E0206 "call it qualified" hint while the spelled-qualified twin
  `iter.sum(iter.map(xs, fn(snake_x) => snake_x * 2))` compiled — and the
  same refusal hit non-generic call receivers identically, which is what
  made it read as a genericity bug. The gate counts errors only now
  (warnings never refuse — a style lint is not a refusal, the law the
  one-diagnostic-per-root-cause frame already states), and the last two
  unkeyed warnings (a discarded `if` value, an unreachable match arm) become
  one-per-site the way W0201/W0202 always were, so a warning-carrying
  closure's replay stays silent; a closure whose check added an error is
  still refused, its error firing exactly once. Six method-sugar tests and
  the `sugar/generic-result-warning-closure` claimcheck probe (+1, GREEN
  582) pin it.

- **Every Object.prototype member name is a legal identifier again** —
  the lexer's keyword table sat on a plain object, so `KEYWORDS["toString"]`
  answered the inherited `Object.prototype.toString` and the whole class of
  inherited member names (`toString`, `valueOf`, `constructor`,
  `hasOwnProperty`, `__proto__`, ...) mis-lexed as a garbage token kind:
  `fn toString() -> i32 { 0 }` refused with `expected function name,
  found 'toString'`. The table now sits on a null prototype, so the lookup
  answers only its literal own keys — every Object.prototype member name
  lexes as an identifier, and the class is dead by construction, not by
  enumeration. The same trap died wherever a user-controlled name met a
  plain-object table: a generic-shaped use of a proto name
  (`toString[i32]`) interpolated an inherited function into the arity
  diagnostic (now the proper `unknown type 'toString'`, E0200 unchanged),
  and a `rho_clock` extern named `toString` bound
  `Object.prototype.toString` as its clock instead of staying unbound for
  the engine's missing-import refusal (the binding law is unchanged, the
  lookup can no longer answer a prototype member). Real keywords classify
  exactly as before and keyword misuse keeps E0100; the diagnostics
  registry is untouched. The compiler suite pins the whole key space
  (`identifier-proto-names.test.ts` sweeps every Object.prototype member
  name through the lexer and runs the names as functions, locals, struct
  fields and trait methods), the clock law gains its proto-named pin in
  the host suite, and the claimcheck registry grows the `proto/` family
  (`proto/fn-decl-call`, `proto/var-name-proto-key`).

### Deprecated
- **the std/test free-function checks — `suiteNew`, `failed`, `checked`,
  `report`, `exitCode`, `isTrue`, `eqBool`, `eqI32`, `eqI64`, `eqStr`,
  `eqBytes`, `eqF64` and `approx`** — the threaded spelling (`let s =
  test.eqI32(s, ...)`) predates `mut self`; the method form
  (`s.eqI32("label", want, got)`) is the preferred shape. Deprecated per
  spec/versions.md's deprecation law: every wrapper's doc run grows a
  `# Deprecated` section naming the method replacement, and the wrappers
  keep working — each answers a fresh suite object over the caller's
  failures array, so the threaded spelling keeps its per-view counter
  law (a suite value taken before a failing check sees the failure
  through the array at its own count) and every existing caller
  compiles unchanged. The minor that deprecates is test 1.1.0, and the
  earliest version that may remove them is 1.2.0. The compiler's
  deprecation lint (W0202) today sees only the legacy bare-constructor
  builtins, so for these functions the doc mark and this entry are the
  warning surface.

### Removed

- **the deprecated bare constructors, their lint and the std's deprecation
  marks** — the four legacy bare constructor spellings (`array_new`,
  `map_new`, `set_new`, `bytes_new`) leave the language together with the
  W0202 lint that warned on them: a pre-release has nothing published, so
  there is nothing to deprecate. The bare name now refuses outright
  everywhere (std's own files included) with E0205 naming the
  `Type.new()` constructor spelling that replaces it (`Array.new()`,
  `Map.new()`, `Set.new()`, `Bytes.new()`), a user declaration shadowing
  the name keeps winning with the spelling linted like any underscore
  name, and the W02 warning block renumbers gap-free (the language
  server's lint rows take W0202–W0205, the struct-reference-cycle lint
  W0206, `rho lint`'s documentation-coverage and manual-index-loop lints
  W0207–W0209, module shadowing W0210, the redundant-widening-cast lint
  W0211, the manual-unwrap-or lint W0212, the unknown-build-define warning
  W0213). With them go the seventeen `# Deprecated` doc marks in std (the
  test suite's free-function wrappers and json's byte helpers stay as
  ordinary wrappers over the method surface). The deprecation lint returns
  with the 0.1.0 freeze, when there is a published surface to deprecate
  against.

- **the Chinese changelog and spec twins** — `CHANGELOG.zh.md`, the
  `spec/zh/` directory and the site's Chinese bodies for `/changelog`,
  `/docs/spec` and `/docs/spec/style` go away: the repository's documents
  exist in English alone, and a parallel translation is a second copy that
  drifts and re-measures with every landing. The site's language switch
  keeps translating every page's chrome and copy layer; those three bodies
  now stay English under either chrome, and the heading-hash, slug-parity
  and bullet-count pins that held the twins together leave with them.

### Changed

- **std/regex's search scratch is built once per `Regex`** — the Pike
  VM's scratch (the prog-x-slots working memory) rides on the compiled
  `Regex` instead of being rebuilt by every public call: `isMatch` pays
  1 allocation per call instead of 9, `find` 4 instead of 12, `findAll`
  8 instead of 16, `replaceAll` 38 instead of 46 (std/memory's allocator
  counters, deterministic and engine-independent). Correctness is
  unchanged — every battery row is byte-identical; the engine never
  calls user code, so one `Regex` has at most one driver and the reuse
  needs no pool.

### Fixed

- **the wide-array disposal walk leaked its element buffers** — an
  `Array[f64]`/`Array[i64]` (and the other wide-element arrays) grown to
  its large-class capacity leaked its buffer on drop: the walk stated
  the small class's byte width, so the exact-class free lists never saw
  the block back (818 pages leaked per 20,000 create/fill/drop cycles
  against the `Array[i32]` twin's 0). The disposal walk now names each
  array's element width through the one tag function every
  array-building site shares, the GC shape table carries the wide tag,
  and the leak probe's 20k churn cycle reports 0 pages.
- **the compile cache no longer answers green from a compiler build its
  key never saw** — `.rho-cache/` keyed its entries on the toolchain
  version and the compiler's ABI pair, and neither moves while a
  development iteration rebuilds `@play-rho/compiler` in place, so a
  lane that edited the compiler and re-ran the CLI could watch the cache
  serve every compile from a pre-change entry as if fresh. The key now
  carries the compiler build identity: a content hash over the emitted
  `.js` tree of the compiler build the process actually resolved (198
  files, ~7.5 MB, single-digit milliseconds warm beside the pipeline
  load the same invocation pays on a miss), located through
  `import.meta.resolve` and hashed from disk without importing anything
  — the light-bootstrap law holds, so `--version`, `--help` and the
  error paths never pay the pass — computed at the process's first cache
  open and held for the process (one process loads one compiler build).
  The hash is content, not stat: an incremental rebuild that emits
  identical bytes keeps its entries, and the identity cannot be forged
  the way a timestamp can. Every compiler rebuild orphans the previous
  build's entries whole (the prune's whole-generation law ages them
  off), and the law rides every host through the shared cache with no
  per-host changes — the CLI's build/run/test/dts arms and the vite,
  esbuild and webpack plugins, whose only compiles are the shared
  cache's miss arms. A build the identity cannot attest (the resolution
  fails, `dist/src` is missing, a file will not read) is fail-closed: it
  serves nothing and records nothing rather than guess. The pins drive
  the real cache end to end: a planted pre-change entry poisoned with
  sentinel bytes never answers after the compiler tree changes (the run
  compiles and prints the program), the same entry answers again once
  the tree reads as it did at the prime (the identity is a hash, not a
  timestamp), and a metadata-only touch of the compiler tree keeps the
  warm law intact.

## [0.1.0] - 2026-12-11

The first language release. rho was restarted from scratch — the two earlier lines of
the project are kept on the branches `backup/first-pass` and `backup/second-pass` — and
this entry describes the language and tools as they stand after that restart. The
toolchain packages are prepared for npm — `@play-rho/compiler`, `@play-rho/cli`,
`@play-rho/vite-plugin` and the rest — with a pack-level release gate proving the
installed flow end to end.

### Added

- **Compiler** (`@play-rho/compiler`): a lexer with source spans, an error-recovering
  parser, a type checker with exhaustiveness checks, a mid-level IR, deterministic
  reference counting inserted by its own pass and checked statically, and a WebAssembly
  emitter over linear memory with 8-byte object headers for strong and weak counts.
- **Language**:
  - Functions and recursion; `let` and `let mut`; assignment and every compound
    assignment: `+=`, `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `<<=`, `>>=`.
  - `if`, `else if`, `else` and block expressions; `while`, `break`, `continue`;
    `for` loops over exclusive (`a..b`) and inclusive (`a..=b`) ranges — exact at
    `i64`'s bounds — and over `Array[T]`, with immutable loop variables.
  - `i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char`, `string` and `unit`. `byte` is
    unsigned 8-bit: every arithmetic result is masked to the low 8 bits and `>>` shifts
    in zeros. Integer literals take `_` separators and range-checked type suffixes.
  - Bitwise `&`, `|`, `^`, `<<`, `>>` with a documented precedence order, and `as` casts
    between the numeric types and `char`/`byte`; float-to-int casts truncate toward zero
    and saturate instead of wrapping, float-to-byte clamps to 0..255.
  - `struct`, including generic `struct Name[T]`; `enum` with zero, one or several
    payloads per variant, including generic and recursive enums; exhaustive `match` over
    enum values (nested payload patterns included) and over `i32`, `i64`, `byte`,
    `char`, `string`, `bool` and float literals.
  - Match patterns: or-patterns, arm guards `pat if cond => body` (a false guard falls
    through; guarded arms never count toward exhaustiveness), struct patterns (every
    field listed by name, any order; no `..` rest), range patterns over `i32`, `i64`,
    `byte` and `char`, and `match` over `f32`/`f64` scrutinees with literal float
    patterns (NaN matches no literal; floats and ranges always need a wildcard arm).
  - `trait` and `impl Trait for Type` for concrete types, inherent `impl` blocks
    including generic ones, and compile-time method calls.
  - Trait bounds on generic functions and generic struct/enum type parameters, with
    `+`-separated trait lists; a method call on the parameter dispatches statically to
    that impl — no vtables and no dynamic dispatch.
  - Generic functions with type arguments always inferred from arguments and
    annotations; per-instantiation type checking; an instantiation-depth guard.
  - Closures and function types: `fn(x: i32) -> i32 { ... }` expressions, `(A, B) -> R`
    types in annotations, struct fields, enum payloads and collection elements; bare
    function names as values; captures are by value, except that a captured `let mut`
    variable becomes a shared heap cell.
  - Method values: `h.op` evaluates to a function value over a by-value copy of the
    receiver taken at creation; heap receivers move into the method value and the
    original binding becomes unusable.
  - Mutable captures: a `let mut` variable captured by any closure is boxed into a
    shared heap cell; the closure and the enclosing function observe each other's
    writes; a declaration inside a loop body allocates a fresh cell per iteration.
  - Built-in `Option[T]`, `Result[T, E]` and the `?` operator.
  - Iteration over collections: `for` accepts `Set[T]` (snapshotted at loop entry) and
    `Bytes`; `Map.keys()` and `Map.values()` return snapshot arrays. Hash-table visit
    order is slot order and therefore unspecified.
  - `Array[T]`; `Map[K, V]` and `Set[T]` as hash tables with `remove`, with keys
    (and Set elements) restricted to `string`/`i32`/`i64`/`byte`/`char`/`bool`;
    `Bytes`; `weak[T]` with `weak_new` and `weak_upgrade`.
  - String concatenation with `+`, interpolation `"${expr}"` for the primitive types,
    string equality and byte-wise `.len()`.
  - Printing: `print`, `println`, `eprint` and `eprintln` over WASI preview1
    `fd_write`, with shortest round-trip float formatting and no exponent notation.
  - Input: `read_line()` over WASI preview1 `fd_read` — one line of stdin per call,
    the newline (and a preceding carriage return) stripped, the empty string at end of
    input.
  - Multi-file programs: `import "vector.rho";` pulls in a file relative to the
    importing file's directory; the file's stem names the module and every imported
    item is used qualified (`vector.Item`). Nothing is re-exported — not
    transitively; cycles are compile errors naming the chain; the root file owns
    `main`.
  - The entry point is validated: `main` takes no parameters and returns `i32`, `i64`
    or `unit`; a module without `main` is still accepted as a library.
- **Command line** (`@play-rho/cli`): `rho build`, `rho check`, `rho run` (on Node.js,
  or on `wasmtime` with `--wasmtime`) and `rho fmt`. Both run paths exit with the
  status `main()` returned, truncated to 0..255, and pipe stdin to `read_line()`.
- **Language server** (`@play-rho/lsp`): diagnostics, hover, go to definition, completion
  and document symbols over stdio, with no runtime dependencies.
- **Playground** (`@play-rho/playground` and the website): edit, run and share programs
  in the browser; programs run in a worker with a time limit, so an endless loop cannot
  freeze the page.
- **Website** (`@play-rho/site`): the landing page and the playground, published to
  GitHub Pages by a workflow.
- **VS Code extension** (`@play-rho/vscode`): syntax highlighting and a language-server
  client. Not yet published to the Marketplace.
- **Examples** (`examples/`): the showcased programs in one place, each compiled and run
  by the test suite against the result stated in its `// expect:` header, and canonical
  formatting.
- Ordering comparisons on user types through the `Cmp` operator trait —
  `impl Cmp for V { fn cmp(self, other: V) -> i32 }` provides `<`, `<=`, `>` and
  `>=`: the method returns a negative value when `self` orders before `other`, zero on
  a tie, positive after (`a < b` is `a.cmp(b) < 0`; the operators read only the sign).
  Tuples stay equality-only, primitives keep their built-in comparisons, and an
  inherent `cmp` does not satisfy the operator.
- Compound assignment on overloaded operator types — `x += y` lowers to the binary
  operator's impl call with the result assigned back (the same mutability law as plain
  assignment; primitives and strings keep their builtin fast paths; a user type
  without the impl gets a pointed diagnostic).
- Manifest-based projects in the CLI — a `rho.toml` file (`[package]` with `name`,
  `version`, `entry`) that `rho build`, `rho run` and `rho test` find by walking up
  from the working directory; the manifest parser is a small vendored TOML subset with
  positioned errors.
- `rho init <dir>` (alias `rho new`) scaffolds a hello-world project; it refuses a
  non-empty directory without `--force`.
- `rho package` writes a deterministic archive (`target/package/<name>-<version>.zip`)
  containing the compiled module, the manifest, and exactly the sources that produced
  it — repeated runs of the same sources produce byte-identical zips.
- `rho test` and `rho fmt` searches skip `target/`.
- Strings can be taken apart: `for c in s`, `s.chars()`, `s.char_at(i)` (None out of
  range — never a trap), and `s.chars_count()`; decoding applies one law everywhere:
  each byte that cannot join a well-formed UTF-8 sequence yields one U+FFFD and
  consumes exactly one byte.
- `Bytes` work as `Map` keys and `Set` elements: they hash and compare by content, and
  they are mutable — a key pushed to after insertion stays reachable only under its old
  content.
- `rho test`: a test runner for the `// expect:` / `// expect-print:` header
  convention — with no paths it discovers every `*.test.rho`; the exit status is 0 only
  when everything passed. `--wasmtime` runs the same checks through an external
  wasmtime (only values in the low byte are checkable there).
- `rho fmt` takes any number of paths and directories; a file holding a comment the
  formatter cannot place is left untouched with a warning — no comment is ever dropped;
  `--check` exits 1 when any file is unformatted.
- Self-tail-recursion elimination — a function whose recursive calls are all tail
  calls is rewritten into a loop, so a tail-recursive run of N iterations uses one Wasm
  stack frame instead of N; the pass bails per function (keeping correct plain
  recursion) when a parameter is captured by a closure or a self call sits in non-tail
  position.
- The playground editor has the language server's analysis behind it —
  `@play-rho/lsp` publishes a `./analysis` entry (the pure, Node-free half of the
  server), and `@play-rho/playground` gains `createLanguageService(api)`:
  completions, hover, document symbols and diagnostics over one cached analysis pass.
- The playground page shows a document outline beside the editor (functions, structs,
  enums, traits and impl blocks), refreshed by the same debounced check pass; clicking
  an entry selects the declaration's name.
- Rename, references and formatting in `rho-lsp` — `textDocument/references`,
  `prepareRename`, `rename` and `formatting`; rename is single-document, and a comment
  that would have to move leaves the text untouched.
- A JSON tool written in rho, under `demo/`: a parser producing positioned error
  values, a canonical serializer (byte-sorted members, shortest round-trip floats), and
  structural equality — no recursion anywhere, 5,000-deep documents round-trip.
- Occurrence highlighting and type-aware completions in the editor —
  `textDocument/documentHighlight` (read/write classified), and completions after `.`
  resolve the receiver's type and offer what it actually has.
- Match struct patterns accept a `..` rest pattern — `Point { x, .. }` matches by
  naming a subset of fields; `.. name` is a compile error because a rest cannot bind;
  a struct pattern with `..` counts toward exhaustiveness when every named field
  pattern covers its field type.
- The VS Code extension is validated inside a real editor host (`pnpm --filter rho
  smoke`, opt-in via `RHO_VSCODE_SMOKE=1`), and headless suites cover the
  server-resolution logic and the wire protocol over real stdio frames.
- The out-of-memory contract is stated where the runtime is documented and pinned by
  tests: every allocation is attempted before the state changes it enables, so no
  half-mutated collection exists when the host throw ends the wasm call; an aborted
  instance keeps no recoverable state — a fresh instantiation is the only response.
- Two showcased examples: `examples/13-trait-bounds.rho` and
  `examples/14-match-guards.rho`; five more: `15-shared-captures`, `16-struct-patterns`,
  `17-sets-bytes-maps`, `18-read-line`, and `19-tail-recursion`.

### Changed

- Freed heap blocks are recycled through size-class free lists instead of being left
  to the bump pointer — churn-shaped programs peak at their live set instead of their
  cumulative allocations; `__rho_live_objects` keeps counting allocated-but-not-yet-
  recycled blocks, so exit-time leak checks are unchanged.
- Linear memory grows geometrically (short plus half the current size), so
  allocation-heavy loops grow in a few large steps; peak linear memory can rise (up to
  roughly 1.5x on the measured probes) in exchange for much less time spent growing.
- A failed memory growth is a clean runtime error instead of a bare trap: every module
  imports a `rho.oom` host function, `instantiateRho` surfaces it by throwing
  `RhoOOM("out of memory")`, and `rho run` prints `out of memory` and exits 1.
- The compiler builds modules measurably faster with about half the transient memory
  (the binary emitter writes into a doubling `Uint8Array` with typed writes).
- String literals are static immortal pool objects (dup/drop are no-ops on them), and
  string interpolation folds its pieces into one n-ary concatenation instead of a left
  fold that allocated at every step.
- String hashing reads words at a time; the hash value changes — nothing persists
  across compilations.
- `Map` and `Set` lookups go through a real hash table (FNV-1a hashing over open
  addressing) instead of a linear scan.
- Float formatting produces the shortest decimal that round-trips and never uses an
  exponent: `1.0` prints as `1`, `3.5` as `3.5`, and `1e21` spells out every digit.
- `rho build` creates the directory of its output path; `rho fmt` reports syntax
  errors instead of silently leaving the file as it was.
- `rho run --wasmtime` executes the module as a WASI command through a generated
  `_start` export; both run paths relay `main()`'s return as the process exit status
  (truncated to 0..255; wasmtime refuses to relay statuses of 126..255).
- The `Structs and traits` showcase (`examples/02`) goes one step past the direct
  method call: a `charge(p: dyn Payable)` parameter takes any value that implements
  the trait.
- The four public packages carry complete npm metadata (MIT license, engines node >=
  24, `files` whitelist, `sideEffects: false`, `prepublishOnly`); internal dependencies
  use the `workspace:^` protocol, rewritten to published `^0.1.0` ranges on pack.
- Dynamic dispatch: `dyn Trait` trait objects — `expr as dyn Trait` (or the same
  upcast implicit at annotated bindings, assignments, arguments, returns, fields and
  collection elements) boxes a value into a heap object carrying a vtable plus the
  value; method calls dispatch at run time to the concrete impl. Unsupported in 0.1:
  downcasting, sub-trait upcasts, boxing scalars, and method values on trait objects.
- Tuples: fixed-size immutable product types written `(a, b)` in every type position;
  elements are positional (`t.0`, nested chains included), destructured by `let (a, b)
  = t`, and matched with tuple patterns; `==`/`!=` compare element-wise when every
  element type supports equality; there are no single-element tuples (`(x)` is just
  `x`).
- Operator overloading through thirteen predefined traits: `Add`, `Sub`, `Mul`, `Div`,
  `Rem`, `Neg`, `BitAnd`, `BitOr`, `BitXor`, `Shl`, `Shr`, `Eq` and `Cmp` — the
  operator dispatches at compile time to the impl's monomorphized method; primitives
  keep their built-in operators (an operator-trait impl targeting a primitive is
  rejected).
- `for` directly over a `Map[K, V]`: `for (k, v) in m` iterates one snapshot of the
  table's live entries taken at loop entry; mutating the map inside the body is safe
  because of the snapshot law; the visit order is deliberately unspecified.
- LSP: tuple element access completes its positional fields, hovers as
  `(field) (i32, string).0: i32`, and destructured `let`/`for` bindings appear in
  completions.
- `examples/21-tuples-and-operators.rho` — tuple destructuring, `for` over a `Map`,
  and `Add`/`Eq` impls.
- A full diagnostic census and quality pass — every diagnostic site is enumerated and
  every distinct message exercised and pinned by a test; three drifted wordings were
  aligned; and the diagnostic limit: a phase stops reporting after 100 diagnostics and
  appends one E0008 note.
- Two unreachable diagnostics were removed ("integer literal cannot use 'f32' suffix"
  and its 'f64' twin could never fire); the spec gained a "Diagnostics" appendix.
- The VS Code extension's package name is now `rho` (publisher `play-rho`), so the
  extension id is `play-rho.rho` — the npm-scoped name leaked into an invalid
  Marketplace id.

### Fixed

- `rho fmt` dropped every comment when it rewrote a file — it now keeps comments, and
  leaves a file untouched when it cannot place a comment without moving it.
- `import` declarations were parsed and then silently ignored — the checker now
  rejects them with a message.
- `rho run --wasmtime` left its temporary module behind on every run — removed now, on
  every exit path.
- Map and Set lookups leaked one heap reference per lookup; programs end with zero
  live objects again.
- A `while` loop in a function returning `unit` mis-balanced reference counts across
  iterations.
- A `0byte` literal failed to lex (read as a binary-literal prefix); integer literals
  with a type suffix were not range-checked against it (`256byte` and
  `9_223_372_036_854_775_808i64` are compile errors now).
- The CLI silently ignored misspelled or unknown flags — every command now rejects
  them, naming the accepted flags.
- An i64 `main()`'s return value was dropped from the Node.js exit status.
- The VS Code extension's "Restart Language Server" command broke the new session.
- String interpolation ended its body at the first `}` instead of the matching one —
  braces are depth-counted now, and braces inside nested string/character literals and
  comments never count.
- A numeric suffix after a hex literal mis-lexed (`0xFFbyte` failed with a nonsense
  diagnostic, `0xFFf64` silently lexed as a plain hex integer); a whole-word suffix now
  ends the hex digit run.
- Deeply nested source overflowed the parser's JavaScript stack with a raw
  `RangeError` — the parser now enforces a nesting-depth limit and reports deep
  constructs as a normal compile error.
- The language server exited on a pathological `didOpen`/`didChange` — errors from
  notifications are now reported to the client and the server keeps serving.
- A trait's bare name written where a type is expected was reported as `unknown type`
  — the message now says the name is a trait and names both spellings (`dyn Payable`,
  or the bound `[T: Payable]`).
- Completion offered a trait's bare name wherever the cursor stood — the server now
  reads the position (types only in type positions, trait names after `dyn`, in a
  bound and after `impl`, cast targets in a cast).
- The playground editor did not indent — a bracket-following rule now answers Enter, a
  closing bracket typed at the start of a line, and the re-indent command.
- `Array[f32]` and f32 map values failed to instantiate at all (the lowerer passed
  f32-typed values straight into the word-slot runtime helpers); the lowerer now
  reinterprets the bits at every collection call boundary. Map keys and Set elements
  stay non-float by the hashability law.
- The runtime UTF-8 decoder rejected `EE`/`EF` lead bytes whose second byte is
  `A0`..`BF` (the surrogate-exclusion law applies to the `ED` lead only) — U+FEFF and
  all of U+F000..U+FFFF decoded as replacement characters.
- A trait or impl method whose first parameter is not `self` compiled, and the first
  call on it crashed the checker; such methods are now rejected with a pointed
  diagnostic. Found by the seeded fuzz (`tools/fuzz.mjs`), which this release also
  adds.
- Printing or interpolating any `char` above U+007F emitted invalid UTF-8 (the helper
  built continuation bytes without masking the low six bits).
- A shadowing declaration's initializer read the new binding instead of the one it
  shadows (`let x = 1; let x = x + 1;` bound 1) — lowering now declares after the
  initializer evaluates.
- A leading UTF-8 BOM made a file fail to compile, and `rho fmt` refused to format it
  — the tokenizer now skips one leading BOM (a BOM anywhere else stays an error).
- Lexer and parser diagnostics echoed raw control characters into their messages —
  the text is escaped as `\u{XXXX}` now.
- `0b12` and `0b2` produced misleading syntax errors — they now report the digit run
  properly.
- Dropping a deeply nested value crashed the compiled program (`rho_drop` disposed a
  dying object's payload by one recursive call per heap child, crashing past roughly
  7,600 levels) — the disposal walk is now iterative, so freeing depth is bounded by
  linear memory.
- A `match` with many arms (~1000-2000) crashed the compiler's lowering pass with a
  `RangeError` — lowering now assembles the dispatch chain bottom-up, so lowering, RC
  insertion, verification and emission stay linear in the arm count; the IR walkers
  behind that chain are depth-safe too.
- A pattern binding from one `match` arm could shadow an outer variable inside a
  later arm's body — arm scopes now close with their arm.
- Compiled modules carried every fixed runtime helper whether or not the program used
  them (a hello-world was 7.4 KB) — the emitter now includes a helper only when the
  lowered program can reach it (hello-world is ~2.2 KB).
- String interpolation formatted every scalar piece through its string formatter and
  a fresh heap temporary — integer, `byte` and `char` pieces now ride raw values
  written straight into the result buffer (an interpolation-heavy loop runs 22-43%
  faster).
- Tail calls in non-final block-shaped `match` arms were not eliminated — the
  arm-skip suffix is now recognized as a transparent skip under a provable
  flag-write discipline, so 1,000,000-deep recursion through a match arm runs in
  constant stack.
- Formatting `i64`'s minimum through interpolation printed a trailing `(` instead of
  the final `8` (an opcode constant was mislabeled) — the extremes are pinned by
  tests.
- `print`, `println`, `eprint` and `eprintln` of an integer, `byte` or `char`
  formatted through a heap string and two writes per call — dedicated runtime helpers
  now stage the digits plus the newline in a small scratch area and issue one
  `fd_write` per call.
- User functions nothing reachable calls were emitted into every module —
  reachability now runs over the merged program at emit time (a module with 400 dead
  helpers compiles to the same bytes as without them).
- The `?` operator refused to compile with any aggregate payload (the success arm
  homed the unwrapped payload to the desugar's inner branch frame while its consumer
  lived in the function's frame) — the desugar now pre-declares the destination in
  the enclosing frame.
- A numeric literal whose digit run is only separators (`0x_`, `0b_`, `1e_`) was
  silently accepted as a number — they are now the errors the code always intended.
- Character literals now validate escape sequences exactly like string literals
  (`'\q'` and `'\xZZ'` are compile errors instead of silently evaluating).
- Unqualified `None` stopped resolving when a struct field or enum payload type
  mentioned `Option[..]` — only a user enum with its own `None` variant now shadows
  the bare name.
- Weak cycles are collected cleanly — a struct that held a `weak[T]` to itself
  retired its block twice at drop time (leaving `__rho_live_objects()` at -1); the
  drop now snapshots `weak_rc` before disposal.
- A heap object's strong count now tracks the source program's last use — field reads
  and assignments ran through compiler-owned copies that lived until scope end, so
  `weak_upgrade` still found an object after the program's last strong reference was
  reassigned away.
- The VS Code extension client tears its language server down safely — `stop()` now
  claims the child process first, so a dispose racing `deactivate` can no longer send
  a second `shutdown`/`exit` into a replacement server.

### Known limitations

See [README, Status](README.md#status). In short: guards, range patterns and float
literals never satisfy exhaustiveness.
