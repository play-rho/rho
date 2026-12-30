/**
 * The `rho package` arm — zip a compiled rho project into its publishable
 * archive: the optimized module, the manifest, and exactly the sources that
 * produced the module, under their paths relative to rho.toml, plus the
 * dependency manifests the load reached into, so the unpacked directory
 * rebuilds as it stands.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { CORE_BUILTINS_ENTRY, CORE_RAW_ENTRY } from "@play-rho/compiler/constants";
import { generateDeclarations } from "@play-rho/compiler/host";
import { createZip } from "../zip.js";
import { DependencyScope, loadDependencyScopes, packageArchivePath } from "../manifest.js";
import {
  BUILD_FLAG_FLAGS,
  COMPILE_VALUE_FLAGS,
  activeBuildBase,
  buildFlagOverrides,
  featuresFlagValue,
  resolveBuildOptions,
  wasmOptPass,
} from "./buildopts.js";
import { enclosingManifest, isProjectInput, manifestFromInput } from "./project.js";
import { USAGE_EXIT, displayPath, loadCompiler, parseArgs, withManifestErrors } from "./shared.js";
import { compileManifestEntry } from "../cli-impl.js";
import type { CommandContext } from "./context.js";

export async function runPackage({ args, cmd }: CommandContext): Promise<void> {
  // This arm compiles (compileManifestEntry): the pipeline loads here, once, before any
  // of the arm's work.
  await loadCompiler();
  const { input, flags, values } = parseArgs(
    "package",
    args.slice(1),
    ["--profile", "--features", ...BUILD_FLAG_FLAGS, ...COMPILE_VALUE_FLAGS],
    "accepted flags: --profile <name>, --features <a,b>, --opt <none|size|speed>, --initial-pages <N>, --max-pages <N>, --stack-budget <N>, --fixed-memory, --oom-hook",
    ["--profile", "--features", ...COMPILE_VALUE_FLAGS],
    false,
    true,
  );
  // The project: the enclosing one with no argument, or the project a
  // directory (or rho.toml) argument names. Any other argument is refused —
  // there is no single-file shape to package; the archive is the project's.
  if (input !== "" && !isProjectInput(input)) {
    console.error(
      `error: '${input}' is not a project directory or a rho.toml — 'rho package' zips a rho project (the enclosing one when no argument is given)`,
    );
    process.exit(USAGE_EXIT);
  }
  const manifest = input === "" ? enclosingManifest(cmd) : manifestFromInput(cmd, input);
  const base = activeBuildBase(manifest, values, flags, { name: "package" });
  const buildOpts = resolveBuildOptions(base, buildFlagOverrides(flags, values), manifest?.host.target);
  const project = compileManifestEntry(manifest, buildOpts, undefined, buildFlagOverrides(flags, values).opt, featuresFlagValue(values));
  // `[build] wasm-opt = true` ships the archive's module optimized, the
  // same pass `rho build` runs — the artifact-producing commands honor the
  // key; run and test are dev loops and build plain.
  const wasm = wasmOptPass(project.result.wasm!, {
    level: "2",
    explicit: false,
    manifestWasmOpt: base.wasmOpt,
  });

  // The archive: the compiled module, the manifest, and exactly the sources
  // that produced the module, under their paths relative to rho.toml.
  const entries = [
    { name: `${manifest.name}.wasm`, data: wasm },
    { name: "rho.toml", data: new Uint8Array(readFileSync(manifest.filePath)) },
  ];
  // dts = true (in [build], or in the selected profile): the declarations
  // travel with the module, generated fresh from the module just compiled —
  // never a stale file from target/.
  // A module with nothing to declare on either side of the boundary (no
  // pub fn exports, no recorded extern imports) contributes no entry; a
  // module that only imports still ships its (module-prefixed) imports
  // interface. The names derive from the manifest's `module-name`, else
  // the package name — the archive's own file naming.
  if (base.dts === true) {
    const generated = generateDeclarations(wasm, {
      moduleName: buildOpts.moduleName ?? manifest.name,
    });
    if (generated !== undefined && (generated.exports > 0 || generated.imports > 0)) {
      entries.push({
        name: `${manifest.name}.d.ts`,
        data: new Uint8Array(Buffer.from(generated.text, "utf8")),
      });
    }
  }
  const seen = new Set<string>(["rho.toml", `${manifest.name}.wasm`]);
  // The dependency scopes the loaded sources reached into ship their
  // rho.toml beside their sources, so the archive unpacks into a project
  // that rebuilds: a dependency's own table routes its own dependencies.
  // Unused dependency files are already excluded — reachability decides,
  // and only loaded modules are emitted.
  const walked = withManifestErrors(() => loadDependencyScopes(manifest));
  // Installed material stays out of the archive: whatever unpacks it
  // declares the same dependency in its own rho.toml and installs it, so
  // a copy of the units would be a second, competing spelling of the one
  // package. A path dependency lies strictly inside its declaring
  // project — authored source, and it ships normally.
  const underStd = (absolute: string): boolean => absolute.split(sep).join("/").includes("/node_modules/");
  const shippedManifests = new Set<string>();
  for (const module of project.modules) {
    // core.builtins and the core/raw intrinsic module ride the compiler
    // embedded — no file backs either, and the archive ships the
    // project's sources, not the toolchain's.
    if (module.path === CORE_BUILTINS_ENTRY || module.path === CORE_RAW_ENTRY) continue;
    const absolute = resolve(process.cwd(), module.path);
    if (underStd(absolute)) {
      continue;
    }
    let owner: DependencyScope | undefined;
    for (const scope of walked) {
      if (absolute === scope.dir || absolute.startsWith(scope.dir + sep)) {
        if (owner === undefined || scope.dir.length > owner.dir.length) owner = scope;
      }
    }
    const manifestPath = owner?.manifestPath;
    if (
      manifestPath !== undefined &&
      manifestPath !== null &&
      !shippedManifests.has(manifestPath)
    ) {
      shippedManifests.add(manifestPath);
      const archivePath = relative(manifest.dir, manifestPath).split(sep).join("/");
      if (!seen.has(archivePath)) {
        seen.add(archivePath);
        entries.push({ name: archivePath, data: new Uint8Array(readFileSync(manifestPath)) });
      }
    }
  }
  for (const module of project.modules) {
    // core.builtins and the core/raw intrinsic module ride the compiler
    // embedded — no file backs either, and the archive ships the
    // project's sources, not the toolchain's.
    if (module.path === CORE_BUILTINS_ENTRY || module.path === CORE_RAW_ENTRY) continue;
    const absolute = resolve(process.cwd(), module.path);
    if (underStd(absolute)) {
      continue;
    }
    const archivePath = relative(manifest.dir, absolute).split(sep).join("/");
    if (seen.has(archivePath)) continue;
    if (archivePath.startsWith("..")) {
      console.error(
        `error: '${displayPath(absolute)}' lies outside the project — sources must live under ${displayPath(manifest.dir)}`,
      );
      process.exit(1);
    }
    seen.add(archivePath);
    entries.push({ name: archivePath, data: new Uint8Array(Buffer.from(module.source, "utf8")) });
  }

  const zip = createZip(entries);
  const out = packageArchivePath(manifest);
  try {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, zip);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write '${displayPath(out)}': ${msg}`);
    process.exit(1);
  }
  console.log(`wrote ${displayPath(out)} (${entries.length} entries, ${zip.length} bytes)`);
  // The archive's own run law, one line where the artifact is announced:
  // the zip unpacks into a project the source commands take, and the
  // shipped module runs as it stands — no wasm path to manage anywhere.
  console.log(
    `unpack it anywhere and 'rho run' the project it becomes — or the shipped module as it stands: 'rho run ${manifest.name}.wasm'`,
  );
  process.exit(0);
}
