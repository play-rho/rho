/** The `rho run` arm: compile (or take the bytes of) a program and run
 * it — the in-process engine with its extern groups, trap reports, leak
 * and mem reports, run report, the replay fixtures, the wasmtime external
 * engine, the workers pool and the linked-app chain. The engine wiring
 * (runMainBytes, the trap and leak renderers, the wasmtime host, the
 * extern shims) stays with cli.ts; this arm owns the invocation, the
 * compile-or-cache decision and the exit law.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import type { EmitOptions, EmitReport, IrModule, ProjectCompileResult, ProjectScope, RhoEnvSnapshot } from "@play-rho/compiler";
import { TRAP_KIND_OOM } from "@play-rho/compiler/constants";
import { ALLOW_LEAKS_POLICY } from "@play-rho/compiler/capabilities";
import {
  readMemoryLimits,
  readRhoAbi,
  rhoClockImports,
  rhoEnvGroupFor,
  rhoProcessGroupFor,
  RHO_ENV_NAMESPACE,
  RHO_PROCESS_NAMESPACE,
} from "@play-rho/compiler/host";
import type { TrapRecord } from "../cli.js";
import { rhoCacheLookup, rhoCachedProjectCompile, type TypeTagRecord } from "../cache.js";
import { dependencyUnitsFor, lineStartsOf, manifestTextOf } from "../embed.js";
import { renderRunReport } from "../report.js";
import { buildArtifactPath, entryPath, findManifest, loadManifest } from "../manifest.js";
import {
  BUILD_FLAG_FLAGS,
  BUILD_VALUE_FLAGS,
  COMPILE_VALUE_FLAGS,
  activeBuildBase,
  buildFlagOverrides,
  enabledUnitFeatures,
  featuresFlagValue,
  resolveBuildOptions,
} from "./buildopts.js";
import {
  compilerScopes,
  diskResolverFor,
  enclosingManifest,
  isProjectInput,
  manifestFromInput,
  printProjectDiagnostics,
  readSource,
  resolverGuard,
  singleFileScopes,
} from "./project.js";
import { LinkManifest, gatePrebuiltModule, importsRhoOom, isWasmPath, loadLinkChain, readLinkManifest, readModuleBytes } from "./wasm.js";
import {
  USAGE_EXIT,
  compileProject,
  displayPath,
  loadCompiler,
  logStep,
  parseArgs,
  withManifestErrors,
} from "./shared.js";
import {
  cachedRunProject,
  compileManifestEntry,
  declaredEnvFields,
  declaredFunctionImports,
  declaredProcessFields,
  externShims,
  leakTypeTags,
  liveObjectCount,
  loadMidiTranscripts,
  loadSerialTranscripts,
  loadWebcodecsTranscripts,
  loadWebglTranscripts,
  loadWebgpuTranscripts,
  oomPagesSuffix,
  parseExternSpecs,
  refuseWasmtimeHostGroup,
  refuseWasmtimeOomHook,
  renderLeakReport,
  renderMemReport,
  resolveBinaryDeps,
  runMainBytes,
  runWithWasmtime,
  stdinSource,
  traceLine,
  trapMessage,
  writeAll,
  processEnvVars,
} from "../cli.js";
import type { CommandContext } from "./context.js";

export async function runRun({ args, cmd }: CommandContext): Promise<void> {
  // The link manifest a prebuilt module carries beside it (the link
  // build's consumer artifact): the chain loads before the externs
  // object assembles, the dependencies' exports joining the import
  // object beside the run's own shims.
  let pendingLinkManifest: LinkManifest | undefined = undefined;
  let pendingLinkManifestChain: WebAssembly.Imports | undefined = undefined;
  const chainPrinted = { on: false };
  const { input, flags, values, multiValues, programArgs } = parseArgs(
    "run",
    args.slice(1),
    ["--wasmtime", "--extern", "--serial-transcripts", "--webcodecs-transcripts", "--webgl-transcripts", "--webgpu-transcripts", "--midi-transcripts", "--profile", "--debug", "--report", "--leak-report", "--mem-report", "--workers", "--build-info", "--set", "--build-id", "--no-cache", "--features", ...BUILD_FLAG_FLAGS, ...COMPILE_VALUE_FLAGS],
    "accepted flags: --wasmtime, --extern [<namespace>=]<module.mjs>, --serial-transcripts <dir>, --webcodecs-transcripts <dir>, --webgl-transcripts <dir>, --webgpu-transcripts <dir>, --midi-transcripts <dir>, --report, --profile <name>, --debug, --leak-report, --mem-report, --workers <N>, --build-info, --set NAME=value, --build-id <none|content|hash|string>, --no-cache, --features <a,b>, --opt <none|size|speed>, --initial-pages <N>, --max-pages <N>, --stack-budget <N>, --fixed-memory, --oom-hook; the arguments after the input file are the program's argv",
    ["--extern", "--serial-transcripts", "--webcodecs-transcripts", "--webgl-transcripts", "--webgpu-transcripts", "--midi-transcripts", "--profile", "--workers", "--set", "--build-id", "--features", ...COMPILE_VALUE_FLAGS],
    false,
    true,
    ["--extern", "--set"],
    true,
  );
  const useWasmtime = flags.has("--wasmtime");
  const wantRunReport = flags.has("--report");
  if (useWasmtime && wantRunReport) {
    console.error(
      "error: --report reads the in-process engine's counter table after the run — --wasmtime runs the module externally and cannot provide it",
    );
    process.exit(USAGE_EXIT);
  }
  // The threads tier's worker pool size: 1..64 workers, each one thread
  // running the module's workerMain entry against the shared memory.
  const workersSpec = values.get("--workers");
  let workers = 0;
  if (workersSpec !== undefined) {
    const parsed = Number(workersSpec);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 64) {
      console.error(`error: --workers expects an integer in 1..64, found '${workersSpec}'`);
      process.exit(USAGE_EXIT);
    }
    workers = parsed;
    if (useWasmtime) {
      console.error(
        "error: --workers runs the pool on this process's worker threads — --wasmtime runs the module externally and cannot provide them (a plain wasmtime refuses a shared memory besides; see docs/engine-matrix.md's threads row)",
      );
      process.exit(USAGE_EXIT);
    }
  }
  const leakReport = flags.has("--leak-report");
  const memReport = flags.has("--mem-report");
  if (useWasmtime && memReport) {
    console.error(
      "error: --mem-report reads the in-process engine's statistics exports after the run — --wasmtime runs the module externally and cannot provide them",
    );
    process.exit(USAGE_EXIT);
  }
  const externSpecs = parseExternSpecs(multiValues.get("--extern") ?? []);
  if (useWasmtime && externSpecs.length > 0) {
    console.error(
      "error: --extern applies to the in-process engine only — --wasmtime runs the module as a plain WASI command and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  if (useWasmtime && leakReport) {
    console.error(
      "error: --leak-report applies to the in-process engine only — --wasmtime runs the module as a plain WASI command and cannot read the allocation log afterwards",
    );
    process.exit(USAGE_EXIT);
  }
  // The recorded serial ports the rho_serial group replays: a directory
  // of JSON transcripts (the format the group's header spells), loaded
  // up front so a bad fixture is a clean error before any build. Without
  // the flag the group replays the empty recorded farm — every open
  // answers the no-such-device condition, and a serial module still runs.
  const serialFlag = values.get("--serial-transcripts");
  if (useWasmtime && serialFlag !== undefined) {
    console.error(
      "error: --serial-transcripts applies to the in-process engine only — --wasmtime runs the module as a plain WASI command and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const serialTranscripts = serialFlag !== undefined ? loadSerialTranscripts(serialFlag) : undefined;
  // The recorded webcodecs encoders the rho_webcodecs group replays —
  // the same law --serial-transcripts keeps: a directory of JSON
  // transcripts loaded up front so a bad fixture is a clean error before
  // any build. Without the flag the group replays the empty recorded
  // farm (every create answers no-such-encoder; frames and pools are
  // unaffected), and a webcodecs module still runs.
  const webcodecsFlag = values.get("--webcodecs-transcripts");
  if (useWasmtime && webcodecsFlag !== undefined) {
    console.error(
      "error: --webcodecs-transcripts applies to the in-process engine only — --wasmtime runs the module as a plain WASI command and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const webcodecsTranscripts = webcodecsFlag !== undefined ? loadWebcodecsTranscripts(webcodecsFlag) : undefined;
  // The recorded WebGL contexts the rho_webgl group replays — the same
  // law the serial ports keep: a directory of JSON transcripts, loaded
  // up front so a bad fixture is a clean error before any build; without
  // the flag the group replays the empty recorded farm, and a webgl
  // module still runs.
  const webglFlag = values.get("--webgl-transcripts");
  if (useWasmtime && webglFlag !== undefined) {
    console.error(
      "error: --webgl-transcripts applies to the in-process engine only — --wasmtime runs the module as a plain WASI command and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const webglTranscripts = webglFlag !== undefined ? loadWebglTranscripts(webglFlag) : undefined;
  // The recorded WebGPU devices the rho_webgpu group replays — the same
  // law the serial ports keep: a directory of JSON transcripts, loaded
  // up front so a bad fixture is a clean error before any build; without
  // the flag the group replays the empty recorded farm, and a webgpu
  // module still runs.
  const webgpuFlag = values.get("--webgpu-transcripts");
  if (useWasmtime && webgpuFlag !== undefined) {
    console.error(
      "error: --webgpu-transcripts applies to the in-process engine only — --wasmtime runs the module as a plain WASI command and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const webgpuTranscripts = webgpuFlag !== undefined ? loadWebgpuTranscripts(webgpuFlag) : undefined;
  // The recorded MIDI devices the rho_midi group replays — the same law
  // the serial ports keep: a directory of JSON transcripts, loaded up
  // front so a bad fixture is a clean error before any build; without
  // the flag the group replays the empty recorded farm, and a midi
  // module still runs.
  const midiFlag = values.get("--midi-transcripts");
  if (useWasmtime && midiFlag !== undefined) {
    console.error(
      "error: --midi-transcripts applies to the in-process engine only — --wasmtime runs the module as a plain WASI command and cannot link host functions",
    );
    process.exit(USAGE_EXIT);
  }
  const midiTranscripts = midiFlag !== undefined ? loadMidiTranscripts(midiFlag) : undefined;
  const overrides = buildFlagOverrides(flags, values, multiValues);
  const featureOverride = featuresFlagValue(values);
  // The shared compile cache serves a plain run's compile (the same law
  // the build paths keep): identity inputs — source, manifest, mode,
  // module identity, `--opt`, the resolved build options — hash into the
  // key, the recorded import closure re-hashes on every lookup, and a hit
  // answers the bytes the compile would have. Three shapes stay outside
  // it: `--report` (the instrumented build is the report's own product),
  // `--no-cache` (the debugging escape hatch: compile fresh, touch no
  // entry), and a link build (a binary dependency's current bytes are the
  // compile's input, and the key does not hash dependency wasm).
  const runUseCache = !flags.has("--no-cache");
  // `--build-info` prints the module's build identity — the `rho_abi`
  // section's v9 field — and exits without running: a source or project
  // input compiles with the resolved options (the manifest's
  // `[build.define]`, the `--set` spellings, `--build-id`'s mode over
  // them), a prebuilt module reads the section it already carries.
  const wantBuildInfo = flags.has("--build-info");
  // Single-file mode compiles the named source file, or runs a compiled
  // module's bytes as they stand; project mode builds the manifest's entry
  // into target/<name>/<name>.wasm and runs that module — the enclosing
  // project with no argument, the project a directory (or rho.toml)
  // argument names otherwise.
  const manifest =
    input === ""
      ? enclosingManifest(cmd)
      : !isWasmPath(input) && isProjectInput(input)
        ? manifestFromInput(cmd, input)
        : undefined;
  let wasm: Uint8Array<ArrayBufferLike>;
  let label: string;
  // The project the module was compiled from, when this run compiled it:
  // the trap record's source offset resolves against its composite source
  // for file:line:col reports. A prebuilt module has none — its runtime
  // failures report what the record says, without a source position.
  let project: ProjectCompileResult | undefined;
  // The run report (`--report`): the sink the compiler's onReport fills
  // with the counter-table metadata, and the instrumented build options
  // the source paths compile with (undefined — plain build — when no
  // report was asked for).
  const runReportSink: { report?: EmitReport } = {};
  let runReportBuild: EmitOptions | undefined;
  // Whether the run binds the `rho.oom` hook: the resolved build options'
  // decision for a module this run compiles, the module's own import
  // section for a prebuilt one. --wasmtime cannot provide the hook at all.
  let oomHook: boolean;
  // The exit check (leaks fail by default): active unless the build opts
  // out (`[build] allow-leaks = true`, the record a prebuilt module
  // carries in its rho_abi section). An active check builds the module
  // with the allocation log — the run owns its shape, the same law
  // `--leak-report` keeps — so the failing report names the allocation
  // site per object.
  let leakCheckActive: boolean;
  if (manifest !== undefined) {
    // Project mode: run defaults to the dev profile when the manifest
    // defines one, --profile selects explicitly, --debug is the
    // one-off flag over either.
    const baseOpts = resolveBuildOptions(activeBuildBase(manifest, values, flags, { name: "run" }), overrides, manifest?.host.target);
    leakCheckActive = baseOpts.allowLeaks !== true;
    // --report instruments the counters; --leak-report turns the
    // allocation log on for the run's own build — the run owns its shape,
    // whatever the manifest said — and so does the exit check: the
    // failing report names the allocation site per object.
    const buildOpts = {
      ...(wantRunReport
        ? { ...baseOpts, counters: true, onReport: (r: EmitReport) => { runReportSink.report = r; } }
        : baseOpts),
      ...(leakReport || leakCheckActive ? { allocLog: true } : {}),
    };
    if (wantRunReport) runReportBuild = buildOpts;
    oomHook = buildOpts.oom === "hook";
    if (useWasmtime && oomHook) refuseWasmtimeOomHook();
    const projectCompileStart = Date.now();
    // The cache bypasses: a reporting run always compiles (the report is
    // the instrumented build's own product), --no-cache always does, and
    // so does a link build — the dependency's current wasm bytes are the
    // compile's input, and the key does not hash dependency wasm.
    const runBinaryDeps =
      resolveBinaryDeps(manifest).length > 0 || manifest.linkSeparate.length > 0;
    if (wantRunReport || !runUseCache || runBinaryDeps) {
      // The bypassing shapes compile: the pipeline loads here, on the run
      // that genuinely needs it.
      await loadCompiler();
      project = compileManifestEntry(manifest, buildOpts, undefined, overrides.opt, featureOverride);
      logStep(`compiled the project in ${Date.now() - projectCompileStart} ms`);
    } else {
      // The plain run rides the shared cache beside the manifest, the same
      // law the build arm keeps: a hit answers the bytes the compile would
      // have. The entry records only a diagnostics-free compile — a
      // successful compile with warnings prints them on every invocation,
      // and a hit carries none, so a warning-bearing compile is never
      // recorded (the compile answers the run, the memoization is skipped).
      // Lookup first: a hit keeps the compile pipeline unloaded — the warm
      // run's whole lever.
      let freshProject: ProjectCompileResult | undefined;
      const entryAbs = resolve(manifest.dir, manifest.entry);
      const cacheOptions = {
        file: entryAbs,
        source: readSource(displayPath(withManifestErrors(() => entryPath(manifest)))),
        manifestPath: manifest.filePath,
        manifestText: manifestTextOf(manifest.filePath),
        mode: "run",
        modulePath: manifest.entry,
        opt: overrides.opt,
        build: buildOpts,
        // The feature selection moves the emitted bytes exactly as the
        // build arm's key keeps it: a run compiled under one selection
        // must never answer a differently selected run.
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
            const fresh = compileManifestEntry(manifest, buildOpts, undefined, overrides.opt, featureOverride);
            freshProject = fresh;
            return {
              ok: true,
              wasm: fresh.result.wasm,
              modules: fresh.modules,
              typeTags: leakTypeTags(fresh.result.ir),
              ...(fresh.result.diagnostics.length > 0 ? { noStore: true } : {}),
            };
          },
        });
      }
      if (!outcome.ok) {
        // compileManifestEntry exits on every failure itself; the cache's
        // ok:false spelling is unreachable here, spelled for the type.
        console.error("error: the project run answered no module");
        process.exit(1);
      }
      if (outcome.hit === false && freshProject !== undefined && freshProject.result.ok) {
        // A miss keeps the compile's own result — the composite, the IR
        // and the diagnostics are the genuine article, nothing fabricated.
        project = freshProject;
      } else {
        // A hit rebuilds what the run reads off the compile: the composite
        // source (the units in load order, root first, one newline between
        // neighbors — the text the stat fast path just validated) for the
        // trap reports, and the naming tables' stub for the leak report.
        // The composite assembles lazily: the trap reports are its only
        // readers, so a clean run names no source text at all.
        project = cachedRunProject(outcome, outcome.typeTags);
      }
      logStep(
        outcome.hit
          ? `served the project's compile from the cache in ${Date.now() - projectCompileStart} ms`
          : `compiled the project in ${Date.now() - projectCompileStart} ms`,
      );
    }
    wasm = project.result.wasm!;
    label = displayPath(withManifestErrors(() => entryPath(manifest)));
    const out = buildArtifactPath(manifest);
    try {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, wasm);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write '${displayPath(out)}': ${msg}`);
      process.exit(1);
    }
  } else if (isWasmPath(input)) {
    // A compiled module runs as it stands: the bytes are the module, so
    // nothing is compiled and nothing is configured — the oom hook rides
    // the module's own imports, and a build flag (or --profile/--debug, a
    // manifest concept) could only be a silent no-op, so those refuse by
    // name. `--build-info` is a read, not a build shape — the section is
    // already in the bytes — so it stays welcome here.
    for (const flag of ["--profile", "--debug", "--report", "--set", "--build-id", ...BUILD_FLAG_FLAGS, ...BUILD_VALUE_FLAGS]) {
      if (flags.has(flag) || values.has(flag) || (flag === "--set" && multiValues.has("--set"))) {
        console.error(
          `error: ${flag} shapes compilation — '${displayPath(input)}' is already compiled; build with the flag first ('rho build'), then pass the module`,
        );
        process.exit(USAGE_EXIT);
      }
    }
    if (flags.has("--no-cache")) {
      console.error(
        `error: --no-cache applies to a compile — '${displayPath(input)}' is already compiled, and nothing runs through the cache`,
      );
      process.exit(USAGE_EXIT);
    }
    const bytes = readModuleBytes(input);
    gatePrebuiltModule(input, bytes);
    wasm = bytes;
    label = input;
    // The link manifest beside a linked app: the chain loads once the
    // run's own write/read paths exist (the dependencies' WASI subset
    // rides the same raw sinks), before the externs object assembles.
    pendingLinkManifest = readLinkManifest(input);
    oomHook = importsRhoOom(bytes);
    // The exit check reads the module's own record: a build that spelled
    // `[build] allow-leaks = true` carries the `allow-leaks` name in its
    // rho_abi section, and the run honors it — no manifest is in play for
    // a prebuilt module, the bytes are the whole truth.
    const prebuiltAbi = readRhoAbi(bytes);
    leakCheckActive = prebuiltAbi?.capabilities.includes(ALLOW_LEAKS_POLICY) !== true;
    if (useWasmtime && oomHook) refuseWasmtimeOomHook();
  } else {
    // File mode honors the manifest found walking up from the file (item
    // 53's file-mode law): its [build] — with the dev-mode profile over
    // it, run being a dev-defaulting command — and its [dependencies]
    // scopes shape the compile, and the decision line names the manifest.
    // Without one the file compiles standalone: with the builtin std,
    // silently.
    const fileManifestPath = findManifest(dirname(resolve(process.cwd(), input)));
    const fileManifest = fileManifestPath !== null ? withManifestErrors(() => loadManifest(fileManifestPath)) : undefined;
    let baseOpts: EmitOptions;
    let runScopes: ProjectScope[];
    // The file's manifest's `[features]` selection, the project build's
    // law (a spelled name with no manifest above is a usage refusal).
    let runFileUnitFeatures: { declared: string[]; enabled: string[] } | undefined;
    if (fileManifest !== undefined) {
      const base = activeBuildBase(fileManifest, values, flags, { name: "run", fileMode: resolve(process.cwd(), input) });
      baseOpts = resolveBuildOptions(base, overrides, fileManifest?.host.target);
      runScopes = compilerScopes(fileManifest);
      runFileUnitFeatures = enabledUnitFeatures(fileManifest, featureOverride);
    } else {
      if (featureOverride !== undefined) {
        console.error("error: --features needs a rho.toml above the file — a [features] table declares the names, and no manifest sits above this one");
        process.exit(USAGE_EXIT);
      }
      baseOpts = resolveBuildOptions(activeBuildBase(undefined, values, flags, { name: "run" }), overrides);
      runScopes = singleFileScopes(resolve(process.cwd(), input).split(sep).join("/"));
    }
    leakCheckActive = baseOpts.allowLeaks !== true;
    const buildOpts = leakReport || leakCheckActive ? { ...baseOpts, allocLog: true } : baseOpts;
    const runBuildOpts = {
      ...(wantRunReport
        ? { ...buildOpts, counters: true, onReport: (r: EmitReport) => { runReportSink.report = r; } }
        : buildOpts),
      // The pool's run shape compiles the export entries' trap-record
      // reset out (EmitOptions.trapRecordReset): every instance — main's
      // and each worker's — calls its entry exactly once and is never
      // re-entered after a trap, so the reset is pure erase-hazard. The
      // record's cells are global across the shared memory, and a sibling
      // instance's entry-start clear landing between a trapped worker's
      // fill and its own trap-time read once answered the pool's verdict
      // with the engine's bare "unreachable" instead of the worker's own
      // located failure. With the reset out, the record's only writers in
      // the run are the fills themselves — the read completes or the
      // fallback is genuinely unchecked, never a torn answer. The option
      // rides the cache key with the rest of the build (a --workers run
      // and a plain run of the same file are different entries).
      ...(workers > 0 ? { trapRecordReset: false } : {}),
    };
    if (wantRunReport) runReportBuild = runBuildOpts;
    oomHook = runBuildOpts.oom === "hook";
    if (useWasmtime && oomHook) refuseWasmtimeOomHook();
    const source = readSource(input);
    const runFileCompileStart = Date.now();
    const runFileCompile = (): ProjectCompileResult =>
      resolverGuard(() =>
        compileProject(source, {
          path: resolve(process.cwd(), input).split(sep).join("/"),
          // The `"paths"` map spelling's base, the same law the build's
          // file mode applies: the package root when a manifest sits
          // above the file.
          ...(runBuildOpts.sourcemapSources === "paths" && fileManifest !== undefined
            ? { sourcemapSourcesRoot: fileManifest.dir.split(sep).join("/") }
            : {}),
          resolve: diskResolverFor(runScopes),
          // File mode honors the manifest's `[host]` table the same way:
          // the wasi setting gates the module's WASI needs at their sites.
          build:
            fileManifest?.host.wasi !== undefined
              ? { ...runBuildOpts, host: fileManifest.host }
              : runBuildOpts,
          ...(overrides.opt !== undefined ? { opt: overrides.opt } : {}),
          // The scopes: the file's project when a manifest sits above it,
          // one dependency-less root scope otherwise.
          scopes: runScopes,
          // The std/dependency unit names, for the forgotten-import diagnostic.
          dependencyUnits: dependencyUnitsFor(runScopes),
          ...(runFileUnitFeatures !== undefined ? { unitFeatures: runFileUnitFeatures } : {}),
        }),
      );
    if (wantRunReport || !runUseCache) {
      // A reporting run always compiles (the report is the instrumented
      // build's own product); --no-cache always does, touching no entry.
      // The bypassing shape compiles: the pipeline loads here, on the run
      // that genuinely needs it.
      await loadCompiler();
      project = runFileCompile();
      logStep(`compiled ${input} in ${Date.now() - runFileCompileStart} ms`);
      const result = project.result;
      if (result.diagnostics.length > 0) {
        printProjectDiagnostics(result.diagnostics, project.modules, input);
      }
      if (!result.ok || !result.wasm) {
        process.exit(1);
      }
    } else {
      // The plain run rides the shared cache beside the file (or the
      // manifest above it), the same law the build arm keeps: a hit
      // answers the bytes the compile would have. The entry records only
      // a diagnostics-free compile — the run prints a warning-bearing
      // success's diagnostics on every invocation, and a hit carries
      // none, so a warning-bearing compile is never recorded.
      let freshProject: ProjectCompileResult | undefined;
      // Lookup first: a hit keeps the compile pipeline unloaded — the warm
      // run's whole lever, the same shape the project arm keeps.
      const cacheOptions = {
        file: resolve(process.cwd(), input),
        source,
        manifestPath: fileManifestPath,
        manifestText: manifestTextOf(fileManifestPath),
        mode: "run",
        modulePath: resolve(process.cwd(), input).split(sep).join("/"),
        opt: overrides.opt,
        build: runBuildOpts,
        // The feature selection moves the emitted bytes exactly as the
        // build arm's key keeps it: a run compiled under one selection
        // must never answer a differently selected run.
        ...(runFileUnitFeatures !== undefined ? { features: runFileUnitFeatures.enabled } : {}),
      };
      let outcome = rhoCacheLookup(cacheOptions);
      if (outcome === null) {
        await loadCompiler();
        outcome = rhoCachedProjectCompile({
          ...cacheOptions,
          compile: () => {
            const fresh = runFileCompile();
            const result = fresh.result;
            if (result.diagnostics.length > 0) {
              printProjectDiagnostics(result.diagnostics, fresh.modules, input);
            }
            // A failed compile exits HERE, with the compiler's own words —
            // the standalone runner's failure contract, which the cache's
            // ok:false spelling below only ever spells for the type.
            if (!result.ok || result.wasm === undefined) {
              process.exit(1);
            }
            freshProject = fresh;
            return {
              ok: true,
              wasm: result.wasm,
              modules: fresh.modules,
              typeTags: leakTypeTags(result.ir),
              ...(result.diagnostics.length > 0 ? { noStore: true } : {}),
            };
          },
        });
      }
      if (!outcome.ok) {
        // The standalone runner exits on every failure itself; the cache's
        // ok:false spelling is unreachable here, spelled for the type.
        console.error("error: the file run answered no module");
        process.exit(1);
      }
      if (outcome.hit === false && freshProject !== undefined && freshProject.result.ok) {
        // A miss keeps the compile's own result — the composite, the IR
        // and the diagnostics are the genuine article, nothing fabricated.
        project = freshProject;
      } else {
        // A hit rebuilds what the run reads off the compile: the composite
        // source (the units in load order, root first, one newline between
        // neighbors — the text the stat fast path just validated) for the
        // trap reports, and the naming tables' stub for the leak report.
        // The composite assembles lazily: the trap reports are its only
        // readers, so a clean run names no source text at all.
        project = cachedRunProject(outcome, outcome.typeTags);
      }
      logStep(
        outcome.hit
          ? `served ${input}'s compile from the cache in ${Date.now() - runFileCompileStart} ms`
          : `compiled ${input} in ${Date.now() - runFileCompileStart} ms`,
      );
    }
    wasm = project.result.wasm!;
    label = input;
  }

  if (wantBuildInfo) {
    // The build identity the module's own section records — the compile's
    // `--build-id` answer (a literal, the content digest, the module-hash
    // digest), `none` when the build named none. The section's other
    // identity fields print under it, so one command answers "what is
    // this module and which build made it".
    const info = readRhoAbi(wasm);
    if (info === undefined) {
      console.error(`error: '${displayPath(label)}' carries no rho_abi section — no build identity to print`);
      process.exit(1);
    }
    console.log(`build-id: ${info.buildId !== "" ? info.buildId : "none"}`);
    console.log(
      `abi: ${info.abiVersion.major}.${info.abiVersion.minor}, compiler: ${info.compilerVersion !== "" ? info.compilerVersion : "unknown"}`,
    );
    process.exit(0);
  }

  if (useWasmtime) {
    // A clock-reading module cannot run here — wasmtime links no host
    // functions, and the clock is one. The refusal comes before any spawn,
    // naming the pairs, the same clean shape the oom-hook refusal keeps.
    // The program environment needs no refusal: `rho_env` is the one
    // built-in group the external engine serves, through the preloaded
    // bridge module (see runWithWasmtime's options) whose own imports are
    // the WASI functions that carry argv and environ.
    refuseWasmtimeHostGroup(label, wasm.slice());
    // The external engine reports a runtime failure itself — its own crash
    // text on this stderr, naming the wasm functions (the name section) but
    // not the rho source position. The kind-2..5 record sits in the
    // module's linear memory, which `wasmtime run` does not expose after a
    // trap, so no located `error:` line is printed here: that precision is
    // the in-process engine's, and this limitation is deliberate until an
    // engine hands the memory back.
    // The fs tier's root rides too: wasmtime preopens the same working
    // directory the in-process engine resolves the paths against, so a
    // std/fs program answers byte-identical under both engines. The
    // program's argv (the input file leading) and this process's
    // environment are the same snapshot the in-process engine answers
    // `std/env`'s group from.
    const run = runWithWasmtime(wasm.slice(), false, undefined, process.cwd(), {
      argv: [label, ...programArgs],
      inheritEnv: true,
      envFields: declaredEnvFields(wasm),
      procFields: declaredProcessFields(wasm),
    });
    if (run.spawnError !== null) {
      console.error(`error: failed to run wasmtime: ${run.spawnError}`);
      process.exit(1);
    }
    process.exit(run.status);
  }

  // fd 1 is the program's output, fd 2 its errors, both written raw: the
  // module's fd_write bytes go to the descriptors undecoded, so output is
  // byte-exact even when it is not text. A program that printed has said
  // what it has to say, so its return value stays quiet.
  let stdoutOpen = true;
  let stderrOpen = true;
  const writeRaw = (bytes: Uint8Array, fd: number): void => {
    if ((fd === 2 ? stderrOpen : stdoutOpen) === false) return;
    try {
      writeAll(fd, bytes);
    } catch (err) {
      // A reader that walked away (`rho run x.rho | head`) closes the pipe
      // under the program: its output is dropped from then on and the run
      // itself finishes with its own status, instead of crashing. The pipe
      // reports its death as EPIPE (the reader closed with data in flight)
      // or ENOTCONN (the descriptor detached fully before this write —
      // observed on macOS when the reader is gone before the first write
      // of a burst lands); both mean "nobody is listening", and any other
      // error — a bad descriptor, a full disk — still surfaces.
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== "EPIPE" && code !== "ENOTCONN") throw err;
      if (fd === 2) {
        stderrOpen = false;
      } else {
        stdoutOpen = false;
      }
    }
  };
  // The extern groups bind under every run: the built-in rho_clock clock
  // (the pair std/clock wraps — the host's performance and epoch clocks)
  // and the built-in rho_env group (std/env's surface, answered from this
  // process's own argv — the program's name, then the run's argument
  // operands — and its environment), merged under any --extern tables,
  // which replace a namespace wholesale when the flag names it. A shim
  // loads only once the module is in hand (a load error is this command's
  // own clean exit-1 line) — the same instant the flags are complete, so a
  // bad flag or a bad build never leaves a shim half-loaded. The one walk
  // gates the env and process probes (each compiles the bytes internally
  // just to answer "does the module name my namespace") and hands its
  // compiled module to `runMainBytes`, so a plain run pays exactly one
  // compile — the walk's own, the object the instantiate binds.
  const declared = declaredFunctionImports(wasm);
  const envSnapshot: RhoEnvSnapshot = {
    args: [label, ...programArgs],
    vars: processEnvVars(),
  };
  const envGroup = declared.namespaces.has(RHO_ENV_NAMESPACE) ? rhoEnvGroupFor(wasm, envSnapshot) : undefined;
  // The built-in process surface rides the same merge (std/process's
  // group — exit ends the run with the relayed status, the cancellation
  // poll answers "never cancelled" on a run, the interrupt registration
  // refuses by name); --extern replaces the namespace wholesale like
  // every built-in group's.
  const procGroup = declared.namespaces.has(RHO_PROCESS_NAMESPACE) ? rhoProcessGroupFor(wasm) : undefined;
  if (pendingLinkManifest !== undefined) {
    pendingLinkManifestChain = await loadLinkChain(input, pendingLinkManifest, (text, fd) => writeRaw(new TextEncoder().encode(text), fd), stdinSource(), chainPrinted);
  }
  const externs: WebAssembly.Imports = {
    ...(pendingLinkManifestChain ?? {}),
    ...(envGroup ?? {}),
    ...(procGroup ?? {}),
    ...rhoClockImports(),
    ...(externSpecs.length > 0 ? await externShims(externSpecs) : {}),
  };
  // The run report's counter read: over the instance, right after a main
  // call that returned — the counter table lives in the exported memory.
  let runReportText: string | undefined;
  const afterMain =
    wantRunReport && runReportSink.report?.counters !== undefined
      ? (instance: WebAssembly.Instance) => {
          const { base, funcs } = runReportSink.report!.counters!;
          const memory = instance.exports["memory"];
          const live = instance.exports["__rho_live_objects"];
          let liveObjects = 0;
          if (typeof live === "function") liveObjects = live();
          const counts: [number, number, number][] = [];
          if (memory instanceof WebAssembly.Memory && base + 12 * funcs.length <= memory.buffer.byteLength) {
            const view = new DataView(memory.buffer);
            for (let i = 0; i < funcs.length; i++) {
              counts.push([
                view.getInt32(base + i * 12, true),
                view.getInt32(base + i * 12 + 4, true),
                view.getInt32(base + i * 12 + 8, true),
              ]);
            }
          }
          runReportText = renderRunReport(label, liveObjects, { funcs, counts });
        }
      : undefined;
  // The module's declared memory ceiling, read once: an out-of-memory
  // report prints the pages the run reached against it (an uncapped
  // module's ceiling is wasm32's own).
  const memLimits = readMemoryLimits(wasm);
  const run = await runMainBytes(
    wasm.slice(),
    writeRaw,
    stdinSource(),
    oomHook,
    externs,
    externSpecs.length > 0,
    afterMain,
    serialTranscripts,
    webcodecsTranscripts,
    webglTranscripts,
    webgpuTranscripts,
    midiTranscripts,
    workers,
    // The fs tier's root is the process's working directory: the paths a
    // std/fs program names resolve from where the run was launched.
    process.cwd(),
    () => chainPrinted.on,
    declared,
  );
  if (!run.ok) {
    // `--leak-report` rides every failed run that left an instance — the
    // memory survives a trap — under the failure line the kinds below
    // print. The exit check itself stays off these paths: a trapped run
    // has no exit to check, and its in-flight allocations are not leaks
    // (the trap line is the whole verdict).
    const failedLeak =
      "instance" in run && run.instance !== undefined && leakReport
        ? renderLeakReport(run.instance, project, label)
        : undefined;
    // `--mem-report` rides a failed run the way `--leak-report` does: the
    // memory survives the trap, so the counters still tell the story.
    if (memReport && "instance" in run && run.instance !== undefined) {
      const text = renderMemReport(run.instance);
      if (text !== undefined) console.error(text);
    }
    if (run.kind === "result-err") {
      // A Result main's Err: the module printed the pointed diagnostic line
      // to stderr itself (it reaches this terminal through the raw write
      // path above), so the host adds nothing and exits nonzero.
      if (failedLeak !== undefined) console.error(failedLeak);
      process.exit(1);
    } else if (run.kind === "trap" && run.trap !== undefined) {
      // A checked runtime failure — an out-of-bounds access, or an out of
      // memory the trap record reports (hook-less trap mode) — names its
      // kind and, when the record carries an offset, the source position;
      // an out-of-memory report adds the pages the run reached against the
      // maximum, the two numbers a sized `max-pages` asks about.
      const line = trapMessage(run.trap, project, label);
      console.error(
        `error: ${run.trap.kind === TRAP_KIND_OOM ? `${line}${oomPagesSuffix(run.instance, memLimits)}` : line}`,
      );
      // Under it, the debug build's shadow call stack: the frames that were
      // in flight when the trap fired, innermost first. A release module
      // pushes no entries, so ordinary runs print nothing here.
      // The trap report reads the shadow stack through the compiler's
      // pipeline helpers: load on the failing path only.
      await loadCompiler();
      const trace = traceLine(run.instance, project, label);
      if (trace !== undefined) {
        console.error(trace);
      }
      if (failedLeak !== undefined) console.error(failedLeak);
    } else if (run.kind === "oom") {
      // The hook path: the module's allocator called rho.oom(bytes, site)
      // and the shim threw RhoOOM. The error carries what the trap-mode
      // record carries, so the report reads the same shape — the size, the
      // allocating site when the allocation rode a sited call, and the
      // pages the run reached — under the shadow call stack a debug build
      // kept.
      const oomTrap: TrapRecord = { kind: TRAP_KIND_OOM, index: run.bytes ?? 0, length: 0, offset: run.site ?? 0 };
      console.error(`error: ${trapMessage(oomTrap, project, label, run.reason)}${oomPagesSuffix(run.instance, memLimits)}`);
      // The trap report reads the shadow stack through the compiler's
      // pipeline helpers: load on the failing path only.
      await loadCompiler();
      const trace = traceLine(run.instance, project, label);
      if (trace !== undefined) {
        console.error(trace);
      }
      if (failedLeak !== undefined) console.error(failedLeak);
    } else if (run.kind === "workers") {
      // The threads pool refused or a worker failed: the reason names the
      // missing feature, the missing workerMain entry, or — on the
      // failure path — the workers' own verdicts. A worker whose verdict
      // carries its trap record renders the way main's traps render,
      // located against the compile's sources, and its record's text IS
      // the answer: the engine's raw text never rides beside it, so a
      // report never mixes the fallback ("unreachable") with a worker
      // record — the fallback answers only a verdict that read nothing.
      // A refusal (no failures field) keeps the reason line whole.
      // Nothing else prints — the pool's stdout discipline is the main
      // thread's, and a failed main already said its part.
      const located: string[] = [];
      const bare: string[] = [];
      for (const f of run.failures ?? []) {
        if (f.trap !== undefined && f.trap.kind !== 0) {
          located.push(`worker ${f.id}: ${trapMessage(f.trap, project, label)}`);
        } else {
          bare.push(f.message);
        }
      }
      const head = bare.length > 0 ? bare.join("; ") : located.shift() ?? run.reason;
      const suffix = located.length > 0 ? `\n${located.join("\n")}` : "";
      console.error(`error: module '${label}' ${head}${suffix}`);
      if (failedLeak !== undefined) console.error(failedLeak);
    } else {
      // The imports shortfall and the no-main case: no module ran, so no
      // leak report rides these — the reason line is the whole message.
      console.error(`error: module '${label}' ${run.reason}`);
    }
    process.exit(1);
  }
  // The run report goes to stderr after the run: the program's stdout is
  // byte-exact program output, and the report is the host's own footnote.
  if (runReportText !== undefined) {
    console.error(runReportText);
  }
  // The exit check (leaks fail by default): a main that returned but left
  // heap objects alive fails the run, the report — the type and the
  // allocation site per object — printed under the failing line. The
  // check reads the same live counter the module always exports; an
  // opted-out build (`[build] allow-leaks = true`, or the record a
  // prebuilt module carries) skips it, and `--leak-report` alone keeps
  // its report-and-pass shape. A run that ended ITSELF through
  // std/process.exit skips the check too: the program abandoned its
  // frames on purpose, its in-flight locals are the abort mode's law,
  // and the status it handed the host is the whole verdict.
  // `--mem-report`: the statistics footnote, to stderr like the run
  // report — the program's stdout stays byte-exact. It prints before the
  // leak check's verdict ends the run, so a failing run carries both the
  // leak report and the totals, and a self-exiting run's totals print
  // too — the statistics survive the module's own exit.
  const memText = memReport ? renderMemReport(run.instance) : undefined;
  if (memText !== undefined) console.error(memText);
  if (run.exitStatus === undefined) {
    const leakText =
      leakReport || leakCheckActive ? renderLeakReport(run.instance, project, label) : undefined;
    if (leakText !== undefined) {
      if (leakCheckActive) {
        const live = liveObjectCount(run.instance);
        console.error(
          `error: '${label}' leaked — ${live} live object${live === 1 ? "" : "s"} alive at exit (a run that leaks fails by default)`,
        );
      }
      console.error(leakText);
      if (leakCheckActive) process.exit(1);
    }
    if (run.ret !== undefined && !run.printed) {
      console.log(String(run.ret));
    }
  }
  // Exit with the status the program handed the host: std/process.exit's
  // relayed code when the module ended itself, else main()'s own return —
  // i32 and i64 results truncated to the low byte, the way a WASI
  // proc_exit truncates too, and 0 for a unit main. An i64 result arrives
  // as a BigInt.
  const status =
    run.exitStatus !== undefined
      ? run.exitStatus
      : typeof run.ret === "number"
        ? run.ret & 255
        : typeof run.ret === "bigint"
          ? Number(run.ret & 255n)
          : 0;
  process.exit(status);
}
