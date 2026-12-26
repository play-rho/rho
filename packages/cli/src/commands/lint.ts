/** The `rho lint` arm — every `*.rho` under the given roots compiled as the
 * module it ships as, the W02xx findings printed, fixed (`--fix`) or
 * serialized (`--format sarif|json`), with the tree's deliberate keeps
 * honored and stale keeps refusing the run. Beside the arm live its two
 * private machineries: the `lint-keeps.toml` reader and the repo-library
 * scope re-rooting that lints the workspace's own library sources against
 * their source trees.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Diagnostic, ProjectDependency, ProjectModuleInfo, ProjectScope } from "@play-rho/compiler";
import { VERSION } from "@play-rho/compiler/constants";
import { DIAGNOSTIC_CODES, errorsAnchor, registryEntry } from "@play-rho/compiler/diagnostics";
import { formatDiagnostic, locateDiagnostic, offsetToLineCol } from "@play-rho/compiler/host";
import { dependencyUnitsFor } from "../embed.js";
import { findManifest, loadManifest } from "../manifest.js";
import type { Manifest } from "../manifest.js";
import { parseToml } from "../toml.js";
import { renderLintJson, renderLintSarif } from "../reporters.js";
import type { LintFindingRow } from "../reporters.js";
import { discoverRhoFiles, expandLibraryRoots } from "./discover.js";
import { compilerScopes, diskResolverFor, importableImport, isTestSource, singleFileScopes, topmostModuleDirOf } from "./project.js";
import { LOG, USAGE_EXIT, checkProject, displayPath, formatResult, loadCompiler, logStep, parseArgs, withManifestErrors, writeStdout } from "./shared.js";
import { isWasmPath, refuseWasmInput } from "./wasm.js";
import type { CommandContext } from "./context.js";

/**
 * One deliberate lint keep: a finding the tree's authors judged and chose to
 * leave, named in a `lint-keeps.toml` beside the linted tree. `code` is the
 * W02xx registry code, `path` names the file relative to the keep file's
 * directory, `line` (and the optional `col`) pin the finding's reported
 * position, and `reason` is the audit note. The lint command honors a keep by
 * suppressing exactly that finding — and a keep whose finding does not sit
 * at its recorded position is STALE: the run refuses, because a keep list
 * that outlives its findings stops naming anything true.
 */
interface LintKeepEntry {
  /** The registry code the keep silences (`W0210`, `W0203`, ...). */
  code: string;
  /** The file, relative to the keep file's directory, forward slashes. */
  path: string;
  /** The finding's reported line (1-based). */
  line: number;
  /** The finding's reported column (1-based); absent matches any column. */
  col?: number;
  /** The audit note. */
  reason?: string;
  /** The keep file the entry was read from (absolute), for the messages. */
  fromFile: string;
  /** Absolute path of the kept file (resolved against the keep file's dir). */
  absPath: string;
}

/** A parsed `lint-keeps.toml`: its directory and its keep entries, in order. */
interface LoadedLintKeeps {
  /** The keep file's directory (absolute, forward slashes). */
  dir: string;
  /** The keep file's absolute path. */
  filePath: string;
  /** The entries, in file order; each carries its absolute kept path. */
  entries: LintKeepEntry[];
}

/** The keep files read this run, keyed by the keep file's own absolute path. */
const lintKeepsByFile = new Map<string, LoadedLintKeeps>();
/** The walk's answers, keyed by the directory it started at (null = none). */
const lintKeepsCache = new Map<string, LoadedLintKeeps | null>();

/**
 * The nearest `lint-keeps.toml` walking up from `from` — the same walk
 * `findManifest` does, for the keep file the lint command reads. The result
 * is cached per keep file (one shared object, however many starting
 * directories reach it — the entry identities must be stable across the run
 * for the consumed-keep bookkeeping) and per starting directory; a walk that
 * never finds a keep file caches null. Load errors print the clean
 * `error: …` line and exit.
 */
