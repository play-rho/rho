/** The `rho check` arm: compile a file or project without emitting. */

import { dirname, join, resolve, sep } from "node:path";
import { dependencyUnitsFor } from "../embed.js";
import { entryPath, findManifest, loadManifest } from "../manifest.js";
import {
  compilerScopes,
  diagnosticsMode,
  diskResolverFor,
  importableImport,
  isProjectInput,
  isTestSource,
  printCheckCodeNotes,
  printCheckTally,
  printProjectDiagnostics,
  projectDiagnosticsJson,
  projectInput,
  readSource,
  resolverGuard,
  sameFile,
  singleFileScopes,
} from "./project.js";
import { refuseWasmInput, isWasmPath } from "./wasm.js";
import { USAGE_EXIT, checkProject, displayPath, loadCompiler, logStep, parseArgs, withManifestErrors } from "./shared.js";
import type { ProjectScope } from "@play-rho/compiler";
import type { CommandContext } from "./context.js";

export async function runCheck({ args, cmd }: CommandContext): Promise<void> {
  // This arm compiles (checkProject): the pipeline loads here, once, before any
  // of the arm's work.
  await loadCompiler();
  const { input, values } = parseArgs(
    "check",
    args.slice(1),
    ["--diagnostics"],
    "accepted flags: --diagnostics json",
    ["--diagnostics"],
    false,
    true,
  );
  const json = diagnosticsMode("check", values);
  // Project mode: no file named — check the manifest's entry with the
  // project's dependencies; a directory (or rho.toml) argument names the
  // project in place of the working directory. A file argument is checked
  // the way its project uses it (see the module-root shape below); a
  // compiled module is refused before the parser sees it.
  if (input !== "" && !isProjectInput(input) && isWasmPath(input)) refuseWasmInput(cmd, input);
  const manifest = projectInput(cmd, input);
  let checkPath: string;
  let scopes: ProjectScope[] | undefined;
  // What the compiler compiles: the file itself, or — for a file named
  // inside a project that is neither the entry nor a `*.test.rho` — a
  // synthetic root importing it. Such a file is a MODULE of that project,
  // and checking it through an import applies the compiler's own module
  // law (`pub` inert, no export-ABI rules) with no new rule: the root
  // lives in the file's directory under a stem no import can produce, so
  // the import resolves exactly as a sibling file's would.
  let root: { path: string; source: string };
  if (manifest !== undefined) {
    checkPath = displayPath(withManifestErrors(() => entryPath(manifest)));
    scopes = compilerScopes(manifest);
    root = { path: checkPath, source: readSource(checkPath) };
  } else {
    checkPath = input;
    // The read comes first, so a missing file reports the plain read error
    // whether or not a manifest sits above it.
    const source = readSource(input);
    root = { path: checkPath, source };
    const found = findManifest(dirname(resolve(input)));
    if (found !== null) {
      const fileManifest = withManifestErrors(() => loadManifest(found));
      const entry = withManifestErrors(() => entryPath(fileManifest));
      scopes = compilerScopes(fileManifest);
      const base = importableImport(input);
      if (!sameFile(resolve(input), entry) && !isTestSource(input) && base !== undefined) {
        root = {
          path: join(dirname(resolve(input)), ".rho-check.rho").split(sep).join("/"),
          source: `import "${base}";`,
        };
      }
    }
  }
  const checkScopes = scopes ?? singleFileScopes(checkPath);
  const checkStart = Date.now();
  const project = resolverGuard(() =>
    checkProject(root.source, {
      path: root.path,
      resolve: diskResolverFor(checkScopes),
      // A project-rooted check routes the manifest's dependencies; a
      // single-file check still gets the builtin `std` dependency.
      scopes: checkScopes,
      // The std/dependency unit names, for the forgotten-import diagnostic.
      dependencyUnits: dependencyUnitsFor(checkScopes),
    }),
  );
  logStep(`checked ${checkPath} in ${Date.now() - checkStart} ms`);
  if (project.diagnostics.length > 0) {
    printProjectDiagnostics(project.diagnostics, project.modules, checkPath);
  }
  if (!project.ok) {
    if (json === "json") {
      console.log(projectDiagnosticsJson(project.diagnostics, project.modules, checkPath));
    } else {
      // The machine mode keeps stdout pure; the pretty mode closes with the
      // per-code notes (the errors page each code is explained under) and
      // the per-file tally, so a big project's failure says where the work
      // is and every code says where its explanation lives.
      printCheckCodeNotes(project.diagnostics);
      printCheckTally(project.diagnostics, project.modules, displayPath(checkPath));
    }
    process.exit(1);
  }
  if (json !== "json" && project.diagnostics.length > 0) {
    // A passing check with warnings still names where each code is explained.
    printCheckCodeNotes(project.diagnostics);
  }
  console.log(`${displayPath(checkPath)}: ok`);
  process.exit(0);
}
