/**
 * The rho.toml manifest and the project commands around it (`rho init`,
 * `rho new`, manifest-aware `rho build`/`rho run`/`rho test`, `rho package`).
 *
 * A manifest is optional: single-file commands (`rho build x.rho`) behave
 * exactly as before. When a command wants a project, the manifest is found by
 * walking up from the working directory, the way cargo does. Defaults are
 * forgiving — `name` defaults to the project directory's name, `version` to
 * `0.1.0`, `entry` to `src/main.rho`, and the optional `[build]` section to
 * trap-mode OOM reporting with one initial memory page and no cap — while a
 * key that is misspelled or badly typed is a hard, positioned error, never a
 * silent fallback.
 *
 * The optional `[dependencies]` table declares dependencies in two
 * spellings: a name maps to a bare relative path (`geom = "vendor/geom"`),
 * resolved against the manifest's directory — or to an inline table
 * (`words = { npm = "^4.0.0" }`) naming an npm package the project installed
 * (or will install with `npm install`; the compiler never fetches). Path
 * dependencies must stay strictly inside their declaring project (no
 * absolute paths, no `..`, not the project directory itself) — as spelled;
 * a symlink target may still point back up, so `loadDependencyScopes`
 * guards the walk by canonical identity instead of trusting the spelling.
 * An npm dependency resolves to the nearest `node_modules/<name>` walking
 * up from the project (npm decides where that sits — inside the project, or
 * in a parent workspace). There is no registry resolution, no git
 * resolution and no lockfile here: installing is npm's job, and the
 * manifest only routes imports onto what the install laid down.
 * `loadDependencyScopes` walks the graph — each dependency may declare its
 * own rho.toml with its own table — and hands the compiler one scope per
 * project.
 */

import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
// The manifest reader's compiler faces are the light entries only: reading
// a manifest must never load the compile pipeline.
import { BUILD_TARGETS, CFG_MEMORY_FLAGS, isWasiSettingName } from "@play-rho/compiler/capabilities";
import { isWasmFeatureName, WASM_FEATURES } from "@play-rho/compiler/features";
import { rhoTsPrefix } from "@play-rho/compiler/host";
import type { ProjectDependency, WasiSetting } from "@play-rho/compiler";
import {
  defaultEntry,
  ManifestError as SharedManifestError,
  mergeAuthoredSurface,
  normalizePackageSource,
  parseDependenciesGrammar,
  projectSourceRoot,
  publicationProjection,
  resolveDependency,
  routeName,
  validateEntryPath,
  validatePackageSourceRoot,
  type MergedPublication,
  type ParsedDependency,
  type PublicationProjection,
  type ResolvedDependency,
} from "@play-rho/resolver";
import { parseToml, TomlValue } from "./toml.js";

/**
 * The `[build]` section of rho.toml, resolved: the build-time emit options
 * (see `EmitOptions` in @play-rho/compiler) with defaults filled in. The
 * command-line flags (`--initial-pages` and friends) override its keys.
 */
export interface BuildConfig {
  /** How a failed memory grow reports: the trap record (`"trap"`) or the imported `rho.oom` (`"hook"`). */
  oom: "trap" | "hook";
  /**
   * Initial linear memory in 64 KiB pages; absent: the compiler auto-fits the
   * initial size to the module's static data (a literal-heavy module
   * needs no page count spelled out).
   */
  initialPages?: number;
  /** Maximum linear memory in 64 KiB pages; absent: memory grows unbounded. */
  maxPages?: number;
  /**
   * The threads build's shared-region size in bytes (`shared-region-bytes`):
   * an 8-aligned integer of at least 16 (16 keeps std/parallel's
   * coordination block addressable), reserved below the heap start as the
   * raw-word exchange area std/atomic's `regionBase()` answers. Absent: the
   * compiler's 4096-byte default. The compiler refuses the key without the
   * `threads` feature — a region exists only where a shared memory does.
   */
  sharedRegionBytes?: number;
  /** Fixed-size mode: the maximum is pinned at the initial size, growth takes the OOM path. */
  fixedMemory: boolean;
  /**
   * The stack-byte budget, spelled as the `stack-budget` key: a positive
   * integer in bytes (the compiler's default is 524288 — 512 KiB), or 0 to
   * disable the check entirely — TOML has no spelling for the compiler API's
   * `false`, so 0 is the one documented way to turn the check off. Absent:
   * the compiler's default applies.
   */
  stackBudget?: number;
  /** The module's name, written into the wasm `name` section; absent: none written. */
  moduleName?: string;
  /**
   * Generate TypeScript declarations next to the module: `rho build` writes
   * `<output>.d.ts` from the module's `rho_abi` section, and `rho package`
   * ships the declarations in the archive. Absent or false: none.
   */
  dts?: boolean;
  /**
   * The component face (`rho build --component`, or this key): the build
   * speaks the component model instead of the JavaScript boundary — the
   * core module carries the canonical lift/lower adapters and
   * `cabi_realloc`, the WIT world beside the artifact spells the `#[export]`
   * surface, and the offline `wasm-tools` embed wraps the pair into a
   * binary component. The artifact set is the component (`<out>.wasm`) and
   * its world (`<out>.wit`). Absent or false: the plain build.
   */
  component?: boolean;
  /**
   * The wasm feature tiers the build declares, spelled as the `features`
   * key: an array of names from the compiler's tier table (`"simd"`,
   * `"relaxed-simd"`, `"threads"`, `"tail-call"`, `"memory64"`,
   * `"js-promise-integration"` — see `WASM_FEATURES` in
   * @play-rho/compiler). The spelled list is exact: omitting `"simd"`
   * rejects every SIMD call at its site with E0318 (the baseline build for
   * engines without wasm SIMD); naming a reserved tier declares the run
   * target — the module's `rho_abi` section records it, and every host
   * probes the recorded features before instantiating and refuses naming
   * the missing ones (the reserved tiers have no codegen yet; the docs mark
   * them "reserved"). Absent: the compiler's default applies (the SIMD
   * surface available, everything else baseline).
   */
  features?: string[];
  /**
   * The debug build: true emits the `debug_assert` checks, instruments
   * every source-level `+`, `-` and `*` on i32/i64 with an overflow trap
   * (`integer overflow at <file>:<line>:<col>`, the division fault's
   * shape), and keeps the shadow call stack — every call records the
   * calling function and its call site on a linear-memory stack that
   * survives a trap, so `rho run` prints `at <fn> (<file>:<line>:<col>) ←
   * ...` under the trap's own line; `"full"` is the INSTRUMENTED build —
   * everything true carries plus the debugger's step hook (a
   * `rho_debug.step` call at every statement boundary, the visible locals
   * spilled to a per-frame shadow block, and the `rho_debug` section the
   * DAP adapter decodes; `rho run` binds the import — a no-op unless a
   * debugger drives it — while `--wasmtime` refuses, the oom-hook law);
   * false (the compiler's default) compiles `debug_assert` to nothing —
   * its condition stays type-checked but never runs — leaves the raw
   * operators at the wasm wrap contract, pushes no shadow entries, and
   * keeps release output byte-identical to the unchecked shape. Absent:
   * the compiler's default applies.
   */
  debug?: boolean | "full";
  /**
   * The release build's overflow-check opt-in, spelled as the `overflow`
   * key: `"trap"` turns the debug builds' i32/i64 `+`/`-`/`*` overflow traps
   * on in a build that carries no other debug instrument — `debug_assert`
   * stays dropped, the shadow call stack stays off — so protocol and money
   * code gets the trap in production (`integer overflow at
   * <file>:<line>:<col>`, the debug build's located record). `"wrap"` (the
   * default) keeps the wasm wrapping contract: `2147483647 + 1` is
   * `-2147483648`, silent, documented. The spelling is recorded into the
   * module's `rho_abi` section (the `overflow-trap` build-policy name) so
   * the capability page and the bench records see it. A debug build traps
   * regardless — the key shapes a release build only. Absent: the
   * compiler's default applies.
   */
  overflow?: "wrap" | "trap";

