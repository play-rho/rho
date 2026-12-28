/**
 * The `rho doc` arm: the API page of a file or project module, the tree
 * page of a module directory, the builtin surface (`--builtins`) and the
 * per-unit capability rows (`--capabilities`). The doc generator module
 * (and the pipeline it pulls) loads only on this arm.
 */

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { docExampleBlocks, isRhoDocBlock } from "@play-rho/compiler/doc-text";
import type { CapabilitiesUnit } from "../doc.js";
import { entryPath, findManifest, loadManifest } from "../manifest.js";
import { isProjectInput, manifestFromInput, printDiagnostics, projectInput, readSource } from "./project.js";
import { refuseWasmInput, isWasmPath } from "./wasm.js";
import { USAGE_EXIT, displayPath, parseArgs, withManifestErrors } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runDoc({ args, cmd }: CommandContext): Promise<void> {
  const {
    generateApiDoc,
    generateBuiltinsDoc,
    inferUnitsCapabilities,
    moduleFiles,
    modulesUnder,
    moduleSummaryOf,
    moduleTreeSource,
    renderApiMarkdown,
    renderBuiltinsMarkdown,
    renderCapabilitiesMarkdown,
    renderModuleTreeMarkdown,
    stemOf,
    submodulesOf,
  } = await import("../doc.js");
  const { input, flags, values } = parseArgs(
    "doc",
    args.slice(1),
    ["--builtins", "--capabilities", "--out"],
    "accepted flags: --builtins, --capabilities, --out <file>",
    ["--out"],
    false,
    true,
  );
  const out = values.get("--out");
  /** The declared cfg vocabulary of the manifest at `path`, when one parses there. */
  const declaredFeaturesAt = (path: string): readonly string[] | undefined => {
    try {
      return loadManifest(path).features.map((feature) => feature.name);
    } catch {
      return undefined;
    }
  };
  let markdown: string;
  if (flags.has("--builtins") && flags.has("--capabilities")) {
    console.error("error: 'rho doc --builtins' and 'rho doc --capabilities' name different documents — spell one");
    process.exit(USAGE_EXIT);
  }
  if (flags.has("--builtins")) {
    // The builtin surface comes from the compiler's tables; a file argument
    // has nothing to say to it.
    if (input !== "") {
      console.error("error: 'rho doc --builtins' documents the builtin surface and takes no file");
      process.exit(USAGE_EXIT);
    }
    markdown = renderBuiltinsMarkdown(generateBuiltinsDoc());
  } else if (flags.has("--capabilities")) {
    // The capability list: one row per unit. A file argument names one
    // unit; a directory names every `.rho` stem directly under it; a
    // project (the enclosing one, or one a directory or rho.toml argument
    // names) names every stem under its `src/`. The gate is a clean
    // parse, exactly the API doc mode's law — the inference reads the
    // AST, never the checker.
    const units: CapabilitiesUnit[] = [];
    let listDir: string | undefined;
    let declaredFeatures: readonly string[] | undefined;
    // Input order: a directory (project or plain unit tree) lists its
    // stems; anything else is one file. A manifest project lists its
    // `src/`; a plain directory of units (the std tree, a library folder)
    // lists itself — the manifest walk is skipped for exactly that shape,
    // so `rho doc std --capabilities` needs no rho.toml anywhere above.
    const inputIsDir =
      input !== "" &&
      (() => {
        try {
          return statSync(input).isDirectory();
        } catch {
          return false;
        }
      })();
    if (inputIsDir && (basename(input) === "rho.toml" || existsSync(join(input, "rho.toml")))) {
      const manifest = manifestFromInput(cmd, input);
      declaredFeatures = manifest.features.map((feature) => feature.name);
      const src = join(manifest.dir, dirname(manifest.entry));
      // A program project lists its `src/`; a library package (rho.toml at
      // the package root, the sources beside it, no entry file) lists the
      // package root — the npm law's layout — so `--capabilities` answers
      // for the package's modules instead of refusing a missing `src/`.
      listDir = existsSync(src) ? src : manifest.dir;
    } else if (inputIsDir) {
      listDir = input;
    }
    if (listDir !== undefined && inputIsDir && existsSync(join(listDir, "mod.rho"))) {
      // A module directory is ONE module: one row named after it, its
      // capability set the maximal source reading — the union over its
      // whole tree (the entry, the siblings, the sub-modules), exactly
      // the capability page's composite walk.
      units.push({
        name: basename(listDir),
        source: moduleTreeSource(listDir),
        ...(declaredFeatures !== undefined ? { declaredFeatures } : {}),
      });
    } else if (listDir !== undefined) {
      // One row per MODULE, either shape: the file modules (the `.rho`
      // stems) and the directory modules (the `x/` folders holding an
      // entry, their set the union over their tree). A directory without
      // `mod.rho` is a plain folder of file modules — its files carry
      // their own rows under the path segments they live at.
      const mods = modulesUnder(listDir);
      if (mods.length === 0) {
        console.error(`error: no .rho units directly under '${displayPath(listDir)}'`);
        process.exit(USAGE_EXIT);
      }
      for (const mod of mods) {
        units.push({
          name: mod.name,
          source:
            existsSync(join(mod.path, "mod.rho"))
              ? moduleTreeSource(mod.path)
              : mod.files.map((f) => f.source).join("\n"),
          ...(declaredFeatures !== undefined ? { declaredFeatures } : {}),
        });
      }
    } else {
      if (input !== "" && !isProjectInput(input) && isWasmPath(input)) refuseWasmInput(cmd, input);
      units.push({ name: stemOf(input), source: readSource(input) });
    }
    const { rows, diagnostics } = inferUnitsCapabilities(units);
    if (diagnostics.length > 0) {
      printDiagnostics(units.map((u) => u.source).join("\n"), diagnostics, input);
      process.exit(1);
    }
    markdown = renderCapabilitiesMarkdown(rows);
  } else {
    // The documented module: the file as given, or the project's entry
    // module — the enclosing project, or the project a directory (or
    // rho.toml) argument names. The gate is a clean parse, not a type
    // check: a doc reference describes a file's declared surface, and a
    // library file is documented exactly as it stands — even while it is
    // root-incompatible (std units carry `pub struct` and rich results,
    // which only a root module's export boundary would reject).
    if (input !== "" && !isProjectInput(input) && isWasmPath(input)) refuseWasmInput(cmd, input);
    // A directory argument documents the module tree: a directory holding
    // `mod.rho` is one module page (the module doc, the items grouped by
    // file, the sub-modules with a one-line summary each); a manifest
    // project — rho.toml at or above the directory — stays the entry
    // walk's, exactly the pre-tree law (`rho doc examples/app` names the
    // project's entry module, and a manifest-less directory is refused
    // naming the directory); a directory that is neither is a
    // package-like folder, and the page lists the modules it holds — the
    // package level of package → module → sub-module.
    const inputIsDir2 =
      input !== "" &&
      (() => {
        try {
          return statSync(input).isDirectory();
        } catch {
          return false;
        }
      })();
    const dirModuleFiles = inputIsDir2 ? moduleFiles(input) : undefined;
    // A manifest makes the directory a project — unless the manifest is a
    // library package's (the npm law's layout: rho.toml at the package
    // root, the sources beside it, no entry file), which documents as the
    // package tree the same way the capability page lists it.
    const dirManifest =
      inputIsDir2 && dirModuleFiles === undefined
        ? findManifest(resolve(process.cwd(), input))
        : null;
    const dirIsProject =
      dirManifest !== null &&
      existsSync(join(dirname(dirManifest), manifestFromInput(cmd, input).entry));
    if (inputIsDir2 && dirModuleFiles !== undefined) {
      const files = dirModuleFiles;
      const declaredFeatures = declaredFeaturesAt(
        findManifest(resolve(process.cwd(), input)) ?? "",
      );
      const module = generateApiDoc("", {
        name: basename(input),
        path: input,
        files,
        ...(declaredFeatures !== undefined ? { declaredFeatures } : {}),
      });
      module.submodules = submodulesOf(input);
      if (module.diagnostics.length > 0) {
        for (const file of files) {
          const perFile = generateApiDoc(file.source, {
            name: basename(input),
            ...(declaredFeatures !== undefined ? { declaredFeatures } : {}),
          });
          if (perFile.diagnostics.length > 0) {
            printDiagnostics(file.source, perFile.diagnostics, displayPath(file.path));
          }
        }
        process.exit(1);
      }
      console.error(`doc: ${module.functions.length} pub fns over ${files.length} files`);
      markdown = renderApiMarkdown(module);
    } else if (inputIsDir2 && !dirIsProject && modulesUnder(input).length > 0) {
      const mods = modulesUnder(input);
      const declaredFeatures = declaredFeaturesAt(join(input, "rho.toml"));
      // The tree page's gate is the same clean parse the module page and
      // the capability list apply: every unit the walk read must parse,
      // and a refusal names the file at its own position — never a half
      // page whose bullet falls back to the module's name for the summary
      // a real parse would have given.
      for (const mod of mods) {
        for (const file of mod.files) {
          const parsed = generateApiDoc(file.source, {
            name: mod.name,
            ...(declaredFeatures !== undefined ? { declaredFeatures } : {}),
          });
          if (parsed.diagnostics.length > 0) {
            printDiagnostics(file.source, parsed.diagnostics, displayPath(file.path));
            process.exit(1);
          }
        }
      }
      markdown = renderModuleTreeMarkdown(
        basename(input),
        mods.map((mod) => ({
          name: mod.name,
          path: mod.path,
          summary: moduleSummaryOf(mod.files[0]!.source) ?? mod.name,
        })),
      );
    } else {
    const manifest = projectInput(cmd, input);
    let source: string;
    let docPath: string;
    let name: string;
    if (manifest !== undefined) {
      docPath = displayPath(withManifestErrors(() => entryPath(manifest)));
      name = manifest.name;
      source = readSource(docPath);
    } else {
      docPath = input;
      name = stemOf(input);
      source = readSource(input);
    }
    const declaredFeatures =
      manifest !== undefined ? manifest.features.map((feature) => feature.name) : undefined;
    const module = generateApiDoc(source, {
      path: docPath,
      name,
      ...(declaredFeatures !== undefined ? { declaredFeatures } : {}),
    });
    if (module.diagnostics.length > 0) {
      printDiagnostics(source, module.diagnostics, docPath);
      process.exit(1);
    }
    // The coverage metric: how many of the module's pub fns carry a
    // fenced rho example in their own doc run. A report on stderr — the
    // markdown on stdout stays byte-exact — and never a diagnostic: the
    // diagnostics live in `rho lint`.
    const total = module.functions.length;
    const withExample = module.functions.filter(
      (fn) => fn.doc !== undefined && docExampleBlocks(fn.doc).some((block) => isRhoDocBlock(block)),
    ).length;
    const pct = total === 0 ? 100 : Math.round((withExample / total) * 100);
    console.error(`doc: ${withExample}/${total} pub fns with an example (${pct}%)`);
    markdown = renderApiMarkdown(module);
    }
  }
  if (out !== undefined) {
    try {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, markdown, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write '${displayPath(out)}': ${msg}`);
      process.exit(1);
    }
    console.log(`wrote ${displayPath(out)} (${Buffer.byteLength(markdown, "utf8")} bytes)`);
  } else {
    // Byte-exact stdout: the markdown is the payload, already newline-ended.
    process.stdout.write(markdown);
  }
  process.exit(0);
}
