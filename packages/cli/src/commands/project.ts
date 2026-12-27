/**
 * Project input resolution and diagnostic printing: how a command turns
 * its invocation (a path, or nothing, inside a rho.toml tree) into the
 * manifest, scopes and sources the compiler pipeline consumes, and how
 * the CLI renders the diagnostics that come back — plain, tallied and
 * as JSON.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { errorsAnchor, registryEntry } from "@play-rho/compiler/diagnostics";
import { formatDiagnostic, locateDiagnostic, offsetToLineCol } from "@play-rho/compiler/host";
import { RhoEmbedError, resolverWithStdCure, rhoDiskResolver } from "../embed.js";
import { DependencyScope, Manifest, findManifest, loadDependencyScopes, loadManifest } from "../manifest.js";
import { USAGE_EXIT, displayPath, missingInputRefusal, withManifestErrors } from "./shared.js";
import type { Diagnostic, ProjectModuleInfo, ProjectOptions, ProjectScope } from "@play-rho/compiler";

/** Print diagnostics each against its own file, with true per-file positions. */
export function printProjectDiagnostics(
  diagnostics: Diagnostic[],
  modules: ProjectModuleInfo[],
  rootLabel: string,
): void {
  for (const d of diagnostics) {
    const { module, local } = locateDiagnostic(d, modules);
    const label = module.base === 0 ? rootLabel : displayPath(module.path);
    console.error(formatDiagnostic(module.source, local, label));
  }
}

/** Diagnostics of one source, each addressed to the file it came from. */
export function printDiagnostics(source: string, diagnostics: Diagnostic[], filename: string): void {
  for (const d of diagnostics) {
    console.error(formatDiagnostic(source, d, filename));
  }
}

/**
 * The closing tally a failed `rho check` prints after its diagnostics: the
 * error count and how many files they sit in, then one line per file — first
 * appearance order, the order the diagnostics themselves came in — with that
 * file's error count. A triage map for a big project's wall of errors;
 * warnings count nowhere (only a failed check tallies, and a check fails on
 * an error). When the compiler marked diagnostics as downstream of an earlier
 * error (`Diagnostic.downstream`), the header splits the count — `4 errors in
 * 2 files (1 root, 3 downstream)` — so one root cause stops reading as a wall
 * of unrelated bugs; every diagnostic is still counted, in its own file's
 * line. Stderr, so stdout stays the diagnostics' channel.
 */
export function printCheckTally(diagnostics: Diagnostic[], modules: ProjectModuleInfo[], rootLabel: string): void {
  const order: string[] = [];
  const counts = new Map<string, number>();
  let errors = 0;
  let downstream = 0;
  for (const d of diagnostics) {
    if (d.severity !== "error") continue;
    errors += 1;
    if (d.downstream === true) downstream += 1;
    const { module } = locateDiagnostic(d, modules);
    const label = module.base === 0 ? rootLabel : displayPath(module.path);
    const seen = counts.get(label);
    if (seen === undefined) {
      order.push(label);
      counts.set(label, 1);
    } else {
      counts.set(label, seen + 1);
    }
  }
  if (errors === 0) return;
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
  const split =
    downstream > 0 ? ` (${plural(errors - downstream, "root")}, ${downstream} downstream)` : "";
  console.error(`${plural(errors, "error")} in ${plural(order.length, "file")}${split}:`);
  for (const label of order) {
    console.error(`  ${label}: ${counts.get(label)}`);
  }
}

/**
 * The code notes a `rho check` report closes with, pretty mode only: one
 * line per distinct registry code the report carries, in first-appearance
 * order — the code's short name and the anchor of the generated errors page
 * that explains it (`docs/errors.md#E0207`), with `rho --explain E0207`
 * named as the offline route to the same text. Stderr, so stdout stays the
 * diagnostics' channel; `--diagnostics json` output is untouched.
 */
export function printCheckCodeNotes(diagnostics: Diagnostic[]): void {
  const seen = new Set<string>();
  for (const d of diagnostics) {
    if (d.code === undefined || seen.has(d.code)) continue;
    const entry = registryEntry(d.code);
    if (entry === undefined) continue;
    seen.add(d.code);
    console.error(`note: ${d.code} ${entry.name} — ${errorsAnchor(d.code)} (rho --explain ${d.code})`);
  }
}

