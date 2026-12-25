/**
 * The project-aware instrumented compile the Node DAP adapter (`rho-dap`)
 * binds. The launched file compiles as the root of its MANIFEST project:
 * the manifest found by walking up from the file provides the dependency
 * graph (the shared resolver's walk — source roots, transitive tables,
 * realpaths), the same law `rho run` and `rho test` compile a project with.
 * An explicitly launched file stays the root — a `rho test`-style launch of
 * `tests/x.test.rho` debugs that file's `main` — and the manifest outside
 * it decides what its imports resolve to.
 *
 * The compile reports the compiled set's sources (the composite plus every
 * loaded file at its composite offset): the session's source table, the one
 * mapping breakpoints, stop positions and stack frames read. A dependency
 * that ships rho source (its rho.toml and source root resolved through the
 * same walk) enters the same table — breakpoints bind inside it and its
 * frames report its canonical paths. A BINARY dependency (a path dependency
 * whose directory ships `<name>.wasm` + `<name>.abi.json` and no `.rho`
 * source) links through its doors instead, and stays OPAQUE at the
 * boundary: when every door the program reaches carries scalars only, the
 * consumer keeps the instrumented build over its OWN memory — the doors are
 * plain extern imports the debuggee binds to dependency instances chained
 * against a core provider — so the rho call site still stops and steps
 * over the door while the dependency itself never stops as rho. When a
 * reached door carries a heap value (a string, an array — anything a
 * pointer names), the consumer must join the link's ONE shared memory: the
 * dynamic-core shape, which composes with the release build only — the
 * launch degrades to plain execution over the linked chain (core instance,
 * dependencies, app), the cause named in the result; nothing of the
 * dependency enters the source table either way.
 *
 * A path with no manifest above it compiles as one file over its own
 * directory, no dependencies — the single-file shape the CLI's file-mode
 * commands keep. An import of a package — the standard library included —
 * needs the rho.toml that declares it; an undeclared std-prefixed import
 * refuses with the declaration-and-install cure.
 */

import { readFileSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  compileProject,
  DYNAMIC_POOL_BASE,
  linkImportModule,
  readRhoAbi,
  type Diagnostic,
  type ProjectOptions,
  type ProjectScope,
  type RhoAbiExport,
  type RhoAbiValueType,
} from "@play-rho/compiler";
import { ManifestError, findManifest, loadDependencyScopes, loadManifest, type Manifest } from "@play-rho/cli/manifest";
import { dependencyUnitsFor, resolverWithStdCure, rhoDiskResolver } from "@play-rho/cli/embed";
import type { DebugCompileOutput, DebugCompiledSources, DebugLinkChain, DebugSourceFile } from "./session.js";
import { isSyntheticSourcePath } from "./sources.js";
import { offsetToPosition } from "./section.js";

/** One binary dependency the link consumes: its name, its module bytes and
 * the memory facts its abi.json carries (the static pool's base — the
 * window law's sort key — and the heap start above it). */
interface BinaryDependency {
  name: string;
  wasm: Uint8Array;
  staticDataBase: number;
  heapStart: number;
}

function existsAt(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** A path through realpath when the filesystem answers, forward-slash
 * display spelling — the scope prefix shape the compiler's candidate law
 * joins dependency candidates against. */
function displayPath(p: string): string {
  let out = p;
  try {
    out = realpathSync(p);
  } catch {
    out = p;
  }
  return out.split(sep).join("/");
}

/**
 * Whether any `.rho` file sits under `root` — the law that separates a
 * source dependency (compiles from its sources) from a binary one (links
 * through its doors).
 */
function hasRhoSourceUnder(root: string): boolean {
  let found = false;
  const walk = (dir: string): void => {
    if (found) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found) return;
      const at = join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (entry.isFile() && entry.name.endsWith(".rho")) found = true;
    }
  };
  walk(root);
  return found;
}

/**
 * The root manifest's binary path dependencies, the CLI's detection law: a
 * dependency directory that carries `<name>.wasm` beside `<name>.abi.json`
 * and no `.rho` source is a binary dependency — read its module bytes. A
 * dependency without the abi.json is refused with the cure (the consumer's
 * link reads the memory law from it), as a failed launch naming the file —
 * the session never kills its process. Two dependencies whose shipped
 * static-data windows overlap refuse the same way the build refuses them:
 * linked modules share one memory, and pools that overlap corrupt each
 * other's literals.
 */