  /**
   * The panic mode (`panic = "abort" | "unwind"`). `"abort"` (the
   * default, and the floor decision's answer until every target engine
   * carries the exception-handling proposal): a trap writes its record and
   * stops the call, no cleanup. `"unwind"`: a trap and `std/process`'s
   * exit throw the module's tags and unwind through `try_table` landing
   * pads — every `defer` and every RC drop between the trap and the export
   * boundary runs in reverse order before the host sees the trap. The
   * build records the `exception-handling` wasm tier, so hosts probe
   * before instantiate and refuse by name (the floor record,
   * `lab/results/exception-handling.json`, is why this is opt-in).
   */
  panic?: "abort" | "unwind";
  /**
   * The source map, spelled as the `sourcemap` key: `"external"` (also what
   * a bare `--sourcemap` flag spells) writes `<output>.wasm.map` beside the
   * artifact and points the module's `sourceMappingURL` section at it;
   * `"embedded"` points the section at a `data:` URL carrying the whole
   * map — one file, DevTools included. The map is Source Map v3 in the wasm
   * debugging dialect; code generation is unchanged and a build without the
   * key is byte-identical to the plain shape. Absent: no map, no section.
   */
  sourcemap?: "external" | "embedded";
  /**
   * What a built map's `sources` carry, spelled as the `sourcemap-sources`
   * key: `"embed"` (the default) writes each source's display path and
   * embeds its full text in `sourcesContent` — the DevTools Sources panel
   * shows the `.rho` file without a fetch. `"paths"` is the publishable
   * spelling for a package that ships its maps: the `sources` entries are
   * the paths relative to the package root (`src/main.rho`, never an
   * absolute or machine-shaped path) and the map omits `sourcesContent`
   * entirely — the mappings still resolve, against the files the package
   * already ships. `rho pack`'s privacy gate holds every staged `.wasm.map`
   * to the sources law: a map embedding content refuses the pack unless the
   * manifest spells this key — a `paths` package additionally refuses
   * absolute source paths (a stale embedded build in the tree), while an
   * explicit `"embed"` acknowledges that the source text rides the
   * published map. Absent: `"embed"`.
   */
  sourcemapSources?: "embed" | "paths";
  /**
   * The allocation log behind `rho run --leak-report`: true builds the
   * module with the leak-report side table (every heap allocation records
   * its type and source line; the run's exit walk prints the histogram);
   * false (the compiler's default) emits none of it — byte-identical to the
   * plain shape. Implied by `debug = true`. Absent: the compiler's default
   * applies.
   */
  allocLog?: boolean;
  /**
   * The cycle collector: true links every heap object into a registry (an
   * eight-byte trailer per object) and exports `rho_gc_collect() -> i32`,
   * which runs Bacon–Rajan trial deletion over the whole heap — full-heap,
   * O(live), idle-time work the host calls between requests — and answers
   * the number of cycles freed; a cycle-building soak ends at zero live
   * objects after the call. RC still frees everything acyclic
   * deterministically; the collector is the opt-in safety net for the shapes
   * RC cannot reach. false (the compiler's default) emits no trailer, no
   * registry and no export — byte-identical to the plain shape. Absent: the
   * compiler's default applies.
   */
  cycleCollector?: boolean;
  /**
   * Build-time constant overrides, spelled as the `define` table:
   * `[build.define] NAME = "value"` rows — the manifest's RECORD of the
   * overrides a rebuild applies, so a rebuild with the same inputs (source
   * and overrides) is the same bytes. Each value stringifies as the raw
   * text the compiler parses against the constant's declared type (a
   * mismatch is the compile error E0211, an unknown name the W0005
   * warning): a quoted string rides verbatim, an integer or float spells
   * its decimal form, a boolean `true`/`false`. The command's `--set
   * NAME=value` spellings override the table per key.
   */
  define?: Record<string, string>;
  /**
   * The comptime evaluation's budgets, spelled as the `[build.comptime]`
   * table: `max-steps` caps the evaluator steps one
   * `const NAME: T = comptime f(args);` evaluation may spend and `max-depth`
   * its call frames — exceeding either is the compile error E0212 naming
   * the budget and the raise. Absent: the compiler's defaults apply
   * (4,000,000 steps, 128 frames).
   */
  comptime?: { maxSteps?: number; maxDepth?: number };
  /**
   * The whole-heap reset: true exports `rho_abi_reset() -> i32`, which drops
   * every object in the registry (each Drop hook running exactly once, in
   * allocation order), rewinds the allocator — the bump pointer back to the
   * heap start, every free-list head emptied — and zeroes the leak counters,
   * so a server handles each request in a fresh module state without
   * re-instantiating; it returns the number of objects dropped. LEGAL ONLY
   * WHILE THE HOST HOLDS NO VIEW: a reset drops objects the program cannot
   * see anymore, including one a host holds a view over — the generated web
   * glue refuses `reset()` while any view it handed out is live; a raw host
   * upholds the law itself. false (the compiler's default) exports nothing —
   * byte-identical to the plain shape. Absent: the compiler's default
   * applies.
   */
  heapReset?: boolean;
  /**
   * Static closures: true folds every NON-CAPTURING closure creation into a
   * static immortal pool object below the bump heap — the string-literal
   * pool's law — so the creation is one `i32.const`: no allocation, no
   * free-list traffic, no per-instance drop work, and the value is the
   * function's own identity. Capturing closures and trait objects keep
   * the heap (their captures are real state), and identity is
   * unobservable either way (the checker refuses fn equality, hashing, show
   * and serialization). false (the compiler's default) emits no pool —
   * byte-identical to the plain shape. Absent: the compiler's default
   * applies.
   */
  staticClosures?: boolean;
  /**
   * The coverage build (`rho test --coverage` turns it on per run without a
   * manifest): true emits the per-statement coverage counters — one i32 word
   * per statement boundary in a counter region below the bump heap, bumped
   * at the top of each statement's range by its slot — with the statement
   * map riding the `rho_debug` section's `cov` payload; `rho test
   * --coverage` reads the table after each run and reports per-file
   * statements and lines (`--lcov` writes the LCOV trace). false (the
   * compiler's default) emits none of it — byte-identical to the plain
   * shape. Independent of `debug`; the two instruments may ride one build.
   * Absent: the compiler's default applies.
   */
  coverage?: boolean;
  /**
   * The optional offline optimizer: true hands the built module to a
   * locally installed Binaryen `wasm-opt` (the speed ladder, `-O2` by
   * default through the CLI's `--wasm-opt[=1|2|3]`) between emission and
   * every consumer — the artifact `rho build` writes, the `--web` glue, the
   * declarations and `rho package`'s archive module all carry the optimized
   * bytes; `rho run` and `rho test` are dev loops and build plain.
   * Build-side tooling only — never the browser compiler, never required:
   * when no binary resolves, the flag-given spelling refuses with a named
   * message and the manifest spelling skips cleanly with a note; a pass
   * that fails (nonzero exit, an output that fails `WebAssembly.validate`)
   * is a build error and nothing is written — a processed module ships only
   * when the pass succeeded. Absent: the pass never runs.
   */
  wasmOpt?: boolean;
  /**
   * Collect the loop vectorizer's per-loop remarks onto the build's
   * `vectorizeReport` (rendered by `rho build --vectorize-report`, which
   * the key shares the report build with): the loops that vectorized
   * (window width, lane family, shape) and the loops that stayed scalar
   * with the reason. Diagnostic only — the compiled bytes are identical
   * with and without it, and a reporting build always compiles fresh (the
   * compile cache does not carry the report).
   */
  vectorizeReport?: boolean;
  /**
   * The run/test exit check's opt-out: true records the `allow-leaks` name
   * into the module's `rho_abi` section and turns the hosts' exit-time
   * live-objects check OFF for this build — `rho run` and `rho test` stop
   * failing a program whose objects are still alive when main returns (the
   * builds that mean it: a daemon that never drops its state, a fixture
   * that leaks on purpose). false (the default) keeps the check on: a run
   * that leaves objects alive at exit fails, with the leak report — the
   * type and the allocation site per object — printed under the failing
   * line. The key shapes no emitted byte beyond the recorded name.
   */
  allowLeaks?: boolean;
  /**
   * The boundary's wire form, spelled by the `[abi] canonical` key
   * (`rho.toml`'s own boundary table): "flat" puts the canonical-flat
   * thunk door in front of every root-module export whose signature
   * carries a flat-eligible composite — a flat scalar struct and a boxed
   * enum's scalar slots cross as multi-value wasm (at most 16 slots;
   * beyond, the pointer form), the thunk validating variant tags, narrow
   * scalars' ranges and rich parameters' spans IN WASM (the kind-13
   * "invalid boundary span" record) before the body runs, and the module
   * records the `canonical-flat` policy so a host without the name
   * refuses it. "off" (the default, and the table's absence) emits the
   * heap form byte-for-byte.
   */
  canonical?: "off" | "flat";
}

/**
 * The `[host]` section of rho.toml: the host surface the project's builds
 * name. Two keys. `wasi`, the WASI preview1 tiers the module's host
 * offers, spelled `"none" | "streams" | "fs" | "full"` — the compiler
 * enforces the named surface at every need (the E0320 gate): `print` and
 * `readLine` need the streams tier, a status-returning `main`'s `_start`
 * wrapper imports `proc_exit` (the same tier), and std/fs's file functions
 * need the fs tier — a need the setting withholds refuses at its site,
 * naming the setting, and a module built under `none` instantiates from
 * the empty import object. Absent (the whole table or the key): `"full"` —
 * the surface every build offered before the key existed, so no build
 * changes shape or bytes. `target`, the build target the
 * conditional-compilation grammar's `#[cfg(target(…))]` arms select
 * against, and the name the built module's `rho_abi` section records (the
 * `target-<name>` build policy, so every host reading the module sees which
 * arm of every target group compiled; the default records nothing, keeping
 * a build that names no target byte-identical to the shape before the
 * vocabulary existed).
 */
export interface HostConfig {
  /** The WASI preview1 tiers the build's host offers (`"none" | "streams" | "fs" | "full"`; absent = `"full"`). */
  wasi?: WasiSetting;
  /**
   * The build target: `"wasm"` (the plain engine target — every conforming
   * wasm host, wasmtime its reference engine; the default), `"browser"` or
   * `"node"` (the two JS hosts). The spelled name is exact: an unknown name
   * is a hard manifest error naming the three the vocabulary carries.
   */
  target?: string;
}

/**
 * One resolved `[profiles.<name>]` table: the build configuration it spells
 * (the same shape `[build]` resolves to, defaults filled) plus the keys the
 * table explicitly spelled — a profile layers over `[build]` key by key, so
 * the layering needs the spelled/unspelled distinction the defaults-filled
 * config cannot carry on its own.
 */
export interface ProfileTable {
  config: BuildConfig;
  /** The manifest keys the table spelled, in source order. */
  spelled: string[];
}

/**
 * The `[web]` section of rho.toml: per-export boundary configuration the
 * generated web glue applies, keyed by the export's wasm name (the rho
 * function's name). Absent: every buffer value crosses by copy and every
 * `char` maps to its code point number — the boundary's defaults.
 */
export interface WebConfig {
  /**
   * The `[web.views]` table: which exports cross viewable values as
   * zero-copy views over module memory — the `Bytes`/`Array[byte]` buffer
   * kinds and the typed scalar arrays, `Array[bool]` excepted (JS has no
   * boolean typed array, and a plain `boolean[]` cannot alias module
   * memory; the glue generator refuses a bool value by name). `true` puts
   * every viewable parameter and the result of that export in view mode; a
   * table lists the values that take it, keyed `arg0`, `arg1`, ...
   * (parameter positions —
   * the keys stay positional even though ABI v2 records the source names,
   * so a manifest keeps meaning the same slot whatever the source later
   * renames its parameters to) and `result`. The glue
   * generator validates the keys against the module's own signature.
   */
  views?: Record<string, true | Record<string, boolean>>;
  /**
   * The `[web.chars]` table: exports whose `char` values map to
   * one-character strings instead of the default code point number. The
   * only value is `"string"`.
   */
  chars?: Record<string, string>;
  /**
   * The `[web.results]` table: exports whose `Result` answers the value
   * union `{ ok: true, value } | { ok: false, error }` on the JavaScript
   * boundary instead of throwing the `RhoError` — an expected failure (a
   * parse miss in a hot loop) reads as a value, and a caller mistake (the
   * boundary's TypeError) stays on the throw channel, the two channels
   * distinguishable without parsing a message. The only value is
   * `"value"`; the default stays the throw law. The Err arm rides the
   * same `RhoError` carrier either way (`error.payload` is the converted
   * Err value), so the arm's shape does not depend on the mode.
   */
  results?: Record<string, string>;
  /**
   * The `--inline-max-bytes` threshold (`web.inline-max-bytes`): a `--web`
   * glue whose built module is at or below this many bytes embeds the
   * module as one base64 constant and instantiates from it — one
   * self-contained file, no sibling `.wasm` fetch at load. The default is
   * 0: never inline, the sibling-file shape. The module artifact still
   * lands beside the glue either way; the threshold names only what the
   * GLUE reads. `rho build --inline-max-bytes <N>` overrides the key.
   */
  inlineMaxBytes?: number;
}

/**
 * One entry of the `[dependencies]` table, resolved: the dependency NAME (the
 * table's key as written — the import route, or the scoped npm name of the
 * `{ npm = … }` spelling), which spelling declared it, the spelling's text
 * as written (the relative path, or the npm version range, for messages),
 * the actual npm package name a registry dependency resolves through
 * (`package`, or the route, or the scoped npm key), and — for a path
 * dependency — the absolute root directory it resolves to. A registry
 * dependency's root is not known until the scope walk finds the installed
 * package under node_modules (`loadDependencyScopes`); it stays "" here.
 */
export interface ManifestDependency {
  name: string;
  /** `"path"` (a bare relative path) or `"npm"` (either table spelling). */
  kind: "path" | "npm";
  /**
   * Which spelling declared it: `"path"` for the bare relative path, `"npm"`
   * for the `{ npm = "…" }` spelling, `"package"` for the
   * `{ package = "...", version = "..." }` grammar.
   */
  spelling: "path" | "npm" | "package";
  /** The path exactly as written, for a `"path"` dependency; "" otherwise. */
  path: string;
  /** The version range exactly as written, for a registry dependency; "" for path. */
  range: string;
  /** The actual npm package name, for a registry dependency; "" for path. */
  packageName: string;
  /** The absolute root, for a `"path"` dependency; "" for npm until resolved. */
  root: string;
}

