/**
 * The module a `.rho` import serves, as the Node-side integrations build it:
 * `@play-rho/register` (the `module.registerHooks` hooks), the esbuild plugin
 * and the webpack loader all compile a `.rho` file with @play-rho/compiler
 * and answer an ES-module source that instantiates it. The vite plugin keeps
 * its own embedding (its build emits the wasm as an asset and resolves the
 * externs module against the vite root) but rides the same project-context
 * machinery, so this module is the shared home for everything the loaders
 * hold in common:
 *
 * - `rhoHostContextForFile` — the project context at a `.rho` file: the
 *   enclosing `rho.toml`'s `[build]` emit options — the host's MODE layered
 *   (`[profiles.<mode>]` over `[build]`, the precedence) and the
 *   explicit `debug` option applied — plus the `[dependencies]` scope graph
 *   and the `[web]` glue configuration when a manifest sits above it (the
 *   CLI's walk, or the integration's pinned `config` path, or none under
 *   `config: null`), or the single-file defaults — one root scope over the
 *   file's directory, no dependencies (a package import names itself in a
 *   rho.toml). `stdDeclared` reports whether the project declares the `std`
 *   route; a host whose resolver answers std-prefixed misses wraps it with
 *   `resolverWithStdCure` when false, so the undeclared import names the
 *   declaration and install steps.
 * - `rhoDiagnosticsMessage` — the compile diagnostics as one refusal
 *   message: every diagnostic formatted with its file, line:col and a
 *   source snippet, exactly the way the CLI prints them.
 * - `embedGlueModule` — the generated ES module: the `rho build --web` glue
 *   (`generateGlue`) embedded with its load entry un-exported and `main`
 *   injected into the returned object, then an epilogue that instantiates
 *   the module once at import time (top-level await) and binds the exports.
 *   The wasm rides the source as base64 (a loader module has no file beside
 *   it to read), the write shim branches on `process.versions.node` (Node
 *   streams, the browser console), and the whole module object rides the
 *   default export beside the named per-export bindings. A debug build
 *   (the host resolved debug on) passes the source table through, and the
 *   glue renders the trap record and the shadow call stack under a runtime
 *   error — the dev flavor adds the page-unload leak report.
 * - `generateModuleDeclarations` / `writeModuleDeclarations` — the `.d.ts`
 *   written beside each `.rho` source, so `import { fn } from "./app.rho"`
 *   type-checks with no editor plugin: one `export declare const` per
 *   exported `pub fn` (typed by the module's own `rho_abi` section), `main`
 *   when there is one, the `trapState`/`liveObjects`/`setWrite` surface, and
 *   the module-named imports interface for a module with externs. The vite
 *   plugin re-exports the generator under its name; the webpack loader and
 *   the esbuild plugin write it beside the source with the shared writer.
 *
 * Node-side by design (it reads the filesystem); the generated module it
 * answers is browser-safe.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, type Dirent } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type {
  Diagnostic,
  EmitOptions,
  ParamDefault,
  ProjectModuleInfo,
  ProjectOptions,
  ProjectScope,
  RhoAbiValueType,
} from "@play-rho/compiler";
import { RHO_ABI_MAJOR, RHO_ABI_MINOR } from "@play-rho/compiler/constants";
import {
  formatDiagnostic,
  locateDiagnostic,
  readRhoAbi,
  rhoTsNames,
  rhoValueTsType,
  tsParamName,
  walkDeclarableMethods,
} from "@play-rho/compiler/host";
import { generateGlue } from "./glue.js";
import type { GlueCharSpec, GlueDebugCarry, GlueResultSpec, GlueViewSpec, ModuleImport } from "./glue.js";
import { rhoCacheLookup, rhoCachedProjectCompile } from "./cache.js";
import { enabledUnitFeaturesOf, findManifest, loadDependencyScopes, loadManifest, type BuildConfig, type WebConfig } from "./manifest.js";

// The declaration pass compiles only when its cache lookup misses; the
// compiler's pipeline (the main entry's graph) loads on that miss alone.
let compileProject: (typeof import("@play-rho/compiler"))["compileProject"] | undefined;

/** Load the compile pipeline once; later calls answer the same module. */
async function loadCompiler(): Promise<void> {
  compileProject ??= (await import("@play-rho/compiler")).compileProject;
}
import type { HostLogLine, HostMode, ModeDecision } from "./hostmode.js";
import { resolveHostBuild } from "./hostmode.js";

/**
 * A refusal from the embedding pipeline itself — a module without a
 * readable `rho_abi` section, a glue whose shape moved, or a program whose
 * externs have no configured host. The loaders surface the message as the
 * import's failure (the register) or the build's error (the esbuild
 * plugin); it is never a raw engine crash.
 */
export class RhoEmbedError extends Error {}

/**
 * The `[build]` section resolved into the compiler's emit options — the
 * same mapping the CLI's build flags layer over (a TOML `stack-budget = 0`
 * spells the API's `false`, the one documented way to disable the check).
 * The debug build implies the allocation log (a debugging build carries the
 * leak report's side table), and the whole-heap instruments carry through —
 * the same shape `resolveBuildOptions` produces for the CLI.
 */
function emitOptionsFromBuild(build: BuildConfig): EmitOptions {
  const allocLog = build.debug === true || build.debug === "full" || build.allocLog === true;
  return {
    oom: build.oom,
    ...(build.initialPages !== undefined ? { initialPages: build.initialPages } : {}),
    ...(build.maxPages !== undefined ? { maxPages: build.maxPages } : {}),
    ...(build.sharedRegionBytes !== undefined ? { sharedRegionBytes: build.sharedRegionBytes } : {}),
    ...(build.fixedMemory ? { fixedMemory: true } : {}),
    ...(build.stackBudget !== undefined
      ? { stackBudget: build.stackBudget === 0 ? false : build.stackBudget }
      : {}),
    ...(build.moduleName !== undefined ? { moduleName: build.moduleName } : {}),
    ...(build.features !== undefined ? { features: build.features } : {}),
    ...(build.debug !== undefined ? { debug: build.debug } : {}),
    ...(build.overflow !== undefined ? { overflow: build.overflow } : {}),
    ...(build.panic !== undefined ? { panic: build.panic } : {}),
    // The map's sources mode (`[build] sourcemap-sources`): the same key
    // the CLI's build applies — a host that emits the map (the bundler
    // plugins' asset) publishes package-relative sources and no embedded
    // text when the package spells `paths`.
    ...(build.sourcemapSources !== undefined ? { sourcemapSources: build.sourcemapSources } : {}),
    ...(build.coverage === true ? { coverage: true } : {}),
    ...(allocLog ? { allocLog: true } : {}),
    ...(build.cycleCollector === true ? { cycleCollector: true } : {}),
    ...(build.heapReset === true ? { heapReset: true } : {}),
    ...(build.staticClosures === true ? { staticClosures: true } : {}),
    ...(build.define !== undefined ? { define: build.define } : {}),
  };
}

/**
 * Forward slashes, no trailing separator — the display-path spelling every
 * scope table matches against.
 */
