/** The `rho lint` arm — every `*.rho` under the given roots compiled as the
 * module it ships as, the W02xx findings printed, fixed (`--fix`) or
 * serialized (`--format sarif|json`), every finding reported at its rule's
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
import { lintGates, lintRuleFor } from "@play-rho/compiler/lint-rules";
import { formatDiagnostic, locateDiagnostic, offsetToLineCol } from "@play-rho/compiler/host";
import { dependencyUnitsFor } from "../embed.js";
import { findManifest, loadManifest } from "../manifest.js";
import type { Manifest } from "../manifest.js";
import { renderLintJson, renderLintSarif } from "../reporters.js";
import type { LintFindingRow } from "../reporters.js";
import { blockedNote, discoverRhoFiles, expandLibraryRoots, type UnreadableDir } from "./discover.js";
import { compilerScopes, diskResolverFor, importableImport, isTestSource, singleFileScopes, topmostModuleDirOf } from "./project.js";
import { LOG, USAGE_EXIT, checkProject, displayPath, formatResult, loadCompiler, logStep, parseArgs, withManifestErrors, writeStdout } from "./shared.js";
import { isWasmPath, refuseWasmInput } from "./wasm.js";
import type { CommandContext } from "./context.js";

/**
 * The repo's own library source trees, when the linted file lives inside
 * one: the nearest ancestor holding both a `packages/std` package and a
 * `packages/rho-libs` workspace — the canonical workspace layout. Linting
 * the library's own sources must route every dependency at those SOURCE
 * trees, never at an installed copy: a driver that imports a std unit by
 * its climb and a package by its route would otherwise load one unit twice
 * from two spellings of the same tree, and the types would clash (E0207 on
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
        const rule = lintRuleFor(row.code);
        if (rule === undefined) continue;
        const voice =
          rule.voice === "language-server"
            ? "reported by the language server's lint voice; rho lint never computes it"
            : `severity ${rule.severity}; ${rule.gates ? "a standing finding fails rho lint (exit 1)" : "a standing hint never fails rho lint (exit 0)"}`;
        console.log(`  disposition: ${voice}; source acknowledgement: none; no suppression file exists`);
        for (const fix of rule.fixes) {
          const surface =
            fix.surface === "carried"
              ? "'rho lint --fix' applies it and the editor offers the same edits"
              : "the editor offers it as a quick fix only; 'rho lint --fix' never applies it";
          console.log(`  fix offer: ${fix.title} (${surface}; proof: ${fix.proof})`);
        }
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
  // The directories the searches could not read: the nothing-found refusal
  // below names every one of them — a skip is a named line, never a silent
  // one.
  const blocked: UnreadableDir[] = [];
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
        const walk = discoverRhoFiles(lib, ".rho");
        for (const file of walk.files) files.add(resolve(file));
        blocked.push(...walk.blocked);
      }
    } else {
      if (isWasmPath(root)) refuseWasmInput(cmd, root);
      files.add(resolve(base));
    }
  }
  const ordered = [...files].sort();
  if (ordered.length === 0) {
    console.error(
      (inputs.length > 0
        ? `error: no '*.rho' files found under ${inputs.join(", ")}`
        : "error: no '*.rho' files found under the current directory") + blockedNote(blocked),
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
  // The hint tallies: findings the rule table declares non-gating
  // (W0210). They report and count, never gate the exit status.
  let hintTotal = 0;
  let hintFiles = 0;
  // The machine reporters' rows, in sweep order: one entry per lint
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
      severity: entry.d.severity,
      code: entry.d.code ?? null,
      message: entry.d.message,
      file: label,
      line: at.line,
      column: at.col,
      fixable,
    };
  };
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
      ({ d }) =>
        (d.severity === "warning" || d.severity === "hint") &&
        d.code !== undefined &&
        d.code.startsWith("W02"),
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
    // Every finding is reported. There is no suppression list: a warning
    // is either fixed in the source or the lint must not raise it. The
    // rule table's declared gate splits the row's effects: a hint (W0210)
    // reports and never fails the run or blocks --fix; a warning counts
    // and gates.
    const reportedFindings = lintFindings;
    if (reportedFindings.length === 0) {
      logStep(`lint ${label}: clean`);
      continue;
    }
    const gatingFindings = reportedFindings.filter(({ d }) => lintGates(d.code!));
    const hintFindings = reportedFindings.filter(({ d }) => !lintGates(d.code!));
    for (const entry of reportedFindings) {
      lintRows.push(lintRow(label, entry, entry.d.fix !== undefined));
    }
    if (hintFindings.length > 0) {
      hintTotal += hintFindings.length;
      hintFiles += 1;
      if (!lintMachine) for (const entry of hintFindings) printDiagnostic(entry);
    }
    if (gatingFindings.length === 0) {
      logStep(`lint ${label}: ${hintFindings.length} hint(s), clean`);
      continue;
    }
    findings += gatingFindings.length;
    findingFiles += 1;
    logStep(
      hintFindings.length > 0
        ? `lint ${label}: ${gatingFindings.length} finding(s), ${hintFindings.length} hint(s)`
        : `lint ${label}: ${gatingFindings.length} finding(s)`,
    );
    const allFixable = gatingFindings.every(({ d }) => d.fix !== undefined);
    if (fixMode && allFixable) {
      // Apply right-to-left over the target file's own source, then
      // re-check the rewritten file the same way: a rewrite that does not
      // compile reverts byte-for-byte, and the file counts as failed.
      // Only the gating findings' edits apply — a hint never blocks a fix
      // run and never contributes an edit (W0210 carries none: the
      // conversion is the editor's opt-in action).
      const target = project.modules.find((m) => m.path === absDisplay)!;
      const edits = gatingFindings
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
        if (!lintMachine) for (const entry of gatingFindings) printDiagnostic(entry);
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
      if (!lintMachine && !LOG.quiet) console.log(`fixed ${label} (${gatingFindings.length} finding${gatingFindings.length === 1 ? "" : "s"})`);
      fixedFiles += 1;
    } else {
      // The hints printed above; the gating findings print here.
      if (!lintMachine) for (const entry of gatingFindings) printDiagnostic(entry);
      if (fixMode) {
        if (!lintMachine) {
          console.error(
            `${label}: left unchanged, ${gatingFindings.length} finding${gatingFindings.length === 1 ? "" : "s"} with no mechanical fix`,
          );
        }
        leftFiles += 1;
        if (firstLeft === undefined) firstLeft = label;
      }
    }
  }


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
        hints: hintTotal,
        errors: lintRows.filter((row) => row.severity === "error").length,
        failedFiles,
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
  if (hintTotal > 0) {
    parts.push(`${hintTotal} hint${hintTotal === 1 ? "" : "s"} in ${hintFiles} file${hintFiles === 1 ? "" : "s"}`);
  }
  if (failedFiles > 0) parts.push(`${failedFiles} failed`);
  const cleanLine = `clean (${ordered.length} file${ordered.length === 1 ? "" : "s"})`;
  if (parts.length === 0) parts.push(cleanLine);
  else if (!dirty && !failed) parts.push(cleanLine);
  console.log(parts.join(", "));
  process.exit(dirty || failed ? 1 : 0);
}