/** The parsed rho.toml, with defaults filled in and paths made absolute. */
export interface Manifest {
  /** Absolute directory containing rho.toml; every layout path hangs off it. */
  dir: string;
  /** Absolute path to the rho.toml itself. */
  filePath: string;
  /** The package name (explicit, or the project directory's name). */
  name: string;
  /** The package version (explicit, or `0.1.0`). */
  version: string;
  /**
   * The `[package] description` key: the package's own one-line description,
   * the library artifact set's package.json carrying it verbatim. Absent:
   * the artifact set spells a generated line naming the package.
   */
  description?: string;
  /**
   * The `[package] license` key: the SPDX license expression the library
   * artifact set's package.json carries verbatim. Absent: the artifact set
   * spells npm's `UNLICENSED` — the toolchain never invents a legal grant.
   */
  license?: string;
  /**
   * The `[package] namespace` key: the WIT namespace the component face's
   * package id spells (`acme:pkg@1.0.0`). Absent: `"rho"`, the toolchain's
   * own producer namespace — a WIT namespace is a producer convention, so
   * the key is how everyone else names theirs.
   */
  namespace?: string;
  /**
   * The `[package] source` root, normalized: the directory inside the
   * package whose `.rho` tree the project's own sources and every route
   * import resolve under — `"src"` by default, `"."` when the sources sit
   * at the package root. Absolute paths and `..` climbs are refused at the
   * parse.
   */
  source: string;
  /** The entry file, relative to the manifest directory (default `<source>/main.rho`). */
  entry: string;
  /** The resolved `[build]` section: memory shape and OOM reporting. */
  build: BuildConfig;
  /**
   * The resolved `[profiles.<name>]` tables, in manifest order: named build
   * configurations a command selects with `--profile <name>`. Each table
   * carries the same keys `[build]` accepts and layers over it (the keys it
   * spells win; the rest keep `[build]`'s values); the CLI's flags override
   * either. Empty when the section is absent.
   */
  profiles: Record<string, ProfileTable>;
  /** The resolved `[web]` section: per-export glue configuration; absent keys keep the defaults. */
  web: WebConfig;
  /**
   * The resolved `[host]` section: the host surface the project's builds
   * name — `wasi`, the WASI tiers the host offers (default `"full"`), and
   * `target`, the build target the conditional-compilation grammar's
   * `#[cfg(target(…))]` arms select against (`"wasm"`, the plain engine
   * target, is the default when the table is absent or names none;
   * `"browser"` and `"node"` are the JS hosts). `{}` when the table is
   * absent — every key keeps its default.
   */
  host: HostConfig;
  /** The resolved `[dependencies]` table, in manifest order; empty when the section is absent. */
  dependencies: ManifestDependency[];
  /**
   * The `[lib.instantiate]` table's keys, in manifest order (a library
   * build's cross-module doors): each key spells one generic item
   * instantiation the package offers over the link (`dup[i32]` — the item's
   * name with its type arguments in brackets). Empty when the section is
   * absent; a build that is not a library ignores it (the doors exist for
   * the link's consumers).
   */
  libInstantiate: string[];
  /**
   * The `[link] separate` list: the dependencies (or own-project units) the
   * application build compiles as SEPARATE modules linked through the doors
   * (the cross-module shape), instead of merged into the program's module.
   * Empty when the table is absent.
   */
  linkSeparate: string[];
  /**
   * The `[features]` table's entries, in manifest order: the project's own
   * feature switches — each name one `#[cfg(name)]` selection key beside the
   * wasm feature tiers, its boolean the default state a build without
   * `--features` compiles with. Empty when the table is absent.
   */
  features: ManifestFeature[];
}

/** One `[features]` entry: the name and the default state its table value spells. */
export interface ManifestFeature {
  /** The name as the table's key spells it (validated: identifier-shaped, hyphens allowed). */
  name: string;
  /** The table value: true compiles the feature's `#[cfg]` items in by default. */
  on: boolean;
}

/**
 * The `[features]` selection a host that honors the table's defaults
 * compiles with: `{ declared, enabled }` when the manifest declares at
 * least one feature, undefined otherwise — the compile option stays unset
 * and the cfg vocabulary stays the wasm tiers alone. A host that spells its
 * own additions layers them over `enabled` (the CLI's `--features` shape).
 */
export function enabledUnitFeaturesOf(manifest: Manifest): {
  declared: string[];
  enabled: string[];
} | undefined {
  if (manifest.features.length === 0) return undefined;
  return {
    declared: manifest.features.map((feature) => feature.name),
    enabled: manifest.features.filter((feature) => feature.on).map((feature) => feature.name),
  };
}

/**
 * Load failed: the message is the full `error: …` line to print. The
 * manifest's path rides the message through `disp`, so it displays by the
 * CLI's law (relative to the working directory when that is shorter) — new
 * messages interpolate `disp(filePath)`, never the raw path.
 */
export class ManifestError extends Error {}

/**
 * Run one piece of the shared authoring grammar (the [dependencies] table,
 * the source-root law — @play-rho/resolver carries the single
 * implementation) and surface its error as this loader's own: the message
 * text is complete, the display path having ridden in.
 */
function sharedManifest<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof SharedManifestError) throw new ManifestError(err.message);
    throw err;
  }
}

/**
 * A manifest path as the error messages display it: relative to the working
 * directory when that is shorter and does not climb out, absolute otherwise —
 * the same display law the CLI's printers keep, so a project worked on in
 * place sees `rho.toml: …`, and one named from elsewhere still sees the full
 * path.
 */