function displayDirOf(dir: string): string {
  const slashed = dir.split(path.sep).join("/");
  return slashed.length > 1 && slashed.endsWith("/") ? slashed.slice(0, -1) : slashed;
}

/** A file's display path: relative to the working directory when shorter. */
export function displayPathOf(file: string): string {
  const rel = path.relative(process.cwd(), file);
  return rel.length > 0 && !rel.startsWith("..") ? rel : file;
}

/** Options of the shared per-file host context (`rhoHostContextForFile`). */
export interface RhoHostContextOptions {
  /**
   * The host's mode decision (mode + the signal that decided it), as
   * `viteMode` / `webpackMode` / `nodeEnvMode` answered or the CLI's command
   * default. The mode maps the manifest's `[profiles.dev]` /
   * `[profiles.release]` table over `[build]` (the precedence); the
   * per-file lines ride back for the caller to print once.
   */
  modeDecision: ModeDecision;
  /**
   * The host's raw mode string (vite's config.mode, webpack's mode): when
   * the manifest defines a `[profiles.<raw>]` table, it selects instead of
   * the abstract dev/release mapping.
   */
  rawModeName?: string;
  /**
   * The `rho.toml` every compile through this context runs with: a path
   * (relative to the working directory, absolute passes through) pins one
   * manifest for every file; `null` removes the manifest walk entirely —
   * every file compiles standalone. Default: the walk up from each file.
   * A pinned manifest must exist — a miss is the manifest loader's own
   * user-facing error.
   */
  config?: string | null;
  /** The host spelling the decision line names ("vite", "webpack", …). */
  host: string;
  /**
   * Emit the decision line even when nothing resolved (no manifest, no
   * profile, no override): the plugins always log their automatic mode
   * decision — the loaders print once per build, on the first compile.
   */
  alwaysLogDecision?: boolean;
  /**
   * Escalates the warning law to errors (the integration's strict option;
   * `RHO_STRICT=1` applies without it): a release build with debug (or
   * alloc-log, or coverage) on comes back as an error-level line, which
   * each host turns into its own refusal.
   */
  strict?: boolean;
  /**
   * The explicit debug option (rhoPlugin({ debug }), the loader's spelling):
   * when spelled it overrides whatever the manifest and the mode-mapped
   * profile resolved — true, false and "full" alike.
   */
  debug?: boolean | "full";
  /**
   * The integration's own feature-gate override, spelled like the compiler's
   * `build.features`: when present it decides the gate — an omitted tier is
   * rejected at its use sites — over the manifest's `[build] features`, the
   * way a CLI flag overrides its manifest key. Absent, the manifest's list
   * (or the compiler's default) stands — features never vary by mode.
   */
  features?: string[];
  /**
   * The integration's own build-time constant overrides (`rhoPlugin({
   * define })`, the loaders' spelling): layered OVER the manifest's
   * `[build.define]` per key — the host's explicit configuration wins,
   * the way a CLI flag does. Values are the raw texts the compiler parses
   * against each constant's declared type (E0210 on a mismatch, W0204 for
   * a name nothing declares).
   */
  define?: Record<string, string>;
}

/**
 * The project context at the .rho file `file`: what `compileProject` runs
 * with, the `[web]` glue configuration the generated module applies, the
 * manifest that answered (null for a standalone file), and the log lines the
 * host's mode decision and the warning law produced — the caller prints them
 * once per build, in its own voice.
 *
 * A `rho.toml` above the file (the CLI's walk, or the pinned `config`)
 * supplies the mode-resolved `[build]` emit options, the `[dependencies]`
 * and the `[web]`; manifest, profile-activation and dependency-graph errors
 * throw with the loader's user-facing message (`ManifestError` /
 * `ProfileError`). Without a manifest the file compiles as a single-file
 * program: one root scope over its directory, no dependencies — an import
 * that wants a package names it in a rho.toml. The context reports whether
 * the project declares the `std` route (`stdDeclared`): a host whose
 * resolver answers std-prefixed misses wraps it with
 * `resolverWithStdCure` when false, so an undeclared std import names the
 * declaration and install steps instead of a bare cannot-resolve.
 */
export function rhoHostContextForFile(
  file: string,
  opts: RhoHostContextOptions,
): {
  projectOptions: ProjectOptions;
  web: WebConfig;
  manifestPath: string | null;
  base: BuildConfig;
  lines: HostLogLine[];
  debugCarry: boolean;
  /** True when the project's dependency table declares a `std` route. */
  stdDeclared: boolean;
} {
  // The integration's own feature gate rides LAST over the manifest's — an
  // explicit features list on the integration wins over the manifest's,
  // like a CLI flag does.
  const gate: EmitOptions = opts.features !== undefined ? { features: opts.features } : {};
  const gated = opts.features !== undefined;
  const manifestPath =
    opts.config === null
      ? null
      : opts.config !== undefined
        ? path.isAbsolute(opts.config)
          ? opts.config
          : path.resolve(process.cwd(), opts.config)
        : findManifest(path.dirname(file));
  if (manifestPath === null) {
    const dir = displayDirOf(path.dirname(file));
    const scopes: ProjectScope[] = [{ dir, dependencies: [] }];
    const decision = resolveHostBuild({
      host: opts.host,
      manifest: undefined,
      mode: opts.modeDecision.mode,
      signal: opts.modeDecision.signal,
      ...(opts.rawModeName !== undefined ? { rawModeName: opts.rawModeName } : {}),
      ...(opts.debug !== undefined ? { debug: opts.debug } : {}),
      ...(opts.alwaysLogDecision === true ? { alwaysLogDecision: true } : {}),
    ...(opts.strict === true ? { strict: true } : {}),
    });
    return {
      projectOptions: {
        scopes,
        dependencyUnits: dependencyUnitsFor(scopes),
        // The integration's own define table (no manifest beneath it, so
        // there is nothing to layer over — the table alone decides).
        ...(gated || opts.define !== undefined
          ? { build: { ...gate, ...(opts.define !== undefined ? { define: opts.define } : {}) } }
          : {}),
      },
      web: {},
      manifestPath: null,
      base: decision.base,
      lines: decision.lines,
      debugCarry: decision.debugCarry,
      stdDeclared: false,
    };
  }
  const manifest = loadManifest(manifestPath);
  const decision = resolveHostBuild({
    host: opts.host,
    manifest,
    mode: opts.modeDecision.mode,
    signal: opts.modeDecision.signal,
    ...(opts.rawModeName !== undefined ? { rawModeName: opts.rawModeName } : {}),
    ...(opts.debug !== undefined ? { debug: opts.debug } : {}),
    ...(opts.alwaysLogDecision === true ? { alwaysLogDecision: true } : {}),
    ...(opts.strict === true ? { strict: true } : {}),
  });
  // The dependency scopes are the manifest walk's alone: the table is the
  // whole route law, and nothing joins it that the project did not declare.
  const scopes: ProjectScope[] = loadDependencyScopes(manifest).map(({ dir, dependencies }) => ({
    dir,
    dependencies,
  }));
  const stdDeclared = scopes[0]!.dependencies.some((dep) => dep.name === STD_ROUTE_NAME);
  // The manifest's `[features]` selection rides the compile options beside
  // the `[build]` ones: the table's declared names join the cfg vocabulary,
  // its default-on names compile in — the same law a CLI build applies.
  const unitFeatures = enabledUnitFeaturesOf(manifest);
  return {
    projectOptions: {
      scopes,
      dependencyUnits: dependencyUnitsFor(scopes),
      ...(unitFeatures !== undefined ? { unitFeatures } : {}),
      // The mode-resolved [build] (profiles layered, the explicit debug
      // option applied), with the loader's own feature gate and define
      // table last — each the host's explicit configuration over the
      // manifest's.
      build: {
        ...emitOptionsFromBuild(decision.base),
        ...(gated ? gate : {}),
        // The manifest's `[host]` table rides the compile options: the
        // host-surface setting (`wasi = "none" | "streams" | "fs" | "full"`)
        // gates the WASI needs at their sites, the same shape a CLI build
        // gets.
        ...(manifest.host.wasi !== undefined ? { host: manifest.host } : {}),
        ...(opts.define !== undefined
          ? {
              define: {
                ...(decision.base.define ?? {}),
                ...opts.define,
              },
            }
          : {}),
      },
    },
    web: manifest.web,
    manifestPath,
    base: decision.base,
    lines: decision.lines,
    debugCarry: decision.debugCarry,
    stdDeclared,
  };
}

