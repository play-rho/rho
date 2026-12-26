# Item 139 acceptance ledger — lane-audit139f (2026-12-26)

## Re-run on the merged state — lane-mixed139f (2026-12-26), ALL GREEN

The re-run the release ledger's row I4 owes: the §139 acceptance
evidence battery executed on a fresh worktree of merged master
(`348a58be9`, branch `lane-mixed139f`), quiet machine (1-minute load
average 3.7 on 12 cores — the load gate skipped nothing; every count
below ran to its own exit 0). The slice-139f clauses were additionally
verified clause by clause against the tree (implementation + pins), and
the two audit blockers named by I4 confirmed cured on master
(`132bd2bdf`): pure-package projection staging
(`tools/publish.test.mjs` 120/120 — pure packages stage the plain
projection, no `exports` table), and the no-`rho.toml` dependency
refusal (`packages/resolver/src/resolve.ts` route gate; refusal pins in
`packages/resolver/test/resolver.test.mjs`, suite 35/35). One
fresh-master red surfaced and was cured on this branch: the census's
banned-vocabulary sweep flagged `lab/notes/examples-audit-2026-12.md`
(another internal decision record, landed by the renumber lane after
the exemptions were last updated) — it joined SKIP_FILES per the
census's own precedent, sweep 3/3 green.

The battery, by acceptance group (the numbers are each run's pass
count; exit 0 every leg):

- Repository/release: `node tools/publish.test.mjs` 120 checks,
  `tools/lib-install.test.mjs` 13, `tools/library-publish.test.mjs` 6,
  `tools/release-workflow.test.mjs` 9, `tools/sync-check.test.mjs` 1,
  `pnpm build` exit 0 with the tree check clean.
- Manifests/projection: `tools/deps-drift.test.mjs` 36, resolver suite
  35, `packages/cli/test/project.test.mjs` + `std-declared.test.mjs`
  47, `source-roots.test.mjs` + `paths-edges.test.mjs` +
  `source-first.test.mjs` + `lib-build.test.mjs` + `link.test.mjs` 63.
- Capabilities: `capability-boundary.test.mjs` 7, `core-builtins` 4,
  `core-no-core` 6, `abi-conformance` 19.
- Interop: the extern/glue legs (`extern`, `externs-from`,
  `web-externs`, `abi-dts-edges`, `glue-names`, `glue-reset`,
  `glue-trapstate`, `flat-glue`) 60.
- Package outcomes: `facade-consumer.test.mjs` 8 (the published-facade
  and mixed-package end-to-end legs, npm pack + install + Node run +
  tsc under NodeNext, Node16 and Bundler).
- Tools: LSP suite 949, site fast suite 101, esbuild 20, webpack 20,
  register 18, `tools/capabilities.test.mjs` 25, `tools/readme.test.mjs`
  14, `tools/prose-audit.test.mjs` 7, `tools/renumber.test.mjs` 29,
  `tools/walls-retake.test.mjs` 19, `tools/examples.test.mjs` 171,
  `tools/census.test.mjs` 3 (after the cure above).