function disp(filePath: string): string {
  const rel = relative(process.cwd(), filePath);
  return rel.length > 0 && !rel.startsWith("..") ? rel : filePath;
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/**
 * A scoped npm identity (`@scope/name`), legal beside the plain alphabet as
 * a `[package]` name: the registry identity a publication projects under,
 * never an import route (routes are unscoped path segments; the scoped
 * spelling's route is the name's suffix).
 */
const SCOPED_NAME_PATTERN = /^@[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
/**
 * A `[features]` name: identifier-shaped, hyphens allowed (the `#[cfg]`
 * attribute's own name reader folds `a-b` ident runs into one name, so a
 * hyphenated feature selects the same way a hyphenated tier does).
 */
const FEATURE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;

/** The wasm memory-limit range: pages are 64 KiB, the limit field is 16-bit. */
const MAX_PAGES = 65536;

/** Look for rho.toml in `from` and each parent, up to the filesystem root. */
export function findManifest(from: string): string | null {
  let dir = resolve(from);
  for (;;) {
    const candidate = join(dir, "rho.toml");
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not here; keep walking.
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Parse and validate the manifest at `filePath`. Throws `ManifestError` with
 * a complete, user-facing message for every malformed case: bad TOML syntax
 * (with line and column), an unknown table or key, a value of the wrong type,
 * a name/version that cannot be used in file names, an entry that escapes
 * the project directory, a source root that is not a directory under the
 * manifest, or a `[dependencies]` entry that is neither a bare relative path
 * strictly inside the project nor an `{ npm = "…" }` table.
 */
export function loadManifest(filePath: string): Manifest {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ManifestError(`failed to read '${disp(filePath)}': ${msg}`);
  }
  const parsed = parseToml(text);
  if (!parsed.ok) {
    const { line, column, message } = parsed.error;
    throw new ManifestError(`${disp(filePath)}:${line}:${column}: ${message}`);
  }
  const root = parsed.root;

  for (const key of Object.keys(root)) {
    if (key !== "package" && key !== "build" && key !== "abi" && key !== "host" && key !== "lib" && key !== "link" && key !== "web" && key !== "dependencies" && key !== "profiles" && key !== "features") {
      throw new ManifestError(
        `${disp(filePath)}: unknown table '[${key}]' — rho.toml only has '[package]', '[build]', '[abi]', '[host]', '[lib]', '[link]', '[web]', '[dependencies]', '[features]' and '[profiles.<name>]' tables`,
      );
    }
  }

  const dir = dirname(filePath);
  const pkg = root["package"];
  if (pkg === undefined) {
    throw new ManifestError(`${disp(filePath)}: missing '[package]' table`);
  }
  if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
    throw new ManifestError(`${disp(filePath)}: '[package]' must be a table`);
  }

  let name = basename(dir);
  let version = "0.1.0";
  let source = "src";
  let entry: string | undefined;
  let namespace: string | undefined;
  let description: string | undefined;
  let license: string | undefined;
  let build: BuildConfig = { oom: "trap", fixedMemory: false };
  for (const key of Object.keys(pkg)) {
    const value = pkg[key];
    if (key === "name" || key === "version" || key === "entry" || key === "namespace" || key === "description" || key === "license") {
      if (typeof value !== "string") {
        throw new ManifestError(`${disp(filePath)}: '${key}' must be a quoted string, found ${typeName(value)}`);
      }
      if (key === "name") name = value;
      else if (key === "version") version = value;
      else if (key === "namespace") namespace = value;
      else if (key === "description") description = value;
      else if (key === "license") license = value;
      else entry = value;
    } else if (key === "source") {
      // The source root: the directory inside the package the project's own
      // sources live under, and the root every route import resolves under.
      // The filesystem law answers on the same load: a root that is not
      // there, or names a file, refuses before any command compiles, packs
      // or publishes it.
      source = sharedManifest(() => {
        const normalized = normalizePackageSource(disp(filePath), value);
        validatePackageSourceRoot(disp(filePath), dir, normalized);
        return normalized;
      });
    } else {
      // The scaffold's dependency notes sit at the end of the [package]
      // table, so a hand-written dependency appended at the file's end is
      // the one unknown key a first-hour author meets: when the value reads
      // like a dependency row (a path string, or the version/package/npm
      // table), the refusal names the [dependencies] table it wants.
      const looksLikeDependency =
        (typeof value === "string" && /[\\/]/.test(value)) ||
        (typeof value === "object" && value !== null && !Array.isArray(value) &&
          Object.keys(value).some((k) => k === "version" || k === "package" || k === "npm"));
      const dependencyCure = looksLikeDependency
        ? `; this reads like a dependency entry, and a dependency rides the '[dependencies]' table — its header on its own line, the entry under it ('rho add <package>' writes both for a registry package)`
        : "";
      throw new ManifestError(
        `${disp(filePath)}: unknown '[package]' key '${key}' — known keys: name, version, source, entry, namespace, description, license${dependencyCure}`,
      );
    }
  }
  // The entry defaults to the source root's main: `<source>/main.rho`. An
  // explicit entry stays manifest-relative, as it always was.
  const entryRelative = entry ?? defaultEntry(source);

  const rawBuild = root["build"];
  if (rawBuild !== undefined) {
    if (typeof rawBuild !== "object" || rawBuild === null || Array.isArray(rawBuild)) {
      throw new ManifestError(`${disp(filePath)}: '[build]' must be a table`);
    }
    build = parseBuildSection(filePath, rawBuild);
  }

  // The `[abi]` table: the boundary's own knobs (the build keys shape the
  // module's code; these shape its WIRE). One key: `canonical`, the
  // composite crossings' form — "off" (the default, the heap form) or
  // "flat" (the multi-value wire with the wasm-side thunk door validating
  // tags, ranges and spans; the module records the `canonical-flat`
  // policy so an older host refuses it naming the setting).
  if (root["abi"] !== undefined) {
    const abi = root["abi"];
    if (typeof abi !== "object" || abi === null || Array.isArray(abi)) {
      throw new ManifestError(`${disp(filePath)}: '[abi]' must be a table`);
    }
    for (const key of Object.keys(abi as Record<string, TomlValue | undefined>)) {
      const value = (abi as Record<string, TomlValue | undefined>)[key];
      if (key === "canonical") {
        if (value !== "flat" && value !== "off") {
          throw new ManifestError(
            `${disp(filePath)}: '[abi] canonical' must be "off" or "flat", found ${typeName(value)}`,
          );
        }
        if (value === "flat") build.canonical = "flat";
      } else {
        throw new ManifestError(
          `${disp(filePath)}: unknown '[abi]' key '${key}' — known keys: canonical`,
        );
      }
    }
  }

  // The `[host]` table: the host surface the project's builds name. Two
  // keys. `wasi` — the WASI preview1 tiers the module's host offers
  // ("none" | "streams" | "fs" | "full"; absent = "full"): the compiler
  // enforces the named surface at every need (a print under "none", an
  // fs-tier declaration under "streams" refuse at their sites, naming the
  // setting), and the module's rho_abi section records the tiers the
  // import section carries either way — the setting names the surface, the
  // recording states what the module itself needs. `target` — the build
  // target the `#[cfg(target(…))]` arms select against and the name the
  // module's `rho_abi` section records; the spelled name is exact, anything
  // outside the compiler's target vocabulary a hard error naming the known
  // set, the way every other key's value law is.
  let host: HostConfig = {};
  if (root["host"] !== undefined) {
    const hostTable = root["host"];
    if (typeof hostTable !== "object" || hostTable === null || Array.isArray(hostTable)) {
      throw new ManifestError(`${disp(filePath)}: '[host]' must be a table`);
    }
    for (const key of Object.keys(hostTable as Record<string, TomlValue | undefined>)) {
      const value = (hostTable as Record<string, TomlValue | undefined>)[key];
      if (key === "wasi") {
        if (typeof value !== "string" || !isWasiSettingName(value)) {
          throw new ManifestError(
            `${disp(filePath)}: '[host] wasi' must be "none", "streams", "fs" or "full", found ${typeName(value)}`,
          );
        }
        host.wasi = value;
      } else if (key === "target") {
        if (typeof value !== "string") {
          throw new ManifestError(
            `${disp(filePath)}: '[host] target' must be a quoted string, found ${typeName(value)}`,
          );
        }
        if (!(BUILD_TARGETS as readonly string[]).includes(value)) {
          throw new ManifestError(
            `${disp(filePath)}: unknown '[host] target' '${value}' — the build targets are: ${BUILD_TARGETS.join(", ")}`,
          );
        }
        host.target = value;
      } else {
        throw new ManifestError(
          `${disp(filePath)}: unknown '[host]' key '${key}' — known keys: wasi, target`,
        );
      }
    }
  }

  // The `[lib]` table: the library build's own knobs — one sub-table,
  // `[lib.instantiate]`, whose KEYS are the generic instantiations the
  // package offers over the link (`dup[i32]`): each listed instantiation is
  // compiled into the module and owns a `$name` door in the section's link
  // record; a consumer whose call resolves to an unlisted instantiation is
  // refused naming the two fixes. A value must be `true` (the include flag).
  const libInstantiate: string[] = [];
  if (root["lib"] !== undefined) {
    const lib = root["lib"];
    if (typeof lib !== "object" || lib === null || Array.isArray(lib)) {
      throw new ManifestError(`${disp(filePath)}: '[lib]' must be a table`);
    }
    const libRec = lib as Record<string, TomlValue | undefined>;
    for (const key of Object.keys(libRec)) {
      if (key !== "instantiate") {
        throw new ManifestError(
          `${disp(filePath)}: unknown '[lib]' key '${key}' — known keys: instantiate`,
        );
      }
    }
    const inst = libRec["instantiate"];
    if (inst !== undefined) {
      if (typeof inst !== "object" || inst === null || Array.isArray(inst)) {
        throw new ManifestError(`${disp(filePath)}: '[lib.instantiate]' must be a table`);
      }
      for (const key of Object.keys(inst as Record<string, TomlValue | undefined>)) {
        const value = (inst as Record<string, TomlValue | undefined>)[key];
        if (value !== true) {
          throw new ManifestError(
            `${disp(filePath)}: '[lib.instantiate] ${key}' must be true (the include flag), found ${typeName(value)}`,
          );
        }
        libInstantiate.push(key);
      }
    }
  }

  // The `[link]` table: the application build's link shape — one key,
  // `separate`, the list of dependencies (or own-project units) compiled as
  // separate modules linked through the doors instead of merged into the
  // program's module.
  let linkSeparate: string[] = [];
  if (root["link"] !== undefined) {
    const link = root["link"];
    if (typeof link !== "object" || link === null || Array.isArray(link)) {
      throw new ManifestError(`${disp(filePath)}: '[link]' must be a table`);
    }
    const linkRec = link as Record<string, TomlValue | undefined>;
    for (const key of Object.keys(linkRec)) {
      if (key !== "separate") {
        throw new ManifestError(
          `${disp(filePath)}: unknown '[link]' key '${key}' — known keys: separate`,
        );
      }
    }
    const separate = linkRec["separate"];
    if (separate !== undefined) {
      if (!Array.isArray(separate) || separate.some((v) => typeof v !== "string")) {
        throw new ManifestError(
          `${disp(filePath)}: '[link] separate' must be an array of names, found ${typeName(separate)}`,
        );
      }
      linkSeparate = separate as string[];
    }
  }

  // `[profiles.<name>]` tables: named build configurations. The section is a
  // table of tables — the toml parser folds the dotted headers into one
  // nested table — and each named table parses with the same key parser the
  // `[build]` section uses, so a profile's cross-key laws (a maximum at
  // least the initial size; fixed-memory without another maximum) are
  // enforced exactly where [build]'s are.
  let profiles: Record<string, ProfileTable> = {};
  const rawProfiles = root["profiles"];
  if (rawProfiles !== undefined) {
    if (typeof rawProfiles !== "object" || rawProfiles === null || Array.isArray(rawProfiles)) {
      throw new ManifestError(`${disp(filePath)}: '[profiles]' must be a table of '[profiles.<name>]' tables`);
    }
    for (const name of Object.keys(rawProfiles)) {
      const table = rawProfiles[name];
      if (!NAME_PATTERN.test(name)) {
        throw new ManifestError(
          `${disp(filePath)}: invalid profile name '${name}' — use letters, digits, '.', '_' or '-', starting with a letter or digit`,
        );
      }
      if (typeof table !== "object" || table === null || Array.isArray(table)) {
        throw new ManifestError(`${disp(filePath)}: '[profiles.${name}]' must be a table of build keys`);
      }
      profiles[name] = parseBuildTable(filePath, table, `'${name}' profile`);
    }
  }

  let web: WebConfig = {};
  const rawWeb = root["web"];
  if (rawWeb !== undefined) {
    if (typeof rawWeb !== "object" || rawWeb === null || Array.isArray(rawWeb)) {
      throw new ManifestError(`${disp(filePath)}: '[web]' must be a table`);
    }
    web = parseWebSection(filePath, rawWeb);
  }

  let dependencies: ManifestDependency[] = [];
  const rawDependencies = root["dependencies"];
  if (rawDependencies !== undefined) {
    if (typeof rawDependencies !== "object" || rawDependencies === null || Array.isArray(rawDependencies)) {
      throw new ManifestError(`${disp(filePath)}: '[dependencies]' must be a table`);
    }
    dependencies = parseDependenciesSection(filePath, dir, rawDependencies);
  }

  // The `[features]` table: the project's own feature switches — each key
  // one `#[cfg(name)]` selection name beside the wasm feature tiers, its
  // boolean the default state. The vocabulary law: a name is
  // identifier-shaped (hyphens allowed, the same spellings the tier names
  // read as one word in `#[cfg]`), never a tier's own name (the two
  // vocabularies stay distinguishable — a contract still spells a tier, the
  // ABI records tiers alone) and never `target` (the target selection's
  // predicate word). The defaults apply to every host that compiles the
  // project; `rho build --features a,b` spells this build's enabled set.
  const features: ManifestFeature[] = [];
  if (root["features"] !== undefined) {
    const featureTable = root["features"];
    if (typeof featureTable !== "object" || featureTable === null || Array.isArray(featureTable)) {
      throw new ManifestError(`${disp(filePath)}: '[features]' must be a table of name = true|false entries`);
    }
    const seen = new Set<string>();
    for (const key of Object.keys(featureTable as Record<string, TomlValue | undefined>)) {
      const value = (featureTable as Record<string, TomlValue | undefined>)[key];
      if (!FEATURE_NAME_PATTERN.test(key)) {
        throw new ManifestError(
          `${disp(filePath)}: invalid [features] name '${key}' — use letters, digits, '_' or '-', starting with a letter or underscore`,
        );
      }
      if (isWasmFeatureName(key)) {
        throw new ManifestError(
          `${disp(filePath)}: '[features] ${key}' is the wasm feature tier's name — the [features] table spells project features, a different vocabulary (the tier's build switch is [build].features)`,
        );
      }
      if (key === "target") {
        throw new ManifestError(
          `${disp(filePath)}: '[features] target' is reserved — 'target' is the #[cfg(target(...))] selection's predicate word`,
        );
      }
      if ((CFG_MEMORY_FLAGS as readonly string[]).includes(key)) {
        throw new ManifestError(
          `${disp(filePath)}: '[features] ${key}' is the build's memory flag name — the [features] table spells project features, a different vocabulary (the memory flag is [build].fixed-memory or the --fixed-memory build flag)`,
        );
      }
      if (seen.has(key)) {
        throw new ManifestError(`${disp(filePath)}: '[features]' names '${key}' twice`);
      }
      seen.add(key);
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: '[features] ${key}' must be true or false (the default state), found ${typeName(value)}`,
        );
      }
      features.push({ name: key, on: value });
    }
  }

  if (!NAME_PATTERN.test(name) && !SCOPED_NAME_PATTERN.test(name)) {
    throw new ManifestError(
      `${disp(filePath)}: invalid package name '${name}' — use letters, digits, '.', '_' or '-', starting with a letter or digit; a scoped npm identity spells '@scope/name'`,
    );
  }
  if (!VERSION_PATTERN.test(version)) {
    throw new ManifestError(
      `${disp(filePath)}: invalid version '${version}' — use three numbers like '0.1.0' (optional -suffix)`,
    );
  }
  sharedManifest(() => validateEntryPath(disp(filePath), entryRelative));

  return {
    dir,
    filePath,
    name,
    version,
    ...(description !== undefined ? { description } : {}),
    ...(license !== undefined ? { license } : {}),
    source,
    entry: entryRelative,
    ...(namespace !== undefined ? { namespace } : {}),
    build,
    profiles,
    web,
    host,
    dependencies,
    libInstantiate,
    linkSeparate,
    features,
  };
}

/**
 * The `[dependencies]` table, parsed by the shared grammar
 * (@play-rho/resolver carries the one implementation) and shaped into this
 * loader's entries. Three spellings: a bare relative path
 * (`geom = "vendor/geom"`) resolved against the manifest's directory; the
 * route/package grammar (`std = { package = "@alice/rho-std", version =
 * "^1.0.0" }`, the package defaulting to the route) naming an npm package
 * by its actual identity; and beside them the npm spelling
 * (`words = { npm = "^4.0.0" }`), whose key names the package and the
 * route in one. `version` is the author's range, carried verbatim — rho
 * never resolves semver; installing is npm's job (a package that is not
 * installed is a manifest error telling the reader so, raised by
 * `loadDependencyScopes`).
 *
 * Shape and lexical laws are checked by the shared grammar (relative, no
 * `..`, strictly inside the declaring project, never the project itself;
 * the table spellings carry their exact keys with non-empty string
 * values); the filesystem laws (the path directory exists and is one, the
 * npm package is installed) are `loadDependencyScopes`'s.
 */
function parseDependenciesSection(
  filePath: string,
  dir: string,
  table: Record<string, TomlValue | undefined>,
): ManifestDependency[] {
  const parsed = sharedManifest(() =>
    parseDependenciesGrammar(disp(filePath), dir, table as Record<string, unknown>),
  );
  const dependencies = parsed.map((dep: ParsedDependency) => {
    if (dep.kind === "path") {
      return {
        name: dep.key,
        kind: "path" as const,
        spelling: "path" as const,
        path: dep.path!,
        range: "",
        packageName: "",
        root: dep.root!,
      };
    }
    return {
      name: dep.key,
      kind: "npm" as const,
      spelling: dep.spelling,
      path: "",
      range: dep.version!,
      packageName: dep.packageName!,
      root: "",
    };
  });
  return dependencies;
}

/** The name of a parsed TOML value's type, as the manifest's type errors print it. */
function typeName(value: TomlValue | undefined): string {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "integer";
  if (typeof value === "object") return "table";
  return typeof value;
}

/**
 * One page-count key of `[build]` (`initial-pages`, `max-pages`): an integer
 * in the wasm memory-limit range 1..65536, or a positioned `ManifestError`
 * naming the key and the constraint.
 */
function parsePagesValue(filePath: string, key: string, value: TomlValue | undefined): number {
  if (typeof value !== "number") {
    throw new ManifestError(`${disp(filePath)}: '${key}' must be an integer, found ${typeName(value)}`);
  }
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGES) {
    throw new ManifestError(
      `${disp(filePath)}: invalid ${key} '${value}' — must be an integer from 1 to ${MAX_PAGES}`,
    );
  }
  return value;
}

/**
 * The `[build]` table — and, with `where` spelled for it, each
 * `[profiles.<name>]` table, which carries the same keys: build-time emit
 * options the compiler shapes the module's linear memory, OOM reporting and
 * feature gates with (see `EmitOptions` in @play-rho/compiler). Every key is
 * optional; unknown or badly typed keys are hard errors naming the key and
 * the table it sat in, and the cross-key laws (a maximum at least the
 * initial size; `fixed-memory` only with no other maximum) are checked here,
 * so the compiler never sees a combination it would reject.
 */
function parseBuildSection(
  filePath: string,
  table: Record<string, TomlValue | undefined>,
  where = "'[build]'",
): BuildConfig {
  return parseBuildTable(filePath, table, where).config;
}

/**
 * The same parse, keeping the keys the table explicitly spelled. A profile
 * layers over `[build]` key by key — only the keys it spells may override —
 * so the profiles parser needs the distinction the defaults-filled config
 * cannot carry (a profile that spells no `oom` must not down-grade the
 * base's `oom = "hook"` to the parser's "trap" default).
 */
function parseBuildTable(
  filePath: string,
  table: Record<string, TomlValue | undefined>,
  where: string,
): { config: BuildConfig; spelled: string[] } {
  const build: BuildConfig = { oom: "trap", fixedMemory: false };
  const spelled: string[] = [];
  let maxPages: number | undefined;
  for (const key of Object.keys(table)) {
    const value = table[key];
    spelled.push(key);
    if (key === "oom") {
      if (typeof value !== "string") {
        throw new ManifestError(`${disp(filePath)}: 'oom' must be a quoted string, found ${typeName(value)}`);
      }
      if (value !== "trap" && value !== "hook") {
        throw new ManifestError(`${disp(filePath)}: invalid oom '${value}' — use "trap" or "hook"`);
      }
      build.oom = value;
    } else if (key === "initial-pages") {
      build.initialPages = parsePagesValue(filePath, "initial-pages", value);
    } else if (key === "max-pages") {
      maxPages = parsePagesValue(filePath, "max-pages", value);
    } else if (key === "shared-region-bytes") {
      // The threads build's shared region in bytes: an 8-aligned integer of
      // at least 16 (16 keeps std/parallel's coordination block addressable).
      // No upper cap here — the reservation is static data, and a region the
      // memory limits cannot hold refuses through the compiler's ordinary
      // layout error naming the page count. The pairing with the `threads`
      // feature is the compiler's check (a profile may layer the feature in),
      // so this table accepts the shape and the emitter refuses the orphan.
      if (typeof value !== "number" || !Number.isInteger(value)) {
        throw new ManifestError(
          `${disp(filePath)}: 'shared-region-bytes' must be an integer, found ${typeName(value)}`,
        );
      }
      if (value < 16 || value % 8 !== 0) {
        throw new ManifestError(
          `${disp(filePath)}: invalid shared-region-bytes '${value}' — must be an 8-aligned integer of at least 16 bytes`,
        );
      }
      build.sharedRegionBytes = value;
    } else if (key === "fixed-memory") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'fixed-memory' must be true or false, found ${typeName(value)}`,
        );
      }
      build.fixedMemory = value;
    } else if (key === "module-name") {
      if (typeof value !== "string") {
        throw new ManifestError(
          `${disp(filePath)}: 'module-name' must be a quoted string, found ${typeName(value)}`,
        );
      }
      build.moduleName = value;
    } else if (key === "stack-budget") {
      if (typeof value !== "number") {
        throw new ManifestError(
          `${disp(filePath)}: 'stack-budget' must be an integer, found ${typeName(value)}`,
        );
      }
      // 0 disables the stack-budget check (TOML has no spelling for the
      // compiler API's `false`); anything above 2147483647 (i32's max) could never be a
      // budget the prologue's compare carries.
      if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) {
        throw new ManifestError(
          `${disp(filePath)}: invalid stack-budget '${value}' — must be an integer from 0 to 2147483647 (0 disables the check)`,
        );
      }
      build.stackBudget = value;
    } else if (key === "depth-limit") {
      // The old call-count knob was replaced by the byte budget (the depth
      // check fired at 5000 calls regardless of frame size, so a frame-heavy
      // program died on the engine's stack before its own check). Renamed,
      // not aliased: a manifest spelling the old key is refused with the
      // replacement named, the way every rename in this file reads.
      throw new ManifestError(
        `${disp(filePath)}: 'depth-limit' was renamed to 'stack-budget' — spell the stack-byte budget instead (stack-budget = 524288 is the default; 0 disables the check)`,
      );
    } else if (key === "dts") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'dts' must be true or false, found ${typeName(value)}`,
        );
      }
      build.dts = value;
    } else if (key === "features") {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
        throw new ManifestError(
          `${disp(filePath)}: 'features' must be an array of quoted feature names, found ${typeName(value)}`,
        );
      }
      const names = value as string[];
      const seen = new Set<string>();
      for (const name of names) {
        if (!isWasmFeatureName(name)) {
          throw new ManifestError(
            `${disp(filePath)}: unknown feature '${name}' — known features: ${WASM_FEATURES.join(", ")}`,
          );
        }
        if (seen.has(name)) {
          throw new ManifestError(`${disp(filePath)}: 'features' names '${name}' twice`);
        }
        seen.add(name);
      }
      build.features = names;
    } else if (key === "debug") {
      if (typeof value !== "boolean" && value !== "full") {
        throw new ManifestError(
          `${disp(filePath)}: 'debug' must be true, false or "full", found ${typeName(value)}`,
        );
      }
      build.debug = value;
    } else if (key === "overflow") {
      if (value !== "wrap" && value !== "trap") {
        throw new ManifestError(
          `${disp(filePath)}: 'overflow' must be "wrap" or "trap", found ${typeName(value)}`,
        );
      }
      build.overflow = value;
    } else if (key === "panic") {
      if (value !== "abort" && value !== "unwind") {
        throw new ManifestError(
          `${disp(filePath)}: 'panic' must be "abort" or "unwind", found ${typeName(value)}`,
        );
      }
      build.panic = value;
    } else if (key === "alloc-log") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'alloc-log' must be true or false, found ${typeName(value)}`,
        );
      }
      build.allocLog = value;
    } else if (key === "cycle-collector") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'cycle-collector' must be true or false, found ${typeName(value)}`,
        );
      }
      build.cycleCollector = value;
    } else if (key === "heap-reset") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'heap-reset' must be true or false, found ${typeName(value)}`,
        );
      }
      build.heapReset = value;
    } else if (key === "static-closures") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'static-closures' must be true or false, found ${typeName(value)}`,
        );
      }
      build.staticClosures = value;
    } else if (key === "coverage") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'coverage' must be true or false, found ${typeName(value)}`,
        );
      }
      build.coverage = value;
    } else if (key === "vectorize-report") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'vectorize-report' must be true or false, found ${typeName(value)}`,
        );
      }
      build.vectorizeReport = value;
    } else if (key === "wasm-opt") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'wasm-opt' must be true or false, found ${typeName(value)}`,
        );
      }
      build.wasmOpt = value;
    } else if (key === "component") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'component' must be true or false, found ${typeName(value)}`,
        );
      }
      build.component = value;
    } else if (key === "sourcemap") {
      if (value !== "external" && value !== "embedded") {
        throw new ManifestError(
          `${disp(filePath)}: 'sourcemap' must be "external" or "embedded", found ${typeName(value)}`,
        );
      }
      build.sourcemap = value;
    } else if (key === "sourcemap-sources") {
      if (value !== "embed" && value !== "paths") {
        throw new ManifestError(
          `${disp(filePath)}: 'sourcemap-sources' must be "embed" or "paths", found ${typeName(value)}`,
        );
      }
      build.sourcemapSources = value;
    } else if (key === "allow-leaks") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${disp(filePath)}: 'allow-leaks' must be true or false, found ${typeName(value)}`,
        );
      }
      build.allowLeaks = value;
    } else if (key === "define") {
      // The build-time constant overrides: a table of NAME -> value, where a
      // value may be a quoted string (verbatim), an integer or float (its
      // decimal form), or a boolean (`true`/`false`) — everything the
      // compiler's override grammar parses against the constant's declared
      // type. An empty table means no overrides; a non-table value or an
      // array is refused here, at the manifest, where the typo sits.
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ManifestError(
          `${disp(filePath)}: 'define' must be a table of NAME = value rows ([build.define]), found ${typeName(value)}`,
        );
      }
      const table = value as Record<string, TomlValue | undefined>;
      const define: Record<string, string> = {};
      for (const name of Object.keys(table)) {
        const raw = table[name];
        if (typeof raw === "string") {
          define[name] = raw;
        } else if (typeof raw === "boolean") {
          define[name] = raw ? "true" : "false";
        } else if (typeof raw === "number" && Number.isFinite(raw)) {
          define[name] = String(raw);
        } else {
          throw new ManifestError(
            `${disp(filePath)}: '[build.define]' value for '${name}' must be a string, integer, float or boolean, found ${typeName(raw)}`,
          );
        }
      }
      if (Object.keys(define).length > 0) build.define = define;
    } else if (key === "comptime") {
      // The comptime evaluation budgets: a table of `max-steps` and
      // `max-depth` integers (the ceilings one `comptime f(args)` constant
      // evaluation may spend; E0212 names the budget when one is exceeded).
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ManifestError(
          `${disp(filePath)}: 'comptime' must be a table ([build.comptime] with max-steps and max-depth), found ${typeName(value)}`,
        );
      }
      const comptimeTable = value as Record<string, TomlValue | undefined>;
      let maxSteps: number | undefined;
      let maxDepth: number | undefined;
      for (const name of Object.keys(comptimeTable)) {
        const raw = comptimeTable[name];
        if (name !== "max-steps" && name !== "max-depth") {
          throw new ManifestError(
            `${disp(filePath)}: unknown '[build.comptime]' key '${name}' — known keys: max-steps, max-depth`,
          );
        }
        if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
          throw new ManifestError(
            `${disp(filePath)}: '[build.comptime] ${name}' must be a positive integer, found ${typeName(raw)}`,
          );
        }
        if (name === "max-steps") maxSteps = raw;
        else maxDepth = raw;
      }
      if (maxSteps !== undefined || maxDepth !== undefined) {
        build.comptime = {
          ...(maxSteps !== undefined ? { maxSteps } : {}),
          ...(maxDepth !== undefined ? { maxDepth } : {}),
        };
      }
    } else {
      throw new ManifestError(
        `${disp(filePath)}: unknown ${where} key '${key}' — known keys: oom, initial-pages, max-pages, shared-region-bytes, fixed-memory, stack-budget, module-name, dts, features, debug, overflow, sourcemap, sourcemap-sources, alloc-log, cycle-collector, heap-reset, static-closures, coverage, wasm-opt, allow-leaks, define, comptime`,
      );
    }
  }
  // With no explicit initial-pages the compiler auto-fits and validates the
  // maximum against the effective initial itself; these cross-key laws only
  // constrain what the manifest spelled out.
  if (build.initialPages !== undefined && maxPages !== undefined && maxPages < build.initialPages) {
    throw new ManifestError(
      `${disp(filePath)}: invalid max-pages '${maxPages}' — must be at least initial-pages (${build.initialPages})`,
    );
  }
  if (
    build.fixedMemory &&
    maxPages !== undefined &&
    build.initialPages !== undefined &&
    maxPages !== build.initialPages
  ) {
    throw new ManifestError(
      `${disp(filePath)}: invalid fixed-memory — it pins the memory maximum at initial-pages (${build.initialPages}), but 'max-pages' is ${maxPages} — drop 'max-pages' or set it to ${build.initialPages}`,
    );
  }
  // Fixed mode pins the maximum at the initial size, so no maximum is carried.
  if (!build.fixedMemory && maxPages !== undefined) build.maxPages = maxPages;
  return { config: build, spelled };
}