function findLintKeeps(from: string): LoadedLintKeeps | null {
  const start = resolve(from);
  const cached = lintKeepsCache.get(start);
  if (cached !== undefined) return cached;
  let dir = start;
  for (;;) {
    const candidate = join(dir, "lint-keeps.toml");
    let isFile = false;
    try {
      isFile = statSync(candidate).isFile();
    } catch {
      isFile = false;
    }
    if (isFile) {
      const fileKey = resolve(candidate).split(sep).join("/");
      let loaded = lintKeepsByFile.get(fileKey);
      if (loaded === undefined) {
        try {
          loaded = loadLintKeepsFile(candidate);
        } catch (err) {
          console.error(err instanceof Error ? err.message : String(err));
          process.exit(1);
        }
        lintKeepsByFile.set(fileKey, loaded);
      }
      lintKeepsCache.set(start, loaded);
      return loaded;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      lintKeepsCache.set(start, null);
      return null;
    }
    dir = parent;
  }
}

/**
 * Parse and validate one `lint-keeps.toml`. The file's whole law: the only
 * table is `[keep]`, holding one `[keep.<label>]` table per keep (the label
 * is the entry's name in the file, documentation only), each spelling
 * `code` (a W02xx registry code), `path` (relative to this file's directory,
 * never climbing out of it), `line` (a positive integer) and the optional
 * `col` and `reason`. Every mistake is a positioned `error: …` line naming
 * the keep file — a keep list that cannot be read must stop the gate, never
 * silence it.
 */
function loadLintKeepsFile(filePath: string): LoadedLintKeeps {
  const abs = resolve(filePath);
  const dir = dirname(abs);
  const disp = displayPath(abs);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`error: failed to read '${disp}': ${msg}`);
  }
  const parsed = parseToml(text);
  if (!parsed.ok) {
    const { line, column, message } = parsed.error;
    throw new Error(`error: ${disp}:${line}:${column}: ${message}`);
  }
  const root = parsed.root;
  for (const key of Object.keys(root)) {
    if (key !== "keep") {
      throw new Error(`error: ${disp}: unknown table '[${key}]' — lint-keeps.toml only has '[keep.<label>]' tables`);
    }
  }
  const keep = root["keep"];
  const entries: LintKeepEntry[] = [];
  if (keep !== undefined) {
    if (typeof keep !== "object" || Array.isArray(keep) || typeof keep === "string") {
      throw new Error(`error: ${disp}: '[keep]' must be a table of '[keep.<label>]' tables`);
    }
    for (const label of Object.keys(keep)) {
      const table = (keep as Record<string, unknown>)[label];
      if (typeof table !== "object" || table === null || Array.isArray(table)) {
        throw new Error(`error: ${disp}: '[keep.${label}]' must be a table with code, path and line`);
      }
      const record = table as Record<string, unknown>;
      const unknown = Object.keys(record).filter((k) => k !== "code" && k !== "path" && k !== "line" && k !== "col" && k !== "reason");
      if (unknown.length > 0) {
        throw new Error(
          `error: ${disp}: unknown '[keep.${label}]' key '${unknown[0]}' — known keys: code, path, line, col, reason`,
        );
      }
      const code = record["code"];
      if (typeof code !== "string" || !/^W02[0-9][0-9]$/.test(code)) {
        throw new Error(`error: ${disp}: '[keep.${label}]': 'code' must be a W02xx lint code, found ${JSON.stringify(code ?? null)}`);
      }
      const pathValue = record["path"];
      if (typeof pathValue !== "string" || pathValue.length === 0) {
        throw new Error(`error: ${disp}: '[keep.${label}]': 'path' must be a quoted path relative to lint-keeps.toml`);
      }
      if (pathValue.split(/[\\/]/).includes("..") || resolve(dir, pathValue) === dir) {
        throw new Error(`error: ${disp}: '[keep.${label}]' path '${pathValue}' must name a file inside the keep file's directory`);
      }
      const line = record["line"];
      if (typeof line !== "number" || !Number.isInteger(line) || line < 1) {
        throw new Error(`error: ${disp}: '[keep.${label}]': 'line' must be a positive integer, found ${JSON.stringify(line ?? null)}`);
      }
      const col = record["col"];
      if (col !== undefined && (typeof col !== "number" || !Number.isInteger(col) || col < 1)) {
        throw new Error(`error: ${disp}: '[keep.${label}]': 'col' must be a positive integer, found ${JSON.stringify(col ?? null)}`);
      }
      const reason = record["reason"];
      if (reason !== undefined && typeof reason !== "string") {
        throw new Error(`error: ${disp}: '[keep.${label}]': 'reason' must be a quoted string`);
      }
      entries.push({
        code,
        path: pathValue.split(sep).join("/"),
        line,
        ...(typeof col === "number" ? { col } : {}),
        ...(typeof reason === "string" ? { reason } : {}),
        fromFile: abs,
        absPath: resolve(dir, pathValue).split(sep).join("/"),
      });
    }
  }
  return { dir: dir.split(sep).join("/"), filePath: abs.split(sep).join("/"), entries };
}