/**
 * The diagnostics of a compiled project as a JSON document for
 * `--diagnostics json`: one object per diagnostic, in the compiler's order,
 * carrying the same fields the pretty printer shows — the file label, the
 * true per-file line and column (1-based), the severity, the code (null when
 * the diagnostic has none) and the message. Two additive extensions, each
 * present only when the diagnostic carries it so ordinary output keeps its
 * exact shape: a diagnostic the compiler marked as downstream of an earlier
 * error carries `"downstream": true`, and the structured fields travel
 * verbatim — `notes` (each with its own file-true line and col), `help`,
 * `suggestion` and `data` — so a tool reads the structured did-you-mean and
 * the quick-fix payload without parsing message text. The schema is stable:
 * tools may parse `rho build --diagnostics json` and
 * `rho check --diagnostics json` output without re-checking the compiler
 * version, and the list is never filtered — downstream diagnostics stay in
 * it so counts stay honest.
 */
export function projectDiagnosticsJson(
  diagnostics: Diagnostic[],
  modules: ProjectModuleInfo[],
  rootLabel: string,
): string {
  const list = [];
  for (const d of diagnostics) {
    const { module, local } = locateDiagnostic(d, modules);
    const label = module.base === 0 ? rootLabel : displayPath(module.path);
    const loc = offsetToLineCol(module.source, local.start);
    const notes = d.notes?.map((note) => {
      const noteLoc = offsetToLineCol(module.source, note.start);
      return {
        line: noteLoc.line,
        col: noteLoc.col,
        message: note.message,
      };
    });
    list.push({
      file: label,
      line: loc.line,
      col: loc.col,
      severity: d.severity,
      code: d.code ?? null,
      message: d.message,
      ...(d.downstream === true ? { downstream: true } : {}),
      ...(notes !== undefined && notes.length > 0 ? { notes } : {}),
      ...(d.help !== undefined ? { help: d.help } : {}),
      ...(d.suggestion !== undefined ? { suggestion: d.suggestion } : {}),
      ...(d.data !== undefined ? { data: d.data } : {}),
    });
  }
  return JSON.stringify(list, null, 2);
}

/**
 * The diagnostics format a parsed `--diagnostics <format>` names: json, or
 * undefined when the flag was not given. Anything else is a clean error.
 */
export function diagnosticsMode(cmd: string, values: Map<string, string>): "json" | undefined {
  const format = values.get("--diagnostics");
  if (format === undefined) return undefined;
  if (format !== "json") {
    console.error(`error: unknown diagnostics format '${format}' for 'rho ${cmd}' (accepted: json)`);
    process.exit(USAGE_EXIT);
  }
  return "json";
}

export function readSource(input: string): string {
  let source: string;
  try {
    source = readFileSync(input, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      // The words the path-searching commands (`rho test`, `rho fmt`) use,
      // so one failure class reads the same everywhere. The path does not
      // resolve — a usage refusal; the shared refusal names a near-miss
      // sibling when the directory holds one.
      missingInputRefusal(input);
    } else if (code === "EISDIR") {
      // The path's kind is known from the name alone — a usage refusal too.
      console.error(`error: '${input}' is a directory, not a rho source file`);
      process.exit(USAGE_EXIT);
    } else {
      // The file exists and could not be read — an operational failure,
      // the compile lane's 1, not the invocation's 2.
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${input}': ${msg}`);
      process.exit(1);
    }
  }
  return source;
}

/**
 * The project's dependency scopes shaped for the compiler. The graph — every
 * dependency's manifest, the filesystem laws, the cycle guard — is validated
 * here, once per command run; a bad graph is a manifest error naming the
 * offending rho.toml. With `realpath` the scope directories go through the
 * filesystem first: the command that searches for files through
 * `realpathSync` (`rho test`) needs the same spelling, or a test file inside
 * a dependency would not prefix-match its own project's table. The table is
 * the whole route law: nothing rides on it that the manifest does not
 * declare, the standard library included.
 */
