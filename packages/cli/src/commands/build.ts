/** The `rho build` arm: one file or a project compiled to its module —
 * the plain artifact, the `--lib` package set, the component pair, the web
 * glue, the declarations, the source map, the build report and its
 * compare. The compile cache answers when the build carries nothing the
 * cache cannot hold. The compile and artifact machineries stay with
 * cli.ts's shared wiring; this arm owns the invocation and the output
 * channels.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { EmitOptions, EmitReport, ProjectCompileResult, ProjectScope } from "@play-rho/compiler";
import { CORE_BUILTINS_ENTRY, CORE_RAW_ENTRY, DYNAMIC_POOL_BASE } from "@play-rho/compiler/constants";
import { generateWit } from "@play-rho/compiler/host";
import { ComponentError, buildComponentFromDir, componentIdentity, embedComponent, resolveWasmToolsBinary } from "../component.js";
import { lineStartsOf, manifestTextOf } from "../embed.js";
import { rhoCacheLookup, rhoCachedProjectCompile } from "../cache.js";
import { buildArtifactPath, entryPath, findManifest, loadManifest } from "../manifest.js";
import type { WebConfig } from "../manifest.js";
import { dependencyUnitsFor } from "../embed.js";
import { renderBuildReport, renderComparison, renderWhyReport, moduleUnitOf } from "../report.js";
import { wasmOptLevel } from "../wasmopt.js";
import {
  BUILD_FLAG_FLAGS,
  COMPILE_VALUE_FLAGS,
  activeBuildBase,
  buildFlagOverrides,
  enabledUnitFeatures,
  featuresFlagValue,
  inlineMaxBytesFlagValue,
  resolveBuildOptions,
  wasmOptPass,
} from "./buildopts.js";
import {
  compilerScopes,
  diagnosticsMode,
  diskResolverFor,
  printProjectDiagnostics,
  projectDiagnosticsJson,
  projectInput,
  readSource,
  resolverGuard,
  singleFileScopes,
  unitsToModules,
} from "./project.js";
import { isProjectInput } from "./project.js";
import { refuseWasmInput, isWasmPath } from "./wasm.js";
import {
  USAGE_EXIT,
  compileProject,
  displayPath,
  loadCompiler,
  logStep,
  parseArgs,
  withComponentErrors,
  withManifestErrors,
  withWasmOptErrors,
} from "./shared.js";
import {
  buildSeparateDependency,
  compileManifestEntry,
  mapToGlueTable,
  nextDynamicPage,
  printVectorizeReport,
  resolveBinaryDeps,
  writeBuildDeclarations,
  writeLibPackage,
  writeLinkedArtifacts,
  writeWebGlue,
} from "../cli-impl.js";
import type { CommandContext } from "./context.js";

/**
 * The built module's engine validation, once per module artifact this arm
 * writes: one engine compile of the final bytes before anything lands. The
 * frame-budget class — the one size cliff a source spelling used to die of
 * at instantiate (`local count too large`) — now refuses at compile time
 * under named rho diagnostics (E0219 the fixed array's width law, E0400 the
 * function frame budget), but the engines bound other shapes no rho budget
 * names, and this gate stays the catch-all over them: a module past an
 * engine limit the compiler imposes no budget for compiles green and no
 * engine can load it; without this check `rho build` exited 0 shipping
 * exactly that. The refusal is `rho build`'s voice over the same death —
 * the engine's own complaint named under the artifact's path, exit 1,
 * nothing written. The `--lib` package set and the link build already gate
 * through their own engine parse of the module (a named error on the same
 * class), so only the plain/component convergence point reaches here.
 */
function validateBuiltModule(output: string, wasm: Uint8Array<ArrayBufferLike>): void {
  try {
    // The view is the module's exact bytes; the engine API's BufferSource
    // narrowing (no SharedArrayBuffer) is spelled through the view cast,
    // not through `.buffer`, so a non-zero byteOffset stays honest.
    new WebAssembly.Module(wasm as unknown as Uint8Array<ArrayBuffer>);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `error: built module '${displayPath(output)}' fails the WebAssembly engine's own validation: ${msg}` +
        ` — nothing written: no engine can load the module the compiler emitted (the named compile-time budgets cover the frame-budget class; any other engine limit answers here)`,
    );
    process.exit(1);
  }
}