/** The route name the standard library's imports spell (`std/json`). */
export const STD_ROUTE_NAME = "std";

/**
 * True when `scopes`' root project declares the `std` route — the one case
 * where a std-prefixed miss is a MISSING UNIT under a declared dependency
 * (the compiler's own cannot-resolve names it), not an undeclared route.
 */
export function stdRouteDeclared(scopes: ProjectScope[] | undefined): boolean {
  return scopes?.[0]?.dependencies.some((dep) => dep.name === STD_ROUTE_NAME) === true;
}

/**
 * Whether the scope the importing file belongs to declares the `std` route.
 * The file's scope is the one whose directory prefixes it deepest — the
 * compiler's own scope law (`scopeOfDisplay`), the scope whose table routes
 * the file's imports. A file inside a TRANSITIVE project whose own manifest
 * declares std (an installed @rho-libs package's units importing
 * `std/bytesio`) resolves through that declaration: the wrapper's null on
 * the as-written candidate is one missed location, not the whole law — the
 * compiler's dependency-root location answers next. Only a file whose own
 * scope names no std route turns the miss into the cure.
 */
function importingScopeDeclaresStd(
  scopes: ProjectScope[] | undefined,
  importingFile: string,
): boolean {
  let best: ProjectScope | undefined;
  let bestLen = -1;
  for (const scope of scopes ?? []) {
    const dir = scope.dir;
    if (importingFile === dir || importingFile.startsWith(`${dir}/`)) {
      if (dir.length > bestLen) {
        best = scope;
        bestLen = dir.length;
      }
    }
  }
  const scope = best ?? scopes?.[0];
  return scope?.dependencies.some((dep) => dep.name === STD_ROUTE_NAME) === true;
}

/**
 * The resolver a host compiles with: every unresolved import whose cure a
 * HOST can name — one the compiler's own cannot-resolve diagnostic cannot
 * see — throws here, before the compiler reports a bare miss.
 *
 * Two cures, in law order:
 *
 * - The undeclared-std cure (the default, every host): a std-prefixed
 *   candidate that the base resolver misses, in a project whose own scope
 *   names no std route, names `rho add @play-rho/std` — the standard
 *   library is the ordinary `@play-rho/std` npm package — with the exact
 *   rho.toml entry plus the hand install as the fallback. A project that
 *   declares the route gets the base resolver back untouched: a missing
 *   unit under a declared dependency is the compiler's own cannot-resolve
 *   diagnostic, which names the declared root. A project-local `std/`
 *   module answers through the base resolver before any cure fires — the
 *   route is the project's own. The cure fires only for a file whose OWN
 *   scope names no std route: a unit inside a transitive package whose
 *   manifest declares std (the installed @rho-libs tree) misses the
 *   as-written location lawfully — the dependency-root location answers
 *   next — so its null flows through and the compiler keeps probing (see
 *   importingScopeDeclaresStd).
 *
 * - The manifest cure (a rho source with NO governing rho.toml): a
 *   manifest-less file is a dependency-free convenience until an import
 *   needs a route. A package-shaped miss (`head/tail` — the as-written
 *   spelling the base resolver already probed as a local module and found
 *   nothing under) cannot resolve without a project manifest, so the
 *   refusal names the manifest cure first: `rho init` scaffolds the
 *   project, `rho add <package>` declares the route and installs the
 *   package, the hand entry plus its install is the fallback — and the
 *   same miss still names the missing local module reading, since a typo
 *   of the project's own file is the other way to land here.
 *   Dependency-free files never reach it (nothing misses), and the walk
 *   answers once per miss — the error path, never the compile path.
 *   "Governing" is the host's word: a pinned `config` manifest governs
 *   sources the walk-up cannot reach, so hosts that pin one pass it (the
 *   third argument — a path answers "governed", `null` answers
 *   "standalone by config"); without one the wrapper walks up from the
 *   importing file at resolve time.
 *
 * Neither cure derives anything from package.json or node_modules: the
 * user names the package, the tools name the commands.
 */
