# rho — what remains

Status: pre-0.1.0. Nothing is published, so every item here may break syntax
and semantics until the first published line. Numbers are never reused.

**This file is an implementation reference, nothing else.** It is the list
of work not yet done, written so an implementer can land each item whole.
It keeps no record of what is done: an item leaves this file in the commit
that meets its acceptance, and nothing here says "landed", "stands" or
"in flight" beyond the lane names in the Order section. The law lives in the
standard documents only — `spec/` for the language, the ABI, the style and
the versions; `docs/` for the gates, the status and the errors; `lab/results/`
for the measurements — and those are the files this project maintains. A
landing writes its law into the spec and its numbers into a record, then
deletes its item; it never summarizes itself here. Nothing outside this file
may cite a todo item: no "item 52" in a spec chapter, a lab note, a source
comment or a test name — a document that needs the law states the law, and
points at the spec section that holds it.

Revision 2026-12-24 — the first-library milestone. The positioning charter is
general-purpose and host-open (`spec/charter.md`): JavaScript/TypeScript
libraries with a first-class browser experience are the first stage, Node
works with the same package, and wasmtime/component and other hosts follow
through their own artifacts. The 0.1.0 milestone is a usable library
toolchain — write a rho library, publish it to npm, call it from JS/TS
without knowing rho exists — not a language freeze. A 1.0 target is not
planned here. Formats are added one library item at a time when started;
no format list is scheduled in this file.

Working rules for every item:

- One item per landed whole, `pnpm build && pnpm test` green, `master` merged
  first: an item too large for one commit names its slices in its own text,
  each slice green, reversible and merged in order, and the item leaves when
  the last slice lands.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index turns red when a change skips the docs.
- Each item is written as **Why** (the observation that makes it a problem),
  **Change** (the rule to implement) and **Acceptance** (the test that proves
  it) — the present tense describes the tree before the item, never after.
- A feature is called working only when a test compiles and runs it; a
  performance lever lands with its A/B record under `lab/results/`; a refusal
  lands with its diagnostic, its fix and its page in `docs/errors.md`.
