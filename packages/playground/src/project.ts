/**
 * A small multi-file project for the playground: several `.rho` files, one of
 * them the program's root, with `import "name";` declarations resolved
 * across the files exactly the way the CLI resolves a project — through the
 * compiler package's project API, with a resolver callback over the file map.
 * A `std` layer under the file map lets `import "std/<name>";` resolve into
 * the toolchain's own units without any of them being an open tab.
 * Everything here is pure data and compiler calls: no Node APIs, no DOM, so
 * the module runs unchanged in a browser page, a worker and Node's test
 * runner.
 *
 * Diagnostics come back per file, in that file's own coordinates, plus a
 * root-file view where a problem inside an imported module is remapped onto
 * the import line that pulled it in (the same view the language server
 * publishes) — a tab shows the visitor what is wrong where it is wrong.
 */

import type { CompilerApi } from "./api.js";
import {
  executeProgram,
  locateDiagnostics,
  withExecution,
  type CompileOutcome,
  type LocatedDiagnostic,
  type RunResult,
} from "./core.js";
import type { Diagnostic, EmitOptions, ParsedModuleCache, ParsedModuleEntry, ProjectModuleInfo, ProjectOptions } from "@play-rho/compiler";

/**
 * The parsed-module supply the project calls share, keyed by the project's
 * own file map: a page edits one map in place across keystrokes (the site's
 * playground holds `files` for the session), so the supply carries each
 * unit's parse from one check or compile to the next, and the type-check on
 * every keystroke stops re-lexing and re-parsing the import closure's
 * unchanged units — for a project importing std, the largest fixed slice of
 * the debounced check. A caller that builds a fresh map per call simply
 * misses and parses fresh, exactly the old shape.
 *
 * Correctness never rides the supply: each entry carries the exact source
 * text it consumed, and the compiler's loader revalidates a candidate
 * against the text it is about to serve (and the build's cfg vocabulary)
 * before it may serve it — an edited file always parses fresh. One supply
 * per file map (per playground session); the compiler's law lets one cache
 * serve checks and compiles alike, and the map's death drops the ASTs.
 */
const parseSupplies = new WeakMap<ReadonlyMap<string, string>, ParsedModuleCache>();

function parsedModulesFor(files: ReadonlyMap<string, string>): { parsedModules: ParsedModuleCache } {
  let supply = parseSupplies.get(files);
  if (supply === undefined) {
    const entries = new Map<string, ParsedModuleEntry>();
    supply = {
      get: (path) => entries.get(path),
      put: (path, entry) => {
        // Bounded: a miss always parses fresh, so a clear costs time on the
        // next keystroke, never correctness.
        if (entries.size >= 512 && !entries.has(path)) entries.clear();
        entries.set(path, entry);
      },
    };
    parseSupplies.set(files, supply);
  }
  return { parsedModules: supply };
}

/** One multi-file playground project: tab name → source, and the root. */
export interface PlaygroundProject {
  /** Every open file by its tab name (`"main.rho"`); includes `main`. */
  files: ReadonlyMap<string, string>;
  /** The program's root file — the one whose `main` runs. One of `files`. */
  main: string;
  /**
   * The declared packages' sources, keyed by route (`std/json.rho`,
   * `csv/hex.rho`), as a background layer under `files`: an import through
   * a declared package route (`import "std/<name>";`) resolves here without
   * the unit being an open tab — the playground's visitor never sees a
   * dependency file in the project. The keys are the candidate paths the
   * compiler probes as written — `std/<stem>.rho` for a root file's import,
   * and a unit's bare sibling `<stem>.rho` for a unit's own import (the
   * resolver joins those against the importing unit's directory); a project
   * file of the same name keeps precedence, because `files` is consulted
   * first.
   */
  declaredPackages?: ReadonlyMap<string, string> | undefined;
}