export function resolverWithStdCure(
  scopes: ProjectScope[] | undefined,
  base: NonNullable<ProjectOptions["resolve"]>,
  manifestPath?: string | null,
): NonNullable<ProjectOptions["resolve"]> {
  const manifestCure = (importingFile: string, named: string): string => {
    const head = named.includes("/") ? named.slice(0, named.indexOf("/")) : named;
    return (
      `${displayPathOf(importingFile)} imports '${named}' and nothing answers — this directory has no rho.toml, ` +
      `so imports resolve inside the directory alone and a package import has no route: ` +
      `'rho init' scaffolds the project manifest, then 'rho add <package>' declares the route and installs ` +
      `the package ('${head} = { version = "..." }' plus its npm install by hand works too); ` +
      `if '${head}' is a module of your own, its file is simply missing`
    );
  };
  // The module stem a resolver candidate names: the compiler's calls carry
  // the FILE-module shape (`x/y.rho`), the import the user wrote carries
  // none (`x/y`) — the display and the shape probe both read the stem.
  const stemOf = (candidate: string): string =>
    candidate.endsWith(".rho") ? candidate.slice(0, -".rho".length) : candidate;
  // Both module shapes the compiler probes for one import, answered
  // against the importing file's own directory: the cure fires only when
  // NEITHER exists on disk. A miss the next candidate would still answer —
  // `x/y` whose directory module `x/y/mod.rho` sits beside the importer,
  // missed while the resolver probed `x/y.rho` — must flow through to that
  // probe, never refuse with a cure for a program that resolves.
  const neitherShapeExists = (importingFile: string, imported: string): boolean => {
    const baseDir = importingFile === "<root>" ? process.cwd() : path.dirname(importingFile);
    const stem = stemOf(imported);
    return !existsSync(path.join(baseDir, `${stem}.rho`)) && !existsSync(path.join(baseDir, stem, "mod.rho"));
  };
  if (stdRouteDeclared(scopes)) return base;
  return (imported, importingFile) => {
    const answer = base(imported, importingFile);
    if (answer !== null) return answer;
    // Every read below rides a miss — the error path, never the compile
    // path. A host that pinned a manifest (or removed the walk with
    // `config: null`) answers directly; the default walks up from the
    // importing file, the compiler's root placeholder standing for the
    // working directory.
    const manifestMissing =
      manifestPath !== undefined
        ? manifestPath === null
        : findManifest(importingFile === "<root>" ? process.cwd() : path.dirname(importingFile)) === null;
    const named = stemOf(imported);
    const routed = !imported.startsWith("./") && !path.isAbsolute(imported) && imported.includes("/");
    // A directory-ENTRY candidate (`x/mod.rho`) is also the compiler's
    // files-inside-module existence probe for `x/y`'s parent — refusing
    // there would name the parent before the real shape ever probed.
    const shapeProbe = imported.endsWith("/mod.rho");
    const shapesMissing = neitherShapeExists(importingFile, imported);
    const stdMiss =
      !importingScopeDeclaresStd(scopes, importingFile) &&
      (imported === STD_ROUTE_NAME ||
        (imported.startsWith(`${STD_ROUTE_NAME}/`) && !imported.endsWith("/mod.rho")));
    const stdCure =
      `run 'rho add @play-rho/std' (it declares ` +
      `'${STD_ROUTE_NAME} = { package = "@play-rho/std", version = "^0.1.0" }' in rho.toml's [dependencies] and installs it), ` +
      `or declare that entry and run 'npm install @play-rho/std' by hand`;
    // The manifest cure: a package-shaped miss under no rho.toml at all,
    // both module shapes having answered nothing on disk. The std reading
    // rides the same refusal with its exact package named — the generic
    // entry placeholder would misname it (`std`'s package is
    // @play-rho/std, not `std`).
    if (manifestMissing && !shapeProbe && shapesMissing && (routed || stdMiss)) {
      throw new RhoEmbedError(
        stdMiss
          ? `${manifestCure(importingFile, named)} — the standard library is an ordinary package: ${stdCure}`
          : manifestCure(importingFile, named),
      );
    }
    if (stdMiss && shapesMissing) {
      throw new RhoEmbedError(
        `${displayPathOf(importingFile)} imports '${named}' — the standard library is an ordinary package: ${stdCure}`,
      );
    }
    return answer;
  };
}

/**
 * The units each dependency of the ROOT scope offers — the table the
 * compiler's forgotten-import diagnostic reads. The root scope's table is
 * the one that routes the project's own files, so its dependencies are the
 * imports a missing-qualifier diagnostic can honestly name; a dependency
 * root that cannot be read contributes nothing. The values are the units
 * directly under the root, in readdir order — the `.rho` stems and, the
 * module law's second shape, the `x/` directories holding an entry
 * `mod.rho` (a directory without one is a plain folder of file modules and
 * contributes its files, never its own name).
 */
export function dependencyUnitsFor(scopes: ProjectScope[] | undefined): ReadonlyMap<string, string[]> {
  const table = new Map<string, string[]>();
  const root = scopes?.[0];
  if (root === undefined) return table;
  for (const dep of root.dependencies) {
    if (table.has(dep.name)) continue;
    let entries: Dirent[];
    try {
      entries = readdirSync(dep.root, { withFileTypes: true });
    } catch {
      continue;
    }
    const units: string[] = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".rho")) {
        units.push(entry.name.slice(0, -".rho".length));
      } else if (entry.isDirectory() && existsSync(path.join(dep.root, entry.name, "mod.rho"))) {
        units.push(entry.name);
      }
    }
    table.set(dep.name, units);
  }
  return table;
}

/** The offsets each of `source`'s lines starts at (line 1 starts at 0). */
export function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/**
 * The compile diagnostics as one refusal message: every diagnostic located
 * in its own module and formatted with file, line:col and a source snippet
 * — the CLI's own print, one string.
 */
export function rhoDiagnosticsMessage(file: string, diagnostics: Diagnostic[], modules: ProjectModuleInfo[]): string {
  const parts = diagnostics.map((diag) => {
    const { module, local } = locateDiagnostic(diag, modules);
    return formatDiagnostic(module.source, local, displayPathOf(module.path));
  });
  return `${displayPathOf(file)} does not compile:\n\n${parts.join("\n\n")}`;
}

/**
 * The structured location of one diagnostic, for the build tools that
 * carry one beside the message — esbuild's `errors[].location`, webpack's
 * `loc`, the vite overlay's `loc`. Resolved the way the formatted message
 * is: the diagnostic's span lands in its own module (an imported unit's
 * error points into that unit's file, not the root's), the line is
 * 1-based and the column 0-based — esbuild's spelling, and webpack's
 * loc follows the same convention its own parser positions use. `length`
 * and `endLine`/`endColumn` carry the span's extent; `lineText` is the
 * offending line's text.
 */
function rhoDiagnosticLocation(
  diag: Diagnostic,
  modules: ProjectModuleInfo[],
): {
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  length: number;
  lineText: string;
} {
  const { module, local } = locateDiagnostic(diag, modules);
  const starts = lineStartsOf(module.source);
  const lineOf = (offset: number): { line: number; column: number } => {
    const clamped = Math.max(0, Math.min(offset, module.source.length));
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1]! <= clamped) line++;
    return { line: line + 1, column: clamped - starts[line]! };
  };
  const start = lineOf(local.start);
  const end = lineOf(Math.max(local.start, local.end));
  const lineStart = starts[start.line - 1]!;
  const lineEnd = start.line < starts.length ? starts[start.line]! - 1 : module.source.length;
  return {
    file: module.path,
    line: start.line,
    column: start.column,
    endLine: end.line,
    endColumn: end.column,
    length: Math.max(0, local.end - local.start),
    lineText: module.source.slice(lineStart, lineEnd),
  };
}

/**
 * The FIRST meaningful diagnostic's location for a failed compile — the
 * line a build tool's editor surfaces — preferring a root-cause error
 * over the downstream failures it spawned.
 */
export function rhoFirstDiagnosticLocation(
  diagnostics: Diagnostic[],
  modules: ProjectModuleInfo[],
): ReturnType<typeof rhoDiagnosticLocation> | undefined {
  const primary = diagnostics.find((diag) => diag.downstream !== true) ?? diagnostics[0];
  return primary === undefined ? undefined : rhoDiagnosticLocation(primary, modules);
}

/** An ABI version pair, as `package.json#rho.abi` spells it. */
interface RhoAbiPair {
  major: number;
  minor: number;
}

/**
 * Parse a package marker's `rho.abi` field into its pair: the string shape
 * the lib build writes (`"major.minor"`), the object shape (`{ "major": N,
 * "minor": M }`), or a bare number — an older marker's single format
 * version, read as `N.0`. Anything else is undefined: the caller refuses
 * naming the field, never guesses.
 */