- The landing commit deletes the item, writes the law into `spec/` (and the
  site's spec port), the measurement into `lab/results/`, and the decision —
  if the item settled one — into `spec/charter.md` or the reference chapter it
  belongs to, and removes every "item NN" pointer the work touched.
- An item in flight names its lane in the Order section; the lane's merge
  deletes the item, it does not annotate it.

## Language

### 140. Remove `use`: `import` is the one module binding

**Why.** `use graphics.linalg.transform as xf;` and
`import "graphics/linalg/transform" as xf;` bind a module for the same
purpose through two grammars, two resolver paths, two formatter shapes and
two diagnostic voices. Only four rho files still write `use` — two project
files under `examples/projects/linalg` and the syntax fixtures
`use-path-alias.rho` and `cfg-target.rho` — while the rest of the tree and
the standard library use `import`. Keeping both spellings past 0.1.0 makes
a free choice look semantic and turns a later removal into a breaking
change.

**Change.** Make `import` the only module-binding declaration and leave no
trace that another one ever existed: no migration diagnostic, no
compatibility parser, no tombstone comment, no refusal fixture and no
"removed" note. Convert the four existing declaration sites to `import`
(aliases via `as`) and rewrite their comments and tests as if they had
always used it. Remove `UseDecl` from the AST, parser, formatter, project
loader, checker, monomorphizer, real-time walk and every other consumer;
delete the lexer keyword and reserved-word entries so `use` is an
ordinary identifier with no special meaning. Remove the dotted-module
binding section from the reference, the syntax-index row and its fixture
and inventory entry, the tree-sitter grammar production, playground and
site copy, keyword lists, generated references and all explanatory
comments that mention that spelling. State only that imports are the one
module-binding form. The final changelog carries no entry for the removed
form, and the final single-commit cleanup leaves no historical mention in
the tracked tree.

**Acceptance.** Every former declaration site compiles and runs through
`import`/`import ... as`; `use` is accepted as a normal identifier and
`use graphics.linalg.transform as xf;` is not a declaration; the syntax
inventory, tree-sitter grammar and lockstep corpus, keyword and
reserved-word tests, formatter, generated references, site pages and
playground contain no module-binding `use` row, keyword, branch or
comment; a repository census finds no reference to the former dotted
binding in tracked source, comments, tests, specs or docs; the full suite
and formatter-clean checks stay green.

### 141. Canonical bare constructors, style lint and migration

**Why.** The checker already resolves bare `Some`, `None`, `Ok` and `Err`
by expected type, shadows them behind a user function or enum variant and
asks for the qualified spelling only when explicit type arguments or no
expected type leave no answer. The style guide never states that rule and
the syntax index, README, most examples and most rho sources still spell
the qualified forms — 5,123 qualified `Result.Ok`/`Result.Err` and 1,103
qualified `Option.Some`/`Option.None` occurrences against roughly 963
bare calls at the 2026-12-25 snapshot. The shorthand therefore reads as a
hidden alternative instead of the language's normal spelling, and the
editor offers no hint that one exists.

**Change.** Make the bare form the documented canonical spelling: when
the expected type is the built-in `Option` or `Result`, write
`Some`/`None`/`Ok`/`Err`; use `Option.Some[...]`, `Result.Ok[...]` and
their kin only for explicit type arguments, disambiguation or positions
without an expected type. Add a style warning beside the naming lints
when a qualified built-in constructor is written where the checker can
prove the bare form resolves to the same constructor, with a quick fix
that rewrites the path only. The lint stays quiet for shadowed names,
explicit type arguments and spellings whose qualification is load-bearing;
the formatter never rewrites identifiers. Migrate every existing
user-facing occurrence to the canonical form: all rho code in std,
rho-libs, demos, showcase and example projects; compiler templates and
scaffolds; CLI/checker diagnostics and suggested fixes; LSP hover,
completion and quick-fix text; playground snippets; tests and golden
output; README/doc fences and generated site copy. Qualification stays
only where it is load-bearing (explicit type arguments, no expected type,
user shadowing, or compiler-internal code generation that has no
expectation to learn from). Rewrite comments and prose that present the
qualified spelling as the ordinary form. Add a guide
section stating the expected-type rule, the shadowing exception and the
qualified fallbacks.

**Acceptance.** The style guide and guide state the canonical rule and
both fallbacks; the syntax index's Option/Result rows show the bare
spellings; the qualified forms remain accepted and tested for explicit
type arguments, no expected type and user-defined shadowing names; the
new warning fires on each of the four built-in constructors where bare
resolution is equivalent and stays silent on every exception, and its LSP
quick fix produces formatter-clean, compiling code; a repository census
shows no replaceable qualified constructor left in rho sources, tests,
examples, docs, diagnostics, LSP strings or generated templates; compiler,
LSP, playground and formatter suites stay green.

### 142. `let ... else` early-exit bindings

**Why.** Unwrapping one refutable pattern and leaving the function on a
miss is now written as a `match` or nested `if let`, even though `?`
handles only the built-in `Result` and same-kind `Option` cases. Custom
enums, loops with `break`/`continue`, and failure paths that log or map
the value still pay the whole match ladder for one guard. Rust's
`let ... else` and Swift's `guard let ... else` show the early-exit
binding shape without adding a new expression form.

**Change.** Add the statement form
`let PATTERN = EXPRESSION else { BLOCK };` where `PATTERN` is refutable.
`EXPRESSION` is evaluated once. On a match, its bindings enter the
enclosing block after the statement and stay available to the end of that
block exactly as an ordinary `let`'s bindings do. On a miss the `else`
block runs with the pattern's bindings absent from scope; it must
diverge through `return`, `break`, `continue`, a trap or a never-returning
call, and normal completion of the block is a compile error. Otherwise
the statement behaves as an ordinary `let` for mutability, definite
initialization, move checking, RC insertion and drop order. The formatter,
tree-sitter grammar, syntax index, playground and reference teach it
beside `if let` and `while let`; `?` keeps its present Result/Option law.
Rewrite existing std, rho-libs, example and guide code that uses a whole
`match` or `if let` solely to unwrap one refutable pattern and leave on a
miss into this form where it reads more directly; leave exhaustive
matches, value-producing conditionals and cases with materially different
arms alone.

**Acceptance.** Compiling and running rho suites cover `Option`, `Result`
and a custom generic enum; bindings are usable in following statements
and refused inside the `else` block; `return`, `break`, `continue`, trap
and never-returning calls in `else` type-check while fall-through is
refused; a multi-binding pattern and nested pattern bind every name
correctly; the expression is evaluated once and its side effects and drop
count run once per execution; moved payloads and RC balances stay exact
on both paths including from inside loops; formatter round-trips the
canonical shape; syntax-index, tree-sitter lockstep, playground and
reference tests stay green.

## Toolchain, libraries and distribution

### 118. The engine matrix's first green composite run

**Why.** The repository's GitHub Actions has never run a workflow — no
run is registered. The four legs in
`.github/workflows/engine-matrix.yml` (the Chrome, Firefox and Safari
contract jobs and the nightly JSC bench) exist, and their local
equivalents answer where a machine can — the Chrome contract suite
green, the bench measuring JSC with SpiderMonkey skipping by name, the
Firefox leg skipping by name without a browser, the Safari leg failing
loudly with its one-line cure (`safaridriver --enable`) — but no
composite run has ever answered them, and `docs/engine-matrix.md`'s
Firefox row publishes its cells from the first green run.

**Change.** The workflows ride the repository's first pushed state and
the legs answer on the composite: the three browser jobs and the nightly
bench run green (SpiderMonkey stays out — Mozilla ships no official
prebuilt `jsshell` for the runners), the bench record uploads as its
per-commit artifact, and the Firefox cells land in
`docs/engine-matrix.md` from the green run.

**Acceptance.** The workflow's runs are green on the composite —
`chrome-contract`, `firefox-contract`, `safari-contract` and the nightly
`jsc-bench` — with the bench record uploaded as the
`engine-startup-<commit>` artifact and the Firefox row's cells published

### 139. Proposal — ordinary rho packages, explicit dependencies and explicit hosts

**Status.** Revised proposal for owner review; implementation begins only
after acceptance. The core is slices 139a–139e: make std and
`@rho-libs/*` ordinary npm packages, keep `rho.toml` as the authoring
manifest and generate its npm publication projection, remove compiler
privilege inferred from names, delete every implicit injection and copied
tree, and debug rho-source projects through the same resolver. Explicit
`extern` declarations, typed host injection and `rho build --lib` already
carry JS/TS interop; hardening and mixed-package production (139f) and
automatic binding (139g) are follow-ups over the same model, not gates
on the cutover.

**Why.** The present split makes libraries part of the toolchain
distribution instead of ordinary packages. `std/` is the only real std
source tree while `packages/std` carries 64 tracked copies regenerated by
`copy-std.mjs`; `packages/cli/rho-libs` carries 73 more generated copies
and `packages/cli/std` is an ignored generated copy. CLI, LSP, watch,
`rho package`, declaration writing and every bundler plugin locate those
copies through `builtinStdRoot`, `builtinLibRoots`, `withBuiltinStd`,
`withBuiltinPackages`, `resolvedStdDependency`, `installedStdRoot` and
the `builtin` flag. The host therefore injects std and every `@rho-libs`
package even when the project declared neither, contradicts the
on-demand library documentation, and gives the CLI a different dependency
graph from npm. The canonical `@rho-libs/*` sources already live under
`packages/rho-libs/*`, but at their package roots with npm metadata that
omits `rho.toml`; they are absent from the release catalog and workflow,
and their tarballs omit `rho.toml`, so an installed library loses its
transitive routing.

The split also leaks into language semantics. The compiler grants
internal primitives to any dependency routed as `std` and to std files
named `stream.rho`, `fs.rho`, `clock.rho` and `net.rho`; unwind recognizes
process exit by matching `process.procExitHost`, and lint privileges ride
the same std roots. A user-written std under another route cannot
implement the same library, while a path merely ending in
`std/stream.rho` can obtain raw access. LSP maintains a second, reduced
manifest scanner that does not parse quoted scoped keys; DAP compiles one
source string; VS Code watches only `.rho`; and Vite redirects every
installed package carrying a `rho` marker in `package.json` through its
rho loader, bypassing ordinary `exports`.

The target is one ordinary package system: npm transports packages, a
rho project or package is marked by `rho.toml`, a package without
`rho.toml` is for JS/TS only, rho and TS sources may share `src/`, every
dependency is explicit, and every host that resolves packages consumes
one resolved scope graph. rho and JS/TS meet through explicit boundary
contracts, not ambient discovery.

**Change.**

1. **Kinds and delivery scope.**
   - A *rho project or package* has `rho.toml` at its root. It is always
     importable by rho projects and may additionally expose a JS/TS
     surface. An application with `rho.toml` is a rho project; a
     *publishable rho package* is an npm tarball carrying `rho.toml`, its
     generated `package.json` projection and rho sources. A package with
     rho sources plus a TypeScript host or generated JS facade is still a
     rho package: having a JS/TS surface is a property of its outputs,
     not a third kind.
   - A *JS-only package* has no `rho.toml`. It is consumable only through
     its JS/TS API. It may contain wasm produced by `rho build --lib` with
     rho sources withheld, wasm from another compiler, or pure JS/TS;
     provenance is not part of the contract. rho source imports never
     target it.
   - Only the presence of `rho.toml` in the tarball opts a package into
     rho source consumption. A `.rho` file or a `package.json` marker
     never does. The generated `package.json` `rho` marker is removed;
     wasm's `rho_abi` section remains the canonical ABI record and JS
     consumers resolve only through `exports`.
   - The core cutover delivers two shapes end to end: pure rho source
     packages (`@play-rho/std` and `@rho-libs/*`) and compiled-only
     JS packages from the existing `rho build --lib` flow. A mixed
     package that publishes both rho source and a generated JS facade is
     valid under this taxonomy, but its production workflow is 139f:
     the first landing makes no acceptance claim for it.

2. **Language-neutral layout with a configurable rho source root.**
   - `src/` is the default source root for every rho project or package,
     and the convention for official packages and scaffolds. `rho.toml`
     may set `[package].source` to another relative directory inside the
     package; absolute paths and escapes above the package root are
     refused. There is no reason to force a project with a deliberate
     layout to flatten itself into `src/`.
   - Source roots are read once by the shared resolver and carried as a
     resolved field to CLI, LSP, DAP, bundlers, playground and packaging;
     each consumer must not re-invent source-root discovery. This is why
     allowing the override is cheap: one parser and one resolved value,
     not a separate rule in every tool.
   - Executable projects retain `[package].entry`, manifest-relative and
     defaulting to `<source>/main.rho` (`src/main.rho` for the default
     root). A custom root that wants a different entry names it.
   - The chosen source root may contain `.rho`, `.ts`, `.js`, `.mjs` and
     `.mts` files at the same level. rho loads only `.rho`; TS and
     bundlers load only their languages. `math.rho` and `math.ts` are
     distinct compilation units and never pair implicitly by basename.
     JS/TS trees belong to the package by explicit references from
     `package.json` or a host facade, not by discovery as rho modules.
   - The resolved source root replaces the package root in the existing
     module law. With the default root, dependency route `units` maps
     `import "units/math";` to `src/math.rho` and `import "units/text";`
     to `src/text/mod.rho`; with `source = "rho"` the same imports map
     under `rho/`. `x.rho`, `x/mod.rho` keep their ordinary file-module
     and directory-module meanings. The physical source prefix never
     appears in an import path, and there is no new package-root module.
   - Tests, examples and fixtures are conventionally outside the public
     source root (`tests/`, `examples/`); generated output goes to
     `dist/` or an application's `target/`, not into a source module
     tree. Published rho packages include `rho.toml`, its generated
     `package.json`, the configured rho source tree and any vendored path
     dependencies. Published JS/TS facades point only at compiled
     artifacts, never at source files. Authored mixed packages emit those
     artifacts under `dist/`. Generated public facade `.d.ts` files ship;
     source-side `.rho.d.ts` sidecars, tests, caches and maps not listed
     for publication do not.

3. **`rho.toml` is the authoring manifest; `package.json` is its npm projection.**
   - `rho.toml` is the sole authored authority for rho identity (`name`,
     `version`, description, license), source root, executable entry, rho
     dependencies, rho build options/profiles and target/host build
     settings. It is the file an author edits. It does not describe JS
     exports or JS runtime dependencies: those belong to the JS surface,
     which is `package.json` for a JS-only package and an authored section
     merged with the projection for a mixed package. A local-only
     application may omit identity; a publishable rho package names
     itself here.
   - Dependencies are written only in `rho.toml` `[dependencies]`. The key
     is the import route and the value names the source:

     ```toml
     [dependencies]
     std = { package = "@play-rho/std", version = "^0.1.0" }
     graphics = { package = "@rho-libs/graphics", version = "^0.1.0" }
     words = { version = "^4.0.0" }   # package defaults to the route
     geom = "vendor/geom"             # local path dependency
     ```

     `package` decouples the route from the npm identity, so a user std is
     `std = { package = "@alice/rho-std", version = "^1.0.0" }` without
     relying on scoped-key or alias tricks. `version` is the npm range the
     author writes; rho never resolves or satisfies it. A path dependency
     is resolved in place and need not be installed by npm. A published
     rho package may rely on a path target only when it lies inside the
     package and ships in its tarball; publication refuses an escaping
     path. Routes are unique TOML keys; mapping several routes to one
     package requires their ranges to agree or the projection fails.
   - For a pure rho package, `package.json` is a publication projection,
     not an authored source file. `rho pack`/`publish` regenerates it from
     `rho.toml` into the package staging directory: identity and version;
     `dependencies` keyed by the actual npm package names with their
     ranges; `files` carrying `rho.toml`, the rho source tree, vendored
     path targets, README and LICENSE; no `.rho` export wildcard and no
     `rho` marker. npm and pnpm read that generated artifact; rho's
     compiler, resolver, LSP, DAP, build and test commands never read it
     to decide rho identity, routes or dependencies.
     When a local package manager or workspace tool insists on a manifest
     on disk, `rho sync` may materialize the same projection as a
     generated, ignored/cache artifact. It is overwritten from `rho.toml`
     whenever needed; `rho sync --check` detects stale materialized copies,
     packing ignores them and regenerates from `rho.toml`, and the
     projection is never a second place to author or resolve dependencies.
     Versioning follows the same direction: bump `rho.toml`, regenerate;
     npm commands that rewrite `package.json` fields are not authoritative.
     A JS-only package has no `rho.toml`; its `package.json` is authored
     normally with `name`, `version`, `exports`, `types`, `files` and JS
     dependencies.
   - A mixed package (139f) authors its JS surface in `package.json` and
     receives the rho-owned identity and dependency entries from the same
     projection. How those fields merge and which ones are authored versus
     generated is part of that follow-up, not this landing.
   - npm/pnpm install from the generated projection and lockfile. rho
     never fetches, parses or satisfies semver; the resolver reads
     `rho.toml` for the graph and the installed tree for physical
     locations, while the lockfile records the outcome the package
     manager produced.
   - The resolver maps each `rho.toml` dependency route to its declared
     actual package or path. For a registry package it locates the
     installed package for that actual name through the declaring
     package's Node tree, and returns its canonical `realpath`, physical
     origin (registry, workspace or file), root, source root and readonly
     status. A custom route therefore needs no npm alias:
     `std -> @alice/rho-std` finds `node_modules/@alice/rho-std` whether
     hoisted or nested. Only rho dependencies carrying `rho.toml` enter
     the rho source graph; JS-only packages named in `package.json` stay
     outside it. Each rho dependency resolves its own imports against its
     own `rho.toml`; a transitive package cannot see the root's routes.
     rho adds no replacement or override resolution of its own; package
     manager overrides choose installed bits.

4. **Language/runtime boundary and primitive de-privileging.**
   - The embedded core remains: `core.builtins`, types and methods,
     allocator/RC/object layouts, traps, `print`/`readLine`/`assert`,
     SIMD, WASI preview1 and fixed host extern groups. These are shipped
     by the compiler/runtime, not by `@play-rho/std`.
   - Remove every identity-based privilege: route/name matching for
     `STD_ONLY_PRIMITIVES`, seam access inferred from the four basenames
     under a `std` root, lint privileges folded into those roots, and
     the `process.procExitHost` spelling match. No route, directory,
     filename or package name grants compiler behavior.
   - Atomic operations and memory statistics become documented public
     core builtins. Atomic primitives gain an explicit checker gate on
     the `threads` build feature, so a threads-off build refuses direct
     calls just as it refuses SIMD builtins; dropping `std/atomic` by
     router name is no longer the gate. The remaining implementation
     vocabulary — the container primitives currently gated as std-only
     and the raw memory, allocator, trap and seam operations gated as
     core-only — is provided only by one reserved compiler-owned
     intrinsic module, imported explicitly by rho source under the
     reserved spelling `core/raw`. Its import root is never a package
     route, and the compiler supplies the module identically to project
     and single-file compiles. Official
     std, forks and user-written std use exactly that module. It is unsafe
     implementation vocabulary, not a privilege inferred from identity:
     raw access stays inside the wasm instance's linear memory, while
     host resources remain controlled by the runtime's host groups. If
     untrusted-package compilation later needs a grant, it must be an
     explicit consumer/build policy keyed by canonical package identity;
     a package's self-declared manifest request is not enforcement.
   - Exit becomes the reserved intrinsic `raw_exit` in that module. It
     still lowers to the existing `rho_process.process.procExitHost` host
     import, so the host ABI and embedder contract do not change; the
     compiler recognizes cleanup by intrinsic identity rather than by a
     source-derived import name. A user-level wrapper such as
     `process.exit` may call it; in an unwind build, cleanup survives any
     rho wrapper around that call, while abort builds have no cleanup by
     design.
   - Only W0208 is std-specific. Select it with an explicit
     `rho lint --std-profile` flag passed by std's CI and release
     tooling; W0207, W0209 and W0212 remain general lints. Directory and
     route names select neither lints nor primitives.
   - Host groups (`rho_clock`, `rho_env`, `rho_process`, WebGL, audio,
     etc.) remain fixed ABI capabilities supplied by the runtime or
     embedder. Std modules are ordinary wrappers around them. Required
     namespaces and functions are derived from the compiled module's
     imports/`rho_abi`, never duplicated in a manifest. Explicit imports
     at instantiation may override runtime defaults.

5. **Explicit dependencies and everyday commands.**
   - Use the npm registry directly, including private registries,
     lockfiles, workspaces and vendored tarballs. No rho registry is
     required for installation, and the toolchain never fetches.
     `rho sync` materializes the npm projection only as a generated
     install/workspace artifact; packing and publishing always regenerate
     it from `rho.toml` in staging. Install/update remains the user's or
     CI's package-manager command.
   - Delete every implicit-host helper and option: `builtinStdRoot`,
     `builtinLibRoots`, `resolvedStdDependency`, `resolvedPackageDependencies`,
     `withBuiltinStd`, `withBuiltinPackages`, compiler `installedStdRoot`,
     the `builtin` dependency flag, manifest `std = false` and plugin
     `std?: boolean`. Generic `dependencyUnitsFor` moves into the shared
     resolver as a route/source lookup.
   - A manifest project resolves exactly its declared installed tree. A
     manifest-less single file has an empty dependency graph: relative
     imports, language builtins, host ABI and the reserved compiler
     intrinsic module (`core/raw`) only. An unresolved `std/...` import
     suggests adding the dependency to `rho.toml` and installing it; it
     never falls back to a CLI/LSP copy or a globally installed toolchain.
   - `rho init` and `rho new --lib` write `rho.toml`, declare
     `@play-rho/std` there when the template uses std, sync the derived
     install projection if a package manager needs it, and print the
     package-manager install step.
     Installation stays an explicit user or CI action. `rho test` and
     `rho bench` runners stay independent of std modules.
   - `rho package` remains a rho source archive, not an npm tarball. It
     archives the project's own reachable sources and manifest/lock
     metadata. Registry-backed dependencies, std included, are restored
     from the projected manifest and lockfile by the package manager
     rather than flattened into the archive. A path dependency is
     included only when its target lies inside the archived project root;
     a target outside that root makes `rho package` refuse rather than
     emit an archive that cannot restore. Vendoring arbitrary npm
     packages into an archive, with their nested-version path mapping, is
     not part of the first landing. Builtin-root exclusions disappear
     with the builtins.

6. **Official packages, artifacts and versions.**
   - `@play-rho/std` becomes one ordinary rho package at
     `packages/std`: authored `rho.toml` and `src/`, a pack-time
     generated `package.json` projection, tests and release metadata, with no
     generated rho mirror at its root. Root `std/` is removed after
     `src/` becomes canonical. Its first published surface is rho source
     only; a JS/TS facade is deferred until a concrete boundary-safe API
     exists and would be a separately named compiled package rather than
     an automatic export of every `pub fn`. The projected `package.json`
     has no `exports` entries targeting `.rho` sources, and neither does
     any other pure rho package's.
   - `@rho-libs/*` remain canonical under `packages/rho-libs/*` and move
     their modules to `src/`. All 11 are published as ordinary rho source
     packages with their authored `rho.toml`, pack-time generated
     `package.json` projection, README, LICENSE and sources, in the release catalog and
     pack/workflow tests. They start rho-only; a JS/TS facade is added
     per library only when designed.
     CLI drops its std/rho-libs payload, dependencies on those libraries
     and copy scripts; it depends only on compiler/runtime and its JS
     build tooling.
   - `@play-rho/core` is a private internal runtime identity, not a
     published consumer package. Its code ships through the compiler's
     emitted core, not through npm installation by users.
   - A compiled-only distribution from `rho build --lib` remains a
     JS-only package: the existing artifact set (`<name>.wasm`, JS glue,
     `.d.ts`, `abi.json` where dynamic linking needs it, optional maps)
     with a complete `package.json` whose `exports` target the emitted
     artifacts and which carries no `rho` marker and no `rho.toml`. The
     wasm's `rho_abi` is canonical; `package.json` is not a second ABI
     record. Source provenance is irrelevant to consumers, and rho
     source imports refuse it. The source project's `rho.toml` supplies
     name, version, description and license for the generated consumer
     manifest; the output `package.json` is an artifact, never an
     authoring manifest.
   - Official packages may share the 0.1.x release train while their
     versions are ordinary package semver. No language law ties std's
     version to the compiler's, and a custom std is never required to
     match toolchain versions. Source packages are compiled by the
     installed compiler; compiled wasm keeps the existing ABI/runtime
     compatibility gate. A separate source-package compiler
     compatibility field is not added in this landing.

7. **Interop: explicit boundary now, automatic binding later.**
   - **rho -> JS/TS.** `extern "host"` declarations with boundary-safe
     types remain the explicit ABI. Classes/interfaces become handles
     generated from `.d.ts`; `rho externs from` generates rho declarations
     only. Binding is separate: compiler `typedImports`/`imports`,
     generated glue's typed `imports`, bundler plugins' explicit
     `externs` module for the shapes they support today, or the CLI's
     raw `--extern` shim tables. No arbitrary object or global JS is
     visible in wasm without a declaration, and nothing is auto-loaded.
   - **JS/TS -> rho.** `rho build --lib` generates the typed JS facade
     from explicit exports; only explicit facade exports cross. Node and
     bundler consumers use the package's `exports`, and compiled-only
     JS consumers do not need the rho compiler. Rho closures passed as
     extern `fn` parameters keep their existing callable JS wrapper and
     release rules. Passing JS callbacks into rho exports is not
     supported today; a symmetric ABI is added only if a concrete need
     is accepted later. Existing async extern/`await` and
     Promise-returning exports are unchanged; automatic mapping of TS
     `Promise<T>` is not part of core.
   - **Required hosts are derived.** The compiled import section and
     `rho_abi` name the extern namespaces/functions a module needs; a
     missing binding fails naming that pair. There is no manifest list of
     host modules to drift. A pure rho package used from rho source
     requires its host providers from the final embedder. A compiled-only
     JS package's generated facade supplies its own host wiring as today;
     when a mixed package exists (139f), its compiled facade supplies
     hosts for JS consumers, while rho source consumers still supply the
     final providers.
   - **Future extension — automatic JS/TS host binding.** This is 139g,
     over the same extern ABI. A rho file would name a JS/TS host with
     the ordinary `import` form and a JS/TS extension or exported host
     subpath; the extension selects the language and same-named `.rho`
     and `.ts` files never pair implicitly. TS-aware generation runs in
     CLI/build plugins, never in the browser compiler. Node/bundler
     resolution, the supported type map, untyped-JS policy, runtime
     injection and error/callback/async rules are designed and accepted
     in 139g, not in this item.

8. **Host changes required by the cutover.**
   - **CLI.** One shared resolver; no std flags or fallback; `rho sync`
     for a generated install/workspace projection, with pack/publish
     regenerating from `rho.toml`; explicit templates; `rho package` as
     above; watch invalidates on `rho.toml`, lockfile, generated
     projection or resolved source changes.
   - **LSP.** Replace the private scanner with the shared parser and
     resolver (dependencies, package mapping, configured source root,
     realpath, origin). Delete builtin std/lib completion, import-fix and
     rename branches; completions enumerate declared routes and the
     modules under each resolved source root, and quick fixes may suggest
     a `rho.toml` dependency and install step without installing or
     synthesizing imports. Readonly follows dependency origin. VS Code
     watches `rho.toml` and package metadata so analysis refreshes; its
     broader task/snippet redesign is not required here.
   - **Bundlers and register.** Remove `std` options, fallbacks and
     std-specific refusal text. Vite stops redirecting installed
     packages carrying a `rho` marker to its wasm loader; JS/TS imports
     resolve through normal `exports`, while an explicit `.rho` import
     keeps its existing compile path. Existing explicit `externs`
     behavior stays; no new typed or automatic host injection is added.
     esbuild/webpack/register need only the std removal.
   - **Browser and playground.** Generalize the single `std` source map
     into a table of explicitly declared packages keyed by route
     (`route -> files`), and remove the `lints.stdRoots` bypass. The
     official site preloads official packages as a catalog; each example
     declares its dependencies. An undeclared std import fails in the
     playground as it does in the CLI. Package ids, versions and a
     registered host-module store are 139g. The compiler entry stays
     Node-free.
   - **DAP and VS Code debugging.** Required core scope has three tiers:
     1. *Full rho-source debugging.* DAP uses the shared resolver and
        project compile with selected build/debug options, preserving
        an explicitly launched test file as root. A shared source table
        maps composite offsets to canonical rho file, line and column for
        diagnostics, breakpoints, stop positions and rho stack frames,
        across the root project and installed/custom packages that ship
        rho source. This is the complete feature and covers only code
        whose rho source is present.
     2. *Opaque no-source boundary.* TS/JS host code, a compiled-only JS
        package without rho source, or any wasm-only dependency in an
        otherwise debuggable rho project does not fail the launch. It
        has no rho breakpoints or source stepping; the rho call site can
        stop and step over it. Stack frames at that boundary may show the
        package/module and wasm function or offset when available, never
        a fabricated rho file or line. Explicitly shipped debug names or
        an opt-in map may provide a best-effort mapping, but closed
        packages are not required to ship debug information.
     3. *Source-less root.* If the launched artifact has no rho source
        at all, DAP is not a rho source-debugging session: it says so and
        degrades to plain execution or hands off to an external wasm/JS
        debugger instead of offering breakpoints that cannot bind.
     Launch args/env, host providers, coverage and self-describing
     prebuilt debug information are not added here. VS Code debug/task
     defaults move to manifest projects; watchers include manifests.

**Delivery slices.** Core slices 139a–139e land green in order. The
cutover is 139c plus 139d: no standalone release is made between them,
and 139d removes the last copied or implicit path. Project-aware
rho-source debugging (139e) is core because interactive debugging of a
multi-file rho project is part of a usable native toolchain. 139f–139g
are follow-ups and do not gate acceptance here.

- **139a — Capability boundary.** Public atomics/memory statistics with
  the checker's `threads` gate, the reserved compiler-owned intrinsic
  module available to project and single-file compiles, the exit
  intrinsic lowering to the existing host import, explicit
  `--std-profile` selection, and parity tests for a user std tree under a
  non-`std` route (including seam units compiled alone). No manifest
  permission table.
- **139b — Shared authoring and projection contract.** `rho.toml`-
  authoritative identity, dependencies and configurable source root;
  one-way `package.json` publication projection generated at pack time,
  plus an optional generated install/workspace materialization that rho
  never reads as authority; route -> package/path resolver with
  canonical realpath/origin/source root;
  explicit temp-project fixtures for a custom source root, custom std
  route, path dependency and manifest-less file; missing-dependency
  diagnostics. No host behavior switches yet.
- **139c — Package relocation and publication.** Move std to
  `packages/std/src` and rho-libs to `packages/rho-libs/*/src`; author
  their `rho.toml` identity and dependency tables; generate the
  publication projections at pack time with no `.rho` export wildcards;
  update release
  catalog/tarball tests; make core private; and make the new layouts pass
  the pack/release gates. The legacy CLI's copies may exist only as the
  old path being replaced until 139d; no new code may depend on them, and
  the public release cutover lands with 139d.
- **139d — Explicit-host cutover and legacy removal.** Remove every
  builtin helper/option/flag/injection, the CLI std/rho-libs payload,
  `copy-std.mjs` scripts, generated trees and mirror tests; switch CLI,
  LSP, bundlers, playground, templates, examples and tests to `rho.toml`
  dependencies and generated npm projections; remove the `rho` package
  marker. Official packages and scaffolds use `src/`; existing fixtures
  either move there or exercise an explicit source-root setting. The
  final tree has one canonical copy of every package.
- **139e — Project-aware rho-source debugging (core).** DAP compiles the
  manifest project and its resolved dependencies with debug options,
  keeps an explicitly launched test file as root, and maps composite
  offsets to canonical rho files for breakpoints, diagnostics and rho
  stack frames. Full source debugging covers only rho source that is
  present. Tests cover a multi-file project, an installed/custom std
  whose rho source is present, and a test-file launch. They also cover
  the two degradations: a rho project with a wasm-only dependency still
  launches, stops at the rho call site and steps over an opaque frame
  with no fabricated rho location; a source-less root is refused as a
  rho source-debugging session and falls back to plain execution or an
  external debugger. TS/JS hosts and compiled-only packages are opaque
  boundaries, never stepped as rho. Launch args/env, host providers,
  coverage and self-describing prebuilt debug information remain out of
  scope.
- **139f — Hardening and mixed packages (not a gate).** Add the
  two-state `[build] sourcemap-sources = "embed" | "paths"` (default
  embed; paths are package-relative and omit `sourcesContent`; no map is
  still just sourcemap off), pack-gate privacy checks and tests across
  multi-file maps. Only `debug = "full"` emits `rho_debug`; a build that
  does not request it, including an ordinary release profile, omits it.
  TS/bundler maps stay independent: each tool maps its own artifact, and
  nothing composes a rho map with a TS map. Define mixed-package
  production: author the JS surface in `package.json`, merge it with the
  generated rho identity/dependency projection, emit the generated rho
  facade and authored TS host without replacing the authored fields, and
  test packaging. Published JS facades are checked under NodeNext,
  Node16 and Bundler; source-side `.rho.d.ts` remains an ephemeral,
  gitignored bundler-dev convenience and is not promised under NodeNext
  or shipped. Add only consumer and asset-name checks that fail today;
  HMR/map behavior already pinned is not redesigned.
- **139g — Automatic JS/TS host binding (future).** Extension-selected
  host imports, TS-aware declaration/adapter generation, Node/bundler
  host resolution and runtime wiring, fixed type mapping and rejected
  shapes, untyped-JS and diagnostics policy, callback/async boundary,
  and explicit providers for non-JS hosts. It starts with its own
  design and acceptance.

**Acceptance.** These hold after 139e; none requires 139f–139g.

- **Repository and release.** The only canonical std sources are under
  `packages/std/src`; `packages/rho-libs/*/src` are the only canonical
  library sources. Root `std/`, generated copies, both copy scripts,
  mirrors and the `builtin` dependency flag are gone; `git ls-files`
  contains no generated duplicates and a clean build leaves
  `git status` clean. None of `builtinStdRoot`, `builtinLibRoots`,
  `installedStdRoot`, `withBuiltinStd`, `withBuiltinPackages`,
  `resolvedStdDependency`, `resolvedPackageDependencies`, manifest
  `std = false`, plugin `std` options or the generated `package.json`
  `rho` marker remains. `@rho-libs/*` join the release catalog,
  workflow and pack gate; `@play-rho/std` and all 11 libraries pack
  authored `rho.toml`, its generated `package.json` projection,
  sources, README and LICENSE, install from tarballs in isolated
  consumers, and CLI carries no library payload. Pure rho packages
  expose no `.rho` through `package.json` `exports`. `@play-rho/core` is
  private.
- **Manifests and projection.** `rho.toml` is the only authored place for
  rho identity, version, dependencies, build settings and source root.
  A pure rho package's `package.json` is generated at pack/publish time
  in staging, carrying that identity, actual npm package names and
  ranges, files and no `.rho` exports; it is not an authored source file,
  and rho tools never read it to decide rho identity, routes or
  dependencies. Any on-disk copy materialized for a local package manager
  is a generated cache: overwritten from `rho.toml`, checked for drift
  when present, and unable to change what pack/publish emits. A JS-only
  package has an authored `package.json` and no `rho.toml`. A source
  package built with `--lib` takes its identity from `rho.toml`. An
  explicit `[package].source`
  root resolves identically in CLI, LSP, DAP, bundlers and packaging;
  `src/` remains the default and official convention.
  Undeclared or uninstalled `std/...` fails with the `rho.toml`
  dependency and install cure. Official std, a custom std route
  mapped to `@alice/rho-std`, a local path std, transitive
  `@rho-libs/graphics`, hoisted/nested installs, workspace links and
  vendored tarballs all resolve as declared. One real package has one
  canonical identity; conflicting ranges for a package mapped by several
  routes and path targets escaping a published package are refused; rho
  never resolves semver. CLI, LSP, DAP, bundlers and playground produce
  the same graph for the same project, and a manifest-less single file
  resolves no dependency.
- **Capabilities and cleanup.** No package gains a primitive, seam or
  lint privilege from its name, route or filename. Atomics and memory
  statistics are public, and a threads-off build refuses direct atomic
  calls; the reserved compiler intrinsic module, available equally in
  project and single-file compiles, lets an installed std under another
  route implement container, atomic, memory-stat and seam modules with
  the same behavior as official std, including when a seam unit is
  compiled alone. Its exit intrinsic still lowers to the existing
  `rho_process` host import; in an unwind build, cleanup survives any rho
  wrapper around it. W0208 runs only with `rho lint --std-profile`, not
  for `rho lint packages/std` without it. Required host
  namespaces/functions come from compiled imports/`rho_abi`.
- **Explicit interop.** The explicit paths remain green without
  implicit std or host loading: typed extern functions/classes and
  handles through compiler/glue injection and the bundler `externs`
  shapes supported today; raw CLI `--extern`; `rho externs from`
  emitting declarations that are bound separately; rho closures passed
  as extern `fn` parameters released by the existing rules; existing
  async and Promise-returning export behavior unchanged. Missing host
  bindings are reported by namespace/function. No test in this
  acceptance imports a JS/TS module into rho source.
- **Package outcomes.** Pure rho packages (`@play-rho/std`, every
  published `@rho-libs/*`, and a user replacement std) install in an
  isolated consumer and compile/run with their imports declared
  explicitly. A compiled-only package from `rho build --lib` installs
  without `rho.toml`, works from JS/TS without the rho compiler at
  runtime, and is refused by rho source import. A rho source archive
  restores registry dependencies from metadata instead of flattening
  them, including std; it ships project-contained local dependency
  sources and refuses local targets outside the project root.
  Mixed-package publication is not asserted here.
- **Tools.** LSP parses the shared authoring manifest and resolver,
  reads configured source roots, never injects std, and refreshes after
  `rho.toml` or installed-tree changes. Playground examples resolve only
  packages in the explicit declared table; an undeclared std import
  fails. Vite JS/TS imports of an installed package use its ordinary
  `exports`, not a marker redirect, and explicit `.rho` imports still
  compile. esbuild, webpack and register work after std
  options/fallbacks are removed. DAP debugs a multi-file manifest
  project with its configured source root and an installed/custom std
  that ships rho source: breakpoints, diagnostics and rho stack frames
  resolve to the correct canonical rho files, including a test-file
  launch. A rho project with a wasm-only dependency still launches,
  stops at the rho call site and steps over an opaque frame with no
  fabricated rho location; a source-less root is refused as a rho
  source-debugging session and falls back to plain execution or an
  external debugger. Compiled-only JS packages without rho source and
  TS/JS host code are never stepped as rho. Optional debug names/maps
  may improve opaque frames but are not required; launch args/env, host
  providers and coverage are not asserted.
- **Suite and documentation.** `pnpm build && pnpm test`, pack/publish
  gates, README execution tests and existing source-map/facade tests are
  green. Official packages and scaffolds use `src/`; test fixtures cover
  both that default and an explicit custom source root. Checked-in rho
  projects declare their dependencies in `rho.toml`; generated npm
  projections are derived artifacts, and a strict CI mode rejects drift
  or any implicit fallback. README, spec and docs describe `rho.toml` as
  the authoring manifest, `package.json` as its npm publication
  projection (or an authored manifest for JS-only packages), explicit
  dependencies, CLI
  carrying no libraries, and std as an ordinary replaceable package with
  no compiler privilege.

## Examples, documentation and cleanup

### 143. Examples: modern `main`, curated names and one catalog

**Why.** `fn main()` returning unit already compiles and exits 0, and
`print`/`println` are builtin, yet every one of the 102 direct examples
under `examples/` still returns a value: 93 return i32, 3 return i64 and
6 return a Result, with 32 printing nothing. The old shape exists only
because the gallery was once observed through main's return value; it
now teaches newcomers to end every program with `0` and to encode
results as exit codes. The numeric names have also drifted: 87, 88 and 93
each name two files, 78 is missing, 100 sorts before 11 lexicographically,
and the gallery, bilingual titles, guide cards and tests each carry their
own hand-kept file lists.

**Change.** Treat public examples as real programs a reader would write:
normal examples use `fn main()` with unit return and print their
observable result through `println` (or `eprintln` where the lesson is
stderr); only examples whose subject is exit status, `Result` from main,
traps or process exit return a status or Result, and their expected
status stays separate from their output. Pin expected stdout/stderr and
exit status in code; keep computational coverage in
`tests/examples/*.test.rho` or the example projects when a probe is no
longer a user-facing program. Replace the numeric filename prefixes with
stable descriptive slugs; an explicit curated order and category lives
in one catalog rather than in the filename. Make that catalog the single
source for gallery order, English and Chinese titles, guide-card
references, playground payloads and expected-output badges, generating
the per-surface data and failing on drift. Rewrite the README, guide,
playground defaults and `rho init` program template to the same modern
shape (unit main, printed result, no trailing `0`), and bring every
example onto `import`, bare constructors and the application error
guidance. Rename references across README, docs, site copy, tests,
benchmarks and result records in the same landing.

**Acceptance.** `examples/*.rho` have unique descriptive names with no
numeric-prefix ordering; every example has exactly one `// title:` line
and a catalog entry with both languages; every ordinary example returns
unit main and prints what it demonstrates, while exit-status examples
declare and test their status; README, guide cards, playground defaults,
scaffolds and the gallery read from the catalog and drift tests fail on
any hand edit; all examples compile, run, leak-check and format clean,
their pinned tests pass, and no stale example path remains in docs,
translations, tools or lab references.

### 144. Consolidate demos and retire their historical narrative

**Why.** `demo/` mixes command-line tools, std law drivers, interop
fixtures and an Electron app with overlapping roles; several duplicate
what std tests, examples or examples/projects already pin. Its README
still ends in a historical note about the original hand-rolled parsers
and names pre-migration paths (`std/json.rho` and friends), so the
directory's purpose is unclear and its prose records history instead of
telling a reader what each demo is for.

**Change.** Inventory every file under `demo/` and give each one a
disposition: keep as a runnable demo, move to `examples/projects/` as a
multi-file user-facing example, move its verification role under
`tests/` or a std driver suite, or delete with its duplicate and stale
fixtures. Keep under `demo/` only integrations that need a real host or
runtime harness and do not fit the examples tree. Update every path and
manifest touched by the 139 package layout; rewrite `demo/README.md` as
a present-tense index with one purpose, one run command and one pin per
entry, with no historical note. Keep or add a pinned test for every
remaining demo and remove generated caches and build outputs from the
tracked tree.

**Acceptance.** `demo/README.md` lists every remaining directory with
its role and the test that proves it, and no longer contains historical
narration or a stale path; every retained demo has a green pinned run;
every moved example appears in the example catalog and its project or
example tests; no duplicated engine or orphan fixture remains; `git grep`
for old demo paths in docs, manifests, tests and scripts is empty; the
full fast suite stays green.

### 145. Error guidance: typed library errors and plain application errors

**Why.** `Result[T, E]` is already one generic enum and `?` already
converts through `From` impls; the universal layer is not missing. The
style guide's "one `<Thing>Err` per unit" rule is stricter than the
language or other ecosystems require — Rust, OCaml and F# expose one
generic Result and leave the error type to the API, while Rust's optional
`Error` trait and application wrappers are ecosystem choices. Requiring
a fresh enum and `From` ladder in every std unit and tutorial example
makes ordinary application code look heavy and suggests
`Result[T, string]` is second-class when it is the right shape for
scripts, examples and small programs.

**Change.** Keep `Result[T, E]`, `?`, `From` and main's error reporting
unchanged; add no universal `Error` trait and no `std/error.Report`.
Revise the style guide and reference: a reusable library's public API
returns a nameable, matchable error type when callers need to
distinguish failures; one package may share one error type across its
units, and internal helpers reuse it rather than minting another.
Applications, examples and scripts may return `Result[T, string]` or a
small project enum; `From` bridges are written only where two distinct
error types actually meet. Existing std and rho-libs typed errors stay
as they are. In the same style-guide and reference pass, state the trait
visibility law: a trait method has no `pub` modifier and shares the
trait's visibility; trait impl methods take no `pub`; only inherent impl
methods spell `pub` for exported access. Replace the parser's generic
expected-`fn` complaint for `pub fn` inside a trait with the pointed
visibility diagnostic and LSP quick fix described in the acceptance.
Rewrite the error lessons and README examples around this
two-tier guidance: the first file-reading example and JSON example use
plain application errors with `?`, while a library example shows a
smart-error matched in a call; delete any claim that every unit must
own a `*Err` declaration or that string errors are forbidden outside
std. State the bare built-in constructor shorthand rule in the same
documentation pass.

**Acceptance.** The style guide carries the two-tier rule and no longer
demands a new error type per unit; no universal Error type, trait or
module is added; all existing typed error APIs and their tests remain
green; README, guide and cookbook examples show both a matched library
error and a plain `Result[_, string]` application path, every fence
compiles and runs, and a guide reader can write a file-reading command
with one `?` and no hand-written error enum. The style guide and
reference also state that a trait method has no `pub` modifier: `pub`
belongs on the trait declaration and makes its methods part of that
trait's public surface, trait impl methods take no `pub`, and only
inherent impl methods spell `pub` for exported access; the built-in
operator traits such as `Eq` are public traits whose `eq` method is
public through the trait, and examples/tests pin both accepted and
refused spellings. Writing `pub` before a trait method is refused by a
diagnostic that says methods inherit the trait's visibility and names the
fix (delete `pub`, and put `pub` on the trait declaration if the trait
is meant to be public); the LSP publishes that diagnostic and offers a
quick fix removing the modifier, while `pub` on the trait declaration,
inherent impl methods and `ext` methods keeps its present meaning.

### 146. Public documentation rewrite and terminology cleanup

**Why.** User-facing prose currently borrows the repository's internal
vocabulary — law, seat, door, lane, phase, wave, pinned, landed, cure —
and often explains why a change was made rather than what a user does.
README examples still show qualified constructors and scaffolds still
end every `main` with a trailing `0`.

**Change.** Write a contributor-facing style standard (extend
`spec/style.md` or add a writing guide) that separates three registers:
user documentation (README, site guide/cookbook/FAQ, user docs, package
READMEs, CLI help, scaffolds) teaches tasks in plain language to a
JS/TS developer; normative reference states rules and signatures without
development narration; internal design notes may stay dense for
implementers. In user documentation ban item numbers, commit hashes,
lane/phase/wave development-stage names and the internal metaphors above;
the ban targets those internal senses only, so ordinary domain uses
(audio phase, wave files, pinned memory, a mathematical law) stay and the
audit carries context-specific allowlists instead of blanket word bans.
Define every rho term a newcomer meets (host, boundary, handle, receiver,
view, dynamic, package projection) once in a glossary and use the plain
replacement elsewhere. Reorganize the user docs around: getting started; a short
language guide; errors; modules, `rho.toml` and packages; JS/TS interop;
publishing and hosts; CLI reference; FAQ and troubleshooting. Rewrite
README's front door around the real first-stage job (write a rho
library, publish it to npm, call it from TS/JS), with current syntax and
short comments; update every public `packages/*/README.md`, CLI help,
scaffold text and generated site page. Keep English and Chinese copy in
lockstep and make the bilingual parity tests cover the rewritten pages.
Add a prose-audit script/test over the user-facing scope that flags the
banned internal vocabulary, commit-like hashes and stale `main -> i32`
scaffold snippets, with `spec/internals`, `lab/notes` and this file
allowlisted. Do not rewrite internal design records just to satisfy the
public audit.