/**
 * The repo's own library source trees, when the linted file lives inside
 * one: the nearest ancestor holding both a `packages/std` package and a
 * `packages/rho-libs` workspace — the canonical workspace layout. Linting
 * the library's own sources must route every dependency at those SOURCE
 * trees, never at an installed copy: a driver that imports a std unit by
 * its climb and a package by its route would otherwise load one unit twice
 * from two spellings of the same tree, and the types would clash (E0205 on
 * two `random.Xo`s). Null outside such a tree.
 */
function repoLibraryRootsFor(absDisplay: string): { std: string; libs: Array<{ name: string; root: string }> } | null {
  // A tree's units sit either directly under the directory (a vendored copy)
  // or under its source root `src/` (a package carrying its own rho.toml) —
  // whichever answers, that is the root the routes take.
  const unitsRoot = (dir: string): string | null => {
    // A root carries units when a `.rho` file sits directly under it, or
    // when one of its children is a directory module (`x/mod.rho`) — the
    // nn package's whole surface is that shape.
    const hasUnits = (root: string): boolean => {
      try {
        if (readdirSync(root).some((name) => name.endsWith(".rho"))) return true;
        return readdirSync(root, { withFileTypes: true }).some(
          (entry) => entry.isDirectory() && existsSync(join(root, entry.name, "mod.rho")),
        );
      } catch {
        return false;
      }
    };
    if (hasUnits(dir)) return dir;
    const src = join(dir, "src");
    return hasUnits(src) ? src : null;
  };
  const hasPackages = (libsDir: string): boolean => {
    try {
      return readdirSync(libsDir, { withFileTypes: true }).some(
        (entry) => entry.isDirectory() && !entry.name.startsWith(".") && unitsRoot(join(libsDir, entry.name)) !== null,
      );
    } catch {
      return false;
    }
  };
  // The closest ancestor carrying BOTH trees answers — the canonical
  // workspace layout is `packages/std` beside `packages/rho-libs`. A driver
  // living inside the std package routes its std at the tree its own
  // relative imports climb into — one copy of every unit, never two.
  let dir = dirname(absDisplay);
  for (;;) {
    for (const [stdDir, libsDir] of [
      [join(dir, "packages", "std"), join(dir, "packages", "rho-libs")],
    ] as const) {
      const stdRoot = unitsRoot(stdDir);
      if (hasPackages(libsDir) && stdRoot !== null) {
        const libs = readdirSync(libsDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
          .flatMap((entry) => {
            const root = unitsRoot(join(libsDir, entry.name));
            // The dependency's name is the package directory's — the route
            // the package's imports spell — not the units root's basename
            // (the source root is `src/` under the layout the packages law
            // ships, and every package's root would otherwise name `src`).
            return root !== null ? [{ name: entry.name, root }] : [];
          })
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        return { std: stdRoot, libs };
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** The scope table's dependencies re-rooted at the repo's source trees. */
function scopesAtRepoLibrary(
  scopes: ProjectScope[],
  repoLib: { std: string; libs: Array<{ name: string; root: string }> },
): ProjectScope[] {
  if (scopes.length === 0) return scopes;
  const [project, ...rest] = scopes;
  // The repo trees REPLACE every same-named dependency the scope carried:
  // an npm-routed root answers from an installed copy — a second spelling
  // of the same units — and a driver that mixes a climb with a package
  // route would load one module twice and clash its types. Linting the
  // library's own sources routes every name at the source tree, once.
  const repoDeps: ProjectDependency[] = [
    { name: "std", root: repoLib.std },
    ...repoLib.libs.map(({ name, root }) => ({ name, root }) as ProjectDependency),
  ];
  const repoNames = new Set(repoDeps.map((dep) => dep.name));
  return [
    {
      ...project!,
      dependencies: [
        ...project!.dependencies.filter((dep) => !repoNames.has(dep.name)),
        ...repoDeps,
      ],
    },
    ...rest,
  ];
}

export async function runLint({ args, cmd }: CommandContext): Promise<void> {
  // This arm compiles (checkProject/formatResult): the pipeline loads here, once, before any
  // of the arm's work.
  await loadCompiler();
  const { inputs, flags, values } = parseArgs(
    "lint",
    args.slice(1),
    ["--fix", "--list", "--std-profile", "--format"],
    "accepted flags: --fix, --list, --std-profile <root>, --format <human|sarif|json>",
    ["--format", "--std-profile"],
    true,
    true,
  );

  // The machine reporters: `--format sarif` writes the findings as one
  // SARIF 2.1.0 document on stdout (the rules are the diagnostics
  // registry's rows), `--format json` the same rows in rho's own shape;
  // both leave the human rendering off the channels — the document
  // carries the findings, the exit status carries the verdict. An
  // unknown format name is a usage refusal naming the valid values.
  const lintFormat = values.get("--format") ?? "human";
  if (lintFormat !== "human" && lintFormat !== "sarif" && lintFormat !== "json") {
    console.error(`error: unknown format '${lintFormat}' for 'rho lint' (accepted: human, sarif, json)`);
    process.exit(USAGE_EXIT);
  }
  const lintMachine = lintFormat !== "human";

  // --list is the registry: the W02xx rows in the shape the errors page
  // and `rho --explain` print, read straight from the compiler's table so
  // the lint command's own self-description can never drift from it.
  if (flags.has("--list")) {
    console.log("rho lint runs the W02xx lints — the warning block the diagnostic registry allocates:");
    for (const row of DIAGNOSTIC_CODES.filter((row) => row.code.startsWith("W02"))) {
      console.log("");
      console.log(`${row.code} ${row.name} — ${row.phase} · ${row.family}`);
      console.log(`  ${row.summary}`);
      console.log(`  fix: ${row.fix}`);
    }
    process.exit(0);
  }

  // The std profile, when the run asked for it: `--std-profile <root>`
  // names the tree whose units the module-example lint (W0209) judges —
  // the spelling std's CI and release tooling passes. The root joins the
  // lint inputs, and a bare `rho lint --std-profile std` lints the
  // profiled tree alone; no directory or route name selects the profile
  // by itself.
  const stdProfileValue = values.get("--std-profile");
  const stdProfileRoots: string[] = [];
  let profileInput: string | undefined;
  if (stdProfileValue !== undefined) {
    let profileRoot: string;
    try {
      profileRoot = realpathSync(stdProfileValue);
    } catch {
      console.error(`error: '--std-profile' names '${stdProfileValue}', which does not exist`);
      process.exit(USAGE_EXIT);
    }
    const slashed = profileRoot.split(sep).join("/");
    if (!stdProfileRoots.includes(slashed)) stdProfileRoots.push(slashed);
    profileInput = profileRoot;
  }

  // The files to lint: each path given is one file, or a directory
  // searched for *.rho the way `rho test` and `rho fmt` search; with no
  // paths the working directory is searched (the profiled tree excepted —
  // the flag above supplies the input then). Roots go through realpath
  // the same way, so a path spelled through a symlink dedupes identically.
  let hadDirectory = false;
  const files = new Set<string>();
  // The walked roots, absolute: the trees this run judges. A keep entry
  // whose file lies outside every walked root is another tree's keep home
  // (a package's keep file carries its units' and its drivers' entries
  // alike), so it is out of this run's stale-keep scope, not stale.
  const walkRoots: string[] = [];
  const walkInputs = inputs.length > 0 ? inputs : stdProfileValue !== undefined ? [profileInput!] : [process.cwd()];
  for (const root of walkInputs) {
    let stats;
    try {
      stats = statSync(root);
    } catch {
      console.error(`error: '${root}' does not exist`);
      process.exit(USAGE_EXIT);
    }
    let base: string;
    try {
      base = realpathSync(root);
    } catch {
      base = resolve(root);
    }
    if (stats.isDirectory()) {
      hadDirectory = true;
      // The std root spells the whole library: the std tree plus every
      // @rho-libs package (the packages law's one surface).
      for (const lib of expandLibraryRoots(base)) {
        walkRoots.push(lib);
        for (const file of discoverRhoFiles(lib, ".rho")) files.add(resolve(file));
      }
    } else {
      if (isWasmPath(root)) refuseWasmInput(cmd, root);
      walkRoots.push(resolve(base));
      files.add(resolve(base));
    }
  }
  const ordered = [...files].sort();
  if (ordered.length === 0) {
    console.error(
      inputs.length > 0
        ? `error: no '*.rho' files found under ${inputs.join(", ")}`
        : "error: no '*.rho' files found under the current directory",
    );
    process.exit(USAGE_EXIT);
  }
  const fixMode = flags.has("--fix");


  let findings = 0;
  let findingFiles = 0;
  let fixedFiles = 0;
  let leftFiles = 0;
  let firstLeft: string | undefined;
  let failedFiles = 0;
  let keptFindings = 0;
  // The machine reporters' rows, in sweep order: one entry per unkept
  // finding and per refusing error, each with its resolved position. The
  // human reporter reads the same entries as it prints them.
  const lintRows: LintFindingRow[] = [];
  // One finding or error as the reporters serialize it: the file's label,
  // the diagnostic's message and code, the 1-based position the human
  // block prints, and whether a mechanical fix rode the finding.
  const lintRow = (
    label: string,
    entry: { d: Diagnostic; module: ProjectModuleInfo; local: Diagnostic },
    fixable: boolean,
  ): LintFindingRow => {
    const at = offsetToLineCol(entry.module.source, entry.local.start);
    return {
      severity: entry.d.severity === "error" ? "error" : "warning",
      code: entry.d.code ?? null,
      message: entry.d.message,
      file: label,
      line: at.line,
      column: at.col,
      fixable,
    };
  };
  const keepFilesSeen = new Map<string, LoadedLintKeeps>();
  const consumedKeeps = new Set<LintKeepEntry>();
  const notedCodes = new Set<string>();
  for (const file of ordered) {
    const label = relative(process.cwd(), file);
    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${label}': ${msg}`);
      failedFiles += 1;
      logStep(`lint ${label}: unreadable`);
      continue;
    }
    // The compile shape: every file lints as the MODULE it ships as — a
    // synthetic root imports it, so the module law applies and the export
    // boundary does not (a std unit lints the way it ships, its `pub fn`
    // rich results unjudged; `rho check` remains the ABI gate). Two files
    // stay roots, both because they are programs: a *.test file (its stem
    // cannot bind as a module name) and a file declaring `fn main` (a
    // module's main is the driver's own law-refused shape). A manifest at
    // or above the file routes the project's dependency graph; without
    // one the file lints with no dependency routes, exactly like a
    // single-file check. Paths stay absolute so the lint target's display
    // path names the file the driver loaded.
    const abs = resolve(file);
    const absDisplay = abs.split(sep).join("/");
    const found = findManifest(dirname(abs));
    let scopes: ProjectScope[];
    let root: { path: string; source: string };
    // The linted file's own manifest, when it removed std: the compile
    // resolver refuses a std import naming the key, like every other
    // manifest-aware command.
    let lintedManifest: Manifest | undefined;
    const isProgram = isTestSource(file) || /(^|\n)\s*(pub\s+)?fn\s+main\s*\(/.test(source);
    // The file's module: a file inside a directory module (a `mod.rho` at
    // some ancestor level) is not importable on its own — the files of a
    // module are not modules — so the synthetic root sits beside the
    // topmost module directory and imports the module, checking the file
    // exactly the way an import of it compiles: the whole namespace
    // merged, the lints still aimed at this one file through `targets`.
    const moduleDir = topmostModuleDirOf(dirname(abs));
    const base = isProgram
      ? undefined
      : moduleDir !== null
        ? basename(moduleDir)
        : importableImport(file);
    if (found !== null) {
      const manifest = withManifestErrors(() => loadManifest(found));
      scopes = compilerScopes(manifest);
      lintedManifest = manifest;
    } else {
      scopes = singleFileScopes(absDisplay);
    }
    // Linting inside the repo's own library sources routes the
    // dependencies at the source trees (see repoLibraryRootsFor).
    const repoLib = repoLibraryRootsFor(absDisplay);
    if (repoLib !== null) scopes = scopesAtRepoLibrary(scopes, repoLib);
    if (base !== undefined && moduleDir !== null) {
      root = {
        path: join(dirname(moduleDir), ".rho-lint.rho").split(sep).join("/"),
        source: `import "${base}";`,
      };
    } else if (base !== undefined) {
      root = {
        path: join(dirname(abs), ".rho-lint.rho").split(sep).join("/"),
        source: `import "${base}";`,
      };
    } else {
      root = { path: absDisplay, source };
    }
    let project;
    try {
      project = checkProject(root.source, {
        path: root.path,
        resolve: diskResolverFor(scopes),
        scopes,
        dependencyUnits: dependencyUnitsFor(scopes),
        lints: {
          targets: [absDisplay],
          ...(stdProfileRoots.length > 0 ? { stdProfile: stdProfileRoots } : {}),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to check '${label}': ${msg}`);
      failedFiles += 1;
      continue;
    }

    // Only the linted file's own diagnostics count: the sibling modules
    // the import closure pulled in have their own files and their own
    // passes. The synthetic root joins the target for errors only — it
    // has no file of its own, and an error there (the import spelling
    // refused, nothing answering) means the target never loaded as a
    // module, which is this file's failure to report, never a pass; the
    // root's warnings are the artifact's own (it sits under the std root,
    // so the doc voice sees it too) and name no shipped unit.
    const own = project.diagnostics.map((d) => ({ d, ...locateDiagnostic(d, project.modules) }))
      .filter(
        ({ d, module }) =>
          module.path === absDisplay || (module.path === root.path && d.severity === "error"),
      );
    const errors = own.filter(({ d }) => d.severity === "error");
    const lintFindings = own.filter(
      ({ d }) => d.severity === "warning" && d.code !== undefined && d.code.startsWith("W02"),
    );
    const printDiagnostic = ({ module, local }: { module: ProjectModuleInfo; local: Diagnostic }): void => {
      console.error(formatDiagnostic(module.source, local, label));
      if (local.code !== undefined && !notedCodes.has(local.code) && registryEntry(local.code) !== undefined) {
        notedCodes.add(local.code);
        console.error(`note: ${local.code} ${registryEntry(local.code)!.name} — ${errorsAnchor(local.code)} (rho --explain ${local.code})`);
      }
    };
    if (errors.length > 0) {
      // The machine reporters carry the refusing errors as rows; the
      // human rendering (and its per-code notes) stays off stderr.
      for (const entry of own) {
        if (entry.d.severity === "error") lintRows.push(lintRow(label, entry, false));
        if (!lintMachine) printDiagnostic(entry);
      }
      failedFiles += 1;
      logStep(`lint ${label}: ${errors.length} error(s)`);
      continue;
    }
    if (lintFindings.length === 0) continue;
    // The tree's deliberate keeps: the nearest lint-keeps.toml walking up
    // from the file names the findings its authors judged and chose to
    // leave (each with its reason). A keep suppresses exactly the finding
    // at its recorded position and is consumed by the match; an entry
    // nothing consumes is STALE — the run reports it and exits 1, because
    // a keep list that outlives its findings stops naming anything true.
    const keeps = findLintKeeps(dirname(abs));
    if (keeps !== null) keepFilesSeen.set(keeps.filePath, keeps);
    const unkeptFindings = keeps === null
      ? lintFindings
      : lintFindings.filter(({ d, module }) => {
        if (d.code === undefined) return true;
        const at = offsetToLineCol(module.source, d.start - module.base);
        const entry = keeps.entries.find(
          (e) =>
            e.code === d.code &&
            e.absPath === absDisplay &&
            e.line === at.line &&
            (e.col === undefined || e.col === at.col),
        );
        if (entry !== undefined) consumedKeeps.add(entry);
        return entry === undefined;
      });
    keptFindings += lintFindings.length - unkeptFindings.length;
    if (unkeptFindings.length === 0) {
      logStep(`lint ${label}: clean`);
      continue;
    }
    findings += unkeptFindings.length;
    findingFiles += 1;
    for (const entry of unkeptFindings) {
      lintRows.push(lintRow(label, entry, entry.d.fix !== undefined));
    }
    logStep(`lint ${label}: ${unkeptFindings.length} finding(s)`);
    const allFixable = unkeptFindings.every(({ d }) => d.fix !== undefined);
    if (fixMode && allFixable) {
      // Apply right-to-left over the target file's own source, then
      // re-check the rewritten file the same way: a rewrite that does not
      // compile reverts byte-for-byte, and the file counts as failed.
      const target = project.modules.find((m) => m.path === absDisplay)!;
      const edits = unkeptFindings
        .flatMap(({ d }) => d.fix!.edits)
        .map((edit) => ({ ...edit, start: edit.start - target.base, end: edit.end - target.base }))
        .sort((a, b) => b.start - a.start);
      let overlap = false;
      for (let i = 1; i < edits.length; i++) {
        if (edits[i]!.end > edits[i - 1]!.start) overlap = true;
      }
      if (overlap) {
        // The lint pass refuses overlapping fixes; this guard is honesty,
        // not reachability.
        if (!lintMachine) for (const entry of unkeptFindings) printDiagnostic(entry);
        console.error(`${label}: left unchanged, the fixes overlap`);
        leftFiles += 1;
        if (firstLeft === undefined) firstLeft = label;
        continue;
      }
      let fixedText = source;
      for (const edit of edits) {
        fixedText = fixedText.slice(0, edit.start) + edit.text + fixedText.slice(edit.end);
      }
      // The fix leaves the file in the formatter's canonical form: a
      // mechanical deletion can shorten a line into a join the canonical
      // layout spells differently, and the trees the repo pins
      // formatter-clean (std, the examples) must not come out of --fix
      // needing `rho fmt` to re-flow them. The formatter's own
      // never-lose-a-comment law is the comment law here: an unplaceable
      // comment or a parse diagnostic leaves the raw fixed text on disk —
      // never a file that lost a comment.
      const formatted = formatResult(fixedText);
      if (formatted.unplacedComments === 0 && formatted.diagnostics.length === 0) {
        fixedText = formatted.text;
      }
      try {
        writeFileSync(file, fixedText, "utf8");
        // The recheck compiles the file AS WRITTEN. The program shapes (a
        // *.test file, a file declaring fn main) are their own root, so the
        // root source must be the rewritten text: recompiling the in-memory
        // original would re-check the pre-fix program, see no error in a
        // rewrite that broke the file, and leave the broken bytes on disk
        // reported fixed. The module shape keeps its synthetic import root,
        // whose import reads the rewritten file back from disk.
        const recheck = checkProject(base !== undefined ? root.source : fixedText, {
          path: root.path,
          resolve: diskResolverFor(scopes),
          scopes,
          dependencyUnits: dependencyUnitsFor(scopes),
          lints: {
            targets: [absDisplay],
            ...(stdProfileRoots.length > 0 ? { stdProfile: stdProfileRoots } : {}),
          },
        });
        const recheckOwn = recheck.diagnostics
          .map((d) => ({ d, ...locateDiagnostic(d, recheck.modules) }))
          .filter(({ module }) => module.path === absDisplay || module.path === root.path);
        const recheckErrors = recheckOwn.filter(({ d }) => d.severity === "error");
        if (recheckErrors.length > 0) {
          writeFileSync(file, source, "utf8");
          for (const entry of recheckErrors) printDiagnostic(entry);
          console.error(`${label}: the mechanical fix did not compile — the file is reverted`);
          failedFiles += 1;
          continue;
        }
      } catch (err) {
        writeFileSync(file, source, "utf8");
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`${label}: the fix re-check failed (${msg}) — the file is reverted`);
        failedFiles += 1;
        continue;
      }
      if (!lintMachine && !LOG.quiet) console.log(`fixed ${label} (${unkeptFindings.length} finding${unkeptFindings.length === 1 ? "" : "s"})`);
      fixedFiles += 1;
    } else {
      if (!lintMachine) for (const entry of unkeptFindings) printDiagnostic(entry);
      if (fixMode) {
        if (!lintMachine) {
          console.error(
            `${label}: left unchanged, ${unkeptFindings.length} finding${unkeptFindings.length === 1 ? "" : "s"} with no mechanical fix`,
          );
        }
        leftFiles += 1;
        if (firstLeft === undefined) firstLeft = label;
      }
    }
  }

  // The stale-keep law: every entry a keep file named must have consumed a
  // finding this run. An entry whose finding moved or was fixed is named
  // with its file and its recorded position, and the run fails — the keep
  // list stays a list of real, audited findings or the gate stays red.
  // Two scope carve-outs. The module-example keeps (W0209) are the std
  // profile's own — a run without `--std-profile` never judges that law,
  // so its keeps are out of this run's scope, not stale (the profiled run
  // consumes them exactly as before). And an entry whose file lies outside
  // every walked root is another tree's keep home: a package's keep file
  // carries its units' and its drivers' entries alike, and linting one of
  // those trees says nothing about the other.
  const underWalkRoots = (absPath: string): boolean =>
    walkRoots.some((root) => absPath === root || absPath.startsWith(root + sep));
  let staleKeeps = 0;
  for (const keepFile of keepFilesSeen.values()) {
    for (const entry of keepFile.entries) {
      if (consumedKeeps.has(entry)) continue;
      if (entry.code === "W0209" && stdProfileRoots.length === 0) continue;
      if (!underWalkRoots(entry.absPath)) continue;
      staleKeeps += 1;
      const at = `${entry.path}:${entry.line}${entry.col !== undefined ? `:${entry.col}` : ""}`;
      console.error(
        `error: stale keep in ${relative(process.cwd(), entry.fromFile)}: ${entry.code} ${at} — no finding sits there anymore; drop the entry or update its position`,
      );
    }
  }
  if (staleKeeps > 0) failedFiles += staleKeeps;

  const failed = failedFiles > 0;
  const dirty = fixMode ? leftFiles > 0 : findings > 0;
  // The machine reporters write their one document on stdout — the exit
  // status still says whether any finding stands.
  if (lintFormat === "sarif") {
    writeStdout(renderLintSarif(lintRows, VERSION));
  } else if (lintFormat === "json") {
    writeStdout(
      renderLintJson(lintRows, {
        files: ordered.length,
        findings,
        errors: lintRows.filter((row) => row.severity === "error").length,
        failedFiles,
        keptFindings,
      }),
    );
  }
  // One explicitly named file keeps the quiet single-file shape (fmt's
  // law): the findings are the output, the exit status the verdict.
  if (inputs.length === 1 && !hadDirectory) {
    process.exit(dirty || failed ? 1 : 0);
  }
  if (lintMachine) {
    process.exit(dirty || failed ? 1 : 0);
  }
  const parts: string[] = [];
  if (fixMode) {
    if (fixedFiles > 0) parts.push(`fixed ${fixedFiles} file${fixedFiles === 1 ? "" : "s"}`);
    if (leftFiles > 0) parts.push(`${leftFiles} file${leftFiles === 1 ? "" : "s"} left${firstLeft !== undefined ? ` (first: ${firstLeft})` : ""}`);
  } else if (findings > 0) {
    parts.push(`${findings} finding${findings === 1 ? "" : "s"} in ${findingFiles} file${findingFiles === 1 ? "" : "s"}`);
  }
  if (keptFindings > 0) {
    const files = [...keepFilesSeen.values()].map((k) => relative(process.cwd(), k.filePath));
    parts.push(`${keptFindings} keep${keptFindings === 1 ? "" : "s"} honored (${files.join(", ")})`);
  }
  if (failedFiles > 0) parts.push(`${failedFiles} failed`);
  if (parts.length === 0) parts.push(`clean (${ordered.length} file${ordered.length === 1 ? "" : "s"})`);
  console.log(parts.join(", "));
  process.exit(dirty || failed ? 1 : 0);
}