export function rhoAbiPairOf(field: unknown): RhoAbiPair | undefined {
  if (typeof field === "string") {
    const match = /^(\d+)\.(\d+)$/.exec(field);
    if (match !== null) return { major: Number(match[1]), minor: Number(match[2]) };
    return undefined;
  }
  if (typeof field === "number" && Number.isInteger(field) && field >= 0) {
    return { major: field, minor: 0 };
  }
  if (
    typeof field === "object" &&
    field !== null &&
    typeof (field as { major?: unknown }).major === "number" &&
    typeof (field as { minor?: unknown }).minor === "number" &&
    Number.isInteger((field as { major: number }).major) &&
    Number.isInteger((field as { minor: number }).minor)
  ) {
    return { major: (field as { major: number }).major, minor: (field as { minor: number }).minor };
  }
  return undefined;
}

let cachedRuntimeAbiPair: RhoAbiPair | undefined;

/**
 * The ABI pair THIS build's `@play-rho/runtime` declares, read once from
 * the runtime package's own `package.json#rho.abi` — the field the one
 * ABI-version law carries so the pair moves independently of the npm
 * version (which follows the toolchain). Missing or unreadable field: a
 * thrown refusal naming the file, never a guessed pair.
 */
export function runtimeAbiPair(): RhoAbiPair {
  if (cachedRuntimeAbiPair !== undefined) return cachedRuntimeAbiPair;
  const pkgJson = createRequire(import.meta.url).resolve("@play-rho/runtime/package.json");
  const parsed = JSON.parse(readFileSync(pkgJson, "utf8")) as { rho?: { abi?: unknown } };
  const pair = rhoAbiPairOf(parsed?.rho?.abi);
  if (pair === undefined) {
    throw new RhoEmbedError(
      `${displayPathOf(pkgJson)} carries no rho.abi version pair — the runtime package's ` +
        `"rho": { "abi": "major.minor" } field names the ABI this build serves; reinstall @play-rho/runtime`,
    );
  }
  cachedRuntimeAbiPair = pair;
  return pair;
}

/**
 * The disk resolver the loaders compile with: an import candidate — always a
 * file path (`x.rho`, or a directory module's entry `x/mod.rho`) — resolved
 * against the importing file's directory; the file's located answer (source
 * plus the display path actually read), or null when it cannot be read. A
 * directory-entry probe answers the whole directory module (ResolvedModule):
 * the entry plus its sibling units, sorted — every `*.rho` directly under
 * the entry's directory, plus each sub-module's tree (a subdirectory holding
 * its own `mod.rho`), so the module's whole namespace merges; a directory
 * without `mod.rho` is a plain folder of file modules and stays outside;
 * the test convention's `*.test.rho` drivers stay outside too (they are
 * roots `rho test` runs, never units an import merges). A probe nested
 * inside another directory module (a sub-module import) answers the
 * enclosing module's tree WITHOUT the enclosing entries — the enclosing
 * namespace minus the entries above it, the namespace the sub-module's
 * cut-and-paste names speak. A plain string answer for such a probe would
 * hide the siblings from the namespace merge, so a disk host always
 * enumerates; the located display is what lets one file answering under two
 * candidate spellings count as the one module it is.
 */
export function rhoDiskResolver(): NonNullable<ProjectOptions["resolve"]> {
  return (imported, importingFile) => {
    // Two candidate shapes arrive, and the compiler marks them apart: an
    // as-written spelling resolves against the importing file's directory,
    // while a scope or dependency root's joined display reads as-is —
    // absolute, or `./`-prefixed when the root spelled itself relative. A
    // relative spelling without the mark is the as-written shape; joining it
    // against the process cwd would answer a scope-root look-alike under the
    // importing file's own directory and turn one module into two.
    const baseDir = path.dirname(importingFile === "<root>" ? process.cwd() : importingFile);
    const rooted = path.isAbsolute(imported) || imported.startsWith("./");
    const candidate = rooted ? imported : path.resolve(baseDir, imported);
    const slashed = (p: string): string => p.split(path.sep).join("/");
    // The directory-entry probe is the candidate whose FILE NAME is the
    // entry — `mod.rho`, exact. A suffix test would read every unit whose
    // stem ends in "mod" (`lonemod.rho`) as an entry and enumerate its whole
    // directory.
    if (path.basename(candidate) !== "mod.rho") {
      try {
        return { source: readFileSync(candidate, "utf8"), display: slashed(candidate) };
      } catch {
        return null;
      }
    }
    const entry = readFileOrNull(candidate);
    if (entry === null) return null;
    const files: Array<{ path: string; source: string }> = [
      { path: slashed(candidate), source: entry },
    ];
    // The walk: the entry first, then the tree depth-first, directories and
    // files interleaved alphabetically. The enclosing entries above the
    // probe's own directory stay out; every deeper `mod.rho` joins.
    const probeDir = path.dirname(candidate);
    let top = probeDir;
    for (;;) {
      const parent = path.dirname(top);
      if (parent === top || !existsSync(path.join(parent, "mod.rho"))) break;
      top = parent;
    }
    const walk = (dir: string): void => {
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of entries) {
        const child = path.join(dir, item.name);
        if (item.isFile() && item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) {
          if (item.name === "mod.rho" && (dir === top || child === candidate)) continue;
          const source = readFileOrNull(child);
          if (source !== null) files.push({ path: slashed(child), source });
        } else if (item.isDirectory() && existsSync(path.join(child, "mod.rho"))) {
          walk(child);
        }
      }
    };
    walk(top);
    return { entry: slashed(candidate), files };
  };
}

/** The file's text, or null when it cannot be read. */
function readFileOrNull(candidate: string): string | null {
  try {
    return readFileSync(candidate, "utf8");
  } catch {
    return null;
  }
}

/**
 * The exact member line the generated glue's returned object ends with (the
 * CLI glue exposes its methods plus the leak counter), pinned here so a
 * glue whose shape moved fails the build loudly instead of shipping an
 * object the epilogue cannot bind. The vite plugin pins the same line.
 */
const GLUE_RETURN_ANCHOR = "    liveObjects: () => M.__rho_live_objects(),";

/** The write target every generated module installs before anything runs. */
const DEFAULT_WRITE_JS = [
  `let __write = (text, fd) => {`,
  `  if (typeof process !== "undefined" && process.versions?.node) {`,
  `    (fd === 2 ? process.stderr : process.stdout).write(text);`,
  `  } else if (fd === 2) {`,
  `    console.error(text);`,
  `  } else {`,
  `    console.log(text);`,
  `  }`,
  `};`,
  `export function setWrite(write) { __write = write; }`,
].join("\n");

/** Base64 decoding for the module bytes, which ride the generated source. */
const FROM_BASE64_JS = [
  `function __fromBase64(text) {`,
  `  const binary = atob(text);`,
  `  const bytes = new Uint8Array(binary.length);`,
  `  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);`,
  `  return bytes;`,
  `}`,
].join("\n");