export async function runBuild({ args, cmd }: CommandContext): Promise<void> {
  // This arm compiles (compileProject): the pipeline loads here, once, before any
  // of the arm's work. The artifact naming reads doc.js's stem helper; the
  // module rides the same load.
  await loadCompiler();
  const { stemOf } = await import("../doc.js");
  // `--out` is the --lib build's output DIRECTORY, and exists only beside
  // `--lib`: without it the flag is unknown, exactly as it always was (a
  // bare `--out` once silently wrote out.wasm — the parse must keep
  // refusing that spelling).
  const libMode = args.includes("--lib");
  // The shared flavor and the both-flavors spelling, each meaningful only
  // beside `--lib`: without it the flags are unknown, the same refusal the
  // bare `--out` keeps. `--shared` writes the auto-core package; `--both`
  // writes that AND the explicit-core package in one artifact set.
  const sharedMode = args.includes("--shared");
  const bothMode = args.includes("--both");
  if (!libMode && (sharedMode || bothMode)) {
    console.error(
      `error: ${sharedMode ? "--shared" : "--both"} is a library-packaging flag and needs --lib — 'rho build --lib --${sharedMode ? "shared" : "both"} --out <dir>'`,
    );
    process.exit(USAGE_EXIT);
  }
  if (sharedMode && bothMode) {
    console.error(
      "error: --shared and --both name the artifact set's flavors — --shared writes the auto-core package, --both writes that and the explicit-core loader beside it; pass one",
    );
    process.exit(USAGE_EXIT);
  }
  // `--report` spelled bare means stdout: `--report[=file]` is a value
  // flag whose value defaults to the `-` sentinel, so the bare spelling
  // is rewritten before the parser sees it and never eats the next
  // argument as its value. `--wasm-opt` spelled bare means the default
  // level the same way: rewritten to an empty value, which the level
  // validator maps to -O2.
  const buildArgv = args
    .slice(1)
    .map((a) =>
      a === "--report"
        ? "--report=-"
        : a === "--wasm-opt"
          ? "--wasm-opt="
          : a === "--sourcemap"
            ? "--sourcemap=external"
            : a,
    );
  const allowed = [
    "-o",
    "--diagnostics",
    "--dts",
    "--web",
    "--component",
    "--report",
    "--compare",
    "--profile",
    "--debug",
    "--wasm-opt",
    "--sourcemap",
    "--vectorize-report",
    "--set",
    "--build-id",
    "--features",
    "--inline-max-bytes",
    ...(libMode ? ["--lib", "--out", "--names", "--shared", "--both"] : []),
    ...BUILD_FLAG_FLAGS,
    ...COMPILE_VALUE_FLAGS,
  ];
  const { input, flags, values, multiValues } = parseArgs(
    "build",
    buildArgv,
    allowed,
    `accepted flags: -o <out.wasm>, --diagnostics json, --dts, --web, --component${libMode ? ", --lib, --out <dir>, --shared, --both" : ""}, --report[=file], --compare <file>, --profile <name>, --debug, --wasm-opt[=1|2|3], --sourcemap[=embedded|external], --vectorize-report, --set NAME=value, --build-id <none|content|hash|string>, --features <a,b>, --inline-max-bytes <N>, --opt <none|size|speed>, --initial-pages <N>, --max-pages <N>, --stack-budget <N>, --fixed-memory, --oom-hook`,
    [
      "-o",
      "--diagnostics",
      ...(libMode ? ["--out"] : []),
      "--report",
      "--compare",
      "--profile",
      "--wasm-opt",
      "--sourcemap",
      "--set",
      "--build-id",
      "--features",
      "--inline-max-bytes",
      ...COMPILE_VALUE_FLAGS,
    ],
    false,
    true,
    ["--set"],
  );
  const json = diagnosticsMode("build", values);
  const overrides = buildFlagOverrides(flags, values, multiValues);
  // The component face: the flag's composition walls refuse up front (the
  // artifact set is the component pair — no glue, no declarations, no map
  // beside it, and the dynamic-core library shape imports rho.core, which
  // this item's self-contained world cannot spell), and the WIT identity
  // resolves once the manifest is known (the core export names carry the
  // package id, so the compile itself needs it).
  const componentMode = flags.has("--component");
  let identity: ReturnType<typeof componentIdentity> | undefined;
  // The tail's component step fires when either spelling raised the face
  // (the flag, or the active build configuration's key).
  let componentBuild = false;
  // The component pair's walls, spelled once: the flag's own walls here,
  // and the manifest-aware ones in each path (where the active build
  // configuration is known) — the manifest's `[build] component = true`
  // raises the same walls as the flag.
  const componentWalls = (extra: (string | undefined)[]): void => {
    const walls = [
      libMode ? "--lib" : undefined,
      flags.has("--web") ? "--web" : undefined,
      flags.has("--dts") ? "--dts" : undefined,
      values.has("--sourcemap") ? "--sourcemap" : undefined,
      ...extra,
    ].filter((flag) => flag !== undefined);
    if (walls.length > 0) {
      console.error(
        `error: the component face writes the component pair (<out>.wasm, <out>.wit); ${walls.join(", ")} cannot combine with it`,
      );
      process.exit(USAGE_EXIT);
    }
  };
  if (componentMode) componentWalls([]);
  // The `--features` spellings, validated against the manifest's
  // `[features]` table when the manifest is in hand (project and
  // file-under-a-manifest mode alike); the file mode with no manifest
  // above refuses a spelled name at its compile arm.
  const featureOverride = featuresFlagValue(values);
  // The offline optimizer: the flag's level is validated up front, exactly
  // like the other flag validators — a bad spelling fails before the
  // compile. The manifest spelling (`[build] wasm-opt = true`) runs the
  // same default level; the manifest has no spelling for the level.
  const wasmOptExplicit = values.has("--wasm-opt");
  const wasmOptLevelValue: "1" | "2" | "3" = wasmOptExplicit
    ? withWasmOptErrors(() => wasmOptLevel(values.get("--wasm-opt")))
    : "2";
  const reportValue = values.get("--report");
  const comparePath = values.get("--compare");
  // The comparison reads a previous report's text, which only exists when
  // this build is reporting in the first place.
  if (comparePath !== undefined && reportValue === undefined) {
    console.error("error: --compare reads a previous --report — pass --report[=file] beside it");
    process.exit(USAGE_EXIT);
  }
  // --lib is the library-packaging shape: an artifact SET in a directory,
  // never a single output file, so the single-output flags contradict it
  // outright instead of being half-honored.
  if (libMode) {
    const clashes = [
      values.has("-o") ? "-o" : undefined,
      flags.has("--web") ? "--web" : undefined,
      flags.has("--dts") ? "--dts" : undefined,
      reportValue !== undefined ? "--report" : undefined,
      comparePath !== undefined ? "--compare" : undefined,
    ].filter((flag) => flag !== undefined);
    if (clashes.length > 0) {
      console.error(
        `error: --lib writes an artifact set into --out <dir>; ${clashes.join(", ")} cannot combine with it`,
      );
      process.exit(USAGE_EXIT);
    }
  }
  // Project mode: no file named — compile the manifest's entry into the
  // project's target directory; a directory (or rho.toml) argument names
  // the project in place of the working directory. `-o` still names the
  // output explicitly. A .rho file argument stays single-file; a compiled
  // module is refused before the parser sees it.
  if (input !== "" && !isProjectInput(input) && isWasmPath(input)) refuseWasmInput(cmd, input);
  const manifest = projectInput(cmd, input);
  let wasm: Uint8Array<ArrayBufferLike>;
  let output: string;
  // The resolved build options, kept for the module name the generated
  // declarations' header may carry.
  let buildOpts: EmitOptions;
  // The build report sink: the compiler fills it during emission when
  // --report asked for one. The source label and unit paths come off the
  // compiled project below.
  const reportSink: { report?: EmitReport } = {};
  let compiled: ProjectCompileResult | undefined;
  // Declarations are wanted when the flag says so or the manifest's
  // [build] section opted in — either one is enough; there is no --no-dts.
  let wantDts: boolean;
  // The manifest's [web] section, a project setting: the per-export view
  // and char configuration the --web glue applies. A single-file build has
  // no manifest to read it from and keeps the boundary's defaults.
  let webConfig: WebConfig | undefined;
  // The library package's name and output directory (--lib only): the
  // manifest's package name, or the file's stem, and --out's directory.
  let libName = "";
  let libOut = "";
  let libModuleName: string | undefined;
  // The single-file lib build's shape and report facts (the dynamic
  // loader's heap constant and abi.json's core version pair), captured by
  // the build's onReport sink.
  let singleFileLibReport: {
    flavors: readonly ("explicit" | "shared")[];
    report: { coreVersion?: { major: number; minor: number }; heapStart?: number };
  } | undefined;
  if (manifest !== undefined) {
    // The active build configuration: [build], with the mode-mapped
    // profile's keys over it (build defaults to release) or the selected
    // profile's (--profile). Flags still override either layer below.
    const base = activeBuildBase(manifest, values, flags, { name: "build" });
    buildOpts = resolveBuildOptions(base, overrides, manifest?.host.target);
    // The manifest's `[build] component = true` (the selected profile's
    // keys over [build] carried it) raises the same face as the flag.
    const componentWanted = componentMode || base.component === true;
    if (componentWanted) {
      componentWalls([
        flags.has("--dts") || base.dts === true ? (flags.has("--dts") ? "--dts" : "[build] dts") : undefined,
      ]);
      identity = withComponentErrors(() =>
        componentIdentity({
          name: manifest.name,
          version: manifest.version,
          ...(manifest.namespace !== undefined ? { namespace: manifest.namespace } : {}),
        }),
      );
      buildOpts = {
        ...buildOpts,
        component: true,
        componentPackageId: identity.packageId,
        componentInterface: identity.interfaceName,
        // The command door: a program's main lifts as the world's `run`
        // (zero status Ok, nonzero Err); a library has no main and the
        // door's absence is the name's.
        componentMainName: "run",
      };
      componentBuild = true;
    }
    // The output spelling, decided BEFORE the compile: the source map's
    // section URL is baked into the module (the map file's name beside
    // the artifact), and the artifact pair's identity must not depend on
    // when the compile ran. The basename (never the absolute path) rides
    // the compile — the cache key stays machine-independent.
    output = values.has("-o") ? values.get("-o")! : buildArtifactPath(manifest);
    if (buildOpts.sourcemap !== undefined) {
      // The source map and the offline optimizer cannot compose: wasm-opt
      // rewrites the code section and every byte offset the map names, so
      // a map built at emission would describe a module that does not
      // exist. The refusal names both fixes, exactly like the other
      // composition walls.
      if (wasmOptExplicit || base.wasmOpt === true) {
        console.error("error: --sourcemap composes with the plain emission only — the offline wasm-opt pass rewrites the code section and every offset the map names; drop --sourcemap, or drop --wasm-opt");
        process.exit(USAGE_EXIT);
      }
      buildOpts = { ...buildOpts, sourcemapUrl: `${basename(output)}.map` };
    }
    if (reportValue !== undefined) {
      buildOpts = { ...buildOpts, onReport: (r) => { reportSink.report = r; } };
    }
    // The link dependencies (a `[dependencies]` entry shipping `*.wasm`):
    // the app compiles in the dynamic shape — its heap values are
    // meaningless outside the core instance's shared linear memory — with
    // its own static pool relocated one page above the dependency's
    // window. The link manifest's app.heapStart rides the build's report.
    const binaryDeps = resolveBinaryDeps(manifest);
    // The `[link] separate` list: the named source dependencies build as
    // their own modules (the lib shape) and join the link — the
    // application build's separate shape, one module per shared memory
    // like every other linked dependency. The window walk: the shipped
    // binary windows are fixed, and each separately built dependency
    // takes the next free 64 KiB page above them — every linked module's
    // static pool in its own window, so several entry modules instantiate
    // against ONE core instance without their literals colliding.
    if (manifest.linkSeparate.length > 0) {
      const stagingDir = join(manifest.dir, "target", manifest.name, "separate");
      let nextWindow = DYNAMIC_POOL_BASE;
      for (const dep of binaryDeps) nextWindow = Math.max(nextWindow, nextDynamicPage(dep.heapStart));
      for (const name of manifest.linkSeparate) {
        const dep = buildSeparateDependency(manifest, stagingDir, name, nextWindow);
        binaryDeps.push(dep);
        nextWindow = nextDynamicPage(dep.heapStart);
      }
    }
    const linkReport: { heapStart?: number } = {};
    if (binaryDeps.length > 0) {
      const priorReport = buildOpts.onReport;
      const depTop = Math.max(...binaryDeps.map((d) => d.heapStart));
      buildOpts = {
        ...buildOpts,
        dynamicCore: true,
        poolBase: nextDynamicPage(depTop),
        onReport: (r) => {
          priorReport?.(r);
          linkReport.heapStart = r.heapStart;
        },
      };
    }
    if (libMode) {
      // The default standalone shape: the ordinary static library build
      // (the reachability roots are the pub exports; no rho.core import),
      // and — the release artifact law — strips the name section unless
      // --names keeps it. `--shared` (and `--both`, the shared flavor with
      // the explicit one beside it) keeps the dynamic-core shape: the
      // module imports the shared core surface at the dynamic base, and
      // the build report feeds the artifact set itself (the loader's heap
      // constant, abi.json's core version pair), not only --report.
      const libFlavors: readonly ("explicit" | "shared")[] = bothMode
        ? ["explicit", "shared"]
        : sharedMode
          ? ["shared"]
          : [];
      const libReport: { coreVersion?: { major: number; minor: number }; heapStart?: number } = {};
      buildOpts = {
        ...buildOpts,
        library: true,
        ...(libFlavors.length > 0 ? { dynamicCore: true, poolBase: DYNAMIC_POOL_BASE } : {}),
        ...(manifest.libInstantiate.length > 0 ? { libInstantiate: manifest.libInstantiate } : {}),
        names: flags.has("--names"),
        ...(libFlavors.length > 0
          ? { onReport: (r: EmitReport) => { libReport.coreVersion = r.coreVersion; libReport.heapStart = r.heapStart; } }
          : {}),
      };
      if (buildOpts.sourcemap === "external") {
        // The section's URL names the SHIPPED asset: `<name>.wasm.map`
        // beside `<name>.wasm` in the package's output directory, whatever
        // `-o` spelled (lib mode's artifacts are the package set, not the
        // bare module path).
        buildOpts = { ...buildOpts, sourcemapUrl: `${manifest.name}.wasm.map` };
      }
      const project = compileManifestEntry(manifest, buildOpts, json, overrides.opt, featureOverride);
      wasm = project.result.wasm!;
      wasm = wasmOptPass(wasm, {
        level: wasmOptLevelValue,
        explicit: wasmOptExplicit,
        manifestWasmOpt: base.wasmOpt,
      });
      libName = manifest.name;
      libModuleName = buildOpts.moduleName ?? manifest.name;
      libOut = values.get("--out") ?? "dist";
      writeLibPackage(
        wasm,
        libOut,
        libName,
        libModuleName,
        manifest.web,
        {
          version: manifest.version,
          ...(manifest.description !== undefined ? { description: manifest.description } : {}),
          ...(manifest.license !== undefined ? { license: manifest.license } : {}),
        },
        libFlavors.length > 0 ? libFlavors : "standalone",
        libFlavors.length > 0
          ? { coreVersion: libReport.coreVersion!, heapStart: libReport.heapStart! }
          : undefined,
        // The external map ships as `<name>.wasm.map` — the name the
        // module's section spells (the wall above bakes it from the
        // artifact's basename; `-o` beside `--lib` re-targets it at the
        // shipped wasm's own name).
        buildOpts.sourcemap === "external" ? project.result.sourceMap : undefined,
      );
      if (buildOpts.vectorizeReport === true) printVectorizeReport(project.result.vectorizeReport);
      process.exit(0);
    }
    if (reportValue !== undefined || comparePath !== undefined || binaryDeps.length > 0 || buildOpts.vectorizeReport === true) {
      // A reporting build compares emission facts the cache does not
      // carry — it always compiles. A link build reads the dependency's
      // current bytes (the link verification wants the dependency's
      // current artifact, not
      // a cached compile's), so it always compiles too. The vectorize
      // report rides the fresh compile the same way (the remarks are the
      // compile's own product; the cache holds bytes).
      compiled = compileManifestEntry(manifest, buildOpts, json, overrides.opt, featureOverride);
    } else {
      // The shared compile cache: identity inputs (source, manifest,
      // resolved build) hash into the key, the recorded import closure
      // re-hashes on every lookup; a hit answers the same bytes the
      // compile would have, from .rho-cache/ beside the manifest.
      const entryAbs = resolve(manifest.dir, manifest.entry);
      // Lookup first: a hit answers the stored bytes without the compile
      // pipeline ever loading; a miss loads it, then records the compile
      // under the same key law as before.
      const cacheOptions = {
        file: entryAbs,
        // The entry is read through its display spelling — the same words
        // the compile arm's own refusal uses when the file is missing
        // (`'src/gone.rho' does not exist`, relative to the caller).
        source: readSource(displayPath(withManifestErrors(() => entryPath(manifest)))),
        manifestPath: manifest.filePath,
        manifestText: manifestTextOf(manifest.filePath),
        mode: "build",
        // The module identity the compile records (the trap source name)
        // and the optimization level: both change the emitted bytes and
        // both must move the key (the entry spelling rides the manifest's
        // hash too, but the key spells what the compile reads).
        modulePath: manifest.entry,
        opt: overrides.opt,
        build: buildOpts,
        ...(enabledUnitFeatures(manifest, featureOverride) !== undefined
          ? { features: enabledUnitFeatures(manifest, featureOverride)!.enabled }
          : {}),
      };
      let outcome = rhoCacheLookup(cacheOptions);
      if (outcome === null) {
        await loadCompiler();
        outcome = rhoCachedProjectCompile({
          ...cacheOptions,
          compile: () => {
            const project = compileManifestEntry(manifest, buildOpts, json, overrides.opt, featureOverride);
            return {
              ok: true,
              wasm: project.result.wasm,
              modules: project.modules,
              ...(project.result.sourceMap !== undefined ? { sourceMap: project.result.sourceMap } : {}),
            };
          },
        });
      }
      if (!outcome.ok) {
        // compileManifestEntry exits on every failure itself; the cache's
        // ok:false spelling is unreachable here, spelled for the type.
        console.error("error: the project build answered no module");
        process.exit(1);
      }
      compiled = {
        result: {
          ok: true,
          wasm: outcome.wasm,
          diagnostics: [],
          ...(outcome.sourceMap !== undefined ? { sourceMap: outcome.sourceMap } : {}),
        },
        composite: "",
        modules: unitsToModules(outcome.units),
      };
    }
    wasm = compiled.result.wasm!;
    wasm = wasmOptPass(wasm, {
      level: wasmOptLevelValue,
      explicit: wasmOptExplicit,
      manifestWasmOpt: base.wasmOpt,
    });
    output = values.has("-o") ? values.get("-o")! : buildArtifactPath(manifest);
    if (binaryDeps.length > 0) {
      if (linkReport.heapStart === undefined) {
        console.error("error: the link build's report answered no heap start — the link manifest cannot be written");
        process.exit(1);
      }
      writeLinkedArtifacts(output, wasm, binaryDeps, linkReport.heapStart);
    }
    // Declarations are wanted when the flag says so or the active build
    // configuration ([build], with the selected profile's keys over it)
    // opted in — either one is enough; there is no --no-dts.
    wantDts = flags.has("--dts") || base.dts === true;
    webConfig = manifest.web;
  } else {
    output = values.get("-o") ?? "out.wasm";
    if (overrides.sourcemap !== undefined) {
      // The same composition wall as the manifest path: the offline
      // optimizer rewrites the offsets the map names.
      if (wasmOptExplicit) {
        console.error("error: --sourcemap composes with the plain emission only — the offline wasm-opt pass rewrites the code section and every offset the map names; drop --sourcemap, or drop --wasm-opt");
        process.exit(USAGE_EXIT);
      }
    }
    const source = readSource(input);
    // A single-file build honors the manifest found walking up from the
    // file (the file-mode law): its [build], with the mode-mapped
    // profile over it, shapes the compile, and the decision line says so.
    // Without one the file builds alone, silently, and --profile stays
    // a manifest-concept error.
    const fileManifestPath = findManifest(dirname(resolve(process.cwd(), input)));
    const fileManifest = fileManifestPath !== null ? withManifestErrors(() => loadManifest(fileManifestPath)) : undefined;
    let buildScopes: ProjectScope[];
    // The file's manifest's `wasm-opt` key, when one sits above the file:
    // the pass reads it the same way the project build does. The
    // component key rides the same shape.
    let fileManifestWasmOpt: boolean | undefined;
    let fileComponentWanted = componentMode;
    // The file's manifest's `[features]` selection, the same law the
    // project build applies (`--features` spells the additions; a spelled
    // name with no manifest above is a usage refusal — there is no table
    // to declare it).
    let fileUnitFeatures: { declared: string[]; enabled: string[] } | undefined;
    if (fileManifest !== undefined) {
      const base = activeBuildBase(fileManifest, values, flags, { name: "build", fileMode: resolve(process.cwd(), input) });
      buildOpts = resolveBuildOptions(base, overrides, fileManifest?.host.target);
      fileManifestWasmOpt = base.wasmOpt;
      if (base.component === true) fileComponentWanted = true;
      buildScopes = compilerScopes(fileManifest);
      fileUnitFeatures = enabledUnitFeatures(fileManifest, featureOverride);
    } else {
      if (featureOverride !== undefined) {
        console.error("error: --features needs a rho.toml above the file — a [features] table declares the names, and no manifest sits above this one");
        process.exit(USAGE_EXIT);
      }
      // A single-file build with no manifest: --profile is a manifest
      // concept and says so, exactly like the other manifest-only settings.
      buildOpts = resolveBuildOptions(activeBuildBase(undefined, values, flags, { name: "build" }), overrides);
      buildScopes = singleFileScopes(resolve(process.cwd(), input).split(sep).join("/"));
    }
    // The file's identity when the face is on: the stem is the package
    // name, the version defaults (`0.1.0`), and a manifest above the file
    // donates its namespace the same way it donates its build keys.
    if (fileComponentWanted) {
      componentWalls([]);
      identity = withComponentErrors(() =>
        componentIdentity({
          name: stemOf(input),
          version: "0.1.0",
          ...(fileManifest?.namespace !== undefined ? { namespace: fileManifest.namespace } : {}),
        }),
      );
      buildOpts = {
        ...buildOpts,
        component: true,
        componentPackageId: identity.packageId,
        componentInterface: identity.interfaceName,
        componentMainName: "run",
      };
      componentBuild = true;
    }
    if (buildOpts.sourcemap !== undefined) {
      // The same composition wall as the project path: the offline
      // optimizer rewrites the offsets the map names — the flag and the
      // manifest above the file refuse alike.
      if (wasmOptExplicit || fileManifestWasmOpt === true) {
        console.error("error: --sourcemap composes with the plain emission only — the offline wasm-opt pass rewrites the code section and every offset the map names; drop --sourcemap, or drop --wasm-opt");
        process.exit(USAGE_EXIT);
      }
      buildOpts = { ...buildOpts, sourcemapUrl: `${basename(output)}.map` };
    }
    if (reportValue !== undefined) {
      buildOpts = { ...buildOpts, onReport: (r) => { reportSink.report = r; } };
    }
    if (libMode) {
      // The same shapes as the project arm: the default standalone static
      // library, `--shared`/`--both` the dynamic-core build whose report
      // feeds the artifact set. A file under a manifest takes that
      // manifest's [package] metadata; a bare file spells the toolchain's
      // own default version.
      const libFlavors: readonly ("explicit" | "shared")[] = bothMode
        ? ["explicit", "shared"]
        : sharedMode
          ? ["shared"]
          : [];
      const libReport: { coreVersion?: { major: number; minor: number }; heapStart?: number } = {};
      buildOpts = {
        ...buildOpts,
        library: true,
        ...(libFlavors.length > 0 ? { dynamicCore: true, poolBase: DYNAMIC_POOL_BASE } : {}),
        ...(fileManifest !== undefined && fileManifest.libInstantiate.length > 0
          ? { libInstantiate: fileManifest.libInstantiate }
          : {}),
        names: flags.has("--names"),
        ...(libFlavors.length > 0
          ? { onReport: (r: EmitReport) => { libReport.coreVersion = r.coreVersion; libReport.heapStart = r.heapStart; } }
          : {}),
      };
      libName = stemOf(input);
      libModuleName = buildOpts.moduleName;
      libOut = values.get("--out") ?? "dist";
      if (buildOpts.sourcemap === "external") {
        // The section's URL names the SHIPPED asset: `<name>.wasm.map`
        // beside `<name>.wasm` in the package's output directory.
        buildOpts = { ...buildOpts, sourcemapUrl: `${libName}.wasm.map` };
      }
      singleFileLibReport = { flavors: libFlavors, report: libReport };
    }
    const runStandalone = (): ProjectCompileResult =>
      resolverGuard(() =>
        compileProject(source, {
          path: input,
          // The `"paths"` map spelling's base: the package root when a
          // manifest sits above the file, the file's own directory
          // otherwise (the compiler's default).
          ...(buildOpts.sourcemapSources === "paths" && fileManifest !== undefined
            ? { sourcemapSourcesRoot: fileManifest.dir.split(sep).join("/") }
            : {}),
          resolve: diskResolverFor(buildScopes),
          // File mode honors the manifest's `[host]` table the same way:
          // the wasi setting gates the module's WASI needs at their sites.
          build:
            fileManifest?.host.wasi !== undefined
              ? { ...buildOpts, host: fileManifest.host }
              : buildOpts,
          ...(overrides.opt !== undefined ? { opt: overrides.opt } : {}),
          // The scopes: the file's project when a manifest sits above it,
          // one dependency-less root scope otherwise.
          scopes: buildScopes,
          // The std/dependency unit names, for the forgotten-import diagnostic.
          dependencyUnits: dependencyUnitsFor(buildScopes),
          ...(fileUnitFeatures !== undefined ? { unitFeatures: fileUnitFeatures } : {}),
        }),
      );
    if (reportValue !== undefined || comparePath !== undefined || libMode || buildOpts.vectorizeReport === true) {
      // A reporting or library build carries facts the cache does not
      // hold (the report, the lib loader's heap constant, the vectorize
      // remarks) — it compiles.
      compiled = runStandalone();
    } else {
      // The shared compile cache: a hit answers the same bytes from
      // .rho-cache/ beside the file (or the manifest above it), a miss
      // compiles and records. Lookup first: a hit keeps the compile
      // pipeline unloaded.
      const cacheOptions = {
        file: resolve(process.cwd(), input),
        source,
        manifestPath: fileManifestPath,
        manifestText: manifestTextOf(fileManifestPath),
        mode: "build",
        // The path as typed is the module identity here (no manifest entry
        // normalizes it), and `--opt` rides beside the resolved options:
        // both change the emitted bytes, so both move the key.
        modulePath: input,
        opt: overrides.opt,
        build: buildOpts,
        ...(fileUnitFeatures !== undefined ? { features: fileUnitFeatures.enabled } : {}),
      };
      let outcome = rhoCacheLookup(cacheOptions);
      if (outcome === null) {
        await loadCompiler();
        outcome = rhoCachedProjectCompile({
          ...cacheOptions,
          compile: () => {
            const project = runStandalone();
            // A failed compile exits HERE, with the compiler's own words —
            // the standalone runner's failure contract, which the cache's
            // ok:false spelling below only ever spells for the type.
            if (!project.result.ok || project.result.wasm === undefined) {
              printProjectDiagnostics(project.result.diagnostics, project.modules, input);
              if (json === "json") {
                console.log(projectDiagnosticsJson(project.result.diagnostics, project.modules, input));
              }
              process.exit(1);
            }
            return {
              ok: true,
              wasm: project.result.wasm,
              modules: project.modules,
              ...(project.result.sourceMap !== undefined ? { sourceMap: project.result.sourceMap } : {}),
            };
          },
        });
      }
      if (!outcome.ok) {
        // The standalone runner exits on every failure itself; the cache's
        // ok:false spelling is unreachable here, spelled for the type.
        console.error("error: the single-file build answered no module");
        process.exit(1);
      }
      compiled = {
        result: {
          ok: true,
          wasm: outcome.wasm,
          diagnostics: [],
          ...(outcome.sourceMap !== undefined ? { sourceMap: outcome.sourceMap } : {}),
        },
        composite: "",
        modules: unitsToModules(outcome.units),
      };
    }
    const result = compiled.result;
    if (result.diagnostics.length > 0) {
      printProjectDiagnostics(result.diagnostics, compiled.modules, input);
    }
    if (!result.ok || !result.wasm) {
      if (json === "json") {
        console.log(projectDiagnosticsJson(result.diagnostics, compiled.modules, input));
      }
      process.exit(1);
    }
    wasm = result.wasm;
    wasm = wasmOptPass(wasm, {
      level: wasmOptLevelValue,
      explicit: wasmOptExplicit,
      manifestWasmOpt: fileManifestWasmOpt,
    });
    wantDts = flags.has("--dts");
    if (libMode) {
      // The single-file build's metadata: a manifest above the file owns
      // its [package] fields, a bare file spells the toolchain's own
      // default version (the manifest's version default) and a generated
      // description and license.
      writeLibPackage(
        wasm,
        libOut,
        libName,
        libModuleName,
        undefined,
        fileManifest !== undefined
          ? {
              version: fileManifest.version,
              ...(fileManifest.description !== undefined ? { description: fileManifest.description } : {}),
              ...(fileManifest.license !== undefined ? { license: fileManifest.license } : {}),
            }
          : { version: "0.1.0" },
        singleFileLibReport!.flavors.length > 0 ? singleFileLibReport!.flavors : "standalone",
        singleFileLibReport!.flavors.length > 0
          ? {
              coreVersion: singleFileLibReport!.report.coreVersion!,
              heapStart: singleFileLibReport!.report.heapStart!,
            }
          : undefined,
        // The external map ships as `<name>.wasm.map`, the name the
        // module's section spells.
        buildOpts.sourcemap === "external" ? compiled?.result.sourceMap : undefined,
      );
      process.exit(0);
    }
  }
  // The convergence point of every module-writing shape this arm keeps
  // (plain artifact, component pair, web glue, declarations, the reporting
  // builds' artifacts): the final bytes are validated once here, before
  // anything lands. The `--lib` package set validated through its own
  // inspection and exited; the link build validated at its own write.
  validateBuiltModule(output, wasm);
  if (componentBuild) {
    // The component face's post-compile steps, in order: the import check
    // (this item's world is self-contained — the WASI import face is not
    // part of this face), the world generation (the omissions print as
    // notes, the build still lands), the offline embed, then the pair
    // write — the component at the output path, the world beside it.
    // The module's REAL import list (the wasm import section — the ABI
    // section's own record does not carry the wasi plumbing), the law the
    // embed enforces one step later anyway: this refusal names the import
    // and the face's law instead of the tool's report.
    // The static introspection reads the module's real import list (the
    // lib's typing omits it; the cast names the standard shape).
    const wasmModule = new WebAssembly.Module(wasm.buffer as ArrayBuffer);
    const neededImports = (WebAssembly.Module as unknown as {
      imports(m: WebAssembly.Module): { module: string; name: string; kind: string }[];
    }).imports(wasmModule);
    if (neededImports.length > 0) {
      const names = neededImports
        .slice(0, 4)
        .map((imp) => `${imp.module}/${imp.name}`)
        .join(", ");
      console.error(
        `error: the component face carries no imports — the module needs ${neededImports.length}` +
          ` (${names}${neededImports.length > 4 ? ", ..." : ""});` +
          ` the component face is for I/O-free code — drop the import from the module, or build it as a plain WASI module ('rho build -o <out>.wasm') and drive it through WASI`,
      );
      process.exit(1);
    }
    const wit = generateWit(wasm, {
      packageId: identity!.packageId,
      worldName: identity!.worldName,
      interfaceName: identity!.interfaceName,
    });
    if (wit === undefined) {
      console.error("error: the compiled module carries no rho_abi section — the component face cannot spell a world for it");
      process.exit(1);
    }
    for (const omission of wit.omitted) {
      console.error(`note: component face omitted '${omission.name}': ${omission.kind}`);
    }
    // The embed reads the world from a directory when the command face's
    // foreign package rides along (one package per WIT file — the
    // resolver's layout law), or the single file on a library build.
    const commandFace = wit.depsText !== undefined;
    const witTexts: { rel: string; text: string }[] = commandFace
      ? [
          { rel: "world.wit", text: wit.text },
          { rel: "deps/wasi-cli/wasi.wit", text: wit.depsText! },
        ]
      : [{ rel: "", text: wit.text }];
    const witPath = /\.wasm$/i.test(output) ? output.replace(/\.wasm$/i, ".wit") : `${output}.wit`;
    // The embed: a library build rides the resolution inside
    // embedComponent (its line names the resolution); the command face's
    // directory embed needs the resolved binary beside it, so the same
    // resolution runs here and the line carries it either way.
    const embedOutcome = withComponentErrors(() => {
      if (!commandFace) return embedComponent(wasm, wit.text);
      const resolution = resolveWasmToolsBinary();
      if (resolution.kind === "broken") throw new ComponentError(resolution.why);
      if (resolution.kind === "absent") throw new ComponentError("--component needs the wasm-tools binary to embed the component (no wasm-tools resolved; probed $PATH and the Homebrew locations; RHO_WASM_TOOLS unset) — install it ('cargo install wasm-tools' or 'brew install wasm-tools') or set RHO_WASM_TOOLS to the binary's path");
      const component = buildComponentFromDir(wasm, witTexts, resolution.bin);
      return { component, line: `component: embedded via ${resolution.bin.via} (${resolution.bin.version})` };
    });
    const component = embedOutcome.component;
    const line = embedOutcome.line;
    try {
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, component);
      // The pair's world side may have been the other shape on an earlier
      // build (a file on a library build, a directory on a command build)
      // — the stale shape goes before the new one lands.
      rmSync(witPath, { recursive: true, force: true });
      if (commandFace) {
        mkdirSync(witPath, { recursive: true });
        for (const f of witTexts) {
          const p = join(witPath, f.rel);
          mkdirSync(dirname(p), { recursive: true });
          writeFileSync(p, f.text, "utf8");
        }
      } else {
        writeFileSync(witPath, wit.text, "utf8");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write the component pair ('${displayPath(output)}', '${displayPath(witPath)}'): ${msg}`);
      process.exit(1);
    }
    console.log(`wrote ${displayPath(output)} (${component.length} bytes)`);
    console.log(`wrote ${displayPath(witPath)} (${commandFace ? "world" : Buffer.byteLength(wit.text, "utf8") + " bytes"})`);
    console.log(line);
    logStep(`built ${displayPath(output)} (${component.length} bytes)`);
    process.exit(0);
  }
  try {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, wasm);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write '${displayPath(output)}': ${msg}`);
    process.exit(1);
  }
  console.log(`wrote ${displayPath(output)} (${wasm.length} bytes)`);
  logStep(`built ${displayPath(output)} (${wasm.length} bytes)`);
  // The source map's external artifact: `<output>.map` beside the module,
  // the file the module's sourceMappingURL section names. The embedded
  // spelling rides the module alone and writes no file.
  let sourceMapText: string | undefined = compiled?.result.sourceMap;
  if (sourceMapText !== undefined && buildOpts.sourcemap === "external") {
    const mapPath = `${output}.map`;
    try {
      mkdirSync(dirname(mapPath), { recursive: true });
      writeFileSync(mapPath, sourceMapText);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write '${displayPath(mapPath)}': ${msg}`);
      process.exit(1);
    }
    console.log(`wrote ${displayPath(mapPath)} (${Buffer.byteLength(sourceMapText, "utf8")} bytes)`);
  }
  if (flags.has("--web")) {
    // What debug carries in the browser: a build with the debug
    // instruments on embeds the compile's source table, so the glue
    // renders the trap record and the shadow call stack under a runtime
    // error. A built artifact is not a dev server — no page-unload leak
    // report rides it.
    const webDebug = buildOpts.debug !== undefined && buildOpts.debug !== false
      ? {
          modules: (compiled?.modules ?? [])
            .filter((module) => module.path !== CORE_BUILTINS_ENTRY && module.path !== CORE_RAW_ENTRY)
            .map((module) => ({
              name: displayPath(module.path),
              base: module.base,
              lines: lineStartsOf(module.source),
            })),
        }
      : undefined;
    // The source map's release carry: the compiled offset table the glue
    // embeds, translated from the map JSON by the runtime's parser (the
    // same table DevTools reads from the .map file). A debug carry's
    // rendering is the fuller one, so a debug build passes none.
    const webSourceMap =
      sourceMapText !== undefined && buildOpts.sourcemap !== undefined && webDebug === undefined
        ? mapToGlueTable(sourceMapText)
        : undefined;
    // The inline threshold: the flag over the manifest's
    // [web] inline-max-bytes key, 0 — never inline — under both. A
    // module at or below the threshold embeds: the glue carries the
    // bytes as one base64 constant and load() needs no sibling fetch.
    // The .wasm artifact lands beside the glue either way.
    const inlineThreshold = inlineMaxBytesFlagValue(values) ?? webConfig?.inlineMaxBytes ?? 0;
    const inlineBytes = wasm.length <= inlineThreshold ? wasm : undefined;
    // The web glue's declarations describe the glue's own load() surface;
    // the raw module declarations would not match the .js file beside it,
    // so --web supersedes --dts for the .d.ts path.
    writeWebGlue(wasm, output, buildOpts.moduleName, webConfig, webDebug, webSourceMap, inlineBytes);
  } else if (wantDts) {
    writeBuildDeclarations(wasm, output, buildOpts.moduleName);
  }
  if (reportValue !== undefined) {
    const report = reportSink.report;
    if (report === undefined) {
      console.error("error: the compiler produced no build report");
      process.exit(1);
    }
    // `--report=why:<symbol>` is the size analyzer's one-item question:
    // the chain of reasons the build kept that item, nothing else. It
    // reads the same report sink (the build itself is unchanged — the
    // bytes, the report and every other consumer are identical), prints
    // to stdout, and skips the whole-report render and the comparison.
    if (reportValue.startsWith("why:")) {
      const symbol = reportValue.slice("why:".length);
      if (symbol === "") {
        console.error("error: --report=why: names no symbol — spell the function's IR name (or unit/leaf form, e.g. why:std/json.parse)");
        process.exit(1);
      }
      console.log(renderWhyReport(report, symbol));
      process.exit(0);
    }
    // The comparison reads the previous report BEFORE this build's text
    // lands (when both name the same file, the deltas are over the file's
    // old contents).
    let comparison: string | undefined;
    if (comparePath !== undefined) {
      let prevText: string;
      try {
        prevText = readFileSync(comparePath, "utf8");
      } catch {
        console.error(`error: --compare cannot read '${displayPath(comparePath)}' — build with --report=<that file> first`);
        process.exit(USAGE_EXIT);
      }
      comparison = renderComparison(comparePath, prevText, report);
    }
    const modules = compiled?.modules?.filter((m) => m.path !== CORE_BUILTINS_ENTRY && m.path !== CORE_RAW_ENTRY);
    const text = renderBuildReport(report, {
      source: modules !== undefined ? displayPath(modules[0]!.path) : displayPath(input),
      output,
      unitPaths: modules !== undefined ? modules.map((m) => displayPath(m.path)) : [displayPath(input)],
      moduleOfOffset: moduleUnitOf(modules),
    });
    if (reportValue !== "-") {
      try {
        mkdirSync(dirname(reportValue), { recursive: true });
        writeFileSync(reportValue, text);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: failed to write '${displayPath(reportValue)}': ${msg}`);
        process.exit(1);
      }
      console.log(`wrote ${displayPath(reportValue)} (${Buffer.byteLength(text, "utf8")} bytes)`);
    } else {
      process.stdout.write(text);
    }
    if (comparison !== undefined) {
      console.log(comparison);
    }
  }
  if (buildOpts.vectorizeReport === true) printVectorizeReport(compiled?.result.vectorizeReport);
  process.exit(0);
}