function binaryDependenciesOf(manifest: Manifest): { deps: BinaryDependency[]; error?: string } {
  const deps: BinaryDependency[] = [];
  for (const dep of manifest.dependencies) {
    if (dep.kind !== "path" || dep.root === "") continue;
    const wasmPath = join(dep.root, `${dep.name}.wasm`);
    let isFile = false;
    try {
      isFile = statSync(wasmPath).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) continue;
    if (hasRhoSourceUnder(dep.root)) continue;
    const abiJsonPath = join(dep.root, `${dep.name}.abi.json`);
    if (!existsAt(abiJsonPath)) {
      return {
        deps,
        error: `the binary dependency '${dep.name}' (${dep.root}) ships no ${dep.name}.abi.json beside its ${dep.name}.wasm — the consumer's link reads the memory law from it; rebuild the package with 'rho build --lib'`,
      };
    }
    let staticDataBase: number;
    let heapStart: number;
    try {
      const facts = JSON.parse(readFileSync(abiJsonPath, "utf8")) as { memory?: { staticDataBase?: number; heapStart?: number } };
      if (typeof facts.memory?.heapStart !== "number" || typeof facts.memory?.staticDataBase !== "number") {
        return {
          deps,
          error: `the binary dependency '${dep.name}' (${abiJsonPath}) carries no memory block — a dynamic library's abi.json always does; rebuild the package with 'rho build --lib'`,
        };
      }
      staticDataBase = facts.memory.staticDataBase;
      heapStart = facts.memory.heapStart;
    } catch (err) {
      return { deps, error: `failed to read '${abiJsonPath}': ${err instanceof Error ? err.message : String(err)}` };
    }
    try {
      deps.push({ name: dep.name, wasm: new Uint8Array(readFileSync(wasmPath)), staticDataBase, heapStart });
    } catch (err) {
      return { deps, error: `failed to read '${wasmPath}': ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  // The per-module window law (the CLI's own refusal): every linked
  // module's static pool lives in its own 64 KiB window of the shared
  // memory, and two shipped windows that overlap corrupt each other's
  // literals — a shipped artifact's addresses ride its bytes, so the
  // overlap is unfixable at load time.
  const sorted = [...deps].sort((a, b) => a.staticDataBase - b.staticDataBase);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const at = sorted[i]!;
    if (at.staticDataBase < prev.heapStart) {
      return {
        deps,
        error: `the binary dependencies '${prev.name}' and '${at.name}' ship overlapping static-data windows (${prev.name} [${prev.staticDataBase}, ${prev.heapStart}), ${at.name} [${at.staticDataBase}, ${at.heapStart})) — two linked modules whose pools overlap corrupt each other's literals in the shared memory; link the packages from sources or link one package at a time`,
      };
    }
  }
  return { deps };
}

/**
 * Whether one boundary value crosses the link by name alone: a scalar sits
 * in the wasm value stack, never in the linear memory, so a door whose
 * params and result are scalars only computes identically across two
 * separate heaps. Every other kind (a string, an array, a handle) rides a
 * pointer into ONE shared heap.
 */
function isScalarValue(value: RhoAbiValueType): boolean {
  return value.kind === "scalar";
}

/**
 * Whether a door's whole boundary is scalars: every parameter and, when
 * present, the result. The dep's own shipped abi rows are the truth.
 */
function doorIsScalarOnly(row: RhoAbiExport): boolean {
  return row.params.every(isScalarValue) && (row.result === undefined || isScalarValue(row.result));
}

/** The value kind's plain-words name for the degrade reason (the array
 * kinds keep the boundary spelling the abi's own surfaces use). */
function valueKindName(value: RhoAbiValueType): string {
  if (value.kind === "scalar") return "a scalar";
  if (value.kind.startsWith("array-")) return `an Array[${value.kind.replace("array-", "")}] value`;
  return `a ${value.kind} value`;
}

/**
 * The doors the compiled consumer actually imports (its import section is
 * the reached set — an uncalled extern lowers to no import), each with the
 * boundary facts the dependency's own abi records. A reached door missing
 * from the dep's export rows cannot be proven scalar, so it counts as
 * heap-carrying: the honest default degrades rather than mislinks.
 */
function reachedDoorFacts(
  app: Uint8Array,
  deps: BinaryDependency[],
): { rows: Map<string, { dep: BinaryDependency; door: string; row: RhoAbiExport | undefined }> } {
  const module = new WebAssembly.Module(app.slice());
  const imports = WebAssembly.Module.imports(module);
  const byKey = new Map(deps.map((dep) => [linkImportModule(dep.name), dep]));
  const abis = new Map<string, Map<string, RhoAbiExport>>();
  const rows = new Map<string, { dep: BinaryDependency; door: string; row: RhoAbiExport | undefined }>();
  for (const imp of imports) {
    if (imp.kind !== "function") continue;
    const dep = byKey.get(imp.module);
    if (dep === undefined) continue;
    let exportsByName = abis.get(dep.name);
    if (exportsByName === undefined) {
      exportsByName = new Map();
      const abi = readRhoAbi(dep.wasm);
      if (abi !== undefined) {
        for (const row of abi.exports) {
          if (row.kind === "fn" && !exportsByName.has(row.name)) exportsByName.set(row.name, row);
        }
      }
      abis.set(dep.name, exportsByName);
    }
    rows.set(`${imp.module} ${imp.name}`, { dep, door: imp.name, row: exportsByName.get(imp.name) });
  }
  return { rows };
}