/** Options of `embedGlueModule` — everything but the module name optional. */
export interface EmbedGlueOptions {
  /** The module's name: the glue's TypeScript names and its header line. */
  moduleName: string;
  /** Inject `main` into the glue's returned object (the module has one). */
  hasMain: boolean;
  /** The export names to bind, in order (`main` included when declared). */
  methods: string[];
  /** The `[web.views]` per-export view configuration, as the manifest parsed it. */
  views?: GlueViewSpec;
  /** The `[web.chars]` per-export char configuration, as the manifest parsed it. */
  chars?: GlueCharSpec;
  /** The `[web.results]` per-export Result mode, as the manifest parsed it. */
  results?: GlueResultSpec;
  /**
   * Module specifier of the externs host module, imported by the generated
   * module and handed to the glue as `imports`. Relative specifiers resolve
   * against the .rho file's own URL — the import rides the generated module.
   */
  externsSpecifier?: string;
  /**
   * The debug carry (the browser surface): the compile's source table
   * — per module, its display path, composite base and line starts — so the
   * generated glue renders the trap record and the shadow call stack under
   * a runtime error, and, when `leakReport` is set (a dev build), prints the
   * leak report to the console on page unload. A release build passes
   * nothing and the glue stays byte-identical to the plain shape.
   */
  debug?: GlueDebugCarry;
  /**
   * The source map's release carry (`build.sourcemap`): the build's compiled
   * offset table — the map's sources' names and the frames
   * `[moduleOffset, sourceIndex, line, column]` in offset order, exactly
   * what `parseWasmSourceMap` decodes from the map JSON. The generated
   * glue embeds the table and rethrows a runtime error as the runtime's
   * `RhoError` with the engine's wasm frames translated to their `.rho`
   * lines. Ignored when a debug carry rides the same embedding (the debug
   * rendering is the fuller one); absent, the text stays byte-identical to
   * the plain shape.
   */
  sourceMap?: { sources: string[]; frames: Array<[number, number, number, number]> };
  /**
   * First comment block of the generated file. The default names this
   * package and the compiler version; integrations name themselves.
   */
  header?: string;
}

/**
 * The ES-module source a `.rho` import serves: the `rho build --web` glue
 * (`generateGlue`) embedded with its load entry un-exported and `main`
 * injected when the module has one, then an epilogue that instantiates the
 * module once at import time (top-level await) and binds the exports — one
 * named binding per method plus `trapState`, `liveObjects` and `setWrite`,
 * and the whole module object as the default export. The wasm rides the source as base64;
 * the write shim branches on `process.versions.node`, so the same module
 * runs in Node and in a browser bundle. Throws when the module carries no
 * readable `rho_abi` section (there is no surface to expose) or when the
 * glue's shape moved (the anchors the embedding pins are gone).
 */
export function embedGlueModule(wasm: Uint8Array, declaredImports: ModuleImport[], options: EmbedGlueOptions): string {
  const glue = generateGlue(wasm, declaredImports, {
    moduleName: options.moduleName,
    // `main` rides the glue's own wrapper (validated, and inside the debug
    // carry's try/catch, so a debug build's trap in the program body renders
    // with its rho location) — never a raw wasm export reached around it.
    ...(options.hasMain ? { includeMain: true } : {}),
    ...(options.views !== undefined ? { views: options.views } : {}),
    ...(options.chars !== undefined ? { chars: options.chars } : {}),
    ...(options.results !== undefined ? { results: options.results } : {}),
    ...(options.debug !== undefined ? { debug: options.debug } : {}),
    ...(options.sourceMap !== undefined ? { sourceMap: options.sourceMap } : {}),
  });
  if (glue === undefined) {
    throw new RhoEmbedError(
      `the compiled module '${options.moduleName}' carries no rho_abi section — the glue has no surface to expose`,
    );
  }
  const loadName = rhoTsNames(options.moduleName).load;
  const loadExport = `export async function ${loadName}(`;
  if (!glue.js.includes(loadExport)) {
    throw new RhoEmbedError(`the generated glue's shape moved: no '${loadExport}' — update the embedding`);
  }
  let js = glue.js.replace(loadExport, `async function ${loadName}(`);
  // The compile() entry joins the load entry on the un-export list: an
  // embedded module instantiates once at import time, and nothing here
  // compiles another.
  const compileName = rhoTsNames(options.moduleName).compile;
  js = js.replace(`export function ${compileName}(source)`, `function ${compileName}(source)`);
  if (options.hasMain && !js.includes(GLUE_RETURN_ANCHOR)) {
    // The object's tail the epilogue's bindings assume is still the glue's:
    // a shape move must fail the build loudly, not ship a half-bound module.
    throw new RhoEmbedError("the generated glue's shape moved: no return-object anchor — update the embedding");
  }

  const externsImport =
    options.externsSpecifier === undefined
      ? ""
      : `import __rho_externs from ${JSON.stringify(options.externsSpecifier)};\n\n`;
  const optionsExpr = options.externsSpecifier === undefined
    ? `{ write: (text, fd) => __write(text, fd) }`
    : `{ write: (text, fd) => __write(text, fd), imports: __rho_externs }`;
  const base64 = Buffer.from(wasm).toString("base64");

  const header =
    options.header ??
    `// Generated by @play-rho/cli ${readRhoAbi(wasm)?.compilerVersion ?? ""} from the module's rho_abi section — do not edit.`;
  const lines = [
    header,
    `// Importing this module instantiates the compiled module once (top-level await);`,
    `// the named exports bind the module's pub fns${options.hasMain ? ", main" : ""}, liveObjects and setWrite,`,
    `// and the default export is the module object.`,
    ``,
    externsImport,
    js,
    ``,
    DEFAULT_WRITE_JS,
    ``,
    FROM_BASE64_JS,
    ``,
    `const __module = await ${loadName}(__fromBase64(${JSON.stringify(base64)}), ${optionsExpr});`,
  ];
  for (const method of options.methods) {
    lines.push(`export const ${method} = __module.${method};`);
  }
  lines.push(`export const trapState = __module.trapState;`);
  lines.push(`export const liveObjects = __module.liveObjects;`);
  lines.push(`export default __module;`);
  return `${lines.join("\n")}\n`;
}

/**
 * What the loaders derive from one compiled module, before embedding: the
 * ABI section (`main` included), the wasm import section, and the export
 * names the declaration walk declares — the same walk `generateGlue` ran,
 * so the module's surface and the glue's object cannot drift. Refuses (by
 * throwing, with the file named) a module whose externs have no configured
 * host module: a half-bound boundary is worse than a loud import failure.
 * The refusal names the remedy — `remedy` spells the calling integration's
 * own option (the default names the register and the esbuild plugin, the
 * wording this message shipped with); the webpack loader passes its own.
 */