/**
 * The `[web]` table: per-export boundary configuration the generated web
 * glue applies (`rho build --web`). Two sub-tables, `views` and `chars`,
 * keyed by export name; every key is optional and the whole section may be
 * absent. The export names and their value keys are checked against the
 * module's own signature at glue-generation time (the manifest parser does
 * not read rho sources); this parser checks shapes and value types, so a
 * typo fails here where it sits.
 */
function parseWebSection(filePath: string, table: Record<string, TomlValue | undefined>): WebConfig {
  const web: WebConfig = {};
  for (const key of Object.keys(table)) {
    const value = table[key];
    if (key === "views") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ManifestError(`${disp(filePath)}: 'web.views' must be a table keyed by export name`);
      }
      const views: Record<string, true | Record<string, boolean>> = {};
      for (const [name, spec] of Object.entries(value)) {
        if (spec === true) {
          views[name] = true;
        } else if (typeof spec === "object" && spec !== null && !Array.isArray(spec)) {
          const selectors: Record<string, boolean> = {};
          for (const [valueKey, valueFlag] of Object.entries(spec)) {
            if (valueFlag !== true) {
              throw new ManifestError(
                `${disp(filePath)}: 'web.views.${name}.${valueKey}' must be true — list only the values that cross as views, found ${typeName(valueFlag)}`,
              );
            }
            if (valueKey !== "result" && !/^arg\d+$/.test(valueKey)) {
              throw new ManifestError(
                `${disp(filePath)}: invalid 'web.views.${name}.${valueKey}' — name a parameter as arg0, arg1, ... or the result`,
              );
            }
            selectors[valueKey] = valueFlag;
          }
          views[name] = selectors;
        } else {
          throw new ManifestError(
            `${disp(filePath)}: 'web.views.${name}' must be true or a table keyed arg0.../result, found ${typeName(spec)}`,
          );
        }
      }
      web.views = views;
    } else if (key === "chars") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ManifestError(`${disp(filePath)}: 'web.chars' must be a table keyed by export name`);
      }
      const chars: Record<string, string> = {};
      for (const [name, mapping] of Object.entries(value)) {
        if (typeof mapping !== "string") {
          throw new ManifestError(
            `${disp(filePath)}: 'web.chars.${name}' must be the quoted string "string", found ${typeName(mapping)}`,
          );
        }
        if (mapping !== "string") {
          throw new ManifestError(`${disp(filePath)}: invalid 'web.chars.${name}' '${mapping}' — use "string"`);
        }
        chars[name] = mapping;
      }
      web.chars = chars;
    } else if (key === "results") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ManifestError(`${disp(filePath)}: 'web.results' must be a table keyed by export name`);
      }
      const results: Record<string, string> = {};
      for (const [name, mode] of Object.entries(value)) {
        if (typeof mode !== "string") {
          throw new ManifestError(
            `${disp(filePath)}: 'web.results.${name}' must be the quoted string "value", found ${typeName(mode)}`,
          );
        }
        if (mode !== "value") {
          throw new ManifestError(`${disp(filePath)}: invalid 'web.results.${name}' '${mode}' — use "value"`);
        }
        results[name] = mode;
      }
      web.results = results;
    } else if (key === "inline-max-bytes") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        throw new ManifestError(
          `${disp(filePath)}: 'web.inline-max-bytes' must be a non-negative integer (the byte threshold a --web glue embeds the module at), found ${typeName(value)}`,
        );
      }
      web.inlineMaxBytes = value;
    } else {
      throw new ManifestError(
        `${disp(filePath)}: unknown '[web]' key '${key}' — known keys: views, chars, results, inline-max-bytes`,
      );
    }
  }
  return web;
}