/**
 * The compiler's import resolver over a project's file map. The law is the
 * CLI's: an import names a module, and the resolver answers the candidate
 * FILE path the candidate law built — a candidate under the importing
 * file's directory arrives AS WRITTEN and the host joins it against that
 * directory, a rooted candidate (a package or dependency root's display
 * path) arrives pre-joined. The join is what lands a declared package
 * unit's sibling probe (`import "text";` from `std/json.rho` probes
 * `text.rho`) on the layer's canonical `std/text.rho` key. The module's
 * name is the path's last segment (`vec`), which is why a tab must be a
 * flat `<stem>.rho` with a usable identifier stem. `declaredPackages`, when
 * given, answers the paths the project's own files do not — the declared
 * packages' units resolve without being tabs (see
 * `PlaygroundProject.declaredPackages`).
 */
export function projectResolver(
  files: ReadonlyMap<string, string>,
  declaredPackages?: ReadonlyMap<string, string>,
): NonNullable<ProjectOptions["resolve"]> {
  return (path: string, importingFile: string) => {
    const joined = path.includes("/") ? path : joinDirOf(importingFile, path);
    const local = files.get(joined) ?? declaredPackages?.get(joined);
    // The located law: the answer carries the display path the host read —
    // the module's identity. A bare source string would leave the compiler
    // to derive the identity from its own candidate spellings, and the
    // importing-dir spelling it derives for a dependency route
    // (`csv/std/hex.rho` for `import "std/hex";` beside `csv/csv.rho`)
    // misjoins every sibling probe the unit's own imports make.
    if (local !== undefined) return { source: local, display: joined };
    // A dir-less root's bare unit name (`import "json";` in `main.rho`)
    // joins to `json.rho` at the root — and when neither the tabs nor the
    // joined answer carry it, the unit answers under the declared layer's
    // canonical key, exactly the single-file scope the CLI registers. The
    // route-spelled copies a host fetched into the project itself (the docs
    // cards' `data-needs` prepare holds every unit under `std/<stem>.rho`
    // with no declared layer at all) answer first; the embedded layer is
    // the fallback. A unit's own bare sibling never reaches this — its
    // importing file carries a directory, so the join above answers.
    if (!importingFile.includes("/") && !path.includes("/") && path.endsWith(".rho")) {
      const bare = files.get(`std/${path}`) ?? declaredPackages?.get(`std/${path}`);
      if (bare !== undefined) return { source: bare, display: `std/${path}` };
    }
    return null;
  };
}

/** A display path's directory joined with a relative candidate: posix, in
 * the browser — `dirname("std/json.rho") + "text.rho"` is `std/text.rho`,
 * and a dir-less importing file (`main.rho`) keeps the candidate as is. */
function joinDirOf(importingFile: string, path: string): string {
  const cut = importingFile.lastIndexOf("/");
  return cut === -1 ? path : `${importingFile.slice(0, cut)}/${path}`;
}

/**
 * The declared packages' table as the compiler's `dependencyUnits` table:
 * the unit stems the map's keys spell (every key resolves to a unit file —
 * `std/<stem>.rho`), routed under the dependency name each key's first
 * segment spells. The compiler's forgotten-import diagnostic reads it to
 * answer a missing qualifier with "std/text exists but is not imported; add
 * 'import \"std/text\";'" — the browser playground's units live here, not
 * on a disk it could walk.
 */
export function stdDependencyUnits(
  declaredPackages?: ReadonlyMap<string, string>,
): NonNullable<ProjectOptions["dependencyUnits"]> | undefined {
  if (declaredPackages === undefined || declaredPackages.size === 0) return undefined;
  // The layer's keys spell routes: std's own units under `std/<stem>.rho`,
  // a @rho-libs module under `<pkg>/<module>.rho`. Each route names its
  // dependency — the first path segment, `std` for a bare stem — and the
  // forgotten-import diagnostic reads the same table for every one of
  // them.
  const byDep = new Map<string, Set<string>>();
  for (const key of declaredPackages.keys()) {
    const withoutExt = key.replace(/\.rho$/, "");
    const cut = withoutExt.lastIndexOf("/");
    const dep = cut === -1 ? "std" : withoutExt.slice(0, cut);
    const stem = cut === -1 ? withoutExt : withoutExt.slice(cut + 1);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(stem)) continue;
    let units = byDep.get(dep);
    if (units === undefined) {
      units = new Set<string>();
      byDep.set(dep, units);
    }
    units.add(stem);
  }
  if (byDep.size === 0) return undefined;
  return new Map([...byDep].map(([dep, units]) => [dep, [...units]]));
}