export function rhoModuleSurface(
  wasm: Uint8Array,
  file: string,
  externsConfigured: boolean,
  opts?: { remedy?: string },
): { declaredImports: ModuleImport[]; hasMain: boolean; methods: string[] } {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) {
    throw new RhoEmbedError(`the compiled module '${file}' carries no rho_abi section`);
  }
  const declaredImports: ModuleImport[] = WebAssembly.Module.imports(new WebAssembly.Module(wasm.slice()));
  // The `rho_env` and `rho_process` namespaces join the WASI shims in the
  // exemption: the generated glue answers the built-in program environment
  // itself (the process's argv and environment on Node, the playground's
  // own answers in a browser) and the built-in process surface itself
  // (exit throws RhoExit, the cancellation poll reads the glue's flag, the
  // interrupt registration refuses by name), so a module whose externs are
  // std/env's and std/process's alone needs no externs configuration. Any
  // other namespace is the caller's to provide.
  const externPairs = declaredImports.filter(
    (imp) =>
      imp.module !== "wasi_snapshot_preview1" &&
      imp.module !== "rho_env" &&
      imp.module !== "rho_process",
  );
  if (externPairs.length > 0 && !externsConfigured) {
    const first = externPairs[0]!;
    const remedy = opts?.remedy ?? "rhoRegister({ externs: ... }) / rhoEsbuildPlugin({ externs: ... })";
    throw new RhoEmbedError(
      `${file} imports "${first.module}.${first.name}" from the host — ` +
        `configure the externs module (${remedy})`,
    );
  }
  const skipped: string[] = [];
  const walked = walkDeclarableMethods(wasm, skipped, { includeMain: true });
  return {
    declaredImports,
    hasMain: abi.exports.some((exp) => exp.name === "main" && exp.kind === "fn"),
    methods: walked?.methods.map((method) => method.name) ?? [],
  };
}

/**
 * Generate the `.d.ts` written beside a `.rho` source: one `export declare
 * const` per exported `pub fn` (typed exactly by the boundary table the
 * `rho_abi` section records — scalars as numbers/bigint/boolean, an i64
 * parameter `bigint | number` by the glue's safe-integer law, results
 * staying `bigint`, a char as
 * its code point number, strings as `string`, buffers as `Uint8Array`),
 * `main` when the module has one (no parameters; its status: `number`,
 * `bigint` or `void`), plus `liveObjects` and `setWrite`. A module whose
 * reachable externs survive the walk additionally carries the module's
 * imports interface — named after the module (`rhoTsNames`: `app.rho`
 * declares `AppRhoImports`), so two `.rho` files' declarations import into
 * one source without identifier collisions — with the natural JS shapes the
 * generated glue enforces at runtime (a rich result may be `null`: the
 * allocation-failure report).
 *
 * Returns undefined when the module carries no readable `rho_abi` section.
 * The text is a pure function of the module bytes (and the naming options).
 * `generator` names the integration in the header comment; the default is
 * this package's own. `lazy` spells the bundler-shakeable runtime's shape
 * (the vite flavor's: the wasm loads on the first wrapper used) —
 * every method result and the trap/leak reads answer a `Promise` of the
 * plain shape; the default (the webpack and esbuild flavors) keeps the
 * synchronous signatures their top-level-await loaders honor.
 */
export function generateModuleDeclarations(
  wasm: Uint8Array,
  opts: { moduleName: string; generator?: string; asyncMain?: boolean; lazy?: boolean },
): string | undefined {
  const lazy = opts?.lazy === true;
  const skipped: string[] = [];
  // `includeMain` opts the module's own `main` entry into the walk: the ABI
  // section records its signature (no parameters; status `number`, `bigint`
  // or `void`), so the declarations read it from the section instead of
  // re-reading the ABI here.
  const walked = walkDeclarableMethods(wasm, skipped, { includeMain: true });
  if (walked === undefined) return undefined;
  const names = rhoTsNames(opts.moduleName);

  const lines: string[] = [
    `// Generated by ${opts?.generator ?? "@play-rho/cli"} from the module's rho_abi section — do not edit.`,
    `// Import the module's named exports: import { fn } from "./${opts.moduleName}.rho";`,
    `// rho ABI ${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}.`,
    // The cross-module naming law, visible in every artifact: a source that
    // imports two modules' generated files can always see why the names
    // cannot collide.
    `// This file's type names (${names.imports}) carry the module's name as a prefix: two modules' generated files import into one TypeScript source without identifier collisions.`,
  ];

  // The extern surface, grouped per wasm import module name, in the glue's
  // natural spelling: a rich result is `| null` (the allocation-failure
  // report), a bool is `boolean` (the wrapper converts the wasm i32), a rich
  // parameter is borrowed for the call only.
  if (walked.imports.length > 0) {
    const spelling = (value: RhoAbiValueType): string => rhoValueTsType(value) ?? "number";
    // The import-side spelling is one law, `rhoValueTsType`'s
    // `"glue-import"` flavor: a rich result carries `| null` — the
    // allocation-failure report — and a scalar result spells plain.
    const resultSpelling = (value: RhoAbiValueType): string => rhoValueTsType(value, "glue-import") ?? spelling(value);
    const byModule = new Map<string, typeof walked.imports>();
    for (const imp of walked.imports) {
      // The dynamic bridge's doors are the runtime's own surface
      // — the glue implements them, no host binding supplies them, so they
      // spell nowhere the declarations name a host function.
      if (imp.module === "rho_extern_js" && imp.name.startsWith("dynamic.")) continue;
      const group = byModule.get(imp.module);
      if (group === undefined) byModule.set(imp.module, [imp]);
      else group.push(imp);
    }
    lines.push("");
    lines.push("/**");
    lines.push(" * The host functions this module imports (its `extern` declarations), keyed");
    lines.push(" * by the wasm import section's module names — the default export of the");
    lines.push(" * module the integration configures as its externs host.");
    lines.push(" *");
    lines.push(" * A rich parameter (string / Uint8Array) is BORROWED for the call only:");
    lines.push(" * the module owns the object and releases it itself, and the buffer view");
    lines.push(" * does not survive past the call. A rich result may be a plain JS");
    lines.push(" * string / Uint8Array — the glue allocates it through the module's own");
    lines.push(" * rho_abi_alloc — or `null` to report allocation failure, which traps");
    lines.push(" * the call. Anything else raises TypeError naming the import.");
    lines.push(" */");
    lines.push(`export interface ${names.imports} {`);
    for (const [mod, group] of byModule) {
      lines.push(`  ${JSON.stringify(mod)}: {`);
      for (const imp of group) {
        const paramTaken = new Set<string>();
        const params = imp.params
          .map((t, i) => `${tsParamName(imp.paramNames[i], i, paramTaken)}: ${spelling(t)}`)
          .join(", ");
        const result = imp.result === undefined ? "void" : resultSpelling(imp.result);
        lines.push(`    ${JSON.stringify(imp.name)}(${params}): ${result};`);
      }
      lines.push("  };");
    }
    lines.push("}");
  }

  const methods: {
    name: string;
    params: string[];
    paramNames: string[];
    paramDefaults?: (ParamDefault | undefined)[];
    doc?: string;
    result: string;
  }[] = walked.methods.map((method) => ({
    name: method.name,
    params: method.params,
    paramNames: method.paramNames,
    ...(method.paramDefaults !== undefined ? { paramDefaults: method.paramDefaults } : {}),
    ...(method.doc !== undefined ? { doc: method.doc } : {}),
    result: method.result,
  }));
  // `main` rides the walk itself (`includeMain`): the section declares it
  // like any other export, in the section's own order.

  if (opts?.asyncMain === true) {
    // The worker pool's main: the host's wrapper (the bundler plugin's
    // `workers` option) joins the pool after a successful run and
    // terminates it on a failed one, so main's runtime shape is async —
    // the declared type says so.
    lines.push("/**");
    lines.push(" * Runs the program body and returns its status — ASYNC: the worker");
    lines.push(" * pool joins after a successful run (0) and terminates on a failed");
    lines.push(" * or thrown one, so the promise settles after the workers' verdicts.");
    lines.push(" */");
  }
  if (methods.length > 0) lines.push("");
  for (const method of methods) {
    const paramTaken = new Set<string>();
    // ABI v4's trailing defaults: the parameter is optional in the rho
    // source (`width?: number`); the plugin's dev wrapper fills an omitted
    // argument with the same ABI-recorded constant the CLI glue's wrapper
    // carries (see generateModuleRuntime's method bindings).
    const defaults = method.paramDefaults ?? [];
    const params = method.params
      .map((t, i) => {
        const optional = defaults[i] !== undefined ? "?" : "";
        return `${tsParamName(method.paramNames[i], i, paramTaken)}${optional}: ${t}`;
      })
      .join(", ");
    const result = (opts?.asyncMain === true && method.name === "main") || lazy ? `Promise<${method.result}>` : method.result;
    // The export's attached `///` run (the docs record) renders as JSDoc
    // directly above the row — one law with the raw and glue flavors.
    if (method.doc !== undefined) {
      lines.push("/**");
      for (const line of method.doc.split("\n")) {
        lines.push(line.trim() === "" ? " *" : ` * ${line}`);
      }
      lines.push(" */");
    }
    lines.push(`export declare const ${method.name}: (${params}) => ${result};`);
  }
  lines.push(
    "/** The trap law's answer after a trapped call: the trap record's kind",
    " *  (0 = none pending; the record stays pending across clean calls and a",
    " *  fresh main run clears it) and the trapped call's surviving",
    " *  allocations — exact when read right after the trap. */",
  );
  lines.push(
    `export declare const trapState: () => ${lazy ? "Promise<" : ""}{ kind: number; leaked: number }${lazy ? ">" : ""};`,
  );
  lines.push("/** Live heap objects — the module's leak counter. */");
  lines.push(`export declare const liveObjects: () => ${lazy ? "Promise<number>" : "number"};`);
  lines.push("/** Points the program's output (fd_write) somewhere else. */");
  lines.push("export declare function setWrite(write: (text: string, fd: number) => void): void;");
  return `${lines.map((line) => `${line}\n`).join("")}`;
}