/**
 * The dependency scopes a manifest's files compile with — the CLI's own
 * transform: the shared resolver's walk through realpath, the declared
 * table only. The table is the whole route law: nothing rides on it that
 * the manifest does not declare, the standard library included.
 */
function compilerScopes(manifest: Manifest): { scopes: ProjectScope[]; units: ReadonlyMap<string, string[]> } {
  const scopes = loadDependencyScopes(manifest).map((scope) => ({
    dir: displayPath(scope.dir),
    dependencies: scope.dependencies.map((dep) => ({ name: dep.name, root: displayPath(dep.root) })),
  }));
  return { scopes, units: dependencyUnitsFor(scopes) };
}

/**
 * The compile diagnostics, rendered one per line the way the CLI prints
 * them — `file:line:col: severity: [code] message`, each diagnostic
 * located in ITS file (the composite offset lands in the module whose base
 * precedes it; the root file prints under the launched path).
 */
function formatProjectDiagnostics(diagnostics: Diagnostic[], modules: { path: string; base: number; source: string }[], rootPath: string): string {
  return diagnostics
    .map((d) => {
      let owner = modules[0]!;
      for (const module of modules) {
        if (d.start >= module.base) owner = module;
        else break;
      }
      const local = owner.base === 0 ? d.start : d.start - owner.base;
      const pos = offsetToPosition(owner.source, Math.max(0, Math.min(owner.source.length, local)));
      const label = owner.base === 0 ? rootPath : owner.path;
      const severity = d.severity === "warning" ? "warning" : "error";
      const code = d.code !== undefined ? `[${d.code}] ` : "";
      return `${label}:${pos.line}:${pos.column}: ${severity}: ${code}${d.message}`;
    })
    .join("\n");
}

/**
 * The Node adapter's compile hook: the launched file under its manifest
 * project (or alone, no dependencies), the instrumented build, the
 * compiled set's sources reported for the session's table.
 */