/**
 * The entry file's absolute path, checked to exist — the check the commands
 * that compile the entry (`rho build`, `rho run`, `rho package`) need;
 * manifest-only commands (`rho test`) deliberately do not.
 */
export function entryPath(manifest: Manifest): string {
  const path = join(manifest.dir, manifest.entry);
  if (!entryExists(path)) {
    throw new ManifestError(`${disp(manifest.filePath)}: entry '${manifest.entry}' does not exist`);
  }
  return path;
}

function entryExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The walk's identity spelling of a directory: its canonical realpath when
 * the path resolves, the given spelling when it does not. A symlink and its
 * target answer the same spelling — the dependency graph's nodes are
 * physical directories, not the paths that reach them.
 */
function canonicalDir(dir: string): string {
  try {
    return realpathSync(dir).split("\\").join("/");
  } catch {
    return dir;
  }
}

/** One project of the dependency graph, as the walk discovered it. */
export interface DependencyScope {
  /**
   * The directory the project's imports answer under: the configured
   * `[package].source` root (the manifest directory plus the source), the
   * same law the compiler's candidate search applies. Absolute.
   */
  dir: string;
  /**
   * Absolute path of the project's rho.toml; null only for a compiled-only
   * dependency's empty scope (the linked artifact set ships no manifest).
   */
  manifestPath: string | null;
  /**
   * The project's dependency table, in manifest order; each root is the
   * dependency's source root — the directory that dependency's route
   * imports resolve under (see ProjectDependency). Absolute.
   */
  dependencies: ProjectDependency[];
}

/**
 * Walk the dependency graph of `manifest`: the project itself first, then
 * each dependency depth-first in manifest order. The resolution — the
 * installed package for a registry dependency's ACTUAL name through the
 * declaring project's Node tree, the in-place directory of a path
 * dependency, each tree's configured source root — is the shared resolver's
 * (`@play-rho/resolver`); a missing install, a missing path target, or a
 * resolved root without rho.toml is a manifest error with the resolver's
 * cure (only rho.toml opts a package into rho source consumption — a
 * JS-only package stays outside the graph). Every resolved dependency
 * therefore holds a rho.toml of its own — that manifest is loaded and
 * validated like any other (its table, its lexical laws), which is how
 * transitive dependencies resolve — except the compiled-only artifact set
 * a path dependency links: it ships no sources, so it answers an empty
 * scope at its root and the link flow owns its doors.
 *
 * The walk's identity is the canonical realpath of a directory: one
 * directory on disk is one scope, answered once, however many names or
 * spellings reach it. The path spelling's lexical laws (a dependency root
 * strictly inside its declaring project) point every path edge down the
 * directory tree as spelled, but a symlink target may still lie back up it,
 * and an npm dependency legitimately escapes the declaring project (npm
 * decides where node_modules sits) — the nearest-match walk answers a
 * package's own name with the nearest install, which may be one already on
 * the current path. The visiting set turns any dependency whose canonical
 * root lies on the current path into a `circular dependency` error naming
 * the chain instead of a loop; the seen set keeps the rest of the graph to
 * one scope per physical project.
 */
export function loadDependencyScopes(manifest: Manifest): DependencyScope[] {
  const scopes: DependencyScope[] = [];
  /** Canonical dirs on the current walk path, for the cycle guard. */
  const visiting = new Set<string>();
  /** Every canonical dir ever visited: one scope per project, however reached. */
  const seen = new Set<string>();
  /**
   * The dir spelling each pushed scope answers under, by canonical root.
   * A dependency the graph reaches through a second route keeps the FIRST
   * route's spelling: its table entry spells the root exactly as the pushed
   * scope does, so every import candidate it joins is one string and the
   * compiler's display law counts the files as the one modules they are.
   * Two spellings of one physical tree would load its units twice under two
   * display paths — duplicated code in the module, and a method-sugar call
   * whose receiver answers two identical imported units (E0225) — which is
   * exactly what one-scope-per-project must never produce.
   */
  const scopeDirByCanonical = new Map<string, string>();
  /** Each pushed scope with its own resolved table, for the final spelling pass. */
  const pushed: Array<{ scope: DependencyScope; resolved: Array<{ one: ResolvedDependency; name: string }> }> = [];
  /**
   * One physical tree per package name, across the whole graph: the first
   * resolution of a registry package's npm name stands for every later one.
   * The nearest-match walk answers each declaring project from its own Node
   * tree, so a graph whose edges were laid by DIFFERENT installs can answer
   * one package name from two disjoint trees — a project whose own install
   * lacks a route walks up into a parent tree that has it, and that tree's
   * transitive dependencies resolve inside the parent tree, not the
   * project's. One compile cannot honor two instances of one package: the
   * loader registers the package's units once per tree under colliding
   * module stems (`complex`, then `complex$2`), and the checker's per-module
   * type identity refuses every type that crosses the seam — the E0208 wall
   * a mixed-install graph produces where one shared instance compiles. So
   * the graph shares: the first resolution's tree (the consuming project's
   * own install, the one this compile is for) stands for the name
   * everywhere, and a later scope whose own resolution answers a different
   * tree keeps its route but rides the first tree's root. A name the first
   * scope never resolved keeps the declaring package's own install — the
   * nested-layout law (the pnpm store walk below) is untouched. A path
   * dependency is authored in place, never an install: it keeps its spelled
   * tree. rho never satisfies semver, so no range negotiation rides the
   * share — a shared tree that lacks units the declaring scope's own tree
   * carried fails with the ordinary cannot-resolve diagnostic naming the
   * declared root, the visible face of a graph that genuinely needed two
   * versions of one package.
   */
  const rootByPackage = new Map<
    string,
    { root: string; canonicalRoot: string; sourceRoot: string; origin: ResolvedDependency["origin"]; readonly: boolean }
  >();

  /**
   * `scopeDir` overrides the dir the visited project's scope carries — the
   * declaring parent's route-root spelling. A dependency's manifest loads
   * from its canonical root (the law below), but its scope answers in the
   * frame the parent's table spells: the compiler reads the project's files
   * through the parent's route root, and the prefix match needs the same
   * spelling on both sides. The root call spells the authored manifest's
   * own directory.
   */
  const visit = (m: Manifest, scopeDir?: string): void => {
    const dirKey = canonicalDir(m.dir);
    if (seen.has(dirKey)) return;
    seen.add(dirKey);
    visiting.add(dirKey);
    // Each dependency, resolved once through the shared resolver: the
    // physical package root (the walk's node), and the source root its
    // route imports answer under. The resolver's errors ride the declaring
    // manifest's display path.
    const resolved = m.dependencies.map((d) => {
      const one = sharedManifest(() => {
        try {
          return resolveDependency(m.dir, toParsedDependency(d));
        } catch (err) {
          if (err instanceof SharedManifestError) {
            throw new SharedManifestError(`${disp(m.filePath)}: ${err.message}`);
          }
          throw err;
        }
      });
      return { one, name: routeName(d.name) };
    });
    // The one-tree-per-package pass: a registry dependency whose npm name
    // the graph already resolved rides the first resolution's tree when the
    // two answers differ — the seam a mixed-install graph would otherwise
    // load twice under colliding module stems (the map's comment carries
    // the law). The first resolution's own entry records the tree; a same-
    // tree re-answer is the ordinary hoisted/nested layout and stays as
    // resolved.
    for (let i = 0; i < resolved.length; i++) {
      const one = resolved[i]!.one;
      if (one.packageName === "") continue;
      const first = rootByPackage.get(one.packageName);
      if (first === undefined) {
        rootByPackage.set(one.packageName, {
          root: one.root,
          canonicalRoot: one.canonicalRoot,
          sourceRoot: one.sourceRoot,
          origin: one.origin,
          readonly: one.readonly,
        });
      } else if (first.canonicalRoot !== one.canonicalRoot) {
        resolved[i] = {
          one: { ...one, root: first.root, canonicalRoot: first.canonicalRoot, sourceRoot: first.sourceRoot, origin: first.origin, readonly: first.readonly },
          name: resolved[i]!.name,
        };
      }
    }
    const dir = scopeDir ?? projectSourceRoot(m.dir, m.source);
    scopeDirByCanonical.set(dirKey, dir);
    const scope: DependencyScope = {
      // The scope dir spells the frame the parent's route root names: the
      // compiler reads this project's files through that route root and
      // prefix-matches them against this dir, so the two must agree (the
      // manifest itself may load from the canonical root — see the
      // recursion below — but the scope keeps the declaring spelling).
      dir,
      manifestPath: m.filePath,
      dependencies: resolved.map((r) => ({ name: r.name, root: r.one.sourceRoot })),
    };
    scopes.push(scope);
    pushed.push({ scope, resolved });
    for (const dep of resolved) {
      const packageRoot = dep.one.root;
      if (visiting.has(dep.one.canonicalRoot)) {
        const chain = [...visiting, packageRoot]
          .map((dir) =>
            dir === canonicalDir(manifest.dir) ? "." : relative(manifest.dir, dir).split(sep).join("/"),
          )
          .join(" -> ");
        throw new ManifestError(`${disp(m.filePath)}: circular dependency: ${chain}`);
      }
      // A dependency that declares its own rho.toml is a project: load and
      // validate that manifest like any other (a bad table surfaces as the
      // positioned error naming the dependency's manifest) and recurse into
      // its own table. The one manifest-less shape the resolver's entry
      // gate lets through is the compiled-only artifact set a path
      // dependency links — it ships no sources, so it answers as an empty
      // scope at its root and never recurses; the link flow owns its doors.
      // A REGISTRY dependency's recursion declares from its canonical root:
      // Node resolves a module's imports from its real path (symlinks
      // resolved), so a package a nested layout links in — pnpm's store
      // links under node_modules/.pnpm — resolves its own dependencies
      // through the node_modules planted beside the real tree. Walking up
      // from the link's spelling instead would leave the nested layout
      // after one step and lose every transitive install the layout
      // carries there. A PATH dependency declares in place: its authored
      // spelling is the frame (nothing is installed for it), so the
      // manifest loads exactly as spelled and the walk keeps the
      // declaring tree's own frame below it.
      const depManifestPath = join(
        dep.one.path !== undefined ? packageRoot : dep.one.canonicalRoot,
        "rho.toml",
      );
      let depHasManifest = false;
      try {
        depHasManifest = statSync(depManifestPath).isFile();
      } catch {
        depHasManifest = false;
      }
      if (depHasManifest) {
        visit(loadManifest(depManifestPath), dep.one.sourceRoot);
      } else if (!seen.has(dep.one.canonicalRoot)) {
        seen.add(dep.one.canonicalRoot);
        const emptyDir = packageRoot.split("\\").join("/");
        scopeDirByCanonical.set(dep.one.canonicalRoot, emptyDir);
        scopes.push({ dir: emptyDir, manifestPath: null, dependencies: [] });
      }
      // Backtrack: the guard set mirrors the current path only.
      visiting.delete(dep.one.canonicalRoot);
    }
  };

  visit(manifest);
  // The final spelling pass: every dependency of every scope is visited by
  // now, so each table entry spells the root exactly as the one scope that
  // carries it does — one string per physical tree, whichever route the
  // declaring scope reached it through (two entries of one table naming the
  // same project included; the pass runs after the walk for them).
  for (const { scope, resolved } of pushed) {
    for (let i = 0; i < scope.dependencies.length; i++) {
      const entry = scope.dependencies[i]!;
      const canonical = resolved[i]?.one.canonicalRoot;
      const recorded = canonical === undefined ? undefined : scopeDirByCanonical.get(canonical);
      if (recorded !== undefined) entry.root = recorded;
    }
  }
  return scopes;
}