export function compilerScopes(manifest: Manifest, realpath = false): ProjectScope[] {
  return withManifestErrors(() => loadDependencyScopes(manifest)).map((scope) =>
    toCompilerScope(scope, realpath),
  );
}

/**
 * A compile body whose embedded machinery may refuse (an undeclared std
 * import's cure): the message prints once and the command exits, the same
 * voice every other refusal carries.
 */
export function resolverGuard<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof RhoEmbedError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

/**
 * The disk resolver the CLI compiles with: an import candidate — always a
 * file path — resolved against the importing file's directory; the file's
 * source, a directory module's files (ResolvedModule) for an entry probe,
 * or null when nothing answers. The loaders' shared resolver spells the
 * whole law (see embed.ts).
 */
export function diskResolver(): NonNullable<ProjectOptions["resolve"]> {
  return rhoDiskResolver();
}

/**
 * The resolver for a compile whose scopes are known: the plain disk
 * resolver, wrapped with the undeclared-std cure when the root scope's
 * table names no `std` route — the error names the rho.toml entry and the
 * install step instead of a bare unresolved import.
 */
export function diskResolverFor(scopes: ProjectScope[] | undefined): NonNullable<ProjectOptions["resolve"]> {
  return resolverWithStdCure(scopes, diskResolver());
}

/**
 * The scopes for a single-file compile (no manifest in play): one root scope
 * over the file's directory with no dependencies. An import of a package —
 * the standard library included — needs the rho.toml that declares it; a
 * std-prefixed import refuses with that cure (the wrapped resolver).
 */
export function singleFileScopes(input: string): ProjectScope[] {
  const dir = dirname(input).split(sep).join("/");
  return [{ dir, dependencies: [] }];
}

/**
 * A walked scope into the compiler's display-path shape. The directories stay
 * absolute (forward-slash): a dependency candidate path must resolve on disk
 * without the importing file's directory, and the scope prefixes must match
 * the display paths a dep-routed import builds from them. Absolute scope
 * paths print relative at the end — the diagnostic printers pass labels
 * through `displayPath`.
 */
export function toCompilerScope(scope: DependencyScope, realpath: boolean): ProjectScope {
  const display = (p: string): string => {
    let out = p;
    if (realpath) {
      try {
        out = realpathSync(p);
      } catch {
        out = p;
      }
    }
    return out.split(sep).join("/");
  };
  return {
    dir: display(scope.dir),
    dependencies: scope.dependencies.map((dep) => ({ name: dep.name, root: display(dep.root) })),
  };
}

/**
 * The enclosing project's manifest — `rho.toml` found by walking up from the
 * working directory — loaded and validated, or a clean error and exit 1.
 */
export function enclosingManifest(cmd: string): Manifest {
  const found = findManifest(process.cwd());
  if (found === null) {
    console.error(
      `error: no rho.toml found in this directory or above — 'rho ${cmd}' works inside a rho project; 'rho init' scaffolds one`,
    );
    process.exit(USAGE_EXIT);
  }
  return withManifestErrors(() => loadManifest(found));
}

/**
 * Whether a command's input argument names a project rather than a source
 * file: a directory (its manifest is found at or above it), or a `rho.toml`
 * path. Everything else — first of all a `.rho` source — stays a single-file
 * input. A path that cannot be stated at all is not a project input: the
 * read ahead reports it with the ordinary does-not-exist error.
 */