**Acceptance.** The writing standard and glossary exist; the published
information architecture above is present with working links in both
languages; README, guide, cookbook, FAQ, package READMEs and CLI help
pass the prose audit with no banned jargon or development narration;
all documented code fences compile/run under their existing tests;
English/Chinese parity and site tests pass; a fresh reader can follow
README and guide from an empty directory to a tested, built and
JS-consumed rho library without opening `spec/internals` or `lab/notes`.

### 147. Source comment and module-documentation diet

**Why.** The cleanup pass removed work records and dead comments, but
many source comments and public `///` blocks still read as engineering
essays: repeated rationale, long hypothetical failure stories, history
of a bug and the test that proved it. Public API docs should state the
contract a caller needs; internal comments should state the invariant or
the non-obvious why beside the code that depends on it. Volume hides the
actual contract and makes the standard library and compiler harder for a
new contributor to enter.

**Change.** Add a concise comment section to the style guide with two
shapes. Public `///` on modules, types, functions and traits: one
summary line, arguments and return, error variants and ownership or
resource lifetime notes where they matter, and at most a short example
that a doc test runs; move long derivations, proofs and background into
the reference or internals docs and link there. Inline comments: keep
contracts, invariants, safety or ABI constraints and genuinely
non-obvious reasons; delete restatement of the next line, repeated
explanations, self-congratulatory test narration and prose addressed to
a reviewer. Start with the most-read surfaces — std public docs,
rho-libs public docs, compiler/checker pass headers, LSP/CLI public
options — then sweep tools/demo roots. Rename nearby test descriptions
that narrate the change rather than the behavior. Preserve every
normative rule, diagnostic contract and invariant: a moved sentence must
land in the owning spec/reference page, never disappear. This is an
editorial pass, not a mechanical deletion quota.

**Acceptance.** The style guide carries the public-doc and inline
comment rules; the rewritten public `///` blocks render cleanly in
`rho doc` and the generated std/library pages; every referenced
reference anchor resolves; no diagnostic wording or documented contract
is lost — the affected compiler, std and rho-libs suites and the doc
coverage tests stay green; the longest comment blocks carry a recorded
disposition (shortened, moved to reference, or kept with the invariant
they state); the prose audit finds no historical or development-record
phrasing in public docs and source comments; a sample module and a
sample compiler pass read in the new shape in review.