/** This loader's dependency entry, shaped for the shared resolver. */
function toParsedDependency(d: ManifestDependency): ParsedDependency {
  if (d.kind === "path") {
    return {
      key: d.name,
      route: routeName(d.name),
      kind: "path",
      spelling: "path",
      path: d.path,
      root: d.root,
    };
  }
  return {
    key: d.name,
    route: routeName(d.name),
    kind: "registry",
    spelling: d.spelling,
    packageName: d.packageName,
    version: d.range,
  };
}

/** Where a project's build output lives: `target/<name>/<name>.wasm`. */
export function buildArtifactPath(manifest: Manifest): string {
  return join(manifest.dir, "target", manifest.name, `${manifest.name}.wasm`);
}

/** Where `rho package` writes: `target/package/<name>-<version>.zip`. */
export function packageArchivePath(manifest: Manifest): string {
  return join(manifest.dir, "target", "package", `${manifest.name}-${manifest.version}.zip`);
}

/** Where `rho pack` stages the npm publication: `target/pack/`. */
export function packStagingPath(manifest: Manifest): string {
  return join(manifest.dir, "target", "pack");
}

/**
 * The npm publication projection of a loaded manifest: rho.toml's identity
 * and dependency table projected one-way onto the `package.json` a
 * publication carries (see @play-rho/resolver's projection). The errors are
 * ManifestErrors: conflicting ranges for one package mapped by several
 * routes, a path dependency target outside the package.
 */
export function publicationProjectionFor(manifest: Manifest): PublicationProjection {
  return publicationProjection({
    name: manifest.name,
    version: manifest.version,
    ...(manifest.description !== undefined ? { description: manifest.description } : {}),
    ...(manifest.license !== undefined ? { license: manifest.license } : {}),
    source: manifest.source,
    manifestDir: manifest.dir,
    dependencies: manifest.dependencies.map(toParsedDependency),
  });
}

/**
 * The package document `rho pack` stages, and the authored entries that
 * ride with it: the pure projection for a pure rho package, or — when the
 * package root carries an authored `package.json` spelling a JS surface
 * (`exports`, `main`, `types`, `bin`) — the mixed package's merged document
 * (the authored JS surface preserved, the rho-owned identity and dependency
 * entries from the projection, `files` the authored list extended with the
 * projection's own entries) plus the authored `files` entries the staging
 * copies beside the source tree. The merge errors are ManifestErrors: a
 * dependency both surfaces spell with different ranges. A document that
 * spells no JS surface — a materialized cache or a stale copy — answers the
 * plain projection and no authored entries, the pure package's pack exactly.
 */
export function publicationForPack(manifest: Manifest): {
  json: string;
  files: string[];
  authoredFiles: string[];
  merged: boolean;
} {
  const projection = publicationProjectionFor(manifest);
  let authored: string | null = null;
  try {
    authored = readFileSync(join(manifest.dir, "package.json"), "utf8");
  } catch {
    authored = null;
  }
  if (authored !== null) {
    let merged: MergedPublication | null;
    try {
      merged = mergeAuthoredSurface(projection, authored);
    } catch (err) {
      // The merge's refusals are the shared grammar's errors — the CLI's
      // own `ManifestError` is the shape every pack failure line rides.
      if (err instanceof SharedManifestError) throw new ManifestError(err.message);
      throw err;
    }
    if (merged !== null) {
      return {
        json: merged.json,
        files: merged.files,
        authoredFiles: merged.authoredFiles,
        merged: true,
      };
    }
  }
  return { json: projection.json, files: projection.fields.files, authoredFiles: [], merged: false };
}

/**
 * The scaffold files `rho init` writes, as a map from manifest-relative path
 * to content: a rho.toml whose every section sits commented with an example,
 * a README stub naming the commands, a hello-world entry, a passing smoke
 * test (`rho test` is green out of the box), and a .gitignore for target/.
 * Exported so the tests can assert on the exact bytes and the CLI can keep
 * "write" and "kept" apart.
 */