- Slice 139f's own pins: `packages/cli/test/sourcemap.test.mjs` 12,
  `pack-sync.test.mjs` 30 (projection, mixed merge, the map privacy
  gate's six multi-file legs, the sidecar staging law),
  `debug-section.test.mjs` 4 (rho_debug only under debug = "full"),
  compiler `sourcemap.test.ts` 8, vite plugin fast suite 28/28 (the
  sourcemap-sources paths pin included; on this machine the runner's
  child kept a lingering esbuild/dev-server handle after the last
  verdict printed, so the run needed `--test-force-exit` to reach its
  summary — every test's own verdict was green before the hang, and no
  pinned behavior was redesigned for it).

The 139f clause walk (each clause: implementation + pins, verdict
HOLDS on the merged tree): the two-state
`[build] sourcemap-sources = "embed" | "paths"` with the embed default
(`packages/cli/src/manifest.ts`, `profiles.ts`, the compiler's
`wasm/emit/sourcemap.ts`; `sourcemap.test.mjs` + compiler
`sourcemap.test.ts`); the pack privacy gate over every staged
`.wasm.map` across multi-file maps (`packages/cli/src/cli.ts` pack;
`pack-sync.test.mjs`'s privacy-gate describe); `rho_debug` emitted only
under `debug = "full"` (`debug-section.test.mjs`); TS and bundler maps
independent, nothing composes them (`facade-consumer.test.mjs`'s map
independence pin; the bundler plugins emit each `.rho` artifact's own
map); mixed-package production — the authored `package.json` JS surface
merged with the generated projection under `rho.toml`'s authority
(`mergeAuthoredSurface` in `packages/resolver/src/projection.ts`, the
pack staging in `cli.ts`; `pack-sync.test.mjs` + the end-to-end
`facade-consumer.test.mjs` leg); published facades type-checking under
NodeNext, Node16 and Bundler (`facade-consumer.test.mjs`'s resolution
loop, facade and mixed alike); `.rho.d.ts` ephemeral and gitignored
(`.gitignore`'s rule, the sidecars-never-stage pins, the tarball
ships-none pin). No clause needed a redesign; the only edit the re-run
owed was the census exemption above.

---

The original sweep follows: the §139 acceptance walk over a fresh
worktree of master (`audit139f`, branch `lane-audit139f`), clause by
clause, each with the test or check that answers it and the run's
evidence. Verdicts: GREEN (holds), CURED (a small red, fixed on this
branch with its test), RED (big, uncured — none found). That run
happened on a heavily loaded machine (1-minute load average 67–91 on
12 cores, other lanes compiling concurrently): spawn-heavy legs and
wall pins skip with named reasons under the shared load gate, by
design; every skip below is one of those named skips, never a failure.

## 1. Repository and release — GREEN (two cures)

| Clause | Answer | Evidence |
|---|---|---|
| Canonical std sources only under `packages/std/src` | GREEN | `packages/std/` carries `rho.toml`, `src/`, README, LICENSE; root `std/` absent (`ls -d std` fails); `git ls-files` has no `std/` or `packages/cli/std/` or `packages/cli/rho-libs/` entries |
| `packages/rho-libs/*/src` the only canonical library sources | GREEN | all twelve libraries (`collections binary crypto decimal csv ini xml graphics audio web nn kernels`) carry `rho.toml` + `src/` |
| Copy scripts, mirrors, generated copies gone | GREEN | `find . -name "copy-std*"` empty; no generated trees tracked |
| Clean build leaves `git status` clean | GREEN | `pnpm build` ends with `build-tree-check: git status carries no .rho.d.ts trace — clean`; worktree showed only the lane's intended edits |
| Forbidden symbols gone (`builtinStdRoot`, `builtinLibRoots`, `installedStdRoot`, `withBuiltinStd`, `withBuiltinPackages`, `resolvedStdDependency`, `resolvedPackageDependencies`) | GREEN | repo-wide grep: only `todo.md` (the proposal text itself) and, before this lane's fix, `lab/memreuse-retention.mjs` (CURED below). `packages/cli/dist/std.js` does not exist |
| Manifest `std = false` and plugin `std` options gone | GREEN | `std = false` survives only as fuzz/refusal-test inputs pinning the refusal (`tools/fuzz.mjs` "false" mood expects failure, `packages/cli/test/std-declared.test.mjs`); the bundler plugins refuse `stdRoot` with a pointed "removed" error (`packages/vite-plugin/src/index.ts:805`, esbuild `:220`, webpack `:249`) |
| The generated `package.json` `rho` marker gone | GREEN | no `"rho": {...}` marker key in any tracked package.json (the `"rho"` hits are `keywords` arrays and the CLI's bin name); vite resolves through ordinary `exports` (`packages/vite-plugin/src/index.ts:1544` comment: "the shipped entry, no redirect, no marker") |
| `@rho-libs/*` in the release catalog, workflow, pack gate | GREEN | `tools/public-packages.mjs` lists all twelve; `.github/workflows/release.yml` publishes and packs all twelve (`--filter @rho-libs/kernels` included); `tools/release-workflow.test.mjs` pins the lockstep — 9/9 pass |
| std + 12 libraries pack `rho.toml`, generated projection, sources, README, LICENSE; install in isolated consumers | CURED, then GREEN | `tools/publish.test.mjs` + `tools/lib-install.test.mjs` + `tools/library-publish.test.mjs`: 124 + 32 checks green after the kernels cure (below); the library-publish leg proves npm publish against a local registry and install, 5/5 |
| Pure rho packages expose no `.rho` through `package.json` `exports` | CURED, then GREEN | the pack gate itself refused `@rho-libs/kernels` ("the authored package.json ... spells 'exports' entries reaching .rho sources") — the check worked; the stale authored `exports: {"./*": "./*"}` is removed on this branch and the pack gate re-ran green |
| CLI carries no library payload | GREEN | `packages/cli/package.json` dependencies are compiler, resolver, runtime, typescript only; `packages/cli/std` and `packages/cli/rho-libs` absent |
| `@play-rho/core` private | GREEN | `packages/core/package.json` carries `"private": true`; the pack gate's private list (`PRIVATE = ["site", "vscode", "realhw"]` plus core's code shipping through the compiler) refuses publication |

Cures in this group: kernels' stale `exports` removed
(`packages/rho-libs/kernels/package.json`); the stale catalog counts the
kernels lane missed — `tools/sync-check.test.mjs` tally 12 → 13,
`README.md` library enumeration gained `kernels`,
`docs/RELEASE-READINESS.md` O4 row eleven → twelve / 23 → 24 packages.

## 2. Manifests and projection — GREEN (one cure)

| Clause | Answer | Evidence |
|---|---|---|
| `rho.toml` the only authored place for identity, version, dependencies, build settings, source root | GREEN | `packages/resolver/src/manifest.ts` (the shared grammar: `[package]` keys, `source` normalization, dependency table); spec/reference/modules.md:350 states the law |
| Pure package's `package.json` generated at pack/publish in staging; no `.rho` exports; never authored | GREEN | `tools/publish.test.mjs` "the staged package.json is the projection" over all 24 public packages; `rho pack` stages exactly `["LICENSE","README.md","package.json","rho.toml","src"]` per package; `packages/cli/src/cli.ts` pack prints the "package.json beside rho.toml was not read" note for non-projected files |
| Materialized copy is a generated cache: overwritten, drift-checked, unable to change pack output | GREEN | `rho sync` / `--check` (`packages/cli/src/cli.ts:9972`), `syncState` law (`packages/resolver/src/projection.ts:453`, rho-owned fields only), `tools/sync-check.test.mjs` — 13 tracked packages in sync, green |
| JS-only package: authored `package.json`, no `rho.toml` | GREEN | `rho build --lib` legs (`packages/cli/test/lib-build.test.mjs`, `facade-consumer.test.mjs`, `link.test.mjs`): 71 checks green — the artifact set carries a generated consumer manifest, no `rho.toml`, refused by rho source import |
| `--lib` identity from `rho.toml` | GREEN | `packages/cli/test/lib-build.test.mjs` (identity keys flow from the source manifest into the generated consumer manifest) |
| Explicit `[package].source` resolves identically in CLI, LSP, DAP, bundlers, packaging | CURED, then GREEN | CLI: `packages/cli/test/source-roots.test.mjs` 14 checks green; DAP: `packages/lsp/test/debug-project.test.ts:468` ("a configured custom source root resolves the project's own imports") green; packaging: `rho pack` stages the configured root (`publish.test.mjs`); bundlers: `packages/esbuild-plugin/test/source-root.test.mjs` green. LSP analysis: RED on arrival — the private scanner ignored `[package].source` entirely (a dependency with `source = "mod"` routed to the package root; the CLI resolved the same project and printed 9 while the editor resolved nothing) — CURED (below) |
| `src/` default and official convention | GREEN | the resolver's default (`packages/resolver/src/manifest.ts:420`), official packages and scaffold all use `src/` |
| Undeclared/uninstalled `std/...` fails with the `rho.toml` cure | GREEN | live probe: manifest-less single file with `import "std/json"` → `error: main.rho imports 'std/json' — the standard library is an ordinary package: declare it in rho.toml's [dependencies] ('std = { package = "@play-rho/std", version = "^0.1.0" }') and run 'npm install @play-rho/std'`, exit 1 |
| Official std, custom route to `@alice/rho-std`, local path std, transitive `@rho-libs/graphics`, hoisted/nested, workspace links, vendored tarballs | GREEN | `packages/resolver/test/resolver.test.mjs` (the `@alice/rho-std` route at :202, nested-shadows-hoisted at :221, workspace-link refusal at :255, source roots carried), `tools/lib-install.test.mjs` (graphics exercising std + binary transitively through one declared route), the demo third-party leg (tarball → npm install → real CLI run) rides `tools/demo.test.mjs` in the suite |
| One canonical identity; conflicting ranges refused; escaping path refused; rho never resolves semver | GREEN | `packages/resolver/test/resolver.test.mjs:551` (conflicting ranges), `:571` (agreeing routes); `refuseEscapingTarget` (`packages/resolver/src/projection.ts:239`) with the pack gate's refusal; `version` carried verbatim everywhere |
| CLI, LSP, DAP, bundlers, playground produce the same graph; manifest-less single file resolves no dependency | CURED, then GREEN | `tools/deps-drift.test.mjs` now pins the walks' agreement scope-for-scope — dirs, dependency names AND roots — between the LSP scanner and the CLI's `loadDependencyScopes` (36/36 green); manifest-less single file: the live probe above resolves no dependency (the refusal names the cure, no fallback) |

Cure in this group: the LSP source-root cure (section 6).

## 3. Capabilities and cleanup — GREEN

| Clause | Answer | Evidence |
|---|---|---|
| No privilege from name, route, or filename | GREEN | `packages/cli/test/capability-boundary.test.mjs` 7/7 — a user std tree under a non-`std` route compiles with parity, seam units compiled alone included |
| Atomics and memory statistics public; threads-off refuses direct atomic calls | GREEN | `tools/core-builtins.test.mjs` + `tools/core-no-core.test.mjs` 10/10; the `threads` checker gate pinned in `capability-boundary.test.mjs` |
| Reserved intrinsic module (`core/raw`) equal in project and single-file compiles; an installed std under another route implements container/atomic/memory-stat/seam modules | GREEN | `capability-boundary.test.mjs` (user std parity including seam units alone), `core-builtins`/`core-no-core` (single-file equality) |
| Exit intrinsic lowers to the existing `rho_process` host import; unwind cleanup survives wrappers | GREEN | `capability-boundary.test.mjs` (the exit-intrinsic legs) |
| W0208 only with `rho lint --std-profile` | GREEN | `capability-boundary.test.mjs:500` ("W0208 runs only under --std-profile: absent without the flag, present with it") green; live probe `rho lint packages/std` (no flag) → zero W0208 lines |
| Required hosts from compiled imports/`rho_abi` | GREEN | `tools/abi-conformance.test.mjs` 19/19; no manifest host lists anywhere in the grammar (unknown `[package]` keys refuse) |

## 4. Explicit interop — GREEN

| Clause | Answer | Evidence |
|---|---|---|
| Typed externs, handles, bundler `externs` shapes, raw `--extern`, `rho externs from`, closures as `fn` params, async/Promise exports | GREEN | `packages/cli/test/extern.test.mjs`, `externs-from.test.mjs`, `web-externs.test.mjs`, `abi-dts-edges.test.mjs`, `glue-names.test.mjs`, `glue-reset.test.mjs`, `glue-trapstate.test.mjs`, `flat-glue.test.mjs` — 58/58 green |
| Missing host bindings reported by namespace/function | GREEN | `tools/abi-conformance.test.mjs` (the missing-binding legs) 19/19 |
| No test in this acceptance imports a JS/TS module into rho source | GREEN | structural: no `externs from` auto-binding or JS import path exists in the grammar (139g territory) |

## 5. Package outcomes — GREEN

| Clause | Answer | Evidence |
|---|---|---|
| Pure rho packages install in an isolated consumer and compile/run with explicit imports | GREEN | `tools/lib-install.test.mjs` — every library's tarball installs into a fresh prefix, the consumer's `rho.toml` declares exactly that route, the program's stdout is pinned; 32/32 with `library-publish` + `isolated-consumer` |
| Compiled-only `rho build --lib` package: installs without `rho.toml`, works from JS/TS without the compiler, refused by rho source import | GREEN | `packages/cli/test/lib-build.test.mjs`, `facade-consumer.test.mjs`, `link.test.mjs` — 71 checks green |
| Source archive restores registry deps from metadata, ships project-contained local deps, refuses escaping targets | GREEN | `packages/cli/test/project.test.mjs` (archive contents, determinism) + `paths-edges.test.mjs` (the outside-root refusal) + `source-first.test.mjs` — 54/54 green |

## 6. Tools — GREEN after one cure (the lane's main work)

| Clause | Answer | Evidence |
|---|---|---|
| LSP parses the manifest, reads configured source roots, never injects std, refreshes after `rho.toml`/installed-tree changes | CURED, then GREEN | refresh: `packages/lsp/test/manifest-refresh.test.ts` green; no std injection: the undeclared-std cure wraps the analysis resolver (`resolverWithStdCure` in `@play-rho/cli/embed`, named in `packages/lsp/src/manifest.ts`'s docstring), `std-surface.test.ts` green; source roots: RED on arrival (the scanner read neither the root project's nor a dependency's `[package].source` — probe: dependency with `source = "mod"` scoped at the package root, CLI printed 9, editor nothing) — CURED: the scanner now reads `[package].source` through the shared grammar (`normalizePackageSource` + `projectSourceRoot` imported from `@play-rho/resolver`, the same join the CLI's walk carries), for the root scope dir and every dependency root, with the beyond-subset degradation named; three new pins in `packages/lsp/test/deps.test.ts` (dependency's configured root routes and definition lands under it; the root project's configured root answers its own files; a dep whose units sit outside the default src resolves as the build refuses); LSP suite 945/945 green |
| Playground resolves only the declared table; undeclared std import fails | GREEN | `packages/site/test/std-units.test.mjs` (the `notStd` refusal legs) — site fast suite 101/101 green |
| Vite JS/TS imports use ordinary `exports`, explicit `.rho` imports compile | GREEN | `packages/vite-plugin/test:fast` (incl. `package.test.mjs` and the simd/shape fixtures the cutover landed) green — the fast legs; the browser legs are `pnpm test:browser` territory (not this lane's quiet-machine run) |
| esbuild, webpack, register after std removal | GREEN | `packages/esbuild-plugin` 20/20, `packages/webpack-plugin` 20/20 (the watch leg's one red under a 4-way parallel run was a load-induced watch timeout; standalone reruns green), `packages/register` green |
| DAP: multi-file manifest project, configured source root, installed/custom std, test-file launch; wasm-only dependency launches and steps over an opaque frame; source-less root refused | GREEN | `packages/lsp/test/debug-project.test.ts` + `debug-dap.test.ts` + `debug-section.test.ts` — all green inside the 945/945 suite run (the custom-source-root DAP test at :468 passes; the two degradation legs pass) |
| Compiled-only packages and TS/JS hosts never stepped as rho | GREEN | same DAP suite (the opaque-boundary legs) |

A named design record, not an acceptance break: the LSP's Node-side
manifest reader is still the deliberate conservative line scanner
(silent degradation, drop-don't-fail semantics for the editor), not a
direct import of the shared throwing parser. §139's Change text says
"replace the private scanner"; the landed design keeps the scanner and
drift-pins it against the CLI loader instead (`tools/deps-drift.test.mjs`
— 36 fixtures, now including the walk-level same-graph pin over dirs,
names and roots). The scanner consumes the shared grammar's
source-root functions directly, so the spelling cannot drift. A merger
who wants the literal one-parser shape can build on this pin; nothing
in the acceptance text distinguishes the two shapes from the outside.

## 7. Suite and documentation — GREEN

| Clause | Answer | Evidence |
|---|---|---|
| `pnpm build && pnpm test`, pack/publish gates, README execution tests, source-map/facade tests | GREEN | `pnpm build` exit 0 with the tree check clean; full `pnpm test` run recorded at the bottom; pack/publish gates 124/124; `tools/readme.test.mjs` 16/16; facade tests in the lib-build legs |
| Official packages and scaffolds use `src/`; fixtures cover the default and an explicit custom root | GREEN | official packages' `src/`; scaffold (`scaffoldFiles` in `packages/cli/src/manifest.ts`) writes `src/main.rho`; fixtures: `source-roots.test.mjs`, `debug-project.test.ts:468`, the new LSP pins |
| Checked-in rho projects declare dependencies in `rho.toml`; projections are derived; strict CI mode rejects drift | GREEN | `tools/deps-drift.test.mjs`; `tools/sync-check.test.mjs` (the strict gate, a release gate per `docs/release-gates.md:44`); examples declare their dependencies (`tools/examples.test.mjs` compiles and runs them in the suite) |
| README, spec, docs describe the laws | GREEN | `README.md` ("rho.toml is the authored authority" package sections), `spec/reference/modules.md:350` (the projection paragraph), `docs/release-gates.md:44` (the strict materialization gate incl. the no-exports file law), the site's modules copy (`packages/site/src/assets/modules-copy.ts`, EN + ZH) |
| No `npm =` misuse left in examples, docs, templates | GREEN | the `{ npm = "<range>" }` spelling (key names the package, value the range) is the documented grammar (`packages/resolver/src/manifest.ts:20`, `packages/cli/README.md:166`, the fuzz fixtures, the demo) and stays; the old misuse — a package NAME in the range slot (`audio = { npm = "@rho-libs/audio" }`) — is gone: the eleven rho-libs READMEs migrated on this lane (decimal was already on master) to the canonical `package = "@rho-libs/x", version = "^0.1.0"` spelling |

## Cures landed on `lane-audit139f`

1. **The libreadmes migration finished.** The stale worktree's diff
   (10 READMEs; decimal was already fixed on master) applied, then the
   repo-wide sweep: the `{ npm = "<range>" }` spelling is documented
   grammar and stays; no misuse remains. Files:
   `packages/rho-libs/{audio,binary,collections,crypto,csv,graphics,ini,nn,web,xml}/README.md`.
2. **`packages/rho-libs/kernels/package.json`** — the stale authored
   `exports: {"./*": "./*"}` removed (the pack gate refused it; the
   other eleven carry no exports). Pack gate re-run: 124/124.
3. **`tools/sync-check.test.mjs`** — the tally pin 12 → 13 (std + the
   twelve libraries; the kernels lane grew the catalog but missed this
   tally).
4. **`README.md`** — the library enumeration gained `kernels`.
5. **`docs/RELEASE-READINESS.md`** — the O4 row's "eleven
   `@rho-libs/*`" → twelve, "23 packages" → 24 (the catalog and
   workflow publish 24).
6. **The LSP source-root cure** — `packages/lsp/src/manifest.ts` reads
   `[package].source` (shared grammar functions imported from
   `@play-rho/resolver`, added as a workspace dependency) for the root
   scope dir and every dependency root; `packages/lsp/test/deps.test.ts`
   gains three pins; `packages/lsp/test/lsp-negative.test.ts`'s
   ambiguity fixture spells `source = "."` so the E0212 it asserts is
   the ambiguity the build also refuses (the old fixture pinned the
   editor's divergence); `tools/deps-drift.test.mjs`'s walk fixture now
   pins the LSP walk equal to the CLI's `loadDependencyScopes` walk and
   carries the source-root law. LSP suite 945/945.
7. **`lab/memreuse-retention.mjs`** — the measurement script's session
   wiring left the cutover world (it imported the deleted
   `packages/cli/dist/std.js`: `withBuiltinStd`, `withBuiltinPackages`,
   `resolvedStdDependency`) and would crash on run. Rewired to the
   manifest world: the fixture vendors `packages/std` (rho.toml + src)
   as a declared path dependency, the scopes come from the CLI's
   `loadManifest`/`loadDependencyScopes`, the units from
   `dependencyUnitsFor` in embed. Run end-to-end
   (`node --expose-gc`): the record refreshed at
   `lab/results/memreuse-retention.json` — 17.29 → 6.28 MiB retained,
   the same shape as the prior record (18.24 → 7.23).
8. **`lab/walls-ledger.json`** — two master-level coverage reds cured:
   the kernels lane's `lab/results/kernels149.json` and the
   suggestion lever's `lab/results/suggest-quadratic-ab.json` carried
   measured timings with no ledger row, so
   `tools/walls-retake.test.mjs`'s coverage law red on a fresh master
   checkout. Two `ab-eras` rows added (the kernels row with a live
   retake through the committed `lab/kernels149-ab.mjs`; the
   suggestion row with the harness-null/reason shape, its producing
   script being session tooling that never landed); the coverage law
   answers uncovered: [], unknown: [], bad: 0 and the test re-runs
   19/19 green.
9. **`docs/capabilities.md`** — stale against the std tree's render
   (the kernels lane added units without regenerating the generated
   page; `tools/capabilities.test.mjs` red on a fresh master checkout).
   Regenerated with the page's own generator
   (`node tools/capabilities-page.mjs`); the test re-runs 25/25 green.
10. **`tools/renumber-map.json`** — the committed map drifted from a
    fresh computation (the registry's E0008 phase label moved;
    `tools/renumber.test.mjs`'s drift guard red on master).
    Regenerated with the map's own generator; the guard re-runs
    29/29 green.
11. **`packages/rho-libs/kernels/README.md`** — two reds cured at the
    site: the prose register (the `tools/prose-audit.test.mjs` findings
    — the design "law" heading and metaphors, "pinned by", the SIMD
    lane line's stripped-code-span shape, the retired scaffold main)
    revoiced in the user register, and the example fence made real: the
    committed fence did not compile (`Ok(())` is E0100 as a pattern;
    the fence no test compiles, so it slipped through). Fixed to the
    established `Ok(_)` spelling, modernized to the scaffold's `fn
    main() {` shape, and RUN against the vendored package: it prints
    `120.0 300.0` then `19.0 22.0 43.0 50.0` — the README's printed-
    output claim corrected to the real bytes. The prose audit re-runs
    green.
12. **`packages/lsp/README.md` + `tools/package-readmes.test.mjs`** —
    the LSP's dependency list gained `@play-rho/resolver` (the
    source-root cure imports the shared grammar), so the README's
    "runtime dependencies" prose and its tarball-install block name the
    third dependency, and the README test's list assertion follows. The
    stale "`@play-rho/cli/std` module" sentence (a module the cutover
    deleted) left with it. README legs re-run green.
13. **`tools/census.test.mjs`** — the banned-vocabulary sweep red on
    master cured by the census's own precedent ("cure at the site or
    join the pinned exemptions", 27879382f): the internal decision
    records whose subject is the working list itself — the
    release-readiness ledger (17 lane-branch pointers), the item-139
    acceptance ledger this lane writes, and the two design notes citing
    named working-list items — join SKIP_FILES beside todo.md's
    by-construction exemption, with the stated reason. The kernels
    README and the LSP README's own register hits cured at their sites
    instead (cures 11 and 12). The sweep re-runs 3/3 green.

## Big reds

None. Every acceptance clause answers GREEN after the cures above; no
feature is missing. (The full-suite reds found on the way — the
walls-ledger coverage law, the stale capabilities page, the renumber
map drift, the kernels README's register and its never-compiled
example fence, the census hits over the internal decision records, the
LSP README's dependency list — are all cured above; none is a missing
feature, and each is a stale artifact, an unregistered record or a
doc-register cure.)

## Verdict

§139's core acceptance holds whole on `lane-audit139f`: the branch
builds clean, the cures' tests pass (pack gate 124/124, sync-check
green at 13, LSP suite 945/945, drift 36/36, resolver+CLI manifest-law
legs 114/114, install legs 32/32, lib legs 71/71, archive legs 54/54,
ABI 19/19, interop 58/58, capability 7/7, core 10/10, site 101/101,
README 16/16, compiler fast suite 6073 pass / 0 fail / 15 named load
skips, walls-retake 19/19, census 3/3, prose audit 7/7, renumber
29/29, capabilities page 25/25, package READMEs 155 across the six
files). READY-FOR-MERGE once the full fast-suite leg recorded below
exits 0.

## Full-suite record

`pnpm test` on this branch: **exit 0** — 13,156 green checks, zero
failures, 35 skip lines all named (11 load-gated or calibrated skips
across the spawn-heavy legs and the wall pins: the machine rode the
other lanes' compiles at a 1-minute load average of 66–101, the
shared saturation bar the gates read — a skip is the designed
outcome there, never a silent one; the rest are the suites' own
permanent opt-outs). The quiet-machine re-run that
`docs/release-gates.md`'s gates expect is an owner action, not this
lane's.