/**
 * The reason `name` cannot be a tab, or undefined when it can. A stem that
 * is a keyword or `Option`/`Result` passes here and is caught later by the
 * compiler's project driver, which refuses the stem with its own diagnostic.
 *
 * A `*.test.rho` name is the one exception to the identifier-stem law: a
 * test suite is never imported (its stem is dotted, and the compiler only
 * accepts identifier stems on imports), and as a project's root file a
 * dotted stem compiles — the root's items stay unqualified. That is what
 * `rho test` runs on disk, and what the playground's Tests tab runs here.
 */
export function invalidFileNameReason(name: string): string | undefined {
  const testSuffix = ".test.rho";
  if (name.endsWith(testSuffix)) {
    const stem = name.slice(0, -testSuffix.length);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(stem)) {
      return `'${stem}' is not a usable test name: the stem before '.test.rho' must be an identifier`;
    }
    return undefined;
  }
  if (!name.endsWith(".rho")) return `'${name}' must name a .rho file`;
  const stem = name.slice(0, -".rho".length);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(stem)) {
    return `'${stem}' is not a usable module name: the file's stem must be an identifier`;
  }
  return undefined;
}

/** Diagnostics of one project check, split into per-file views. */
export interface ProjectCheckOutcome {
  ok: boolean;
  /**
   * The root file's view: its own diagnostics, plus every imported module's
   * problems remapped onto the import line that pulled the module in, named
   * after the module's file.
   */
  main: LocatedDiagnostic[];
  /** Each imported file's own diagnostics, in its own coordinates, by tab name. */
  modules: ReadonlyMap<string, LocatedDiagnostic[]>;
  /** The loaded modules in load order; index 0 is the root file. */
  infos: readonly ProjectModuleInfo[];
}

/** Split one project's diagnostics into the root view and the per-file views. */
function splitProjectDiagnostics(
  api: CompilerApi,
  mainFile: string,
  mainSource: string,
  diagnostics: readonly Diagnostic[],
  infos: ProjectModuleInfo[],
): { main: LocatedDiagnostic[]; modules: Map<string, LocatedDiagnostic[]> } {
  const main: LocatedDiagnostic[] = [];
  const modules = new Map<string, LocatedDiagnostic[]>();
  // Every loaded import owns a view, empty or not: a tab shows its own quiet
  // state instead of nothing.
  for (const info of infos) {
    if (info.path !== mainFile) modules.set(info.path, []);
  }
  for (const diagnostic of diagnostics) {
    const { module: owner, local } = api.locateDiagnostic(diagnostic, infos);
    if (owner.path === mainFile) {
      // The root's local coordinates are the text's own: shown as is.
      main.push(...locateDiagnostics(api, mainSource, [diagnostic]));
      continue;
    }
    const view = modules.get(owner.path) ?? [];
    view.push(...locateDiagnostics(api, owner.source, [local]));
    modules.set(owner.path, view);
    // Someone else's problem: surface it in the root view on the import
    // line that pulled the module in, named after the module's file — the
    // language server's shape.
    if (owner.rootImportSpan !== undefined) {
      const remapped: Diagnostic = {
        severity: diagnostic.severity,
        message: `${owner.path}: ${diagnostic.message}`,
        start: owner.rootImportSpan.start,
        end: owner.rootImportSpan.end,
      };
      if (diagnostic.code !== undefined) remapped.code = diagnostic.code;
      main.push(...locateDiagnostics(api, mainSource, [remapped]));
    }
  }
  return { main, modules };
}