export function scaffoldFiles(projectName: string): Record<string, string> {
  return {
    "rho.toml": [
      "[package]",
      `name = "${projectName}"`,
      'version = "0.1.0"',
      "",
      "# The program's entry file; the default is src/main.rho.",
      '# entry = "src/main.rho"',
      "",
      "# Build-time memory and out-of-memory reporting; every key is optional.",
      "# [build]",
      '# How a failed memory grow reports: "trap" (the default) fills the trap',
      '# record and traps; "hook" imports rho.oom and throws RhoOOM instead.',
      '# oom = "trap"',
      "# Linear memory in 64 KiB pages: the initial size (1..65536, default 1).",
      "# initial-pages = 1",
      "# The maximum in pages, at least initial-pages; absent, memory grows",
      "# unbounded.",
      "# max-pages = 16",
      "# true pins the maximum at initial-pages: memory never grows.",
      "# fixed-memory = false",
      "# The stack-budget check's budget in bytes (default 524288): a function",
      "# prologue traps when its frame would take the charged stack past it.",
      "# 0 disables the check entirely.",
      "# stack-budget = 524288",
      "# The module's name, written into the wasm name section for profilers.",
      '# module-name = "hello"',
      "# Write TypeScript declarations for the module's exported functions next",
      "# to it (<name>.d.ts); rho package ships them in the archive.",
      "# dts = false",
      "# The wasm feature tiers the build declares (the default leaves the",
      "# SIMD surface available and everything else baseline). A list that",
      '# omits "simd" rejects every SIMD call at its site (E0318) — the',
      "# baseline build for engines without wasm SIMD; a reserved tier",
      '# ("relaxed-simd", "threads", "tail-call", "memory64",',
      '# "js-promise-integration") declares the run target, and the glue',
      "# refuses a module on an engine that lacks the recorded features.",
      '# features = ["simd"]',
      "# The debug build: compile the debug_assert checks and trap on",
      "# integer overflow (+ - * on i32/i64) with a located record, and",
      "# keep the shadow call stack a trap's backtrace prints;",
      '# debug = "full" is the instrumented build — everything true',
      "# carries plus the debugger's step hook (a rho_debug.step call at",
      "# every statement boundary, the locals spilled to a frame shadow",
      "# block, the rho_debug section the rho-dap adapter decodes); it",
      "# implies alloc-log, and --wasmtime refuses it (the hook needs the",
      "# in-process engine). The default (false) compiles debug_assert to",
      "# nothing (its condition stays type-checked but never run) and",
      "# keeps the raw operators at the silent wasm wrap.",
      "# debug = false",
      '# The release build\'s overflow opt-in: "trap" turns the debug builds\'',
      "# integer overflow traps (+ - * on i32/i64) on in a release build —",
      "# the located record, no debug_assert, no shadow stack — for the",
      "# protocol and money code that wants the trap in production too. The",
      "# spelling rides the module's rho_abi record (the overflow-trap",
      '# policy name). The default ("wrap") keeps the silent wasm wrap:',
      "# 2147483647 + 1 is -2147483648.",
      '# overflow = "wrap"',
      '# The panic mode: "unwind" lowers traps and std/process',
      "# exit to throws that unwind through try_table landing pads, so",
      "# every defer and every RC drop between the trap and the export",
      "# boundary runs in reverse order. Needs the exception-handling wasm",
      "# tier on every engine the module runs under (the build records the",
      "# tier and hosts refuse by name) — the floor record",
      '# (lab/results/exception-handling.json) keeps the default "abort":',
      "# today's behavior, a trap stops the call with no cleanup.",
      '# panic = "abort"',
      "# The allocation log behind `rho run --leak-report`: every heap",
      "# allocation records its type and source line, and the report prints",
      "# the live-set histogram at exit. debug = true and debug = \"full\"",
      "# imply it. The default (false) emits none of it.",
      "# alloc-log = false",
      "# The cycle collector: every heap object links into a registry (+8",
      "# bytes per object) and the module exports rho_gc_collect() -> i32,",
      "# which runs Bacon-Rajan trial deletion over the whole heap and",
      "# answers the number of cycles freed — full-heap, O(live), idle-time",
      "# work the host calls between requests; a cycle-building soak ends at",
      "# zero live objects after the call. RC still frees everything acyclic",
      "# deterministically. The default (false) emits none of it —",
      "# byte-identical to the plain shape.",
      "# cycle-collector = false",
      "# The whole-heap reset: the module exports rho_abi_reset() -> i32,",
      "# which drops every object (each Drop hook exactly once, in",
      "# allocation order), rewinds the allocator, and zeroes the leak",
      "# counters — the per-request tool for request-shaped workloads,",
      "# legal only while the host holds no view (the web glue refuses it",
      "# while a view it handed out is live). The default (false) exports",
      "# nothing — byte-identical to the plain shape.",
      "# heap-reset = false",
      "# Static closures: every non-capturing closure creation folds into a",
      "# static immortal pool object below the bump heap, where string",
      "# literals live, so it is one address constant — no allocation, no",
      "# free-list traffic, no per-instance drop work; the value is the",
      "# function's own identity. Capturing closures and trait objects keep",
      "# today's heap objects. The default (false) emits none of it —",
      "# byte-identical to the plain shape.",
      "# static-closures = false",
      "# The coverage build: one counter per statement (bumped at the top of",
      "# each statement's range), the statement map in the rho_debug section;",
      "# 'rho test --coverage' turns it on for its own runs without a",
      "# manifest and prints per-file statements and lines. The default",
      "# (false) emits none of it.",
      "# coverage = false",
      "# The optional offline optimizer: true hands the built module to a",
      "# locally installed Binaryen wasm-opt (the speed ladder, -O2 by",
      "# default; 'rho build --wasm-opt[=1|2|3]' spells the same request) —",
      "# the artifact, the glue, the declarations and the package archive all",
      "# carry the optimized bytes. Never required: with no binary resolvable",
      "# the build notes and ships unoptimized, and a failed pass is a build",
      "# error with nothing written. The default (false) never runs the pass.",
      "# wasm-opt = false",
      "# The exit check's opt-out: true records 'allow-leaks' into the",
      "# module's rho_abi section and stops 'rho run'/'rho test' failing a",
      "# program whose objects are alive at exit (a daemon that never drops,",
      "# a fixture that leaks on purpose). The default (false) fails such a",
      "# run, printing the leak report under the failure.",
      "# allow-leaks = false",
      "",
      "# Named build profiles: each [profiles.<name>] table carries the same",
      "# keys as [build] and layers over it when a command selects it with",
      "# `rho build --profile <name>` (its keys win); the command-line flags",
      "# override either. The host's mode selects one without a flag: run and",
      "# test pick [profiles.dev] when the manifest defines it, build and",
      "# package [profiles.release] — every automatic decision logs one INFO",
      "# line naming its mode, its signal and its profile, and a release build",
      "# with debug (or alloc-log, or coverage) on warns (RHO_STRICT=1 fails",
      "# the build instead).",
      "# [profiles.release]",
      '# oom = "hook"',
      "# fixed-memory = true",
      "",
      "# [profiles.compat]",
      "# features = []",
      "",
      "# Per-export boundary configuration for `rho build --web`'s glue; every",
      "# key is optional. [web.views] puts an export's viewable values (the",
      "# Bytes/Array[byte] buffer kinds and the typed scalar arrays — Array[bool]",
      "# cannot view: JS has no boolean typed array) in zero-copy view mode:",
      "# `true` takes every viewable value of the export, a table lists the",
      "# values (arg0, arg1, ... for parameter positions, `result` for the",
      "# result). [web.chars] maps an export's char values to one-character",
      "# strings instead of code point numbers.",
      "# [web.views]",
      "# kernel = true",
      "# [web.views.mix]",
      "# arg0 = true",
      "# result = true",
      "# [web.chars]",
      '# ord = "string"',
      "",
      "# Dependencies (optional): a name maps either to a directory inside the",
      '# project — `import "name/file";` resolves file.rho under it — or to an',
      '# npm package; `import "name/module";` resolves module.rho under the',
      "# installed package. `rho add <package>` writes the entry and installs",
      "# the package in one step; a path entry stays hand-written. The",
      "# compiler never fetches: installing is the package manager's job. A",
      "# dependency may carry its own rho.toml with its own [dependencies].",
      "# The standard library is no exception — a program importing `std/...`",
      "# adds the package like any other:",
      "# [dependencies]",
      '# std = { package = "@play-rho/std", version = "^0.1.0" }',
      '# geom = "vendor/geom"',
      '# words = { npm = "^4.0.0" }',
      "",
    ].join("\n"),
    "README.md": [
      `# ${projectName}`,
      "",
      "A rho project: `rho.toml` configures it, `src/main.rho` is the entry, and",
      "`src/main.test.rho` is a smoke test. Run the commands from this directory:",
      "",
      "- `rho run` — build and run the entry",
      "- `rho test` — run every `*.test.rho` under the project",
      "- `rho check` — type-check without emitting Wasm",
      "- `rho fmt` — format the sources in place",
      `- \`rho build\` — write \`target/${projectName}/${projectName}.wasm\``,
      "- `rho package` — zip the project for distribution",
      "",
    ].join("\n"),
    [join("src", "main.rho")]: [
      "// `println` writes a line; \"${expr}\" interpolates any value with Show.",
      "// The [dependencies] table in rho.toml names the packages an import",
      "// resolves through — the standard library (@play-rho/std) is no",
      "// exception.",
      "",
      "fn main() {",
      '  println("hello, world");',
      "}",
      "",
    ].join("\n"),
    [join("src", "main.test.rho")]: [
      "// title: smoke — the scaffold compiles and runs",
      "",
      "// A test's verdict is its run's exit status: main returns 0 when the",
      "// checks passed, 1 with the failure printed when one did not.",
      "// Expectations live in code, never in comment headers. This scaffold",
      "// declares no dependency, so the checks are plain code; the std/test",
      "// suite is the shape once a project declares the standard library.",
      "fn main() -> i32 {",
      "  if 2 + 2 != 4 {",
      '    println("smoke: want 4, got a different sum");',
      "    return 1;",
      "  }",
      "  0",
      "}",
      "",
    ].join("\n"),
    ".gitignore": "/target\n",
  };
}

/**
 * The library scaffold's files (`rho init --lib`), as a map from
 * manifest-relative path to content. A library is a project whose entry
 * module has no `main`: its `pub fn`s are the wasm exports the
 * `rho build --lib` artifact set ships, so the manifest names the entry
 * explicitly, the module carries a small public API, and the std/test
 * suite beside it is what `rho test` runs. The npm dev harness
 * (`package.json`) spells the author's three commands — `npm test`,
 * `npm run build`, `npm run pack` — every one runnable as it stands, with
 * the `rho` command on PATH the only prerequisite. Exported so the tests
 * can assert the exact bytes.
 */
export function scaffoldLibFiles(projectName: string): Record<string, string> {
  // The names the emitted rho and JS code spell: the module's qualified
  // name is a rho identifier (a bare `import "<name>";` refuses a name the
  // path's last segment cannot borrow — E0200 names the `as` cure), and
  // the loader name is the generated declarations' own (rhoTsPrefix, the
  // same mapper the artifact set's .d.ts uses), so a scaffold of any
  // manifest-legal name spells names that resolve.
  const tsPrefix = rhoTsPrefix(projectName);
  const moduleQual = tsPrefix.charAt(0).toLowerCase() + tsPrefix.slice(1);
  const importLine = moduleQual === projectName ? `import "${projectName}";` : `import "${projectName}" as ${moduleQual};`;
  return {
    "rho.toml": [
      "[package]",
      `name = "${projectName}"`,
      'version = "0.1.0"',
      "",
      "# The library's entry module: its pub fns are the wasm exports the",
      "# 'rho build --lib' artifact set ships. There is no main — a library",
      "# exports functions, it does not run; 'rho test' runs the *.test.rho",
      "# files beside the module. The manifest's full key reference ([build],",
      "# [profiles], [dependencies]) is documented in the program scaffold",
      "# ('rho init').",
      `entry = "src/${projectName}.rho"`,
      "",
    ].join("\n"),
    [join("src", `${projectName}.rho`)]: [
      `// ${projectName} — the library scaffold's public module. The \`pub fn\`s below are`,
      "// the whole host surface: `rho build --lib` roots the wasm's exports on",
      "// them, and everything without `pub` stays private (unused private code",
      "// is tree-shaken out of the build). There is no `main`: a library",
      "// exports functions, it does not run — `rho test` runs the *.test.rho",
      "// files beside this module.",
      "",
      "/// Double an integer — the boundary carries it out as a JS number.",
      "pub fn twice(x: i32) -> i32 {",
      "  x * 2",
      "}",
      "",
      "/// Greet one name; the boundary carries the string out as a JS string.",
      "pub fn greet(name: string) -> string {",
      '  "hello, ${name}!"',
      "}",
      "",
    ].join("\n"),
    [join("src", `${projectName}.test.rho`)]: [
      `// title: ${projectName} — the scaffold's test suite`,
      "",
      importLine,
      "",
      "// The suite's verdict is its run's exit code — 0 only when every",
      "// check passed, 1 with the failures printed when one did not.",
      "// Expectations live in code, never in comments. This scaffold declares",
      "// no dependency, so the checks are plain code; the std/test suite is",
      "// the shape once the project declares the standard library.",
      "fn main() -> i32 {",
      `  if ${moduleQual}.twice(21) != 42 {`,
      '    println("twice: want 42");',
      "    return 1;",
      "  }",
      `  if ${moduleQual}.greet("world") != "hello, world!" {`,
      '    println("greet: want the greeting");',
      "    return 1;",
      "  }",
      "  0",
      "}",
      "",
    ].join("\n"),
    "package.json":
      JSON.stringify(
        {
          name: `${projectName}-dev`,
          private: true,
          scripts: {
            test: "rho test",
            build: "rho build --lib --out dist",
            pack: "rho build --lib --out dist && npm pack ./dist --pack-destination dist",
          },
        },
        null,
        2,
      ) + "\n",
    "README.md": [
      `# ${projectName}`,
      "",
      "A rho library: `src/" + projectName + '.rho` is the public module — its `pub fn`s are the',
      "wasm exports the artifact set ships — and `src/" + projectName + ".test.rho` holds the",
      "test suite. There is no `main`: a library exports functions, it does not",
      "run, so `rho test` and `rho build --lib` are its commands (`rho run` is for",
      "programs).",
      "",
      "From this directory, with the `rho` command on your PATH:",
      "",
      "- `npm test` — run the suite (`rho test`)",
      "- `npm run build` — write the publishable artifact set into `dist/`",
      "- `npm run pack` — build it and pack the npm tarball into `dist/` (the",
      "  tarball's name carries the package's version; `npm pack` prints it)",
      "",
      "## Try it from rho",
      "",
      "A program beside the module imports it by name — save as `src/try.rho`:",
      "",
      "```rho",
      importLine,
      "",
      "fn main() {",
      `  println(${moduleQual}.greet("rho"));`,
      "}",
      "```",
      "",
      "Run it with `rho run src/try.rho`.",
      "",
      "## Try it from JavaScript or TypeScript",
      "",
      "In a fresh directory beside this project — no hand edits, the tarball is",
      "the whole package:",
      "",
      "```sh",
      "mkdir ../consumer && cd ../consumer",
      "npm init -y",
      `npm install ../dist/${projectName}-<version>.tgz`,
      "node try.mjs",
      "```",
      "",
      "`try.mjs`:",
      "",
      "```js",
      `import { load${tsPrefix} } from "${projectName}";`,
      "",
      `const lib = await load${tsPrefix}();`,
      "console.log(lib.twice(21)); // 42",
      'console.log(lib.greet("JS")); // hello, JS!',
      "```",
      "",
      "The generated `dist/" + projectName + ".d.ts` is the surface's contract: a program",
      "importing the package under `tsc --strict` is the acceptance. The authoring",
      "guide — the two library shapes, versioning, publishing — is the site's",
      "publishing page: https://play-rho.github.io/rho/docs/publishing/.",
      "",
    ].join("\n"),
    ".gitignore": "/target\n/dist\nnode_modules/\n*.tgz\n",
  };
}

/**
 * A usable package name for a scaffold in `dir`: the directory's name with
 * anything outside the allowed alphabet replaced by '-', collapsed, and an
 * empty result rejected — a directory called `my app!` scaffolds `my-app`.
 */
export function scaffoldName(dir: string): string {
  const raw = basename(resolve(dir));
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "");
  if (!NAME_PATTERN.test(cleaned)) {
    throw new ManifestError(
      `cannot derive a package name from '${raw}' — pass a project directory whose name works as a package name`,
    );
  }
  return cleaned;
}