export function isProjectInput(input: string): boolean {
  if (basename(input) === "rho.toml") return true;
  try {
    return statSync(resolve(process.cwd(), input)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The manifest governing a named project input — a directory or a `rho.toml`
 * path: `rho.toml` found at or above it, loaded and validated, or a clean
 * error and exit 1 naming the directory. This is what lets every
 * manifest-aware command take the project directory in place of the working
 * directory — `rho run examples/app` needs no `cd`.
 */
export function manifestFromInput(cmd: string, input: string): Manifest {
  const found = findManifest(resolve(process.cwd(), input));
  if (found === null) {
    console.error(
      `error: no rho.toml found in '${input}' or above — 'rho ${cmd}' works on a rho project directory, and a project needs a rho.toml manifest; 'rho init' scaffolds one`,
    );
    process.exit(USAGE_EXIT);
  }
  return withManifestErrors(() => loadManifest(found));
}

/**
 * The project input a command acts on: no argument means the enclosing
 * project (the manifest found by walking up from the working directory); an
 * argument naming a directory or a `rho.toml` means the project it sits in.
 * `undefined` when the input is an ordinary file — the single-file path.
 */
export function projectInput(cmd: string, input: string): Manifest | undefined {
  return input === "" ? enclosingManifest(cmd) : isProjectInput(input) ? manifestFromInput(cmd, input) : undefined;
}

/**
 * Whether two paths name the same file, tolerant of symlinked directory
 * prefixes (macOS's /tmp vs /private/tmp): compared through the filesystem
 * when both resolve, lexically otherwise.
 */
export function sameFile(a: string, b: string): boolean {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return real(a) === real(b);
}

/** The `*.test.rho` convention `rho test` searches by. */
export function isTestSource(path: string): boolean {
  return basename(path).endsWith(".test.rho");
}

/**
 * The import spelling that names `path`'s file from a sibling — its basename,
 * when a rho import string can carry it (a quote or a backslash in the name
 * cannot): undefined says the file is not importable, and the root-law shape
 * is the only one it can ever be checked under.
 */
/**
 * The import spelling that names this file as a module: the base name
 * without the `.rho` extension — an import names a module, never a file,
 * so the extension spelling is refused (E0203). `undefined` when the stem
 * cannot spell an import path segment.
 */
export function importableImport(path: string): string | undefined {
  const base = basename(path);
  const stem = base.endsWith(".rho") ? base.slice(0, -".rho".length) : base;
  return stem.includes('"') || stem.includes("\\") ? undefined : stem;
}

/**
 * The topmost directory module containing `dir`, or null: walk up while the
 * parent holds an entry `mod.rho` (the sub-module law's climb), and answer
 * the highest directory that itself holds `mod.rho`. A file under it is one
 * of the module's files — linted through a root beside this directory.
 */
export function topmostModuleDirOf(dir: string): string | null {
  let top: string | null = null;
  let cur = dir;
  for (;;) {
    if (existsSync(join(cur, "mod.rho"))) top = cur;
    const parent = dirname(cur);
    if (parent === cur || !existsSync(join(parent, "mod.rho"))) break;
    cur = parent;
  }
  return top;
}

/**
 * Compile a project's entry file with the disk resolver, print every
 * diagnostic, and return the loaded project (whose `result` carries the
 * wasm). `build` carries the resolved build options (the manifest's
 * `[build]` section merged with the command's flags). Exits 1 when the
 * program does not compile — the shared front half of the manifest-mode
 * `build`, `run` and `package` commands. With `json` set the failure
 * additionally puts the diagnostics on stdout as a JSON array (see
 * `projectDiagnosticsJson`).
 */
/**
 * The cache hit path carries the compile's input list, not full module
 * records — the post-compile readers (the --web glue's source table, the
 * report's unit paths) read path, base and source off it. The extra
 * record fields (the AST, the imports) are compile-time-only and no
 * reader past this point touches them.
 */
export function unitsToModules(units: Array<{ path: string; base: number; source: string }>): ProjectModuleInfo[] {
  return units.map((unit) => {
    const module = {
      name: "",
      stem: "",
      path: unit.path,
      base: unit.base,
      source: "",
      imports: [],
      ast: undefined as never,
    };
    // The cache hit's unit sources materialize on first access (the stat
    // fast path trusts the file without reading it); forward the laziness
    // so the consumers that read only paths and offsets — the watch graph,
    // the report's unit table, the per-unit declaration pass — never pay
    // the read, while the ones that name text (a debug build's source
    // table, a trap report's line rendering) get it transparently.
    Object.defineProperty(module, "source", {
      enumerable: true,
      get() {
        return unit.source;
      },
    });
    return module as unknown as ProjectModuleInfo;
  });
}