/** Type-check the whole project without compiling. */
export function checkProjectProgram(
  api: CompilerApi,
  project: PlaygroundProject,
): ProjectCheckOutcome {
  const mainSource = project.files.get(project.main) ?? "";
  const units = stdDependencyUnits(project.declaredPackages);
  const checked = api.checkProject(mainSource, {
    path: project.main,
    resolve: projectResolver(project.files, project.declaredPackages),
    ...(units !== undefined ? { dependencyUnits: units } : {}),
    ...parsedModulesFor(project.files),
  });
  const { main, modules } = splitProjectDiagnostics(
    api,
    project.main,
    mainSource,
    checked.diagnostics,
    checked.modules,
  );
  return {
    ok: !checked.diagnostics.some((d) => d.severity === "error"),
    main,
    modules,
    infos: checked.modules,
  };
}

/** One whole-project compile joined with its per-file diagnostic views. */
export interface ProjectCompileOutcome extends ProjectCheckOutcome {
  /** The merged program's compile result; `wasm` covers every file. */
  outcome: CompileOutcome;
  /**
   * The whole project as one source (the root, then each imported file
   * after a newline). A compiled module's trap record addresses this text,
   * whose first file is the root: a trap in the root names its real
   * `line:col`, and one in an import names the line inside the composite.
   */
  composite: string;
}

/** Compile the whole project into one module (the wasm the Run button runs).
 * `opts.build`, when given, rides the compile (`build: { debug: "full" }` is
 * the debugger's instrumented build); without it the compile is
 * byte-identical to the plain path. */
export function compileProjectProgram(
  api: CompilerApi,
  project: PlaygroundProject,
  opts?: { build?: EmitOptions },
): ProjectCompileOutcome {
  const mainSource = project.files.get(project.main) ?? "";
  const compileStart = performance.now();
  const units = stdDependencyUnits(project.declaredPackages);
  const compiled = api.compileProject(mainSource, {
    path: project.main,
    resolve: projectResolver(project.files, project.declaredPackages),
    ...(units !== undefined ? { dependencyUnits: units } : {}),
    ...parsedModulesFor(project.files),
    // No lint voice and no primitive gate here: the memory statistics'
    // readers are public core builtins (callable bare anywhere), the raw
    // vocabulary answers only through the compiler's reserved `core/raw`
    // import (the embedded std layer spells its own seam units over it),
    // and no doc-lint eye opens on a run compile.
    ...(opts?.build !== undefined ? { build: opts.build } : {}),
  });
  const compileMs = performance.now() - compileStart;
  const result = compiled.result;
  const { main, modules } = splitProjectDiagnostics(
    api,
    project.main,
    mainSource,
    result.diagnostics,
    compiled.modules,
  );
  const outcome: CompileOutcome =
    result.ok && result.wasm !== undefined
      ? {
          ok: true,
          wasm: result.wasm,
          diagnostics: main,
          compileMs,
          ...(result.sourceMap !== undefined ? { sourceMap: result.sourceMap } : {}),
        }
      : { ok: false, diagnostics: main, compileMs };
  return {
    ok: outcome.ok,
    main,
    modules,
    infos: compiled.modules,
    outcome,
    composite: compiled.composite,
  };
}

/** Compile the whole project and, if it compiles, run its `main` once. */
export async function runProjectProgram(
  api: CompilerApi,
  project: PlaygroundProject,
  input?: Uint8Array,
): Promise<RunResult> {
  const compiled = compileProjectProgram(api, project);
  if (!compiled.outcome.ok) {
    return {
      ok: false,
      diagnostics: compiled.outcome.diagnostics,
      compileMs: compiled.outcome.compileMs,
    };
  }
  return withExecution(
    compiled.outcome,
    await executeProgram(compiled.outcome.wasm, input, compiled.composite, undefined, compiled.outcome.sourceMap),
  );
}