export function compileDebugProject(source: string, path?: string): DebugCompileOutput {
  if (path === undefined) {
    // No path: an in-memory single file, no dependencies — the shape a
    // text-only launch rides. A std-prefixed import refuses with the
    // declaration cure.
    const scopes = scopesForSingleFile(process.cwd());
    const compiled = compileProject(source, {
      resolve: resolverWithStdCure(scopes, rhoDiskResolver()),
      build: { debug: "full" },
      scopes,
    });
    return compileOut(compiled, "program.rho");
  }
  // The program path goes through the filesystem first — the same law the
  // CLI's path-taking commands keep (realpath before any candidate join, so
  // an as-written candidate and the scope-root join land on one module
  // instead of answering twice through a symlink's two spellings).
  let programPath = resolve(path).split(sep).join("/");
  try {
    programPath = realpathSync(programPath).split(sep).join("/");
  } catch {
    // Keep the resolved spelling.
  }
  const manifestPath = findManifest(dirname(programPath));
  if (manifestPath === null) {
    const scopes = scopesForSingleFile(dirname(programPath));
    const compiled = compileProject(source, {
      path: programPath,
      resolve: resolverWithStdCure(scopes, rhoDiskResolver()),
      build: { debug: "full" },
      scopes,
    });
    return compileOut(compiled, programPath);
  }
  let manifest: Manifest;
  try {
    manifest = loadManifest(manifestPath);
  } catch (err) {
    if (err instanceof ManifestError) {
      return { ok: false, error: err.message };
    }
    throw err;
  }
  const binary = binaryDependenciesOf(manifest);
  if (binary.error !== undefined) {
    return { ok: false, error: binary.error };
  }
  const { scopes, units } = compilerScopes(manifest);
  // The declared table is the whole route law: an unresolved std-prefixed
  // import refuses with the declaration-and-install cure — the standard
  // library is the ordinary `@play-rho/std` npm package, declared in
  // rho.toml's [dependencies] and installed like any other dependency.
  const resolveImport: NonNullable<ProjectOptions["resolve"]> = resolverWithStdCure(scopes, rhoDiskResolver());
  // The binary-dependency launch, in the shape the doors allow:
  //
  // - Every door the program reaches carries scalars only — the consumer
  //   keeps the INSTRUMENTED build over its own memory (a scalar crosses
  //   the boundary in the wasm value stack, never through the heap, so the
  //   dependency's answers stay exact across two separate memories): the
  //   doors lower to plain extern imports the debuggee binds to dependency
  //   instances chained against a core provider. The rho call site stops
  //   and steps over the opaque door; the dependency itself never stops as
  //   rho and never lends a rho location.
  // - Any reached door carries a heap value (a string, an array — a
  //   pointer): the consumer must join the link's ONE shared memory, the
  //   dynamic-core shape, which composes with the release build only — the
  //   compiler refuses the debug instruments beside it. The launch
  //   degrades to plain execution over the linked chain (core instance,
  //   dependencies, app on the shared heap), the cause named in the result.
  const linkDeps = binary.deps.map((dep) => ({ name: dep.name, wasm: dep.wasm }));
  const depTop = Math.max(...binary.deps.map((dep) => dep.heapStart));
  const chainOf = (): DebugLinkChain => ({
    heapTop: depTop,
    deps: binary.deps.map((dep) => ({ key: linkImportModule(dep.name), wasm: dep.wasm })),
  });
  const debugCompiled = compileProject(source, {
    path: programPath,
    resolve: resolveImport,
    build: { debug: "full" },
    scopes,
    dependencyUnits: units,
    linkDeps,
  });
  const debugOut = compileOut(debugCompiled, programPath);
  if (!debugOut.ok || debugOut.wasm === undefined) {
    // The instrumented compile's diagnostics are the launch's answer: the
    // emit shape (static consumer over its own memory) changes no checking
    // law, so a failure here fails the linked launch identically.
    return debugOut;
  }
  const doors = reachedDoorFacts(debugOut.wasm, binary.deps);
  const heapDoor = [...doors.rows.values()].find(({ row }) => row === undefined || !doorIsScalarOnly(row));
  if (heapDoor === undefined) {
    return { ...debugOut, chain: chainOf() };
  }
  // The degrade: recompile as the linked release chain. The heap floor
  // settles once the compile's report has landed (the consumer's own
  // relocated pool rides above the dependency windows).
  const cause =
    heapDoor.row === undefined
      ? `the binary dependency '${heapDoor.dep.name}' carries a door (${heapDoor.door}) its abi rows do not spell`
      : heapDoor.row.params
          .filter((p) => !isScalarValue(p))
          .map((p) => valueKindName(p))
          .join(" and ") +
        (heapDoor.row.result !== undefined && !isScalarValue(heapDoor.row.result)
          ? `${heapDoor.row.params.some((p) => !isScalarValue(p)) ? " and " : ""}${valueKindName(heapDoor.row.result)}`
          : "");
  const degradedDetail = `the door '${heapDoor.door}' of the binary dependency '${heapDoor.dep.name}' crosses the link boundary with ${cause} — a heap value the two memories cannot share: the consumer joins the link's one shared memory (the dynamic-core shape, which composes with the release build only), so the debug instruments are off and the session runs the program to completion`;
  const report: { heapStart?: number } = {};
  const poolBase = Math.max(DYNAMIC_POOL_BASE, Math.ceil(depTop / 65536) * 65536);
  const compiled = compileProject(source, {
    path: programPath,
    resolve: resolveImport,
    build: {
      dynamicCore: true,
      poolBase,
      onReport: (r) => {
        report.heapStart = r.heapStart;
      },
    },
    scopes,
    dependencyUnits: units,
    linkDeps,
  });
  const out = compileOut(compiled, programPath);
  if (!out.ok || out.wasm === undefined) {
    return out;
  }
  const chain = chainOf();
  chain.heapTop = Math.max(report.heapStart ?? 0, depTop);
  return { ...out, degraded: "no-instrument", degradedDetail, chain };
}

/** The single-file scopes: the file's directory as the root scope, no
 * dependencies — the CLI's file-mode law. An import of a package needs
 * the rho.toml that declares it. */
function scopesForSingleFile(dir: string): ProjectScope[] {
  const slashed = resolve(dir).split(sep).join("/");
  return [{ dir: slashed, dependencies: [] }];
}

/** One project compile's outcome: the wasm plus the compiled set's source
 * facts, or the diagnostics rendered per file. */
function compileOut(compiled: ReturnType<typeof compileProject>, rootPath: string): DebugCompileOutput {
  const result = compiled.result;
  if (!result.ok || result.wasm === undefined) {
    return { ok: false, error: formatProjectDiagnostics(result.diagnostics, compiled.modules, rootPath) };
  }
  const files: DebugSourceFile[] = compiled.modules.map((module) => ({
    path: module.path,
    base: module.base,
    source: module.source,
    // The compiled set's disk files are absolute (the launched root and
    // everything the resolver answered); a relative or URI-shaped path is
    // an embedded or synthesized module — the compiler's core, a link
    // surface — which no disk file backs.
    ...(!module.path.startsWith("/") || isSyntheticSourcePath(module.path) ? { synthetic: true } : {}),
  }));
  const sources: DebugCompiledSources = { composite: compiled.composite, files };
  return { ok: true, wasm: result.wasm, sources };
}