/**
 * Write (or refresh) the `.d.ts` beside one .rho source — the writer the
 * webpack loader and the esbuild plugin share (the vite plugin keeps its
 * own copy, pinned to its generator name). A file under any node_modules
 * tree gets no declarations beside it — installed material is the
 * package's own surface (its shipped `.d.ts` types the imports), never a
 * generated file's host. The file only appears when its text changes, so
 * watch-mode rebuilds stay quiet.
 */
export function writeModuleDeclarations(
  file: string,
  wasm: Uint8Array,
  generator: string,
  asyncMain = false,
  opts?: { lazy?: boolean },
): void {
  const slashed = file.split(path.sep).join("/");
  if (slashed.includes("/node_modules/")) return;
  const moduleName = path.basename(file, ".rho");
  const dts = generateModuleDeclarations(wasm, { moduleName, generator, ...(asyncMain ? { asyncMain: true } : {}), ...(opts?.lazy === true ? { lazy: true } : {}) });
  if (dts === undefined) return;
  const dtsPath = `${file}.d.ts`;
  const existing = (() => {
    try {
      return readFileSync(dtsPath, "utf8");
    } catch {
      return undefined;
    }
  })();
  if (existing !== dts) {
    mkdirSync(path.dirname(dtsPath), { recursive: true });
    writeFileSync(dtsPath, dts);
  }
}

/** What a standalone declaration compile runs with — one host's shape. */
export interface StandaloneDeclarationsOptions {
  /** The host spelling the context's decision lines name ("vite", "webpack", …). */
  host: string;
  /** The resolved mode (the host's `modeDecision.mode`). */
  mode: HostMode;
  /** The pinned `rho.toml`, as the host spelled it (path or null). */
  config?: string | null;
  /** The host's feature gate, when it has an opinion. */
  features?: string[];
  /** The host's define table, when it has one. */
  define?: Record<string, string>;
  /** The generator name the written file's header carries. */
  generator: string;
  /** The lazy runtime's shape (the vite plugin's: every export answers a promise). */
  lazy?: boolean;
}

/**
 * The `.d.ts` beside one .rho file, from its own standalone compile —
 * through the shared compile cache, so a warm session writes no compile
 * at all. A file whose context refuses (a strict error line), a file
 * whose standalone compile fails (an only-in-project unit), or a std
 * unit gets nothing; a broken context never throws out of here. This is
 * the build-start declaration pass's body: every `.rho` under a host's
 * root gets its declarations before anything imports it, so a fresh
 * checkout type-checks before the first build.
 */
export async function writeStandaloneDeclarations(file: string, opts: StandaloneDeclarationsOptions): Promise<void> {
  let context;
  try {
    context = rhoHostContextForFile(file, {
      host: opts.host,
      modeDecision: { mode: opts.mode, signal: "the declaration pass" },
      ...(opts.config !== undefined ? { config: opts.config } : {}),
      ...(opts.features !== undefined ? { features: opts.features } : {}),
      ...(opts.define !== undefined ? { define: opts.define } : {}),
    });
  } catch {
    return; // a bad manifest above the file: the file stays declaration-less
  }
  if (context.lines.some((line) => line.level === "error")) return;
  const source = (() => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  })();
  if (source === undefined) return;
  const cacheOptions = {
    file,
    source,
    manifestPath: context.manifestPath,
    manifestText: manifestTextOf(context.manifestPath),
    mode: opts.mode,
    build: context.projectOptions.build,
  };
  let outcome: ReturnType<typeof rhoCachedProjectCompile>;
  try {
    // Lookup first: a hit answers the stored bytes without the compile
    // pipeline ever loading. A miss loads the pipeline, then records the
    // compile through the same key law as before.
    const hit = rhoCacheLookup(cacheOptions);
    if (hit === null) await loadCompiler();
    outcome =
      hit ??
      rhoCachedProjectCompile({
        ...cacheOptions,
        compile: () => {
          const project = compileProject!(source, {
            path: file,
            resolve: resolverWithStdCure(context.projectOptions.scopes, rhoDiskResolver(), context.manifestPath),
            ...context.projectOptions,
          });
          return {
            ok: project.result.ok && project.result.wasm !== undefined,
            wasm: project.result.wasm,
            modules: project.modules,
          };
        },
      });
  } catch {
    // A file whose compile refuses outright (an undeclared std import's
    // cure, a resolver answer that throws) gets no declarations here —
    // the pass never fails a build; the importing build surfaces its own
    // pointed refusal when it serves the file.
    return;
  }
  if (outcome.ok) writeModuleDeclarations(file, outcome.wasm, opts.generator, false, { lazy: opts.lazy === true });
}

/** The manifest's text, read fresh for the cache key; null without one. */
export function manifestTextOf(manifestPath: string | null): string | null {
  if (manifestPath === null) return null;
  try {
    return readFileSync(manifestPath, "utf8");
  } catch {
    return null;
  }
}
